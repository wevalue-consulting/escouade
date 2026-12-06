// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type CatalogueEntry, resolveServerUrl } from "./catalogue";
import { connectedAccountsUrlFor } from "./oauth";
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
 * avec chacune de celles que le fournisseur donne pour ce jeton ({@link VendorTransport.accountOf}).
 * Le doute ferme : un fournisseur qui ne répond pas, ne dit rien, ou un jeton d'accès absent font
 * refuser la connexion, sous une autre raison.
 *
 * Seul Docs est vérifié. Une entrée dont le transport n'a pas `accountOf` ne l'est pas, et
 * `oauth-callback-account.test.ts` tient cette liste :
 * - Microsoft 365 : Graph ne dit le compte (nom principal, alias) que par `GET /me`, qui demande le
 *   scope `User.Read`, que ce connecteur ne demande pas. Le propriétaire du calendrier par défaut
 *   (`GET /me/calendar`) ne donne que l'adresse principale de la boîte : il refusait à tort un alias,
 *   un nom principal qui n'est pas cette adresse, et un compte sans boîte Exchange. Microsoft 365
 *   n'est donc pas vérifié tant que l'ajout de `User.Read` n'est pas décidé (#74).
 * - Google Drive : un compte Google personnel peut légitimement porter une autre adresse.
 * - Notion : pas encore câblé. Son serveur MCP expose l'outil `notion-get-self`, qui dit l'adresse
 *   d'un compte de personne ; la lecture passerait par le transport MCP générique, qui n'a pas ce
 *   crochet.
 */
export type AccountRefusal = "another_account" | "account_unknown";

/** Vrai quand le retour vérifie le compte rendu pour cette entrée. */
export function accountChecked(entry: CatalogueEntry): boolean {
  return transportFor(entry.transport ?? "mcp").accountOf !== undefined;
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
  const transport = transportFor(input.entry.transport ?? "mcp");
  if (!transport.accountOf) return null;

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
    addresses = await transport.accountOf({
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
 * Où le retour renvoie la personne quand le compte rendu n'est pas le sien : la page des connexions,
 * comme pour tout échec, avec son propre code (`?connected=other-account`), que l'app traduit en une
 * phrase qui dit quoi faire. Un code, jamais une phrase : rien de ce que l'adresse porte n'est
 * affiché tel quel.
 */
export function otherAccountUrlFor(appUrl: string | undefined): string {
  return connectedAccountsUrlFor(appUrl, { failed: true }).replace(
    /connected=failed$/,
    "connected=other-account",
  );
}
