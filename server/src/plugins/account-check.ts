// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type CatalogueEntry,
  laSuiteDriveFor,
  laSuiteFor,
  resolveServerUrl,
} from "./catalogue";
import { accountOfTool } from "./mcp";
import { connectedAccountsUrlFor } from "./oauth";
import {
  type OAuthClient,
  type RevocationFailure,
  revokeTokenOverHttp,
} from "./plugin-store/model";
import { type AccountOfAnswer, transportFor } from "./transport";

/**
 * Escouade (#74) : au retour d'un consentement, le compte que le fournisseur a rendu doit être celui
 * de la personne d'Escouade qui a commencé le parcours.
 *
 * LE TROU QUE CELA FERME. Le retour rangeait le jeton sous la personne de l'état scellé sans regarder
 * quel compte le fournisseur avait rendu. Sur un poste partagé où la session d'Alice est restée
 * ouverte chez le fournisseur d'identité, Bruno consentait sans se reconnecter, et le jeton d'Alice
 * (hors ligne, pour Docs) était rangé sous le nom de Bruno : son collègue IA lisait et créait avec le
 * compte d'Alice.
 *
 * Comparaison exacte, après minuscules et espaces retirés, de l'adresse de la personne (`users.email`)
 * avec chacune de celles que le fournisseur donne pour ce jeton. Le doute ferme : un fournisseur qui
 * ne répond pas, ne dit rien, ou un jeton d'accès absent font refuser la connexion, sous une autre
 * raison.
 *
 * Qui dit le compte, et comment ({@link accountReaderFor}) :
 * - Docs et Fichiers (#76) : leur transport, `GET users/me/` → `email`
 *   ({@link VendorTransport.accountOf}).
 * - Google Drive : son transport, `about.get` → `user.emailAddress`, avec le scope déjà accordé
 *   (`drive.readonly`). Google ne rend que l'adresse principale du compte : un alias, ou un compte
 *   Google à une autre adresse que celle d'Escouade, est refusé.
 * - Notion : servi par le transport MCP générique, il nomme dans le catalogue l'outil qui dit le
 *   compte (`accountTool: "notion-get-self"`) ; seul un compte de personne avec une adresse compte.
 *
 * Une entrée sans lecteur n'est pas vérifiée, et `oauth-callback-account.test.ts` tient cette liste.
 * Elle n'en compte qu'une, par décision :
 * - Microsoft 365 : Graph ne dit le compte (nom principal, alias) que par `GET /me`, qui demande la
 *   permission `User.Read`, que ce connecteur ne demande pas. L'ajouter obligerait chaque annuaire à
 *   consentir de nouveau : le pilotage l'a écarté le 2026-12-06. Le propriétaire du calendrier par
 *   défaut (`GET /me/calendar`) ne donne que l'adresse principale de la boîte : il refusait à tort un
 *   alias, un nom principal qui n'est pas cette adresse, et un compte sans boîte Exchange. Microsoft
 *   365 reste donc hors de cette vérification.
 */
export type AccountRefusal = "another_account" | "account_unknown";

/**
 * Escouade (#1415) : ce que rend {@link accountRefusal}. Un refus, ou `unknown_to_vendor` : le
 * fournisseur a refusé le jeton tout neuf parce qu'il ne connaît pas encore la personne (Docs et
 * Fichiers, avant sa première visite ; #1431, #1415). Pour le registre et la révocation, c'est un
 * compte inconnu ({@link refusalOf}) ; seule la page où revient la personne change
 * ({@link firstVisitUrlFor}).
 */
export type AccountCheck = AccountRefusal | "unknown_to_vendor";

type AccountReader = (connection: {
  url: string;
  token: string;
}) => Promise<AccountOfAnswer>;

/**
 * Le lecteur du compte pour cette entrée, ou undefined quand elle n'est pas vérifiée : celui de son
 * transport quand il en a un (Docs, Google Drive) ; pour une entrée servie par le transport MCP
 * générique, l'outil que le catalogue nomme (Notion). Le transport MCP n'en a pas lui-même : il ne
 * sait pas quel outil, chez un serveur quelconque, dit le compte.
 */
