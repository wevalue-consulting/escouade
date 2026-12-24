import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import type { AuditTransaction } from "../audit";
import { pourPostgres } from "../db/caracteres-refuses";
import type { Database } from "../db/client";
import {
  savedLoginGrants,
  savedLogins,
  signInRequests,
} from "../db/schema/passwords";
import type {
  PasswordStore,
  SavedLoginGrantRecord,
  SavedLoginGrantWithOrigin,
  SavedLoginRecord,
  SignInRequestRecord,
  SignInStatus,
} from "./types";

/** Escouade (#225) : les états d'une demande encore ouverte, `filling` compris (une saisie en cours). */
const STILL_OPEN: SignInStatus[] = [
  "pending",
  "filling",
  "code_required",
  "taken_over",
];

const grantColumns = {
  id: savedLoginGrants.id,
  ownerUserId: savedLoginGrants.ownerUserId,
  loginId: savedLoginGrants.loginId,
  botId: savedLoginGrants.botId,
  botFingerprint: savedLoginGrants.botFingerprint,
  createdAt: savedLoginGrants.createdAt,
  confirmedAt: savedLoginGrants.confirmedAt,
  firstUsedAt: savedLoginGrants.firstUsedAt,
  lastUsedAt: savedLoginGrants.lastUsedAt,
  suspendedAt: savedLoginGrants.suspendedAt,
  suspendedReason: savedLoginGrants.suspendedReason,
  attemptUntil: savedLoginGrants.attemptUntil,
  origin: savedLogins.origin,
};

function requestRow(
  row: typeof signInRequests.$inferSelect,
): SignInRequestRecord {
  return {
    ...row,
    continuation: (row.continuation as Record<string, unknown> | null) ?? null,
  };
}

