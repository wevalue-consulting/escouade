// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { AbstractAgent } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/copilotkit/agents";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { eq, like } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { EMPTY } from "rxjs";
import {
  type EnterpriseControls,
  installEnterpriseControls,
} from "../src/admin/controls";
import { createEnterpriseGate } from "../src/admin/gate";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createAuditStore } from "../src/audit";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import {
  desinstallerConsommation,
  installerConsommation,
  REFUS_NON_MESURE,
  refusPlafond,
} from "../src/consommation/budget";
import {
  lignesDeLExecution,
  middlewareConsommation,
} from "../src/consommation/enregistrement";
import type { ReglesConsommation } from "../src/consommation/regles";
import { routesConsommation } from "../src/consommation/routes";
import { enregistrerExecution, jetonsDepuis } from "../src/consommation/store";
import { createDatabase } from "../src/db/client";
import {
  agents,
  consommationJetons,
  modelUsage,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Le compteur de jetons et le budget par personne (#69) contre une vraie PostgreSQL : l'écriture de
 * chaque exécution, et le refus du tour suivant aux deux portes, le navigateur (porte HTTP) et tout
 * ce qui tourne sans lui (`serverTurnAdmission`, par le coureur de tours partagé).
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const admin = { id: `cj-admin-${suite}`, email: `cj-admin-${suite}@acme.test` };
const agente = {
  id: `cj-agente-${suite}`,
  email: `cj-agente-${suite}@acme.test`,
};
const collegue = {
  id: `cj-collegue-${suite}`,
  email: `cj-collegue-${suite}@acme.test`,
};
const integre = `cj-integre-${suite}`;
const distant = `cj-distant-${suite}`;
let controls: EnterpriseControls;

const regles = (r: ReglesConsommation) =>
  installerConsommation({ database, regles: r });

async function consommer(
  userId: string,
  jetonsEntree: number,
  jetonsSortie: number,
  ilYa = 0,
) {
  await database.insert(consommationJetons).values({
    userId,
    agentId: integre,
    threadId: `cj-conversation-${suite}`,
    runId: randomUUID(),
    mesure: "mesure",
    fournisseur: "simule",
    modele: "modele-simule",
    jetonsEntree,
    jetonsSortie,
    createdAt: new Date(Date.now() - ilYa),
  });
}

async function vider() {
  await database
    .delete(consommationJetons)
    .where(like(consommationJetons.userId, `cj-%${suite}%`));
  await database
    .delete(modelUsage)
    .where(like(modelUsage.agentId, `cj-%${suite}%`));
}

beforeAll(async () => {
  await vider();
  await database.insert(users).values([
    { ...admin, name: "Admin" },
    { ...agente, name: "Agente" },
    { ...collegue, name: "Collègue" },
  ]);
  await database.insert(agents).values([
    { id: integre, name: "Intégré", type: "built_in", configuration: {} },
    { id: distant, name: "Distant", type: "remote_ag_ui", configuration: {} },
  ]);
  controls = await installEnterpriseControls({
    database,
    databaseUrl: testDatabaseUrl(),
    auditStore: createAuditStore(database),
    builtInModel: "openai/gpt-test",
    env: {},
  });
});

beforeEach(async () => {
  await vider();
  desinstallerConsommation();
});

afterAll(async () => {
  desinstallerConsommation();
  await controls?.stop();
  await vider();
  await database.delete(agents).where(like(agents.id, `cj-%${suite}%`));
  await database.delete(users).where(like(users.email, `%${suite}%`));
  await database.$client.end({ timeout: 5 });
});

function appPour(actor: AuthenticatedActor) {
  const app = new Hono<{ Variables: AppVariables }>();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor);
    await next();
  };
  app.use("/api/*", createEnterpriseGate(requireUser));
  app.route("/api/admin/consommation", routesConsommation(requireUser));
  // Monté comme app.ts monte le runtime : tout chemin sous sa base.
  app.route(
    "/",
    new Hono()
      .basePath("/api/copilotkit")
      .all("*", (context) => context.json({ ran: true })),
  );
  return app;
}

const commeAgente = appPour({ ...agente, role: "user" });
const commeCollegue = appPour({ ...collegue, role: "user" });
const commeAdmin = appPour({ ...admin, role: "admin" });

const question = { id: "q", role: "user", content: "Cherche." };
const resultatOutil = {
  id: "o",
  role: "tool",
  toolCallId: "appel",
  content: "Un résultat.",
};

