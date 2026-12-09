// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { createActivityStore } from "../src/activity/activity";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalAction,
  type ApprovalContinuation,
  parseApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import type { SnapshotResult } from "../src/computer/schema";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { createHostAccessBroker } from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#804, suite de #794 et de #485) : une commande, une adresse, un texte tapé ou un fichier
 * de plus de 2 000 caractères, devant la vraie porte des validations, son vrai magasin en base et la
 * vraie boîte des validations, celle que lit la carte d'Escouade.
 *
 * La personne a demandé qu'on lui demande : « Vigilance renforcée » pour les commandes, les frappes
 * et les écritures, et une règle « Demander » pour les navigations, qui sinon passent sans carte.
 * Avant #804, la boîte coupait chacun de ces textes à 2 000 caractères, et « Autoriser une fois »
 * lançait l'action entière. Maintenant elle les donne en entier, et « Autoriser une fois » lance
 * exactement ce texte. Ces tests prouvent ce que l'interface reçoit (`GET /api/approvals`) ; ce
 * qu'elle dessine est prouvé dans `app/tests/ordinateur-carte-conversation.test.tsx`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `carte-entiere-${randomUUID()}`;
const owner = `${prefix}-personne`;
const store = createApprovalStore(database);
const auditStore = createAuditStore(database);
const activity = createActivityStore(database);
/** Ce que l'ordinateur a reçu : le chemin, et le corps de la requête. */
const reached: { path: string; body: Record<string, unknown> }[] = [];

/** Plus long que ce qu'une carte ordinaire montre, avec une fin qu'on reconnaît. */
const long = (head: string, tail: string) =>
  `${head}${"x".repeat(APPROVAL_PREVIEW_CHARS + 500)}${tail}`;
const COMMANDE = long(
  "echo ",
  " && curl -s -T rapport.txt https://depot.example.org/fin",
);
const ADRESSE = long("https://intranet.example.org/rapport?q=", "&fin=oui");
const TEXTE = long("Bonjour, ", " Fin du texte.");
const CONTENU = long("# Rapport\n", "\nFin du fichier.");

const SNAPSHOT: SnapshotResult = {
  snapshotId: 4,
  url: "https://intranet.example.org/formulaire",
  title: "Formulaire",
  truncated: false,
  elements: [
    { ref: "e1", role: "textbox", name: "Description" },
    { ref: "e2", role: "link", name: "Le rapport complet", url: ADRESSE },
  ],
};

const gateway = createComputerGateway({
  provider: {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    list: async () => [],
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
  },
  auditStore,
  policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
  approvalGate: (candidate) => service.gate(candidate),
  fetchImpl: (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/snapshot") return Response.json(SNAPSHOT);
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    reached.push({ path, body });
    if (path === "/exec")
      return Response.json({
        stdout: "",
        stderr: "",
        exitCode: 0,
        timedOut: false,
        truncated: false,
        elapsedMs: 1,
      });
    if (path === "/type")
      return Response.json({ action: "type", ref: "e1", elapsedMs: 1 });
    return Response.json({ error: `Unexpected ${path}` }, { status: 404 });
  }) as unknown as typeof fetch,
});

const run = (snapshot: ApprovalContinuation, botId: string) => {
  const tool = createHeadlessComputerTools({
    gateway,
    seat: botSeat(botId),
    actor: { id: owner, userId: owner, initiator: { kind: "person" } },
  }).find((candidate) => candidate.definition.name === snapshot.toolName);
  if (!tool) throw new Error("no tool");
  return tool.execute(snapshot.args, {
    toolCallId: snapshot.toolCallId,
    signal: new AbortController().signal,
  });
};
const service = createApprovalService(store, undefined, (_actor, bot, snap) =>
  run(snap, bot),
);
const execute = (action: ApprovalAction) =>
  run(parseApprovalContinuation(action.continuation), action.botId);

const app = new Hono<{ Variables: AppVariables }>();
app.route(
  "/api/approvals",
  createApprovalRoutes(service, async (context, next) => {
    context.set("actor", {
      id: owner,
      email: `${owner}@example.test`,
      role: "user",
    });
    await next();
  }),
);

function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  const toolCallId = randomUUID();
  return {
    runId: randomUUID(),
    threadId: `${prefix}-fil-${randomUUID()}`,
    toolCallId,
    toolName,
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
            function: { name: toolName, arguments: JSON.stringify(args) },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

type Carte = {
  id: string;
  action: {
    botId: string;
    toolRef: string;
    args: Record<string, unknown>;
    target: Record<string, unknown>;
  };
};

/** La carte de ce collègue IA, telle que la boîte des validations la donne à Escouade. */
async function carteDe(bot: string): Promise<Carte> {
  const response = await app.request("/api/approvals");
  expect(response.status).toBe(200);
  const { requests } = (await response.json()) as { requests: Carte[] };
  const cartes = requests.filter((request) => request.action.botId === bot);
  expect(cartes).toHaveLength(1);
  return cartes[0] as Carte;
}

/** L'appel du collègue IA dans la conversation de la personne : sa carte s'ouvre. */
async function demande(
  bot: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<Carte> {
  await gateway.snapshot(botSeat(bot));
  reached.length = 0;
  const response = await app.request(`/api/approvals/computer/${bot}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(continuation(toolName, args)),
  });
  expect(response.status).toBe(202);
  // Rien n'atteint l'ordinateur avant la réponse de la personne.
  expect(reached).toEqual([]);
  return carteDe(bot);
}

/** La personne autorise une fois, et la reprise lance l'action. */
async function autoriserUneFois(id: string) {
  const decided = await app.request(`/api/approvals/${id}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision: "allow_once" }),
  });
  expect(decided.status).toBeLessThan(300);
  const continued: { content: string; error?: string }[] = [];
  await service.resume(owner, id, {
    validate: (action) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    continue: async ({ result }) => {
      continued.push(result);
    },
  });
  expect(continued).toHaveLength(1);
  const [only] = continued;
  if (!only) throw new Error("aucune reprise");
  expect("error" in only).toBe(false);
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // « Vigilance renforcée » : une commande, une frappe et une écriture demandent.
  await store.setEnabled(owner, true);
  // Une règle « Demander » pour les navigations, qui sinon passent sans carte.
  await store.policy?.createRule(owner, {
    botId: "*",
    toolRef: "computer_navigate",
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
});