/** The Postgres store. Every read and write is scoped by the owner, so a request id alone is nothing. */
export function createPasswordStore(database: Database): PasswordStore {
  return {
    async createRequest(input, inscrire) {
      return database.transaction(async (transaction) => {
        const [row] = await transaction
          .insert(signInRequests)
          .values({
            ...input,
            // Escouade (#1928) : la suite porte toute la conversation.
            continuation: pourPostgres(input.continuation ?? null),
            status: "pending",
          })
          .returning();
        if (!row) throw new Error("The sign-in request was not recorded.");
        const record = requestRow(row);
        // Escouade (#909) : la ligne en dernier, sur la transaction de la demande.
        await inscrire?.(transaction, record);
        return record;
      });
    },
    async request(ownerUserId, id) {
      const [row] = await database
        .select()
        .from(signInRequests)
        .where(
          and(
            eq(signInRequests.ownerUserId, ownerUserId),
            eq(signInRequests.id, id),
          ),
        )
        .limit(1);
      return row ? requestRow(row) : null;
    },
    async pendingRequests(ownerUserId) {
      const rows = await database
        .select()
        .from(signInRequests)
        .where(
          and(
            eq(signInRequests.ownerUserId, ownerUserId),
            inArray(signInRequests.status, [
              "pending",
              "code_required",
              "taken_over",
            ]),
            sql`${signInRequests.expiresAt} > now()`,
          ),
        )
        .orderBy(desc(signInRequests.createdAt))
        .limit(50);
      return rows.map(requestRow);
    },
    async dueRequests({ limit, ownerUserId }) {
      const rows = await database
        .select()
        .from(signInRequests)
        .where(
          and(
            ...(ownerUserId
              ? [eq(signInRequests.ownerUserId, ownerUserId)]
              : []),
            sql`${signInRequests.expiresAt} <= now()`,
            or(
              inArray(signInRequests.status, [
                "pending",
                "code_required",
                "taken_over",
              ]),
              and(
                eq(signInRequests.status, "filling"),
                sql`${signInRequests.fillingUntil} <= now()`,
              ),
            ),
          ),
        )
        .orderBy(asc(signInRequests.expiresAt))
        .limit(limit);
      return rows.map(requestRow);
    },
    async transition(ownerUserId, id, from, to, suite) {
      const changer = async (connexion: Pick<Database, "update">) => {
        const [row] = await connexion
          .update(signInRequests)
          .set(to)
          .where(
            and(
              eq(signInRequests.ownerUserId, ownerUserId),
              eq(signInRequests.id, id),
              inArray(signInRequests.status, [...from]),
            ),
          )
          .returning();
        return row ? requestRow(row) : null;
      };
      if (!suite) return changer(database);
      return database.transaction(async (transaction) => {
        const record = await changer(transaction);
        if (record) await suite(transaction, record);
        return record;
      });
    },
    async logins(ownerUserId, origin) {
      return database
        .select()
        .from(savedLogins)
        .where(
          and(
            eq(savedLogins.ownerUserId, ownerUserId),
            ...(origin ? [eq(savedLogins.origin, origin)] : []),
          ),
        )
        .orderBy(asc(savedLogins.origin), asc(savedLogins.username));
    },
    async login(ownerUserId, id) {
      const [row] = await database
        .select()
        .from(savedLogins)
        .where(
          and(eq(savedLogins.ownerUserId, ownerUserId), eq(savedLogins.id, id)),
        )
        .limit(1);
      return row ?? null;
    },
    async saveLogin(input, inscrire) {
      const now = new Date();
      return database.transaction(async (transaction) => {
        const [row] = await transaction
          .insert(savedLogins)
          .values({ id: randomUUID(), ...input })
          .onConflictDoUpdate({
            target: [
              savedLogins.ownerUserId,
              savedLogins.origin,
              savedLogins.username,
            ],
            set: { encryptedPassword: input.encryptedPassword, updatedAt: now },
          })
          .returning();
        if (!row) throw new Error("The login was not saved.");
        // Escouade (#909) : la ligne en dernier, sur la transaction de l'enregistrement.
        await inscrire?.(transaction, row);
        return row;
      });
    },
    async touchLogin(ownerUserId, id) {
      await database
        .update(savedLogins)
        .set({ lastUsedAt: new Date() })
        .where(
          and(eq(savedLogins.ownerUserId, ownerUserId), eq(savedLogins.id, id)),
        );
    },
    async deleteLogin(ownerUserId, id) {
      const rows = await database
        .delete(savedLogins)
        .where(
          and(eq(savedLogins.ownerUserId, ownerUserId), eq(savedLogins.id, id)),
        )
        .returning({ id: savedLogins.id });
      return rows.length > 0;
    },
    async grantsFor(ownerUserId, botId, origin) {
      return database
        .select(grantColumns)
        .from(savedLoginGrants)
        .innerJoin(savedLogins, eq(savedLogins.id, savedLoginGrants.loginId))
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLogins.ownerUserId, ownerUserId),
            eq(savedLoginGrants.botId, botId),
            eq(savedLogins.origin, origin),
          ),
        )
        .orderBy(asc(savedLoginGrants.createdAt));
    },
    async grants(ownerUserId, loginId) {
      return database
        .select(grantColumns)
        .from(savedLoginGrants)
        .innerJoin(savedLogins, eq(savedLogins.id, savedLoginGrants.loginId))
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            ...(loginId ? [eq(savedLoginGrants.loginId, loginId)] : []),
          ),
        )
        .orderBy(asc(savedLogins.origin), asc(savedLoginGrants.createdAt));
    },
    async confirmGrant(input, inscrire) {
      return database.transaction(async (transaction) => {
        const [before] = await transaction
          .select({ suspendedReason: savedLoginGrants.suspendedReason })
          .from(savedLoginGrants)
          .where(
            and(
              eq(savedLoginGrants.loginId, input.loginId),
              eq(savedLoginGrants.botId, input.botId),
            ),
          )
          .limit(1);
        const now = new Date();
        const [row] = await transaction
          .insert(savedLoginGrants)
          .values({
            id: randomUUID(),
            ...input,
            createdAt: now,
            confirmedAt: now,
          })
          .onConflictDoUpdate({
            target: [savedLoginGrants.loginId, savedLoginGrants.botId],
            set: {
              confirmedAt: now,
              botFingerprint: input.botFingerprint,
              suspendedAt: null,
              suspendedReason: null,
            },
            // Une ligne d'une autre personne pour le même identifiant ne peut pas exister (l'identifiant
            // est à une personne), mais l'écriture se garde quand même par la propriétaire.
            setWhere: eq(savedLoginGrants.ownerUserId, input.ownerUserId),
          })
          .returning();
        if (!row) throw new Error("The sign-in permission was not recorded.");
        const confirmed = {
          grant: row,
          created: !before,
          wasSuspended: before?.suspendedReason ?? null,
        };
        // Escouade (#909) : la ligne en dernier, sur la transaction de l'accord.
        await inscrire?.(transaction, confirmed);
        return confirmed;
      });
    },
    async suspendGrant(ownerUserId, id, reason) {
      const [row] = await database
        .update(savedLoginGrants)
        .set({ suspendedAt: new Date(), suspendedReason: reason })
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLoginGrants.id, id),
            isNull(savedLoginGrants.suspendedAt),
          ),
        )
        .returning();
      return row ?? null;
    },
    async reserveGrant(ownerUserId, id, leaseMs) {
      const rows = await database
        .update(savedLoginGrants)
        .set({
          attemptUntil: sql`now() + ${`${Math.max(1, Math.round(leaseMs))} milliseconds`}::interval`,
        })
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLoginGrants.id, id),
            isNull(savedLoginGrants.suspendedAt),
            or(
              isNull(savedLoginGrants.attemptUntil),
              sql`${savedLoginGrants.attemptUntil} <= now()`,
            ),
          ),
        )
        .returning({ id: savedLoginGrants.id });
      return rows.length > 0;
    },
    async releaseGrant(ownerUserId, id) {
      await database
        .update(savedLoginGrants)
        .set({ attemptUntil: null })
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLoginGrants.id, id),
          ),
        );
    },
    async markGrantUsed(ownerUserId, id) {
      const now = new Date();
      const first = await database
        .update(savedLoginGrants)
        .set({ firstUsedAt: now, lastUsedAt: now })
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLoginGrants.id, id),
            isNull(savedLoginGrants.firstUsedAt),
          ),
        )
        .returning({ id: savedLoginGrants.id });
      if (first.length > 0) return { first: true };
      await database
        .update(savedLoginGrants)
        .set({ lastUsedAt: now })
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLoginGrants.id, id),
          ),
        );
      return { first: false };
    },
    async grantAttemptsSince(grantId, since) {
      const [row] = await database
        .select({ attempts: count() })
        .from(signInRequests)
        .where(
          and(
            eq(signInRequests.grantId, grantId),
            gte(signInRequests.createdAt, since),
          ),
        );
      return row?.attempts ?? 0;
    },
    async lastGrantedSignIn(grantId) {
      const [row] = await database
        .select({ resolvedAt: signInRequests.resolvedAt })
        .from(signInRequests)
        .where(
          and(
            eq(signInRequests.grantId, grantId),
            eq(signInRequests.method, "granted"),
            eq(signInRequests.status, "signed_in"),
          ),
        )
        .orderBy(desc(signInRequests.resolvedAt))
        .limit(1);
      return row?.resolvedAt ?? null;
    },
    async openRequestsFor(ownerUserId, botId, origin) {
      const [row] = await database
        .select({ open: count() })
        .from(signInRequests)
        .where(
          and(
            eq(signInRequests.ownerUserId, ownerUserId),
            eq(signInRequests.botId, botId),
            eq(signInRequests.origin, origin),
            inArray(signInRequests.status, STILL_OPEN),
            sql`${signInRequests.expiresAt} > now()`,
          ),
        );
      return row?.open ?? 0;
    },
    async deleteGrant(ownerUserId, id) {
      const [existing] = await database
        .select(grantColumns)
        .from(savedLoginGrants)
        .innerJoin(savedLogins, eq(savedLogins.id, savedLoginGrants.loginId))
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLoginGrants.id, id),
          ),
        )
        .limit(1);
      if (!existing) return null;
      const rows = await database
        .delete(savedLoginGrants)
        .where(
          and(
            eq(savedLoginGrants.ownerUserId, ownerUserId),
            eq(savedLoginGrants.id, id),
          ),
        )
        .returning({ id: savedLoginGrants.id });
      return rows.length > 0 ? existing : null;
    },
  };
}

