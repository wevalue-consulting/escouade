// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  COMPUTER_NOT_READY,
  notDoneOnRecheck,
  outcomeForPerson,
} from "@openbot/shared/approval-outcomes";
import type { HandoffRequest } from "@openbot/shared/computer-control";
import { and, eq, inArray } from "drizzle-orm";
import { RECORDING_ENDING } from "../../agent-computer/src/control";
import {
  type ApprovedActionDependencies,
  createApprovedActionExecutor,
  ESSAI_SUIVANT_MS,
  ORDINATEUR_ATTENDU_MS,
} from "../src/approvals/execute";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createAuditStore } from "../src/audit";
import { ComputerStillStartingError } from "../src/computer/client";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { etatDeLAction } from "../src/people/ecart";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#2064) : une commande que la personne autorise pendant que l'ordinateur démarre, ou juste
 * après avoir rendu la main. L'ordinateur ne la faisait pas, l'accord était dépensé, et la demande
 * gardait le résultat d'une action faite. La vraie porte, le vrai magasin, la vraie reprise et la vraie
 * passerelle ; seuls l'ordinateur et la pause entre deux essais sont joués.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefixe = `pas-pret-${randomUUID()}`;
const personne = `${prefixe}-personne`;
const store = createApprovalStore(database);

type Ordinateur = "pret" | "demarre" | "main rendue" | "erreur";
let ordinateur: Ordinateur = "pret";
/** Combien de pauses avant que l'ordinateur soit prêt. */
let pretApres = Number.POSITIVE_INFINITY;
let commandes: string[] = [];
let pauses: number[] = [];
let apresUnePause = () => {};

const RENDUE: HandoffRequest = {
  id: "aide",
  reason: "connexion",
  source: "model",
  status: "completed",
  createdAt: "2026-12-24T00:00:00.000Z",
  updatedAt: "2026-12-24T00:00:00.000Z",
};

const gateway = createComputerGateway({
  provider: {
    name: "test",
    isolation: "per-person",
    locate: async () => {
      if (ordinateur === "demarre") throw new ComputerStillStartingError();
      return "http://agent-computer:4100";
    },
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    list: async () => [],
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
  },
  auditStore: createAuditStore(database),
  policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
  approvalGate: (candidate) => service.gate(candidate),
  fetchImpl: (async (_url: string, init?: RequestInit) => {
    if (ordinateur === "main rendue")
      return Response.json(
        {
          error: RECORDING_ENDING,
          humanHasControl: true,
          handoff: RENDUE,
        },
        { status: 409 },
      );
    commandes.push(
      (JSON.parse(String(init?.body)) as { command: string }).command,
    );
    // La commande est partie, et la réponse s'est perdue : elle a pu être faite.
    if (ordinateur === "erreur") return new Response("coupé", { status: 502 });
    return Response.json({
      stdout: "fait",
      stderr: "",
      exitCode: 0,
      timedOut: false,
      truncated: false,
      elapsedMs: 1,
    });
  }) as unknown as typeof fetch,
});

const outils = (bot: string) =>
  createHeadlessComputerTools({
    gateway,
    seat: botSeat(bot),
    actor: { id: personne, userId: personne, initiator: { kind: "person" } },
  });
const service = createApprovalService(
  store,
  undefined,
  (_personne, bot, appel) => {
    const outil = outils(bot).find(
      (candidat) => candidat.definition.name === appel.toolName,
    );
    if (!outil) throw new Error(`${appel.toolName} n'existe plus`);
    return outil.execute(appel.args, {
      toolCallId: appel.toolCallId,
      signal: new AbortController().signal,
    });
  },
);
const executer = createApprovedActionExecutor({
  sourceFor: async () => ({}),
  computerTools: async (_personne: string, bot: string) => outils(bot),
  personInitiator: { kind: "person" },
  attendre: async (ms: number) => {
    pauses.push(ms);
    apresUnePause();
    if (pauses.length >= pretApres) ordinateur = "pret";
  },
} as unknown as ApprovedActionDependencies);

