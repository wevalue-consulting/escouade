// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, like, notInArray, or, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { EMPTY, Observable } from "rxjs";
import {
  type EnterpriseControls,
  installEnterpriseControls,
} from "../src/admin/controls";
import { createEnterpriseGate } from "../src/admin/gate";
import {
  avecChaine,
  CHAINE_PROP,
  installerLecteurDeReprise,
  REPRISE_PROP,
  SOUS_FIL_PROP,
} from "../src/agents/chaine";
import { HANDOFF_KIND } from "../src/agents/handoff";
import {
  createHandoffRunner,
  type HandoffWork,
} from "../src/agents/handoff-runner";
import { createSubagents } from "../src/agents/subagent";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import {
  createWakeUpRunner,
  createWakeUpStore,
  WAKE_UP_KIND,
} from "../src/agents/wake-up";
import { lireChaineDeReprise } from "../src/approvals/chaine-reprise";
import {
  DECISION_KIND,
  type DecisionPayload,
} from "../src/approvals/decision-waits";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction } from "../src/approvals/types";
import {
  createAuditReader,
  createAuditStore,
  recordAuditEvent,
} from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agents,
  approvalRequests,
  auditEvents,
  users,
  workItems,
} from "../src/db/schema";
import {
  createProductTelemetry,
  type ProductRunContext,
  productRunForwardedProps,
} from "../src/telemetry/product";
import {
  prepareProductRequest,
  productHeadlessBoundary,
} from "../src/telemetry/product-boundaries";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { laisseEnFile } from "./support/reprises-en-file";

/**
 * Escouade (#83) : la chaîne d'une demande contre une vraie PostgreSQL. Une carte validée et sa
 * reprise, un relais et une relance depuis le navigateur restent dans une seule chaîne ; le
 * registre filtré par chaîne montre ce que la demande a déclenché et rien d'autre ; une demande
 * d'une autre personne ou d'une autre conversation n'est pas reprise ; un suivi ouvre sa chaîne.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const personne = `ch-personne-${suite}`;
const autre = `ch-autre-${suite}`;
const bot = `ch-bot-${suite}`;
const conversation = `ch-conversation-${suite}`;
const auditStore = createAuditStore(database);
const reader = createAuditReader(database);
const store = createApprovalStore(database);
const service = createApprovalService(store);
let controls: EnterpriseControls;

/*
 * Escouade (#375) : les genres que ce fichier met en file, et un témoin de chacun qui n'est pas à
 * lui. Le témoin est dû dans un lointain futur : aucune boucle ne le prend. Le nettoyage doit le
 * laisser, puisqu'il appartient à une autre personne, comme ce que les autres fichiers mettent en
 * file sur une base partagée.
 */
const GENRES = ["approval.resume", DECISION_KIND, HANDOFF_KIND, WAKE_UP_KIND];
const temoins = GENRES.map((kind) => ({
  kind,
  key: `ch-temoin-${kind}-${suite}`,
}));

beforeAll(async () => {
  await database.insert(users).values([
    { id: personne, email: `${personne}@acme.test`, name: "Agente" },
    { id: autre, email: `${autre}@acme.test`, name: "Autre" },
  ]);
  const ailleurs = `ch-hors-fichier-${suite}`;
  await database.insert(workItems).values(
    temoins.map(({ kind, key }) => ({
      kind,
      key,
      payload: { ownerUserId: ailleurs, actorId: ailleurs },
      runAt: new Date("2999-01-01T00:00:00Z"),
    })),
  );
  await database
    .insert(agents)
    .values({ id: bot, name: "Collègue", type: "built_in", configuration: {} });
  controls = await installEnterpriseControls({
    database,
    databaseUrl: testDatabaseUrl(),
    auditStore,
    builtInModel: "openai/gpt-test",
    env: {},
  });
  installerLecteurDeReprise(lireChaineDeReprise(database));
});

