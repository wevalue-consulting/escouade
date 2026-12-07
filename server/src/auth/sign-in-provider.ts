// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { PROCONNECT_PROVIDER_ID, proconnectIssuerBase } from "./proconnect";

/**
 * Escouade (#324, point 1) : le fournisseur qui a ouvert une session, et ce qu'en fait la
 * déconnexion.
 *
 * Better Auth 1.7.1 ne retient pas par quel fournisseur une session a été ouverte. Sa route
 * `/sign-out` parcourt les comptes de la personne, le plus récemment mis à jour d'abord, et rend la
 * première adresse de déconnexion qu'un fournisseur lui donne : aujourd'hui, celle de ProConnect seul.
 * Une personne liée à ProConnect et à un autre fournisseur (la même adresse) partait donc chez
 * ProConnect, que sa session ait été ouverte par ProConnect, Okta, Microsoft Entra, Google ou un
 * fournisseur SSO enregistré.
 *
 * Arbitrage du pilote : le fournisseur est écrit sur la session (`sessions.sign_in_provider`, champ
 * additionnel de Better Auth), et la déconnexion ne part chez ProConnect que pour une session ouverte
 * par ProConnect. Pas de cookie : il ne suivrait pas la session hors du navigateur qui l'a reçu.
 *
 * - À la connexion : `validateUserInfo` dit à Better Auth comment l'identité est arrivée (`source`).
 *   `noteSignInProvider` le retient le temps de la requête, et le hook de création de la session
 *   l'écrit dans la ligne (`signInProviderFor`).
 * - À la déconnexion : Better Auth supprime la session avant de calculer l'adresse. Le hook `before`
 *   de `/sign-out` la lit donc d'abord (`noteClosingSession`), et le hook `after` retire l'adresse
 *   rendue si `followProviderLogout` dit de ne pas la suivre.
 *
 * Better Auth donne au hook `before`, à la route, au hook `after` et aux hooks de base le même objet
 * `ctx.context`, recréé pour chaque requête : il sert de clé, comme pour le `siret` de ProConnect
 * (`proconnect.ts`). Deux requêtes simultanées ne se mélangent pas, et rien ne survit à la requête.
 */

/** Comment Better Auth dit qu'une identité est arrivée (`validateUserInfo`, `source`). */
type SignInSource = {
  method: string;
  oauth?: { providerId?: string };
  sso?: { providerId?: string };
};

type EndpointContext = { context?: unknown } | null | undefined;

function requestKey(endpoint: EndpointContext): object | undefined {
  const key = endpoint?.context;
  return key && typeof key === "object" ? key : undefined;
}

/**
 * Ce que `sessions.sign_in_provider` retient d'une connexion.
 *
 * - OAuth (Google, Microsoft, Okta, ProConnect) : l'identifiant du fournisseur chez Better Auth.
 * - Fournisseur d'entreprise enregistré : `sso-oidc:<id>` ou `sso-saml:<id>`. Le préfixe compte : un
 *   administrateur peut enregistrer un fournisseur SSO qui s'appelle `proconnect`, et sa session ne
 *   doit pas passer pour une session ProConnect.
 * - Autre chose (SCIM, qui n'ouvre pas de session) : rien.
 */
export function signInProviderOf(source: SignInSource): string | undefined {
  if (source.method === "oauth") return source.oauth?.providerId || undefined;
  if (source.method === "sso-oidc" || source.method === "sso-saml") {
    const id = source.sso?.providerId;
    return id ? `${source.method}:${id}` : undefined;
  }
  return undefined;
}

const signInProviders = new WeakMap<object, string>();

/** Retient, le temps de la requête, par quel fournisseur l'identité est arrivée. */
export function noteSignInProvider(
  source: SignInSource,
  endpoint: EndpointContext,
): void {
  const key = requestKey(endpoint);
  const provider = signInProviderOf(source);
  if (key && provider) signInProviders.set(key, provider);
}

/** Le fournisseur à écrire sur la session créée par cette requête ; rien s'il n'est pas connu. */
export function signInProviderFor(
  endpoint: EndpointContext,
): string | undefined {
  const key = requestKey(endpoint);
  return key ? signInProviders.get(key) : undefined;
}

/** La session que ferme une déconnexion, telle que la base la gardait. */
export type ClosingSession = { signInProvider?: string | null };

