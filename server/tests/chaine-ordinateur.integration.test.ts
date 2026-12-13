// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { EMPTY, Observable } from "rxjs";
import {
  type EnterpriseControls,
  installEnterpriseControls,
} from "../src/admin/controls";
import { createEnterpriseGate } from "../src/admin/gate";
import { fixSettings } from "../src/admin/settings-store";
import {
  CHAINE_PROP,
  CONVERSATION_HEADER,
  installerChainesDesRuns,
  installerLecteurDeReprise,
  RUN_HEADER,
} from "../src/agents/chaine";
import {
  CHAINE_RUN_KIND,
  createChainesDesRuns,
} from "../src/agents/chaine-des-runs";
import { createHandoffDesk, HANDOFF_KIND } from "../src/agents/handoff";
import {
  createHandoffRunner,
  type HandoffWork,
} from "../src/agents/handoff-runner";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { lireChaineDeReprise } from "../src/approvals/chaine-reprise";
import {
  createDecisionWaits,
  DECISION_KIND,
  watchDecisionWaits,
} from "../src/approvals/decision-waits";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { type ApprovalAction, approvalAction } from "../src/approvals/types";
import {
  createAuditReader,
  createAuditStore,
  recordAuditEvent,
} from "../src/audit";
import { startRetentionSweeps } from "../src/audit-retention";
import type { AppVariables } from "../src/auth/guards";
import { createComputerRoutes } from "../src/computer/routes";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  approvalRequests,
  auditEvents,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import {
  demandesRetirees,
  demandesTranchees,
  reprisesEnFile,
} from "./support/reprises-en-file";

/**
 * Escouade (#155) : les maillons de la chaîne que la PR 136 laissait hors chaîne ou sans test.
 * Une action d'ordinateur du navigateur et sa reprise, une lecture envoyée tout droit au poste, le
 * `model.refused` d'un collègue distant, `message_bot`, et la relance après une carte passée par
 * `watchDecisionWaits`. Contre une vraie PostgreSQL.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const personne = `co-personne-${suite}`;
const autre = `co-autre-${suite}`;
const integre = `co-bot-${suite}`;
const distant = `co-distant-${suite}`;
const cible = `co-cible-${suite}`;
const conversation = `co-conversation-${suite}`;
const canal = `co-canal-${suite}`;
const auditStore = createAuditStore(database);
const reader = createAuditReader(database);
const store = createApprovalStore(database);
const chainesDesRuns = createChainesDesRuns(database);
let controls: EnterpriseControls;

beforeAll(async () => {
  await database.insert(users).values([
    { id: personne, email: `${personne}@acme.test`, name: "Agente" },
    { id: autre, email: `${autre}@acme.test`, name: "Autre" },
  ]);
  await database.insert(agents).values([
    { id: integre, name: "Intégré", type: "built_in", configuration: {} },
    { id: cible, name: "Cible", type: "built_in", configuration: {} },
    {
      id: distant,
      name: "Distant",
      type: "remote_ag_ui",
      configuration: { endpoint: "http://distant.test:4000" },
    },
  ]);
  await database.insert(agentProfiles).values(
    [
      [integre, "Intégré"],
      [cible, "Cible"],
    ].map(([agentId, name]) => ({
      agentId: agentId as string,
      name: name as string,
      title: "",
      roleDescription: "",
      avatarSeed: agentId as string,
      visibility: "public" as const,
    })),
  );
  await database
    .insert(channels)
    .values({ id: canal, name: canal, description: "" });
  await database
    .insert(channelThreads)
    .values({ userId: personne, channelId: canal, threadId: conversation });
  controls = await installEnterpriseControls({
    database,
    databaseUrl: testDatabaseUrl(),
    auditStore,
    builtInModel: "openai/gpt-test",
    env: {},
  });
  installerLecteurDeReprise(lireChaineDeReprise(database));
  installerChainesDesRuns(chainesDesRuns);
});

afterAll(async () => {
  fixSettings({});
  installerLecteurDeReprise(undefined);
  installerChainesDesRuns(undefined);
  await controls?.stop();
  await database
    .delete(workItems)
    .where(sql`${workItems.payload}->>'actorId' in (${personne}, ${autre})`);
  await database
    .delete(workItems)
    .where(
      and(eq(workItems.kind, DECISION_KIND), like(workItems.key, `%${suite}%`)),
    );
  /*
   * Escouade (#371) : la décision du fichier met en file une reprise (`approval.resume`), sous la clé
   * de la demande et au nom de la personne (`payload.ownerUserId`). Ni l'`actorId` ni le `suite` de
   * la clé ne la trouvaient : elle restait dans la file sans sa demande, et la boucle de reprise d'une
   * autre suite la prenait avant les siennes (`tasks.integration.test.ts`). Relue par les demandes du
   * fichier, avant que leur suppression ne les emporte (#327).
   */
  const tranchees = await demandesTranchees(database, [personne, autre]);
  // Un retrait met aussi une reprise en file, sans décision (#355) : le fichier n'en fait aucun.
  const retirees = await demandesRetirees(database, [personne, autre]);
  const enFile = await reprisesEnFile(database, tranchees);
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(sql<string>`${workItems.payload} ->> 'ownerUserId'`, [
          personne,
          autre,
        ]),
      ),
    );
  const laissees = await reprisesEnFile(database, tranchees);
  await database
    .delete(approvalRequests)
    .where(inArray(approvalRequests.ownerUserId, [personne, autre]));
  await database.delete(channels).where(eq(channels.id, canal));
  await database
    .delete(agentProfiles)
    .where(like(agentProfiles.agentId, `co-%${suite}%`));
  await database.delete(agents).where(like(agents.id, `co-%${suite}%`));
  await database.delete(users).where(like(users.id, `co-%${suite}%`));
  await database.$client.end({ timeout: 5 });
  // La décision du fichier a mis sa reprise en file (la vérification porte donc sur quelque chose),
  // et aucune n'y reste.
  expect(tranchees).not.toEqual([]);
  expect(retirees).toEqual([]);
  expect(enFile).toEqual(tranchees);
  expect(laissees).toEqual([]);
});

