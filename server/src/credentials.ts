import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { type AuditStore, recordAuditEvent } from "./audit";
import type { Database } from "./db/client";
import { reasonWithoutStatement } from "./db/query-failure";
import {
  type credentialKind,
  credentials,
  mcpServers,
  users,
} from "./db/schema";
import {
  environmentKeyRefusal,
  MODEL_KEY_VARIABLE,
  ModelAddressMissingError,
  type ModelProvider,
  modelAddress,
  modelCredentialRefusal,
  storedKeyRefusal,
} from "./model-address";
import {
  auMieux,
  type Inscription,
  inscription,
  TraceRefuseeError,
} from "./trace-obligatoire";

/**
 * Escouade (#357) : l'enveloppe d'une valeur chiffrée par `KEY_ENCRYPTION_KEY`.
 *
 * - `version: 2` : AES-256-GCM avec, pour données associées, la place de la valeur
 *   ({@link EnvelopePlace}).
 * - `version: 1` : la même chose sans données associées, le format d'avant #357. Elle se lit sans
 *   place, parce qu'une installation en service en garde partout.
 *
 * Les deux se lisent ; {@link ENVELOPE_WRITE_VERSION} dit laquelle s'écrit. Ce que la lecture de la
 * version 1 laisse ouvert, et quand la retirer : guide du RSSI, « Les valeurs chiffrées et leur
 * place ».
 */
type CredentialEnvelope = {
  version: 1 | 2;
  iv: string;
  ciphertext: string;
};

/**
 * Escouade (#357, #363) : la version des enveloppes que ce code écrit. **2 depuis #363.**
 *
 * Déploiement en deux temps. v0.2.11 (#357) lit les deux formats et écrit encore la version 1.
 * Depuis #363, chaque écriture est en version 2, liée à sa place, et une valeur de version 1 passe
 * en version 2 à sa prochaine écriture : création et rotation dans le coffre, verrou d'une connexion
 * SSO et `/sso/update-provider`, mot de passe enregistré de nouveau, connexion du Recorder, valeur
 * scellée. Revenir à v0.2.11 reste sûr, elle lit la version 2 à sa place ; revenir plus loin demande
 * de restaurer une sauvegarde, car l'image d'avant #357 ne la lit pas.
 *
 * Une constante, sans réglage d'exploitation ni de test : ce qu'écrivent les tests est ce qu'écrit
 * le serveur. Les valeurs de version 1 qu'ils lisent sont écrites par l'ancien code, recopié dans
 * `tests/support/enveloppe-v1.ts`.
 */
export const ENVELOPE_WRITE_VERSION: 1 | 2 = 2;

/**
 * Escouade (#357) : où une valeur chiffrée a le droit d'être lue.
 *
 * Elle entre dans le calcul de l'étiquette d'AES-GCM (les données associées) sans être écrite dans
 * l'enveloppe : celui qui lit la redonne, depuis la ligne qu'il lit. Une enveloppe recopiée dans une
 * autre ligne, une autre colonne ou une autre table ne se déchiffre donc plus, même sous la bonne
 * clé, et la base ne peut plus servir à faire déchiffrer un secret ailleurs que là où il a été
 * chiffré.
 *
 * - `table` : la table, ou l'usage quand la valeur ne vit pas dans une ligne ;
 * - `field` : la colonne, ou le champ ;
 * - `row` : ce qui désigne la ligne, et qui ne change pas tant que la valeur y vit (l'identifiant,
 *   ou la clé unique quand l'identifiant n'est connu qu'après l'écriture).
 */
export type EnvelopePlace = {
  table: string;
  field: string;
  row: readonly string[];
};

/** Le nom de la règle, en tête des données associées : une autre règle ne pourra pas s'y méprendre. */
const PLACE_LABEL = "escouade/enveloppe/2";

/**
 * Escouade (#357) : les données associées d'une place. Un tableau JSON plutôt que des morceaux
 * joints par un séparateur : les clés des coffres en contiennent déjà (`<personne>:<compte>:<id>`),
 * et deux places différentes ne doivent jamais donner la même chaîne.
 */
function associatedData(place: EnvelopePlace) {
  return encoder.encode(
    JSON.stringify([PLACE_LABEL, place.table, place.field, ...place.row]),
  );
}

