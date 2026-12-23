// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1856, #1868) : LA REPRISE D'UN TOUR QUI ATTENDAIT UNE PERSONNE, PAR LA FILE.
 *
 * Un tour sans écran s'arrête sur une demande, et reprend quand elle est close : une connexion à un
 * site (`passwords/resume-sweep.ts`), ou une demande d'aide ou de secret sur l'ordinateur
 * (`computer/help-resume.ts`). La reprise est un travail de la file (`work_items`), comme celle d'une
 * validation : elle survit à un redémarrage. La boucle suit les règles de celle des réponses
 * (`approvals/person-response-sweep.ts`) :
 * - la conversation est occupée : rien n'a tourné, la reprise attend sans compter d'essai ;
 * - le tour repris s'arrête sur une autre demande : la reprise est faite, et ce qui attendait la
 *   première attend celle-là ;
 * - il est arrêté, par une personne ou par son délai, ou il échoue : jamais refait ;
 * - le serveur s'arrête pendant le tour : jamais refait non plus, il a pu agir, et la personne
 *   l'apprend.
 *
 * Ce qui change d'une attente à l'autre est dans {@link GenreDeReprise}.
 */
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { isThreadBusy } from "@openbot/toolkit/lease";
import {
  isTurnStopped,
  type TurnStoppedError,
} from "@openbot/toolkit/run-turn";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { RunAssertion } from "../agents/callback-token";
import type { AgentActor } from "../agents/profile-types";
import {
  inscrireLArret,
  routineArreteeParce,
  type TravailArrete,
} from "../agents/tour-arrete";
import {
  type LanceurDesReprises,
  PERSON_RESPONSE_LEASE_MS,
} from "../approvals/person-response-sweep";
import { RESUME_RETENTION_MS } from "../approvals/resume-sweep";
import {
  type ApprovalContinuation,
  parseApprovalContinuation,
} from "../approvals/types";
import { type AuditStore, PERSON_INITIATOR } from "../audit";
import type { GroupConversations } from "../channels/group";
import type { ChannelStore } from "../channels/routes";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import { channelThreads, routineRuns, workItems } from "../db/schema";
import { groupBotThreads } from "../db/schema/group";
import { responsibilityRuns } from "../db/schema/responsibilities";
import type { DeliveryScope } from "../delivery/types";
import type { Ecart, EcartDeLaPersonne } from "../people/ecart";
import { BUSY_RETRY, type BusyRetry } from "../responsibilities/engine";
import {
  ResponsibilityNotFoundError,
  ResponsibilityRefusedError,
  type ResponsibilityStore,
} from "../responsibilities/types";
import { MAX_RUN_ERROR } from "../routines/store";
import { ThreadNotFoundError } from "../runtime/local-thread-platform";
import type { DeadlineLine } from "../runtime/postgres-agent-runner";
import { REPRISE_ATTEMPTS, type WorkItem, type WorkQueue } from "./queue";

/** Ce qu'une reprise sait de la demande close. */
export type DemandeClose = {
  /** L'identifiant que porte ce qui l'attend, sous {@link GenreDeReprise.champ}. */
  id: string;
  ownerUserId: string;
  botId: string;
  /** L'instantané du tour arrêté. */
  continuation: unknown;
  /** Ce que lit le collègue IA à la place du résultat de son outil. Jamais un secret. */
  resultat: (snapshot: ApprovalContinuation) => string;
  /**
   * La demande s'est terminée sans que le travail puisse continuer : aucun tour ne part, ce qui
   * l'attendait est clos, et la personne lit `texte`.
   */
  sansTour?: { status: "failed" | "skipped"; texte: string };
  /**
   * Escouade (#1871) : la conversation est seule à attendre. La réponse part aussi là où la personne a
   * écrit (Slack, téléphone), comme après une validation.
   */
  prevenir?: true;
};