/**
 * Escouade (#909) : la place de la transaction pour une inscription du magasin en mémoire. Un
 * registre sans base (`AuditStore` sans `dans`) reçoit sa ligne sans elle (`inscription`).
 */
const SANS_TRANSACTION = undefined as unknown as AuditTransaction;

/** The same contract in memory, for tests and for a deployment wired without a database. */
export function createMemoryPasswordStore(): PasswordStore & {
  requests: Map<string, SignInRequestRecord>;
  saved: Map<string, SavedLoginRecord>;
  grantRows: Map<string, SavedLoginGrantRecord>;
} {
  const requests = new Map<string, SignInRequestRecord>();
  const saved = new Map<string, SavedLoginRecord>();
  const grantRows = new Map<string, SavedLoginGrantRecord>();
  const withOrigin = (
    grant: SavedLoginGrantRecord,
  ): SavedLoginGrantWithOrigin | null => {
    const login = saved.get(grant.loginId);
    return login && login.ownerUserId === grant.ownerUserId
      ? { ...grant, origin: login.origin }
      : null;
  };
  const ownGrants = (ownerUserId: string) =>
    [...grantRows.values()]
      .filter((grant) => grant.ownerUserId === ownerUserId)
      .map(withOrigin)
      .filter((grant): grant is SavedLoginGrantWithOrigin => grant !== null);
  return {
    requests,
    saved,
    grantRows,
    async createRequest(input, inscrire) {
      const record: SignInRequestRecord = {
        ...input,
        status: "pending",
        method: null,
        outcome: null,
        controlRequestId: null,
        createdAt: new Date(),
        resolvedAt: null,
        fillingUntil: null,
        grantId: null,
      };
      // Sans base, sans transaction : la ligne d'abord, et un refus ne laisse rien.
      await inscrire?.(SANS_TRANSACTION, { ...record });
      requests.set(record.id, record);
      return { ...record };
    },
    async request(ownerUserId, id) {
      const row = requests.get(id);
      return row && row.ownerUserId === ownerUserId ? { ...row } : null;
    },
    async pendingRequests(ownerUserId) {
      return [...requests.values()].filter(
        (row) =>
          row.ownerUserId === ownerUserId &&
          ["pending", "code_required", "taken_over"].includes(row.status) &&
          row.expiresAt > new Date(),
      );
    },
    async dueRequests({ limit, ownerUserId }) {
      const now = new Date();
      return [...requests.values()]
        .filter(
          (row) =>
            (!ownerUserId || row.ownerUserId === ownerUserId) &&
            row.expiresAt <= now &&
            (["pending", "code_required", "taken_over"].includes(row.status) ||
              (row.status === "filling" &&
                row.fillingUntil !== null &&
                row.fillingUntil <= now)),
        )
        .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },
    async transition(ownerUserId, id, from, to, suite) {
      const row = requests.get(id);
      if (!row || row.ownerUserId !== ownerUserId || !from.includes(row.status))
        return null;
      Object.assign(row, to);
      await suite?.(SANS_TRANSACTION, { ...row });
      return { ...row };
    },
    async logins(ownerUserId, origin) {
      return [...saved.values()].filter(
        (row) =>
          row.ownerUserId === ownerUserId && (!origin || row.origin === origin),
      );
    },
    async login(ownerUserId, id) {
      const row = saved.get(id);
      return row && row.ownerUserId === ownerUserId ? { ...row } : null;
    },
    async saveLogin(input, inscrire) {
      const existing = [...saved.values()].find(
        (row) =>
          row.ownerUserId === input.ownerUserId &&
          row.origin === input.origin &&
          row.username === input.username,
      );
      if (existing) {
        const updated = {
          ...existing,
          encryptedPassword: input.encryptedPassword,
          updatedAt: new Date(),
        };
        await inscrire?.(SANS_TRANSACTION, { ...updated });
        Object.assign(existing, updated);
        return { ...existing };
      }
      const record: SavedLoginRecord = {
        id: randomUUID(),
        ...input,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastUsedAt: null,
      };
      await inscrire?.(SANS_TRANSACTION, { ...record });
      saved.set(record.id, record);
      return { ...record };
    },
    async touchLogin(ownerUserId, id) {
      const row = saved.get(id);
      if (row && row.ownerUserId === ownerUserId) row.lastUsedAt = new Date();
    },
    async deleteLogin(ownerUserId, id) {
      const row = saved.get(id);
      if (!row || row.ownerUserId !== ownerUserId) return false;
      saved.delete(id);
      // Comme la clé étrangère : les accords de l'identifiant partent avec lui.
      for (const grant of [...grantRows.values()])
        if (grant.loginId === id) {
          grantRows.delete(grant.id);
          for (const request of requests.values())
            if (request.grantId === grant.id) request.grantId = null;
        }
      return true;
    },
    async grantsFor(ownerUserId, botId, origin) {
      return ownGrants(ownerUserId).filter(
        (grant) => grant.botId === botId && grant.origin === origin,
      );
    },
    async grants(ownerUserId, loginId) {
      return ownGrants(ownerUserId).filter(
        (grant) => !loginId || grant.loginId === loginId,
      );
    },
    async confirmGrant(input, inscrire) {
      const existing = [...grantRows.values()].find(
        (grant) =>
          grant.loginId === input.loginId && grant.botId === input.botId,
      );
      const now = new Date();
      if (existing) {
        if (existing.ownerUserId !== input.ownerUserId)
          throw new Error("The sign-in permission was not recorded.");
        const wasSuspended = existing.suspendedReason;
        const renewed = {
          ...existing,
          confirmedAt: now,
          botFingerprint: input.botFingerprint,
          suspendedAt: null,
          suspendedReason: null,
        };
        await inscrire?.(SANS_TRANSACTION, {
          grant: { ...renewed },
          created: false,
          wasSuspended,
        });
        Object.assign(existing, renewed);
        return { grant: { ...existing }, created: false, wasSuspended };
      }
      const grant: SavedLoginGrantRecord = {
        id: randomUUID(),
        ...input,
        createdAt: now,
        confirmedAt: now,
        firstUsedAt: null,
        lastUsedAt: null,
        suspendedAt: null,
        suspendedReason: null,
        attemptUntil: null,
      };
      await inscrire?.(SANS_TRANSACTION, {
        grant: { ...grant },
        created: true,
        wasSuspended: null,
      });
      grantRows.set(grant.id, grant);
      return { grant: { ...grant }, created: true, wasSuspended: null };
    },
    async suspendGrant(ownerUserId, id, reason) {
      const grant = grantRows.get(id);
      if (!grant || grant.ownerUserId !== ownerUserId || grant.suspendedAt)
        return null;
      grant.suspendedAt = new Date();
      grant.suspendedReason = reason;
      return { ...grant };
    },
    async reserveGrant(ownerUserId, id, leaseMs) {
      const grant = grantRows.get(id);
      const now = new Date();
      if (
        !grant ||
        grant.ownerUserId !== ownerUserId ||
        grant.suspendedAt ||
        (grant.attemptUntil && grant.attemptUntil > now)
      )
        return false;
      grant.attemptUntil = new Date(now.getTime() + leaseMs);
      return true;
    },
    async releaseGrant(ownerUserId, id) {
      const grant = grantRows.get(id);
      if (grant && grant.ownerUserId === ownerUserId) grant.attemptUntil = null;
    },
    async markGrantUsed(ownerUserId, id) {
      const grant = grantRows.get(id);
      if (!grant || grant.ownerUserId !== ownerUserId) return { first: false };
      const now = new Date();
      const first = grant.firstUsedAt === null;
      if (first) grant.firstUsedAt = now;
      grant.lastUsedAt = now;
      return { first };
    },
    async grantAttemptsSince(grantId, since) {
      return [...requests.values()].filter(
        (request) => request.grantId === grantId && request.createdAt >= since,
      ).length;
    },
    async lastGrantedSignIn(grantId) {
      const done = [...requests.values()]
        .filter(
          (request) =>
            request.grantId === grantId &&
            request.method === "granted" &&
            request.status === "signed_in" &&
            request.resolvedAt,
        )
        .map((request) => request.resolvedAt as Date)
        .sort((a, b) => b.getTime() - a.getTime());
      return done[0] ?? null;
    },
    async openRequestsFor(ownerUserId, botId, origin) {
      const now = new Date();
      return [...requests.values()].filter(
        (request) =>
          request.ownerUserId === ownerUserId &&
          request.botId === botId &&
          request.origin === origin &&
          STILL_OPEN.includes(request.status) &&
          request.expiresAt > now,
      ).length;
    },
    async deleteGrant(ownerUserId, id) {
      const grant = grantRows.get(id);
      if (!grant || grant.ownerUserId !== ownerUserId) return null;
      const shown = withOrigin(grant);
      grantRows.delete(id);
      for (const request of requests.values())
        if (request.grantId === id) request.grantId = null;
      return shown;
    },
  };
}
