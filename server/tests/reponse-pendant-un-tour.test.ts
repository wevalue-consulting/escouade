// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { lastValueFrom, Observable, of, toArray } from "rxjs";
import {
  createPersonResponseTick,
  lanceurDesReprises,
  notPickedUpLine,
} from "../src/approvals/person-response-sweep";
import {
  PERSON_RESPONSE_ATTEMPTS,
  type PersonQuestion,
} from "../src/approvals/questions";
import type { AuditStore } from "../src/audit";
import type { ChannelStore } from "../src/channels/routes";
import type { DeliveryScope } from "../src/delivery/types";
import { BUSY_RETRY, type BusyRetry } from "../src/responsibilities/engine";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import type { WorkItem, WorkQueue } from "../src/work/queue";
import { runnerSansBase } from "./support/runner-local";

/*
 * Escouade (#426, spec 14, issue 2) : une réponse à une question du collègue IA (`ask_person`)
 * donnée pendant qu'un autre tour tient la conversation. Est-elle perdue ?
 *
 * Le chemin : un onglet qui travaille envoie la réponse au serveur (`inConversation` faux,
 * `channel-chat.tsx`), qui la met en file (`person.response`, `approvals/questions.ts`) ; une
 * question posée par une tâche, un objectif ou un relais y va toujours. La boucle des réponses la
 * prend aussitôt (`person-response-sweep.ts`), et le tour repris demande le verrou de la
 * conversation, que l'autre tour tient. Elle ne reprend une réponse qu'une fois
 * (`PERSON_RESPONSE_ATTEMPTS`) : si ce refus comptait cet essai, la réponse ne serait jamais remise.
 *
 * Réponse de ce fichier : elle n'est pas perdue. Depuis #410, un refus du verrou rend la réponse sans
 * compter d'essai (`isThreadBusy`, `uncounted`), avec une attente qui double (`BUSY_RETRY`), et elle
 * est reprise une fois la conversation libre, comme un relais (`agents/handoff-runner.ts`). À une
 * différence près, choisie par #410 : le relais attend sans plafond, la réponse environ neuf minutes,
 * puis la personne est prévenue de la renvoyer. Retirer cette garde fait échouer le premier groupe : le refus compte l'essai, la personne lit
 * qu'il faut renvoyer sa réponse, et le tour repris ne part jamais.
 *
 * Par le vrai runner (`PostgresAgentRunner`, sans base), ses vrais verrous, le vrai lanceur des
 * reprises et la vraie boucle. Simulés : le modèle, la conversation où s'écrit la ligne, et la file,
 * tenue en mémoire avec la règle de `claim` et de `release` (`work/queue.ts`) ; sa version en base
 * est vérifiée par `tasks.integration.test.ts` (« une conversation occupée n'est pas un échec »).
 */

const OWNER = "personne_reponse_pendant_un_tour";
const AGENT = "collegue_reponse_pendant_un_tour";
const CONVERSATION = "conversation_reponse_pendant_un_tour";
const QUESTION = "Quel jour pour la réunion ?";
const REPONSE = "Vendredi.";
const REPLIQUE = "C'est noté : vendredi.";
/** Ce que dit le collègue IA quand la conversation est restée occupée au bout des attentes. */
const OCCUPEE = notPickedUpLine("the conversation was busy with another reply");

const runner = runnerSansBase();
const platform = createLocalThreadPlatform(runner);

/**
 * Les autres tours encore ouverts. Un test qui échoue avant de finir le sien le laisserait tenir le
 * runner partagé (son verrou, son run en cours) pour les tests suivants : `afterEach` le finit.
 */
const ouverts = new Set<AutreTour>();

afterEach(async () => {
  for (const autre of [...ouverts]) await autre.finir().catch(() => undefined);
});

afterAll(() => {
  runner.dispose();
});

/** Sous le délai d'un test bun (5 s par défaut), pour que son message paraisse. */
async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

/** Aucun verrou ne tient la conversation, et aucun run n'y tourne. */
const libre = (threadId: string) =>
  !runner.locks.blocks(threadId, "un-autre-run") &&
  !ɵGLOBAL_STORE.peek(threadId)?.isRunning;

