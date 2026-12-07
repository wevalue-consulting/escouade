// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { SignInRefusalCode } from "@openbot/shared/sign-in-refusals";
import { appConfig } from "@/lib/generated/application-config";
import { t } from "./index";

/**
 * Escouade (#469) : ce que la page de connexion dit d'une connexion refusée, d'après le code que le
 * serveur a mis dans l'adresse (`/sign?error=<code>`).
 *
 * LE CODE EST UNE CLÉ, JAMAIS UN TEXTE À MONTRER. N'importe qui peut fabriquer un lien vers
 * `/sign?error=…` : écrire ce paramètre, ou l'`error_description` qui l'accompagne parfois, ferait
 * lire sous le nom du produit la phrase de son choix. La page ne montre donc qu'une phrase de cette
 * table, et une phrase générique pour un code inconnu. La table est une `Map` : un code comme
 * `constructor` ou `__proto__` n'y trouve rien d'hérité.
 *
 * Deux familles de codes :
 * - les refus qu'Escouade pose elle-même (`shared/sign-in-refusals.ts`) : le type exige une phrase
 *   pour chacun ;
 * - ceux de Better Auth 1.7.1 qu'une personne peut rencontrer au retour de son fournisseur
 *   (`better-auth/dist/oauth2/errors.mjs`, `oauth2/link-account.mjs`, `oauth2/state.mjs`, le plugin
 *   SSO), et `access_denied`, que le fournisseur renvoie quand la personne annule chez lui. Le plugin
 *   SSO écrit certains codes avec des espaces (`account not linked`) : ils sont ramenés à la forme
 *   `account_not_linked` avant d'être cherchés.
 *
 * Ce n'est pas le catalogue des erreurs des routes (`{ error, code }`, #187 et #196) : ces codes-ci
 * voyagent dans une adresse de retour, comme `sso_required`.
 */

const product = () => appConfig.brand.productName;

const ASK_AN_ADMIN = () =>
  t(
    "Réessayez ; si cela recommence, adressez-vous à votre administrateur.",
    "Try again, and ask your admin if it happens again.",
  );

/** Les refus qu'Escouade pose : une phrase pour chaque code, exigée par le type. */
const ESCOUADE: Readonly<Record<SignInRefusalCode, () => string>> = {
  email_domain_not_admitted: () =>
    t(
      `${product()} n'accepte pas le domaine de cette adresse. Connectez-vous avec l'adresse de votre organisation, ou demandez à votre administrateur d'ajouter votre domaine.`,
      `${product()} doesn't accept that email domain. Sign in with your work account, or ask your admin to add your domain.`,
    ),
  email_address_not_admitted: () =>
    t(
      `${product()} n'accepte pas cette adresse. Demandez à votre administrateur de l'ajouter si vous devez y avoir accès.`,
      `${product()} doesn't accept that email address. Ask your admin to add it if you need access.`,
    ),
  access_removed: () =>
    t(
      `Votre accès à ${product()} a été retiré par un administrateur. Adressez-vous à lui si vous pensez que c'est une erreur.`,
      `An admin has removed your access to ${product()}. Ask them if you think this is a mistake.`,
    ),
  sso_required: () =>
    t(
      "Votre organisation vous demande de vous connecter avec votre compte professionnel, et non par ce fournisseur.",
      "Your organization requires you to sign in with your company account, not through that provider.",
    ),
  account_issuer_conflict: () =>
    t(
      "Votre fournisseur d'identité vous a reconnu, mais un compte venu d'un autre fournisseur, enregistré sous le même nom, porte déjà votre identifiant. Adressez-vous à votre administrateur : ce refus est inscrit au registre.",
      "Your identity provider vouched for you, but an account from another provider registered under the same name already holds your identifier. Ask your admin: this refusal is in the audit trail.",
    ),
};

const EXPIRED = () =>
  t(
    "La connexion a expiré, ou a été commencée dans un autre onglet. Recommencez.",
    "Sign-in expired, or was started in another tab. Start again.",
  );

/** Les codes de Better Auth, et du fournisseur, qu'une personne rencontre en se connectant. */
const LIBRARY: Readonly<Record<string, () => string>> = {
  account_not_linked: () =>
    t(
      "Cette adresse est déjà inscrite par un autre moyen de connexion. Connectez-vous comme la première fois, ou adressez-vous à votre administrateur.",
      "That address already signs in another way. Sign in the way you did the first time, or ask your admin.",
    ),
  unable_to_create_user: () =>
    `${t("Votre compte n'a pas pu être créé.", "Your account couldn't be created.")} ${ASK_AN_ADMIN()}`,
  unable_to_link_account: () =>
    `${t("Votre compte chez ce fournisseur n'a pas pu être rattaché.", "Your account with that provider couldn't be linked.")} ${ASK_AN_ADMIN()}`,
  signup_disabled: () =>
    t(
      "Seules les personnes déjà inscrites peuvent se connecter ici. Demandez l'accès à votre administrateur.",
      "Only people who already have an account can sign in here. Ask your admin for access.",
    ),
  email_not_verified: () =>
    t(
      "Votre fournisseur d'identité n'a pas confirmé votre adresse. Adressez-vous à votre administrateur.",
      "Your identity provider didn't confirm your email address. Ask your admin.",
    ),
  email_not_found: () =>
    t(
      "Votre fournisseur d'identité n'a pas transmis votre adresse. Adressez-vous à votre administrateur.",
      "Your identity provider didn't send your email address. Ask your admin.",
    ),
  access_denied: () =>
    t(
      "La connexion a été annulée chez votre fournisseur d'identité.",
      "Sign-in was cancelled at your identity provider.",
    ),
  state_not_found: EXPIRED,
  state_mismatch: EXPIRED,
  invalid_state: EXPIRED,
  please_restart_the_process: EXPIRED,
  invalid_callback_request: EXPIRED,
};

const PHRASES: ReadonlyMap<string, () => string> = new Map([
  ...Object.entries(LIBRARY),
  ...Object.entries(ESCOUADE),
]);

const GENERIC = () =>
  `${t("La connexion n'a pas abouti.", "Sign-in didn't go through.")} ${ASK_AN_ADMIN()}`;

/** `account not linked`, `Account-Not-Linked` et `account_not_linked` sont le même code. */
function normalized(code: string): string {
  return code
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/** Escouade (#510) : ce code, écrit d'une façon ou d'une autre, est-il ce refus-là ? */
export function signInRefusalIs(
  code: string | undefined,
  known: SignInRefusalCode,
): boolean {
  return code !== undefined && normalized(code) === known;
}

/**
 * La phrase d'un refus, dans la langue de l'interface. Rien si l'adresse ne portait pas de code ; la
 * phrase générique pour un code que la table ne connaît pas, vide compris. Jamais le code lui-même.
 */
export function signInRefusalForPerson(
  code: string | undefined,
): string | null {
  if (code === undefined) return null;
  return (PHRASES.get(normalized(code)) ?? GENERIC)();
}
