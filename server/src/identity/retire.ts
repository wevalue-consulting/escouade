import { asc, eq } from "drizzle-orm";
import type { AuditEventInput, AuditStore } from "../audit";
import {
  type CredentialExecutor,
  CredentialRefusedError,
  type CredentialStore,
} from "../credentials";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import { identityLinkChallenges, identityLinks } from "../db/schema";
import { auMieux } from "../trace-obligatoire";
import { identityRealmLock, identityUserLock } from "./store";

/** Revokes a live credential; false when there is none or it was already revoked. */
async function revokeIfLive(
  credentials: Pick<CredentialStore, "revoke">,
  id: string | null,
  executor: CredentialExecutor,
): Promise<boolean> {
  if (!id) return false;
  try {
    await credentials.revoke(id, executor);
    return true;
  } catch (error) {
    // Already revoked is the outcome wanted, but not this call's doing.
    if (error instanceof CredentialRefusedError) return false;
    throw error;
  }
}

/**
 * Retires a removed person's identity links.
 *
 * Every one of the person's links is marked `needs_reconnect`, whatever its provider: a link with a
 * credential has that credential revoked and detached (`credential_id` null), and a link without one
 * (Slack) changes status only. The rows are NOT deleted — `user_id` deliberately has no foreign key,
 * so the outside account keeps resolving to the removed person and is refused, rather than turning
 * into an unlinked guest. The person's pending link challenges are deleted, so a code issued before
 * the removal cannot be redeemed into a fresh active link afterwards.
 *
 * One transaction for the retirement; a failure anywhere in it rolls it back, and a retry starts over.
 *
 * Escouade (#909) : retirer les comptes reliés d'une personne retirée est un geste d'arrêt (#549) :
 * il se fait même registre en panne. Ses lignes `identity.link_retired` s'écrivent après la
 * validation, au mieux (`trace-obligatoire.ts`), sur le registre que rend `auditFor(database)` : une
 * ligne refusée part au journal du serveur (`identity-audit-write-failed`, sans la requête), et les
 * suivantes s'écrivent quand même. Avant, elles s'écrivaient dans la transaction : un registre en
 * panne défaisait le retrait, et les jetons de la personne retirée restaient vivants.
 *
 * One row per link that changed, shaped like `retireConnectionsFor`'s `mcp.account_disconnected`
 * rows: target the link id; payload `actor` (the remover, `by`), `owner` (the removed person),
 * `provider`, `reason` ("person_removed") and `credentialRevoked`, true only when this call revoked
 * a live credential (one already revoked is detached but not reported as revoked). The remover goes
 * in the payload and not in `actorUserId`, because `by` need not be a user id: a SCIM removal passes
 * "scim:directory". Never the subject, realm or credential id.
 *
 * Concurrency. Locks are taken in this order: `identityUserLock`, the lock `issueChallenge` takes, so
 * no code is issued alongside the removal; then the challenges are deleted, which waits for a
 * `redeemChallenge` in flight (it holds its challenge row) to commit, so the link it wrote is seen
 * below; then `identityRealmLock` for every `(provider, realm)` the person has a link in, in sorted
 * order (defensive: writeLink takes only the one key for the realm it writes, and two retirements of
 * one person already queue on the user lock); then the link rows. A writeLink into one of those realms
 * that is already running finishes first and is retired here. One that arrives later waits, and once
 * this commits it goes ahead: it re-links that realm for the removed person, active again, so
 * refusing it is left to linkedUser's callers, which refuse a removed person. The same holds for a
 * writeLink (an OAuth link) into a realm the person had no link in when the realms were read. Both
 * need a callback already past its session check, since the person's sessions are gone by then.
 *
 * Returns how many links changed (`retired`); a second call returns 0 and writes no audit rows.
 * Escouade (#909) : `notRecorded`, les lignes que le registre a refusées, quand il y en a, pour que
 * le retrait d'une personne le dise à l'administrateur (#522).
 */
export async function retireIdentityLinks(
  database: Database,
  credentials: Pick<CredentialStore, "revoke">,
  auditFor: (executor: Database) => AuditStore,
  userId: string,
  by: string,
): Promise<{ retired: number; notRecorded?: number }> {
  const rows: AuditEventInput[] = [];
  await database.transaction(async (transaction) => {
    await identityUserLock(transaction, userId);
    await transaction
      .delete(identityLinkChallenges)
      .where(eq(identityLinkChallenges.userId, userId));

    const realms = await transaction
      .selectDistinct({
        provider: identityLinks.provider,
        realm: identityLinks.realm,
      })
      .from(identityLinks)
      .where(eq(identityLinks.userId, userId))
      .orderBy(asc(identityLinks.provider), asc(identityLinks.realm));
    for (const { provider, realm } of realms)
      await identityRealmLock(transaction, userId, provider, realm);

    const links = await transaction
      .select({
        id: identityLinks.id,
        provider: identityLinks.provider,
        status: identityLinks.status,
        credentialId: identityLinks.credentialId,
      })
      .from(identityLinks)
      .where(eq(identityLinks.userId, userId))
      .orderBy(asc(identityLinks.id))
      .for("update");

    for (const link of links) {
      if (!link.credentialId && link.status === "needs_reconnect") continue;
      const credentialRevoked = await revokeIfLive(
        credentials,
        link.credentialId,
        transaction,
      );
      await transaction
        .update(identityLinks)
        .set({
          credentialId: null,
          status: "needs_reconnect",
          updatedAt: new Date(),
        })
        .where(eq(identityLinks.id, link.id));
      rows.push({
        eventType: "identity.link_retired",
        targetType: "identity_link",
        targetId: link.id,
        payload: {
          actor: by,
          owner: userId,
          provider: link.provider,
          reason: "person_removed",
          credentialRevoked,
        },
      });
    }
  });
  // Escouade (#909) : après la validation, au mieux, chacune la sienne.
  const auditStore = auditFor(database);
  let notRecorded = 0;
  for (const row of rows)
    if (!(await auMieux(auditStore, "identity-audit-write-failed", row)))
      notRecorded += 1;
  return { retired: rows.length, ...(notRecorded > 0 ? { notRecorded } : {}) };
}