afterAll(async () => {
  installerLecteurDeReprise(undefined);
  await controls?.stop();
  /*
   * Escouade (#375) : seulement ce que ce fichier a mis en file, par ses deux personnes. Une reprise
   * et un réveil les portent dans `payload.ownerUserId`, une carte et une passation dans
   * `payload.actorId`. Avant, toutes les reprises, cartes, passations et réveils de la base
   * partaient, quel que soit leur propriétaire : c'est ce qui cachait, dans la suite complète, les
   * reprises que `chaine-ordinateur` laissait (#371).
   *
   * Un réveil qui a tourné garde `ownerUserId` à la racine de son `payload` depuis #385 : `settle`
   * (`agents/wake-up.ts`) n'en fait plus un tableau. Il part donc avec les autres, sans clause par
   * clé : s'il restait, `restes` le nommerait.
   */
  const lesSiennes = [personne, autre];
  const cleDesTemoins = temoins.map(({ key }) => key);
  const demandes = (
    await database
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(inArray(approvalRequests.ownerUserId, lesSiennes))
  ).map((row) => row.id);
  await database
    .delete(workItems)
    .where(
      and(
        inArray(workItems.kind, GENRES),
        or(
          inArray(
            sql<string>`${workItems.payload} ->> 'ownerUserId'`,
            lesSiennes,
          ),
          inArray(sql<string>`${workItems.payload} ->> 'actorId'`, lesSiennes),
        ),
      ),
    );
  const laisses = await laisseEnFile(database, lesSiennes, demandes);
  // Et, de ces genres, rien qui nomme la suite, dans sa clé ou son contenu, hors des témoins.
  const restes = (
    await database
      .select({ kind: workItems.kind, key: workItems.key })
      .from(workItems)
      .where(
        and(
          inArray(workItems.kind, GENRES),
          notInArray(workItems.key, cleDesTemoins),
          or(
            like(workItems.key, `%${suite}%`),
            like(sql<string>`${workItems.payload}::text`, `%${suite}%`),
          ),
        ),
      )
  ).map((row) => `${row.kind} ${row.key}`);
  const temoinsRestes = (
    await database
      .select({ kind: workItems.kind, key: workItems.key })
      .from(workItems)
      .where(inArray(workItems.key, cleDesTemoins))
  ).sort((a, b) => a.key.localeCompare(b.key));
  await database.delete(workItems).where(inArray(workItems.key, cleDesTemoins));
  await database
    .delete(approvalRequests)
    .where(inArray(approvalRequests.ownerUserId, lesSiennes));
  // Le registre est en ajout seul : ses entrées restent, sous des identifiants propres à la suite.
  await database.delete(agents).where(like(agents.id, `ch-%${suite}%`));
  await database.delete(users).where(like(users.id, `ch-%${suite}%`));
  await database.$client.end({ timeout: 5 });
  // Toutes les vérifications à la fois : un échec n'en cache pas un autre. Rien du fichier ne reste
  // en file, et les témoins des autres sont tous là.
  expect({ laisses, restes, temoinsRestes }).toEqual({
    laisses: [],
    restes: [],
    temoinsRestes: [...temoins].sort((a, b) => a.key.localeCompare(b.key)),
  });
});

/** Les entrées du registre filtrées par cette chaîne, de la plus ancienne à la plus récente. */
async function registreDe(chaine: string) {
  const { events } = await reader.list({ limit: 100, chaine });
  return events.reverse();
}