function accountReaderFor(entry: CatalogueEntry): AccountReader | undefined {
  const kind = entry.transport ?? "mcp";
  if (kind === "mcp") {
    const tool = entry.accountTool;
    return tool ? (connection) => accountOfTool(connection, tool) : undefined;
  }
  return transportFor(kind).accountOf;
}

/** Vrai quand le retour vérifie le compte rendu pour cette entrée. */
export function accountChecked(entry: CatalogueEntry): boolean {
  return accountReaderFor(entry) !== undefined;
}

const comparable = (address: string) => address.trim().toLowerCase();

export async function accountRefusal(input: {
  entry: CatalogueEntry;
  /** Le jeton d'accès que l'échange du code vient de rendre. Jamais rangé ni écrit. */
  accessToken: string | undefined;
  /** L'adresse de la personne d'Escouade, ou null quand elle n'en a pas. */
  personEmail: string | null;
  environment?: Record<string, string | undefined>;
}): Promise<AccountCheck | null> {
  const readAccount = accountReaderFor(input.entry);
  if (!readAccount) return null;

  const person = comparable(input.personEmail ?? "");
  if (person === "" || !input.accessToken) return "account_unknown";
  const resolved = resolveServerUrl(
    input.entry.key,
    undefined,
    input.environment,
  );
  if (!resolved) return "account_unknown";

  let addresses: AccountOfAnswer;
  try {
    addresses = await readAccount({
      url: resolved.url,
      token: input.accessToken,
    });
  } catch {
    return "account_unknown";
  }
  if (addresses === "unknown_to_vendor") return "unknown_to_vendor";
  if (!addresses || addresses.length === 0) return "account_unknown";
  return addresses.some((address) => comparable(address) === person)
    ? null
    : "another_account";
}

/**
 * Escouade (#1415) : le refus que le registre inscrit et dont dépend la révocation. Un compte que le
 * fournisseur ne connaît pas encore reste un compte inconnu (`account_unknown`) : il n'est pas
 * révoqué, car c'est celui de la personne, et chez Keycloak la révocation ferait tomber aussi sa
 * connexion à Docs ({@link refusedGrantIsRevoked}).
 */
export function refusalOf(check: AccountCheck): AccountRefusal {
  return check === "unknown_to_vendor" ? "account_unknown" : check;
}

/**
 * Escouade (#1415) : le code de la page où revient une personne que le fournisseur ne connaît pas
 * encore, pour chaque connecteur qui le dit. L'app a la même liste fermée et en tire sa phrase, avec
 * le lien vers le service (`connections.index.tsx`). Un connecteur absent revient à l'échec ordinaire.
 * Docs s'y ajoute avec #1431.
 */
const FIRST_VISIT_CODES: ReadonlyMap<string, string> = new Map([
  ["lasuite-docs", "first-visit-lasuite-docs"],
  ["lasuite-drive", "first-visit-lasuite-drive"],
]);

/**
 * Où le retour renvoie une personne que le fournisseur ne connaît pas encore : la page des
 * connexions, avec le code de ce connecteur (`?connected=first-visit-lasuite-drive`), ou l'échec
 * ordinaire pour un connecteur qui n'en a pas. Rien n'est rangé dans les deux cas.
 */
export function firstVisitUrlFor(
  appUrl: string | undefined,
  serverId: string,
): string {
  const failed = connectedAccountsUrlFor(appUrl, { failed: true });
  const code = FIRST_VISIT_CODES.get(serverId);
  return code
    ? failed.replace(/connected=failed$/, `connected=${code}`)
    : failed;
}