/** Un collègue IA qui travaille jusqu'à ce qu'on lui dise de finir : le tour en cours. */
class Travaille extends AbstractAgent {
  #finir: (() => void) | undefined;
  constructor() {
    super({ agentId: AGENT });
  }
  get lance() {
    return this.#finir !== undefined;
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const ids = { threadId: input.threadId, runId: input.runId };
      subscriber.next({ type: EventType.RUN_STARTED, ...ids } as BaseEvent);
      this.#finir = () => {
        const messageId = randomUUID();
        for (const event of [
          { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
          {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId,
            delta: "Le compte rendu est prêt.",
          },
          { type: EventType.TEXT_MESSAGE_END, messageId },
          { type: EventType.RUN_FINISHED, ...ids },
        ])
          subscriber.next(event as BaseEvent);
        subscriber.complete();
      };
    });
  }
  finir() {
    this.#finir?.();
  }
}

/** Ce qui tient la conversation pendant que la personne répond, et le moyen de le finir. */
type AutreTour = { finir: () => Promise<void> };

/** Un autre tour, suivi jusqu'à sa fin (`ouverts`). Le finir deux fois ne fait rien de plus. */
function suivi(agent: Travaille, fin: Promise<unknown>): AutreTour {
  // Lue par `finir` ; un rejet arrivé avant ne tombe pas sur un autre test.
  fin.catch(() => undefined);
  const autre: AutreTour = {
    finir: async () => {
      ouverts.delete(autre);
      agent.finir();
      await fin;
    },
  };
  ouverts.add(autre);
  return autre;
}