/** La porte du navigateur, contrôles installés, et un runtime qui écrit une entrée par run. */
function porte(
  personneId: string,
  // Ce que le runtime fait de la requête avant le run : le crochet de télémétrie produit (#83).
  avantLeRun?: (requete: Request) => Promise<Request>,
) {
  const recu: Record<string, unknown>[] = [];
  const app = new Hono<{ Variables: AppVariables }>();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: personneId,
      email: `${personneId}@acme.test`,
      role: "user",
    } as never);
    await next();
  };
  app.use("/api/*", createEnterpriseGate(requireUser));
  app.route(
    "/",
    new Hono().basePath("/api/copilotkit").all("*", async (context) => {
      const requete = avantLeRun
        ? await avantLeRun(context.req.raw)
        : context.req.raw;
      const corps = (await requete.json()) as Record<string, unknown>;
      recu.push(corps);
      // Un appel d'outil du run, comme le collègue IA intégré l'exécute : dans son contexte.
      await withApprovalContext(
        {
          runId: String(corps.runId),
          threadId: String(corps.threadId),
          toolCallId: "appel-relance",
          toolName: "lire",
          args: {},
          messages: [],
          state: {},
          context: [],
          forwardedProps: corps.forwardedProps,
        },
        () =>
          recordAuditEvent(auditStore, {
            eventType: "mcp.call_succeeded",
            targetType: "mcp_tool",
            targetId: `ch-lire-${suite}`,
            actorUserId: personneId,
            payload: { tool: "lire", bot },
          }),
      );
      return context.json({ ran: true });
    }),
  );
  return {
    recu,
    run: (corps: Record<string, unknown> = {}) =>
      app.request(`/api/copilotkit/agent/${bot}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId: conversation,
          runId: randomUUID(),
          messages: [{ id: "m", role: "user", content: "Bonjour" }],
          ...corps,
        }),
      }),
  };
}

const chaineDe = (corps: Record<string, unknown> | undefined) =>
  (corps?.forwardedProps as Record<string, string> | undefined)?.[CHAINE_PROP];

/** La chaîne posée sur un tour, telle que son coureur l'a reçue. */
function chaineDuTour(input: { forwardedProps?: unknown } | undefined) {
  return (input?.forwardedProps as Record<string, string> | undefined)?.[
    CHAINE_PROP
  ];
}

class Silencieux extends AbstractAgent {
  run() {
    return EMPTY;
  }
}

/**
 * Le coureur de tours sans navigateur, porte du serveur ; chaque tour écrit une entrée sous `cible`.
 * `prepareRunInput` est la frontière de la télémétrie produit, quand elle est en jeu.
 */
function coureur(
  options: {
    cible?: string;
    prepareRunInput?: Parameters<typeof createTurnRunner>[0]["prepareRunInput"];
  } = {},
) {
  const inputs: RunAgentInput[] = [];
  const tour = {
    ...(options.prepareRunInput
      ? { prepareRunInput: options.prepareRunInput }
      : {}),
    admission: serverTurnAdmission,
    intelligence: {
      getOrCreateThread: async () => undefined,
      getThreadMessages: async () => ({ messages: [] }),
      ɵacquireThreadLock: async () => undefined,
      ɵrenewThreadLock: async () => undefined,
      ɵcleanupThreadLock: async () => undefined,
    } as never,
    runner: {
      run: (request: { agent: AbstractAgent; input: RunAgentInput }) => {
        inputs.push(request.input);
        return new Observable<BaseEvent>((subscriber) => {
          void withApprovalContext(
            {
              runId: request.input.runId,
              threadId: request.input.threadId,
              toolCallId: "appel-tour",
              toolName: "repondre",
              args: {},
              messages: [],
              state: {},
              context: [],
              forwardedProps: request.input.forwardedProps,
            },
            () =>
              recordAuditEvent(auditStore, {
                eventType: "mcp.call_succeeded",
                targetType: "mcp_tool",
                targetId: options.cible ?? `ch-repondre-${suite}`,
                actorUserId: personne,
                payload: { tool: "repondre", bot },
              }),
          ).then(() => {
            request.agent.messages = [
              ...request.agent.messages,
              { id: randomUUID(), role: "assistant", content: "Fait." },
            ] as Message[];
            subscriber.complete();
          });
        });
      },
      stop: async () => true,
    } as never,
  };
  const runTurn = createTurnRunner({
    ...tour,
    buildAgentFor: async () => new Silencieux(),
  });
  return { inputs, runTurn, tour };
}

describe("un tour lancé depuis le navigateur, contrôles installés", () => {
  test("ouvre une chaîne, et une chaîne envoyée par le navigateur n'est pas lue", async () => {
    const { recu, run } = porte(personne);
    const forgee = randomUUID();
    expect(
      (await run({ forwardedProps: { [CHAINE_PROP]: forgee } })).status,
    ).toBe(200);
    expect(chaineDe(recu[0])).toMatch(/^[0-9a-f-]{36}$/);
    expect(chaineDe(recu[0])).not.toBe(forgee);
    expect(await registreDe(forgee)).toEqual([]);
  });

  test("un lien de sous-agent envoyé par le navigateur est retiré (#202)", async () => {
    const { recu, run } = porte(personne);
    expect(
      (
        await run({
          forwardedProps: {
            [SOUS_FIL_PROP]: { parent: "p", appel: "a" },
            garde: 1,
          },
        })
      ).status,
    ).toBe(200);
    const props = recu[0]?.forwardedProps as Record<string, unknown>;
    expect(props[SOUS_FIL_PROP]).toBeUndefined();
    expect(props.garde).toBe(1);
    expect(chaineDe(recu[0])).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("une carte validée, sa reprise et une relance restent dans une chaîne", () => {
  test("le registre filtré ne montre que la demande, de la validation à la relance", async () => {
    // La demande de l'agent : un tour du navigateur, qui ouvre la chaîne.
    const { recu, run } = porte(personne);
    await run();
    const chaine = chaineDe(recu[0]) as string;
    const runId = randomUUID();
    const snapshot = {
      runId,
      threadId: conversation,
      toolCallId: randomUUID(),
      toolName: "envoyer",
      args: { a: "dupont@acme.test" },
      messages: [],
      state: {},
      context: [],
      forwardedProps: { [CHAINE_PROP]: chaine },
    };
    // L'action qui demande une validation, dans le tour : sa demande garde la chaîne.
    const action = await withApprovalContext(snapshot, async () => {
      await store.policy?.recordDecision({
        ownerUserId: personne,
        botId: bot,
        toolRef: "mcp/gmail/send",
        effect: "write",
        scope: "*",
        outcome: { behaviour: "ask", source: "default" } as never,
      });
      return approvalAction({
        actorId: personne,
        botId: bot,
        toolRef: "mcp/gmail/send",
        effect: "write",
        scope: "*",
        args: snapshot.args,
      });
    });
    expect(action.chaine).toBe(chaine);
    const demande = await store.open(action);
    expect((await store.get(personne, demande.id)).action.chaine).toBe(chaine);
    await store.decide(personne, demande.id, "allow_once");

    // Sa reprise : l'action validée, puis le tour qui reprend la conversation.
    const { inputs, runTurn } = coureur();
    await service.resume(personne, demande.id, {
      validate: async (current) => current,
      execute: async () => {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_succeeded",
          targetType: "mcp_tool",
          targetId: `ch-envoyer-${suite}`,
          actorUserId: personne,
          payload: { tool: "envoyer", bot },
        });
        return "Envoyé.";
      },
      continue: async ({ continuation, result, messageId }) => {
        await runTurn({
          ownerUserId: personne,
          routineId: "approval",
          agentId: bot,
          threadId: conversation,
          instruction: "",
          initiator: { kind: "person" },
          continuation: { snapshot: continuation, result, messageId },
          chain: action.chaine,
        });
      },
    });
    expect(chaineDuTour(inputs[0])).toBe(chaine);

    // Une relance depuis le navigateur, qui nomme la demande reprise.
    await run({ forwardedProps: { [REPRISE_PROP]: demande.id } });
    expect(chaineDe(recu[1])).toBe(chaine);

    const lignes = await registreDe(chaine);
    expect(lignes.map((ligne) => ligne.eventType)).toEqual([
      "mcp.call_succeeded", // le premier tour du navigateur
      "approval.evaluated",
      "approval.person_decided",
      "mcp.call_succeeded", // l'action validée
      "mcp.call_succeeded", // le tour de reprise
      "mcp.call_succeeded", // la relance du navigateur
    ]);
    expect(new Set(lignes.map((ligne) => ligne.payload.chaine))).toEqual(
      new Set([chaine]),
    );
  });

  test("une demande d'une autre personne ou d'une autre conversation n'est pas reprise", async () => {
    const chaine = randomUUID();
    const action = await withApprovalContext(
      {
        runId: randomUUID(),
        threadId: conversation,
        toolCallId: randomUUID(),
        toolName: "envoyer",
        args: {},
        messages: [],
        state: {},
        context: [],
        forwardedProps: { [CHAINE_PROP]: chaine },
      },
      async () =>
        approvalAction({
          actorId: personne,
          botId: bot,
          toolRef: "mcp/gmail/send",
          effect: "write",
          scope: "*",
          args: { n: 2 },
        }),
    );
    const demande = await store.open(action);

    const intrus = porte(autre);
    await intrus.run({ forwardedProps: { [REPRISE_PROP]: demande.id } });
    expect(chaineDe(intrus.recu[0])).not.toBe(chaine);

    const ailleurs = porte(personne);
    await ailleurs.run({
      threadId: `ch-ailleurs-${suite}`,
      forwardedProps: { [REPRISE_PROP]: demande.id },
    });
    expect(chaineDe(ailleurs.recu[0])).not.toBe(chaine);

    // Ni la carte d'une autre personne : la même vérification sur `person.decision`, gardée comme
    // `createDecisionWaits(...).opened` la garde.
    await database.insert(workItems).values({
      kind: DECISION_KIND,
      key: `${conversation}:carte-1`,
      payload: {
        actorId: personne,
        botId: bot,
        threadId: conversation,
        channelId: `ch-canal-${suite}`,
        runId: randomUUID(),
        toolCallId: "carte-1",
        toolName: "askApproval",
        title: "OK ?",
        chaine,
      } satisfies DecisionPayload,
    });
    const carte = {
      messages: [
        {
          id: "a",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "carte-1",
              type: "function",
              function: { name: "askApproval", arguments: "{}" },
            },
          ],
        },
        { id: "t", role: "tool", toolCallId: "carte-1", content: "oui" },
      ],
    };
    await intrus.run(carte);
    expect(chaineDe(intrus.recu[1])).not.toBe(chaine);
    const elle = porte(personne);
    await elle.run(carte);
    expect(chaineDe(elle.recu[0])).toBe(chaine);
  });
});

describe("un relais reste dans la chaîne de la demande", () => {
  test("la livraison et le retour de la réponse la portent", async () => {
    const chaine = randomUUID();
    const queue = createWorkQueue(database);
    const work: HandoffWork = {
      fromBotId: bot,
      toBotId: `ch-bot-2-${suite}`,
      actorId: personne,
      threadId: conversation,
      runId: randomUUID(),
      depth: 1,
      task: "Trouver la date.",
      chaine,
    };
    await queue.offer({
      kind: HANDOFF_KIND,
      key: `ch-hop-${suite}`,
      payload: work as unknown as Record<string, unknown>,
    });
    const livres: HandoffWork[] = [];
    const runner = createHandoffRunner({
      ecart: async () => null,
      queue,
      owner: `ch-replica-${suite}`,
      sign: () => "signee",
      auditStore,
      delivery: {
        deliver: async ({ work: livre }) => {
          livres.push(livre);
          return { answer: "Le 3 mars." };
        },
      },
    });
    await runner.sweep();
    await runner.sweep();
    expect(livres.map((livre) => livre.chaine)).toEqual([chaine, chaine]);
    const lignes = await registreDe(chaine);
    expect(lignes.map((ligne) => ligne.eventType)).toContain(
      "agent.handoff_delivered",
    );
  });
});

describe("un relais mis en file sans chaîne", () => {
  test("en reçoit une avant d'être signé : l'assertion, le tour et le registre portent la même", async () => {
    const queue = createWorkQueue(database);
    const sansChaine: HandoffWork = {
      fromBotId: bot,
      toBotId: `ch-bot-ancien-${suite}`,
      actorId: personne,
      threadId: conversation,
      runId: randomUUID(),
      depth: 1,
      task: "Trouver la date.",
    };
    await queue.offer({
      kind: HANDOFF_KIND,
      key: `ch-hop-ancien-${suite}`,
      payload: sansChaine as unknown as Record<string, unknown>,
    });
    const signes: (string | undefined)[] = [];
    const livres: (string | undefined)[] = [];
    await createHandoffRunner({
      ecart: async () => null,
      queue,
      owner: `ch-replica-ancien-${suite}`,
      sign: (work) => {
        signes.push(work.chaine);
        return "signee";
      },
      auditStore,
      delivery: {
        deliver: async ({ work }) => {
          livres.push(work.chaine);
          return { answer: null };
        },
      },
    }).sweep();
    const chaine = signes[0] ?? "";
    expect(chaine).toMatch(/^[0-9a-f-]{36}$/);
    expect(livres).toEqual([chaine]);
    expect((await registreDe(chaine)).map((ligne) => ligne.eventType)).toEqual([
      "agent.handoff_delivered",
    ]);
  });
});

describe("un suivi programmé pendant une demande ouvre sa propre chaîne", () => {
  test("la programmation est dans la chaîne de la demande, le tour du suivi dans une autre", async () => {
    const chaine = randomUUID();
    const hier = new Date(Date.now() - 24 * 60 * 60_000);
    const wakeUps = createWakeUpStore(database, {
      auditStore,
      now: () => hier,
    });
    await avecChaine(chaine, () =>
      wakeUps.schedule({
        ownerUserId: personne,
        agentId: bot,
        reason: "Relancer M. Dupont.",
        dueAt: new Date(hier.getTime() + 5 * 60_000),
      }),
    );
    const { inputs, runTurn } = coureur();
    const runner = createWakeUpRunner({
      queue: createWorkQueue(database),
      store: wakeUps,
      owner: `ch-reveil-${suite}`,
      actorFor: async (id) => ({ id, role: "user" }) as never,
      channels: {
        get: async () => null,
        direct: async () =>
          ({ id: `ch-canal-${suite}`, threadId: conversation }) as never,
        recordActivity: async () => undefined,
      },
      runTurn,
      // Escouade (#663) : personne n'est écartée ici.
      ecart: async () => null,
    });
    expect((await runner.sweep()).ran).toHaveLength(1);
    const duSuivi = chaineDuTour(inputs[0]) ?? "";
    expect(duSuivi).toMatch(/^[0-9a-f-]{36}$/);
    expect(duSuivi).not.toBe(chaine);
    expect((await registreDe(chaine)).map((ligne) => ligne.eventType)).toEqual([
      "bot.follow_up_scheduled",
    ]);
    expect(
      (await registreDe(duSuivi)).map((ligne) => ligne.eventType),
    ).toContain("mcp.call_succeeded");
  });
});

describe("le filtre du registre", () => {
  test("une valeur qui n'est pas une chaîne ne trouve rien, plutôt que tout", async () => {
    const { events } = await reader.list({ limit: 5, chaine: "n'importe" });
    expect(events).toEqual([]);
  });

  test("les entrées gardées avec un relais d'une autre demande n'y sont pas", async () => {
    const une = randomUUID();
    const autreChaine = randomUUID();
    for (const chaine of [une, autreChaine])
      await avecChaine(chaine, () =>
        recordAuditEvent(auditStore, {
          eventType: "agent.handoff_offered",
          targetType: "agent",
          targetId: `ch-cible-${suite}`,
          actorUserId: personne,
          payload: { bot },
        }),
      );
    const lignes = await registreDe(une);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.payload.chaine).toBe(une);
    const [ligne] = await database
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, `ch-cible-${suite}`),
          sql`${auditEvents.payload} ->> 'chaine' = ${autreChaine}`,
        ),
      );
    expect(ligne).toBeDefined();
  });
});

/**
 * Un contexte de télémétrie produit tel qu'un déploiement qui l'exporterait le pose. Le fork n'en
 * pose aucun, mais `productRunForwardedProps` le garde à côté des autres clés : c'est ce qui doit
 * laisser passer la chaîne, s'il en posait un un jour.
 */
const CONTEXTE: ProductRunContext = {
  schema_version: 1,
  app_id: "openbot",
  deployment_id: "deployment",
  user_id: "pseudonyme",
  root_task_id: "tache",
  run_id: "run",
  attempt_id: "tentative",
  attempt: 1,
  trigger: "human",
  surface: "web",
  environment: "test",
  purpose: "ordinary",
};

const telemetrieActive = () =>
  createProductTelemetry({
    privacyKey: "synthetic-key",
    deploymentId: "deployment",
    env: { OPENBOT_PRODUCT_TELEMETRY: "1" },
    send: async () => undefined,
  });

describe("le registre filtré par chaîne montre consultations, relais, actions et validations", () => {
  for (const mode of ["coupée", "active"] as const)
    test(`télémétrie produit ${mode}`, async () => {
      const telemetrie = mode === "active" ? await telemetrieActive() : null;
      // Le run du navigateur, et ce que le crochet de télémétrie du runtime en fait.
      const { recu, run } = porte(
        personne,
        telemetrie
          ? async (requete) => {
              const parLeFork =
                (await prepareProductRequest(
                  telemetrie,
                  async () => ({ id: personne, role: "user" }) as never,
                  requete,
                )) ?? requete;
              const corps = (await parLeFork.json()) as Record<string, unknown>;
              return new Request(parLeFork.url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  ...corps,
                  forwardedProps: productRunForwardedProps(
                    corps.forwardedProps,
                    CONTEXTE,
                  ),
                }),
              });
            }
          : undefined,
      );
      await run();
      const recuDuRun = recu[0];
      const chaine = chaineDe(recuDuRun) as string;
      expect(chaine).toMatch(/^[0-9a-f-]{36}$/);
      if (telemetrie)
        expect(recuDuRun?.forwardedProps).toMatchObject({
          openbotTelemetry: CONTEXTE,
        });
      // L'appel d'outil en cours dans ce run, tel que le collègue IA intégré l'exécute.
      const appel = {
        runId: String(recuDuRun?.runId),
        threadId: conversation,
        toolCallId: randomUUID(),
        toolName: "run_subagent",
        args: {},
        messages: [],
        state: {},
        context: [],
        forwardedProps: recuDuRun?.forwardedProps,
      };

      // Une consultation : le tour du sous-agent écrit son entrée, passé par la frontière produit.
      const consultation = `ch-consultation-${mode}-${suite}`;
      const { inputs, tour } = coureur({
        cible: consultation,
        ...(telemetrie
          ? {
              prepareRunInput: async (input, turn) => {
                const parLeFork = await productHeadlessBoundary(telemetrie)(
                  input,
                  turn,
                );
                return {
                  ...parLeFork,
                  forwardedProps: productRunForwardedProps(
                    parLeFork.forwardedProps,
                    CONTEXTE,
                  ),
                };
              },
            }
          : {}),
      });
      const subagents = createSubagents({
        turn: tour,
        buildAgentFor: async () => new Silencieux(),
        withdrawApprovals: async () => undefined,
        // Escouade (#663) : personne n'est écartée ici.
        ecart: async () => null,
      });
      const outil = subagents.toolForRun({
        actorId: personne,
        botId: bot,
        threadId: conversation,
        initiator: { kind: "person" },
      });
      await withApprovalContext(appel, async () =>
        outil.execute?.(
          { task: "Lire le dossier.", answer: "Un résumé." },
          {
            toolCallId: appel.toolCallId,
            signal: new AbortController().signal,
          },
        ),
      );
      if (telemetrie)
        expect(inputs[0]?.forwardedProps).toMatchObject({
          openbotTelemetry: CONTEXTE,
        });

      // Une validation, demandée dans le run, puis la décision de la personne.
      const action = await withApprovalContext(appel, async () => {
        await store.policy?.recordDecision({
          ownerUserId: personne,
          botId: bot,
          toolRef: "mcp/gmail/send",
          effect: "write",
          scope: "*",
          outcome: { behaviour: "ask", source: "default" } as never,
        });
        return approvalAction({
          actorId: personne,
          botId: bot,
          toolRef: "mcp/gmail/send",
          effect: "write",
          scope: "*",
          args: { mode },
        });
      });
      const demande = await store.open(action);
      await store.decide(personne, demande.id, "allow_once");

      // Un relais, livré par le coureur de relais réel.
      const queue = createWorkQueue(database);
      const work: HandoffWork = {
        fromBotId: bot,
        toBotId: `ch-bot-relais-${mode}-${suite}`,
        actorId: personne,
        threadId: conversation,
        runId: randomUUID(),
        depth: 1,
        task: "Trouver la date.",
        chaine,
      };
      await queue.offer({
        kind: HANDOFF_KIND,
        key: `ch-hop-${mode}-${suite}`,
        payload: work as unknown as Record<string, unknown>,
      });
      await createHandoffRunner({
        ecart: async () => null,
        queue,
        owner: `ch-replica-${mode}-${suite}`,
        sign: () => "signee",
        auditStore,
        delivery: { deliver: async () => ({ answer: null }) },
      }).sweep();

      const lignes = await registreDe(chaine);
      const vues = lignes.map(
        (ligne) => `${ligne.eventType} ${ligne.targetId}`,
      );
      expect(vues).toContain(`mcp.call_succeeded ch-lire-${suite}`); // l'action du run
      expect(vues).toContain(`mcp.call_succeeded ${consultation}`); // la consultation
      expect(vues).toContain(`approval.evaluated mcp/gmail/send`);
      expect(vues).toContain(`approval.person_decided ${demande.id}`);
      expect(vues).toContain(
        `agent.handoff_delivered ch-bot-relais-${mode}-${suite}`,
      );
      expect(new Set(lignes.map((ligne) => ligne.payload.chaine))).toEqual(
        new Set([chaine]),
      );
    });
});

/** Une demande de validation ouverte dans un appel d'outil sous cette chaîne (#155). */
function demandeSous(chaine: string, args: Record<string, unknown>) {
  return withApprovalContext(
    {
      runId: randomUUID(),
      threadId: conversation,
      toolCallId: randomUUID(),
      toolName: "envoyer",
      args,
      messages: [],
      state: {},
      context: [],
      forwardedProps: { [CHAINE_PROP]: chaine },
    },
    async () =>
      approvalAction({
        actorId: personne,
        botId: bot,
        toolRef: "mcp/gmail/send",
        effect: "write",
        scope: "*",
        args,
      }),
  );
}

describe("un refus et un retrait restent dans la chaîne de la demande (#155)", () => {
  test("l'action refusée par la personne et sa décision portent la chaîne", async () => {
    const chaine = randomUUID();
    const action = await demandeSous(chaine, { refus: suite });
    const cibleRefusee = `ch-refusee-${suite}`;
    const demande = await store.open({
      ...action,
      declined: {
        eventType: "mcp.call_rejected",
        targetType: "mcp_tool",
        targetId: cibleRefusee,
        actorUserId: personne,
        payload: { tool: "envoyer", bot },
      },
    });
    await store.decide(personne, demande.id, "deny");
    const vues = (await registreDe(chaine)).map(
      (ligne) => `${ligne.eventType} ${ligne.targetId}`,
    );
    // Écrites dans la même transaction : leur ordre dans le registre n'est pas garanti.
    expect(vues.sort()).toEqual([
      `approval.person_decided ${demande.id}`,
      `mcp.call_rejected ${cibleRefusee}`,
    ]);
  });

  test("un retrait de validation porte la chaîne", async () => {
    const chaine = randomUUID();
    const action = await demandeSous(chaine, { retrait: suite });
    const demande = await store.open(action);
    const retirees = await store.policy?.withdrawPending(
      personne,
      "La conversation a été supprimée.",
      (candidate) => candidate.actionDigest === action.actionDigest,
      { resume: false },
    );
    expect(retirees).toEqual([demande.id]);
    const vues = (await registreDe(chaine)).map(
      (ligne) => `${ligne.eventType} ${ligne.targetId}`,
    );
    expect(vues).toEqual([`approval.withdrawn ${demande.id}`]);
  });
});

describe("une suggestion, contrôles installés (#155)", () => {
  test("n'a plus d'escouadeChaine ni de demande de reprise", async () => {
    const recu: Record<string, unknown>[] = [];
    const app = new Hono<{ Variables: AppVariables }>();
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: personne,
        email: `${personne}@acme.test`,
        role: "user",
      } as never);
      await next();
    };
    app.use("/api/*", createEnterpriseGate(requireUser));
    app.route(
      "/",
      new Hono().basePath("/api/copilotkit").all("*", async (context) => {
        recu.push((await context.req.raw.json()) as Record<string, unknown>);
        return context.json({ ok: true });
      }),
    );
    const reponse = await app.request(`/api/copilotkit/agent/${bot}/suggest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: conversation,
        runId: randomUUID(),
        messages: [],
        forwardedProps: {
          [CHAINE_PROP]: randomUUID(),
          [REPRISE_PROP]: "x",
          garde: 1,
        },
      }),
    });
    expect(reponse.status).toBe(200);
    expect(recu[0]?.forwardedProps).toEqual({ garde: 1 });
  });

  test("n'a plus de lien de sous-agent, même seul (#202)", async () => {
    const recu: Record<string, unknown>[] = [];
    const app = new Hono<{ Variables: AppVariables }>();
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: personne,
        email: `${personne}@acme.test`,
        role: "user",
      } as never);
      await next();
    };
    app.use("/api/*", createEnterpriseGate(requireUser));
    app.route(
      "/",
      new Hono().basePath("/api/copilotkit").all("*", async (context) => {
        recu.push((await context.req.raw.json()) as Record<string, unknown>);
        return context.json({ ok: true });
      }),
    );
    const reponse = await app.request(`/api/copilotkit/agent/${bot}/suggest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: conversation,
        runId: randomUUID(),
        messages: [],
        forwardedProps: {
          [SOUS_FIL_PROP]: { parent: "p", appel: "a" },
          garde: 1,
        },
      }),
    });
    expect(reponse.status).toBe(200);
    expect(recu[0]?.forwardedProps).toEqual({ garde: 1 });
  });
});