/**
 * Escouade (#313) : le code du refus pour chaque connecteur vérifié. Il nomme le fournisseur chez qui
 * vit le compte rendu, parce que c'est là que la personne doit agir : Google, Notion, ou le
 * fournisseur d'identité de l'administration pour Docs et Fichiers (ProConnect, Keycloak). L'app a la
 * même liste fermée et en tire sa phrase (`connections.index.tsx`) ; `other-account` seul reste pour
 * une entrée vérifiée que cette liste ne nommerait pas encore, et `oauth-callback-account.test.ts`
 * refuse qu'il y en ait une.
 *
 * Une `Map`, comme partout où la clé vient d'ailleurs : un objet répondrait `toString`.
 */
const OTHER_ACCOUNT_CODES: ReadonlyMap<string, string> = new Map([
  ["lasuite-docs", "other-account-identity-provider"],
  ["lasuite-drive", "other-account-identity-provider"],
  ["google-drive", "other-account-google"],
  ["notion", "other-account-notion"],
]);

/** Le code de refus de ce connecteur (voir {@link OTHER_ACCOUNT_CODES}). */
export function otherAccountCodeFor(serverId: string): string {
  return OTHER_ACCOUNT_CODES.get(serverId) ?? "other-account";
}

/**
 * Où le retour renvoie la personne quand le compte rendu n'est pas le sien : la page des connexions,
 * comme pour tout échec, avec son propre code (`?connected=other-account-google`, par exemple), que
 * l'app traduit en une phrase qui dit chez qui agir et quoi faire. Un code d'une liste fermée, jamais
 * une phrase ni un nom venu de l'adresse : rien de ce que l'adresse porte n'est affiché tel quel.
 */
export function otherAccountUrlFor(
  appUrl: string | undefined,
  serverId: string,
): string {
  return connectedAccountsUrlFor(appUrl, { failed: true }).replace(
    /connected=failed$/,
    `connected=${otherAccountCodeFor(serverId)}`,
  );
}

/**
 * Escouade (#341) : le jeton d'un consentement refusé n'est révoqué que quand le fournisseur a
 * POSITIVEMENT NOMMÉ UN AUTRE COMPTE (`another_account`). Arbitrage du pilote.
 *
 * POURQUOI PAS SUR UN COMPTE INCONNU. Révoquer agit sur le compte qui a consenti, pas sur ce seul
 * jeton : chez Google, tout l'accès que ce compte avait donné au projet d'Escouade tombe ; chez
 * Keycloak, toutes les connexions faites avec le même client depuis la même session SSO (le guide du
 * RSSI le dit). Quand le compte reste inconnu (`account_unknown` : `about.get` qui échoue un instant,
 * une personne sans adresse, une adresse qu'Escouade ne lit pas), ce compte peut être celui de la
 * personne elle-même, qui reconnecte : la révocation ferait tomber sa propre connexion déjà rangée. Le
 * jeton n'est alors ni rangé ni révoqué, et le registre le dit (`mcp.refused_grant_left_live`,
 * `why: account_unknown`) : il reste valable chez le fournisseur jusqu'à son expiration.
 */
export function refusedGrantIsRevoked(
  refusal: AccountRefusal,
): refusal is "another_account" {
  return refusal === "another_account";
}

/**
 * Escouade (#313) : ce qu'il advient, chez le fournisseur, du jeton d'un consentement refusé parce
 * qu'il appartient à un autre compte.
 *
 * `revoked` : le fournisseur a répondu 200 à la révocation (RFC 7009, 2.2 : il le rend aussi pour un
 * jeton qu'il ne connaît plus). Sinon `why`, un mot pour le registre : l'échec de la révocation
 * (`status_400`, `timeout`, `redirect`, `unreachable`), ou `no_revocation_url` quand ce fournisseur
 * n'a pas de point de révocation connu d'Escouade (Docs et Fichiers sans
 * `LASUITE_OIDC_REVOCATION_URL`). Jamais le jeton, le secret ni la réponse du fournisseur.
 */
export type RefusedGrantRevocation =
  | { revoked: true }
  | { revoked: false; why: RevocationFailure | "no_revocation_url" };

