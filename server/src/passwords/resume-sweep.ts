// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1856) : LA REPRISE D'UN TOUR QUI ATTENDAIT UNE CONNEXION À UN SITE, PAR LA FILE.
 *
 * Un tour sans écran s'arrête sur une connexion (`computer_request_sign_in`), et reprend quand la
 * demande est close : connectée, annulée ou échue. Il reprenait dans la requête même de la personne.
 * Deux défauts : elle attendait la fin de la réponse pour voir sa connexion faite ; et pendant un
 * autre tour de la conversation, le verrou refusait la reprise, qui était notée au journal et jamais
 * retentée.
 *
 * La reprise est donc un travail de la file (`work_items`), écrit dans la transaction qui clôt la
 * demande (`resume-queue.ts`), comme celle d'une validation : elle survit à un redémarrage. La boucle
 * suit les règles de celle des réponses (`approvals/person-response-sweep.ts`) :
 * - la conversation est occupée : rien n'a tourné, la reprise attend sans compter d'essai ;
 * - le tour repris s'arrête sur une autre demande : la reprise est faite, et ce qui attendait la
 *   connexion attend cette demande ;
 * - il est arrêté, par une personne ou par son délai, ou il échoue : jamais refait ;
 * - le serveur s'arrête pendant le tour : jamais refait non plus, il a pu agir, et la personne
 *   l'apprend.
 *
 * La ligne de file ne porte que la personne et la demande. Ce que lit le collègue IA est relu sur la
 * demande (`signInToolResult`), qui ne porte ni identifiant ni mot de passe.
 */
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { isThreadBusy } from "@openbot/toolkit/lease";
import {
  isTurnStopped,
  type TurnStoppedError,
} from "@openbot/toolkit/run-turn";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { RunAssertion } from "../agents/callback-token";
import type { AgentActor } from "../agents/profile-types";
import { inscrireLArret, routineArreteeParce } from "../agents/tour-arrete";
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
import { raisonDuPassageRepris } from "../channels/hors-du-groupe";
import type { ChannelStore } from "../channels/routes";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import { channelThreads, routineRuns, workItems } from "../db/schema";
import { groupBotThreads } from "../db/schema/group";
import { responsibilityRuns } from "../db/schema/responsibilities";
import type { DeliveryScope } from "../delivery/types";
import {
  connexionNonRepriseParce,
  type EcartDeLaPersonne,
} from "../people/ecart";
import { BUSY_RETRY, type BusyRetry } from "../responsibilities/engine";
import {
  ResponsibilityNotFoundError,
  ResponsibilityRefusedError,
  type ResponsibilityStore,
} from "../responsibilities/types";
import { MAX_RUN_ERROR } from "../routines/store";
import { ThreadNotFoundError } from "../runtime/local-thread-platform";
import type { DeadlineLine } from "../runtime/postgres-agent-runner";
import type { WorkItem, WorkQueue } from "../work/queue";
import { SIGN_IN_RESUME_ATTEMPTS, SIGN_IN_RESUME_KIND } from "./resume-queue";
import { signInToolResult } from "./service";
import type { PasswordStore, SignInRequestRecord } from "./types";

const payloadSchema = z.object({
  ownerUserId: z.string().min(1),
  requestId: z.string().min(1),
});

/** Ce que le collègue IA dit quand il n'a pas pu reprendre. Lu aussi par tout un groupe. */
export const NON_REPRISE =
  "Je n'ai pas pu reprendre mon travail après la demande de connexion. Demandez-moi de continuer.";
/** Quand le serveur s'est arrêté pendant le tour repris : rien ne dit jusqu'où il est allé. */
export const REPRISE_COUPEE =
  "J'ai été interrompu en reprenant mon travail après la demande de connexion. Une partie est peut-être déjà faite : vérifiez avant de me la redemander.";
/** Quand le tour repris a atteint son délai. */
export const REPRISE_AU_DELAI =
  "J'ai repris mon travail après la demande de connexion, mais le délai a expiré avant la fin. Certaines actions ont pu aboutir.";

const COUPEE =
  "The turn resumed after the sign-in was cut off partway through, by a restart or a crash, and is never run again.";
const CONVERSATION_PARTIE =
  "The conversation is gone, so the work was not picked up after the sign-in.";
const DEMANDE_PARTIE = "The sign-in request is gone, so nothing was picked up.";

/**
 * Retire les reprises finies depuis {@link RESUME_RETENTION_MS}. Une reprise encore prise n'est jamais
 * purgée, comme celle d'une validation (#512) : elle sera lue coupée, dite, et ce qui l'attendait clos.
 */
export function purgeSettledSignInResumes(
  queue: Pick<WorkQueue, "purge">,
): Promise<number> {
  return queue.purge({
    kind: SIGN_IN_RESUME_KIND,
    olderThanMs: RESUME_RETENTION_MS,
    maxAttempts: SIGN_IN_RESUME_ATTEMPTS,
    only: sql`"work_items"."claimed_by" is null`,
  });
}