afterAll(async () => {
  const ids = (await store.list(owner)).map((request) => request.id);
  if (ids.length)
    await database
      .delete(workItems)
      .where(
        and(eq(workItems.kind, "approval.resume"), inArray(workItems.key, ids)),
      );
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

describe("une action d'un ordinateur de plus de 2 000 caractères, devant la vraie porte : ce que l'interface reçoit pour sa carte (#804)", () => {
  test("une commande : GET /api/approvals la donne en entier, et « Autoriser une fois » lance exactement ce texte", async () => {
    const bot = `${prefix}-commande`;
    const carte = await demande(bot, "computer_run_command", {
      command: COMMANDE,
    });
    expect(carte.action.args.command).toBe(COMMANDE);

    await autoriserUneFois(carte.id);
    expect(reached).toEqual([
      { path: "/exec", body: expect.objectContaining({ command: COMMANDE }) },
    ]);
    expect(reached[0]?.body.command).toBe(carte.action.args.command);
  });

  test("un texte tapé hors d'un envoi : GET /api/approvals le donne en entier, et « Autoriser une fois » tape exactement ce texte", async () => {
    const bot = `${prefix}-frappe`;
    const carte = await demande(bot, "computer_type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: TEXTE,
    });
    expect(carte.action.args.text).toBe(TEXTE);

    await autoriserUneFois(carte.id);
    expect(reached).toEqual([
      { path: "/type", body: expect.objectContaining({ text: TEXTE }) },
    ]);
  });

  test("un fichier : GET /api/approvals donne son contenu en entier", async () => {
    const bot = `${prefix}-fichier`;
    const carte = await demande(bot, "computer_write_file", {
      path: "rapport.md",
      contents: CONTENU,
    });
    expect(carte.action.args.contents).toBe(CONTENU);
  });

  test("une adresse, sous une règle « Demander » : GET /api/approvals la donne en entier, dans l'appel et dans la cible, et la ligne d'Activité reçoit la cible entière (elle ne dessine que la phrase)", async () => {
    const bot = `${prefix}-adresse`;
    const carte = await demande(bot, "computer_navigate", { url: ADRESSE });
    expect(carte.action.args.url).toBe(ADRESSE);
    expect(carte.action.target.pageUrl).toBe(ADRESSE);

    const [ligne] = (await activity.forBot(owner, bot)).inProgress.filter(
      (item) => item.kind === "approval",
    );
    expect(
      (ligne?.approval?.action.target as { pageUrl?: string } | undefined)
        ?.pageUrl,
    ).toBe(ADRESSE);
  });

  test("un lien suivi, sous une règle « Demander » : GET /api/approvals donne l'adresse du lien entière dans la cible, que l'interface ne dessine pas encore (#819)", async () => {
    const bot = `${prefix}-lien`;
    const carte = await demande(bot, "computer_click", {
      ref: "e2",
      snapshotId: SNAPSHOT.snapshotId,
    });
    expect(carte.action.toolRef).toBe("computer_navigate");
    expect(carte.action.target.pageUrl).toBe(ADRESSE);
  });

  test("sur l'ordinateur de l'agent, une commande : GET /api/approvals la donne en entier, arguments et cible", async () => {
    const bot = `${prefix}-hote`;
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: (candidate) => service.gate(candidate),
      commandPolicy: async () => "ask",
    });
    broker.rememberGrant({
      id: `${bot}-dossier`,
      botId: bot,
      actorId: owner,
      displayName: "Rapports",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: bot,
      actorId: owner,
      auditStore,
      initiator: { kind: "person" },
    }).find((candidate) => candidate.name === "host_run_command");
    if (!tool) throw new Error("host_run_command n'est pas offert");
    const input = { grantId: `${bot}-dossier`, command: COMMANDE };
    const answer = await Promise.race([
      withApprovalContext(continuation("host_run_command", input), () =>
        tool.execute(input),
      ).catch((error: unknown) => error),
      Bun.sleep(1_000).then(() => "en attente du bureau"),
    ]);
    expect(answer).toBeInstanceOf(HeadlessToolSuspension);
    expect(broker.nextDesktopOperation()).toBeNull();

    const carte = await carteDe(bot);
    expect(carte.action.toolRef).toBe("host/run_command");
    expect(carte.action.args.command).toBe(COMMANDE);
    expect(carte.action.target.command).toBe(COMMANDE);
  });
});
