import { createHash, randomUUID } from "node:crypto";
import {
  and,
  arrayContained,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { pourPostgres } from "../db/caracteres-refuses";
import type { Database } from "../db/client";
import { memorySources, personalMemories } from "../db/schema/memory";
import { lockDefaults, recordOptOut, sourceServerId } from "./defaults";
import { enVecteur, PROCHES, type RappelParSens } from "./rappel-par-sens";
import {
  type FormedMemoryInput,
  formedMemorySchema,
  type ImportedMemory,
  MemoryNotFoundError,
  type MemoryRecord,
  MemoryRefusedError,
  parseMemoryInput,
  parseMemoryPatch,
  parseMemorySourceInput,
} from "./types";

type GristRecallScope = {
  sourceIds: string[];
  organizations: readonly string[];
};
// Le justificatif sert au contrôle du rappel. Les réponses de l'API gardent leurs champs habituels.
// Le vecteur du rappel par sens (#8) ne sort pas non plus : ni vers l'écran, ni vers le modèle.
const {
  gristOrganizations: gristProof,
  turnServices,
  embedding,
  embeddingModel,
  ...memoryFields
} = getTableColumns(personalMemories);
/** Un texte qui change ou s'efface emporte son vecteur : le rappel par sens ne garde rien d'ancien. */
const withoutVector = { embedding: null, embeddingModel: null } as const;

/**
 * Escouade (#629) : les services du tour, relus à chaque appel (`servicesOfTurn` du magasin des
 * applications). `null` : l'instance ne déclare pas de services.
 */
export type ServicesOfTurn = (
  ownerUserId: string,
) => Promise<readonly string[] | null>;

/**
 * Pourquoi un fait observé n'est plus rendu (#629). `left_service` : la personne n'est plus de l'un
 * des services du tour où il a été observé. `service_unknown` : il a été formé sans services
 * déclarés, ou avant qu'Escouade ne les note, et l'instance en déclare maintenant.
 */
export type ServiceWithholding = "left_service" | "service_unknown";

/** Un fait observé reste rendu tant que la personne est de chacun des services de son tour. */
function withheldFor(
  turn: readonly string[] | null,
  current: readonly string[],
): ServiceWithholding | null {
  if (turn === null) return "service_unknown";
  return turn.every((service) => current.includes(service))
    ? null
    : "left_service";
}

/**
 * A person's memory: OpenBot's own tables (`personal_memories`, `memory_sources`), and nothing else.
 *
 * Escouade : la mémoire n'est que dans ces tables. Le rappel cherche dans les lignes de la personne,
 * par mots, et par sens quand le rappel par sens est branché (#8, `rappel-par-sens.ts`) : le texte
 * d'une mémoire et celui d'une recherche partent alors au fournisseur des modèles pour leur vecteur,
 * et nulle part ailleurs.
 */
export function createMemoryStore(
  database: Database,
  options: {
    /** Sans lui, l'instance est traitée comme sans services déclarés. `index.ts` le branche. */
    servicesOfTurn?: ServicesOfTurn;
    /** Escouade (#8) : sans lui, le rappel par mots seul. `index.ts` le branche. */
    rappelParSens?: RappelParSens;
  } = {},
) {
  const servicesOfTurn: ServicesOfTurn =
    options.servicesOfTurn ?? (async () => null);
  const rappelParSens = options.rappelParSens;
  const getSource = async (ownerUserId: string, id: string) => {
    const [row] = await database
      .select()
      .from(memorySources)
      .where(
        and(
          eq(memorySources.id, id),
          eq(memorySources.ownerUserId, ownerUserId),
        ),
      );
    if (!row) throw new MemoryNotFoundError();
    return row;
  };

  /**
   * The rows a Bot may recall, every filter in the query. Bot-formed memories go only to the Bot that
   * formed them, only while it still holds their source app, and, on an instance with services, only
   * while the person is of every service of the turn that formed them (#629); imported ones only
   * through a source this Bot may use; the person's own to every Bot of theirs.
   */
  function eligibleRows(
    ownerUserId: string,
    eligibleSourceIds: string[],
    formed:
      | {
          botId: string;
          heldServerIds: ReadonlySet<string>;
          services: readonly string[] | null;
        }
      | undefined,
    narrow: {
      term?: string;
      grist?: GristRecallScope;
      /** Escouade (#8) : les plus proches de ce vecteur, du même modèle, au lieu des plus récentes. */
      near?: { vecteur: number[]; modele: string };
    },
    executor: Pick<Database, "select"> = database,
  ) {
    const held = [...(formed?.heldServerIds ?? [])];
    const services = formed?.services ?? null;
    // Un fait sans services connus (NULL) n'est contenu dans aucune liste : une instance à services
    // ne le rend pas, et ne lui attribue aucun service d'après l'affectation actuelle.
    const inTurnServices =
      services === null
        ? undefined
        : services.length > 0
          ? arrayContained(turnServices, [...services])
          : sql`cardinality(${turnServices}) = 0`;
    const formedByThisBot = formed
      ? and(
          eq(personalMemories.formedBy, "bot"),
          eq(personalMemories.formedByAgentId, formed.botId),
          or(
            isNull(personalMemories.sourceRef),
            held.length > 0
              ? inArray(
                  sql<string>`split_part(${personalMemories.sourceRef}, '/', 1)`,
                  held,
                )
              : sql`false`,
          ),
          inTurnServices,
        )
      : undefined;
    const personOrSource = and(
      sql`${personalMemories.formedBy} <> 'bot'`,
      or(
        isNull(personalMemories.sourceId),
        eligibleSourceIds.length > 0
          ? inArray(personalMemories.sourceId, eligibleSourceIds)
          : sql`false`,
      ),
    );
    const grist = narrow.grist;
    const near = narrow.near;
    const query = executor
      .select(memoryFields)
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, ownerUserId),
          eq(personalMemories.enabled, true),
          isNull(personalMemories.deletedAt),
          grist
            ? or(
                isNull(personalMemories.sourceId),
                notInArray(personalMemories.sourceId, grist.sourceIds),
                grist.organizations.length
                  ? and(
                      sql`cardinality(${gristProof}) > 0`,
                      arrayContained(gristProof, [...grist.organizations]),
                    )
                  : undefined,
              )
            : undefined,
          formedByThisBot
            ? or(formedByThisBot, personOrSource)
            : personOrSource,
          narrow.term
            ? sql`strpos(lower(${personalMemories.content}), lower(${narrow.term})) > 0`
            : undefined,
          near
            ? and(isNotNull(embedding), eq(embeddingModel, near.modele))
            : undefined,
        ),
      );
    return near
      ? query
          .orderBy(sql`${embedding} <=> ${enVecteur(near.vecteur)}`)
          .limit(PROCHES)
      : query.orderBy(desc(personalMemories.updatedAt)).limit(40);
  }

  return {
    /**
     * Everything the person's memory holds, for their screen. A fact a Bot observed that is no longer
     * recalled because of the person's services says why (`withheld`, #629): the person still sees
     * it, and forgets it if they want.
     */
    async list(
      ownerUserId: string,
    ): Promise<(MemoryRecord & { withheld: ServiceWithholding | null })[]> {
      const current = await servicesOfTurn(ownerUserId);
      const rows = await database
        .select({ ...memoryFields, turnServices })
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            isNull(personalMemories.deletedAt),
          ),
        )
        .orderBy(desc(personalMemories.updatedAt))
        .limit(500);
      return rows.map(({ turnServices: turn, ...row }) => ({
        ...row,
        withheld:
          row.formedBy === "bot" && current !== null
            ? withheldFor(turn, current)
            : null,
      }));
    },
    async create(ownerUserId: string, input: unknown) {
      const [row] = await database
        .insert(personalMemories)
        .values({
          id: randomUUID(),
          ownerUserId,
          ...parseMemoryInput(input),
          reviewState: "confirmed",
        })
        .returning(memoryFields);
      if (!row) throw new Error("Memory insert returned no row.");
      rappelParSens?.apresEcriture([row.id]);
      return row;
    },
    /**
     * A memory a Bot formed from something it observed, awaiting the person's review.
     *
     * Deduplicated on content per Bot, since each Bot is given only the memories it formed itself:
     * a second Bot forming the same fact keeps its own row. Forgetting is the person's, so a fact
     * they forgot from any Bot stays forgotten, even when a Bot reads the same record again
     * tomorrow.
     *
     * Escouade (#629) : le fait porte les services du tour, lus au moment où il est formé. Un fait
     * déjà formé garde ceux de sa première observation.
     */
    async formMemory(ownerUserId: string, input: FormedMemoryInput) {
      const parsed = formedMemorySchema.safeParse({
        content: input.content,
        sourceApp: input.sourceApp,
        ...(input.sourceLink ? { sourceLink: input.sourceLink } : {}),
        ...(input.observedAt ? { observedAt: input.observedAt } : {}),
      });
      if (!parsed.success)
        throw new MemoryRefusedError(
          parsed.error.issues[0]?.message ?? "Invalid memory.",
        );
      const digest = createHash("sha256")
        .update(parsed.data.content.toLocaleLowerCase())
        .digest("hex");
      const [existing] = await database
        .select({
          id: personalMemories.id,
          deletedAt: personalMemories.deletedAt,
        })
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            eq(personalMemories.formedBy, "bot"),
            eq(personalMemories.importDigest, digest),
            or(
              eq(personalMemories.formedByAgentId, input.agentId),
              isNotNull(personalMemories.deletedAt),
            ),
          ),
        )
        // A forgotten row first, so another Bot's tombstone wins over this Bot's live row.
        .orderBy(sql`${personalMemories.deletedAt} IS NULL`)
        .limit(1);
      if (existing)
        return {
          id: existing.id,
          duplicate: true,
          forgotten: !!existing.deletedAt,
        };
      const observedAt = parsed.data.observedAt ?? new Date();
      const services = await servicesOfTurn(ownerUserId);
      const [row] = await database
        .insert(personalMemories)
        .values({
          id: randomUUID(),
          ownerUserId,
          content: parsed.data.content,
          provenance:
            `${parsed.data.sourceApp}${parsed.data.sourceLink ? ` (${parsed.data.sourceLink})` : ""}, observed ${observedAt.toISOString()}`.slice(
              0,
              500,
            ),
          reviewState: "unreviewed",
          formedBy: "bot",
          formedByAgentId: input.agentId,
          sourceApp: parsed.data.sourceApp,
          sourceRef: input.sourceRef ?? null,
          sourceLink: parsed.data.sourceLink ?? null,
          turnServices: services === null ? null : [...services],
          observedAt,
          importDigest: digest,
        })
        .onConflictDoNothing({
          target: [
            personalMemories.ownerUserId,
            personalMemories.formedByAgentId,
            personalMemories.importDigest,
          ],
          where: sql`${personalMemories.formedBy} = 'bot'`,
        })
        .returning({ id: personalMemories.id });
      if (row) {
        rappelParSens?.apresEcriture([row.id]);
        return { id: row.id, duplicate: false, forgotten: false };
      }
      // Formed by a concurrent run between the check above and this insert.
      const [raced] = await database
        .select({
          id: personalMemories.id,
          deletedAt: personalMemories.deletedAt,
        })
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            eq(personalMemories.formedBy, "bot"),
            eq(personalMemories.formedByAgentId, input.agentId),
            eq(personalMemories.importDigest, digest),
          ),
        )
        .limit(1);
      if (!raced) throw new Error("Memory insert returned no row.");
      return { id: raced.id, duplicate: true, forgotten: !!raced.deletedAt };
    },
    async update(
      ownerUserId: string,
      id: string,
      input: unknown,
    ): Promise<MemoryRecord> {
      const patch = parseMemoryPatch(input);
      const [row] = await database
        .update(personalMemories)
        .set({
          ...patch,
          ...(patch.content
            ? { reviewState: "edited" as const, ...withoutVector }
            : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(personalMemories.id, id),
            eq(personalMemories.ownerUserId, ownerUserId),
            isNull(personalMemories.deletedAt),
          ),
        )
        .returning(memoryFields);
      if (!row) throw new MemoryNotFoundError();
      // Un nouveau texte, ou une mémoire rallumée, reçoit son vecteur s'il lui manque.
      if (patch.content || patch.enabled)
        rappelParSens?.apresEcriture([row.id]);
      return row;
    },
    async remove(ownerUserId: string, id: string) {
      // Imported tombstones prevent the next sync from resurrecting a fact the person deleted.
      const [row] = await database
        .update(personalMemories)
        .set({
          deletedAt: new Date(),
          enabled: false,
          content: "",
          // Oubliée, une mémoire ne garde pas non plus le vecteur de son texte.
          ...withoutVector,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(personalMemories.id, id),
            eq(personalMemories.ownerUserId, ownerUserId),
            isNull(personalMemories.deletedAt),
          ),
        )
        .returning({ id: personalMemories.id });
      if (!row) throw new MemoryNotFoundError();
    },
    async sources(ownerUserId: string) {
      return database
        .select()
        .from(memorySources)
        .where(eq(memorySources.ownerUserId, ownerUserId))
        .orderBy(desc(memorySources.createdAt));
    },
    getSource,
    async createSource(ownerUserId: string, input: unknown) {
      const [row] = await database
        .insert(memorySources)
        .values({
          id: randomUUID(),
          ownerUserId,
          ...parseMemorySourceInput(input),
        })
        .returning();
      if (!row) throw new Error("Memory source insert returned no row.");
      return row;
    },
    async setSourceEnabled(ownerUserId: string, id: string, enabled: boolean) {
      const [row] = await database
        .update(memorySources)
        .set({ enabled, nextSyncAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
          ),
        )
        .returning();
      if (!row) throw new MemoryNotFoundError();
      return row;
    },
    async removeSource(ownerUserId: string, id: string) {
      const [source] = await database
        .select({ agentId: memorySources.agentId })
        .from(memorySources)
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      if (!source) throw new MemoryNotFoundError();
      // Removing a source is turning that app down for this Bot: OpenBot never adds it back.
      await database.transaction(async (transaction) => {
        await lockDefaults(transaction, ownerUserId, source.agentId);
        const [row] = await transaction
          .delete(memorySources)
          .where(
            and(
              eq(memorySources.id, id),
              eq(memorySources.ownerUserId, ownerUserId),
            ),
          )
          .returning({ toolRef: memorySources.toolRef });
        if (!row) throw new MemoryNotFoundError();
        await recordOptOut(transaction, {
          ownerUserId,
          agentId: source.agentId,
          feature: "memory_source",
          scope: sourceServerId(row.toolRef),
        });
      });
    },
    async dueSources(limit = 5) {
      return database
        .select()
        .from(memorySources)
        .where(
          and(
            eq(memorySources.enabled, true),
            lte(memorySources.nextSyncAt, new Date()),
          ),
        )
        .limit(Math.min(limit, 10));
    },
    async claimSync(ownerUserId: string, id: string) {
      const now = new Date();
      const [row] = await database
        .update(memorySources)
        .set({
          syncStatus: "running",
          nextSyncAt: new Date(now.getTime() + 120_000),
          updatedAt: now,
        })
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
            eq(memorySources.enabled, true),
            or(
              sql`${memorySources.syncStatus} <> 'running'`,
              lte(memorySources.nextSyncAt, now),
            ),
          ),
        )
        .returning();
      return row ?? null;
    },
    async failSync(ownerUserId: string, id: string, error: string) {
      await database
        .update(memorySources)
        .set({
          syncStatus: "error",
          syncError: error.slice(0, 500),
          nextSyncAt: new Date(Date.now() + 900_000),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(memorySources.id, id),
            eq(memorySources.ownerUserId, ownerUserId),
          ),
        );
    },
    async completeSync(
      ownerUserId: string,
      sourceId: string,
      records: ImportedMemory[],
      gristOrganizations?: readonly string[],
    ) {
      const written: string[] = [];
      await database.transaction(async (transaction) => {
        const [source] = await transaction
          .select()
          .from(memorySources)
          .where(
            and(
              eq(memorySources.id, sourceId),
              eq(memorySources.ownerUserId, ownerUserId),
              eq(memorySources.enabled, true),
            ),
          )
          .for("update");
        if (!source) throw new MemoryNotFoundError();
        const keepContent = sql`${personalMemories.reviewState} = 'edited' OR ${personalMemories.deletedAt} IS NOT NULL`;
        // Le vecteur reste tant que le texte reste ; un texte remplacé part sans lui (#8).
        const sameContent = sql`${keepContent} OR ${personalMemories.content} = excluded.content`;
        // Escouade (#1928) : un caractère que Postgres refuse défaisait toute la lecture de la source.
        for (const record of pourPostgres(records)) {
          const [row] = await transaction
            .insert(personalMemories)
            .values({
              id: randomUUID(),
              ownerUserId,
              sourceId,
              externalId: record.externalId,
              importDigest: record.digest,
              gristOrganizations: gristOrganizations
                ? [...gristOrganizations]
                : null,
              content: record.content,
              provenance: `${source.title}: ${record.provenance}`,
              formedBy: "import",
              sourceApp: source.title,
              sourceRef: source.toolRef,
              observedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [personalMemories.sourceId, personalMemories.externalId],
              set: {
                content: sql`CASE WHEN ${keepContent} THEN ${personalMemories.content} ELSE excluded.content END`,
                provenance: gristOrganizations
                  ? sql`CASE WHEN ${keepContent} THEN ${personalMemories.provenance} ELSE excluded.provenance END`
                  : `${source.title}: ${record.provenance}`,
                // Une édition conservée garde la preuve du texte dont elle provient.
                gristOrganizations: sql`CASE WHEN ${keepContent} THEN ${gristProof} ELSE excluded.grist_organizations END`,
                importDigest: record.digest,
                embedding: sql`CASE WHEN ${sameContent} THEN ${embedding} ELSE NULL END`,
                embeddingModel: sql`CASE WHEN ${sameContent} THEN ${embeddingModel} ELSE NULL END`,
                updatedAt: new Date(),
              },
              setWhere: sql`${personalMemories.importDigest} IS DISTINCT FROM excluded.import_digest OR (NOT (${keepContent}) AND ${gristProof} IS DISTINCT FROM excluded.grist_organizations)`,
            })
            .returning({ id: personalMemories.id });
          if (row) written.push(row.id);
        }
        await transaction
          .update(memorySources)
          .set({
            syncStatus: "succeeded",
            syncError: null,
            lastSyncAt: new Date(),
            nextSyncAt: new Date(Date.now() + 900_000),
            updatedAt: new Date(),
          })
          .where(eq(memorySources.id, sourceId));
      });
      rappelParSens?.apresEcriture(written);
    },
    async retrieve(
      ownerUserId: string,
      eligibleSourceIds: string[],
      search = "",
      /**
       * The Bot asking and the app servers it currently holds. Bot-formed memories are returned
       * only to the Bot that formed them, and only while it still holds their source app; without
       * this argument none are returned. The person's services are read here, at each recall.
       */
      formed?: { botId: string; heldServerIds: ReadonlySet<string> },
      grist?: GristRecallScope,
    ): Promise<MemoryRecord[]> {
      const term = search.trim();
      const scope = formed
        ? { ...formed, services: await servicesOfTurn(ownerUserId) }
        : undefined;
      const byWords = await eligibleRows(
        ownerUserId,
        eligibleSourceIds,
        scope,
        { term, grist },
      );
      if (!term || !rappelParSens) return byWords;
      /*
       * Escouade (#8) : le rappel par sens s'ajoute au rappel par mots, sans doublon, avec les mêmes
       * conditions : seules les lignes que le rappel par mots pourrait rendre sont comparées. Sans
       * vecteur pour la recherche (fermé, en pause, fournisseur en panne), le rappel par mots seul.
       */
      const near = await rappelParSens.vecteurDeRecherche(term);
      if (!near) return byWords;
      let bySense: MemoryRecord[];
      try {
        bySense = await database.transaction(async (transaction) => {
          // pgvector 0.8 : un index HNSW filtré poursuit sa recherche jusqu'à trouver assez de lignes
          // de la personne, au lieu de prendre les voisins de tout le monde puis de les écarter.
          // Plus ancien, sur une connexion qui n'a pas encore chargé `vector`, Postgres retire ce
          // réglage inconnu avec un simple avertissement, et la recherche part sans lui : le rappel
          // par sens peut alors rendre moins de mémoires, jamais d'autres (le filtre reste dans le
          // WHERE). Sur une connexion qui l'a chargé, l'erreur 42602 est attrapée plus bas.
          await transaction.execute(
            sql`SET LOCAL hnsw.iterative_scan = strict_order`,
          );
          return eligibleRows(
            ownerUserId,
            eligibleSourceIds,
            scope,
            { grist, near },
            transaction,
          );
        });
      } catch (error) {
        // Ni le message ni la requête : ils portent la recherche et le vecteur. Le nom de l'erreur et
        // le code SQLSTATE de Postgres suffisent (42602 : pgvector plus ancien que 0.8, sans
        // `hnsw.iterative_scan`, sur une connexion qui a déjà chargé `vector` ; docs/deployment.md).
        const cause = (error instanceof Error ? error.cause : undefined) as
          | { errno?: unknown }
          | undefined;
        console.error(
          JSON.stringify({
            type: "memoire-rappel-par-sens",
            etat: "indisponible",
            operation: "rappel",
            cause: error instanceof Error ? error.name : "UnknownError",
            sqlstate: typeof cause?.errno === "string" ? cause.errno : null,
            suite: "Les mémoires se rappellent par mots.",
            timestamp: new Date().toISOString(),
          }),
        );
        return byWords;
      }
      const seen = new Set(byWords.map((row) => row.id));
      return [...byWords, ...bySense.filter((row) => !seen.has(row.id))];
    },
  };
}
export type MemoryStore = ReturnType<typeof createMemoryStore>;