/** Escouade (#357) : la place d'une valeur du coffre (`credentials.encrypted_value`), son id. */
export function credentialPlace(id: string): EnvelopePlace {
  return { table: "credentials", field: "encrypted_value", row: [id] };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Derived from the enum rather than written out again.
 *
 * These were two lists that had to agree, and nothing made them. A kind added to the schema and not
 * here fails at the point of use with a type error about an unrelated call site; a kind removed from
 * the schema and left here compiles and then violates a check constraint at runtime. One source now.
 */
export type CredentialKind = (typeof credentialKind.enumValues)[number];

export type CredentialStatus = {
  id: string;
  kind: CredentialKind;
  provider: string;
  keyId: string;
  metadata: Record<string, unknown>;
  revokedAt: Date | null;
};

/**
 * Escouade (#522) : une ligne de la page Identifiants, avec les noms de ce que ses clés désignent.
 *
 * La page montrait la clé du connecteur (`provider`) et l'identifiant de la personne (`keyId`), pas
 * leurs noms. Elle reçoit au plus deux noms de plus, et rien d'autre : ce que l'administrateur voit déjà
 * ailleurs.
 * - `providerName` : le titre du connecteur, celui de la page Connecteurs, pour un identifiant rangé
 *   sous un connecteur (`mcp`, `mcp_oauth_client`, `mcp_user_token`).
 * - `ownerName` : la personne d'un `mcp_user_token`, comme la page Personnes la nomme, par son nom,
 *   ou son adresse quand elle n'en a pas.
 * Absents quand la ligne qu'ils nommeraient n'existe plus (un connecteur retiré, une personne
 * effacée) : la page montre alors la clé, comme avant.
 */
export type CredentialListing = CredentialStatus & {
  providerName?: string;
  ownerName?: string;
};

/** Les genres rangés sous un connecteur : leur `provider` est l'id du serveur. */
const KINDS_FILED_UNDER_A_CONNECTOR = new Set<CredentialKind>([
  "mcp",
  "mcp_oauth_client",
  "mcp_user_token",
]);

/**
 * Escouade (#522) : les noms de la page Identifiants ({@link CredentialListing}), lus en deux
 * requêtes, quel que soit le nombre de lignes. Seuls le titre du connecteur, le nom et l'adresse
 * de la personne sont lus ; seuls le titre et le nom (ou l'adresse) sont rendus.
 */
export function credentialNamesReader(database: Database) {
  return async (rows: CredentialStatus[]): Promise<CredentialListing[]> => {
    const serverIds = [
      ...new Set(
        rows
          .filter((row) => KINDS_FILED_UNDER_A_CONNECTOR.has(row.kind))
          .map((row) => row.provider),
      ),
    ];
    const ownerIds = [
      ...new Set(
        rows
          .filter((row) => row.kind === "mcp_user_token")
          .map((row) => row.keyId),
      ),
    ];
    const servers =
      serverIds.length > 0
        ? await database
            .select({ id: mcpServers.id, title: mcpServers.title })
            .from(mcpServers)
            .where(inArray(mcpServers.id, serverIds))
        : [];
    const owners =
      ownerIds.length > 0
        ? await database
            .select({ id: users.id, name: users.name, email: users.email })
            .from(users)
            .where(inArray(users.id, ownerIds))
        : [];
    const titles = new Map(servers.map((server) => [server.id, server.title]));
    const people = new Map(
      owners.map((owner) => [owner.id, owner.name || owner.email]),
    );
    return rows.map((row) => {
      const providerName = KINDS_FILED_UNDER_A_CONNECTOR.has(row.kind)
        ? titles.get(row.provider)
        : undefined;
      const ownerName =
        row.kind === "mcp_user_token" ? people.get(row.keyId) : undefined;
      return {
        ...row,
        ...(providerName ? { providerName } : {}),
        ...(ownerName ? { ownerName } : {}),
      };
    });
  };
}

type StoredCredential = {
  id: string;
  revokedAt: Date | null;
};

export type CredentialStoreValue = {
  /**
   * Escouade (#357) : l'id de la ligne, quand l'enveloppe a été chiffrée pour lui
   * ({@link sealCredential}). Sans lui, la base en tire un, et une enveloppe liée à un autre id ne
   * se lirait pas : la base refuse donc une enveloppe de version 2 sans son id.
   */
  id?: string;
  kind: CredentialKind;
  provider: string;
  keyId: string;
  metadata: Record<string, unknown>;
  encryptedValue: string;
};

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Where a credential write runs.
 *
 * A caller already inside a transaction passes it here, so the write joins that
 * transaction rather than opening one of its own on a second pooled connection.
 * Two connections would mean the credential committing separately from the
 * change that asked for it, and, since the caller is usually holding row locks
 * by then, a pool with nothing spare to hand out deadlocks instead. See the
 * note on `max` in `db/client.ts`.
 */
export type CredentialExecutor =
  | Pick<Database, "select" | "insert" | "update">
  | Pick<Transaction, "select" | "insert" | "update">;

export type CredentialStore = {
  /**
   * Escouade (#909, cinquième lot) : `inscrire`, la ligne du registre de la clé posée, écrite en
   * dernier sur la transaction que le coffre ouvre pour elle (`trace-obligatoire.ts`) : un refus du
   * registre défait la clé. Jamais avec `executor` : la transaction d'un appelant écrit sa propre
   * ligne.
   */
  create: (
    value: CredentialStoreValue,
    executor?: CredentialExecutor,
    inscrire?: Inscription<StoredCredential>,
  ) => Promise<StoredCredential>;
  /**
   * Re-encrypt a live row in place, keeping the id everything already points at.
   *
   * A vendor whose refresh token ROTATES is the one caller. It has already killed the old token at
   * its end by the time it answers, so there is no second grant left to withdraw and nothing to
   * learn from a new row — only a row per tool call, forever. A person RECONNECTING still goes
   * through `rotate`, because that is the act that leaves a live grant behind for us to withdraw at
   * our side too.
   *
   * A revoked or missing row is refused rather than written through: a grant somebody withdrew must
   * not come back to life by being handed a fresh secret.
   *
   * Without an executor this writes on its own connection. With one it joins the caller's
   * transaction, which is how the caller that has locked this row spends the token under that lock:
   * the write has to commit with the lock rather than beside it.
   */
  updateSecret: (
    id: string,
    encryptedValue: string,
    executor?: CredentialExecutor,
  ) => Promise<void>;
  /**
   * Replace one credential with another, atomically.
   *
   * Retiring the old secret and storing the new one are one decision, so they
   * are one write. Two separate calls cannot be made safe from the outside:
   * an `UPDATE` can commit and still throw on the way back, and no compensating
   * revoke survives the process being killed between them.
   *
   * Without an executor this opens its own transaction. With one it runs inside
   * the caller's, and is atomic with whatever else that transaction is doing.
   *
   * Escouade (#909, cinquième lot) : `inscrire`, la ligne du registre du remplacement, écrite en
   * dernier sur cette transaction : un refus du registre défait les deux écritures, et l'ancienne
   * clé reste vivante. Jamais avec `executor`, comme pour `create`.
   */
  rotate: (
    input: CredentialStoreValue & { previousCredentialId: string },
    executor?: CredentialExecutor,
    inscrire?: Inscription<StoredCredential>,
  ) => Promise<StoredCredential>;
  revoke: (id: string, executor?: CredentialExecutor) => Promise<Date>;
  /** Whether this credential exists and has not been revoked. */
  isLive: (id: string, executor?: CredentialExecutor) => Promise<boolean>;
  /**
   * The live credential for a key, if this deployment holds one.
   *
   * At most one can exist, which is what `credentials_active_key_idx`
   * enforces, so a caller about to store a secret for a key can ask whether it
   * is replacing something rather than finding out from a failed insert.
   */
  findLiveByKey: (
    key: { kind: CredentialKind; provider: string; keyId: string },
    executor?: CredentialExecutor,
  ) => Promise<{ id: string } | null>;
};

export type CredentialSecretReader = {
  readSecret: (id: string) => Promise<{
    encryptedValue: string;
    revokedAt: Date | null;
  } | null>;
};

export type CredentialStatusReader = {
  list: () => Promise<CredentialStatus[]>;
};

export type ModelCredentialSecretReader = {
  readModelSecret: (input: {
    provider: "openai" | "anthropic";
    keyId: string;
  }) => Promise<{ id: string; encryptedValue: string } | null>;
};

type CredentialService = {
  encryptionKey: string;
  store: CredentialStore;
  auditStore: AuditStore;
};

async function aesKey(encodedKey: string) {
  return crypto.subtle.importKey(
    "raw",
    Buffer.from(encodedKey, "base64"),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

function parseEnvelope(value: string): CredentialEnvelope {
  try {
    const envelope = JSON.parse(value) as CredentialEnvelope;
    if (
      (envelope.version !== 1 && envelope.version !== 2) ||
      typeof envelope.iv !== "string" ||
      typeof envelope.ciphertext !== "string"
    ) {
      throw new Error("invalid envelope");
    }
    return envelope;
  } catch {
    throw new Error("Credential envelope is invalid");
  }
}

/**
 * Escouade (#357) : la version d'une enveloppe, `null` pour ce qui n'en est pas une. Lue sans la
 * clé : elle dit seulement si la valeur est liée à sa place (2) ou d'avant #357 (1).
 */
export function envelopeVersion(value: string): 1 | 2 | null {
  try {
    return parseEnvelope(value).version;
  } catch {
    return null;
  }
}

/**
 * Chiffre une valeur pour une place, et pour elle seule (#357).
 *
 * La place est exigée : un appel qui ne dit pas où la valeur sera rangée ne compile pas. Elle entre
 * dans le chiffrement en version 2, celle qui s'écrit depuis #363 ({@link ENVELOPE_WRITE_VERSION}).
 */
export async function encryptSecret(
  encodedKey: string,
  plaintext: string,
  place: EnvelopePlace,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const version = ENVELOPE_WRITE_VERSION;
  const ciphertext = await crypto.subtle.encrypt(
    version === 2
      ? { name: "AES-GCM", iv, additionalData: associatedData(place) }
      : { name: "AES-GCM", iv },
    await aesKey(encodedKey),
    encoder.encode(plaintext),
  );

  return JSON.stringify({
    version,
    iv: Buffer.from(iv).toString("base64"),
    ciphertext: Buffer.from(ciphertext).toString("base64"),
  } satisfies CredentialEnvelope);
}

/**
 * Déchiffre une valeur lue à cette place (#357).
 *
 * Une enveloppe de version 2 ne s'ouvre qu'avec la place où elle a été chiffrée : ailleurs,
 * AES-GCM refuse son étiquette (`OperationError`), comme pour une clé changée. Une enveloppe de
 * version 1, écrite avant #363 (jusqu'à v0.2.11), s'ouvre sans place : c'est la lecture des
 * installations en service et des sauvegardes, jusqu'à ce que le rechiffrement de ce qui reste
 * permette de la retirer (guide du RSSI).
 * Une enveloppe de version 2 dont on a réécrit la version en 1 ne s'ouvre pas : son étiquette a
 * été calculée avec la place.
 */
export async function decryptSecret(
  encodedKey: string,
  value: string,
  place: EnvelopePlace,
) {
  const envelope = parseEnvelope(value);
  const plaintext = await crypto.subtle.decrypt(
    envelope.version === 2
      ? {
          name: "AES-GCM",
          iv: Buffer.from(envelope.iv, "base64"),
          additionalData: associatedData(place),
        }
      : { name: "AES-GCM", iv: Buffer.from(envelope.iv, "base64") },
    await aesKey(encodedKey),
    Buffer.from(envelope.ciphertext, "base64"),
  );

  return decoder.decode(plaintext);
}

/**
 * Escouade (#357) : une valeur à ranger dans une nouvelle ligne du coffre, chiffrée pour cette
 * ligne. L'id est tiré ici, avant l'écriture, parce que c'est lui la place : l'id que la base
 * tirerait n'est connu qu'après. Le passer à `create` ou `rotate` avec l'enveloppe.
 */
export async function sealCredential(
  encodedKey: string,
  plaintext: string,
): Promise<{ id: string; encryptedValue: string }> {
  const id = randomUUID();
  return {
    id,
    encryptedValue: await encryptSecret(
      encodedKey,
      plaintext,
      credentialPlace(id),
    ),
  };
}

/**
 * The vault answered, and what it holds cannot be spent: the row is gone, or it is revoked.
 *
 * CRITERION. This is the ONLY thing {@link decryptCredentialForUse} raises that means "access was
 * withdrawn". Everything else it can raise — a query this database refused, a connection it could
 * not open, an envelope that would not decrypt — is a fault, and a caller must be able to tell the
 * two apart without reading either message.
 *
 * REASON. The two used to be plain `Error`s and the only thing separating them from a fault was
 * their wording, which `plugins/store.ts` matched on: a message containing "revoked" or "not found"
 * was a withdrawal, anything else was an error. drizzle reports a failed query as a message that
 * BEGINS `Failed query: select "encrypted_value", "revoked_at" from "credentials" …`, so the column
 * this function reads put the substring into every database fault on this very read — Postgres
 * down, a wrong address, a cancelled statement — and each was announced to the person, the model and
 * the operator as an administrator having taken the credential away. A class cannot be produced by
 * accident that way, and it survives a reworded sentence, which is the same argument
 * `TokenRefusedError` carries a `code` for rather than a phrase in its prose.
 *
 * ONE CLASS FOR BOTH STATES, because no caller acts on the difference: the row being absent and the
 * row being retired are both "this credential is not available and will not become available", and
 * the step is the same. The messages stay distinct for whoever is reading a log.
 */
export class CredentialUnusableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialUnusableError";
  }
}

/**
 * An administrator asked to revoke or rotate a credential that cannot be revoked or rotated as asked.
 *
 * The id names no credential, or one already revoked, or one that is not what the input describes.
 * It carries the status the route answers with. As a plain `Error` it left the route as a bare 500,
 * so a second click on Revoke read as the deployment being broken rather than the credential being
 * gone already.
 */
export class CredentialRefusedError extends Error {
  readonly status: 404 | 409;

  constructor(message: string, status: 404 | 409) {
    super(message);
    this.name = "CredentialRefusedError";
    this.status = status;
  }
}

export async function decryptCredentialForUse(
  encodedKey: string,
  reader: CredentialSecretReader,
  credentialId: string,
) {
  const credential = await reader.readSecret(credentialId);
  if (!credential) {
    throw new CredentialUnusableError("Credential was not found");
  }
  if (credential.revokedAt) {
    throw new CredentialUnusableError("Credential is revoked");
  }

  return decryptSecret(
    encodedKey,
    credential.encryptedValue,
    credentialPlace(credentialId),
  );
}

/**
 * The deployment's model key: the vault's, then the environment's, or `null` when there is none.
 *
 * Escouade (#175) : seconde barrière derrière le refus du démarrage. Sans l'adresse du fournisseur
 * (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`), aucune clé n'est rendue : une clé trouvée lève
 * {@link ModelAddressMissingError}, dont le message est le refus qu'une personne lit, et chaque appel
 * au modèle qui passe par ici est refusé avant de partir. Sans clé du tout, `null`, comme avant.
 */
export async function resolveModelApiKey(input: {
  encryptionKey: string;
  reader: ModelCredentialSecretReader;
  provider: "openai" | "anthropic";
  keyId: string;
  environment: Record<string, string | undefined>;
}) {
  const addressed = Boolean(modelAddress(input.provider, input.environment));
  const stored = await input.reader.readModelSecret({
    provider: input.provider,
    keyId: input.keyId,
  });
  if (stored) {
    if (!addressed)
      throw new ModelAddressMissingError(storedKeyRefusal(input.provider));
    return decryptSecret(
      input.encryptionKey,
      stored.encryptedValue,
      credentialPlace(stored.id),
    );
  }

  const environmentKey =
    input.environment[MODEL_KEY_VARIABLE[input.provider]]?.trim();
  if (!environmentKey) return null;
  if (!addressed)
    throw new ModelAddressMissingError(environmentKeyRefusal(input.provider));
  return environmentKey;
}

/**
 * Escouade (#357) : une enveloppe liée à sa ligne n'entre pas sans l'id de cette ligne.
 *
 * Sans lui, la base tirerait un autre id, et la valeur rangée ne se lirait jamais : l'erreur
 * arriverait au premier usage, loin de l'écriture qui l'a causée. Lu sans la clé, sur la seule
 * version de l'enveloppe.
 */
function requireBoundId(value: CredentialStoreValue): void {
  if (!value.id && envelopeVersion(value.encryptedValue) === 2) {
    throw new Error(
      "A credential envelope bound to its row needs the id it was bound to (sealCredential)",
    );
  }
}

/**
 * Escouade (#909, cinquième lot) : une ligne du registre ne s'écrit que sur la transaction que le
 * coffre ouvre lui-même. Un appelant qui passe la sienne (`executor`) y écrit sa propre ligne : les
 * deux ensemble seraient une erreur de programme, dite comme telle plutôt qu'une ligne écrite à côté.
 */
function refuseInscriptionInCallerTransaction(
  executor: CredentialExecutor | undefined,
): void {
  if (executor)
    throw new Error(
      "A credential's audit line is written on the vault's own transaction, not on a caller's",
    );
}

export function createCredentialStore(
  database: Database,
): CredentialStore &
  CredentialSecretReader &
  CredentialStatusReader &
  ModelCredentialSecretReader {
  return {
    create: async (value, executor, inscrire) => {
      requireBoundId(value);
      const write = async (writer: CredentialExecutor) => {
        const [credential] = await writer
          .insert(credentials)
          .values(value)
          .returning({ id: credentials.id, revokedAt: credentials.revokedAt });

        if (!credential) {
          throw new Error("Credential could not be stored");
        }
        return credential;
      };
      if (!inscrire) return write(executor ?? database);
      refuseInscriptionInCallerTransaction(executor);
      // Escouade (#909) : la clé et sa ligne, ensemble ou pas du tout.
      return database.transaction(async (transaction) => {
        const credential = await write(transaction);
        await inscrire(transaction, credential);
        return credential;
      });
    },
    updateSecret: async (id, encryptedValue, executor = database) => {
      const [credential] = await executor
        .update(credentials)
        .set({ encryptedValue, updatedAt: new Date() })
        .where(and(eq(credentials.id, id), isNull(credentials.revokedAt)))
        .returning({ id: credentials.id });

      /*
       * One statement, so nothing can revoke the row between a check and the write.
       *
       * The cost is that "no such row" and "revoked" arrive as the same answer, hence the one
       * message naming both. The caller acts identically on either: it refuses its call.
       */
      if (!credential) {
        throw new Error("Credential was not found or is revoked");
      }
    },
    rotate: async (input, executor, inscrire) => {
      requireBoundId(input);
      const write = async (transaction: CredentialExecutor) => {
        /**
         * The previous credential, locked for the rest of the transaction.
         *
         * Two replicas rotating the same secret would otherwise both read it
         * as live and both act; the second waits here and then finds it
         * revoked. Its identity is read alongside its state so a rotation
         * aimed at the wrong id is refused rather than silently retiring a
         * secret the caller never named.
         */
        const [previous] = await transaction
          .select({
            revokedAt: credentials.revokedAt,
            kind: credentials.kind,
            provider: credentials.provider,
            keyId: credentials.keyId,
          })
          .from(credentials)
          .where(eq(credentials.id, input.previousCredentialId))
          .for("update");
        if (!previous) {
          throw new CredentialRefusedError(
            "Previous credential was not found",
            404,
          );
        }
        if (previous.revokedAt) {
          throw new CredentialRefusedError(
            "Previous credential is already revoked",
            409,
          );
        }
        if (
          previous.kind !== input.kind ||
          previous.provider !== input.provider ||
          previous.keyId !== input.keyId
        ) {
          throw new CredentialRefusedError(
            "Previous credential does not match the input's kind, provider or keyId",
            409,
          );
        }

        // Revoke, then insert. Both orders are invisible from outside the
        // transaction, and this one never holds two live rows for one key even
        // in the middle of it, which is the invariant a uniqueness constraint
        // on live credentials would later depend on.
        const revokedAt = new Date();
        const [revoked] = await transaction
          .update(credentials)
          .set({ revokedAt, updatedAt: revokedAt })
          .where(
            and(
              eq(credentials.id, input.previousCredentialId),
              isNull(credentials.revokedAt),
            ),
          )
          .returning({ revokedAt: credentials.revokedAt });
        if (!revoked?.revokedAt) {
          // Ruled out by the lock above under contention; reaching here means
          // the row was deleted outright between the two statements, which
          // aborts the transaction and leaves nothing committed.
          throw new Error("Previous credential was not found");
        }

        const [inserted] = await transaction
          .insert(credentials)
          .values({
            // Escouade (#357) : l'id pour lequel l'enveloppe a été chiffrée, s'il y en a un.
            ...(input.id ? { id: input.id } : {}),
            kind: input.kind,
            provider: input.provider,
            keyId: input.keyId,
            metadata: input.metadata,
            encryptedValue: input.encryptedValue,
          })
          .returning({
            id: credentials.id,
            revokedAt: credentials.revokedAt,
          });
        if (!inserted) {
          throw new Error("Credential could not be stored");
        }

        return inserted;
      };

      // A caller already in a transaction has its own atomicity to keep, and
      // the credential belongs to it rather than to a transaction of its own.
      if (!inscrire)
        return executor ? write(executor) : database.transaction(write);
      refuseInscriptionInCallerTransaction(executor);
      // Escouade (#909) : le remplacement et sa ligne, ensemble ou pas du tout.
      return database.transaction(async (transaction) => {
        const inserted = await write(transaction);
        await inscrire(transaction, inserted);
        return inserted;
      });
    },
    revoke: async (id, executor = database) => {
      const revokedAt = new Date();
      const [credential] = await executor
        .update(credentials)
        .set({ revokedAt, updatedAt: revokedAt })
        // Only a live row is stamped. Without the guard a second revoke would
        // overwrite the first one's timestamp and report success, so a caller
        // could not tell retiring a credential from finding it already gone.
        .where(and(eq(credentials.id, id), isNull(credentials.revokedAt)))
        .returning({ revokedAt: credentials.revokedAt });

      if (!credential?.revokedAt) {
        throw new CredentialRefusedError(
          "Credential was not found or already revoked",
          404,
        );
      }
      return credential.revokedAt;
    },
    isLive: async (id, executor = database) => {
      const [credential] = await executor
        .select({ id: credentials.id })
        .from(credentials)
        .where(and(eq(credentials.id, id), isNull(credentials.revokedAt)));

      return credential !== undefined;
    },
    findLiveByKey: async ({ kind, provider, keyId }, executor = database) => {
      const [credential] = await executor
        .select({ id: credentials.id })
        .from(credentials)
        .where(
          and(
            eq(credentials.kind, kind),
            eq(credentials.provider, provider),
            eq(credentials.keyId, keyId),
            isNull(credentials.revokedAt),
          ),
        );

      return credential ?? null;
    },
    readSecret: async (id) => {
      const [credential] = await database
        .select({
          encryptedValue: credentials.encryptedValue,
          revokedAt: credentials.revokedAt,
        })
        .from(credentials)
        .where(eq(credentials.id, id));

      return credential ?? null;
    },
    readModelSecret: async ({ provider, keyId }) => {
      const [credential] = await database
        .select({
          id: credentials.id,
          encryptedValue: credentials.encryptedValue,
        })
        .from(credentials)
        .where(
          and(
            eq(credentials.kind, "model"),
            eq(credentials.provider, provider),
            eq(credentials.keyId, keyId),
            isNull(credentials.revokedAt),
          ),
        )
        .orderBy(
          desc(credentials.createdAt),
          // UUID descending selects the lexicographically greatest ID on a timestamp tie.
          desc(credentials.id),
        )
        .limit(1);

      return credential ?? null;
    },
    list: async () => {
      const records = await database
        .select({
          id: credentials.id,
          kind: credentials.kind,
          provider: credentials.provider,
          keyId: credentials.keyId,
          metadata: credentials.metadata,
          revokedAt: credentials.revokedAt,
        })
        .from(credentials)
        .orderBy(credentials.createdAt);

      return records.map((credential) => ({
        ...credential,
        metadata: credential.metadata as Record<string, unknown>,
      }));
    },
  };
}

export type CredentialInput = {
  kind: CredentialKind;
  provider: string;
  keyId: string;
  metadata: Record<string, unknown>;
  plaintext: string;
  actorUserId?: string;
};

export type CredentialAdminService = {
  /** Escouade (#522) : avec les noms de ce que les clés désignent, quand ils sont fournis. */
  list: () => Promise<CredentialListing[]>;
  create: (input: CredentialInput) => Promise<CredentialStatus>;
  rotate: (
    input: CredentialInput & { previousCredentialId: string },
  ) => Promise<CredentialStatus>;
  revoke: (
    credentialId: string,
    actorUserId?: string,
  ) => Promise<{
    id: string;
    revokedAt: Date;
    /** Escouade (#522) : révoqué, mais le registre n'a pas pu l'inscrire. */
    notRecorded?: true;
  }>;
};

async function persistCredential(
  service: CredentialService,
  input: CredentialInput,
  inscrire: Inscription<StoredCredential>,
): Promise<CredentialStatus> {
  const stored = await service.store.create(
    {
      ...(await sealCredential(service.encryptionKey, input.plaintext)),
      kind: input.kind,
      provider: input.provider,
      keyId: input.keyId,
      metadata: input.metadata,
    },
    undefined,
    inscrire,
  );

  return {
    id: stored.id,
    kind: input.kind,
    provider: input.provider,
    keyId: input.keyId,
    metadata: input.metadata,
    revokedAt: stored.revokedAt,
  };
}

/**
 * Store a credential for a key.
 *
 * A key holds one live credential, so storing a second one for a key that
 * already has one is a replacement rather than an addition, and it is carried
 * out as a rotation: the two writes are atomic and the trail records
 * `credential.rotated` naming what was replaced.
 *
 * This is the shape the product asks for. The Credentials page offers Add and
 * Revoke and has no rotate control, so replacing a model key is done by adding
 * one for the same provider and keyId. Refusing that would leave no way to
 * replace a key at all, and inserting it would raise a bare unique violation
 * from `credentials_active_key_idx`.
 *
 * Escouade (#909, cinquième lot) : poser une clé est un changement (`trace-obligatoire.ts`). Sa
 * ligne `credential.created` s'écrit sur la transaction de la clé : un refus du registre défait la
 * clé, et lève {@link TraceRefuseeError}, que la route répond en 503 `audit.write_failed`. Avant,
 * la clé restait posée, et la route répondait 500.
 */
export async function createCredential(
  service: CredentialService,
  input: CredentialInput,
): Promise<CredentialStatus> {
  const existing = await service.store.findLiveByKey({
    kind: input.kind,
    provider: input.provider,
    keyId: input.keyId,
  });
  if (existing) {
    return rotateCredential(service, {
      ...input,
      previousCredentialId: existing.id,
    });
  }

  return persistCredential(
    service,
    input,
    inscription(service.auditStore, (stored) => ({
      eventType: "credential.created",
      targetType: "credential",
      targetId: stored.id,
      actorUserId: input.actorUserId,
      payload: {
        kind: input.kind,
        provider: input.provider,
        keyId: input.keyId,
      },
    })),
  );
}

/**
 * Replace a credential with a new one.
 *
 * Escouade (#909, cinquième lot) : remplacer une clé est un changement (`trace-obligatoire.ts`).
 * Sa ligne `credential.rotated` s'écrit sur la transaction du remplacement : un refus du registre
 * défait les deux écritures, l'ancienne clé reste vivante, et {@link TraceRefuseeError} remonte
 * telle quelle, sans ligne `credential.rotation_refused` : ce n'est pas le coffre qui a refusé.
 */
export async function rotateCredential(
  service: CredentialService,
  input: CredentialInput & { previousCredentialId: string },
): Promise<CredentialStatus> {
  // Encryption happens before the transaction opens, so no database connection
  // is held while it runs. The store then performs both writes and the line that
  // records them atomically, and a failure leaves the vault as it was.
  let stored: StoredCredential;
  try {
    stored = await service.store.rotate(
      {
        ...(await sealCredential(service.encryptionKey, input.plaintext)),
        previousCredentialId: input.previousCredentialId,
        kind: input.kind,
        provider: input.provider,
        keyId: input.keyId,
        metadata: input.metadata,
      },
      undefined,
      inscription(service.auditStore, (rotated) => ({
        eventType: "credential.rotated",
        targetType: "credential",
        targetId: rotated.id,
        actorUserId: input.actorUserId,
        payload: {
          previousCredentialId: input.previousCredentialId,
          kind: input.kind,
          provider: input.provider,
          keyId: input.keyId,
        },
      })),
    );
  } catch (error) {
    if (error instanceof TraceRefuseeError) throw error;
    /*
     * A refused rotation is worth a row of its own.
     *
     * The vault refuses one aimed at a credential that is already revoked, one aimed at a credential
     * that does not exist, and one whose key does not match the credential it names. Each of those is
     * either a caller with a bug or an attempt to retire a key the caller was not asked to retire,
     * and each of them left nothing behind while only successes were recorded.
     *
     * Written outside the transaction that has just rolled back, so the row survives the failure it
     * describes.
     *
     * THE REASON IS ASKED FOR THROUGH {@link reasonWithoutStatement}, and the sentence this comment
     * used to carry — "the vault's own message and never the secret, which never left this
     * function" — was false. Not every throw caught here is the vault's own: the rotation runs
     * three statements, and a `DrizzleQueryError` from any of them has `Failed query: <the
     * statement>` and `params: <every bound value>` for a message. The insert binds
     * `encryptedValue`, so the values in that message include the credential envelope this function
     * had just built — and `audit_events` is append-only by trigger, exported, and kept for the
     * deployment's whole retention window, so a secret landing there is not one anybody can take
     * back out. A refusal the vault itself wrote still arrives here word for word; only the shape
     * that carries a statement is answered with the driver's complaint instead.
     *
     * Escouade (#909, cinquième lot) : au mieux (`auMieux`). Un refus reste un refus quand sa ligne
     * ne s'écrit pas : la route répond le 404 ou le 409 du coffre, et la ligne manquée part au
     * journal (`credential-audit-write-failed`), sans la requête. Avant, l'échec du registre
     * remplaçait le refus, et la route répondait 500.
     */
    await auMieux(service.auditStore, "credential-audit-write-failed", {
      eventType: "credential.rotation_refused",
      targetType: "credential",
      targetId: input.previousCredentialId,
      actorUserId: input.actorUserId,
      payload: {
        kind: input.kind,
        provider: input.provider,
        keyId: input.keyId,
        reason: reasonWithoutStatement(error),
      },
    });
    throw error;
  }

  return {
    id: stored.id,
    kind: input.kind,
    provider: input.provider,
    keyId: input.keyId,
    metadata: input.metadata,
    revokedAt: stored.revokedAt,
  };
}

/**
 * Révoque un identifiant au coffre, puis l'inscrit au registre.
 *
 * Escouade (#522) : UN REGISTRE QUI ÉCHOUE NE DÉFAIT PAS LA RÉVOCATION, comme pour le jeton d'une
 * personne depuis #494. Le coffre est déjà écrit : l'identifiant EST révoqué. Avant, l'échec du
 * registre remontait, la route répondait 500 et la page Identifiants affichait une erreur pour un
 * identifiant bel et bien révoqué, puis un 404 au second clic. L'échec est maintenant dit à part :
 * `notRecorded` dans la réponse, et une ligne au journal du serveur
 * (`credential-revoke-not-recorded`), qui ne porte que des identifiants et la raison sans requête.
 * Une révocation refusée par le coffre (introuvable, déjà révoquée) lève toujours, avant le
 * registre.
 */
export async function revokeCredential(
  service: CredentialService,
  credentialId: string,
  actorUserId?: string,
): Promise<{ id: string; revokedAt: Date; notRecorded?: true }> {
  const revokedAt = await service.store.revoke(credentialId);

  try {
    await recordAuditEvent(service.auditStore, {
      eventType: "credential.revoked",
      targetType: "credential",
      targetId: credentialId,
      actorUserId,
      payload: {},
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "credential-revoke-not-recorded",
        credential: credentialId,
        ...(actorUserId ? { actor: actorUserId } : {}),
        note: "A credential was revoked in the vault and the audit trail could not record it. The credential is revoked; this line is the only record of it.",
        error: reasonWithoutStatement(error),
      }),
    );
    return { id: credentialId, revokedAt, notRecorded: true };
  }

  return { id: credentialId, revokedAt };
}

