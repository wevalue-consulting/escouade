/**
 * The catalogue of MCP servers this deployment will talk to, and the rule that decides admissibility.
 *
 * First-party only, and the list is frozen in code. A remote MCP server is a piece of somebody
 * else's software that our Bots hand credentials to and take instructions from, so "which servers"
 * is a decision to make once, in review, rather than one to leave to whoever is typing a URL into an
 * admin page at the time. Only servers the vendor themselves maintains are here. A community server
 * that wraps the same API is not equivalent: it is an extra party in the trust path with none of the
 * accountability, and the answer for a vendor without an official server is to wait for one.
 *
 * Every host and path here comes from the vendor's published documentation. They are pinned rather
 * than discovered, because a URL this deployment will hand a credential to is a reviewed source
 * contract.
 *
 * Admissibility is fail-closed and checked against the pinned host, never against what a caller
 * supplied. A URL that does not exactly match a pinned host, or match one anchored per-instance
 * pattern, is refused. This is the control that stops "add an MCP server" from being a request
 * forgery primitive pointed at the deployment's own network.
 */

import { ANCIENNE_ENTREE_RESTE } from "@openbot/shared/agenda-event";
import { GRIST_WRITE_REASON } from "@openbot/shared/grist-update";
import type { GuideRef } from "@openbot/shared/guide";
import { INVITATION_REASON } from "@openbot/shared/microsoft-event";
import { productName } from "@openbot/shared/product-name";
import {
  type ResearchRole,
  researchRoleOfTool,
} from "@openbot/shared/research";
/**
 * How a server is authenticated, and whose credential does it.
 *
 * The OAuth addresses are pinned here beside the MCP host, for the same reason and with the same
 * rule: they come from the vendor's published documentation and are never taken from a caller.
 * These are where this deployment sends a person's authorization code and receives the refresh
 * token that stands in for their access, so they are a reviewed source contract too.
 */
// The one place browsing and this check agree on: the addresses that hold the deployment's own
// cloud credentials. `target.ts` imports nothing itself, so asking it here adds no dependency.
import { isNeverAllowedHostname } from "../computer/target";
// `edition.ts` imports only types, so asking it which edition is running adds no cycle.
import { currentEdition } from "../edition";
import { declareServices } from "../identity/service-declaration";
// Escouade (#11) : l'adresse et la clé d'Albert, celles des modèles. `albert-config.ts` n'importe pas
// le catalogue.
import {
  type AlbertConfiguration,
  albertClosedForAdmin,
  albertClosedForModel,
  albertConfiguration,
} from "./albert-config";
// Escouade : la configuration Grist du déploiement. `grist-config.ts` n'importe pas le catalogue.
import {
  type GristConfiguration,
  type GristDeployment,
  gristClosedForAdmin,
  gristClosedForModel,
  gristDeploymentConfiguration,
} from "./grist-config";
// Escouade : la configuration La Suite du déploiement. `lasuite.ts` n'importe pas le catalogue.
import {
  LASUITE_DRIVE_VARIABLES,
  type LaSuiteConfiguration,
  type LaSuiteDriveConfiguration,
  laSuiteConfiguration,
  laSuiteDriveConfiguration,
} from "./lasuite";
// Escouade (#1051) : la configuration de l'agenda CalDAV. `agenda-config.ts` n'importe pas le catalogue.
import {
  agendaFermePourLAdministrateur,
  agendaFermePourLeModele,
  type ConfigurationAgenda,
  configurationAgenda,
} from "./agenda-config";
// Escouade (#1785) : ce qui ouvre Légifrance. Le module n'importe rien.
import { variablesPisteManquantes } from "./legifrance-config";
// Escouade (#5) : la configuration de la messagerie. `messagerie-config.ts` n'importe pas le catalogue.
import {
  type ConfigurationMessagerie,
  configurationMessagerie,
  messagerieFermeePourLAdministrateur,
  messagerieFermeePourLeModele,
} from "./messagerie-config";
// Escouade : l'adresse de SearXNG. Le module n'importe que `target.ts`, donc aucun cycle.
import { SEARXNG_URL_VARIABLE, searxngEndpoint } from "./searxng-address";
// Type-only, so naming the transport here creates no import cycle with the registry that resolves it.
import type { CuratedTransportKind } from "./transport";

export type CatalogueAuth =
  /** Answers without any credential at all. */
  | { kind: "none" }
  /** One token, held by the deployment, used for everybody. */
  | {
      kind: "deployment-bearer";
      /**
       * The header the token travels in. Absent means `Authorization`, as a Bearer token unless the
       * token names its own scheme. A vendor that reads its key from a header of its own, as Exa
       * reads `x-api-key`, names it here, and the token is sent in it exactly as stored.
       */
      header?: string;
    }
  /**
   * First-party and in-process. There is no credential, because there is nothing to authenticate
   * to: the call runs against this deployment's own tables, as the person whose turn it is.
   */
  | { kind: "builtin" }
  /**
   * Escouade : une clé que le déploiement tient pour tout le monde, écrite dans la configuration du
   * serveur et relue par le transport à chaque appel. Elle ne passe ni par la base, ni par le coffre
   * des clés, ni par un écran : aucun administrateur ne la saisit, et aucune ligne de la base ne peut
   * la pointer ailleurs (spec 05, voie écartée 6). Le magasin ne choisit donc aucun jeton pour ces
   * appels ; le transport prend la clé dans la configuration, et ne l'envoie qu'à l'adresse lue au
   * même endroit. Aujourd'hui, Grist seul (`grist-config.ts`), comme Docs prend ses adresses OAuth
   * dans la configuration La Suite.
   */
  | { kind: "deployment-config" }
  /**
   * Escouade (#5) : l'accès de la personne qui demande, que l'exploitant a posé dans le coffre du
   * déploiement (un identifiant et un mot de passe, pas un consentement OAuth). Le magasin ne choisit
   * aucun jeton pour ces appels : le transport lit lui-même l'accès de la personne de la session
   * (`connection.actorId`), dans le coffre, et ne le montre jamais au modèle. Aujourd'hui, la
   * messagerie seule (`messagerie-coffre.ts`).
   */
  | { kind: "person-vault" }
  /**
   * The asker's own grant. The deployment registers an OAuth client; each person consents once and
   * the call runs on their token, so the vendor decides what comes back.
   */
  | {
      kind: "user-oauth";
      authorizationUrl: string;
      tokenUrl: string;
      /**
       * Where a disconnect is sent, so revocation happens at the vendor and not just here.
       *
       * Escouade (#313, #341) : lue pour le jeton d'un consentement refusé au compte d'une autre
       * personne, et quand Escouade cesse de détenir le jeton d'une personne (la personne retirée,
       * le connecteur retiré, la personne qui se déconnecte elle-même, #75), par
       * `grantRevocationUrl` (`account-check.ts`).
       *
       * Absent pour un fournisseur qui n'a pas de point de révocation OAuth : Microsoft Entra n'en
       * publie aucun. La déconnexion y retire le jeton du coffre du déploiement ; la personne retire
       * son consentement dans son compte Microsoft (« Mes applications »).
       */
      revokeUrl?: string;
      /**
       * Escouade (#313) : la révocation n'envoie que le jeton (`token`), sans indice ni client. Google
       * ne documente que ce paramètre pour `oauth2.googleapis.com/revoke` : le secret du client n'y
       * part pas. Absent, la révocation suit la RFC 7009 (jeton, indice, client), comme pour Docs.
       */
      revokeTokenOnly?: true;
      /**
       * Les adresses portent le segment `{directory}`, remplacé à l'usage par l'annuaire que
       * l'exploitant a nommé (voir {@link oauthEndpointsFor}). Microsoft Entra : une inscription
       * « locataire unique » refuse `/common` (AADSTS50194), il faut l'adresse de l'annuaire.
       * Seul ce segment varie : l'hôte reste épinglé ici.
       */
      directory?: "microsoft-entra";
      /**
       * Escouade : les adresses du fournisseur d'identité ne sont pas écrites ici, mais dans la
       * configuration La Suite du déploiement (`LASUITE_OIDC_AUTHORIZATION_URL`,
       * `LASUITE_OIDC_TOKEN_URL`, voir `lasuite.ts`), comme ses scopes (`LASUITE_OIDC_SCOPES`). Chaque
       * administration a le sien (ProConnect, Keycloak) : aucun hôte ne peut être épinglé pour toutes.
       * `lasuite-drive` (#76) : les mêmes variables, mais lues avec celle de Fichiers
       * (`LASUITE_DRIVE_URL`) et non celle de Docs, pour que chacun s'ouvre sans l'autre.
       * `authorizationUrl` et `tokenUrl` restent alors vides, et {@link oauthEndpointsFor} est le seul
       * à rendre les vraies, ou null quand la configuration manque.
       */
      issuer?: "lasuite" | "lasuite-drive";
      /**
       * What to ask a person to consent to. Narrow on purpose: a scope granted by everybody who
       * connects and used by nothing is a permission nobody remembers agreeing to. Empty for a
       * vendor whose consent screen itself is the scoping (Notion), where scope strings would
       * assert a control that does not exist.
       */
      scopes: readonly string[];
      /**
       * How the deployment gets its OAuth client. Absent means an administrator registers one at
       * the vendor and pastes it in. `dynamic` means the deployment registers ITSELF (RFC 7591)
       * on first connect — no admin step, no client secret; PKCE carries the proof instead.
       */
      clientRegistration?: "dynamic";
      /** The RFC 7591 endpoint. Pinned https, required when `clientRegistration` is `dynamic`. */
      registrationUrl?: string;
      /**
       * Vendor-specific consent-URL parameters. Google's offline/consent pair lives HERE rather
       * than in `authorizationUrlFor`, so one vendor's requirements are never sent to another —
       * an unknown parameter is a thing a strict vendor may refuse the whole request over.
       */
      authorizationParams?: Readonly<Record<string, string>>;
    };