/**
 * Everything a removed person had connected, retired in full whichever part fails.
 *
 * Every part always runs: the plugin half rethrows on purpose (a broker refusal), and stopping there
 * left every linked account's token live, with a retry hitting the same refusal first. The failure
 * is still thrown afterwards (the first one alone, or an AggregateError of them all whose message
 * names every cause, since callers log `String(error)`, which shows the message and not `.errors`), so
 * the caller's error handling sees it. On success, the count is the accounts retired; the person's
 * Recorder connections, which end with their sign-in (recorder/sign-out.ts), are not accounts and are
 * not counted. Escouade (#909) : leurs lignes manquées, elles, comptent dans `notRecorded`.
 *
 * Escouade (#559) : quand une partie échoue alors que le retrait des connecteurs a manqué des
 * inscriptions au registre, l'échec part dans une {@link RetirementNotRecordedError}, qui porte les
 * deux : l'échec en `cause`, et le nombre `notRecorded`. Avant, ce nombre se perdait, et
 * l'administrateur ne voyait que l'échec. Sans inscription manquée, l'échec part tel quel.
 */
export async function retireOwnedAccounts(retirers: {
  plugins: () => Promise<{ retired: number; notRecorded?: number }>;
  /** Escouade (#909) : `notRecorded`, les lignes `identity.link_retired` que le registre a refusées. */
  identities: () => Promise<{ retired: number; notRecorded?: number }>;
  /**
   * The person's browsers' Recorders, signed out with them. Absent where there is no Recorder.
   * Escouade (#909) : `notRecorded`, les lignes `recorder.revoked` que le registre a refusées.
   */
  recorders?: () => Promise<{ notRecorded?: number }>;
}): Promise<{ retired: number; notRecorded?: number }> {
  const failures: Array<{ part: string; error: unknown }> = [];
  let retired = 0;
  /*
   * Escouade (#522) : ce que le registre n'a pas pu inscrire pendant le retrait des connecteurs, et
   * depuis #909 des comptes reliés et des Recorders, qui est allé au bout quand même. Rendu à
   * l'administrateur avec le reste.
   */
  let notRecorded = 0;
  try {
    const plugins = await retirers.plugins();
    retired += plugins.retired;
    notRecorded += plugins.notRecorded ?? 0;
  } catch (error) {
    failures.push({ part: "plugins", error });
  }
  try {
    const identities = await retirers.identities();
    retired += identities.retired;
    notRecorded += identities.notRecorded ?? 0;
  } catch (error) {
    failures.push({ part: "linked accounts", error });
  }
  if (retirers.recorders) {
    try {
      const recorders = await retirers.recorders();
      notRecorded += recorders.notRecorded ?? 0;
    } catch (error) {
      failures.push({ part: "Recorder connections", error });
    }
  }
  if (failures.length === 0)
    return { retired, ...(notRecorded > 0 ? { notRecorded } : {}) };
  const failure =
    failures.length === 1
      ? failures[0]?.error
      : new AggregateError(
          failures.map((entry) => entry.error),
          `Retiring a removed person's accounts failed in ${failures.length} parts: ${failures
            .map((entry) => `${entry.part}: ${messageOf(entry.error)}`)
            .join("; ")}`,
        );
  // Escouade (#559) : ce que le registre a manqué part avec l'échec, au lieu de se perdre.
  if (notRecorded > 0)
    throw new RetirementNotRecordedError(failure, notRecorded);
  throw failure;
}

/**
 * Escouade (#559) : le retrait des comptes d'une personne a échoué, et le registre n'a pas pu
 * inscrire `notRecorded` étapes du retrait de ses connecteurs ou, depuis #909, de ses comptes
 * reliés et de ses Recorders, qui ont bien eu lieu.
 *
 * L'échec reste un échec : la route des personnes le dit comme tel (500), avec le nombre à côté, et
 * rien n'est dit fait qui ne l'est pas. Le premier échec, ou l'AggregateError de tous, est en
 * `cause` ; le message le nomme, avec le nombre, pour qui écrit `String(error)` au journal du
 * serveur (le retrait par l'annuaire, `admin/controls.ts`).
 */
export class RetirementNotRecordedError extends Error {
  readonly notRecorded: number;

  constructor(failure: unknown, notRecorded: number) {
    super(
      `${messageOf(failure)} (the audit trail also missed ${notRecorded} of the retirement steps, which did happen)`,
      { cause: failure },
    );
    this.name = "RetirementNotRecordedError";
    this.notRecorded = notRecorded;
  }
}

/*
 * Escouade (#559) : sans la requête ni ses valeurs, comme `recordWithoutStopping` : ce message part
 * au journal du serveur, par la route des personnes comme par le retrait de l'annuaire.
 */
const messageOf = (error: unknown) => reasonWithoutStatement(error);
