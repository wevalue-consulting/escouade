import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { SignInMethod, SignInStatus } from "../../passwords/types";
import { users } from "./core";
import { jsonb } from "./json";

/**
 * One person's saved logins, for the private sign-in form.
 *
 * The password is the same AES-GCM envelope `credentials.encrypted_value` holds (credentials.ts,
 * `encryptSecret`), under the deployment's KEY_ENCRYPTION_KEY. It is decrypted only on the path that
 * types it into a Bot's browser after the person confirmed that sign-in, and it is never returned by
 * any route: the list says which site and which username, nothing more.
 */
export const savedLogins = pgTable(
  "saved_logins",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Scheme, host and port, e.g. `https://example.com`. Never a path. */
    origin: text("origin").notNull(),
    username: text("username").notNull(),
    encryptedPassword: text("encrypted_password").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("saved_logins_owner_origin_username_idx").on(
      t.ownerUserId,
      t.origin,
      t.username,
    ),
    index("saved_logins_owner_idx").on(t.ownerUserId),
  ],
);

/**
 * Escouade (#225, spec 13 §3) : l'accord d'une personne, pour qu'un collègue IA se connecte à un site
 * avec l'un de ses identifiants enregistrés, sans lui redemander, quand personne ne regarde.
 *
 * Un accord relie un identifiant enregistré (donc un site, une origine exacte) à un collègue IA, pour
 * la personne qui l'a donné. Il ne contient aucun secret : le mot de passe reste dans
 * `saved_logins`, chiffré. Il est créé par le serveur seulement, après une connexion réussie par le
 * formulaire, case cochée (`passwords/service.ts`), et supprimé avec l'identifiant.
 *
 * - `confirmedAt` : la dernière connexion réussie par le formulaire avec la case ;
 * - `botFingerprint` : l'empreinte du collègue IA à ce moment (`passwords/grants.ts`) ; une empreinte
 *   différente suspend l'accord ;
 * - `firstUsedAt` : la première connexion par l'accord, qui déclenche l'avis à la personne, une fois ;
 * - `suspendedAt`, `suspendedReason` : une suspension, levée par la prochaine confirmation ;
 * - `attemptUntil` : une tentative en cours, une seule à la fois.
 */
export const savedLoginGrants = pgTable(
  "saved_login_grants",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    loginId: text("login_id")
      .notNull()
      .references(() => savedLogins.id, { onDelete: "cascade" }),
    /** Pas une clé étrangère : un collègue IA supprimé garde sa ligne, et l'accord est vérifié à chaque usage. */
    botId: text("bot_id").notNull(),
    botFingerprint: text("bot_fingerprint").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    suspendedReason: text("suspended_reason"),
    /**
     * La réservation d'une tentative en cours : posée par une écriture conditionnelle juste avant le
     * remplissage (`reserveGrant`), levée à la fin. Deux tours ne remplissent jamais ensemble avec
     * le même accord, et un accord suspendu avant la réservation n'est pas rempli. Passé ce
     * moment, une tentative abandonnée (serveur arrêté) ne bloque plus l'accord.
     */
    attemptUntil: timestamp("attempt_until", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("saved_login_grants_login_bot_idx").on(t.loginId, t.botId),
    index("saved_login_grants_owner_bot_idx").on(t.ownerUserId, t.botId),
  ],
);

/**
 * A Bot asking its owner to sign it in to a website.
 *
 * Holds no credential at any point: the form posts the username and password to the server, the
 * server hands them to the Bot's computer, and only the outcome is written here. `continuation` is
 * the interrupted headless turn, the same shape an approval keeps, so an unattended turn can resume
 * with the outcome once the person has answered.
 */
export const signInRequests = pgTable(
  "sign_in_requests",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id").notNull(),
    origin: text("origin").notNull(),
    reason: text("reason"),
    status: text("status").$type<SignInStatus>().notNull().default("pending"),
    method: text("method").$type<SignInMethod>(),
    /** What the Bot is told, never containing a credential. */
    outcome: text("outcome"),
    threadId: text("thread_id"),
    toolCallId: text("tool_call_id"),
    /** The takeover request, when the person chose to sign in by hand. */
    controlRequestId: text("control_request_id"),
    continuation: jsonb("continuation"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /** While `filling`: past this, the attempt is treated as abandoned and the request reopens. */
    fillingUntil: timestamp("filling_until", { withTimezone: true }),
    /**
     * Escouade (#225) : l'accord par lequel le serveur a rempli cette demande sans formulaire
     * (méthode `granted`). Sert au plafond (trois connexions par accord en 24 heures) et à la
     * redemande rapprochée (dix minutes). Vidé si l'accord est supprimé.
     */
    grantId: text("grant_id").references(() => savedLoginGrants.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    index("sign_in_requests_owner_idx").on(t.ownerUserId, t.status),
    index("sign_in_requests_grant_idx").on(t.grantId, t.createdAt),
    check(
      "sign_in_requests_status_check",
      sql`${t.status} IN ('pending', 'filling', 'code_required', 'taken_over', 'signed_in', 'failed', 'cancelled', 'expired')`,
    ),
    check(
      "sign_in_requests_method_check",
      sql`${t.method} IS NULL OR ${t.method} IN ('typed', 'saved', 'takeover', 'granted')`,
    ),
  ],
);