export type GenreDeReprise = {
  kind: string;
  /** Où l'attente d'un passage, d'un objectif ou d'une ligne de groupe porte l'identifiant. */
  champ: "signInRequestId" | "computerWaitId";
  /** Le début des lignes du journal du serveur et des identifiants de message. */
  nom: string;
  work: TravailArrete;
  /** Ce que le collègue IA dit. Lu aussi par tout un groupe. */
  textes: {
    /** Il n'a pas pu reprendre. */
    nonReprise: string;
    /** Le serveur s'est arrêté pendant le tour repris : rien ne dit jusqu'où il est allé. */
    coupee: string;
    /** Le tour repris a atteint son délai. */
    auDelai: string;
  };
  /** Les raisons écrites sur ce qui attendait, et sur la ligne de file. */
  raisons: {
    coupee: string;
    conversationPartie: string;
    demandePartie: string;
    /** Ce qui devait l'attendre n'a jamais été écrit (`"pas-encore"`, jusqu'au bout). */
    jamaisAttendue?: string;
    ecart: (ecart: Ecart) => string;
  };
  /**
   * La demande close. `null` : elle n'est plus là. `"pas-encore"` : ce qui l'attend n'est pas encore
   * écrit, le tour arrêté se termine à peine.
   */
  lire: (item: WorkItem) => Promise<DemandeClose | "pas-encore" | null>;
};

/**
 * Retire les reprises finies depuis {@link RESUME_RETENTION_MS}. Une reprise encore prise n'est jamais
 * purgée, comme celle d'une validation (#512) : elle sera lue coupée, dite, et ce qui l'attendait clos.
 */
export function purgerLesReprises(
  queue: Pick<WorkQueue, "purge">,
  kind: string,
): Promise<number> {
  return queue.purge({
    kind,
    olderThanMs: RESUME_RETENTION_MS,
    maxAttempts: REPRISE_ATTEMPTS,
    only: sql`"work_items"."claimed_by" is null`,
  });
}

/** Une reprise à faire, ou coupée : prise, jamais rendue, son bail passé. */
const A_REPRENDRE = sql`(
  "work_items"."attempts" < ${REPRISE_ATTEMPTS}
  or "work_items"."claimed_by" is not null
)`;

/** La marque d'une reprise dont le run d'objectif est déjà remis en file. */
const OBJECTIF = "objectifRunId";

type Lieu = { channelId: string; enGroupe: boolean };
type Reprise = {
  item: WorkItem;
  demande: DemandeClose;
  snapshot: ApprovalContinuation;
  /** Rien quand aucune conversation ne porte le fil : la reprise n'annonce rien. */
  lieu: Lieu | null;
  messageId: string;
};

export const journalDeReprise =
  (type: string, request: string) => (error: unknown) =>
    console.error(
      JSON.stringify({
        type,
        request,
        error: reasonWithoutStatement(error),
        timestamp: new Date().toISOString(),
      }),
    );

/**
 * Un passage de la boucle : au plus une reprise. Plusieurs voies peuvent jouer le même passage
 * (`repeatApprovalResumes`) : deux reprises d'une même conversation ne tournent jamais ensemble, la
 * seconde trouve la conversation occupée et attend.
 */
export type DependancesDeReprise = {
  queue: WorkQueue;
  owner: string;
  database: Database;
  /** Fait par `lanceurDesReprises`, pour que le bail tienne ({@link PERSON_RESPONSE_LEASE_MS}). */
  runTurn: LanceurDesReprises;
  responsibilityStore: Pick<ResponsibilityStore, "resumeWaiting">;
  groupConversations: Pick<
    GroupConversations,
    "continueWaiting" | "closeWaiting"
  >;
  sourceForCoordinationRun: (
    run: RunAssertion,
  ) => Promise<{ channelId: string } | null | undefined>;
  channelStore: Pick<ChannelStore, "recordActivity">;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  /** Écrit une phrase dans la conversation directe, sans lancer de tour. */
  recordLine: (line: DeadlineLine) => Promise<void>;
  notify: (
    scope: DeliveryScope,
    input: { id: string; text: string; kind: "reply" },
  ) => Promise<void>;
  auditStore: AuditStore;
  ecart: EcartDeLaPersonne;
  busyRetry?: BusyRetry;
};

