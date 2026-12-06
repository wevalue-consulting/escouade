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
import { transportFor } from "./transport";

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

type AccountReader = (connection: {
  url: string;
  token: string;
}) => Promise<readonly string[] | null>;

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
}): Promise<AccountRefusal | null> {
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

  let addresses: readonly string[] | null;
  try {
    addresses = await readAccount({
      url: resolved.url,
      token: input.accessToken,
    });
  } catch {
    return "account_unknown";
  }
  if (!addresses || addresses.length === 0) return "account_unknown";
  return addresses.some((address) => comparable(address) === person)
    ? null
    : "another_account";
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
 * personne : la personne retirée, ou le connecteur retiré (#75, #341, `revokeAtVendor` du magasin).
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