export type CatalogueEntry = {
  /** Stable slug. Prefixes every tool name, so tools from two servers can never collide. */
  key: string;
  title: string;
  vendor: string;
  summary: string;
  /**
   * The summary the personal edition shows, where the summary above is written for a team ("of
   * whoever is asking", "this deployment's key"). The personal edition has one person, so it says
   * "your". Absent where the summary already reads right for one person. See {@link summaryFor}.
   */
  personalSummary?: string;
  /**
   * The one host this server lives on. Null for a vendor that gives every customer their own
   * hostname, where {@link CatalogueEntry.hostPattern} decides instead.
   */
  host: string | null;
  /**
   * Anchored pattern for a per-instance vendor. Only consulted when `host` is null, and written
   * anchored at both ends so it cannot match a host that merely ends in the vendor's domain.
   */
  hostPattern?: string;
  /**
   * Escouade : l'hôte n'est ni épinglé ni tapé par un administrateur, il est celui que l'exploitant a
   * écrit dans la configuration du déploiement, relue à chaque usage : celle de La Suite pour Docs
   * (`LASUITE_DOCS_URL`), celle de Fichiers pour Fichiers (`LASUITE_DRIVE_URL`, #76), celle de Grist
   * pour Grist (`LASUITE_GRIST_URL`, `grist-config.ts`).
   * `host` est alors null, et aucun hôte venu d'un appelant ou de la base n'est jamais pris à sa place
   * (voir {@link hostAdmissible} et {@link resolveServerUrl}).
   */
  configuredBy?: "lasuite" | "lasuite-drive" | "grist";
  /** The path the MCP endpoint is served at. Frozen here, never taken from a caller. */
  path: string;
  /**
   * Whose credential this server is reached with.
   *
   * This used to be `needsCredential: boolean`, which said that a credential was required and not
   * whose it was. That is the one thing about a connector worth being unambiguous about: a reader
   * who has to guess guesses the deployment's, and a deployment-wide credential pointed at a
   * per-person system means everybody's question is answered from what one account can see. So the
   * shape names it, and every entry states it.
   *
   * `deployment-bearer` is a token an administrator holds on behalf of everybody. `user-oauth` is
   * the person's own grant, where the deployment holds only the OAuth client and each person
   * consents for themselves. `builtin` is neither: there is nothing to authenticate to, because the
   * call runs in this process against this deployment's own tables as the person whose turn it is.
   */
  auth: CatalogueAuth;
  /**
   * The tools this vendor's server exposes that change something.
   *
   * Kept so the policy can be written about effect rather than about tool names a rule author would
   * have to look up. Known-incomplete for some vendors, which is why {@link classifyTool} treats an
   * unknown tool as a write rather than as a read: a tool the server never advertised, so nothing
   * here could have named it, is safe to over-scrutinize as a write. The opposite direction is the
   * one that matters for this list: a tool the server DOES advertise but that is missing from here
   * classifies as a read unless the vendor itself recorded an effect for it, so for a vendor that
   * records nothing — which is every one here today — an incomplete list is the failure mode rather
   * than a safe default, and this list has to lean over-inclusive.
   *
   * Nothing outside review can shorten it, either. A name this list holds is a write no matter what
   * a vendor recorded for that action, because this list is what a person read and the recorded
   * effect is whatever was last written into an unconstrained column.
   */
  writeTools: readonly string[];
  /**
   * Which protocol reaches this vendor. Absent means MCP, which is what every entry was.
   *
   * A field rather than an inference, because the answer is not derivable from the host: Google
   * serves Drive over both an MCP endpoint and an ordinary REST API, and which one this deployment
   * uses is a decision about availability and risk rather than a property of the vendor. Naming it
   * here keeps that decision beside the host it applies to, and makes reversing it a one-line diff.
   *
   * NOT EVERY KIND, and the narrowing is the point: see {@link CuratedTransportKind}. The broker's
   * transport is reached from a row's provenance and its url, never from an entry, and an entry
   * naming it resolves to a Composio dial with no app and no brokered gate.
   */
  transport?: CuratedTransportKind;
  /**
   * The only tools on this server that read, when the vendor's list is too long or moves too fast
   * for {@link CatalogueEntry.writeTools} to be trusted complete.
   *
   * With it, every advertised tool NOT named here is a write. Firecrawl is why: it publishes tool
   * families (`firecrawl_monitor_*`) rather than names, a write list can only hold names, and a
   * monitor deletion nobody listed would otherwise classify as a read.
   */
  readTools?: readonly string[];
  /**
   * Les outils qui demandent la validation de la personne à chaque appel, quelles que soient les
   * règles : aucun « Toujours autoriser », aucune autorisation pour la conversation, aucune règle
   * d'équipe ne les laisse passer. Seule une règle plus stricte (laisser à la personne) l'emporte.
   *
   * Pour une action qui part chez d'autres dès qu'elle existe : une invitation Outlook est envoyée
   * aux invités au moment où l'événement est créé. Lu par `approvals/always-ask.ts`.
   */
  alwaysAsk?: readonly string[];
  /**
   * La phrase que la carte montre pour un outil de {@link CatalogueEntry.alwaysAsk}, quand ce n'est
   * pas une invitation. Absente : la phrase de l'invitation (`ALWAYS_ASK_REASON`).
   */
  alwaysAskReasons?: Readonly<Record<string, string>>;
  /**
   * Escouade : pour un outil de {@link CatalogueEntry.alwaysAsk}, l'argument qui rend aussitôt
   * visible à d'autres ce qu'il crée (le parent d'un document Docs, les invités d'un événement).
   * Quand il est donné (ni vide, ni liste vide), l'appel doit tenir en entier sur la carte de
   * validation, sinon il est refusé avant elle (`notShownWholeRefusal`, dans
   * `approvals/always-ask.ts`).
   */
  shownWholeWhen?: Readonly<Record<string, string>>;
  /**
   * Le connecteur ne passe que par le compte de chaque personne : aucun serveur ne s'ajoute par
   * adresse sur son hôte (`askerAccountOnlyEntryAt`), où il partirait avec un jeton saisi pour tout
   * le monde.
   *
   * Le drapeau a d'abord dit aussi qu'un Bot d'équipe publié ne prenait pas, pour ce connecteur, le
   * compte de son propriétaire. Depuis #601 (spec 17, question 8), aucun connecteur ne le fait :
   * `credentialActorFor` (`team-bots/team-bots.ts`) rend toujours la personne qui demande, et
   * `callTool` refuse tout appel qui nommerait le compte d'un autre, drapeau ou pas.
   */
  askerAccountOnly?: true;
  /**
   * Escouade (#601) : le domaine entier dont aucun hôte ne s'ajoute par adresse, pour une entrée
   * `askerAccountOnly` dont l'API répond sur d'autres hôtes que le sien. Le domaine lui-même et tous
   * ses sous-domaines sont refusés (`askerAccountOnlyEntryAt`).
   */
  refusedDomain?: string;
  /**
   * Escouade (#74) : pour une entrée servie par le transport MCP générique, l'outil de son serveur qui
   * dit à qui est le jeton (`notion-get-self` pour Notion). Le retour d'un consentement l'appelle avec
   * le jeton d'accès, avant de ranger quoi que ce soit, et compare l'adresse rendue à celle de la
   * personne (`account-check.ts`). Absent : l'entrée MCP n'est pas vérifiée. Ignoré pour un autre
   * transport, qui dit le compte lui-même (`VendorTransport.accountOf`).
   */
  accountTool?: string;
  /**
   * Escouade (#5) : l'application ne sert que pendant la session de la personne, quand elle parle au
   * collègue IA (directement, ou par un chef d'équipe qui le consulte pour elle). Une routine, une
   * responsabilité, la mémoire ou un passage de relais lancé sans elle est refusé avant tout appel
   * (`plugin-store/calls.ts`). Pour la boîte d'un agent : le collègue IA ne l'ouvre qu'avec lui.
   */
  sessionOnly?: true;
  /** La documentation de l'éditeur, ou "" quand il n'y en a pas. */
  docsUrl: string;
  /**
   * Escouade (#185, spec 10 §4) : la page du guide d'Escouade qui décrit une application intégrée,
   * nommée sans lien. Une application intégrée n'a pas d'éditeur : sa documentation est celle du
   * fork, que le déploiement ne sert pas encore.
   */
  guide?: GuideRef;
};

/** Le segment des adresses OAuth qu'un fournisseur par annuaire remplace par l'annuaire nommé. */
export const DIRECTORY_SEGMENT = "{directory}";

/** Un identifiant d'annuaire Entra : un GUID. */
const DIRECTORY_GUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Un domaine vérifié de l'annuaire (`ministere.gouv.fr`). Au moins un point, ce qui écarte `common`,
 * `organizations` et `consumers` : ces trois-là ne nomment aucun annuaire.
 */
const DIRECTORY_DOMAIN =
  /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/**
 * L'annuaire Microsoft Entra du connecteur Microsoft 365, ou null s'il n'est pas nommé.
 *
 * `MICROSOFT_365_TENANT_ID` d'abord ; à défaut `MICROSOFT_OAUTH_TENANT_ID`, celui de la connexion
 * Microsoft, quand il nomme un annuaire. Lu à chaque usage, jamais mis en cache. Une valeur qui n'est
 * ni un GUID ni un domaine est refusée : elle finirait dans l'adresse où partent le code et le secret.
 */
export function microsoftDirectory(
  environment: Record<string, string | undefined> = process.env,
): string | null {
  for (const name of ["MICROSOFT_365_TENANT_ID", "MICROSOFT_OAUTH_TENANT_ID"]) {
    const value = environment[name]?.trim();
    if (!value) continue;
    if (DIRECTORY_GUID.test(value) || DIRECTORY_DOMAIN.test(value)) {
      return value.toLowerCase();
    }
    // Une valeur posée mais inutilisable n'est pas remplacée par la suivante : l'exploitant a
    // nommé un annuaire, et en prendre un autre en silence connecterait les gens ailleurs.
    if (name === "MICROSOFT_365_TENANT_ID") return null;
  }
  return null;
}

/**
 * Les adresses OAuth d'une entrée `user-oauth`, prêtes à l'emploi, ou null quand elles ne le sont pas.
 *
 * Le seul endroit qui les lit : la page de consentement, l'échange du code et le renouvellement du
 * jeton passent tous par ici. Pour un fournisseur par annuaire, seul le segment `{directory}` change,
 * par une valeur déjà validée, si bien que l'hôte reste celui de l'entrée. Sans annuaire nommé, null :
 * le connecteur refuse plutôt que d'appeler `/common`.
 */
export function oauthEndpointsFor(
  auth: Extract<CatalogueAuth, { kind: "user-oauth" }>,
  environment: Record<string, string | undefined> = process.env,
): {
  authorizationUrl: string;
  tokenUrl: string;
  /** Escouade : les scopes à demander, quand ils viennent de la configuration et non de l'entrée. */
  scopes?: readonly string[];
} | null {
  // Escouade : La Suite, dont les adresses sont celles de la configuration, ou aucune.
  if (auth.issuer === "lasuite" || auth.issuer === "lasuite-drive") {
    // Escouade (#76) : Fichiers lit les mêmes adresses, ouvertes par sa propre configuration.
    const configuration =
      auth.issuer === "lasuite"
        ? laSuiteFor(environment)
        : laSuiteDriveFor(environment);
    if (!configuration) return null;
    return {
      authorizationUrl: configuration.authorizationUrl,
      tokenUrl: configuration.tokenUrl,
      scopes: configuration.scopes,
    };
  }
  if (auth.directory === undefined) {
    return { authorizationUrl: auth.authorizationUrl, tokenUrl: auth.tokenUrl };
  }
  const directory = microsoftDirectory(environment);
  if (directory === null) return null;
  const segment = encodeURIComponent(directory);
  return {
    authorizationUrl: auth.authorizationUrl.replace(DIRECTORY_SEGMENT, segment),
    tokenUrl: auth.tokenUrl.replace(DIRECTORY_SEGMENT, segment),
  };
}

/**
 * Escouade : l'entrée telle qu'on la présente au consentement, avec l'adresse et les scopes que
 * {@link oauthEndpointsFor} a rendus. Les scopes de l'entrée ne servent que quand la configuration
 * n'en donne pas : pour Docs, ce sont ceux de `LASUITE_OIDC_SCOPES` (ou `openid offline_access`).
 */
export function consentAuthFor(
  auth: Extract<CatalogueAuth, { kind: "user-oauth" }>,
  endpoints: NonNullable<ReturnType<typeof oauthEndpointsFor>>,
): Extract<CatalogueAuth, { kind: "user-oauth" }> {
  return {
    ...auth,
    authorizationUrl: endpoints.authorizationUrl,
    scopes: endpoints.scopes ?? auth.scopes,
  };
}

/**
 * Escouade : la configuration La Suite de ce déploiement, ou null quand elle manque ou ne vaut rien.
 * Le seul chemin du catalogue vers `LASUITE_*` ; `MCP_ALLOWED_HOSTS` y décide du http.
 */