function tour(
  app: Hono<{ Variables: AppVariables }>,
  bot: string,
  messages: unknown[] = [question],
) {
  return app.request(`/api/copilotkit/agent/${bot}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId: `cj-conversation-${suite}`,
      runId: randomUUID(),
      messages,
    }),
  });
}

class AgentQuiRepond extends AbstractAgent {
  run() {
    return EMPTY;
  }
}

/** Le coureur partagé des tâches programmées, relais, groupes et messageries. */
function tourSansNavigateur(
  agentId: string,
  ownerUserId = agente.id,
  extra: Partial<Parameters<ReturnType<typeof createTurnRunner>>[0]> = {},
) {
  const ran: string[] = [];
  const intelligence = {
    getOrCreateThread: async () => ({ thread: { id: "t" }, created: false }),
    getThreadMessages: async () => ({ messages: [] }),
    ɵacquireThreadLock: async (params: {
      threadId: string;
      runId: string;
    }) => ({
      threadId: params.threadId,
      runId: params.runId,
      joinToken: "j",
    }),
    ɵrenewThreadLock: async () => ({ ttlSeconds: 20 }),
    ɵcleanupThreadLock: async () => undefined,
  };
  const runner = {
    run: (request: { agent: AbstractAgent }) => ({
      subscribe(observer: { complete: () => void }) {
        ran.push(agentId);
        request.agent.messages = [
          ...request.agent.messages,
          { id: "a1", role: "assistant", content: "Fait." },
        ] as typeof request.agent.messages;
        observer.complete();
        return { unsubscribe: () => undefined };
      },
    }),
    stop: async () => true,
  };
  const runTurn = createTurnRunner({
    admission: serverTurnAdmission,
    // biome-ignore lint/suspicious/noExplicitAny: faux structurels, exprès.
    intelligence: intelligence as any,
    // biome-ignore lint/suspicious/noExplicitAny: faux structurels, exprès.
    runner: runner as any,
    buildAgentFor: async () => new AgentQuiRepond({ agentId }),
  });
  return {
    ran,
    run: () =>
      runTurn({
        ownerUserId,
        routineId: "tache-1",
        agentId,
        threadId: `cj-conversation-${suite}`,
        instruction: "Fais-le.",
        ...extra,
      }),
  };
}

describe("chaque exécution enregistre ses jetons en base", () => {
  test("collègue IA, conversation, personne, modèle, entrée et sortie", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      {
        model: {
          specificationVersion: "v3",
          provider: "simule",
          modelId: "modele-simule",
          supportedUrls: {},
          doGenerate: async () => {
            throw new Error("Seulement en flux ici.");
          },
          doStream: async () => ({
            stream: new ReadableStream({
              start(controller) {
                for (const part of [
                  { type: "stream-start", warnings: [] },
                  { type: "text-start", id: "x" },
                  { type: "text-delta", id: "x", delta: "Fait." },
                  { type: "text-end", id: "x" },
                  {
                    type: "finish",
                    finishReason: { unified: "stop", raw: "stop" },
                    usage: {
                      inputTokens: {
                        total: 700,
                        noCache: 700,
                        cacheRead: undefined,
                        cacheWrite: undefined,
                      },
                      outputTokens: {
                        total: 40,
                        text: 40,
                        reasoning: undefined,
                      },
                    },
                  },
                ])
                  controller.enqueue(part);
                controller.close();
              },
            }),
          }),
        } as never,
        prompt: "Réponds.",
      } as BuiltInAgentConfiguration,
      { observe: (run) => run },
    );
    agent.use(
      middlewareConsommation(
        (lignes) => enregistrerExecution(database, lignes),
        agente.id,
        integre,
      ),
    );
    agent.threadId = `cj-conversation-${suite}`;
    agent.setMessages([question as never]);
    const runId = randomUUID();
    await agent.runAgent({ runId });
    // L'écriture part à la fin de l'exécution, sans la retenir.
    let lignes: (typeof consommationJetons.$inferSelect)[] = [];
    for (let essai = 0; essai < 50 && lignes.length === 0; essai += 1) {
      lignes = await database
        .select()
        .from(consommationJetons)
        .where(eq(consommationJetons.runId, runId));
      if (lignes.length === 0) await Bun.sleep(20);
    }
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({
      userId: agente.id,
      agentId: integre,
      threadId: `cj-conversation-${suite}`,
      mesure: "mesure",
      modele: "modele-simule",
      jetonsEntree: 700,
      jetonsSortie: 40,
    });
  });
});

describe("le budget par personne refuse le tour suivant, aux deux portes", () => {
  test("sans réglage, aucune consommation ne refuse : le comportement d'avant", async () => {
    await consommer(agente.id, 10_000_000, 0);
    expect((await tour(commeAgente, integre)).status).toBe(200);
    await expect(tourSansNavigateur(integre).run()).resolves.toMatchObject({
      replyText: "Fait.",
    });
  });

  test("depuis le navigateur : refusé une fois le plafond atteint, avec le plafond nommé", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await consommer(agente.id, 900, 99);
    expect((await tour(commeAgente, integre)).status).toBe(200);
    await consommer(agente.id, 1, 0);
    const refuse = await tour(commeAgente, integre);
    expect(refuse.status).toBe(403);
    expect((await refuse.json()).error).toBe(refusPlafond(1000, 1000));
    // Une autre personne a son propre plafond.
    expect((await tour(commeCollegue, integre)).status).toBe(200);
  });

  test("depuis le navigateur : le tour en cours n'est pas coupé", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await consommer(agente.id, 5000, 0);
    expect(
      (await tour(commeAgente, integre, [question, resultatOutil])).status,
    ).toBe(200);
  });

  test("sans navigateur : le même refus, par la même fonction", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await consommer(agente.id, 1000, 0);
    // Escouade (#308) : sous un run fixé, pour lire ses lignes d'utilisation.
    const runRefuse = `cj-refuse-${suite}`;
    const refuse = tourSansNavigateur(integre, agente.id, { runId: runRefuse });
    await expect(refuse.run()).rejects.toThrow(refusPlafond(1000, 1000));
    expect(refuse.ran).toEqual([]);
    const runAdmis = `cj-admis-${suite}`;
    await expect(
      tourSansNavigateur(integre, collegue.id, { runId: runAdmis }).run(),
    ).resolves.toMatchObject({ replyText: "Fait." });
    // Refusé par le budget, le tour ne laisse aucune ligne d'utilisation ; admis, il en laisse une.
    const lignesDu = (runId: string) =>
      database
        .select({ userId: modelUsage.userId, allowed: modelUsage.allowed })
        .from(modelUsage)
        .where(eq(modelUsage.runId, runId));
    expect(await lignesDu(runRefuse)).toEqual([]);
    expect(await lignesDu(runAdmis)).toEqual([
      { userId: collegue.id, allowed: true },
    ]);
  });

  test("sans navigateur : un sous-agent ou une reprise poursuit le tour et n'est pas coupé", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await consommer(agente.id, 1000, 0);
    // Escouade (#562) : dit par l'hôte (`continuing`), comme `agents/subagent.ts` le passe.
    const sousAgent = tourSansNavigateur(integre, agente.id, {
      continuing: true,
      telemetry: { trigger: "subagent" },
    });
    await expect(sousAgent.run()).resolves.toMatchObject({
      replyText: "Fait.",
    });
    await expect(
      serverTurnAdmission({
        ownerUserId: agente.id,
        agentId: integre,
        continuing: true,
      }),
    ).resolves.toBeDefined();
    await expect(
      serverTurnAdmission({ ownerUserId: agente.id, agentId: integre }),
    ).rejects.toThrow(/plafond/);
  });

  /*
   * Escouade (#562, spec 16) : un tour de groupe lancé par `@B` porte le déclencheur `subagent` pour
   * la télémétrie, mais il lance le tour d'un autre collègue IA, comme un relais vers l'avant. Il
   * passe le budget, avec le même refus qu'un tour de profondeur 0. La forme du tour est celle que
   * `channels/group.ts` passe, sans `continuing` (`group-conversations.integration.test.ts`).
   */
  test("sans navigateur : le tour de B, lancé par @B dans un groupe, est refusé au bout du budget", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await consommer(agente.id, 1000, 0);
    const tourDeGroupe = tourSansNavigateur(integre, agente.id, {
      depth: 1,
      routineId: `group:cj-groupe-${suite}`,
      telemetry: {
        trigger: "subagent",
        surface: "web",
        rootTaskId: `group:cj-groupe-${suite}:m1`,
      },
      initiator: {
        kind: "handoff",
        id: `cj-a-${suite}`,
        origin: { kind: "person" },
      },
    });
    await expect(tourDeGroupe.run()).rejects.toThrow(refusPlafond(1000, 1000));
    expect(tourDeGroupe.ran).toEqual([]);
    // Le tour de profondeur 0 de la même personne : le même refus, mot pour mot.
    const tourDeLaPersonne = tourSansNavigateur(integre, agente.id, {
      routineId: `group:cj-groupe-${suite}`,
      telemetry: { trigger: "human", surface: "web" },
    });
    await expect(tourDeLaPersonne.run()).rejects.toThrow(
      refusPlafond(1000, 1000),
    );
    // Sous le plafond, le même tour de groupe passe.
    await expect(
      tourSansNavigateur(integre, collegue.id, {
        depth: 1,
        telemetry: { trigger: "subagent", surface: "web" },
      }).run(),
    ).resolves.toMatchObject({ replyText: "Fait." });
  });

  test("le plafond compte 24 heures glissantes", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await consommer(agente.id, 50_000, 0, 25 * 60 * 60 * 1000);
    await consommer(agente.id, 10, 0);
    expect((await tour(commeAgente, integre)).status).toBe(200);
    await expect(tourSansNavigateur(integre).run()).resolves.toMatchObject({
      replyText: "Fait.",
    });
  });

  test("des comptes énormes ne font pas déborder la somme : le plafond refuse, la base reste lisible", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    // Chacun tient dans une colonne integer ; leur somme, non.
    await consommer(agente.id, 2_000_000_000, 2_000_000_000);
    const refuse = await tour(commeAgente, integre);
    expect(refuse.status).toBe(403);
    expect((await refuse.json()).error).toBe(refusPlafond(1000, 4_000_000_000));
    const reponse = await commeAdmin.request("/api/admin/consommation");
    expect(reponse.status).toBe(200);
    expect((await reponse.json()).jour.plusForte).toBe(4_000_000_000);
  });

  test("un usage inconnu compte zéro", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await enregistrerExecution(database, [
      {
        userId: agente.id,
        agentId: distant,
        threadId: null,
        runId: randomUUID(),
        mesure: "inconnu",
        fournisseur: null,
        modele: null,
        jetonsEntree: null,
        jetonsSortie: null,
      },
    ]);
    expect((await tour(commeAgente, integre)).status).toBe(200);
  });
});

describe("la règle de l'usage inconnu", () => {
  test("par défaut, un collègue IA non mesuré passe aux deux portes", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    expect((await tour(commeAgente, distant)).status).toBe(200);
    await expect(tourSansNavigateur(distant).run()).resolves.toMatchObject({
      replyText: "Fait.",
    });
  });

  test("le réglage refuser l'arrête d'avance aux deux portes, et laisse passer un collègue IA mesuré", async () => {
    regles({ plafondJournalier: null, usageInconnu: "refuser" });
    const refuse = await tour(commeAgente, distant);
    expect(refuse.status).toBe(403);
    expect((await refuse.json()).error).toBe(REFUS_NON_MESURE);
    await expect(tourSansNavigateur(distant).run()).rejects.toThrow(
      REFUS_NON_MESURE,
    );
    expect((await tour(commeAgente, integre)).status).toBe(200);
    await expect(tourSansNavigateur(integre).run()).resolves.toMatchObject({
      replyText: "Fait.",
    });
  });
});

describe("l'écran d'administration", () => {
  test.each([
    [100, 10, "après"],
    [100, 10, "avant"],
    [0, 0, "après"],
    [0, 0, "avant"],
  ] as const)(
    "reprise sous le même identifiant (%i/%i, mesure %s la tentative inconnue) : minimum et plafond visibles",
    async (inputTokens, outputTokens, ordre) => {
      regles({ plafondJournalier: 100, usageInconnu: "autoriser" });
      const lire = async () =>
        (await commeAdmin.request("/api/admin/consommation")).json();
      const avant = await lire();
      const base = {
        userId: agente.id,
        agentId: integre,
        runId: randomUUID(),
        threadId: randomUUID(),
      };
      const tentatives = [
        lignesDeLExecution(base, []),
        lignesDeLExecution(base, [{ inputTokens, outputTokens }]),
      ];
      if (ordre === "avant") tentatives.reverse();
      for (const lignes of tentatives)
        await enregistrerExecution(database, lignes);
      const apres = await lire();
      for (const periode of ["jour", "mois"]) {
        expect(apres[periode].executions - avant[periode].executions).toBe(1);
        expect(apres[periode].partielles - avant[periode].partielles).toBe(1);
        expect(apres[periode].inconnues - avant[periode].inconnues).toBe(0);
        expect(apres[periode].jetonsEntree - avant[periode].jetonsEntree).toBe(
          inputTokens,
        );
        expect(apres[periode].jetonsSortie - avant[periode].jetonsSortie).toBe(
          outputTokens,
        );
      }
      expect(apres.jour.auPlafond - avant.jour.auPlafond).toBe(
        inputTokens + outputTokens >= 100 ? 1 : 0,
      );
    },
  );

  test("plusieurs modèles : chaque exécution est soit partiellement mesurée, soit sans mesure", async () => {
    regles({ plafondJournalier: 100, usageInconnu: "autoriser" });
    const lire = async () =>
      (await (await commeAdmin.request("/api/admin/consommation")).json()).jour;
    const avant = await lire();
    const base = {
      userId: agente.id,
      agentId: distant,
      runId: randomUUID(),
      threadId: randomUUID(),
    };
    const detail = {
      provider: "a",
      model: "m2",
      cachedInputTokens: 15,
      reasoningTokens: 4,
    };
    const mixte = lignesDeLExecution(base, [
      { provider: "a", model: "m1", inputTokens: 10, outputTokens: 20 },
      detail,
    ]);
    const sansTotal = lignesDeLExecution({ ...base, runId: randomUUID() }, [
      detail,
      { provider: "a", model: "m3", cacheWriteInputTokens: 0 },
    ]);
    expect(mixte[1]).toMatchObject({
      modele: "m2",
      mesure: "inconnu",
      jetonsCacheLu: 15,
      jetonsRaisonnement: 4,
      jetonsEntree: null,
      jetonsSortie: null,
    });
    expect(
      sansTotal.map((l) => [l.modele, l.jetonsCacheLu ?? l.jetonsCacheEcrit]),
    ).toEqual([
      ["m2", 15],
      ["m3", 0],
    ]);
    await enregistrerExecution(database, [...mixte, ...sansTotal]);
    const apres = await lire();
    expect(apres.executions - avant.executions).toBe(2);
    expect(apres.partielles - avant.partielles).toBe(1);
    expect(apres.inconnues - avant.inconnues).toBe(1);
    expect(await jetonsDepuis(database, agente.id, new Date(0))).toBe(30);
  });

  test("un arrêt pendant une consultation compte le demandeur une seule fois et distingue la part inconnue", async () => {
    regles({ plafondJournalier: 110, usageInconnu: "autoriser" });
    const lire = async () =>
      (await (await commeAdmin.request("/api/admin/consommation")).json()).jour;
    const avant = await lire();
    const base = {
      userId: agente.id,
      runId: randomUUID(),
      threadId: randomUUID(),
    };
    await enregistrerExecution(database, [
      {
        ...base,
        agentId: integre,
        mesure: "mesure",
        fournisseur: "simule",
        modele: "m",
        jetonsEntree: 100,
        jetonsSortie: 10,
        mesurePartielle: true,
        jetonsCacheLu: 20,
        jetonsCacheEcrit: 3,
        jetonsRaisonnement: 4,
      },
      {
        ...base,
        threadId: randomUUID(),
        agentId: distant,
        mesure: "inconnu",
        fournisseur: null,
        modele: null,
        jetonsEntree: null,
        jetonsSortie: null,
      },
    ]);
    const apres = await lire();
    expect(apres.executions - avant.executions).toBe(2);
    expect(apres.partielles - avant.partielles).toBe(1);
    expect(apres.inconnues - avant.inconnues).toBe(1);
    expect(apres.jetonsEntree - avant.jetonsEntree).toBe(100);
    expect(apres.jetonsSortie - avant.jetonsSortie).toBe(10);
    expect(await jetonsDepuis(database, agente.id, new Date(0))).toBe(110);
    expect((await tour(commeAgente, integre)).status).toBe(403);
  });

  test("des totaux et le plafond, rien par personne, pour un administrateur seulement", async () => {
    regles({ plafondJournalier: 1000, usageInconnu: "autoriser" });
    await consommer(agente.id, 900, 100);
    await consommer(collegue.id, 20, 5);
    expect((await commeAgente.request("/api/admin/consommation")).status).toBe(
      403,
    );
    const reponse = await commeAdmin.request("/api/admin/consommation");
    expect(reponse.status).toBe(200);
    const bilan = await reponse.json();
    expect(bilan.plafondJournalier).toBe(1000);
    expect(bilan.jour.plusForte).toBeGreaterThanOrEqual(1000);
    expect(bilan.jour.auPlafond).toBeGreaterThanOrEqual(1);
    expect(bilan.jour.jetonsEntree).toBeGreaterThanOrEqual(920);
    expect(JSON.stringify(bilan)).not.toContain(agente.email);
    expect(JSON.stringify(bilan)).not.toContain(agente.id);
  });
});
