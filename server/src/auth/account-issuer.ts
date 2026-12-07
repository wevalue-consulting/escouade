// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { and, eq, notExists, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { accounts, users } from "../db/schema";

/**
 * Escouade (#459) : une identité qu'un autre émetteur tient déjà, sous le même identifiant de
 * fournisseur.
 *
 * Better Auth 1.7.1 retrouve le compte d'une personne par l'émetteur et l'identité que le
 * fournisseur rend (`issuer`, `account_id` : le `sub` en OIDC, le `NameID` en SAML). L'index unique
 * de la table, `accounts_provider_account_idx`, porte sur l'identifiant du fournisseur et l'identité,
 * sans l'émetteur. Les deux s'écartent quand un fournisseur est retiré par l'écran d'administration
 * puis réenregistré sous le même identifiant avec un autre émetteur : le retrait garde les comptes
 * (c'est voulu, voir le guide du RSSI, « Les jetons de connexion et la déconnexion »), et le nouvel
 * émetteur peut rendre une identité qu'un ancien compte porte déjà. Better Auth ne trouve pas ce
 * compte (autre émetteur), en crée un, et l'index le refuse.
 *
 * Mesuré sur la base de test (#459), pour une personne dont l'adresse n'est pas celle de l'ancien
 * compte : sans SCIM, elle lisait `unable to create user`, et sa ligne `users` restait, sans compte ;
 * avec SCIM, la connexion répondait 500.
 *
 * Le hook de création d'un compte demande donc d'abord si l'identité est prise sous un autre
 * émetteur. Si oui, la connexion est refusée par un code (`account_issuer_conflict`) et une phrase,
 * que le plugin SSO rend dans l'adresse d'erreur. La personne que cette requête venait de créer est
 * retirée avant le refus : sans SCIM, rien d'autre n'annule sa ligne. Avec SCIM, la transaction de
 * la connexion l'annule, et la retirer ici ne trouve rien.
 *
 * Mettre l'émetteur dans l'index laisserait passer cette connexion au lieu de la refuser. C'est une
 * migration, qui n'est pas faite ici (#459, voir la PR).
 */

export const ACCOUNT_ISSUER_CONFLICT =
  SIGN_IN_REFUSAL_CODES.accountIssuerConflict;

/** Ce que lit la personne. En anglais, comme les autres refus de la connexion (`SSO_REQUIRED_MESSAGE`). */
export const ACCOUNT_ISSUER_CONFLICT_MESSAGE =
  "Your identity provider vouched for you, but an account from another provider registered under the same name already holds your identifier. Ask an administrator: this refusal is in the audit trail.";

/** Les champs d'un compte que le hook de création reçoit de Better Auth, et que ce module lit. */
export type AccountKey = {
  providerId: string;
  accountId: string;
  issuer?: string | null;
};

/**
 * L'émetteur qui tient déjà cette identité sous cet identifiant de fournisseur, s'il n'est pas
 * celui du compte à créer. `undefined` : rien ne la tient, ou c'est le même émetteur (une course
 * entre deux premières connexions, que l'index tranche comme avant). `heldBy` vaut `null` pour une
 * ligne écrite sans émetteur (une réplique d'avant la colonne, voir `schema/core.ts`).
 */
export async function findIssuerConflict(
  database: Database,
  account: AccountKey,
): Promise<{ heldBy: string | null } | undefined> {
  const [held] = await database
    .select({ issuer: accounts.issuer })
    .from(accounts)
    .where(
      and(
        eq(accounts.providerId, account.providerId),
        eq(accounts.accountId, account.accountId),
        sql`${accounts.issuer} is distinct from ${account.issuer ?? null}`,
      ),
    )
    .limit(1);
  return held ? { heldBy: held.issuer } : undefined;
}

type EndpointContext = { context?: unknown } | null | undefined;

/** La clé d'une requête : `ctx.context`, recréé pour chacune (même clé que `sign-in-provider.ts`). */
function requestKey(endpoint: EndpointContext): object | undefined {
  const key = endpoint?.context;
  return key && typeof key === "object" ? key : undefined;
}

/** L'adresse de la personne que chaque requête crée, le temps de la requête. */
const creating = new WeakMap<object, string>();