/**
 * Le point de révocation du fournisseur qui a délivré les jetons de cette entrée, ou null.
 *
 * - Docs et Fichiers : `LASUITE_OIDC_REVOCATION_URL`, sur l'hôte du point de jetons (vérifié par
 *   `lasuite.ts`), lue avec la configuration de chacun (#75).
 * - Google Drive et Notion : l'adresse épinglée dans le catalogue (`revokeUrl`). Pour Google,
 *   `oauth2.googleapis.com/revoke`, l'hôte de son point de jetons. Pour Notion, le
 *   `revocation_endpoint` publié dans la description de son serveur d'autorisation (RFC 8414), qui
 *   est l'adresse de son point de jetons.
 * - Microsoft 365 : aucun, Microsoft Entra n'en publie pas.
 *
 * Lu pour le jeton d'un consentement refusé (#313), et quand Escouade cesse de détenir le jeton d'une
 * personne : la personne retirée, le connecteur retiré, la personne qui se déconnecte elle-même, ou
 * le jeton qu'un administrateur révoque dans Identifiants (#75, #341, #464, `vendorRevocationPlan`
 * du magasin).
 */
export function grantRevocationUrl(
  entry: CatalogueEntry,
  environment: Record<string, string | undefined> = process.env,
): string | null {
  if (entry.auth.kind !== "user-oauth") return null;
  if (entry.auth.issuer === "lasuite") {
    return laSuiteFor(environment)?.revocationUrl ?? null;
  }
  if (entry.auth.issuer === "lasuite-drive") {
    return laSuiteDriveFor(environment)?.revocationUrl ?? null;
  }
  return entry.auth.revokeUrl ?? null;
}

/**
 * Vrai quand la révocation de cette entrée n'envoie que le jeton, sans indice ni client (Google,
 * `revokeTokenOnly`) : le client n'a alors pas à être lu.
 */
export function revokesTokenOnly(entry: CatalogueEntry): boolean {
  return (
    entry.auth.kind === "user-oauth" && entry.auth.revokeTokenOnly === true
  );
}

/**
 * Escouade (#75) : ce que la déconnexion d'une personne fait chez le fournisseur de ce connecteur, en
 * un mot, pour que la page le dise AVANT qu'elle ne confirme. Jamais l'adresse de révocation.
 *
 * - `revoked` : Escouade y révoque le jeton (Google Drive, Notion). Chez Google, cela retire tout
 *   l'accès que ce compte avait donné à Escouade.
 * - `revoked_session` : le fournisseur d'identité de La Suite le révoque (Docs, Fichiers, avec
 *   `LASUITE_OIDC_REVOCATION_URL`). Chez Keycloak, cela retire le client de la session SSO du jeton :
 *   l'autre connecteur de La Suite, connecté avec le même client depuis la même session, tombe avec
 *   (vérifié sur Keycloak 26.1.3 ; avec deux clients, non vérifié). La page dit « peut ».
 * - `consent_page` : le fournisseur ne publie pas de point de révocation, et la personne retire son
 *   consentement chez lui (Microsoft Entra, « Mes applications »).
 * - `expires` : Escouade ne connaît pas de point de révocation (Docs et Fichiers sans la variable) :
 *   le jeton est effacé d'Escouade et reste valable chez le fournisseur jusqu'à son expiration.
 *
 * Null pour une entrée qu'une personne ne connecte pas elle-même. Lu à chaque requête : pour Docs et
 * Fichiers, il dépend de l'environnement.
 */
export type DisconnectRevocation =
  | "revoked"
  | "revoked_session"
  | "consent_page"
  | "expires";

export function disconnectRevocation(
  entry: CatalogueEntry,
  environment: Record<string, string | undefined> = process.env,
): DisconnectRevocation | null {
  if (entry.auth.kind !== "user-oauth") return null;
  if (grantRevocationUrl(entry, environment)) {
    return REVOCATION_REACH.get(entry.key) === "session"
      ? "revoked_session"
      : "revoked";
  }
  return entry.auth.directory === "microsoft-entra"
    ? "consent_page"
    : "expires";
}

