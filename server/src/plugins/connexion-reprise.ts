// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2021) : LA REPRISE D'UNE TÂCHE PROGRAMMÉE QUI ATTENDAIT UN COMPTE.
 *
 * Deux genres de lignes de file, comme pour l'ordinateur (`computer/help-queue.ts`) :
 * - la VEILLE lit si la personne a connecté le compte depuis l'appel refusé. Elle ne lance aucun tour ;
 * - la REPRISE relance le tour, une seule fois, par la boucle commune.
 *
 * La veille lit l'état du compte au lieu d'écouter la connexion : un compte se connecte par plusieurs
 * chemins (le retour du fournisseur, un courtier), et tous finissent par ce même état.
 */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { routineRuns, routines, workItems } from "../db/schema";
import { compteNonReprisParce } from "../people/ecart";
import { ThreadNotFoundError } from "../runtime/local-thread-platform";
import type { WorkItem, WorkQueue } from "../work/queue";
import {
  createRepriseTick,
  type DependancesDeReprise,
  journalDeReprise,
  purgerLesReprises,
} from "../work/reprise-d-une-attente";
import { APP_RESUME_KIND, APP_WATCH_KIND } from "./connexion-attendue";
import type { AppDirectory } from "./plugin-store/app-access";
import type { PluginStore } from "./store";

const demandeSchema = z.object({
  ownerUserId: z.string().min(1),
  botId: z.string().min(1),
  serverId: z.string().min(1),
  title: z.string().min(1),
  depuis: z.iso.datetime(),
  /** La conversation dit déjà ce qui est attendu. */
  dit: z.boolean().optional(),
});
type Demande = z.infer<typeof demandeSchema>;

/** Une veille ne fait que lire. */
const VEILLE_LEASE_MS = 120_000;
const VEILLES_PAR_PASSAGE = 20;
/** Une première lecture vite, puis de moins en moins souvent. */
const attenteAvantRelire = (age: number) =>
  Math.min(30_000, Math.max(2_000, age / 40));
/** Le tour arrêté écrit son passage dans la foulée. Au-delà, rien n'attend cette connexion. */
export const PASSAGE_ECRIT_MS = 10 * 60 * 1000;
/** Une tâche de la semaine dernière ne part pas le jour où la personne reconnecte son compte. */
export const COMPTE_ATTENDU_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export const COMPTE_JAMAIS_CONNECTE =
  "Le compte attendu n'a pas été connecté en sept jours : cette exécution est abandonnée.";
export const EXECUTION_REMPLACEE =
  "Une exécution plus récente de cette tâche a pris le relais.";

export const TACHE_DESACTIVEE =
  "La tâche a été désactivée pendant qu'elle attendait votre compte : cette exécution est abandonnée.";

export const COMPTE_NON_REPRIS =
  "Je n'ai pas pu reprendre mon travail après la connexion de votre compte. Demandez-moi de continuer.";
export const COMPTE_REPRISE_COUPEE =
  "J'ai été interrompu en reprenant mon travail après la connexion de votre compte. Une partie est peut-être déjà faite : vérifiez avant de me la redemander.";
export const COMPTE_REPRISE_AU_DELAI =
  "J'ai repris mon travail après la connexion de votre compte, mais le délai a expiré avant la fin. Certaines actions ont pu aboutir.";

/** Depuis quand le compte de cette personne sert à ce collègue IA. Nul : il n'est pas prêt. */
export type CompteConnecteDepuis = (
  demande: Pick<Demande, "ownerUserId" | "botId" | "serverId">,
) => Promise<string | null>;

/** Lu comme la page Connexions et la carte « Connecter » le lisent. */
export const createCompteConnecteDepuis =
  (
    store: Pick<PluginStore, "inspectApp">,
    courtier: { composioConfigured: boolean; directory?: AppDirectory },
  ): CompteConnecteDepuis =>
  async ({ ownerUserId, botId, serverId }) => {
    const app = await store.inspectApp({
      app: serverId,
      agentId: botId,
      userId: ownerUserId,
      ...courtier,
    });
    return app?.access.state === "ready" ? app.access.connectedAt : null;
  };