const closingSessions = new WeakMap<object, ClosingSession>();

/** Retient la session que `/sign-out` va supprimer, lue dans son hook `before`. */
export function noteClosingSession(
  endpoint: EndpointContext,
  session: ClosingSession,
): void {
  const key = requestKey(endpoint);
  if (key) closingSessions.set(key, session);
}

/** La session retenue par `noteClosingSession` pour cette requête. */
export function closingSession(
  endpoint: EndpointContext,
): ClosingSession | undefined {
  const key = requestKey(endpoint);
  return key ? closingSessions.get(key) : undefined;
}

/** L'origine des adresses de ProConnect : celle de sa découverte, d'où vient `end_session_endpoint`. */
export function proconnectOrigin(
  domain: string | undefined,
): string | undefined {
  if (!domain) return undefined;
  try {
    return new URL(proconnectIssuerBase(domain)).origin;
  } catch {
    return undefined;
  }
}

/**
 * Ce que devient l'adresse de déconnexion que Better Auth rend pour la session fermée.
 *
 * - `follow` : suivie. La session a été ouverte par ProConnect (`proconnect`), ou par un fournisseur
 *   inconnu (colonne vide), et l'adresse est chez ProConnect.
 * - `unknown-session` : la session n'a pas été lue avant sa suppression. Sans elle, on ne sait rien :
 *   pas de départ.
 * - `other-provider` : la session a été ouverte par un autre fournisseur (Okta, Microsoft Entra,
 *   Google, un fournisseur SSO) : pas de départ, même si la personne a aussi un compte ProConnect.
 * - `outside-proconnect` : l'adresse n'est pas chez ProConnect (même origine que sa découverte), ou
 *   ProConnect n'est pas configuré. Better Auth prend le compte mis à jour en dernier, pas celui de la
 *   session : si un autre fournisseur gagnait un jour une déconnexion, son adresse ne serait pas
 *   suivie pour autant. C'est aussi ce que donnerait un ProConnect dont `end_session_endpoint` serait
 *   sur un autre hôte que sa découverte : vérifié sur les découvertes d'intégration et de
 *   production sur Internet, pas sur celles du RIE. Le hook `after` l'écrit au journal.
 *
 * Colonne vide : une session ouverte avant la migration `0095_fournisseur_session`, ou par une
 * réplique d'avant elle pendant un déploiement progressif. Aucun chemin de connexion d'aujourd'hui
 * n'ouvre de session sans passer par `validateUserInfo` : l'échange de code de l'application de
 * bureau, qui le faisait, est retiré (#183). La déconnexion fait alors comme avant : elle part chez ProConnect si la personne y a un compte. C'est
 * le choix le plus sûr. Partir à tort coûte un détour par ProConnect, qui ferme une session qui n'était
 * peut-être pas ouverte. Ne pas partir à tort laisse ouverte, sur un poste partagé, une session
 * ProConnect par laquelle la personne suivante entrerait sans mot de passe, ici ou dans un autre
 * service branché sur ProConnect. `Clear-Site-Data` n'atteint pas les cookies de ProConnect.
 */
export type ProviderLogoutDecision =
  | "follow"
  | "unknown-session"
  | "other-provider"
  | "outside-proconnect";

export function providerLogoutDecision(input: {
  session: ClosingSession | undefined;
  url: string;
  proconnectOrigin: string | undefined;
}): ProviderLogoutDecision {
  if (!input.session) return "unknown-session";
  const provider = input.session.signInProvider;
  if (provider != null && provider !== PROCONNECT_PROVIDER_ID)
    return "other-provider";
  if (!input.proconnectOrigin) return "outside-proconnect";
  let origin: string;
  try {
    origin = new URL(input.url).origin;
  } catch {
    return "outside-proconnect";
  }
  return origin === input.proconnectOrigin ? "follow" : "outside-proconnect";
}

/** Suivre, ou non, l'adresse de déconnexion : `providerLogoutDecision` vaut `follow`. */
export function followProviderLogout(
  input: Parameters<typeof providerLogoutDecision>[0],
): boolean {
  return providerLogoutDecision(input) === "follow";
}

/**
 * L'origine d'une adresse de déconnexion écartée, pour le journal : jamais l'adresse entière, qui
 * porte l'id_token (`id_token_hint`).
 */
export function logoutAddressOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "(adresse illisible)";
  }
}