/**
 * Escouade (#354) : jusqu'où porte une révocation chez le fournisseur de chaque connecteur, ce qui
 * décide si une reconnexion peut révoquer le jeton qu'elle remplace sans faire tomber le nouveau.
 *
 * - `account` (Google Drive) : Google retire tout l'accès que ce compte avait donné au projet
 *   d'Escouade, jetons déjà délivrés compris (guide du RSSI). Le nouveau jeton est du même compte
 *   (#74) : il tomberait avec l'ancien.
 * - `session` (Docs, Fichiers) : Keycloak retire le client de la session hors ligne du jeton, et
 *   toutes les connexions faites depuis la même session SSO tombent avec (#341, vérifié sur Keycloak
 *   26.1.3) : la nouvelle, et aussi la connexion à l'autre connecteur de la même portée (Fichiers
 *   quand on reconnecte Docs) si elle vient de cette session. Deux sessions distinctes restent
 *   indépendantes.
 * - `unverified` (Notion) : la révocation viserait l'accord de ce seul jeton (RFC 7009, 2.1), et un
 *   nouveau consentement en a créé un autre. Son point de révocation, confondu avec son point de
 *   jetons, est celui de `workers-oauth-provider` (Cloudflare), où révoquer un jeton de
 *   rafraîchissement retire son seul accord. Mais c'est déduit de cette bibliothèque, et la
 *   documentation de Notion ne le décrit pas : si c'était faux, chaque reconnexion couperait la
 *   connexion qu'elle vient de faire. Arbitrage du pilote : pas révoqué (`reach_unverified`) tant
 *   que ce n'est pas vérifié contre le vrai Notion (#364). Le retrait (#341) révoque toujours.
 *
 * Une `Map` fermée : un connecteur qui n'y est pas n'est pas révoqué à la reconnexion
 * (`reach_unknown`), plutôt que de risquer de couper la connexion qu'une personne vient de refaire.
 * Aucun connecteur n'y est aujourd'hui révoqué au seul vu de son jeton : seuls Docs et Fichiers le
 * sont, et seulement depuis une autre session SSO.
 */
const REVOCATION_REACH: ReadonlyMap<
  string,
  "account" | "session" | "unverified"
> = new Map([
  ["google-drive", "account"],
  ["lasuite-docs", "session"],
  ["lasuite-drive", "session"],
  ["notion", "unverified"],
]);

/**
 * Escouade (#364) : les connecteurs dont le point de révocation répond 200 pour un jeton délivré à un
 * AUTRE client que celui qui le présente, sans le révoquer.
 *
 * Notion : son point de révocation est celui de `workers-oauth-provider` (Cloudflare), qui rend 200
 * quand le jeton n'est pas celui du client (RFC 7009, 2.2 : la réponse ne dit pas si un jeton a été
 * révoqué). Escouade enregistre son client chez Notion lui-même (RFC 7591) et peut le remplacer (un
 * client refusé, un administrateur qui en colle un autre) : un jeton rangé avant le remplacement est
 * celui de l'ancien client, et sa révocation par le nouveau répond 200 sans rien révoquer. Pour eux,
 * le retrait ne dit « révoqué » que si le jeton est celui du client d'aujourd'hui
 * (`grantIssuedToTodaysClient`, `plugin-store/grant-client.ts`), sinon il dit le doute
 * (`client_unverified`).
 *
 * Pas Docs ni Fichiers : leur client vient de la configuration, et Keycloak refuse (400) le jeton d'un
 * autre client. Pas Google : la révocation n'y envoie que le jeton, sans client. Non vérifié contre le
 * vrai Notion : déduit de la bibliothèque, comme la portée de sa révocation (`REVOCATION_REACH`). La
 * reconnexion ne révoque pas chez Notion (`reach_unverified`) ; si elle le faisait un jour, la même
 * règle devrait s'y appliquer.
 */
const REVOCATION_ANSWERS_FOR_ANY_CLIENT: ReadonlySet<string> = new Set([
  "notion",
]);