const passageQuiAttend = (id: string) =>
  and(
    eq(routineRuns.status, "waiting"),
    sql`${routineRuns.waiting}->>'appConnectionWaitId' = ${id}`,
  );

/** Le passage est clos sans tour : la page et l'historique disent pourquoi. */
const clorePassage = (database: Database, id: string, raison: string) =>
  database
    .update(routineRuns)
    .set({
      status: "skipped",
      error: raison,
      waiting: null,
      finishedAt: sql`now()`,
    })
    .where(passageQuiAttend(id));

/**
 * Pourquoi ce passage ne repartira plus, compte connecté ou non. Lu à chaque veille, puis juste avant la
 * reprise.
 *
 * Chaque nuit sans compte laisse un passage en attente. Un seul repart, le plus récent : sinon la
 * personne qui reconnecte son compte recevrait d'un coup le travail de toutes ces nuits. Un passage plus
 * récent qui tourne encore compte aussi : c'est « Lancer maintenant », juste après la connexion.
 */
async function neRepartiraPas(
  database: Database,
  passage: { id: string; routineId: string; enabled: boolean },
  serverId: string,
): Promise<string | null> {
  if (!passage.enabled) return TACHE_DESACTIVEE;
  const [suivant] = await database
    .select({ id: routineRuns.id })
    .from(routineRuns)
    .where(
      and(
        eq(routineRuns.routineId, passage.routineId),
        // Comparées par la base : lue ici, l'heure perd ses microsecondes, et un passage se
        // croirait plus récent que lui-même.
        sql`${routineRuns.startedAt} > (select r.started_at from ${routineRuns} r where r.id = ${passage.id})`,
        or(
          isNull(routineRuns.status),
          eq(routineRuns.status, "succeeded"),
          and(
            eq(routineRuns.status, "waiting"),
            sql`${routineRuns.waiting}->>'serverId' = ${serverId}`,
          ),
        ),
      ),
    )
    .limit(1);
  return suivant ? EXECUTION_REMPLACEE : null;
}

async function passageDe(database: Database, id: string) {
  const [passage] = await database
    .select({
      id: routineRuns.id,
      routineId: routineRuns.routineId,
      enabled: routines.enabled,
      waiting: routineRuns.waiting,
      error: routineRuns.error,
    })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .where(passageQuiAttend(id))
    .limit(1);
  return passage;
}