/** Le tour d'un onglet : un run du navigateur, lancé sur le runner comme `/api/copilotkit` le fait. */
async function tourDeLOnglet(threadId: string): Promise<AutreTour> {
  const agent = new Travaille();
  const messages: Message[] = [
    { id: randomUUID(), role: "user", content: "Prépare le compte rendu." },
  ];
  agent.messages = messages;
  const fin = lastValueFrom(
    runner
      .run({
        threadId,
        ownerId: OWNER,
        agent,
        input: {
          runId: randomUUID(),
          threadId,
          messages,
          context: [],
          tools: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .pipe(toArray()),
  );
  const autre = suivi(agent, fin);
  await until(
    () => agent.lance && !libre(threadId),
    "the browser run to hold the thread",
  );
  return autre;
}

/** Le tour d'une tâche du serveur (une tâche programmée, un relais) : il prend le verrou. */
async function tourDuServeur(threadId: string): Promise<AutreTour> {
  const agent = new Travaille();
  const fin = createTurnRunner({
    admission: async ({ signal }) => signal ?? new AbortController().signal,
    intelligence: platform,
    runner: serverRunnerView(runner),
    buildAgentFor: async () => agent,
    heartbeatMs: 60_000,
    turnTimeoutMs: 60_000,
    abortGraceMs: 2_000,
  })({
    ownerUserId: OWNER,
    routineId: "tache",
    agentId: AGENT,
    threadId,
    instruction: "Prépare le compte rendu.",
  });
  const autre = suivi(agent, fin);
  await until(
    () => agent.lance && runner.locks.blocks(threadId, "un-autre-run"),
    "the server turn to hold the thread",
  );
  return autre;
}

/** Le modèle du tour repris : il lit ce qu'on lui envoie, et répond. */
class Repond extends AbstractAgent {
  constructor(private readonly lus: Message[][]) {
    super({ agentId: AGENT });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.lus.push(input.messages);
    const ids = { threadId: input.threadId, runId: input.runId };
    const messageId = randomUUID();
    return of(
      ...([
        { type: EventType.RUN_STARTED, ...ids },
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: REPLIQUE,
        },
        { type: EventType.TEXT_MESSAGE_END, messageId },
        { type: EventType.RUN_FINISHED, ...ids },
      ] as BaseEvent[]),
    );
  }
}

type Ligne = {
  kind: string;
  key: string;
  payload: Record<string, unknown>;
  attempts: number;
  claimedBy: string | null;
  dueAt: number;
  finished: boolean;
  lastError?: string;
};

/**
 * La file des réponses, en mémoire, avec la règle de `work/queue.ts` : une prise compte un essai,
 * `release` le rend quand il n'en était pas un (`uncounted`), et la boucle ne prend qu'une réponse
 * sous son nombre d'essais (`TO_CARRY_ON` de `person-response-sweep.ts`, pour une réponse ni coupée
 * ni en avis de délai, les seules de ce fichier).
 *
 * UNE DOUBLURE. `TO_CARRY_ON` est écrite en SQL, et ne se lit pas sans base : la prise d'ici en
 * reprend la première clause, à la main. Ce que ce fichier en déduit (une réponse finie, ou arrêtée
 * à son essai, n'est plus prise) est vérifié avec la vraie règle, en base, par
 * `tasks.integration.test.ts` (« une reprise qui échoue est dite à la personne… », qui repasse la
 * boucle après l'échec).
 */
function fileEnMemoire() {
  const lignes = new Map<string, Ligne>();
  /** Les attentes demandées par la boucle, dans l'ordre. */
  const attentes: number[] = [];
  const ours = (kind: string, key: string, owner: string) => {
    const ligne = lignes.get(key);
    return ligne &&
      ligne.kind === kind &&
      ligne.claimedBy === owner &&
      !ligne.finished
      ? ligne
      : undefined;
  };
  const pasIci = () => {
    throw new Error("La boucle des réponses ne s'en sert pas.");
  };
  const file: WorkQueue = {
    offer: pasIci,
    renew: pasIci,
    purge: pasIci,
    async claim({ kind, owner, limit = 1 }) {
      const pris: WorkItem[] = [];
      for (const ligne of lignes.values()) {
        if (pris.length >= limit) break;
        if (
          ligne.kind !== kind ||
          ligne.finished ||
          ligne.claimedBy !== null ||
          ligne.dueAt > Date.now() ||
          ligne.attempts >= PERSON_RESPONSE_ATTEMPTS
        )
          continue;
        ligne.attempts += 1;
        ligne.claimedBy = owner;
        pris.push({
          kind: ligne.kind,
          key: ligne.key,
          payload: structuredClone(ligne.payload),
          attempts: ligne.attempts,
        });
      }
      return pris;
    },
    async finish({ kind, key, owner }) {
      const ligne = ours(kind, key, owner);
      if (!ligne) return false;
      ligne.finished = true;
      ligne.claimedBy = null;
      return true;
    },
    async release({ kind, key, owner, delayMs, reason, uncounted, payload }) {
      const ligne = ours(kind, key, owner);
      if (!ligne) return false;
      if (uncounted) ligne.attempts = Math.max(ligne.attempts - 1, 0);
      if (payload) ligne.payload = { ...ligne.payload, ...payload };
      ligne.claimedBy = null;
      ligne.dueAt = Date.now() + delayMs;
      // Sans raison, la vraie file garde celle d'avant.
      if (reason !== undefined) ligne.lastError = reason;
      attentes.push(delayMs);
      return true;
    },
  };
  return {
    file,
    attentes,
    /** La réponse de la personne, mise en file comme `questions.respond` la met. */
    repondre(key: string, question: PersonQuestion) {
      lignes.set(key, {
        kind: "person.response",
        key,
        payload: { ownerUserId: OWNER, question, response: REPONSE },
        attempts: 0,
        claimedBy: null,
        dueAt: Date.now(),
        finished: false,
      });
    },
    ligne(key: string) {
      const ligne = lignes.get(key);
      if (!ligne) throw new Error("La réponse n'est pas en file.");
      return ligne;
    },
    /** Son attente passée, comme les tests en base avancent `run_at`. */
    rendreDue(key: string) {
      const ligne = lignes.get(key);
      if (ligne) ligne.dueAt = Date.now();
    },
  };
}

/** Une question que la personne a reçue dans cette conversation. */
const question = (threadId: string): PersonQuestion => ({
  actorId: OWNER,
  botId: AGENT,
  threadId,
  runId: randomUUID(),
  question: QUESTION,
  mode: "completed_question",
});

/** La boucle des réponses, câblée comme `index.ts` la câble, le modèle et la base en moins. */
function boucle(
  file: WorkQueue,
  busyRetry?: BusyRetry,
  // Escouade (#715) : l'état « travaille » de la conversation, que la base garde.
  threadBusy: (threadId: string) => Promise<boolean> = async () => false,
  // Escouade (#715) : l'objectif dont vient la question, et son tour à lui.
  objectif: Pick<
    Parameters<typeof createPersonResponseTick>[0],
    "responsibilityStore" | "responsibilityAnswerTurn"
  > = {
    responsibilityStore: {} as ResponsibilityStore,
    responsibilityAnswerTurn: () => {
      throw new Error("Aucune question d'objectif ici.");
    },
  },
) {
  /** Ce que le modèle du tour repris a lu, une entrée par run. */
  const lus: Message[][] = [];
  /** Ce que le collègue IA a écrit dans la conversation. */
  const ecrit: { id: string; text: string; channelId: string }[] = [];
  /** Ce qui est parti hors de l'écran (Slack, téléphone). */
  const prevenu: { id: string; text: string }[] = [];
  const lancer = lanceurDesReprises({
    admission: async ({ signal }) => signal ?? new AbortController().signal,
    intelligence: platform,
    runner: serverRunnerView(runner),
    buildAgentFor: async () => new Repond(lus),
  });
  // À part, pour que ce fichier compile que la boucle demande déjà `ecart` (#663) ou pas encore.
  const personneNEstEcartee = { ecart: async () => null };
  const tick = createPersonResponseTick({
    ...personneNEstEcartee,
    threadBusy,
    recordDeadlineLine: async () => {},
    approvalQueue: file,
    personResponseOwner: "replique-reponse-pendant-un-tour",
    authoriseQuestion: async () => undefined,
    approvalContinuationRunner: lancer,
    ...objectif,
    sourceForCoordinationRun: async () => ({ channelId: CONVERSATION }),
    channelStore: {
      recordActivity: async (
        _actor: unknown,
        channelId: string,
        line: { text: string },
        options: { id: string },
      ) => {
        ecrit.push({ id: options.id, text: line.text, channelId });
      },
    } as unknown as ChannelStore,
    actorFor: async (id) => ({ id, role: "user" }),
    notify: async (_scope: DeliveryScope, line) => {
      prevenu.push({ id: line.id, text: line.text });
    },
    ...(busyRetry ? { busyRetry } : {}),
    // Seul un tour arrêté s'y inscrit, et aucun ne l'est ici.
    auditStore: {} as AuditStore,
  });
  return { tick, lus, ecrit, prevenu };
}

const AUTRES_TOURS = [
  ["le tour d'un onglet", tourDeLOnglet],
  ["le tour d'une tâche du serveur", tourDuServeur],
] as const;

describe("#426 : une réponse donnée pendant qu'un autre tour tient la conversation", () => {
  for (const [nom, autreTour] of AUTRES_TOURS) {
    test(`pendant ${nom}, elle n'est pas perdue : elle attend sa fin sans compter d'essai, puis elle est reprise une fois`, async () => {
      const threadId = `fil-${randomUUID()}`;
      const key = randomUUID();
      const enMemoire = fileEnMemoire();
      const { tick, lus, ecrit, prevenu } = boucle(enMemoire.file);
      const autre = await autreTour(threadId);
      enMemoire.repondre(key, question(threadId));

      // Prise aussitôt, refusée par le verrou : rien n'a tourné, et l'essai n'est pas compté.
      await tick();
      expect(lus).toEqual([]);
      expect(enMemoire.ligne(key)).toMatchObject({
        attempts: 0,
        claimedBy: null,
        finished: false,
        payload: { busyRetries: 1 },
      });
      expect(enMemoire.ligne(key).lastError).toStartWith("THREAD_BUSY");
      expect(enMemoire.ligne(key).dueAt).toBeGreaterThan(Date.now());
      // La personne n'apprend aucun échec.
      expect(ecrit).toEqual([]);
      expect(prevenu).toEqual([]);

      // Elle attend : un passage avant la fin de l'attente ne la reprend pas.
      await tick();
      expect(enMemoire.ligne(key).payload.busyRetries).toBe(1);

      // L'autre tour dure : chaque refus attend deux fois plus, et aucun ne compte d'essai.
      enMemoire.rendreDue(key);
      await tick();
      expect(lus).toEqual([]);
      expect(enMemoire.ligne(key)).toMatchObject({
        attempts: 0,
        finished: false,
        payload: { busyRetries: 2 },
      });
      expect(enMemoire.attentes).toEqual([
        BUSY_RETRY.firstMs,
        BUSY_RETRY.firstMs * 2,
      ]);
      expect(ecrit).toEqual([]);

      // L'autre tour finit, et la conversation est libre.
      await autre.finir();
      await until(() => libre(threadId), "the thread to be released");

      // Au passage suivant, la réponse est reprise : le modèle la lit, et sa réplique s'écrit.
      enMemoire.rendreDue(key);
      await tick();
      expect(lus).toHaveLength(1);
      expect(lus[0]?.at(-1)).toMatchObject({
        id: `person-response:${key}`,
        role: "user",
        content: `In response to your question: ${QUESTION}\n\n${REPONSE}`,
      });
      expect(ecrit).toEqual([
        {
          id: `person-response:${key}`,
          text: REPLIQUE,
          channelId: CONVERSATION,
        },
      ]);
      expect(prevenu).toEqual([
        { id: `person-response:${key}`, text: REPLIQUE },
      ]);
      expect(enMemoire.ligne(key)).toMatchObject({
        attempts: 1,
        finished: true,
      });

      // Une fois : la boucle la finit, et elle n'est pas reprise de nouveau. Qu'une réponse finie
      // ne soit plus prise tient ici à la doublure de la file (`fileEnMemoire`), pas à `TO_CARRY_ON`.
      enMemoire.rendreDue(key);
      await tick();
      expect(lus).toHaveLength(1);
    });
  }

  test("une conversation encore occupée au bout des attentes : la réponse n'est pas reprise, et la personne l'apprend", async () => {
    const threadId = `fil-${randomUUID()}`;
    const key = randomUUID();
    const enMemoire = fileEnMemoire();
    const { tick, lus, ecrit, prevenu } = boucle(enMemoire.file, {
      firstMs: 60_000,
      maxMs: 60_000,
      tries: 1,
    });
    const autre = await tourDeLOnglet(threadId);
    enMemoire.repondre(key, question(threadId));

    await tick();
    expect(enMemoire.ligne(key)).toMatchObject({
      attempts: 0,
      payload: { busyRetries: 1 },
    });
    enMemoire.rendreDue(key);
    await tick();

    // Au bout de ses attentes, c'est un échec dit, pas une perte en silence.
    expect(lus).toEqual([]);
    expect(ecrit).toEqual([
      {
        id: `person-response:${key}:failed`,
        text: OCCUPEE,
        channelId: CONVERSATION,
      },
    ]);
    expect(prevenu).toEqual([
      { id: `person-response:${key}:failed`, text: OCCUPEE },
    ]);
    // Son essai est compté : elle n'est plus reprise, même la conversation libre. La boucle compte
    // l'essai ; qu'il ne soit plus pris tient ici à la doublure de la file (`fileEnMemoire`), et en
    // base à `TO_CARRY_ON` (`tasks.integration.test.ts`).
    expect(enMemoire.ligne(key)).toMatchObject({
      attempts: PERSON_RESPONSE_ATTEMPTS,
      finished: false,
      claimedBy: null,
    });
    await autre.finir();
    await until(() => libre(threadId), "the thread to be released");
    enMemoire.rendreDue(key);
    await tick();
    expect(lus).toEqual([]);
  });

  /*
   * Une comparaison de constantes, rien de plus. Elle ne borne pas le temps qu'un tour du serveur
   * tient la conversation : depuis #603, un tour arrêté à son échéance garde le verrou jusqu'à la fin
   * de l'outil en cours (`run-turn.ts`), et plusieurs tours à la suite peuvent la tenir plus
   * longtemps que ces attentes. La personne est alors prévenue (le test d'avant).
   */
  test("ses attentes durent plus longtemps que l'échéance d'un tour du serveur et son délai d'arrêt", () => {
    let attente = 0;
    for (let essai = 0; essai < BUSY_RETRY.tries; essai += 1)
      attente += Math.min(BUSY_RETRY.firstMs * 2 ** essai, BUSY_RETRY.maxMs);
    expect(attente).toBeGreaterThan(
      TURN_LIMITS.turnTimeoutMs + TURN_LIMITS.abortGraceMs,
    );
  });
});

/*
 * Escouade (#715) : entre deux exécutions d'un même tour de l'onglet, pendant que le navigateur
 * exécute un outil, ni verrou ni run ne tient la conversation. Seul l'état « travaille » que l'onglet
 * annonce le dit (`channel_threads.working_turns`, `FileDAttente.working`).
 */
describe("#715 : une réponse donnée entre deux exécutions d'un tour de l'onglet", () => {
  test("sans l'état « travaille », la reprise couperait le tour : l'exécution suivante de l'onglet est refusée", async () => {
    const threadId = `fil-${randomUUID()}`;
    await (await tourDeLOnglet(threadId)).finir();
    await until(() => libre(threadId), "the first run to end");
    // Le tour repris tient la conversation quand l'outil du navigateur a fini.
    const repris = await tourDuServeur(threadId);
    await expect(tourDeLOnglet(threadId)).rejects.toThrow();
    await repris.finir();
  });

  test("elle attend la fin du tour entier, sans compter d'essai, puis elle est reprise une fois", async () => {
    const threadId = `fil-${randomUUID()}`;
    const key = randomUUID();
    const enMemoire = fileEnMemoire();
    const travaille = new Set([threadId]);
    const { tick, lus, ecrit, prevenu } = boucle(
      enMemoire.file,
      undefined,
      async (fil) => travaille.has(fil),
    );
    await (await tourDeLOnglet(threadId)).finir();
    await until(() => libre(threadId), "the first run to end");
    enMemoire.repondre(key, question(threadId));

    // Le verrou est libre, mais le tour de l'onglet n'a pas fini.
    await tick();
    expect(lus).toEqual([]);
    expect(enMemoire.ligne(key)).toMatchObject({
      attempts: 0,
      claimedBy: null,
      finished: false,
      payload: { busyRetries: 1 },
    });
    expect(ecrit).toEqual([]);
    expect(prevenu).toEqual([]);

    // L'exécution suivante de l'onglet passe, puis le tour finit.
    await (await tourDeLOnglet(threadId)).finir();
    await until(() => libre(threadId), "the second run to end");
    travaille.delete(threadId);
    enMemoire.rendreDue(key);
    await tick();
    expect(lus).toHaveLength(1);
    expect(enMemoire.ligne(key)).toMatchObject({ attempts: 1, finished: true });
  });

  for (const attend of [true, false])
    test(`la question d'un objectif : ${attend ? "son exécution en attente reçoit la réponse tout de suite" : "un tour à part attend la fin de celui de l'onglet"}`, async () => {
      const threadId = `fil-${randomUUID()}`;
      const key = randomUUID();
      const enMemoire = fileEnMemoire();
      const posee = {
        ...question(threadId),
        initiator: { kind: "responsibility" as const, id: "objectif-1" },
      };
      const reprises: unknown[] = [];
      let tours = 0;
      const { tick, ecrit } = boucle(
        enMemoire.file,
        undefined,
        async () => true,
        {
          responsibilityStore: {
            get: async () => ({
              id: "objectif-1",
              threadId,
              agentId: AGENT,
              status: "active",
            }),
            listRuns: async () => [
              {
                id: "execution-1",
                status: attend ? "waiting" : "completed",
                ...(attend
                  ? {
                      waiting: {
                        kind: "person_question",
                        continuation: { runId: posee.runId },
                      },
                    }
                  : {}),
              },
            ],
            resumeWaiting: async (...args: unknown[]) => {
              reprises.push(args);
            },
          } as unknown as ResponsibilityStore,
          responsibilityAnswerTurn: () =>
            (async () => {
              tours += 1;
              return { replyText: "" };
            }) as unknown as ReturnType<typeof lanceurDesReprises>,
        },
      );
      enMemoire.repondre(key, posee);
      await tick();
      expect(tours).toBe(0);
      expect(ecrit).toEqual([]);
      expect(reprises).toEqual(
        attend
          ? [
              [
                OWNER,
                "execution-1",
                { content: `The person answered: ${REPONSE}` },
              ],
            ]
          : [],
      );
      expect(enMemoire.ligne(key)).toMatchObject(
        attend
          ? { finished: true }
          : { finished: false, attempts: 0, payload: { busyRetries: 1 } },
      );
    });

  test("un état illisible fait attendre la réponse, sans compter d'essai", async () => {
    const threadId = `fil-${randomUUID()}`;
    const key = randomUUID();
    const enMemoire = fileEnMemoire();
    const { tick, lus, ecrit } = boucle(enMemoire.file, undefined, async () => {
      throw new Error("La base ne répond pas.");
    });
    enMemoire.repondre(key, question(threadId));
    await tick();
    expect(lus).toEqual([]);
    expect(ecrit).toEqual([]);
    expect(enMemoire.ligne(key)).toMatchObject({
      attempts: 0,
      finished: false,
      payload: { busyRetries: 1 },
    });
  });
});