/** Escouade (#364) : vrai quand une révocation chez ce connecteur ne prouve rien pour le jeton d'un autre client. */
export function revocationNeedsTodaysClient(serverId: string): boolean {
  return REVOCATION_ANSWERS_FOR_ANY_CLIENT.has(serverId);
}

/**
 * Escouade (#354) : ce qu'il advient, à une reconnexion, du jeton de rafraîchissement que le nouveau
 * remplace dans le coffre.
 *
 * `revoke` : il est révoqué chez le fournisseur, une fois le nouveau rangé, comme au retrait d'une
 * personne (échec inscrit au registre, rien de bloqué). Sinon `why` :
 * - `same_token` : le fournisseur a rendu le même jeton, qui est celui de la nouvelle connexion ;
 * - `same_grant` : chez Google, le révoquer retirerait la nouvelle connexion avec lui ;
 * - `same_session` : chez Keycloak, les deux jetons viennent de la même session SSO, et le révoquer
 *   retirerait le nouveau avec lui ;
 * - `no_revocation_url` : Escouade ne connaît pas de point de révocation (Microsoft 365, ou Docs et
 *   Fichiers sans `LASUITE_OIDC_REVOCATION_URL`) : comme au retrait, ce n'est pas un échec ;
 * - `shared_session` : chez Keycloak, la personne a une autre connexion de même portée (Fichiers
 *   quand elle reconnecte Docs) faite depuis la session SSO de l'ancien jeton, et le révoquer la
 *   couperait ;
 * - `session_unknown` : Docs ou Fichiers, et la session d'un des jetons comparés ne se lit pas ;
 * - `reach_unverified` : Notion, dont la portée d'une révocation est déduite, pas vérifiée ;
 * - `reach_unknown` : un connecteur dont Escouade ne sait pas jusqu'où porte une révocation ;
 * - `unreadable` : l'ancien jeton ne s'est pas déchiffré.
 *
 * Dans les trois premiers cas, l'ancien jeton suit la nouvelle connexion : il tombera avec elle quand
 * Escouade la révoquera (personne ou connecteur retiré). Dans les cinq derniers, il peut rester
 * valable de son côté, rangé nulle part, et le registre le dit ({@link replacedGrantLeftLive}).
 * `shared_session` en est : l'ancien jeton tombera avec l'autre connexion, pas avec celle qu'il a
 * remplacée, et retirer le connecteur reconnecté ne le retire pas. Seul `unreadable` y est « Non
 * abouti » : les quatre autres sont voulus ({@link replacedGrantKeptOnPurpose}).
 */
export type ReplacedGrantFate =
  | { revoke: true }
  | {
      revoke: false;
      why:
        | "same_token"
        | "same_grant"
        | "same_session"
        | "no_revocation_url"
        | "shared_session"
        | "session_unknown"
        | "reach_unverified"
        | "reach_unknown"
        | "unreadable";
    };

/**
 * Escouade (#354) : ce que la reconnexion laisse à régler sans attendre, une fois le nouveau jeton
 * rangé : l'ancien jeton à révoquer, ou la raison pour laquelle il peut rester valable. Le jeton ne
 * va qu'à la révocation, jamais au registre ni au journal.
 *
 * Escouade (#364) : `settlement`, l'identifiant du règlement, posé sur la ligne de la connexion
 * (`previousGrant: revocation_requested`) et sur celle qui dit l'issue de la révocation. C'est par lui
 * que le balayage des révocations sans issue (`settleUnfinishedRevocations`) sait qu'une révocation
 * demandée n'a laissé aucune issue : un serveur arrêté entre les deux lignes, ou une issue que le
 * registre n'a pas pu écrire.
 */
export type ReplacedGrant =
  | { revoke: true; refreshToken: string; settlement: string }
  | Extract<ReplacedGrantFate, { revoke: false }>;