export function createRepriseTick(
  deps: DependancesDeReprise,
  genre: GenreDeReprise,
): () => Promise<void> {
  const { queue, database } = deps;
  const { champ, textes, raisons } = genre;
  const journal = (evenement: string, id: string) =>
    journalDeReprise(`${genre.nom}-resume-${evenement}`, id);
  const busyRetry = deps.busyRetry ?? BUSY_RETRY;
  const sienne = (item: WorkItem) => ({
    kind: item.kind,
    key: item.key,
    owner: deps.owner,
  });
  const finir = async (item: WorkItem, reason?: string) => {
    if (!(await queue.finish({ ...sienne(item), reason })))
      throw new Error("The resume lease was lost before completion.");
  };
  /** Rend la reprise pour plus tard, sans compter d'essai. Faux quand elle a assez attendu. */
  const attendreEncore = async (item: WorkItem, reason: string) => {
    const tries = Number(item.payload.busyRetries ?? 0) || 0;
    if (tries >= busyRetry.tries) return false;
    if (
      !(await queue.release({
        ...sienne(item),
        delayMs: Math.min(busyRetry.firstMs * 2 ** tries, busyRetry.maxMs),
        reason,
        uncounted: true,
        payload: { busyRetries: tries + 1 },
      }))
    )
      throw new Error("The resume lease was lost before it could wait.");
    return true;
  };

  /** Le passage de routine qui attendait cette demande. */
  const passageEnAttente = (id: string) =>
    and(
      eq(routineRuns.status, "waiting"),
      sql`${routineRuns.waiting}->>${champ} = ${id}`,
    );
  const finirLePassage = (
    id: string,
    status: "succeeded" | "failed" | "skipped",
    error: string | null = null,
  ) =>
    database
      .update(routineRuns)
      .set({ status, error, waiting: null, finishedAt: sql`now()` })
      .where(passageEnAttente(id));
  const objectifEnAttente = (id: string) =>
    and(
      eq(responsibilityRuns.status, "waiting"),
      sql`${responsibilityRuns.waiting}->>${champ} = ${id}`,
    );
  /**
   * Rien ne reprendra : ce qui attendait la demande est clos, au lieu d'attendre sans fin. Vrai
   * quand une ligne de groupe attendait encore, et porte maintenant `ligneDeGroupe`.
   */
  const clore = async (
    id: string,
    status: "failed" | "skipped",
    raison: string,
    ligneDeGroupe: string,
  ): Promise<boolean> => {
    await finirLePassage(id, status, raison);
    await database
      .update(responsibilityRuns)
      .set({
        status,
        error: raison,
        waiting: null,
        continuation: null,
        finishedAt: sql`now()`,
      })
      .where(objectifEnAttente(id));
    return deps.groupConversations.closeWaiting(id, ligneDeGroupe);
  };

  /**
   * Où la réponse s'écrit. `partie` : la conversation a été supprimée, ou la personne ou le collègue
   * IA n'y est plus. `null` : le fil d'un travail en arrière-plan, qu'aucune conversation ne porte ;
   * il reprend, sans rien annoncer.
   */
  const lieuDe = async (
    { ownerUserId, botId }: DemandeClose,
    { threadId, runId }: ApprovalContinuation,
  ): Promise<Lieu | "partie" | null> => {
    const source = await deps.sourceForCoordinationRun({
      actorId: ownerUserId,
      botId,
      runId,
      threadId,
      depth: 0,
    });
    const [groupe] = await database
      .select({ id: groupBotThreads.threadId })
      .from(groupBotThreads)
      .where(eq(groupBotThreads.threadId, threadId))
      .limit(1);
    if (source)
      return { channelId: source.channelId, enGroupe: groupe !== undefined };
    const [directe] = await database
      .select({ id: channelThreads.threadId })
      .from(channelThreads)
      .where(eq(channelThreads.threadId, threadId))
      .limit(1);
    return groupe || directe ? "partie" : null;
  };

  /**
   * Une phrase fixe du collègue IA, dans la conversation et là où la personne a été prévenue. Dans un
   * groupe, la ligne qui attendait la porte déjà (`ligneClose`) : l'aperçu peut donc la montrer.
   */
  const dire = async (
    { demande, snapshot, lieu, messageId }: Reprise,
    suffixe: "deadline" | "failed",
    text: string,
    ligneClose: boolean,
  ) => {
    if (!lieu) return;
    const { ownerUserId, botId: agentId } = demande;
    const { threadId } = snapshot;
    const id = `${messageId}:${suffixe}`;
    if (!lieu.enGroupe)
      await deps
        .recordLine({ ownerUserId, threadId, agentId, id, text })
        .catch((error) => {
          if (!(error instanceof ThreadNotFoundError)) throw error;
        });
    await deps.channelStore.recordActivity(
      await deps.actorFor(ownerUserId),
      lieu.channelId,
      { text, agentId, at: new Date() },
      { id, ...(ligneClose ? { partage: true as const } : {}) },
    );
    await deps.notify(
      { ownerUserId, channelId: lieu.channelId, agentId, threadId },
      { id, text, kind: "reply" },
    );
  };

  /** Ce que la reprise écrit dans la conversation directe. Un groupe, lui, a sa ligne. */
  const annoncer = async (
    { demande, lieu }: Reprise,
    id: string,
    text: string,
  ) => {
    if (!lieu || lieu.enGroupe || !text) return;
    await deps.channelStore.recordActivity(
      await deps.actorFor(demande.ownerUserId),
      lieu.channelId,
      { text, agentId: demande.botId, at: new Date() },
      { id },
    );
  };

  /**
   * Un run d'objectif attend la demande : il est remis en file avec le résultat, sans tour ici. La
   * marque est écrite d'abord : coupée après, la reprise sait qu'aucun tour n'est parti d'ici.
   * Vrai quand la demande était celle d'un objectif.
   */
  const reprendreLObjectif = async ({
    item,
    demande,
    snapshot,
  }: Reprise): Promise<boolean> => {
    const [run] = await database
      .select({ id: responsibilityRuns.id })
      .from(responsibilityRuns)
      .where(objectifEnAttente(demande.id))
      .limit(1);
    if (!run) return typeof item.payload[OBJECTIF] === "string";
    await database
      .update(workItems)
      .set({
        payload: sql`${workItems.payload} || ${JSON.stringify({ [OBJECTIF]: run.id })}::text::jsonb`,
      })
      .where(
        and(
          eq(workItems.kind, item.kind),
          eq(workItems.key, item.key),
          eq(workItems.claimedBy, deps.owner),
          isNull(workItems.finishedAt),
        ),
      );
    await deps.responsibilityStore.resumeWaiting(
      demande.ownerUserId,
      run.id,
      demande.resultat(snapshot),
    );
    return true;
  };

  /** Le tour repris a tourné sans finir, ou n'a pas pu tourner. */
  const sansReponse = async (reprise: Reprise, error: unknown) => {
    const { item, demande, messageId } = reprise;
    /*
     * S'ARRÊTER POUR LA PERSONNE N'EST PAS ÉCHOUER. La demande ouverte reprendra la suite, quelle
     * qu'elle soit : une autre connexion, une validation ou une question. Le passage de routine
     * l'attend désormais, elle, et la ligne d'un groupe aussi (`continueWaiting`).
     */
    if (error instanceof HeadlessToolSuspension) {
      await database
        .update(routineRuns)
        .set({
          waiting: error.waiting,
          error: Array.from(error.message).slice(0, MAX_RUN_ERROR).join(""),
        })
        .where(passageEnAttente(demande.id));
      await finir(item);
      await annoncer(reprise, `${messageId}:waiting`, error.message);
      return;
    }
    if (isTurnStopped(error)) return arrete(reprise, error);
    // Le verrou est pris avant que rien ne tourne : occupée, la conversation n'a rien vu partir.
    if (
      isThreadBusy(error) &&
      (await attendreEncore(item, reasonWithoutStatement(error)))
    )
      return;
    return echouer(reprise, error);
  };

  const arrete = async (reprise: Reprise, error: TurnStoppedError) => {
    const { item, demande, snapshot } = reprise;
    const auDelai = error.stoppedBy === "deadline";
    const ligneClose = await clore(
      demande.id,
      auDelai ? "failed" : "skipped",
      routineArreteeParce(error),
      textes.auDelai,
    );
    await finir(item);
    await inscrireLArret(deps.auditStore, {
      error,
      ownerUserId: demande.ownerUserId,
      agentId: demande.botId,
      threadId: snapshot.threadId,
      work: genre.work,
      ref: demande.id,
    });
    // La personne connaît son propre Stop. Le délai, lui, lui est dit.
    if (auDelai) await dire(reprise, "deadline", textes.auDelai, ligneClose);
  };

  const echouer = async (reprise: Reprise, error: unknown) => {
    const { item, demande } = reprise;
    const raison = reasonWithoutStatement(error);
    journal("failed", demande.id)(error);
    const ligneClose = await clore(
      demande.id,
      "failed",
      raison,
      textes.nonReprise,
    );
    await finir(item, raison);
    await dire(reprise, "failed", textes.nonReprise, ligneClose);
  };

  /**
   * UNE REPRISE COUPÉE N'EST JAMAIS REFAITE : le tour a pu agir avant l'arrêt du serveur, et rien ne
   * dit s'il l'a fait. Finie d'abord, pour que l'avis parte au plus une fois. Rien n'est dit au nom
   * d'une personne écartée, ni quand la base n'a pas pu dire si elle l'est.
   */
  const coupee = async (reprise: Reprise) => {
    const { item, demande } = reprise;
    await finir(item, raisons.coupee);
    const ecartee = await deps.ecart(demande.ownerUserId).catch((error) => {
      journal("owner-unchecked", demande.id)(error);
      return "illisible" as const;
    });
    const ligneClose = await clore(
      demande.id,
      ecartee && ecartee !== "illisible" ? "skipped" : "failed",
      raisons.coupee,
      textes.coupee,
    );
    if (!ecartee) await dire(reprise, "failed", textes.coupee, ligneClose);
  };

  /**
   * Tout ce qui se lit avant le tour. Rien quand il n'y a pas de tour à lancer : la demande est partie
   * avec sa personne, la personne n'a plus accès, la conversation n'est plus là, ou la suite est celle
   * d'un objectif, remis en file.
   */
  const preparer = async (item: WorkItem): Promise<Reprise | undefined> => {
    const demande = await genre.lire(item);
    if (demande === "pas-encore") {
      if (!(await attendreEncore(item, "What was waiting is not written yet.")))
        await finir(item, raisons.jamaisAttendue ?? raisons.demandePartie);
      return;
    }
    if (!demande) {
      await finir(item, raisons.demandePartie);
      return;
    }
    // Une reprise coupée le lit elle-même, après avoir fini (`coupee`). Sans tour, elle se refait.
    const ecartee =
      item.cutOff && !demande.sansTour
        ? null
        : await deps.ecart(demande.ownerUserId);
    if (ecartee) {
      const raison = raisons.ecart(ecartee);
      await clore(demande.id, "skipped", raison, textes.nonReprise);
      await finir(item, raison);
      return;
    }
    let snapshot: ApprovalContinuation;
    try {
      snapshot = parseApprovalContinuation(demande.continuation);
    } catch (error) {
      // Illisible aujourd'hui, elle le sera demain : la retenter ne sert à rien.
      const raison = reasonWithoutStatement(error);
      journal("failed", demande.id)(error);
      await clore(demande.id, "failed", raison, textes.nonReprise);
      await finir(item, raison);
      return;
    }
    const lieu = await lieuDe(demande, snapshot);
    const reprise: Reprise = {
      item,
      demande,
      snapshot,
      lieu: lieu === "partie" ? null : lieu,
      messageId: `${genre.nom}-result:${demande.id}:${snapshot.toolCallId}`,
    };
    /*
     * Aucun tour ne part. La phrase est dite avant la clôture : la demande ne se retrouve que par ce
     * qui l'attend, donc une écriture manquée après elle ne se referait plus. Refaite, la phrase garde
     * son identifiant. Dans un groupe, la ligne close la porte.
     */
    if (demande.sansTour) {
      const { status, texte } = demande.sansTour;
      const enGroupe = reprise.lieu?.enGroupe === true;
      if (!enGroupe)
        try {
          await dire(reprise, "failed", texte, false);
        } catch (error) {
          journal("failed", demande.id)(error);
          // Une reprise coupée reste prise : rendue, elle ne reviendrait plus. Elle est close ici.
          if (
            !item.cutOff &&
            (await attendreEncore(item, reasonWithoutStatement(error)))
          )
            return;
        }
      const ligneClose = await clore(demande.id, status, texte, texte);
      await finir(item, texte);
      if (enGroupe) await dire(reprise, "failed", texte, ligneClose);
      return;
    }
    try {
      if (await reprendreLObjectif(reprise)) {
        await finir(item);
        return;
      }
    } catch (error) {
      // L'objectif est en pause, ou parti : son run n'attendra pas une demande déjà close.
      if (
        !(error instanceof ResponsibilityRefusedError) &&
        !(error instanceof ResponsibilityNotFoundError)
      )
        throw error;
      await echouer(reprise, error);
      return;
    }
    if (item.cutOff) {
      await coupee(reprise);
      return;
    }
    if (lieu === "partie") {
      await clore(
        demande.id,
        "skipped",
        raisons.conversationPartie,
        textes.nonReprise,
      );
      await finir(item, raisons.conversationPartie);
      return;
    }
    return reprise;
  };

  const reprendre = async (reprise: Reprise) => {
    const { item, demande, snapshot, messageId } = reprise;
    let replyText: string;
    try {
      // Dans un groupe, la réponse passe par l'accord de partage, puis par la ligne qui l'attendait.
      ({ replyText } = await deps.groupConversations.continueWaiting(
        demande.id,
        () =>
          deps.runTurn({
            ownerUserId: demande.ownerUserId,
            routineId: genre.nom,
            agentId: demande.botId,
            threadId: snapshot.threadId,
            instruction: "",
            initiator: snapshot.initiator ?? PERSON_INITIATOR,
            continuation: {
              snapshot,
              result: { content: demande.resultat(snapshot) },
              messageId,
            },
          }),
        // Au délai, la ligne est close avec les autres attentes (`arrete`).
        () => {},
      ));
    } catch (error) {
      return sansReponse(reprise, error);
    }
    await finirLePassage(demande.id, "succeeded");
    await finir(item);
    await annoncer(reprise, messageId, replyText);
    if (demande.prevenir && reprise.lieu && replyText)
      await deps.notify(
        {
          ownerUserId: demande.ownerUserId,
          channelId: reprise.lieu.channelId,
          agentId: demande.botId,
          threadId: snapshot.threadId,
        },
        { id: messageId, text: replyText, kind: "reply" },
      );
  };

  return async () => {
    let item: WorkItem | undefined;
    try {
      [item] = await queue.claim({
        kind: genre.kind,
        owner: deps.owner,
        leaseMs: PERSON_RESPONSE_LEASE_MS,
        limit: 1,
        // `A_REPRENDRE` borne les essais, et laisse passer une reprise coupée.
        maxAttempts: Number.POSITIVE_INFINITY,
        only: A_REPRENDRE,
      });
      if (!item) return;
      let reprise: Reprise | undefined;
      try {
        reprise = await preparer(item);
      } catch (error) {
        // Rien n'a tourné : la base a manqué une lecture. Une reprise coupée reste prise, et revient.
        // Sans effet sur une reprise déjà finie, dont seul l'avis a manqué.
        if (!item.cutOff)
          await queue.release({
            ...sienne(item),
            delayMs: 60_000,
            reason: reasonWithoutStatement(error),
            uncounted: true,
          });
        throw error;
      }
      if (reprise) await reprendre(reprise);
    } catch (error) {
      journal("error", item?.key ?? "")(error);
    }
  };
}