export function createCredentialAdminService(
  encryptionKey: string,
  store: CredentialStore & CredentialStatusReader,
  auditStore: AuditStore,
  /**
   * Escouade (#175) : le fournisseur du paquet et l'environnement où lire son adresse. Une clé de
   * genre « Modèle » n'est enregistrée que si cette adresse est écrite : sans elle, la clé ne
   * servirait jamais (`resolveModelApiKey`), et rien ne doit faire croire le contraire. OpenAI et
   * `process.env` par défaut.
   */
  modelAddress: {
    provider?: ModelProvider;
    environment?: Record<string, string | undefined>;
  } = {},
  /**
   * Escouade (#522) : les noms de la page Identifiants ({@link credentialNamesReader}). Absent, la
   * liste est celle du coffre, sans nom, comme avant.
   */
  names?: (rows: CredentialStatus[]) => Promise<CredentialListing[]>,
): CredentialAdminService {
  const service = { encryptionKey, store, auditStore };
  const refuseModelWithoutAddress = (input: CredentialInput) => {
    if (input.kind !== "model") return;
    const refusal = modelCredentialRefusal(
      modelAddress.provider ?? "openai",
      modelAddress.environment ?? process.env,
    );
    if (refusal) throw new CredentialRefusedError(refusal, 409);
  };

  return {
    list: async () => {
      const rows = await store.list();
      return names ? names(rows) : rows;
    },
    create: async (input) => {
      refuseModelWithoutAddress(input);
      return createCredential(service, input);
    },
    rotate: async (input) => {
      refuseModelWithoutAddress(input);
      return rotateCredential(service, input);
    },
    revoke: (credentialId, actorUserId) =>
      revokeCredential(service, credentialId, actorUserId),
  };
}
