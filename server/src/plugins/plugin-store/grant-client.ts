// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#364) : ne dire « révoqué » un jeton de Notion que s'il est celui du client d'aujourd'hui.
 *
 * Le point de révocation de Notion répond 200 même pour un jeton délivré à un autre client, sans le
 * révoquer (`revocationNeedsTodaysClient`, `account-check.ts`). Escouade remplace parfois son client
 * chez Notion (un client refusé, un administrateur qui en colle un autre) : le jeton d'une personne
 * rangé avant le remplacement appartient à l'ancien client, et le retrait (#341) le disait révoqué sur
 * la foi de ce 200.
 *
 * LU DANS LE COFFRE, SANS RIEN DÉCHIFFRER. Le coffre garde chaque client que le déploiement a tenu
 * pour ce connecteur, révoqué ou non, avec son identifiant en clair (`metadata.clientId`), et la date
 * où le jeton de la personne a été rangé (`created_at` : une reconnexion range une nouvelle ligne, le
 * renouvellement d'un jeton écrit dans la même). Le jeton a été délivré au client que le retour du
 * consentement a lu juste avant de le ranger. Si un seul identifiant de client a été vivant depuis
 * (avec dix minutes de marge pour l'échange du code), c'est celui du jeton, et c'est celui
 * d'aujourd'hui. Sinon, ou si le jeton ou les clients ne se lisent pas, le doute.
 *
 * Ici plutôt que dans `context.ts`, où la révocation se fait (`revokeHeldTokenUnderLock`) : c'est une
 * lecture du coffre qui ne déchiffre rien, et ses appelants (`retireConnectionsFor`, `removeServer`,
 * `disconnectOwnConnection`, `revokePersonTokenAsAdmin`) écrivent la ligne du registre.
 */
import { and, eq, gte, isNull, or, sql } from "drizzle-orm";
import type { RevocationFailure } from "./model";
import type { Database } from "../../db/client";
import { credentials } from "../../db/schema";
import { revocationNeedsTodaysClient } from "../account-check";

/** Le plus long qu'un retour de consentement met entre la lecture du client et le rangement du jeton. */
export const CLIENT_READ_MARGIN_MS = 10 * 60_000;

/**
 * Vrai quand le jeton de cette ligne du coffre ne peut avoir été délivré qu'au client que le
 * déploiement tient aujourd'hui pour ce connecteur : un seul identifiant de client vivant depuis son
 * rangement (moins {@link CLIENT_READ_MARGIN_MS}). Faux dans le doute.
 */
export async function grantIssuedToTodaysClient(
  database: Database,
  input: { serverId: string; credentialId: string },
): Promise<boolean> {
  const [grant] = await database
    .select({ createdAt: credentials.createdAt })
    .from(credentials)
    .where(
      and(
        eq(credentials.id, input.credentialId),
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, input.serverId),
      ),
    )
    .limit(1);
  if (!grant) return false;
  const since = new Date(grant.createdAt.getTime() - CLIENT_READ_MARGIN_MS);
  const clients = await database
    .select({
      id: credentials.id,
      clientId: sql<unknown>`${credentials.metadata} -> 'clientId'`,
    })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_oauth_client"),
        eq(credentials.provider, input.serverId),
        or(isNull(credentials.revokedAt), gte(credentials.revokedAt, since)),
      ),
    );
  // Un client sans identifiant lisible compte à part : il n'est le même que personne.
  const named = new Set(
    clients.map((client) =>
      typeof client.clientId === "string" && client.clientId !== ""
        ? client.clientId
        : `illisible:${client.id}`,
    ),
  );
  return named.size === 1;
}

/** Ce que la révocation d'un retrait inscrit au registre (`revokeHeldTokenUnderLock`, `context.ts`). */
export type WithdrawalRevocation =
  | { vendorRevocationRequested: true }
  | {
      vendorRevocationRequested: false;
      revocationFailure:
        | RevocationFailure
        | "no_client"
        | "unreadable"
        | "client_unverified";
    }
  | null;

/**
 * La révocation d'un retrait telle que le registre la dit : inchangée, sauf un 200 d'un connecteur
 * qui le rend aussi pour le jeton d'un autre client, quand le jeton n'est pas sûrement celui du client
 * d'aujourd'hui. Il est alors dit non révoqué, `client_unverified` : « Non abouti », dans la vue « Sans
 * suite », parce que le jeton peut rester valable chez le fournisseur. Une lecture du coffre qui échoue
 * vaut le doute : elle ne bloque pas le retrait.
 */
export async function withdrawalRevocationAsSaid(
  database: Database,
  input: {
    serverId: string;
    credentialId: string;
    revocation: WithdrawalRevocation;
  },
): Promise<WithdrawalRevocation> {
  const { revocation } = input;
  if (
    !revocation?.vendorRevocationRequested ||
    !revocationNeedsTodaysClient(input.serverId)
  )
    return revocation;
  const sure = await grantIssuedToTodaysClient(database, input).catch(
    () => false,
  );
  return sure
    ? revocation
    : {
        vendorRevocationRequested: false,
        revocationFailure: "client_unverified",
      };
}