export function createConnexionWatchTick(deps: {
  queue: WorkQueue;
  owner: string;
  database: Database;
  compteConnecteDepuis: CompteConnecteDepuis;
  recordLine: DependancesDeReprise["recordLine"];
}): () => Promise<void> {
  const { queue, database, owner } = deps;
  const finir = (item: WorkItem) =>
    queue.finish({ kind: item.kind, key: item.key, owner });
  const abandonner = async (item: WorkItem, raison: string) => {
    await clorePassage(database, item.key, raison);
    await finir(item);
  };
  /** La veille finie et la reprise due, ensemble ou pas du tout. */
  const passerLaMain = (item: WorkItem, demande: Demande) =>
    database.transaction(async (transaction) => {
      const [finie] = await transaction
        .update(workItems)
        .set({
          finishedAt: sql`now()`,
          claimedBy: null,
          leaseUntil: null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(workItems.kind, item.kind),
            eq(workItems.key, item.key),
            eq(workItems.claimedBy, owner),
            isNull(workItems.finishedAt),
          ),
        )
        .returning({ key: workItems.key });
      if (!finie) return;
      await transaction
        .insert(workItems)
        .values({ kind: APP_RESUME_KIND, key: item.key, payload: demande })
        .onConflictDoNothing();
    });
  /**
   * Le tour s'est arrêté sans un mot : le fil ne montrerait qu'un appel sans réponse. Écrit d'ici, et
   * non par le lanceur, pour le dire aussi quand un tour repris attend un second compte. L'identifiant
   * de la ligne est celui de l'attente : refaite, elle ne se dit qu'une fois.
   */
  const dire = async (
    item: WorkItem,
    { ownerUserId, botId: agentId }: Demande,
    { waiting, error }: { waiting: unknown; error: string | null },
  ): Promise<boolean> => {
    const suite = z
      .object({ continuation: z.object({ threadId: z.string() }) })
      .safeParse(waiting);
    if (!suite.success || !error) return true;
    try {
      await deps.recordLine({
        ownerUserId,
        agentId,
        threadId: suite.data.continuation.threadId,
        id: `app-connection-waiting:${item.key}`,
        text: error,
      });
      return true;
    } catch (echec) {
      if (echec instanceof ThreadNotFoundError) return true;
      journalDeReprise("app-connection-unsaid", item.key)(echec);
      return false;
    }
  };

  const veiller = async (item: WorkItem) => {
    const demande = demandeSchema.parse(item.payload);
    const depuis = Date.parse(demande.depuis);
    const age = Date.now() - depuis;
    const encore = (dit = demande.dit === true) =>
      queue.release({
        kind: item.kind,
        key: item.key,
        owner,
        delayMs: attenteAvantRelire(age),
        uncounted: true,
        payload: { dit },
      });
    const passage = await passageDe(database, item.key);
    if (!passage) {
      // Le tour arrêté se termine à peine, ou la tâche est supprimée.
      await (age < PASSAGE_ECRIT_MS ? encore() : finir(item));
      return;
    }
    const raison = await neRepartiraPas(database, passage, demande.serverId);
    if (raison) return abandonner(item, raison);
    const connecte = await deps.compteConnecteDepuis(demande);
    if (connecte && Date.parse(connecte) > depuis)
      return passerLaMain(item, demande);
    if (age > COMPTE_ATTENDU_MAX_MS)
      return abandonner(item, COMPTE_JAMAIS_CONNECTE);
    await encore(demande.dit === true || (await dire(item, demande, passage)));
  };

  return async () => {
    try {
      const items = await queue.claim({
        kind: APP_WATCH_KIND,
        owner,
        leaseMs: VEILLE_LEASE_MS,
        limit: VEILLES_PAR_PASSAGE,
        // Une veille coupée se refait : elle n'a rien lancé.
        maxAttempts: Number.POSITIVE_INFINITY,
      });
      // L'une après l'autre : chacune fait plusieurs lectures, et rien ne presse.
      for (const item of items)
        await veiller(item).catch(
          journalDeReprise("app-connection-watch-error", item.key),
        );
    } catch (error) {
      journalDeReprise("app-connection-watch-error", "")(error);
    }
  };
}

export const purgeSettledConnexions = async (queue: Pick<WorkQueue, "purge">) =>
  (await purgerLesReprises(queue, APP_WATCH_KIND)) +
  (await purgerLesReprises(queue, APP_RESUME_KIND));

export function createConnexionResumeTick(
  deps: DependancesDeReprise,
): () => Promise<void> {
  return createRepriseTick(deps, {
    kind: APP_RESUME_KIND,
    champ: "appConnectionWaitId",
    nom: "app-connection",
    work: "app_connection_resume",
    textes: {
      nonReprise: COMPTE_NON_REPRIS,
      coupee: COMPTE_REPRISE_COUPEE,
      auDelai: COMPTE_REPRISE_AU_DELAI,
    },
    raisons: {
      coupee:
        "The turn resumed after the account was connected was cut off partway through, by a restart or a crash, and is never run again.",
      conversationPartie:
        "The conversation is gone, so the work was not picked up after the account was connected.",
      demandePartie:
        "Nothing waits for this account any more, so nothing was picked up.",
      ecart: compteNonReprisParce,
    },
    lire: async (item) => {
      const { ownerUserId, botId, serverId, title } = demandeSchema.parse(
        item.payload,
      );
      const passage = await passageDe(deps.database, item.key);
      if (!passage?.waiting) return null;
      // Coupée, la reprise a pu agir : la personne doit l'apprendre, quoi qu'il soit arrivé depuis.
      const raison = item.cutOff
        ? null
        : await neRepartiraPas(deps.database, passage, serverId);
      if (raison) {
        await clorePassage(deps.database, item.key, raison);
        return null;
      }
      return {
        id: item.key,
        ownerUserId,
        botId,
        continuation: passage.waiting.continuation,
        resultat: () =>
          JSON.stringify({
            ok: false,
            notPerformed: true,
            reason: `The person's ${title} account was not connected, so this call did nothing. They have connected it since. Make this call again, then carry on with the task.`,
          }),
      };
    },
  });
}