/** Une reprise à faire, ou coupée : prise, jamais rendue, son bail passé. */
const A_REPRENDRE = sql`(
  "work_items"."attempts" < ${SIGN_IN_RESUME_ATTEMPTS}
  or "work_items"."claimed_by" is not null
)`;

/** La marque d'une reprise dont le run d'objectif est déjà remis en file. */
const OBJECTIF = "objectifRunId";

type Lieu = { channelId: string; enGroupe: boolean };
type Reprise = {
  item: WorkItem;
  request: SignInRequestRecord;
  snapshot: ApprovalContinuation;
  /** Rien quand aucune conversation ne porte le fil : la reprise n'annonce rien. */
  lieu: Lieu | null;
  messageId: string;
};

const journal = (type: string, request: string) => (error: unknown) =>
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
export function createSignInResumeTick(deps: {
  queue: WorkQueue;
  owner: string;
  database: Database;
  requests: Pick<PasswordStore, "request">;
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
}): () => Promise<void> {
  const { queue, database } = deps;
  const busyRetry = deps.busyRetry ?? BUSY_RETRY;
  const sienne = (item: WorkItem) => ({
    kind: item.kind,
    key: item.key,
    owner: deps.owner,
  });
  const finir = async (item: WorkItem, reason?: string) => {
    if (!(await queue.finish({ ...sienne(item), reason })))
      throw new Error("The sign-in resume lease was lost before completion.");
  };
  const attendre = async (
    item: WorkItem,
    delayMs: number,
    reason: string,
    payload?: Record<string, unknown>,
  ) => {
    if (
      !(await queue.release({
        ...sienne(item),
        delayMs,
        reason,
        uncounted: true,
        ...(payload ? { payload } : {}),
      }))
    )
      throw new Error(
        "The sign-in resume lease was lost before it could wait.",
      );
  };

  /** Le passage de routine qui attendait cette connexion. */
  const passageEnAttente = (id: string) =>
    and(
      eq(routineRuns.status, "waiting"),
      sql`${routineRuns.waiting}->>'signInRequestId' = ${id}`,
    );
  const finirLePassage = (
    id: string,
    status: "succeeded" | "failed" | "skipped",
    error: string | typeof raisonDuPassageRepris = raisonDuPassageRepris,
  ) =>
    database
      .update(routineRuns)
      .set({ status, error, waiting: null, finishedAt: sql`now()` })
      .where(passageEnAttente(id));
  const objectifEnAttente = (id: string) =>
    and(
      eq(responsibilityRuns.status, "waiting"),
      sql`${responsibilityRuns.waiting}->>'signInRequestId' = ${id}`,
    );
  /**
   * Rien ne reprendra : ce qui attendait la connexion est clos, au lieu d'attendre sans fin. Vrai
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
    { ownerUserId, botId }: SignInRequestRecord,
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
    { request, snapshot, lieu, messageId }: Reprise,
    suffixe: "deadline" | "failed",
    text: string,
    ligneClose: boolean,
  ) => {
    if (!lieu) return;
    const { ownerUserId, botId: agentId } = request;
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
    { request, lieu }: Reprise,
    id: string,
    text: string,
  ) => {
    if (!lieu || lieu.enGroupe || !text) return;
    await deps.channelStore.recordActivity(
      await deps.actorFor(request.ownerUserId),
      lieu.channelId,
      { text, agentId: request.botId, at: new Date() },
      { id },
    );
  };

  /**
   * Un run d'objectif attend la connexion : il est remis en file avec le résultat, sans tour ici. La
   * marque est écrite d'abord : coupée après, la reprise sait qu'aucun tour n'est parti d'ici.
   * Vrai quand la demande était celle d'un objectif.
   */
  const reprendreLObjectif = async (
    item: WorkItem,
    request: SignInRequestRecord,
  ): Promise<boolean> => {
    const [run] = await database
      .select({ id: responsibilityRuns.id })
      .from(responsibilityRuns)
      .where(objectifEnAttente(request.id))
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
      request.ownerUserId,
      run.id,
      JSON.stringify(signInToolResult(request)),
    );
    return true;
  };

  /** Le tour repris a tourné sans finir, ou n'a pas pu tourner. */
  const sansReponse = async (reprise: Reprise, error: unknown) => {
    const { item, request, messageId } = reprise;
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
        .where(passageEnAttente(request.id));
      await finir(item);
      await annoncer(reprise, `${messageId}:waiting`, error.message);
      return;
    }
    if (isTurnStopped(error)) return arrete(reprise, error);
    // Le verrou est pris avant que rien ne tourne : occupée, la conversation n'a rien vu partir.
    if (isThreadBusy(error)) {
      const tries = Number(item.payload.busyRetries ?? 0) || 0;
      if (tries < busyRetry.tries)
        return attendre(
          item,
          Math.min(busyRetry.firstMs * 2 ** tries, busyRetry.maxMs),
          reasonWithoutStatement(error),
          { busyRetries: tries + 1 },
        );
    }
    return echouer(reprise, error);
  };

  const arrete = async (reprise: Reprise, error: TurnStoppedError) => {
    const { item, request, snapshot } = reprise;
    const auDelai = error.stoppedBy === "deadline";
    const ligneClose = await clore(
      request.id,
      auDelai ? "failed" : "skipped",
      routineArreteeParce(error),
      REPRISE_AU_DELAI,
    );
    await finir(item);
    await inscrireLArret(deps.auditStore, {
      error,
      ownerUserId: request.ownerUserId,
      agentId: request.botId,
      threadId: snapshot.threadId,
      work: "sign_in_resume",
      ref: request.id,
    });
    // La personne connaît son propre Stop. Le délai, lui, lui est dit.
    if (auDelai) await dire(reprise, "deadline", REPRISE_AU_DELAI, ligneClose);
  };

  const echouer = async (reprise: Reprise, error: unknown) => {
    const { item, request } = reprise;
    const raison = reasonWithoutStatement(error);
    journal("sign-in-resume-failed", request.id)(error);
    const ligneClose = await clore(request.id, "failed", raison, NON_REPRISE);
    await finir(item, raison);
    await dire(reprise, "failed", NON_REPRISE, ligneClose);
  };

  /**
   * UNE REPRISE COUPÉE N'EST JAMAIS REFAITE : le tour a pu agir avant l'arrêt du serveur, et rien ne
   * dit s'il l'a fait. Finie d'abord, pour que l'avis parte au plus une fois. Rien n'est dit au nom
   * d'une personne écartée, ni quand la base n'a pas pu dire si elle l'est.
   */
  const coupee = async (reprise: Reprise) => {
    const { item, request } = reprise;
    await finir(item, COUPEE);
    const ecartee = await deps.ecart(request.ownerUserId).catch((error) => {
      journal("sign-in-resume-owner-unchecked", request.id)(error);
      return "illisible" as const;
    });
    const ligneClose = await clore(
      request.id,
      ecartee && ecartee !== "illisible" ? "skipped" : "failed",
      COUPEE,
      REPRISE_COUPEE,
    );
    if (!ecartee) await dire(reprise, "failed", REPRISE_COUPEE, ligneClose);
  };

  /**
   * Tout ce qui se lit avant le tour. Rien quand il n'y a pas de tour à lancer : la demande est partie
   * avec sa personne, la personne n'a plus accès, la conversation n'est plus là, ou la suite est celle
   * d'un objectif, remis en file.
   */
  const preparer = async (item: WorkItem): Promise<Reprise | undefined> => {
    const { ownerUserId, requestId } = payloadSchema.parse(item.payload);
    const request = await deps.requests.request(ownerUserId, requestId);
    if (!request?.continuation) {
      await finir(item, DEMANDE_PARTIE);
      return;
    }
    const ecartee = item.cutOff ? null : await deps.ecart(ownerUserId);
    if (ecartee) {
      const raison = connexionNonRepriseParce(ecartee);
      await clore(request.id, "skipped", raison, NON_REPRISE);
      await finir(item, raison);
      return;
    }
    let snapshot: ApprovalContinuation;
    try {
      snapshot = parseApprovalContinuation(request.continuation);
    } catch (error) {
      // Illisible aujourd'hui, elle le sera demain : la retenter ne sert à rien.
      const raison = reasonWithoutStatement(error);
      journal("sign-in-resume-failed", request.id)(error);
      await clore(request.id, "failed", raison, NON_REPRISE);
      await finir(item, raison);
      return;
    }
    const lieu = await lieuDe(request, snapshot);
    const reprise: Reprise = {
      item,
      request,
      snapshot,
      lieu: lieu === "partie" ? null : lieu,
      messageId: `sign-in-result:${request.id}:${snapshot.toolCallId}`,
    };
    try {
      if (await reprendreLObjectif(item, request)) {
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
      await clore(request.id, "skipped", CONVERSATION_PARTIE, NON_REPRISE);
      await finir(item, CONVERSATION_PARTIE);
      return;
    }
    return reprise;
  };

  const reprendre = async (reprise: Reprise) => {
    const { item, request, snapshot, messageId } = reprise;
    let replyText: string;
    try {
      // Dans un groupe, la réponse passe par l'accord de partage, puis par la ligne qui l'attendait.
      ({ replyText } = await deps.groupConversations.continueWaiting(
        request.id,
        () =>
          deps.runTurn({
            ownerUserId: request.ownerUserId,
            routineId: "sign-in",
            agentId: request.botId,
            threadId: snapshot.threadId,
            instruction: "",
            initiator: snapshot.initiator ?? PERSON_INITIATOR,
            continuation: {
              snapshot,
              result: { content: JSON.stringify(signInToolResult(request)) },
              messageId,
            },
          }),
        // Au délai, la ligne est close avec les autres attentes (`arrete`).
        () => {},
      ));
    } catch (error) {
      return sansReponse(reprise, error);
    }
    await finirLePassage(request.id, "succeeded");
    await finir(item);
    await annoncer(reprise, messageId, replyText);
  };

  return async () => {
    let item: WorkItem | undefined;
    try {
      [item] = await queue.claim({
        kind: SIGN_IN_RESUME_KIND,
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
      journal("sign-in-resume-error", item?.key ?? "")(error);
    }
  };
}