/** La carte s'ouvre, l'ordinateur prêt ; la personne autorise une fois ; la reprise fait l'action. */
async function autoriser(cas: string, puis: Ordinateur) {
  const bot = `${prefixe}-${cas}`;
  const args = { command: `echo ${cas}` };
  const toolCallId = randomUUID();
  await service
    .frontendAction(personne, bot, {
      runId: randomUUID(),
      threadId: `${prefixe}-fil-${cas}`,
      toolCallId,
      toolName: "computer_run_command",
      args,
      messages: [
        { id: "u1", role: "user", content: "Prépare le rapport." },
        {
          id: "a1",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: toolCallId,
              type: "function",
              function: {
                name: "computer_run_command",
                arguments: JSON.stringify(args),
              },
            },
          ],
        },
      ],
      state: {},
      context: [],
      forwardedProps: {},
    })
    .catch(() => {});
  const demande = (await store.list(personne)).find(
    (candidate) => candidate.action.botId === bot,
  );
  if (!demande) throw new Error("aucune demande");
  expect(commandes).toEqual([]);
  await store.decide(personne, demande.id, "allow_once");
  ordinateur = puis;
  const suites: { content: string; error?: string }[] = [];
  await service.resume(personne, demande.id, {
    validate: (action) =>
      service.validateReentry(action, () => executer(action)),
    execute: executer,
    continue: async ({ result }) => void suites.push(result),
  });
  expect(suites).toHaveLength(1);
  return {
    suite: suites[0] as { content: string; error?: string },
    demande: await store.get(personne, demande.id),
    commande: args.command,
  };
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: personne, email: `${personne}@example.test` });
  await store.setEnabled(personne, true);
});
beforeEach(() => {
  ordinateur = "pret";
  pretApres = Number.POSITIVE_INFINITY;
  commandes = [];
  pauses = [];
  apresUnePause = () => {};
});
afterAll(async () => {
  const ids = (await store.list(personne)).map((demande) => demande.id);
  if (ids.length)
    await database
      .delete(workItems)
      .where(
        and(eq(workItems.kind, "approval.resume"), inArray(workItems.key, ids)),
      );
  await database.delete(users).where(eq(users.id, personne));
  await database.$client.close();
});

test("l'ordinateur prêt : la commande part une fois, sans attendre", async () => {
  const { suite, demande, commande } = await autoriser("pret", "pret");
  expect(commandes).toEqual([commande]);
  expect(pauses).toEqual([]);
  expect(suite.error).toBeUndefined();
  expect(etatDeLAction(demande)).toBe("faite");
});

for (const cas of ["demarre", "main rendue"] as const) {
  const nom = cas.replace(" ", "-");
  test(`${cas}, puis prêt : la commande autorisée est faite, une fois, sans seconde carte`, async () => {
    pretApres = 3;
    const { suite, demande, commande } = await autoriser(`${nom}-puis`, cas);
    expect(pauses).toEqual(Array(3).fill(ESSAI_SUIVANT_MS));
    expect(commandes).toEqual([commande]);
    expect(suite.error).toBeUndefined();
    expect(suite.content).toContain("fait");
    expect(etatDeLAction(demande)).toBe("faite");
  });

  test(`${cas}, jamais prêt : l'attente est bornée, et l'action n'est pas enregistrée comme faite`, async () => {
    const { suite, demande } = await autoriser(`${nom}-jamais`, cas);
    expect(commandes).toEqual([]);
    expect(pauses).toHaveLength(ORDINATEUR_ATTENDU_MS / ESSAI_SUIVANT_MS);
    expect(suite).toMatchObject({
      content: COMPUTER_NOT_READY,
      error: COMPUTER_NOT_READY,
    });
    expect(etatDeLAction(demande)).not.toBe("faite");
  });
}

test("une réponse perdue : la commande a pu être faite, elle n'est jamais refaite", async () => {
  const { suite, demande, commande } = await autoriser("perdue", "erreur");
  expect(commandes).toEqual([commande]);
  expect(pauses).toEqual([]);
  expect(suite.error).toBeTruthy();
  expect(etatDeLAction(demande)).toBe("peut-etre");
});

test("des essais longs comptent aussi : l'attente s'arrête à l'horloge", async () => {
  let heure = 0;
  const horloge = spyOn(performance, "now").mockImplementation(() => heure);
  try {
    pretApres = 3;
    // Chaque pause cache un essai d'une minute, comme un démarrage que le superviseur attend.
    apresUnePause = () => {
      heure += 60_000;
    };
    const { suite } = await autoriser("horloge", "demarre");
    expect(pauses).toHaveLength(2);
    expect(commandes).toEqual([]);
    expect(suite.error).toBe(COMPUTER_NOT_READY);
  } finally {
    horloge.mockRestore();
  }
});

test("la phrase dit que l'action n'est pas faite, une fois, et la personne la lit dans sa langue", () => {
  expect(COMPUTER_NOT_READY).toStartWith("Not done: ");
  expect(notDoneOnRecheck(COMPUTER_NOT_READY)).toBe(COMPUTER_NOT_READY);
  expect(outcomeForPerson(COMPUTER_NOT_READY, "fr")).toBe(
    "Non fait : l'ordinateur n'était pas prêt à temps, et rien n'a commencé.",
  );
});