/** Retient que cette requête crée la personne de cette adresse (hook `user.create.before`). */
export function noteCreatingUser(endpoint: EndpointContext, email: string) {
  const key = requestKey(endpoint);
  if (key) creating.set(key, email);
}

/**
 * L'adresse de la personne dont le compte est refusé : celle que cette requête crée, sinon celle de
 * la personne déjà là. Avec SCIM, la personne créée n'est visible que dans la transaction de la
 * connexion : seule l'adresse retenue la nomme.
 */
export async function refusedEmail(
  database: Database,
  endpoint: EndpointContext,
  userId: string,
): Promise<string | undefined> {
  const key = requestKey(endpoint);
  const noted = key ? creating.get(key) : undefined;
  if (noted) return noted;
  const [person] = await database
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return person?.email;
}

/**
 * Retire la personne que cette requête vient de créer, si c'est bien elle qui porte le compte
 * refusé : son id, et l'adresse retenue par `noteCreatingUser`. L'adresse est unique dans `users` :
 * une personne déjà là avant la requête ne peut pas la porter. Rend vrai si une ligne est partie ;
 * faux s'il n'y avait personne à retirer (personne déjà là, ou, avec SCIM, ligne encore dans la
 * transaction de la connexion, que l'annulation retire).
 *
 * Escouade (#469, revues des PR 462 et 484) : et seulement si elle n'a toujours aucun compte. Sans
 * SCIM, entre la création de cette personne et ce refus, une autre connexion par un fournisseur
 * social, de la même adresse attestée, a pu se rattacher à elle et lui écrire un compte. Elle reste
 * alors, avec ce compte : la clé étrangère des comptes est en `ON DELETE CASCADE`, et la retirer
 * emporterait ce compte avec elle.
 *
 * Deux instructions, dans une transaction en READ COMMITTED :
 * - `select … for update` verrouille d'abord la ligne de la personne. Un compte en cours d'écriture
 *   tient sur elle un verrou de clé étrangère (`FOR KEY SHARE`) : le verrou attend que ce compte soit
 *   validé ou annulé.
 * - Le `delete … not exists (accounts)` prend ensuite un instantané neuf, qui voit ce compte validé,
 *   et ne retire rien.
 * Une seule instruction ne suffisait pas : son `not exists` lisait l'instantané d'avant l'attente, et
 * retirait la personne avec le compte qu'on venait de lui écrire (essai de la revue de la PR 484,
 * deux connexions `psql`). Sous REPEATABLE READ, la seconde instruction garderait l'instantané de la
 * première, qui ne voit pas ce compte, et Postgres refuserait la suppression par une erreur
 * (`could not serialize access due to concurrent update`, 40001 ; mesuré, #510). Le compte ne serait
 * pas perdu, mais le refus de connexion finirait en erreur au lieu de son code : le niveau est donc
 * posé ici, pas laissé au réglage de la base.
 * Un compte qui arrive après le verrou attend, puis échoue (la personne n'existe plus), et cette
 * autre connexion est refusée sans rien perdre.
 *
 * Avec SCIM, la personne créée n'est visible que dans la transaction de la connexion : le verrou ne
 * trouve aucune ligne, n'attend pas, et rien n'est retiré ici (l'annulation de la connexion le fait).
 */
export async function forgetUserCreatedByThisRequest(
  database: Database,
  endpoint: EndpointContext,
  userId: string,
): Promise<boolean> {
  const key = requestKey(endpoint);
  const email = key ? creating.get(key) : undefined;
  if (!email) return false;
  const thisPerson = and(eq(users.id, userId), eq(users.email, email));
  return database.transaction(
    async (transaction) => {
      const [held] = await transaction
        .select({ id: users.id })
        .from(users)
        .where(thisPerson)
        .for("update");
      if (!held) return false;
      const removed = await transaction
        .delete(users)
        .where(
          and(
            thisPerson,
            notExists(
              transaction
                .select({ id: accounts.id })
                .from(accounts)
                .where(eq(accounts.userId, userId)),
            ),
          ),
        )
        .returning({ id: users.id });
      return removed.length > 0;
    },
    { isolationLevel: "read committed" },
  );
}