/**
 * Escouade (#364) : au-delà de ce délai, une révocation demandée à une reconnexion sans ligne d'issue
 * n'en aura plus. Une révocation dure 10 s au plus (`revokeTokenOverHttp`), puis son issue s'écrit :
 * cinq minutes laissent de la marge à un serveur chargé, et à une autre réplique qui règle encore la
 * sienne.
 */
export const UNFINISHED_REVOCATION_AFTER_MS = 5 * 60_000;

/** Vrai quand l'ancien jeton, non révoqué, peut rester valable de son côté chez le fournisseur. */
export function replacedGrantLeftLive(
  fate: ReplacedGrantFate,
): fate is Extract<ReplacedGrantFate, { revoke: false }> {
  return (
    !fate.revoke &&
    (fate.why === "shared_session" ||
      fate.why === "session_unknown" ||
      fate.why === "reach_unverified" ||
      fate.why === "reach_unknown" ||
      fate.why === "unreadable")
  );
}

/**
 * Escouade (#354, arbitrage du pilote) : vrai quand l'ancien jeton reste valable PAR CONSTRUCTION,
 * la révocation n'étant pas demandée parce qu'elle pourrait couper une connexion que la personne n'a
 * pas retirée. Le registre l'écrit (`mcp.replaced_grant_kept`), avec sa raison, mais pas dans la vue
 * « Sans suite », qui ne montre que ce qu'un administrateur peut traiter : une révocation tentée qui a
 * échoué, ou un ancien jeton qui ne se déchiffre pas (`mcp.replaced_grant_left_live`). Avec
 * ProConnect, dont les jetons ne disent pas leur session, chaque reconnexion de Docs en écrirait une
 * ligne « Non abouti », et noierait les vrais échecs. Notion (`reach_unverified`) en est aussi, par
 * le second arbitrage du pilote.
 */
export function replacedGrantKeptOnPurpose(why: string): boolean {
  return (
    why === "shared_session" ||
    why === "session_unknown" ||
    why === "reach_unverified" ||
    why === "reach_unknown"
  );
}

/**
 * Escouade (#354) : les autres connecteurs dont une révocation porte sur la session SSO, comme celui
 * qu'on reconnecte (Fichiers pour Docs, et l'inverse). Le jeton qu'une personne y tient peut venir de
 * la même session que l'ancien jeton, et tomberait avec lui ({@link replacedGrantFate}). Vide pour un
 * connecteur d'une autre portée : rien à lire dans le coffre.
 */
export function sessionSiblingsOf(serverId: string): string[] {
  if (REVOCATION_REACH.get(serverId) !== "session") return [];
  return [...REVOCATION_REACH]
    .filter(([key, reach]) => reach === "session" && key !== serverId)
    .map(([key]) => key);
}

/**
 * Escouade (#354) : la session SSO d'un jeton de Keycloak, son `sid`, ou null quand le jeton n'est
 * pas un JWT qui en porte un (ProConnect, un fournisseur aux jetons opaques).
 *
 * La signature n'est pas vérifiée, et n'a pas à l'être : les deux jetons comparés viennent du coffre
 * et de l'échange du code qu'Escouade vient de faire avec le fournisseur, jamais d'un appelant. Le
 * `sid` ne sert qu'à décider de NE PAS révoquer quand il est le même, ou illisible.
 */
export function tokenSessionOf(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const claims = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { sid?: unknown } | null;
    return typeof claims?.sid === "string" && claims.sid !== ""
      ? claims.sid
      : null;
  } catch {
    return null;
  }
}

/**
 * Escouade (#354) : le sort du jeton qu'une reconnexion remplace ({@link ReplacedGrantFate}). Pur :
 * rien ne part d'ici. `previous` est null quand l'ancien jeton ne s'est pas déchiffré.
 *
 * `siblings` : les jetons que la personne tient, dans le coffre, pour les connecteurs de
 * {@link sessionSiblingsOf} ; `token` null quand il ne se lit pas. Un connecteur qu'elle n'a pas
 * connecté n'y est pas.
 */