/** Les entrées du registre sous cette chaîne, de la plus ancienne à la plus récente. */
async function registreDe(chaine: string) {
  const { events } = await reader.list({ limit: 100, chaine });
  return events.reverse();
}

const commePersonne =
  (personneId: string): MiddlewareHandler<{ Variables: AppVariables }> =>
  async (context, next) => {
    context.set("actor", {
      id: personneId,
      email: `${personneId}@acme.test`,
      role: "user",
    } as never);
    await next();
  };

/** La porte du navigateur, contrôles installés, devant un runtime qui écrit un appel d'outil. */
function porte(
  agentId: string,
  reponse: () => Response = () => Response.json({ ran: true }),
  personneId = personne,
) {
  const recu: Record<string, unknown>[] = [];
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("/api/*", createEnterpriseGate(commePersonne(personneId)));
  app.route(
    "/",
    new Hono().basePath("/api/copilotkit").all("*", async (context) => {
      const corps = (await context.req.raw.json()) as Record<string, unknown>;
      recu.push(corps);
      await withApprovalContext(
        {
          runId: String(corps.runId),
          threadId: String(corps.threadId),
          toolCallId: "appel",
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
            targetId: `co-lire-${suite}`,
            actorUserId: personneId,
            payload: { tool: "lire", bot: agentId },
          }),
      );
      return reponse();
    }),
  );
  const appeler =
    (action: "run" | "connect") =>
    (corps: Record<string, unknown> = {}) =>
      app.request(`/api/copilotkit/agent/${agentId}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId: conversation,
          runId: randomUUID(),
          messages: [{ id: "m", role: "user", content: "Bonjour" }],
          ...corps,
        }),
      });
  return { recu, run: appeler("run"), connect: appeler("connect") };
}

const chaineDe = (corps: Record<string, unknown> | undefined) =>
  (corps?.forwardedProps as Record<string, string> | undefined)?.[CHAINE_PROP];

/** La ligne `chaine.run` de ce run, finie il y a deux jours : au-delà de la rétention. */
async function vieillir(runId: string) {
  await database
    .update(workItems)
    .set({ finishedAt: new Date(Date.now() - 2 * 24 * 60 * 60_000) })
    .where(
      and(
        eq(workItems.kind, CHAINE_RUN_KIND),
        eq(workItems.key, `${conversation}:${runId}`),
      ),
    );
}

/** Le poste, réduit à ce que les routes de lecture demandent : l'entrée qu'écrit `govern`. */
function routesDuPoste(cibleDuPoste: string) {
  const ecrire = async () => {
    await recordAuditEvent(auditStore, {
      eventType: "computer.action_allowed",
      targetType: "computer",
      targetId: cibleDuPoste,
      actorUserId: personne,
      payload: { intent: "read", bot: integre },
    });
  };
  const gateway = {
    seatFor: async (botId: string, actorId: string) => ({ botId, actorId }),
    snapshot: async () => {
      await ecrire();
      return { elements: [] };
    },
    read: async () => {
      await ecrire();
      return { text: "La page." };
    },
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/computers",
    createComputerRoutes(
      gateway as never,
      {} as never,
      commePersonne(personne),
      async () => true,
    ),
  );
  return app;
}

const nommer = (runId: string) => ({
  [CONVERSATION_HEADER]: encodeURIComponent(conversation),
  [RUN_HEADER]: encodeURIComponent(runId),
});

class Silencieux extends AbstractAgent {
  run() {
    return EMPTY;
  }
}

/** Ce que l'app poste à `/api/approvals/computer/:botId` pour un clic du run `runId`. */
function clicDuRun(
  runId: string,
  forwardedProps: Record<string, unknown> = {},
) {
  const toolCallId = randomUUID();
  const args = { ref: "e1", snapshotId: 1 };
  return {
    runId,
    threadId: conversation,
    toolCallId,
    toolName: "computer_click",
    args,
    messages: [
      { id: "u", role: "user", content: "Clique." },
      {
        id: "a",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: "computer_click",
              arguments: JSON.stringify(args),
            },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps,
  };
}

/**
 * Le service des validations, avec une porte d'ordinateur qui fait ce que la vraie fait : l'avis
 * des règles, la demande de validation (`approvalAction`), dans le contexte posé par
 * `frontendAction`.
 */
function serviceDOrdinateur() {
  const actions: ApprovalAction[] = [];
  const service = createApprovalService(
    store,
    undefined,
    async (owner, botId) => {
      await store.policy?.recordDecision({
        ownerUserId: owner,
        botId,
        toolRef: "computer/computer_click",
        effect: "write",
        scope: "*",
        outcome: { behaviour: "ask", source: "default" } as never,
      });
      actions.push(
        approvalAction({
          actorId: owner,
          botId,
          toolRef: "computer/computer_click",
          effect: "write",
          scope: "*",
          args: { ref: "e1", snapshotId: 1, n: actions.length, suite },
        }),
      );
      return "attend";
    },
  );
  return { actions, service };
}

describe("une action d'ordinateur du navigateur reste dans la chaîne de son run", () => {
  test("la demande, la décision et la reprise portent la chaîne du run ; le registre n'en montre qu'une", async () => {
    const { recu, run } = porte(integre);
    const runId = randomUUID();
    await run({ runId });
    const chaine = chaineDe(recu[0]) as string;
    expect(chaine).toMatch(/^[0-9a-f-]{36}$/);

    // Une chaîne écrite par le navigateur dans le corps posté est ignorée.
    const forgee = randomUUID();
    const { actions, service } = serviceDOrdinateur();
    await service.frontendAction(
      personne,
      integre,
      clicDuRun(runId, { [CHAINE_PROP]: forgee }),
    );
    const action = actions[0] as ApprovalAction;
    expect(action.chaine).toBe(chaine);
    const demande = await store.open(action);
    expect((await store.get(personne, demande.id)).action.chaine).toBe(chaine);
    await store.decide(personne, demande.id, "allow_once");

    // La reprise après la décision : le coureur de resume-sweep, avec la chaîne de la demande.
    const inputs: RunAgentInput[] = [];
    const runTurn = createTurnRunner({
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
                toolCallId: "reprise",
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
                  targetId: `co-reprise-${suite}`,
                  actorUserId: personne,
                  payload: { tool: "repondre", bot: integre },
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
      buildAgentFor: async () => new Silencieux(),
    });
    const lue = await store.get(personne, demande.id);
    await runTurn({
      ownerUserId: personne,
      routineId: "approval",
      agentId: integre,
      threadId: conversation,
      instruction: "",
      initiator: { kind: "person" },
      continuation: {
        snapshot: lue.action.continuation as never,
        result: { content: "ok" },
        messageId: `approval:${suite}`,
      },
      ...(lue.action.chaine ? { chain: lue.action.chaine } : {}),
    });
    expect(
      (inputs[0]?.forwardedProps as Record<string, string> | undefined)?.[
        CHAINE_PROP
      ],
    ).toBe(chaine);

    const lignes = await registreDe(chaine);
    expect(
      lignes.map((ligne) => `${ligne.eventType} ${ligne.targetId}`),
    ).toEqual([
      `mcp.call_succeeded co-lire-${suite}`, // le run du navigateur
      "approval.evaluated computer/computer_click",
      `approval.person_decided ${demande.id}`,
      `mcp.call_succeeded co-reprise-${suite}`, // la reprise
    ]);
    expect(new Set(lignes.map((ligne) => ligne.payload.chaine))).toEqual(
      new Set([chaine]),
    );
    expect(await registreDe(forgee)).toEqual([]);
  });

  test("sans run connu, une chaîne écrite par le navigateur n'est pas lue", async () => {
    const forgee = randomUUID();
    const { actions, service } = serviceDOrdinateur();
    await service.frontendAction(
      personne,
      integre,
      clicDuRun(randomUUID(), { [CHAINE_PROP]: forgee }),
    );
    expect(actions).toHaveLength(1);
    const action = actions[0] as ApprovalAction;
    expect(action.chaine).not.toBe(forgee);
    expect(Object.hasOwn(action, "chaine")).toBe(false);
  });

  test("le run d'une autre personne ne donne pas sa chaîne", async () => {
    const { recu, run } = porte(integre);
    const runId = randomUUID();
    await run({ runId });
    const chaine = chaineDe(recu[0]) as string;
    const { actions, service } = serviceDOrdinateur();
    await service.frontendAction(autre, integre, clicDuRun(runId));
    expect(actions).toHaveLength(1);
    expect(actions[0]?.chaine).not.toBe(chaine);
    // La ligne gardée pour ce run reste celle de la personne qui l'a lancé.
    expect(
      await chainesDesRuns.lire({
        personneId: personne,
        threadId: conversation,
        runId,
        agentId: integre,
      }),
    ).toBe(chaine);
  });

  test("une lecture envoyée tout droit au poste écrit son entrée sous la chaîne du run", async () => {
    const { recu, run } = porte(integre);
    const runId = randomUUID();
    await run({ runId });
    const chaine = chaineDe(recu[0]) as string;
    // Le poste, réduit à ce que la route de l'instantané demande : l'entrée qu'écrit `govern`.
    const gateway = {
      seatFor: async (botId: string, actorId: string) => ({ botId, actorId }),
      snapshot: async () => {
        await recordAuditEvent(auditStore, {
          eventType: "computer.action_allowed",
          targetType: "computer",
          targetId: `co-poste-${suite}`,
          actorUserId: personne,
          payload: { intent: "read", bot: integre },
        });
        return { elements: [] };
      },
    };
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/computers",
      createComputerRoutes(
        gateway as never,
        {} as never,
        commePersonne(personne),
        async () => true,
      ),
    );
    const lire = (entetes: Record<string, string>) =>
      app.request(`/api/computers/${integre}/snapshot`, {
        method: "POST",
        headers: entetes,
      });
    expect(
      (
        await lire({
          [CONVERSATION_HEADER]: encodeURIComponent(conversation),
          [RUN_HEADER]: encodeURIComponent(runId),
        })
      ).status,
    ).toBe(200);
    // Sans run nommé, la lecture s'écrit hors chaîne.
    expect((await lire({})).status).toBe(200);
    const lignes = await registreDe(chaine);
    expect(
      lignes.map((ligne) => `${ligne.eventType} ${ligne.targetId}`),
    ).toEqual([
      `mcp.call_succeeded co-lire-${suite}`,
      `computer.action_allowed co-poste-${suite}`,
    ]);
    const toutes = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(eq(auditEvents.targetId, `co-poste-${suite}`));
    expect(toutes).toHaveLength(2);
    expect(
      toutes.filter((ligne) => ligne.payload.chaine === undefined),
    ).toHaveLength(1);
  });

  test("les chaînes des runs sont balayées après leur rétention", async () => {
    const runId = `co-vieux-${suite}`;
    const run = {
      personneId: personne,
      threadId: conversation,
      runId,
      agentId: integre,
    };
    await chainesDesRuns.garder({ ...run, chaine: randomUUID() });
    await vieillir(runId);
    expect(await chainesDesRuns.purger()).toBeGreaterThanOrEqual(1);
    expect(await chainesDesRuns.lire(run)).not.toBeDefined();
  });

  test("le balayage horaire retire les vieilles chaînes, registre sans rétention", async () => {
    const runId = `co-balaye-${suite}`;
    const run = {
      personneId: personne,
      threadId: conversation,
      runId,
      agentId: integre,
    };
    await chainesDesRuns.garder({ ...run, chaine: randomUUID() });
    await vieillir(runId);
    const balayage = startRetentionSweeps(
      testDatabaseUrl(),
      undefined,
      undefined,
      {
        chainesDesRuns,
        firstRunMs: 10,
        intervalMs: 60_000,
      },
    );
    try {
      let restante: string | undefined = "en attente";
      for (let i = 0; i < 100 && restante; i++) {
        await Bun.sleep(20);
        restante = await chainesDesRuns.lire(run);
      }
      expect(restante).not.toBeDefined();
    } finally {
      balayage.stop();
    }
  });

  test("un run renvoyé ne remplace pas la ligne, ni celui d'une autre personne", async () => {
    const runId = randomUUID();
    const { recu, run } = porte(integre);
    await run({ runId });
    const chaine = chaineDe(recu[0]) as string;
    // Une autre personne passe la porte avec le même run, dans la même conversation.
    const intrus = porte(integre, undefined, autre);
    await intrus.run({ runId });
    expect(chaineDe(intrus.recu[0])).not.toBe(chaine);
    const pourElle = {
      personneId: personne,
      threadId: conversation,
      runId,
      agentId: integre,
    };
    expect(await chainesDesRuns.lire(pourElle)).toBe(chaine);
    expect(
      await chainesDesRuns.lire({ ...pourElle, personneId: autre }),
    ).not.toBeDefined();
    // La même personne renvoie le run : la ligne et sa date de purge restent.
    const [avant] = await database
      .select({ finishedAt: workItems.finishedAt })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, CHAINE_RUN_KIND),
          eq(workItems.key, `${conversation}:${runId}`),
        ),
      );
    await run({ runId });
    const [apres] = await database
      .select({ finishedAt: workItems.finishedAt })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, CHAINE_RUN_KIND),
          eq(workItems.key, `${conversation}:${runId}`),
        ),
      );
    expect(avant?.finishedAt).toBeInstanceOf(Date);
    expect(apres?.finishedAt?.getTime()).toBe(
      avant?.finishedAt?.getTime() as number,
    );
    // Renvoyé avec un message de la personne en dernier, le run reçoit une chaîne neuve ; la ligne
    // garde l'ancienne (voir `chaine-des-runs.ts`).
    expect(chaineDe(recu[1])).toMatch(/^[0-9a-f-]{36}$/);
    expect(chaineDe(recu[1])).not.toBe(chaine);
    expect(await chainesDesRuns.lire(pourElle)).toBe(chaine);
  });

  test("un run refusé par le runtime n'écrit pas de chaîne", async () => {
    const inconnu = `co-inconnu-${suite}`;
    const { run } = porte(inconnu, () =>
      Response.json({ error: "There is no such Bot." }, { status: 404 }),
    );
    const fil = `co-fil-${suite}`;
    const statuts = new Set<number>();
    for (let i = 0; i < 5; i++)
      statuts.add((await run({ threadId: fil, runId: randomUUID() })).status);
    expect([...statuts]).toEqual([404]);
    const lignes = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, CHAINE_RUN_KIND),
          like(workItems.key, `${fil}:%`),
        ),
      );
    expect(lignes).toEqual([]);
  });
});

describe("un collègue distant hors de la liste des modèles", () => {
  test("model.refused porte la chaîne de son run", async () => {
    fixSettings({
      modelAllowlist: { enabled: true, models: ["openai/gpt-test"] },
    });
    await controls.refresh();
    try {
      const { recu, run } = porte(
        distant,
        () =>
          new Response('data: {"type":"RAW","model":"autre/modele"}\n\n', {
            headers: { "content-type": "text/event-stream" },
          }),
      );
      await (await run()).text();
      const chaine = chaineDe(recu[0]) as string;
      let refus: { payload: Record<string, unknown> } | undefined;
      for (let i = 0; i < 40 && !refus; i++) {
        [refus] = await database
          .select({ payload: auditEvents.payload })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.eventType, "model.refused"),
              eq(auditEvents.targetId, distant),
            ),
          );
        if (!refus) await Bun.sleep(50);
      }
      expect(refus?.payload.chaine).toBe(chaine);
      expect(
        (await registreDe(chaine)).map((ligne) => ligne.eventType),
      ).toEqual(["mcp.call_succeeded", "model.refused"]);
    } finally {
      fixSettings({});
      await controls.refresh();
    }
  });

  test("un collègue intégré refusé avant le run : model.refused porte la chaîne posée", async () => {
    fixSettings({
      modelAllowlist: { enabled: true, models: ["autre/modele"] },
    });
    await controls.refresh();
    try {
      const runId = randomUUID();
      const { run } = porte(integre);
      expect((await run({ runId })).status).toBe(403);
      const [refus] = await database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "model.refused"),
            eq(auditEvents.targetId, integre),
          ),
        );
      const chaine = String(refus?.payload.chaine);
      expect(chaine).toMatch(/^[0-9a-f-]{36}$/);
      const vues = (await registreDe(chaine)).map(
        (ligne) => `${ligne.eventType} ${ligne.targetId}`,
      );
      expect(vues).toEqual([`model.refused ${integre}`]);
      // Refusé avant le runtime : la porte n'a gardé aucune chaîne pour ce run.
      expect(
        await chainesDesRuns.lire({
          personneId: personne,
          threadId: conversation,
          runId,
          agentId: integre,
        }),
      ).not.toBeDefined();
    } finally {
      fixSettings({});
      await controls.refresh();
    }
  });
});

describe("message_bot dans un appel d'outil sous une chaîne", () => {
  test("le relais mis en file porte la chaîne, et le coureur le livre avec elle", async () => {
    const chaine = randomUUID();
    const queue = createWorkQueue(database);
    const desk = createHandoffDesk({
      queue,
      profiles: createAgentProfileStore(database, undefined),
      actorFor: async (id) => ({ id, role: "user" as const }),
      mayAddress: async () => true,
      auditStore,
      caps: { maxDepth: 2, maxPerRun: 2 },
    });
    const appel = {
      runId: randomUUID(),
      threadId: conversation,
      toolCallId: randomUUID(),
      toolName: "message_bot",
      args: {},
      messages: [],
      state: {},
      context: [],
      forwardedProps: { [CHAINE_PROP]: chaine },
    };
    // L'assertion du run ne porte pas de chaîne : celle de l'appel d'outil en cours compte.
    const envoi = await withApprovalContext(appel, () =>
      desk.send({
        from: {
          botId: integre,
          actorId: personne,
          runId: appel.runId,
          threadId: conversation,
          depth: 0,
        },
        target: "Cible",
        envelope: { task: `Trouver la date ${suite}.` },
      }),
    );
    expect(envoi).toMatchObject({ ok: true, to: cible });
    const [ligne] = await database
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, HANDOFF_KIND),
          sql`${workItems.payload}->>'actorId' = ${personne}`,
          sql`${workItems.payload}->>'toBotId' = ${cible}`,
        ),
      );
    expect(ligne?.payload.chaine).toBe(chaine);

    const livres: HandoffWork[] = [];
    await createHandoffRunner({
      ecart: async () => null,
      queue,
      owner: `co-replica-${suite}`,
      sign: () => "signee",
      auditStore,
      delivery: {
        deliver: async ({ work }) => {
          livres.push(work);
          return { answer: null };
        },
      },
    }).sweep();
    const pourLaCible = livres.filter((work) => work.toBotId === cible);
    expect(pourLaCible.map((work) => work.chaine)).toEqual([chaine]);
    expect((await registreDe(chaine)).map((l) => l.eventType)).toContain(
      "agent.handoff_delivered",
    );
  });
});

/** Un collègue IA qui pose une carte et finit son run en l'attendant. */
class QuiPoseUneCarte extends AbstractAgent {
  constructor(private readonly appel: string) {
    super({ agentId: integre });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    const id = this.appel;
    return new Observable<BaseEvent>((observer) => {
      for (const event of [
        {
          type: EventType.RUN_STARTED,
          threadId: input.threadId,
          runId: input.runId,
        },
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: id,
          toolCallName: "askApproval",
          parentMessageId: `${id}-message`,
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: id,
          delta: '{"title":"OK ?"}',
        },
        { type: EventType.TOOL_CALL_END, toolCallId: id },
        {
          type: EventType.RUN_FINISHED,
          threadId: input.threadId,
          runId: input.runId,
        },
      ] as BaseEvent[])
        observer.next(event);
      observer.complete();
    });
  }
}

describe("une carte laissée en attente par un tour sous une chaîne", () => {
  test("la relance du navigateur qui y répond reçoit cette chaîne de la porte", async () => {
    const chaine = randomUUID();
    const appel = `co-carte-${suite}`;
    const ecritures: Promise<void>[] = [];
    const attentes = createDecisionWaits(database);
    const runner = {
      run(request: {
        threadId: string;
        agent: AbstractAgent;
        input: RunAgentInput;
      }) {
        return new Observable<BaseEvent>((observer) => {
          void request.agent.runAgent(request.input).then(
            () => observer.complete(),
            (error) => observer.error(error),
          );
        });
      },
    };
    watchDecisionWaits(runner, {
      opened: (input) => {
        const ecriture = attentes.opened(input);
        ecritures.push(ecriture);
        return ecriture;
      },
      answered: (threadId, ids) => {
        const ecriture = attentes.answered(threadId, ids);
        ecritures.push(ecriture);
        return ecriture;
      },
    });
    const runId = randomUUID();
    await new Promise<void>((resolve, reject) =>
      runner
        .run({
          threadId: conversation,
          agent: new QuiPoseUneCarte(appel),
          input: {
            threadId: conversation,
            runId,
            messages: [{ id: "u", role: "user", content: "Demande." }],
            tools: [],
            context: [],
            state: {},
            forwardedProps: { [CHAINE_PROP]: chaine },
          },
        })
        .subscribe({ complete: resolve, error: reject }),
    );
    await Promise.all(ecritures.splice(0));
    const [carte] = await database
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, DECISION_KIND),
          eq(workItems.key, `${conversation}:${appel}`),
        ),
      );
    expect(carte?.payload.chaine).toBe(chaine);

    const { recu, run } = porte(integre);
    await run({
      messages: [
        {
          id: "a",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: appel,
              type: "function",
              function: { name: "askApproval", arguments: '{"title":"OK ?"}' },
            },
          ],
        },
        { id: "t", role: "tool", toolCallId: appel, content: "oui" },
      ],
    });
    expect(chaineDe(recu[0])).toBe(chaine);
  });
});

describe("une demande en plusieurs outils du navigateur garde sa chaîne", () => {
  test("la relance après un outil reprend la chaîne ; un message de la personne en ouvre une", async () => {
    const { recu, run } = porte(integre);
    const r1 = randomUUID();
    await run({ runId: r1 });
    const c1 = chaineDe(recu[0]) as string;
    expect(c1).toMatch(/^[0-9a-f-]{36}$/);

    // Le navigateur a exécuté `computer_navigate` et relance avec sa réponse : R2 continue la demande.
    const appel = randomUUID();
    const echange = [
      { id: "u", role: "user", content: "Ouvre la page et lis-la." },
      {
        id: "a",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: appel,
            type: "function",
            function: {
              name: "computer_navigate",
              arguments: JSON.stringify({ url: "https://exemple.test" }),
            },
          },
        ],
      },
      {
        id: "t",
        role: "tool",
        toolCallId: appel,
        content: JSON.stringify({ ok: true }),
      },
    ];
    const r2 = randomUUID();
    // Une chaîne écrite par le navigateur sur la relance n'est pas lue non plus.
    const forgee = randomUUID();
    await run({
      runId: r2,
      messages: echange,
      forwardedProps: { [CHAINE_PROP]: forgee },
    });
    expect(chaineDe(recu[1])).toBe(c1);
    expect(
      await chainesDesRuns.lire({
        personneId: personne,
        threadId: conversation,
        runId: r2,
        agentId: integre,
      }),
    ).toBe(c1);

    // La lecture que R2 fait ensuite, nommée par l'app, s'écrit sous C1.
    const lecture = `co-lecture-r2-${suite}`;
    const poste = routesDuPoste(lecture);
    expect(
      (
        await poste.request(`/api/computers/${integre}/read`, {
          headers: nommer(r2),
        })
      ).status,
    ).toBe(200);
    // Le même run nommé pour un autre collègue IA ne donne pas sa chaîne.
    expect(
      (
        await poste.request(`/api/computers/${cible}/read`, {
          headers: nommer(r2),
        })
      ).status,
    ).toBe(200);
    const lectures = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(eq(auditEvents.targetId, lecture));
    expect(
      lectures.map((ligne) => ligne.payload.chaine ?? null).sort(),
    ).toEqual([c1, null].sort());

    // Une validation de R2, dont l'événement `RUN_STARTED` portait un autre id (un collègue distant
    // peut choisir le sien) : l'app nomme le run qu'elle a envoyé, le serveur y lit C1.
    const { actions, service } = serviceDOrdinateur();
    await service.frontendAction(
      personne,
      integre,
      clicDuRun(`id-du-distant-${suite}`),
      r2,
    );
    expect(actions).toHaveLength(1);
    expect((actions[0] as ApprovalAction).chaine).toBe(c1);

    // La personne écrit : une nouvelle demande, une nouvelle chaîne.
    await run({
      runId: randomUUID(),
      messages: [...echange, { id: "u2", role: "user", content: "Merci." }],
    });
    const c3 = chaineDe(recu[2]) as string;
    expect(c3).toMatch(/^[0-9a-f-]{36}$/);
    expect(c3).not.toBe(c1);
    expect(await registreDe(forgee)).toEqual([]);
  });

  test("une relance ne reprend pas la chaîne d'une autre personne ni d'un autre collègue IA", async () => {
    const fil = `co-relance-${suite}`;
    const elle = porte(integre);
    await elle.run({ threadId: fil });
    const c1 = chaineDe(elle.recu[0]) as string;
    const relance = {
      threadId: fil,
      messages: [
        { id: "u", role: "user", content: "Lis." },
        { id: "t", role: "tool", toolCallId: "x", content: "{}" },
      ],
    };
    const intrus = porte(integre, undefined, autre);
    await intrus.run(relance);
    expect(chaineDe(intrus.recu[0])).not.toBe(c1);
    const ailleurs = porte(cible);
    await ailleurs.run(relance);
    expect(chaineDe(ailleurs.recu[0])).not.toBe(c1);
    await elle.run(relance);
    expect(chaineDe(elle.recu[1])).toBe(c1);
  });

  /*
   * Escouade (#208) : après un rechargement de la page, l'app se reconnecte (`connectAgent`) sous
   * un run neuf, et « Reprendre la tâche » nomme ce run pour l'instantané. La porte ne garde pas
   * de chaîne pour une reconnexion : l'instantané s'écrit hors chaîne. La relance qui suit reprend
   * celle de la demande, que la reconnexion n'a pas remplacée.
   */
  test("une reconnexion ne garde pas de chaîne ; la relance qui suit reprend celle de la demande", async () => {
    const fil = `co-reconnexion-${suite}`;
    const { recu, run, connect } = porte(integre);
    await run({ threadId: fil });
    const c1 = chaineDe(recu[0]) as string;
    expect(c1).toMatch(/^[0-9a-f-]{36}$/);
    const reconnexion = randomUUID();
    expect((await connect({ threadId: fil, runId: reconnexion })).status).toBe(
      200,
    );
    expect(
      await chainesDesRuns.lire({
        personneId: personne,
        threadId: fil,
        runId: reconnexion,
        agentId: integre,
      }),
    ).toBeUndefined();
    await run({
      threadId: fil,
      messages: [
        { id: "u", role: "user", content: "Connecte-toi." },
        { id: "t", role: "tool", toolCallId: "aide-1", content: "{}" },
      ],
    });
    expect(chaineDe(recu[2])).toBe(c1);
  });

  test("une relance dans une autre conversation ne reprend pas la chaîne de la première", async () => {
    const elle = porte(integre);
    await elle.run({ threadId: `co-fil-a-${suite}` });
    const deA = chaineDe(elle.recu[0]) as string;
    // Une relance (dernier message `tool`) dans le fil B, où cette personne n'a encore rien lancé.
    await elle.run({
      threadId: `co-fil-b-${suite}`,
      messages: [
        { id: "u", role: "user", content: "Lis." },
        { id: "t", role: "tool", toolCallId: "y", content: "{}" },
      ],
    });
    const deB = chaineDe(elle.recu[1]) as string;
    expect(deB).toMatch(/^[0-9a-f-]{36}$/);
    expect(deB).not.toBe(deA);
  });
});

/*
 * Escouade (#208) : l'en-tête du run, de l'app à la route. Le test de la relance plus haut appelle
 * `frontendAction(…, r2)` directement ; celui-ci passe par `createApprovalRoutes`, qui lit et décode
 * `RUN_HEADER` (l'app l'encode, `app/tests/approval-tools.test.tsx`).
 */
describe("la route /api/approvals/computer lit le run que l'app nomme", () => {
  test("l'en-tête du run donne sa chaîne ; sans lui, la route lit celle du run de la continuation", async () => {
    const { recu, run } = porte(integre);
    // Un id qui ne passe dans un en-tête qu'encodé : la route doit le décoder pour le retrouver.
    const runId = `run é/${suite}`;
    await run({ runId });
    const chaine = chaineDe(recu[0]) as string;
    expect(chaine).toMatch(/^[0-9a-f-]{36}$/);

    const { actions, service } = serviceDOrdinateur();
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/approvals",
      createApprovalRoutes(service, commePersonne(personne)),
    );
    const poster = (
      corps: Record<string, unknown>,
      enTetes: Record<string, string> = {},
    ) =>
      app.request(`/api/approvals/computer/${integre}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...enTetes },
        body: JSON.stringify(corps),
      });

    // La continuation porte l'id que `RUN_STARTED` annonçait ; l'app nomme le run qu'elle a envoyé.
    const nomme = await poster(clicDuRun(`id-annonce-${suite}`), nommer(runId));
    expect(nomme.status).toBe(200);
    expect(await nomme.json()).toEqual({ result: "attend" });
    // Sans en-tête, la route lit la chaîne sous le run de la continuation.
    expect((await poster(clicDuRun(runId))).status).toBe(200);
    // Un en-tête mal encodé ne nomme rien : la route retombe sur la continuation, ici inconnue.
    expect(
      (
        await poster(clicDuRun(`id-annonce-${suite}`), {
          [RUN_HEADER]: "%E0%A4%A",
        })
      ).status,
    ).toBe(200);
    expect(actions.map((action) => action.chaine ?? null)).toEqual([
      chaine,
      chaine,
      null,
    ]);
  });
});