export function laSuiteFor(
  environment: Record<string, string | undefined> = process.env,
): LaSuiteConfiguration | null {
  const read = laSuiteConfiguration(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? read.configuration : null;
}

/**
 * Escouade : pourquoi le connecteur La Suite ne peut pas servir sur ce déploiement, ou null s'il le
 * peut. La phrase nomme la variable à poser ou à corriger.
 */
export function laSuiteSetupRefusal(
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const read = laSuiteConfiguration(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  if (read.ok) return null;
  return (
    read.refusal ??
    "Docs is not set up on this deployment: LASUITE_DOCS_URL, LASUITE_OIDC_AUTHORIZATION_URL and LASUITE_OIDC_TOKEN_URL are not set."
  );
}

/**
 * Escouade (#76) : la configuration Fichiers (Drive) de ce déploiement, ou null quand elle manque ou
 * ne vaut rien. Le seul chemin du catalogue vers `LASUITE_DRIVE_*` ; `MCP_ALLOWED_HOSTS` y décide du
 * http, pour l'API comme pour le stockage objet.
 */
export function laSuiteDriveFor(
  environment: Record<string, string | undefined> = process.env,
): LaSuiteDriveConfiguration | null {
  const read = laSuiteDriveConfiguration(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? read.configuration : null;
}

/**
 * Escouade (#76) : pourquoi Fichiers ne peut pas servir sur ce déploiement, ou null s'il le peut. La
 * phrase nomme la variable à poser ou à corriger.
 */
export function laSuiteDriveSetupRefusal(
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const read = laSuiteDriveConfiguration(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  if (read.ok) return null;
  if (read.refusal) return read.refusal;
  // Sans refus, `LASUITE_DRIVE_URL` manque : ne nommer qu'elle quand Docs a déjà posé le reste.
  const missing = LASUITE_DRIVE_VARIABLES.filter(
    (name) => (environment[name]?.trim() ?? "") === "",
  );
  return `Drive is not set up on this deployment: ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not set.`;
}

/**
 * Escouade : l'origine configurée d'une entrée dont l'hôte vient de La Suite (Docs ou Fichiers), ou
 * null quand l'entrée n'en est pas une ou que sa configuration manque.
 */
function laSuiteOriginOf(
  entry: CatalogueEntry,
  environment: Record<string, string | undefined>,
): string | null {
  if (entry.configuredBy === "lasuite")
    return laSuiteFor(environment)?.docsOrigin ?? null;
  if (entry.configuredBy === "lasuite-drive")
    return laSuiteDriveFor(environment)?.driveOrigin ?? null;
  return null;
}

function readGristDeployment(
  environment: Record<string, string | undefined>,
  declared?: readonly string[],
) {
  // Les lectures hors démarrage gardent le mode historique si aucune déclaration n'est présente.
  // Une déclaration incorrecte ne doit jamais rouvrir l'ancienne clé.
  let services: readonly string[];
  try {
    services = declared ?? declareServices(environment.OPENBOT_SERVICES, true);
  } catch {
    return {
      ok: false as const,
      cause:
        "OPENBOT_SERVICES doit contenir une liste de services valide pour Grist.",
    };
  }
  return gristDeploymentConfiguration(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
    services,
  );
}

/** Les organisations configurées sur l'origine de ce déploiement, sans mise en cache. */
export function gristDeploymentFor(
  environment: Record<string, string | undefined> = process.env,
): GristDeployment | null {
  const read = readGristDeployment(environment);
  return read.ok ? read.deployment : null;
}

/** L'unique organisation du mode historique. Une instance à services n'a pas de clé par défaut. */
export function gristFor(
  environment: Record<string, string | undefined> = process.env,
): GristConfiguration | null {
  const deployment = gristDeploymentFor(environment);
  return deployment?.mode === "instance" ? deployment.configuration : null;
}

export function gristSetupCause(
  environment: Record<string, string | undefined> = process.env,
  declared?: readonly string[],
): string | null {
  const read = readGristDeployment(environment, declared);
  return read.ok ? null : read.cause;
}

/**
 * Escouade (#5) : la configuration de la messagerie de ce déploiement, ou null quand elle manque ou ne
 * vaut rien. Le seul chemin vers `MESSAGERIE_*` ; `MCP_ALLOWED_HOSTS` y décide du clair.
 */
export function messagerieFor(
  environment: Record<string, string | undefined> = process.env,
): ConfigurationMessagerie | null {
  const read = configurationMessagerie(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? read.configuration : null;
}

/** Escouade (#5) : ce qui manque à la configuration de la messagerie, ou null quand elle peut servir. */
export function messagerieSetupCause(
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const read = configurationMessagerie(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? null : read.cause;
}

/**
 * Escouade (#1051) : la configuration de l'agenda CalDAV de ce déploiement, ou null quand elle manque
 * ou ne vaut rien. Le seul chemin vers `AGENDA_CALDAV_URL` ; `MCP_ALLOWED_HOSTS` y décide du http.
 */
export function agendaFor(
  environment: Record<string, string | undefined> = process.env,
): ConfigurationAgenda | null {
  const read = configurationAgenda(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? read.configuration : null;
}

/** Escouade (#1051) : ce qui manque à la configuration de l'agenda, ou null quand elle peut servir. */
export function agendaSetupCause(
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const read = configurationAgenda(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? null : read.cause;
}

/**
 * Escouade (#11) : l'adresse et la clé d'Albert pour ses collections, celles des modèles
 * (`OPENAI_BASE_URL`, `OPENAI_API_KEY`), ou null quand elles manquent ou ne valent rien. Le seul
 * chemin du catalogue vers elles ; `MCP_ALLOWED_HOSTS` y décide du http.
 */
export function albertFor(
  environment: Record<string, string | undefined> = process.env,
): AlbertConfiguration | null {
  const read = albertConfiguration(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? read.configuration : null;
}

/**
 * Escouade (#11) : ce qui manque à la configuration d'Albert pour ses collections, en une phrase qui
 * nomme la variable, ou null quand elles peuvent servir.
 */
export function albertSetupCause(
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const read = albertConfiguration(
    environment,
    parseMcpAllowedHosts(environment.MCP_ALLOWED_HOSTS),
  );
  return read.ok ? null : read.cause;
}

/** Escouade (#5) : la phrase de la carte d'un envoi de courriel. */
export const MESSAGERIE_ENVOI_RAISON =
  "Le courriel part chez ses destinataires dès qu'il est envoyé, depuis votre adresse : chaque envoi vous est soumis, et seulement vers les domaines de l'organisation.";

/** The research role a granted `serverId/toolName` ref plays, or null when it plays none. */
export function researchRoleFor(ref: string): ResearchRole | null {
  // A tool without a ref plays no role. Bot instructions are built from this, so it never throws.
  if (typeof ref !== "string") return null;
  const slash = ref.indexOf("/");
  if (slash <= 0) return null;
  return researchRoleOfTool(ref.slice(0, slash), ref.slice(slash + 1));
}

/** Escouade : la phrase de la carte d'une écriture Grist (spec 05). */
export { GRIST_WRITE_REASON };

/** Exa's research and multi-step agent tools spend credits, so only the three that read are reads. */
const EXA_READ_TOOLS = Object.freeze([
  "web_search_exa",
  "web_fetch_exa",
  "web_search_advanced_exa",
]);

/** Crawls, agents, browser sessions and feedback start work or change state at Firecrawl. */
const FIRECRAWL_WRITE_TOOLS = Object.freeze([
  "firecrawl_crawl",
  "firecrawl_agent",
  "firecrawl_interact",
  "firecrawl_interact_stop",
  "firecrawl_feedback",
  "firecrawl_search_feedback",
]);

const FIRECRAWL_READ_TOOLS = Object.freeze([
  "firecrawl_search",
  "firecrawl_scrape",
  "firecrawl_map",
  "firecrawl_parse",
]);

/**
 * A short list, deliberately.
 *
 * Atlassian, Box, Slack, Salesforce and ServiceNow were here and were removed: each was a reviewed
 * source contract for a vendor nobody had connected, and a screen offering five untried connectors
 * asserts more than this deployment can stand behind. They are in the history if they are wanted
 * back, and re-adding one is a review of that vendor rather than a revert.
 *
 * `deployment-bearer` therefore has no entry using it. The shape stays because the call path still
 * needs it: a server an administrator added by URL has no catalogue entry at all, and that is the
 * branch it falls into.
 *
 * Routines is the first entry here that is not a remote vendor at all — no host to dial, nothing
 * outside this process to trust. It is in the catalogue so its tools reach a Bot the same way every
 * other app's do, as grants. Unlike every other entry it is always on: the server adds it at startup
 * and gives every Bot all of its tools. See `personal-defaults.ts`.
 */
export const CATALOGUE: readonly CatalogueEntry[] = Object.freeze([
  {
    key: "parallel",
    title: "Parallel Search",
    vendor: "Parallel",
    summary:
      "Public-web search and source extraction. Free anonymous access for light use.",
    host: "https://search.parallel.ai",
    path: "/mcp",
    auth: { kind: "none" },
    writeTools: Object.freeze([]),
    docsUrl: "https://docs.parallel.ai/integrations/mcp/search-mcp",
  },
  {
    key: "parallel-authenticated",
    title: "Parallel Search (API key)",
    vendor: "Parallel",
    summary:
      "Public-web search and extraction using this deployment's Parallel API key.",
    personalSummary:
      "Public-web search and extraction using your Parallel API key.",
    host: "https://search.parallel.ai",
    path: "/mcp",
    auth: { kind: "deployment-bearer" },
    writeTools: Object.freeze([]),
    docsUrl: "https://docs.parallel.ai/integrations/mcp/search-mcp",
  },
  {
    key: "exa",
    title: "Exa Search",
    vendor: "Exa",
    summary:
      "Public-web search and page reading. Free rate-limited access without a key.",
    host: "https://mcp.exa.ai",
    path: "/mcp",
    auth: { kind: "none" },
    writeTools: Object.freeze([]),
    readTools: EXA_READ_TOOLS,
    docsUrl: "https://exa.ai/docs/reference/exa-mcp",
  },
  {
    key: "exa-authenticated",
    title: "Exa Search (API key)",
    vendor: "Exa",
    summary:
      "Public-web search and page reading using this deployment's Exa API key.",
    personalSummary:
      "Public-web search and page reading using your Exa API key.",
    host: "https://mcp.exa.ai",
    path: "/mcp",
    // Exa reads its key from `x-api-key`, not from `Authorization`.
    auth: { kind: "deployment-bearer", header: "x-api-key" },
    writeTools: Object.freeze([]),
    readTools: EXA_READ_TOOLS,
    docsUrl: "https://exa.ai/docs/reference/exa-mcp",
  },
  {
    key: "firecrawl",
    title: "Firecrawl",
    vendor: "Firecrawl",
    summary:
      "Public-web search and page scraping. Free access without a key offers search, scrape and parse.",
    host: "https://mcp.firecrawl.dev",
    path: "/v2/mcp",
    auth: { kind: "none" },
    writeTools: FIRECRAWL_WRITE_TOOLS,
    readTools: FIRECRAWL_READ_TOOLS,
    docsUrl: "https://docs.firecrawl.dev/mcp-server",
  },
  {
    key: "firecrawl-authenticated",
    title: "Firecrawl (API key)",
    vendor: "Firecrawl",
    summary:
      "Public-web search and page scraping using this deployment's Firecrawl API key.",
    personalSummary:
      "Public-web search and page scraping using your Firecrawl API key.",
    host: "https://mcp.firecrawl.dev",
    path: "/v2/mcp",
    auth: { kind: "deployment-bearer" },
    writeTools: FIRECRAWL_WRITE_TOOLS,
    readTools: FIRECRAWL_READ_TOOLS,
    docsUrl: "https://docs.firecrawl.dev/mcp-server",
  },
  /*
   * Escouade : la recherche sur le web public par un SearXNG que l'exploitant fait tourner dans le
   * déploiement. Offerte seulement quand `SEARXNG_URL` est posée (`catalogueOffered`).
   *
   * L'hôte est un nom fixe, comme celui des Routines, et non l'adresse de SearXNG : celle-ci dépend du
   * déploiement, elle n'est rangée nulle part et le transport la relit dans `SEARXNG_URL` à chaque
   * appel (`./searxng.ts`). Aucune adresse ne se saisit à l'ajout, et la ligne en base ne peut rien
   * rediriger.
   *
   * Aucun identifiant : l'appel est fait au nom du déploiement, jamais d'une personne, et ne porte
   * rien qui la désigne. Un seul outil, qui lit.
   */
  {
    key: "searxng",
    title: "SearXNG",
    vendor: "SearXNG",
    summary:
      "Recherche sur le web public par le SearXNG de ce déploiement. Seule la requête sort, envoyée par SearXNG aux moteurs qu'il interroge.",
    host: "builtin://searxng",
    path: "/",
    transport: "searxng",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    docsUrl: "https://docs.searxng.org/dev/search_api.html",
  },
  /*
   * Escouade (#874, spec 29 §1 à §4) : l'application « Données ouvertes », les données ouvertes de
   * l'État lues à la source par le serveur d'Escouade, sans intermédiaire. Sur le modèle de SearXNG :
   * l'hôte est un nom fixe, jamais composé ; le transport n'appelle que les hôtes de data.gouv.fr
   * écrits dans `./donnees-ouvertes-acces.ts`, sous ses bornes (15 s, 2 Mo, 10 requêtes par seconde),
   * et chaque résultat porte sa référence tirée de la fiche. Dix outils, tous en lecture. Deux d'entre
   * eux (#876, spec 29 §5) appellent en plus, en GET, une API ouverte sans clé d'un producteur
   * « service public » ou « collectivité territoriale », à l'adresse que donne sa fiche : par la seule
   * voie de `./donnees-ouvertes-api.ts` (nom résolu, adresse publique vérifiée, connexion à cette
   * adresse, chemin borné, aucune redirection suivie).
   *
   * `auth: none` et non `builtin` : une entrée `builtin` est toujours offerte (`catalogueOffered`),
   * et celle-ci ne l'est que si l'exploitant nomme `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES`
   * ({@link PUBLIC_SOURCES}). L'entrée du serveur MCP officiel de data.gouv.fr (#873), qui ouvrait les
   * mêmes données par le même interrupteur, est retirée : l'application est le seul chemin (#879,
   * spec 29 question 8). Une ligne de ce serveur restée en base est refusée (`requireServer`).
   */
  {
    key: "donnees-ouvertes",
    title: "Données ouvertes",
    vendor: "data.gouv.fr",
    summary:
      "Les données ouvertes de l'État, lues à la source : chercher dans tout le catalogue de data.gouv.fr, lire la fiche d'un jeu, interroger, décrire et compter un tableau sans le télécharger, lire un fichier publié, chercher une API publique et appeler en lecture une API ouverte d'un service public ou d'une collectivité. Chaque résultat porte sa référence (jeu ou API, producteur, date, lien). Les mots de recherche et les identifiants partent vers data.gouv.fr ; le chemin et les paramètres d'un appel d'API, vers le producteur de l'API.",
    host: "builtin://donnees-ouvertes",
    path: "/",
    transport: "donnees-ouvertes",
    auth: Object.freeze({ kind: "none" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([
      "search_datasets",
      "get_dataset",
      "search_organizations",
      "search_apis",
      "query_table",
      "describe_table",
      "count_table",
      "read_file",
      "call_open_api",
      "get_api_doc",
    ]),
    docsUrl: "https://guides.data.gouv.fr/",
  },
  /*
   * Escouade (#1785, spec 25 §1) : Légifrance, les codes, lois et règlements publiés par la DILA, lus
   * par son API derrière PISTE. L'hôte est un nom fixe : le transport ne lit que les adresses écrites
   * dans `./legifrance-config.ts`, jamais celle de la ligne en base.
   *
   * L'identifiant et le secret de l'application PISTE restent dans la configuration du serveur, où le
   * transport les relit à chaque appel. Trois outils, qui lisent ; `readTools` les nomme pour qu'ils
   * soient des lectures revues (consultation, propositions de départ du paquet). La recherche par mots
   * reste fermée pendant une consultation, par une règle à elle (`../agents/consultation.ts`).
   */
  {
    key: "legifrance",
    title: "Légifrance",
    vendor: "DILA",
    summary:
      "Codes, lois et règlements, lus sur Légifrance (DILA) dans leur version en vigueur à la date demandée. Lecture seule. Seuls des références et les mots d'une recherche partent, par PISTE, la plateforme d'API de l'État, à la DILA.",
    host: "builtin://legifrance",
    path: "/",
    transport: "legifrance",
    auth: Object.freeze({ kind: "deployment-config" }),
    writeTools: Object.freeze([]),
    readTools: Object.freeze([
      "get_article",
      "check_references",
      "search_texts",
    ]),
    docsUrl: "https://piste.gouv.fr/",
    guide: Object.freeze({
      page: "administrateurs" as const,
      section: "Brancher Légifrance",
    }),
  },

  {
    key: "google-drive",
    title: "Google Drive",
    vendor: "Google",
    summary: "Files in the Drive of whoever is asking.",
    personalSummary: "Files in your Drive.",
    /*
     * Google publishes one MCP server per Workspace product, each on its own host: Gmail, Docs,
     * Sheets, Slides, Calendar, Chat and People have their own. Drive is here because it is the one
     * a question about a document needs. Each of the others is a further entry, not a flag on this
     * one, so adding Gmail stays a reviewed decision about Gmail.
     */
    /*
     * The GA REST API, not `drivemcp.googleapis.com`.
     *
     * The MCP server was the original choice and is the better one on paper: vendor-maintained, no
     * Drive-specific code here at all. It is gated behind the Google Workspace Developer Preview
     * Program, and an unenrolled project is refused with `The caller does not have permission` —
     * which describes the project, not the credential, so every check available locally reports a
     * correct setup. Enrolment is a Workspace-account application with a stated turnaround of days.
     *
     * This host has been generally available since 2015. The MCP entry is one line away: set
     * `transport` back to `mcp` and restore the host and path above. Tool names match Google's MCP
     * server exactly, so grants survive the swap in either direction.
     */
    host: "https://www.googleapis.com",
    path: "/drive/v3",
    transport: "google-drive-rest",
    /*
     * The first vendor here that cannot be reached with a token an administrator pastes. Google
     * issues no such token: access is an authorization-code grant belonging to a person. That is
     * not a limitation to work around, it is the property this connector exists for — two people
     * asking the same question should get the answers their own accounts can see.
     */
    auth: {
      kind: "user-oauth",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revokeUrl: "https://oauth2.googleapis.com/revoke",
      revokeTokenOnly: true,
      // Read-only, because nothing in this slice writes to anybody's Drive.
      scopes: Object.freeze(["https://www.googleapis.com/auth/drive.readonly"]),
      /*
       * `offline` and `consent` are both load bearing FOR GOOGLE. Without `access_type=offline`
       * Google returns no refresh token; without `prompt=consent` a reconnect returns none either.
       * They are Google parameters, so they live on Google's entry.
       */
      authorizationParams: Object.freeze({
        access_type: "offline",
        prompt: "consent",
      }),
    },
    /*
     * Named writes even though the scope above makes Google refuse them.
     *
     * Belt and braces on purpose. The scope is what stops them; this list is what keeps a boundary
     * written about writes covering them, so widening the scope later cannot quietly turn a write
     * into something the policy engine has never heard of.
     */
    writeTools: Object.freeze([
      "create_file",
      "copy_file",
      "save_file_to_computer",
    ]),
    /*
     * Escouade (#601) : le Drive de la personne qui demande, jamais celui d'un autre. Ce que l'amont
     * laissait faire à un collègue IA d'équipe publié, qui lisait le Drive de son propriétaire pour
     * toute personne qui lui parlait. Le drapeau ferme aussi l'ajout par adresse sur
     * `www.googleapis.com`.
     */
    askerAccountOnly: true,
    /*
     * Et sur tout `googleapis.com` : Google sert la même API Drive v3 sur d'autres hôtes que
     * `www`, par le chemin (`content.googleapis.com`, `drive.googleapis.com`, les variantes `mtls`,
     * le serveur MCP `drivemcp.googleapis.com`). Une liste d'hôtes en oublierait un.
     */
    refusedDomain: "googleapis.com",
    /*
     * Every tool the REST adapter offers (`TOOLS` in google-drive-rest.ts), each of which only reads.
     * Named so a read is a reviewed one, which is what a task started from a check-in runs without
     * asking (`reviewedRead`), and so a tool added to the adapter later is a write until it is
     * listed here. Chat's answer for these four is the read it already was.
     */
    readTools: Object.freeze([
      "search_files",
      "list_recent_files",
      "get_file_metadata",
      "read_file_content",
    ]),
    docsUrl:
      "https://developers.google.com/workspace/guides/configure-mcp-servers",
    // Escouade (#313) : la section du guide des administrateurs, que `plugin-catalogue.test.ts` lit.
    guide: Object.freeze({
      page: "administrateurs" as const,
      section: "Brancher Google Drive",
    }),
  },
  {
    key: "notion",
    title: "Notion",
    vendor: "Notion",
    summary: "Pages and databases of whoever is asking.",
    personalSummary: "Your pages and databases.",
    /*
     * The hosted MCP server Notion runs, on the default MCP transport — the first entry to use
     * it. Drive's REST adapter is a workaround for a preview-gated vendor; Notion's server is
     * generally available, so this entry is the shape the catalogue was designed for.
     */
    host: "https://mcp.notion.com",
    path: "/mcp",
    auth: {
      kind: "user-oauth",
      // From https://mcp.notion.com/.well-known/oauth-authorization-server, verified live.
      authorizationUrl: "https://mcp.notion.com/authorize",
      tokenUrl: "https://mcp.notion.com/token",
      // Notion's published revocation_endpoint IS its token endpoint — not a copy-paste mistake.
      revokeUrl: "https://mcp.notion.com/token",
      /*
       * Notion has no scope strings and no read-only scope: access is per-page, chosen on the
       * consent screen. `writeTools` below plus the action policy are the ENTIRE write barrier —
       * there is no vendor-side scope backing them up.
       */
      scopes: Object.freeze([]),
      clientRegistration: "dynamic",
      registrationUrl: "https://mcp.notion.com/register",
    },
    /*
     * The writing tools as the hosted server advertised them when this entry was reviewed. Kept
     * beside the read list below because a name here is a write whatever the server's own labels
     * say about it, in chat and in a check-in alike.
     */
    writeTools: Object.freeze([
      "notion-convert-page-to-skill",
      "notion-create-attachment",
      "notion-create-comment",
      "notion-create-database",
      "notion-create-file-upload",
      "notion-create-folder",
      "notion-create-pages",
      "notion-create-view",
      "notion-duplicate-page",
      "notion-move-pages",
      "notion-update-data-source",
      "notion-update-folder",
      "notion-update-page",
      "notion-update-view",
    ]),
    /*
     * THE READS, NAMED, so a tool Notion adds later is a write until somebody reads it and lists it
     * here.
     *
     * The write list above used to stand alone, and {@link classifyTool} reads an advertised name
     * that list omits as a read. Notion has no read-only scope behind it, and its hosted server
     * grows: by 2026-10-30 it advertised deletes, comment edits, calendar events and agent sessions,
     * none of them on the write list, so every one was offered to a Bot as a read. Naming the reads
     * turns that around, the same way Firecrawl's entry does: an unlisted name is a write.
     *
     * Copied from Notion's published tool reference
     * (https://developers.notion.com/docs/mcp-supported-tools, read 2026-10-30): the tools it
     * describes as searching, fetching, listing, querying or reading, and nothing that creates,
     * changes, moves, deletes, sends or starts anything.
     */
    readTools: Object.freeze([
      "notion-search",
      "notion-connector-search",
      "notion-memory-search",
      "notion-get-tool-access",
      "notion-get-self",
      "notion-download-skill",
      "notion-get-enabled-skills",
      "notion-fetch",
      "notion-get-file-download-urls",
      "notion-list-private-pages",
      "notion-list-shared-pages",
      "notion-list-favorite-pages",
      "notion-list-recent-pages",
      "notion-list-page-backlinks",
      "notion-view-version",
      "notion-get-version-changes",
      "notion-download-attachment",
      "notion-get-comments",
      "notion-get-suggested-edit",
      "notion-get-teams",
      "notion-get-groups",
      "notion-get-users",
      "notion-get-async-task",
      "notion-query-data-sources",
      "notion-query-multiple-data-sources",
      "notion-query-meeting-notes",
      "notion-search-agents",
      "notion-query-sessions",
      "notion-search-sessions",
      "notion-get-session-status",
      "notion-wait-session",
      "notion-list-session-events",
      "notion-read-session-event",
      "notion-calendar-list-calendars",
      "notion-calendar-list-events",
      "notion-calendar-list-coworkers-events",
      "notion-calendar-list-calendar-resources",
      "notion-calendar-list-contacts",
    ]),
    // Escouade : l'espace Notion de la personne qui demande, jamais celui d'un autre.
    askerAccountOnly: true,
    /*
     * Escouade (#74) : au retour du consentement, le compte Notion rendu est comparé à la personne.
     * L'outil rend `{ workspace, user }` en JSON, et `user.email` pour un compte de personne
     * (https://developers.notion.com/guides/mcp/tools-search-reference, lu le 2026-12-06). La réponse
     * de l'échange du code ne donne que le domaine de l'adresse (`email_domain`) : elle ne suffit pas.
     */
    accountTool: "notion-get-self",
    docsUrl: "https://developers.notion.com/guides/mcp/build-mcp-client",
  },
  /*
   * Microsoft 365 (Outlook, agenda, OneDrive, SharePoint) par Microsoft Graph, avec les droits
   * délégués de la personne qui demande : chacune connecte son compte et consent pour elle-même, et
   * l'appel ne voit que ce que son compte voit. Pas de permission d'application.
   *
   * Servi dans le processus (`microsoft-graph.ts`), comme Drive : le jeton d'accès ne quitte pas le
   * serveur pour un autre service MCP, ce que la spécification MCP interdit d'ailleurs (« The MCP
   * server MUST NOT pass through the token it received »).
   *
   * Les permissions sont les plus étroites que les pages Microsoft Graph citent pour chaque appel
   * (lues le 03/12/2026). Jamais `Mail.Send` : aucun outil n'envoie de courriel, et Graph refuserait
   * un envoi même si le code en contenait un.
   */
  {
    key: "microsoft-365",
    title: "Microsoft 365",
    vendor: "Microsoft",
    summary:
      "Courriels, agenda et fichiers (Outlook, OneDrive, SharePoint) de la personne qui demande. Aucun envoi de courriel.",
    personalSummary:
      "Vos courriels, votre agenda et vos fichiers (Outlook, OneDrive, SharePoint). Aucun envoi de courriel.",
    host: "https://graph.microsoft.com",
    path: "/v1.0",
    transport: "microsoft-graph",
    auth: {
      kind: "user-oauth",
      authorizationUrl: `https://login.microsoftonline.com/${DIRECTORY_SEGMENT}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${DIRECTORY_SEGMENT}/oauth2/v2.0/token`,
      directory: "microsoft-entra",
      scopes: Object.freeze([
        // Le jeton de rafraîchissement : sans lui, la personne se reconnecte toutes les heures.
        "offline_access",
        // `GET /me/messages/{id}` ne cite que Mail.ReadBasic et Mail.Read.
        "Mail.Read",
        // Chercher, lister, créer un brouillon : `POST /me/messages` ne cite que Mail.ReadWrite.
        // Mail.ReadWrite « does not include permission to send mail ».
        "Mail.ReadWrite",
        // Agenda, disponibilités (`getSchedule`) et invitation (`POST /me/events`).
        "Calendars.ReadWrite",
        // Les fichiers OneDrive et SharePoint auxquels la personne a déjà accès, et leur recherche.
        "Files.Read.All",
      ]),
    },
    writeTools: Object.freeze([
      "create_draft",
      "create_event",
      "save_file_to_computer",
    ]),
    readTools: Object.freeze([
      "list_recent_mail",
      "search_mail",
      "read_mail",
      "list_events",
      "find_free_slots",
      "search_files",
      "read_file",
    ]),
    alwaysAsk: Object.freeze(["create_event"]),
    // La phrase de l'invitation en tête : `eventReason` la corrige quand il n'y a pas d'invité.
    alwaysAskReasons: Object.freeze({
      create_event: `${INVITATION_REASON} ${ANCIENNE_ENTREE_RESTE}`,
    }),
    /*
     * Escouade (#104) : Outlook envoie l'invitation, son texte compris, aux invités dès que
     * l'événement existe. Avec des invités, l'appel doit donc tenir en entier sur la carte : vingt
     * invités au plus (l'aperçu coupe une liste au-delà), un texte de 2 000 caractères au plus, rien
     * de masqué. Sinon il est refusé avant la carte. `find_free_slots`, qui n'envoie rien, garde ses
     * cinquante adresses.
     */
    shownWholeWhen: Object.freeze({ create_event: "attendees" }),
    askerAccountOnly: true,
    docsUrl: "https://learn.microsoft.com/en-us/graph/permissions-reference",
  },
  /*
   * Escouade : Docs, l'éditeur de La Suite numérique, avec le compte de la personne qui demande.
   *
   * Par l'API externe de Docs (`/external_api/v1.0`), où Docs est un serveur de ressources OIDC : il
   * reçoit le jeton d'accès que le fournisseur d'identité de l'administration (ProConnect, Keycloak) a
   * délivré à ce déploiement pour la personne, le fait vérifier par ce fournisseur, et n'ouvre que les
   * documents que la personne peut ouvrir. Servi dans le processus (`lasuite-docs.ts`), comme
   * Microsoft 365, et pas par un serveur MCP : un serveur MCP à part devrait recevoir ce jeton et le
   * repasser à Docs, ce que la spécification MCP interdit, ou l'échanger, ce que ProConnect n'offre
   * pas. L'assistant de La Suite (Conversations) appelle Docs de la même façon.
   *
   * L'hôte et les adresses OAuth sont ceux de la configuration (`lasuite.ts`) : fermé tant qu'elle
   * manque. Lecture libre ; la seule écriture, créer un document, est soumise à la personne à chaque
   * fois (`alwaysAsk`). Ni suppression, ni partage, ni modification d'un document existant.
   */
  {
    key: "lasuite-docs",
    title: "Docs",
    vendor: "La Suite numérique",
    summary:
      "Documents Docs (La Suite numérique) de la personne qui demande : chercher, lire, créer. Chaque création lui est soumise.",
    personalSummary:
      "Vos documents Docs (La Suite numérique) : chercher, lire, créer. Chaque création vous est soumise.",
    host: null,
    configuredBy: "lasuite",
    path: "/external_api/v1.0",
    transport: "lasuite-docs",
    auth: {
      kind: "user-oauth",
      // Vides : les adresses sont celles de la configuration, rendues par `oauthEndpointsFor`.
      authorizationUrl: "",
      tokenUrl: "",
      issuer: "lasuite",
      // Remplacés par ceux de la configuration (`LASUITE_OIDC_SCOPES`, `openid offline_access` sinon).
      scopes: Object.freeze(["openid"]),
    },
    writeTools: Object.freeze(["create_document"]),
    /*
     * Tous les outils de `lasuite-docs.ts` qui ne font que lire. Un outil ajouté plus tard au
     * transport est une écriture tant qu'il n'est pas nommé ici.
     */
    readTools: Object.freeze([
      "search_documents",
      "list_recent_documents",
      "read_document",
      "list_child_documents",
    ]),
    alwaysAsk: Object.freeze(["create_document"]),
    alwaysAskReasons: Object.freeze({
      create_document:
        "Le document est créé dans Docs à votre nom ; sous un document parent, il est aussitôt visible de ceux qui y ont accès. Chaque création vous est soumise.",
    }),
    // Au premier niveau, Docs crée le document en accès restreint : seule la personne l'ouvre.
    shownWholeWhen: Object.freeze({ create_document: "parentId" }),
    askerAccountOnly: true,
    docsUrl:
      "https://github.com/suitenumerique/docs/blob/v6.1.1/documentation/resource_server.md",
  },
  /*
   * Escouade (#76) : Fichiers (Drive), le stockage de fichiers de La Suite numérique, avec le compte de
   * la personne qui demande.
   *
   * Par l'API externe de Fichiers (`/external_api/v1.0`), serveur de ressources OIDC comme Docs,
   * derrière le même fournisseur d'identité : le jeton de la personne, vérifié par introspection, et
   * ses seuls droits. Servi dans le processus (`lasuite-drive.ts`), pour les mêmes raisons que Docs.
   *
   * L'hôte et les adresses OAuth sont ceux de la configuration (`LASUITE_DRIVE_URL` et les
   * `LASUITE_OIDC_*`, `lasuite.ts`) : fermé tant qu'elle manque, ouvert sans Docs. Lecture libre ; la
   * seule écriture, déposer un fichier, est soumise à la personne à chaque fois (`alwaysAsk`), et son
   * contenu ne part que vers le stockage objet nommé dans `LASUITE_DRIVE_STORAGE_URL`. Ni partage, ni
   * suppression, ni déplacement, ni modification d'un fichier existant.
   */
  {
    key: "lasuite-drive",
    title: "Fichiers",
    vendor: "La Suite numérique",
    summary:
      "Fichiers (Drive, La Suite numérique) de la personne qui demande : chercher, lire, déposer. Chaque dépôt lui est soumis.",
    personalSummary:
      "Vos fichiers dans Fichiers (Drive, La Suite numérique) : chercher, lire, déposer. Chaque dépôt vous est soumis.",
    host: null,
    configuredBy: "lasuite-drive",
    path: "/external_api/v1.0",
    transport: "lasuite-drive",
    auth: {
      kind: "user-oauth",
      // Vides : les adresses sont celles de la configuration, rendues par `oauthEndpointsFor`.
      authorizationUrl: "",
      tokenUrl: "",
      issuer: "lasuite-drive",
      // Remplacés par ceux de la configuration (`LASUITE_OIDC_SCOPES`, `openid offline_access` sinon).
      scopes: Object.freeze(["openid"]),
    },
    writeTools: Object.freeze(["upload_file", "save_file_to_computer"]),
    /*
     * Tous les outils de `lasuite-drive.ts` qui ne font que lire. Un outil ajouté plus tard au
     * transport est une écriture tant qu'il n'est pas nommé ici.
     */
    readTools: Object.freeze([
      "search_files",
      "list_files",
      "list_folder",
      "read_file",
    ]),
    alwaysAsk: Object.freeze(["upload_file"]),
    alwaysAskReasons: Object.freeze({
      upload_file:
        "Le fichier est déposé dans Fichiers à votre nom ; dans un dossier, il est aussitôt visible de ceux qui y ont accès. Chaque dépôt vous est soumis.",
    }),
    // À la racine, Fichiers crée l'élément en accès restreint : seule la personne l'ouvre.
    shownWholeWhen: Object.freeze({ upload_file: "folderId" }),
    askerAccountOnly: true,
    docsUrl:
      "https://github.com/suitenumerique/drive/blob/v1.2.0/docs/resource_server.md",
  },
  /*
   * Escouade : Grist, les tableaux de La Suite numérique, dans l'organisation Grist réservée à ce
   * déploiement (spec 05, « Ce qu'on ajoute », 1).
   *
   * Servi dans le processus (`grist.ts`), à la place du serveur MCP communautaire : sans entrée
   * revue, ses outils étaient tous des écritures (`classifyTool`), qui passaient sans carte quand la
   * Vigilance renforcée est désactivée, et qu'un spécialiste consulté ne voyait pas (`reviewedRead`).
   *
   * L'hôte et les comptes de service viennent de la configuration, relue à chaque usage
   * (`grist-config.ts`). Le transport vérifie les organisations permises à la personne.
   * Les lectures sont libres dans ces organisations ; les deux
   * écritures sont soumises à la personne à chaque fois (`alwaysAsk`). Ni suppression, ni schéma, ni
   * formule : ces outils n'existent pas.
   */
  {
    key: "grist",
    title: "Grist",
    vendor: "La Suite numérique",
    summary:
      "Tableaux Grist des organisations accessibles à la personne. Elle peut lire, ajouter et mettre à jour des enregistrements. Chaque écriture lui est soumise.",
    personalSummary:
      "Vos tableaux Grist. Vous pouvez lire, ajouter et mettre à jour des enregistrements dans les organisations auxquelles vous avez accès. Chaque écriture vous est soumise.",
    host: null,
    configuredBy: "grist",
    path: "/api",
    transport: "grist",
    // La clé du compte de service, lue dans la configuration à chaque appel : ni base, ni coffre.
    auth: Object.freeze({ kind: "deployment-config" }),
    writeTools: Object.freeze(["add_records", "update_records"]),
    /*
     * Tous les outils de `grist.ts` qui ne font que lire. Un outil ajouté plus tard au transport est
     * une écriture tant qu'il n'est pas nommé ici.
     */
    readTools: Object.freeze(["list_documents", "list_tables", "read_records"]),
    alwaysAsk: Object.freeze(["add_records", "update_records"]),
    alwaysAskReasons: Object.freeze({
      add_records: GRIST_WRITE_REASON,
      update_records: GRIST_WRITE_REASON,
    }),
    /*
     * `docId` est toujours donné : une écriture que la carte ne montrerait pas en entier est donc
     * toujours refusée avant elle. La personne ne valide jamais un tableau coupé.
     */
    shownWholeWhen: Object.freeze({
      add_records: "docId",
      update_records: "docId",
    }),
    docsUrl: "https://support.getgrist.com/api/",
  },
  /*
   * Escouade (#5) : la boîte de chaque agent sur la messagerie de l'organisation, par IMAP et SMTP
   * (Zimbra, BlueMind, Exchange sur site). Servie dans le processus (`messagerie.ts`), comme Grist.
   *
   * L'hôte est un nom fixe, comme celui de SearXNG : les adresses des serveurs sont relues dans la
   * configuration à chaque appel (`messagerie-config.ts`), et l'entrée n'est offerte que quand elle
   * est posée et valide (`catalogueOffered`). Aucune adresse ne se saisit à l'ajout.
   *
   * L'accès est celui de la personne qui demande, dans le coffre (`person-vault`), jamais celui du
   * propriétaire d'un collègue IA d'équipe (`askerAccountOnly`), et seulement pendant sa session
   * (`sessionOnly`). Chaque envoi lui est soumis (`alwaysAsk`), en entier sur la carte
   * (`shownWholeWhen`), et seulement vers les domaines de l'organisation (`refusalBeforeApproval`).
   * Ni transfert, ni pièce jointe envoyée, ni suppression : ces outils n'existent pas. Une pièce
   * jointe reçue se lit sur place (`read_attachment`, #295), et ne part nulle part, OCR compris.
   */
  {
    key: "messagerie",
    title: "Messagerie",
    vendor: "Messagerie de l'organisation",
    summary:
      "La boîte de la personne qui demande, sur la messagerie de l'organisation (IMAP et SMTP) : chercher, lire, résumer, préparer un brouillon, classer, et envoyer dans l'organisation après sa validation.",
    personalSummary:
      "Votre boîte sur la messagerie de l'organisation : chercher, lire, résumer, préparer un brouillon, classer, et envoyer dans l'organisation après votre validation.",
    host: "builtin://messagerie",
    path: "/",
    transport: "messagerie",
    auth: Object.freeze({ kind: "person-vault" }),
    writeTools: Object.freeze(["create_draft", "move_mail", "send_mail"]),
    /*
     * Tous les outils de `messagerie.ts` qui ne font que lire. Un outil ajouté plus tard au transport
     * est une écriture tant qu'il n'est pas nommé ici.
     */
    readTools: Object.freeze([
      "list_folders",
      "search_mail",
      "read_mail",
      "read_attachment",
      "summarize_mail",
    ]),
    alwaysAsk: Object.freeze(["send_mail"]),
    alwaysAskReasons: Object.freeze({ send_mail: MESSAGERIE_ENVOI_RAISON }),
    // `to` est toujours donné : un envoi que la carte ne montrerait pas en entier est refusé avant elle.
    shownWholeWhen: Object.freeze({ send_mail: "to" }),
    askerAccountOnly: true,
    sessionOnly: true,
    docsUrl: "",
    guide: Object.freeze({
      page: "administrateurs" as const,
      section: "Brancher la messagerie (IMAP et SMTP)",
    }),
  },
  /*
   * Escouade (#1051) : l'agenda de chaque agent, par CalDAV (OX App Suite pour La Suite de l'État,
   * Calendars pour la Suite territoriale, BlueMind, SOGo, Nextcloud…). Servi dans le processus
   * (`caldav.ts`), comme la messagerie.
   *
   * L'hôte est un nom fixe : l'adresse du serveur est relue dans la configuration à chaque appel
   * (`agenda-config.ts`), et l'entrée n'est offerte que quand elle est posée et valide. L'accès est
   * celui de la personne qui demande, dans le coffre (`person-vault`), et seulement pendant sa
   * session. Chaque écriture lui est soumise (`alwaysAsk`), en entier sur la carte : le rappel sans
   * invité, l'invitation avec. Ni modification, ni suppression, ni réponse à une invitation : ces
   * outils n'existent pas.
   */
  {
    key: "agenda",
    title: "Agenda",
    vendor: "Agenda de l'organisation",
    summary:
      "L'agenda de la personne qui demande, sur le serveur d'agenda de l'organisation (CalDAV) : lire ses événements et ses disponibilités, inscrire un rappel ou une invitation après sa validation.",
    personalSummary:
      "Votre agenda sur le serveur de l'organisation (CalDAV) : lire vos événements et vos disponibilités, inscrire un rappel ou une invitation après votre validation.",
    host: "builtin://agenda",
    path: "/",
    transport: "caldav",
    auth: Object.freeze({ kind: "person-vault" }),
    writeTools: Object.freeze(["create_reminder", "create_invitation"]),
    /*
     * Tous les outils de `caldav.ts` qui ne font que lire. Un outil ajouté plus tard au transport est
     * une écriture tant qu'il n'est pas nommé ici.
     */
    readTools: Object.freeze([
      "list_calendars",
      "list_events",
      "find_free_slots",
    ]),
    alwaysAsk: Object.freeze(["create_reminder", "create_invitation"]),
    alwaysAskReasons: Object.freeze({
      create_reminder: `Le rappel est inscrit dans votre agenda, sans invité : aucune invitation ne part. Chaque inscription vous est soumise. ${ANCIENNE_ENTREE_RESTE}`,
      create_invitation: `Le serveur d'agenda peut envoyer l'invitation aux invités dès que l'événement est créé. Chaque invitation vous est soumise. ${ANCIENNE_ENTREE_RESTE}`,
    }),
    // `calendar` est toujours donné : une écriture que la carte ne montrerait pas en entier est refusée avant elle.
    shownWholeWhen: Object.freeze({
      create_reminder: "calendar",
      create_invitation: "calendar",
    }),
    askerAccountOnly: true,
    sessionOnly: true,
    docsUrl: "https://www.rfc-editor.org/rfc/rfc4791",
    guide: Object.freeze({
      page: "administrateurs" as const,
      section: "Brancher l'agenda (CalDAV)",
    }),
  },
  /*
   * Escouade (#11) : la recherche documentaire dans les collections Albert du compte du déploiement.
   * Servie dans le processus (`albert-collections.ts`), comme Grist et la messagerie.
   *
   * L'adresse et la clé sont celles des modèles (`OPENAI_BASE_URL`, `OPENAI_API_KEY`,
   * `albert-config.ts`), relues à chaque appel : l'entrée n'est offerte que quand elles sont posées et
   * valides (`catalogueOffered`). L'hôte est un nom fixe, comme celui de la messagerie : aucune
   * adresse ne se saisit, et celle de la ligne n'est jamais composée.
   *
   * UNE COLLECTION, UN OUTIL (`search_collection_<id>`), lu chez Albert quand un administrateur ajoute
   * l'application ou relit ses outils : l'accord d'un outil à un collègue IA est l'accord de la
   * collection. Sans accord, rien ne part. La clé est celle du déploiement (`deployment-config`) :
   * seul un administrateur accorde (`ownerGrantsOf`). Des lectures seulement : chaque outil est listé
   * `effect: "read"`, et la liste ne peut pas nommer ses lectures d'avance (`readTools`), puisque les
   * noms sont ceux des collections ; `writeTools` est vide.
   */
  {
    key: "albert",
    title: "Collections Albert",
    vendor: "Albert (DINUM)",
    summary:
      "Recherche dans les collections de documents du compte Albert de ce déploiement : une collection par outil, accordée par un administrateur à chaque collègue IA. Lecture seule.",
    host: "builtin://albert",
    path: "/",
    transport: "albert-collections",
    // La clé des modèles, lue dans la configuration à chaque appel : ni base, ni coffre.
    auth: Object.freeze({ kind: "deployment-config" }),
    writeTools: Object.freeze([]),
    docsUrl: "https://albert.api.etalab.gouv.fr/docs",
    guide: Object.freeze({
      page: "administrateurs" as const,
      section: "Brancher les collections Albert",
    }),
  },
  {
    key: "routines",
    title: "Routines",
    // Escouade (#118) : le produit du paquet, lu à l'appel ; le catalogue est figé à l'import.
    get vendor() {
      return productName();
    },
    summary:
      "Standing instructions a Bot runs on a schedule, as whoever scheduled them.",
    personalSummary: "Standing instructions your Bots run on a schedule.",
    // First-party and in-process: no host to dial, no credential to hold. Always on, for every Bot.
    host: "builtin://routines",
    path: "/",
    transport: "builtin-routines",
    auth: Object.freeze({ kind: "builtin" }),
    writeTools: Object.freeze([
      "create_routine",
      "update_routine",
      "delete_routine",
      "create_trigger",
      "pause_trigger",
      "resume_trigger",
      "delete_trigger",
      "create_goal",
      "update_goal",
      "run_goal",
      "pause_goal",
      "resume_goal",
      "complete_goal",
    ]),
    docsUrl: "",
    guide: Object.freeze({ page: "routines" as const }),
  },
]);

const BY_KEY = new Map(CATALOGUE.map((entry) => [entry.key, entry]));

/** Compiled once from the frozen source strings above. Never from anything a caller supplied. */
const PATTERNS = new Map(
  CATALOGUE.filter((entry) => entry.hostPattern !== undefined).map((entry) => [
    entry.key,
    new RegExp(entry.hostPattern as string),
  ]),
);

/**
 * Which kind of credential this entry's server record may be pointed at, or null when it takes none
 * from the caller.
 *
 * Beside the entry rather than at the call site, because it is a property of the vendor's auth and
 * not of the request. `deployment-bearer` is the only kind that means "one token this deployment
 * holds for this server", which is what `mcp` names in the vault. A `user-oauth` server is answered
 * with the asker's own grant and its OAuth client is registered through its own call, which mints
 * the credential itself, so an id offered when the server is added is never the right one whatever
 * kind it names. A server needing no credential takes none.
 */
export function serverCredentialKind(entry: CatalogueEntry): "mcp" | null {
  // Escouade : `deployment-config` n'en prend aucune non plus, sa clé est celle de la configuration.
  return entry.auth.kind === "deployment-bearer" ? "mcp" : null;
}

/** The header this entry's deployment token is sent in, when it is not `Authorization`. */
export function tokenHeaderFor(
  entry: CatalogueEntry | null,
): string | undefined {
  return entry?.auth.kind === "deployment-bearer"
    ? entry.auth.header
    : undefined;
}

export function catalogueEntry(key: string): CatalogueEntry | null {
  return BY_KEY.get(key) ?? null;
}

/**
 * Escouade : les fournisseurs de recherche sur le web public, tous hors de l'Union européenne.
 * Leurs entrées, avec ou sans clé, ne sont offertes que si l'exploitant les nomme dans
 * `OPENBOT_WEB_RESEARCH_VENDORS` (par exemple `parallel,exa`). Sans elle, ni l'écran des
 * connecteurs, ni l'ajout, ni l'édition personnelle au premier démarrage ne les proposent.
 */
export const WEB_RESEARCH_VENDORS: readonly string[] = Object.freeze([
  "parallel",
  "exa",
  "firecrawl",
]);

/**
 * Escouade : le fournisseur de recherche hébergé dans le déploiement lui-même. Son entrée n'est
 * offerte que si l'exploitant donne son adresse interne dans `SEARXNG_URL`, recevable
 * (`./searxng-address.ts`). Absente, vide ou mal écrite : fermée, comme les trois autres.
 */
export const SEARXNG_VENDOR = "searxng";

/**
 * Escouade (#205, spec 08 §4) : la variable où l'exploitant nomme, par leur clé, les applications du
 * catalogue qu'il ouvre (`notion`, `google-drive`, séparées par des virgules ou des espaces, #996).
 */
export const CATALOGUE_APPS_VARIABLE = "OPENBOT_CATALOGUE_APPS";

/**
 * Escouade (#205) : les entrées du catalogue que seul l'exploitant ouvre, par leur clé dans
 * `OPENBOT_CATALOGUE_APPS`. Sans elle, ni l'écran des applications, ni l'ajout, ni l'édition
 * personnelle ne les proposent, et une ligne déjà en base n'appelle plus son fournisseur
 * ({@link catalogueAppRefusal}). Après l'exploitant, c'est encore un administrateur qui les ajoute.
 */
export const OPERATOR_OPENED_APPS: readonly string[] = Object.freeze([
  "google-drive",
  "notion",
]);

/**
 * Escouade (#873, spec 29 §6) : la variable où l'exploitant nomme les sources publiques de l'État
 * qu'il ouvre, par leur nom (`donnees-ouvertes`, séparés par des virgules ou des espaces depuis #1577).
 * Absente ou vide : aucune.
 */
export const PUBLIC_SOURCES_VARIABLE = "OPENBOT_PUBLIC_SOURCES";

/**
 * Escouade (#873, spec 29) : les entrées du catalogue qu'ouvre une source publique, par leur clé, et
 * le nom de cette source dans `OPENBOT_PUBLIC_SOURCES`. Un nom ouvre toutes les voies vers les mêmes
 * données, d'un seul interrupteur. Depuis #879, `donnees-ouvertes` n'ouvre plus que l'application
 * « Données ouvertes » (#874) : l'entrée du serveur MCP officiel est retirée (spec 29 question 8).
 * Fermées sans la variable, comme le veut la règle du fork (spec 08).
 */
export const PUBLIC_SOURCES: ReadonlyMap<string, string> = new Map([
  ["donnees-ouvertes", "donnees-ouvertes"],
  // Escouade (#1785) : nommer Légifrance ne suffit pas, il lui faut aussi les clés de PISTE
  // ({@link legifranceManque}).
  ["legifrance", "legifrance"],
]);

/**
 * Escouade (#1577) : les noms écrits dans `OPENBOT_PUBLIC_SOURCES`, tels qu'écrits, séparés par des
 * virgules ou des espaces comme les clés de `OPENBOT_CATALOGUE_APPS` (#996). Absente ou vide : aucun.
 */
function publicSourcesWritten(
  environment: Record<string, string | undefined>,
): string[] {
  return (environment[PUBLIC_SOURCES_VARIABLE] ?? "")
    .split(/[\s,]+/)
    .filter((name) => name !== "");
}

/** Si l'exploitant a nommé cette source dans `OPENBOT_PUBLIC_SOURCES` (casse libre). */
function publicSourceNamed(
  environment: Record<string, string | undefined>,
  source: string,
): boolean {
  return publicSourcesWritten(environment).some(
    (written) => written.toLowerCase() === source,
  );
}

/**
 * Escouade (#1785, spec 25 §1) : ce qui manque à ce déploiement pour ouvrir Légifrance, par le nom des
 * variables, jamais leur valeur ; vide quand elle est ouverte. Trois conditions, toutes écrites par
 * l'exploitant : les deux clés de son application PISTE, et `legifrance` dans `OPENBOT_PUBLIC_SOURCES`.
 * Une clé posée ne suffit pas (elle sert aussi à Judilibre), ni le nom sans la clé.
 */
function legifranceManque(
  environment: Record<string, string | undefined>,
): string[] {
  return [
    ...variablesPisteManquantes(environment),
    ...(publicSourceNamed(environment, "legifrance")
      ? []
      : [`« legifrance » dans ${PUBLIC_SOURCES_VARIABLE}`]),
  ];
}

/**
 * Escouade (#1577) : l'avertissement du démarrage quand `OPENBOT_PUBLIC_SOURCES` nomme une source que
 * le code ne connaît pas, ou null. Un tel nom n'ouvre rien : `données-ouvertes` accentué ou
 * `donnees_ouvertes` laissaient « Données ouvertes » absente des applications, sans un mot. Les noms
 * inconnus seuls, tels qu'écrits, et les noms admis : rien d'autre de l'environnement. Un
 * avertissement, comme celui de `OPENBOT_CATALOGUE_APPS` (#996), pas un refus du démarrage.
 */
export function publicSourcesWarning(
  environment: Record<string, string | undefined> = process.env,
): {
  type: "public-sources-unknown";
  variable: typeof PUBLIC_SOURCES_VARIABLE;
  names: string[];
  message: string;
} | null {
  const admitted = [...new Set(PUBLIC_SOURCES.values())];
  // Une fois chacun, sans égard à la casse comme la lecture, sous sa première orthographe.
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const name of publicSourcesWritten(environment)) {
    const folded = name.toLowerCase();
    if (admitted.includes(folded) || seen.has(folded)) continue;
    seen.add(folded);
    unknown.push(name);
  }
  if (unknown.length < 1) return null;
  return {
    type: "public-sources-unknown",
    variable: PUBLIC_SOURCES_VARIABLE,
    names: unknown,
    message: `${PUBLIC_SOURCES_VARIABLE} nomme des sources inconnues, ignorées : ${unknown.join(", ")}. Noms admis : ${admitted.join(", ")}.`,
  };
}

/** Si `name` est nommé dans cette liste écrite par l'exploitant (virgules, casse et espaces libres). */
function namedIn(list: string | undefined, name: string): boolean {
  return (list ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .includes(name);
}

/**
 * Escouade (#996) : les clés écrites dans `OPENBOT_CATALOGUE_APPS`, telles qu'écrites, séparées par
 * des virgules ou des espaces comme celles de `OPENBOT_UPSTREAM_FEATURES` (#987). Absente ou vide :
 * aucune. `OPENBOT_CATALOGUE_APPS="notion google-drive"` ouvre donc les deux.
 */
function catalogueAppsWritten(
  environment: Record<string, string | undefined>,
): string[] {
  return (environment[CATALOGUE_APPS_VARIABLE] ?? "")
    .split(/[\s,]+/)
    .filter((key) => key !== "");
}

/** Si l'exploitant a nommé cette application dans `OPENBOT_CATALOGUE_APPS` (casse libre). */
function catalogueAppNamed(
  environment: Record<string, string | undefined>,
  key: string,
): boolean {
  return catalogueAppsWritten(environment).some(
    (written) => written.toLowerCase() === key,
  );
}

/**
 * Escouade (#996) : l'avertissement du démarrage quand `OPENBOT_CATALOGUE_APPS` nomme une clé que le
 * catalogue ne connaît pas, ou null. Une telle clé n'ouvre rien : c'est une faute de frappe le plus
 * souvent, et sans un mot l'application que l'exploitant voulait ouvrir resterait fermée. Les clés
 * inconnues seules, telles qu'écrites, et les clés admises : rien d'autre de l'environnement.
 *
 * Un avertissement, pas un refus du démarrage comme pour `OPENBOT_UPSTREAM_FEATURES` : refuser
 * attend une décision (#996).
 */
export function catalogueAppsWarning(
  environment: Record<string, string | undefined> = process.env,
): {
  type: "catalogue-apps-unknown";
  variable: typeof CATALOGUE_APPS_VARIABLE;
  keys: string[];
  message: string;
} | null {
  // Une fois chacune, sans égard à la casse comme la lecture, sous sa première orthographe.
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const key of catalogueAppsWritten(environment)) {
    const folded = key.toLowerCase();
    if (OPERATOR_OPENED_APPS.includes(folded) || seen.has(folded)) continue;
    seen.add(folded);
    unknown.push(key);
  }
  if (unknown.length === 0) return null;
  return {
    type: "catalogue-apps-unknown",
    variable: CATALOGUE_APPS_VARIABLE,
    keys: unknown,
    message: `${CATALOGUE_APPS_VARIABLE} nomme des applications inconnues, ignorées : ${unknown.join(", ")}. Clés admises : ${OPERATOR_OPENED_APPS.join(", ")}.`,
  };
}

/** Si cette entrée est offerte par ce déploiement. Lu à chaque appel, jamais mis en cache. */
export function catalogueOffered(
  entry: CatalogueEntry,
  environment: Record<string, string | undefined> = process.env,
): boolean {
  // Escouade (#118) : une entrée intégrée (les Routines) est toujours offerte. Son fournisseur est le
  // nom du produit, que le paquet choisit : il ne doit jamais la fermer en tombant sur un fournisseur
  // de recherche (« Exa », « SearXNG »…).
  if (entry.auth.kind === "builtin") return true;
  // Escouade (#205) : Google Drive et Notion, fermés tant que l'exploitant ne les nomme pas.
  if (OPERATOR_OPENED_APPS.includes(entry.key))
    return catalogueAppNamed(environment, entry.key);
  // Escouade (#1785) : Légifrance demande son nom ET les clés de PISTE. Avant la ligne des sources
  // publiques, à qui le nom suffit, et donc avant le défaut ouvert de la fin.
  if (entry.transport === "legifrance")
    return legifranceManque(environment).length === 0;
  // Escouade (#873) : une source publique de l'État, fermée tant que l'exploitant ne nomme pas sa
  // source dans OPENBOT_PUBLIC_SOURCES. Avant le défaut ouvert de la fin.
  const publicSource = PUBLIC_SOURCES.get(entry.key);
  if (publicSource !== undefined)
    return publicSourceNamed(environment, publicSource);
  // Escouade (#5) : la messagerie, fermée tant que sa configuration manque ou ne vaut rien.
  if (entry.transport === "messagerie")
    return messagerieFor(environment) !== null;
  // Escouade (#1051) : l'agenda CalDAV, fermé tant que son adresse manque ou ne vaut rien.
  if (entry.transport === "caldav") return agendaFor(environment) !== null;
  // Escouade (#11) : les collections Albert, fermées tant que l'adresse ou la clé d'Albert manque ou
  // ne vaut rien.
  if (entry.transport === "albert-collections")
    return albertFor(environment) !== null;
  const vendor = entry.vendor.toLowerCase();
  if (vendor === SEARXNG_VENDOR) return searxngEndpoint(environment) !== null;
  if (!WEB_RESEARCH_VENDORS.includes(vendor)) return true;
  return namedIn(environment.OPENBOT_WEB_RESEARCH_VENDORS, vendor);
}

/**
 * Escouade (#205) : la raison de ne rien envoyer au fournisseur d'une application que l'exploitant
 * n'a pas ouverte ({@link OPERATOR_OPENED_APPS}), ou null si elle l'est ou n'en est pas une. Lue par
 * l'appel d'un outil et la relecture des outils (par {@link closedEntryRefusal}), et par la connexion
 * d'un compte et son retour, qui ne passent pas par là : ni enregistrement du client, ni page de
 * consentement, ni échange du code. Le modèle et l'administrateur lisent la même phrase.
 */
export function catalogueAppRefusal(
  entry: CatalogueEntry | null | undefined,
  environment: Record<string, string | undefined> = process.env,
): string | null {
  if (!entry || !OPERATOR_OPENED_APPS.includes(entry.key)) return null;
  if (catalogueOffered(entry, environment)) return null;
  return `${entry.title} est fermé sur ce déploiement : l'exploitant ne l'a pas nommé dans ${CATALOGUE_APPS_VARIABLE}. Rien n'a été envoyé.`;
}

/**
 * Escouade (#873) : la raison de ne rien envoyer à une source publique de l'État que l'exploitant
 * n'a pas ouverte ({@link PUBLIC_SOURCES}), ou null si elle l'est ou n'en est pas une. Le modèle et
 * l'administrateur lisent la même phrase, qui nomme la source et la variable.
 */
export function publicSourceRefusal(
  entry: CatalogueEntry | null | undefined,
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const source = entry ? PUBLIC_SOURCES.get(entry.key) : undefined;
  if (!entry || source === undefined) return null;
  return catalogueOffered(entry, environment)
    ? null
    : `${entry.title} est fermé sur ce déploiement : l'exploitant n'a pas nommé « ${source} » dans ${PUBLIC_SOURCES_VARIABLE}. Rien n'a été envoyé.`;
}

/** « a », « a et b », « a, b et c ». */
function enumeration(noms: readonly string[]): string {
  return noms.length < 2
    ? noms.join("")
    : `${noms.slice(0, -1).join(", ")} et ${noms.at(-1)}`;
}

/** Le catalogue que ce déploiement offre : le catalogue figé, moins ce qui n'est pas ouvert. */
export function offeredCatalogue(
  environment: Record<string, string | undefined> = process.env,
): CatalogueEntry[] {
  return CATALOGUE.filter((entry) => catalogueOffered(entry, environment));
}

/**
 * Escouade : la raison de ne pas appeler le fournisseur d'un connecteur déjà en base dont l'entrée
 * n'est plus offerte (`catalogueOffered`), ou null s'il peut l'être. Une telle ligne, ajoutée avant
 * la règle ou par l'édition personnelle à son premier démarrage, reste affichée, mais ni ses outils
 * ni leur relecture ne partent chez le fournisseur tant que l'exploitant ne l'a pas nommé.
 */
export function closedEntryRefusal(
  entry: CatalogueEntry | null,
  environment: Record<string, string | undefined> = process.env,
  /**
   * Qui lit la phrase : le modèle, à qui un appel refusé la rend après `Refused.`, ou
   * l'administrateur, dans Administration > Applications (relecture des outils, ajout de
   * l'application). Grist (spec 05) et la messagerie (#5) leur disent deux choses différentes.
   */
  reader: "model" | "admin" = "model",
): string | null {
  // Escouade : Grist est fermé tant que sa configuration manque ou ne vaut rien. La phrase nomme la
  // variable en cause.
  if (entry?.configuredBy === "grist") {
    const cause = gristSetupCause(environment);
    if (cause)
      return reader === "admin"
        ? gristClosedForAdmin(cause, environment)
        : gristClosedForModel(cause);
  }
  // Escouade : La Suite est fermée tant que sa configuration manque ou ne vaut rien.
  if (entry?.configuredBy === "lasuite") {
    const refusal = laSuiteSetupRefusal(environment);
    if (refusal) return `${refusal} Nothing was sent to Docs.`;
  }
  // Escouade (#76) : Fichiers de même, avec sa propre configuration.
  if (entry?.configuredBy === "lasuite-drive") {
    const refusal = laSuiteDriveSetupRefusal(environment);
    if (refusal) return `${refusal} Nothing was sent to Drive.`;
  }
  // Escouade (#5) : la messagerie est fermée tant que sa configuration manque ou ne vaut rien. La
  // phrase nomme la variable en cause.
  if (entry?.transport === "messagerie") {
    const cause = messagerieSetupCause(environment);
    if (!cause) return null;
    return reader === "admin"
      ? messagerieFermeePourLAdministrateur(cause, productName())
      : messagerieFermeePourLeModele(cause);
  }
  // Escouade (#1051) : l'agenda CalDAV, de même.
  if (entry?.transport === "caldav") {
    const cause = agendaSetupCause(environment);
    if (!cause) return null;
    return reader === "admin"
      ? agendaFermePourLAdministrateur(cause, productName())
      : agendaFermePourLeModele(cause);
  }
  // Escouade (#11) : les collections Albert sont fermées tant que l'adresse ou la clé d'Albert
  // manque ou ne vaut rien. La phrase nomme la variable en cause.
  if (entry?.transport === "albert-collections") {
    const cause = albertSetupCause(environment);
    if (!cause) return null;
    return reader === "admin"
      ? albertClosedForAdmin(cause)
      : albertClosedForModel(cause);
  }
  // Escouade (#1785) : Légifrance dit chaque variable qui manque. Le modèle et l'administrateur lisent
  // la même phrase, comme pour les autres sources publiques.
  if (entry?.transport === "legifrance") {
    const manque = legifranceManque(environment);
    return manque.length === 0
      ? null
      : `${entry.title} est fermé sur ce déploiement : il manque ${enumeration(manque)}. Rien n'a été envoyé.`;
  }
  if (!entry || catalogueOffered(entry, environment)) return null;
  // Escouade (#205) : Google Drive et Notion, que l'exploitant n'a pas nommés.
  const app = catalogueAppRefusal(entry, environment);
  if (app) return app;
  // Escouade (#873) : une source publique de l'État que l'exploitant n'a pas nommée.
  const closedSource = publicSourceRefusal(entry, environment);
  if (closedSource) return closedSource;
  if (entry.vendor.toLowerCase() === SEARXNG_VENDOR)
    return `${entry.title} is closed on this deployment: ${SEARXNG_URL_VARIABLE} is not set to a usable address, so nothing was sent.`;
  return `${entry.title} is closed on this deployment: its vendor is not named in OPENBOT_WEB_RESEARCH_VENDORS, so nothing was sent to it.`;
}

/**
 * Escouade (#996) : la raison de ne pas appeler une ligne sans entrée au catalogue (ajoutée par
 * adresse) posée sur l'hôte de Notion ou de Google Drive (`askerAccountOnlyEntryAt`, tout
 * `googleapis.com` compris), tant que l'exploitant ne les a pas nommés dans `OPENBOT_CATALOGUE_APPS` ;
 * null sinon. La même phrase que leur entrée ({@link catalogueAppRefusal}).
 *
 * L'ajout par adresse refuse ces hôtes (`customUrlRefusal`), mais seulement à l'ajout : une ligne
 * posée avant la règle n'a pas d'entrée au catalogue, et {@link closedEntryRefusal} la laissait
 * passer. L'appel d'un outil et la relecture la demandent après `closedEntryRefusal`. Une ligne du
 * catalogue garde sa porte à elle : celle-ci ne regarde que les lignes sans entrée.
 */
export function closedAddressRefusal(
  row: { url: string },
  entry: CatalogueEntry | null,
  environment: Record<string, string | undefined> = process.env,
): string | null {
  if (entry) return null;
  let host: string;
  try {
    host = new URL(row.url).hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    return null;
  }
  const app = askerAccountOnlyEntryAt(host, environment);
  return app ? catalogueAppRefusal(app, environment) : null;
}

/**
 * Escouade : ce que lit l'administrateur d'une application dont la clé est dans la configuration du
 * serveur (`deployment-config`, Grist) quand cette configuration manque : les variables à poser,
 * pas une page où ajouter un jeton. La messagerie (#5) aussi : ses adresses et ses domaines sont dans
 * la configuration, les accès de chaque personne dans le coffre. Null pour toute autre entrée, ou
 * quand la configuration est là.
 */
export function configurationRefusal(
  entry: CatalogueEntry | null | undefined,
  environment: Record<string, string | undefined> = process.env,
): string | null {
  return entry?.auth.kind === "deployment-config" ||
    entry?.transport === "messagerie" ||
    entry?.transport === "caldav"
    ? closedEntryRefusal(entry, environment, "admin")
    : null;
}

/**
 * The summary a person reads in this edition: the personal one where the entry has one and the
 * personal edition is running, the team one everywhere else. For the browser only; nothing a model
 * reads goes through here.
 */
export function summaryFor(entry: CatalogueEntry): string {
  return currentEdition() === "personal"
    ? (entry.personalSummary ?? entry.summary)
    : entry.summary;
}

/**
 * Is this host one this entry is allowed to be pointed at?
 *
 * Compares the RAW host string, case-sensitively, and returns false for anything it does not
 * positively recognise. Every branch that cannot prove admissibility returns false rather than
 * falling through, because the failure mode of the opposite arrangement is a deployment reaching an
 * address nobody chose.
 */
export function hostAdmissible(
  entry: CatalogueEntry,
  host: string,
  environment: Record<string, string | undefined> = process.env,
): boolean {
  if (entry.host !== null) return entry.host === host;
  // Escouade : l'origine écrite par l'exploitant, et elle seule ; rien sans configuration.
  if (entry.configuredBy === "grist") {
    return gristDeploymentFor(environment)?.origin === host;
  }
  if (
    entry.configuredBy === "lasuite" ||
    entry.configuredBy === "lasuite-drive"
  ) {
    const origin = laSuiteOriginOf(entry, environment);
    return origin !== null && origin === host;
  }
  const pattern = PATTERNS.get(entry.key);
  if (!pattern) return false;
  return pattern.test(host);
}

/**
 * The URL this server is reached at, or null if the request is not admissible.
 *
 * `instanceHost` is only consulted for a per-instance vendor, and only after the pattern accepts it.
 * The path is always the catalogue's, never the caller's, so an admissible host cannot reach some
 * other endpoint on the same machine.
 */
export function resolveServerUrl(
  key: string,
  instanceHost?: string,
  environment: Record<string, string | undefined> = process.env,
): { url: string; entry: CatalogueEntry } | null {
  const entry = catalogueEntry(key);
  if (!entry || !catalogueOffered(entry, environment)) return null;

  // Escouade : pour Grist, l'origine de sa configuration ; celle d'un appelant n'est jamais lue.
  if (entry.configuredBy === "grist") {
    const origin = gristDeploymentFor(environment)?.origin ?? null;
    if (origin === null || !hostAdmissible(entry, origin, environment))
      return null;
    return { url: `${origin}${entry.path}`, entry };
  }

  // Escouade : pour La Suite, l'hôte de la configuration ; celui d'un appelant n'est jamais lu.
  const host =
    entry.configuredBy === "lasuite" || entry.configuredBy === "lasuite-drive"
      ? laSuiteOriginOf(entry, environment)
      : (entry.host ?? instanceHost ?? null);
  if (host === null) return null;
  if (!hostAdmissible(entry, host, environment)) return null;

  // The path is joined rather than concatenated blindly so a root path does not produce a double
  // slash, which some servers treat as a different route.
  const path = entry.path === "/" ? "" : entry.path;
  return { url: `${host}${path}`, entry };
}

/**
 * What this tool does, in the only two categories a policy author cares about.
 *
 * A RECORDED EFFECT MAY NARROW WHAT A BOT MAY DO AND MAY NEVER WIDEN IT. That is the criterion the
 * order below is built from, and it is why the reviewed write list is consulted FIRST. Both sources
 * are trusted to make an action a write; only the reviewed one is trusted to make an action a read
 * where the other says write. `writeTools` was read by a person before it shipped. A recorded effect
 * arrives from a vendor listing into a plain `text` column with no check constraint, so it is
 * whatever was last written there, by a refresh or by a hand on a psql prompt. A value in that column
 * therefore cannot take an action off the reviewed list.
 *
 * THREE SOURCES, CONSULTED IN THIS ORDER. Whether the server advertised the name at all: it did not,
 * the name came from a model and the answer is write, and nothing later overrides that. Then the
 * reviewed write list, which settles a name it holds as a write. Then what the vendor recorded, where
 * exactly `read` is a read and every other value it holds — a recorded write, an unrecognised label,
 * a different case, the empty string — is a write. Where the column holds nothing at all the reviewed
 * list finishes the job: an advertised name it declines to call a write is a read.
 *
 * Unknown counts as a write throughout. A server with no catalogue entry behind it is a write unless
 * the vendor recorded a read for that action — there is no reviewed list to consult, so an unlabelled
 * action of theirs has nothing saying it is safe. Escouade (#887) : ou sauf si un administrateur a
 * relu l'outil d'un serveur ajouté par adresse, que ce serveur déclare en lecture seule, et l'a
 * confirmé (`lectureConfirmee`) : c'est alors une personne qui le dit, pas le serveur.
 *
 * So there are two ways to earn a read, and both require somebody to have said so. Either the vendor
 * labelled the action a read and no reviewed list contradicts them, or the server advertised it and a
 * reviewed list declined to call it a write. Guessing permissively is recoverable only in those two
 * cases; everywhere else the answer is a write.
 */
export function classifyTool(
  entry: CatalogueEntry | null,
  toolName: string,
  advertised: boolean,
  /**
   * What the vendor said about this action when it was listed, or null when nothing did.
   *
   * Consulted AFTER the entry's write list, so it can only agree with review or add to it. It is the
   * only source that can exist for a broker's catalogue — Composio labels every one of Gmail's
   * sixty-three actions, and no reviewed list here could keep pace with several hundred apps that
   * change weekly — so where review said nothing it is the whole answer.
   *
   * PRESENCE, NOT TRUTHINESS, is what makes it consulted, and only the exact string `read` produces a
   * read. A recorded write, an unrecognised value, a different case and the EMPTY STRING are all
   * writes: the empty string is a value the column holds rather than a silence, and reading it as
   * "nothing was recorded" would send an advertised action no reviewed list names down the read
   * branch. Null and undefined are the column saying nothing, and fall through to the reviewed list.
   * So a column somebody typed into by hand, or a label a vendor adds later that this code has never
   * heard of, cannot widen what a Bot may do unasked.
   */
  recorded?: string | null,
  /**
   * Escouade (#887) : un administrateur a confirmé que cet outil d'un serveur ajouté par adresse ne
   * fait que lire, et la confirmation tient pour l'outil tel qu'il est enregistré maintenant
   * (`lectureConfirmeeTient` dans `lecture-confirmee.ts`). Lu seulement là où le serveur n'a pas
   * d'entrée de catalogue, après tout le reste : un nom jamais annoncé, une liste relue ou ce que
   * l'éditeur a enregistré (un `destructiveHint` est enregistré `write`) l'emportent sur elle.
   */
  lectureConfirmee = false,
): "read" | "write" {
  // A name the server never listed came from a model, and nothing reviewed says it only reads —
  // checked first, so neither later source can rescue a name that was never advertised.
  if (!advertised) return "write";
  // The reviewed list outranks the column, and only in this direction: a name a person reviewed as a
  // write stays a write whatever the listing recorded about it.
  if (entry?.writeTools.includes(toolName)) return "write";
  // An entry that names its reads names all of them, so anything else it advertises is a write.
  if (entry?.readTools && !entry.readTools.includes(toolName)) return "write";
  // Anything the column holds settles the rest. `typeof` rather than truthiness so the empty string
  // is treated as the value it is instead of as an absence of one.
  if (typeof recorded === "string")
    return recorded === "read" ? "read" : "write";
  // A server an administrator added by URL has no reviewed tool catalogue behind it, so nothing here
  // can say a tool of theirs only reads. Everything it offers is a write, unless a person who
  // administers this deployment read the tool and confirmed it (Escouade, #887).
  if (!entry) return lectureConfirmee ? "read" : "write";
  // Advertised, not on the reviewed write list, and nothing recorded. Two sources had the chance to
  // call it a write and neither did.
  return "read";
}

/**
 * Whether an advertised tool says it only reads: the question a check-in asks, and only a check-in.
 *
 * A CHECK-IN IS NOBODY'S TURN. It runs in the background and acts on nothing, so the one thing it
 * needs to know about a tool is whether calling it can change anything. Chat asks a different
 * question, which is whether to ask the person first, and {@link classifyTool} answers that one. The
 * two are kept apart on purpose: a check-in only ever reaches an app the person connected with their
 * own account (see `ServerAccess.ownCredential`), and for those the tool's own label is trusted here
 * while chat goes on answering exactly as it did.
 *
 * WHICH LABELS COUNT, in the order they are read:
 * - The server said it destroys something (`destructiveHint`, a broker's destructive flag), or a
 *   broker said nothing about it at all (`unclassified`): never. This wins over everything,
 *   including a read-only label beside it. See {@link mightDestroy}.
 * - A reviewed write list names it: never. A person read that list; a label is the vendor's.
 * - {@link classifyTool} calls it a read: a broker's own read label (Composio, Arcade), or a
 *   reviewed list that names it a read or declined to call it a write.
 * - The server marked it `readOnlyHint` (`declaredRead`, recorded at refresh and believed only here).
 *
 * Anything else has no read-only label, and a check-in is not offered it: it raises what it would
 * need done as an item for the person instead.
 */
export function labelledRead(
  entry: CatalogueEntry | null,
  toolName: string,
  tool: {
    /** What the vendor recorded for it, as `classifyTool` reads it. */
    effect: string | null;
    destructive: boolean;
    unclassified?: boolean;
    /** The server's own `readOnlyHint`, as the listing recorded it. */
    declaredRead: boolean;
  },
): boolean {
  if (mightDestroy(tool)) return false;
  if (entry?.writeTools.includes(toolName)) return false;
  if (classifyTool(entry, toolName, true, tool.effect) === "read") return true;
  return tool.declaredRead;
}

/**
 * Whether a background read must keep away from this tool: its vendor said it destroys something,
 * or a broker listed it and said nothing about what it does (`mcpTools.unclassified`). The second is
 * not a claim that it destroys anything, so it doesn't make a call always ask; it is only not a
 * claim that it doesn't.
 */
export function mightDestroy(tool: {
  destructive: boolean;
  unclassified?: boolean;
}): boolean {
  return tool.destructive || tool.unclassified === true;
}

/**
 * Whether a person reviewed this tool as a read: the one kind of call a task started from a
 * check-in makes without asking.
 *
 * A TASK ASKS BEFORE EVERY CHANGE, so what it runs unasked has to be a read by construction, not by
 * anybody's description of it. That leaves only the reviewed `readTools` list. Every other source
 * {@link labelledRead} accepts is a label: a server's `readOnlyHint` is the server describing itself,
 * and the MCP specification says a client must treat annotations as untrusted unless the server is
 * trusted; a broker's read tag is assigned best-effort from the action's description (Composio's
 * tool-tags page says so); and a name missing from a write list is an omission, which is how a tool
 * a vendor adds later would pass. Each of those is still a read for a check-in, which only reads.
 * In a task they ask, like any change.
 *
 * A destructive label, a broker's silence or a reviewed write still wins over the read list.
 */
export function reviewedRead(
  entry: CatalogueEntry | null,
  toolName: string,
  tool: { destructive: boolean; unclassified?: boolean },
): boolean {
  if (mightDestroy(tool) || !entry?.readTools) return false;
  if (entry.writeTools.includes(toolName)) return false;
  return entry.readTools.includes(toolName);
}

/**
 * Words that make a parameter name a credential, wherever they appear in it.
 *
 * A containment test rather than a list of exact names, because the exact-name version of this rule
 * refused `?token=` and accepted `?auth_token=`, `?api_token=`, `?session_token=` and every other
 * spelling one word away. An operator has no way to know which of those the check happens to hold,
 * so a rule that only refuses the names somebody thought of reads as a guard while behaving like a
 * gap.
 *
 * Not shared with `sensitiveKeys` in `audit.ts`: that module reaches the database and this function
 * deliberately imports nothing that does. The two also want different contents, since audit redacts
 * `content`, `prompt` and `result`, which are payload field names and mean nothing here.
 */
const CREDENTIAL_WORDS = [
  "token",
  "secret",
  "password",
  "passwd",
  "credential",
  "signature",
  "bearer",
];

/**
 * Names that are a credential on their own but are too short to contain safely.
 *
 * `sig` is the reason this list is separate from the one above: "design" contains it. These are
 * compared whole, so an ordinary word carrying the same three letters is left alone.
 */
const CREDENTIAL_NAMES = new Set([
  "auth",
  "authorization",
  "pass",
  "pwd",
  "sig",
]);

/**
 * Does this parameter name say it holds a credential?
 *
 * Names are compared with their separators dropped, so `api_key`, `apiKey` and `x-api-key` are one
 * question rather than three. A name ending in "key" is a credential and a name merely containing it
 * is not, which is what keeps `keyword` and `monkey` apart; "author" is likewise not "auth".
 *
 * It over-refuses in one direction on purpose. A parameter this rule misreads costs an operator a
 * rename, and one it misses is written to an append-only audit row that cannot be deleted.
 */
function readsAsCredential(name: string): boolean {
  const normalized = name.replaceAll(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (CREDENTIAL_NAMES.has(normalized) || normalized.endsWith("key")) {
    return true;
  }
  return CREDENTIAL_WORDS.some((word) => normalized.includes(word));
}

/**
 * Is this a URL an administrator may point the deployment at?
 *
 * A curated entry is reviewed in code; this is the other path, and it needs its own floor because
 * "add an MCP server" is otherwise a request-forgery primitive aimed at whatever the server can
 * reach: cloud metadata endpoints, databases on the same network, admin panels bound to localhost.
 * The rules are deliberately blunt.
 *
 * HTTPS only, because the credential is a bearer token and plaintext is not negotiable.
 * No address literals, localhost or internal suffixes, because those point at the deployment rather
 * than a vendor service.
 *
 * This is static URL validation: it checks the literal host string and scheme before storage. DNS
 * resolution and per-request network policy are separate deployment controls.
 */
/**
 * Les serveurs MCP internes que l'exploitant autorise (`MCP_ALLOWED_HOSTS`), en `hôte` ou `hôte:port`,
 * séparés par des virgules.
 *
 * Dans une administration, les serveurs MCP de Grist, Docs ou d'une messagerie sont sur le réseau
 * interne (`grist.ministere.local`, `grist-mcp:8000`) : la règle ci-dessous, faite pour des
 * fournisseurs publics, les refuse tous. Cette liste les ouvre un par un, par décision écrite de
 * l'exploitant, et pour ces hôtes seulement le http est admis. Vide, rien ne change.
 */
export function parseMcpAllowedHosts(value: string | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase().replace(/\.+$/, ""))
      .filter((entry) => entry.length > 0),
  );
}

/**
 * Escouade : le connecteur réservé au compte de chaque personne dont c'est l'hôte, ou null.
 *
 * Microsoft 365, Notion et Google Drive (#601) ne passent que par le compte de la personne qui
 * demande (`askerAccountOnly`). Pour Google Drive, c'est tout `googleapis.com` (`refusedDomain`).
 * Un serveur ajouté par URL sur leur hôte partirait avec le jeton que
 * l'administrateur a saisi, le même pour tout le monde : une intégration partagée, ou des droits
 * d'application sur toutes les boîtes. C'est exactement ce que ces connecteurs excluent.
 */
function askerAccountOnlyEntryAt(
  host: string,
  environment: Record<string, string | undefined> = process.env,
): CatalogueEntry | null {
  for (const entry of CATALOGUE) {
    if (!entry.askerAccountOnly) continue;
    // Escouade : l'hôte de Docs est celui de la configuration La Suite, quand il y en a une ; celui
    // de Fichiers, la sienne (#76), et son stockage objet aussi : un serveur ajouté par adresse sur
    // l'un ou l'autre partirait avec un jeton partagé là où Fichiers n'envoie que celui de la
    // personne, ou le contenu de ses fichiers.
    const pinned =
      entry.configuredBy === "lasuite" || entry.configuredBy === "lasuite-drive"
        ? laSuiteOriginOf(entry, environment)
        : entry.host;
    if (pinned === null) continue;
    if (new URL(pinned).hostname.toLowerCase() === host) return entry;
    const domain = entry.refusedDomain;
    if (domain && (host === domain || host.endsWith(`.${domain}`)))
      return entry;
    const storage =
      entry.configuredBy === "lasuite-drive"
        ? (laSuiteDriveFor(environment)?.storage?.origin ?? null)
        : null;
    if (storage !== null && new URL(storage).hostname.toLowerCase() === host)
      return entry;
  }
  return null;
}

export function customUrlRefusal(
  raw: string,
  allowedHosts: ReadonlySet<string> = parseMcpAllowedHosts(
    process.env.MCP_ALLOWED_HOSTS,
  ),
  environment: Record<string, string | undefined> = process.env,
): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That is not a URL.";
  }

  const listed =
    (url.protocol === "https:" || url.protocol === "http:") &&
    (allowedHosts.has(url.host.toLowerCase()) ||
      allowedHosts.has(url.hostname.toLowerCase()));

  if (url.protocol !== "https:" && !listed) {
    return "An MCP server must be reached over https.";
  }

  // Userinfo is not part of the host, so none of the host rules below would look at it, and what is
  // typed here is stored verbatim: addCustomServer writes the string into mcp_servers.url and into
  // the configuration.changed audit payload, whose redaction keys on the field name rather than the
  // value. A secret written this way would sit in the trail in clear text. The refusal deliberately
  // does not echo the URL back.
  if (url.username || url.password) {
    return "Put the credential in the token field rather than in the address.";
  }

  /*
   * The query is the other half of the same hole, and the fragment is the half after that.
   *
   * No host rule below reads either one, and both are stored and audited with the rest of the
   * string, so a token written here is as durable and as readable as one written into the userinfo.
   * The fragment never reaches the server at all, which is why it is not a request-forgery concern
   * and is still a disclosure one: what this rule is about is where the string ends up, not where
   * the request goes.
   *
   * The test is on the parameter name rather than on the presence of a query, because vendors
   * legitimately route and version with parameters. A floor that refused every one of them would be
   * one an operator works around rather than with, and an ordinary `#section` is left alone for the
   * same reason.
   */
  const hash = url.hash.replace(/^#/, "");
  const marker = hash.indexOf("?");
  const fragment =
    marker === -1 ? [hash] : [hash.slice(0, marker), hash.slice(marker + 1)];
  const named = [
    ...url.searchParams.keys(),
    ...fragment.flatMap((part) => [...new URLSearchParams(part).keys()]),
  ];
  if (named.some(readsAsCredential)) {
    return "Put the credential in the token field rather than in the address.";
  }

  // A trailing dot is the root-anchored spelling of the same name and resolves to the same place, so
  // they are stripped here rather than added to each comparison below. Without it "localhost."
  // misses the equality test, "vault.internal." misses the suffix tests, and "database." picks up
  // the dot that the single-label test keys on, so the fully qualified form of every name this
  // function refuses walks straight through it.
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");

  // Escouade : ni Microsoft Graph, ni Notion, ni Google Drive (#601), ni le Docs de la configuration
  // La Suite par une adresse saisie, même listée dans `MCP_ALLOWED_HOSTS` (voir
  // `askerAccountOnlyEntryAt`).
  const personal = askerAccountOnlyEntryAt(host, environment);
  if (personal) {
    return `That address is ${personal.title}'s, which only works with each person's own account. Add ${personal.title} from the apps list instead.`;
  }

  // Un hôte interne autorisé par l'exploitant : les règles d'hôte ci-dessous ne s'appliquent pas,
  // sauf l'adresse des identifiants du cloud, qu'aucune liste n'ouvre.
  if (listed) {
    return isNeverAllowedHostname(host)
      ? "That address holds this deployment's own cloud credentials."
      : null;
  }

  // Bracketed IPv6 arrives with the brackets already stripped by URL, so the colon test catches it.
  if (host.includes(":") || /^[0-9.]+$/.test(host)) {
    return "Give a hostname rather than an IP address.";
  }
  /*
   * The cloud metadata endpoint, by name rather than by luck.
   *
   * `metadata.goog` is Google's own short alias for it, published beside `metadata.google.internal`,
   * and it carries a dot and none of the suffixes below, so it read as an ordinary vendor name. The
   * long spelling was refused only incidentally, by the `.internal` test.
   *
   * Asked of the list browsing already uses rather than a second copy here. That list holds the
   * aliases somebody has already had to think about, including the ones Alibaba and ECS answer on,
   * and a new alias added there should not have to be remembered here as well.
   */
  if (isNeverAllowedHostname(host)) {
    return "That address holds this deployment's own cloud credentials.";
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return "That address is local to the deployment.";
  }
  if (
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.endsWith(".localdomain") ||
    // A service name in a cluster's internal DNS (`<service>.<namespace>.svc`). It carries dots and
    // none of the suffixes above, so without this it reads as an ordinary vendor name.
    host.endsWith(".svc") ||
    !host.includes(".")
  ) {
    return "That address is not reachable from outside this network.";
  }

  return null;
}