export function replacedGrantFate(input: {
  entry: CatalogueEntry | null | undefined;
  previous: string | null;
  current: string;
  siblings?: readonly { serverId: string; token: string | null }[];
  environment?: Record<string, string | undefined>;
}): ReplacedGrantFate {
  if (input.previous === null) return { revoke: false, why: "unreadable" };
  if (input.previous === input.current)
    return { revoke: false, why: "same_token" };
  if (!input.entry || !grantRevocationUrl(input.entry, input.environment))
    return { revoke: false, why: "no_revocation_url" };
  switch (REVOCATION_REACH.get(input.entry.key)) {
    case "unverified":
      return { revoke: false, why: "reach_unverified" };
    case "account":
      return { revoke: false, why: "same_grant" };
    case "session": {
      const before = tokenSessionOf(input.previous);
      const now = tokenSessionOf(input.current);
      if (before === null || now === null)
        return { revoke: false, why: "session_unknown" };
      if (before === now) return { revoke: false, why: "same_session" };
      /*
       * Une autre connexion de la personne (Fichiers quand elle reconnecte Docs) peut venir de la
       * session de l'ancien jeton : avec le même client (ce que le guide propose), la révocation la
       * couperait sans qu'elle l'ait demandé. Le client n'est pas comparé : ce que Keycloak fait
       * d'une session partagée par deux clients n'est pas vérifié. Une session qui ne se lit pas
       * compte comme la même : fermé par défaut.
       */
      for (const sibling of input.siblings ?? []) {
        const session =
          sibling.token === null ? null : tokenSessionOf(sibling.token);
        if (session === null) return { revoke: false, why: "session_unknown" };
        if (session === before) return { revoke: false, why: "shared_session" };
      }
      return { revoke: true };
    }
    default:
      return { revoke: false, why: "reach_unknown" };
  }
}

/**
 * Escouade (#313) : révoquer chez le fournisseur le jeton d'un consentement refusé au retour, quand
 * le compte rendu est celui d'une autre personne ({@link refusedGrantIsRevoked}).
 *
 * LE TROU QUE CELA FERME. Un compte refusé n'était rangé nulle part, mais le fournisseur gardait
 * l'accès accordé valable jusqu'à son expiration (Notion : jusqu'à 180 jours pour un jeton de
 * rafraîchissement), inscrit dans le compte qui avait consenti. Révoqué ici, il ne l'est plus.
 *
 * Le jeton de rafraîchissement, avec `token_type_hint=refresh_token` : la RFC 7009 (2.1) demande au
 * fournisseur de retirer aussi les jetons d'accès du même accord. Google, lui, retire l'accès accordé
 * à l'application par ce compte, et pas ce seul jeton : le guide du RSSI dit ce que cela coûte. Par
 * {@link revokeTokenOverHttp}, la porte de la révocation de #75 : le `fetch` du serveur, l'adresse
 * de la configuration ou du catalogue seule, aucune redirection suivie, 10 s au plus, seul un 200
 * compte. Pour Google, le jeton seul (`revokeTokenOnly`).
 *
 * Ne lève jamais. Lancée par le retour sans être attendue, en parallèle de la redirection
 * (`oauth-callback.ts`) : la personne ne l'attend pas, et son issue ne change pas le refus.
 */
export async function revokeRefusedGrantAtVendor(input: {
  entry: CatalogueEntry;
  client: OAuthClient;
  refreshToken: string;
  environment?: Record<string, string | undefined>;
}): Promise<RefusedGrantRevocation> {
  const revocationUrl = grantRevocationUrl(input.entry, input.environment);
  if (!revocationUrl) return { revoked: false, why: "no_revocation_url" };
  const request = {
    revocationUrl,
    token: input.refreshToken,
    tokenTypeHint: "refresh_token" as const,
  };
  const revoked = await revokeTokenOverHttp(
    revokesTokenOnly(input.entry)
      ? { ...request, tokenOnly: true }
      : { ...request, client: input.client },
  );
  return revoked.ok
    ? { revoked: true }
    : { revoked: false, why: revoked.failure };
}
