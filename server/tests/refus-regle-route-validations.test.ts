// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  POLICY_NO_RULE_PERMITS,
  policyRefusal,
} from "@openbot/shared/policy-refusal";
import { productName } from "@openbot/shared/product-name";
import { Hono, type MiddlewareHandler } from "hono";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import type {
  ApprovalContinuation,
  ApprovalStore,
} from "../src/approvals/types";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import type { ActionPolicy } from "../src/computer/policy";
import type { PolicyStore } from "../src/computer/policy-store";
import { createComputerRoutes } from "../src/computer/routes";

/**
 * Escouade (#946) : un refus de l'ordinateur, par la route des validations.
 *
 * Tout changement que fait un collègue IA dans une conversation (une commande, un fichier enregistré,
 * un champ, un clic), et une navigation après un contenu tiers lu ou dans une conversation qui
 * demande avant chaque étape, passe par `POST /api/approvals/computer/:botId`. Quand une règle
 * d'action de l'administration le refusait (`ActionRefusedError`, `govern`), ou la politique réseau
 * une navigation (`NavigationRefusedError`), ou l'ordinateur un chemin hors de son espace de travail
 * (`WorkspaceRefusedError`), l'erreur remontait à `onError` : un 500 `request.failed`. La
 * conversation dessinait alors une panne, « Sans succès » ou « Non exécuté », et non « Bloqué ».
 * Les routes directes de l'ordinateur, elles, les rendent en 403, avec la règle (`actionFailure`).
 *
 * Ici, la vraie route des validations, le vrai service, le vrai outil de l'ordinateur et la vraie
 * passerelle avec sa vraie politique : seul l'ordinateur au bout est simulé. Chaque refus répond
 * comme la route directe répond au même appel, et rien n'atteint l'ordinateur. Un refus de la porte
 * des validations reste un 400 (#722, PR 1501), et une panne reste une panne.
 */

const owner = `refus-regle-${randomUUID()}`;
const reached: string[] = [];
/** La politique des règles d'action de l'administration, changée par chaque cas. */
let policy: ActionPolicy = { mode: "enforce", allow: ["true"], deny: [] };
/** Ce que l'ordinateur au bout répond à un enregistrement de fichier. */
let writeAnswer: () => Response = () =>
  Response.json({ path: "notes.txt", bytes: 2 });
const audit: AuditEventInput[] = [];
const auditStore: AuditStore = {
  insert: async (event) => void audit.push(event),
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
  policy: () => policy,
  fetchImpl: (async (url: string) => {
    const path = new URL(url).pathname;
    reached.push(path);
    if (path === "/files/write") return writeAnswer();
    if (path === "/exec")
      return Response.json({
        stdout: "",
        stderr: "",
        exitCode: 0,
        timedOut: false,
        truncated: false,
        elapsedMs: 1,
      });
    return Response.json({ error: `Unexpected ${path}` }, { status: 404 });
  }) as unknown as typeof fetch,
});

/** L'outil de l'ordinateur que la route des validations lance, comme `approvals/wiring.ts` le fait. */
const service = createApprovalService(
  {} as ApprovalStore,
  undefined,
  (_actor, bot, snapshot) => {
    const tool = createHeadlessComputerTools({
      gateway,
      seat: botSeat(bot),
      actor: { id: owner, userId: owner, initiator: { kind: "person" } },
    }).find((candidate) => candidate.definition.name === snapshot.toolName);
    if (!tool) throw new Error("no tool");
    return tool.execute(snapshot.args, {
      toolCallId: snapshot.toolCallId,
      signal: new AbortController().signal,
    });
  },
);

const asOwner: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: owner,
    email: `${owner}@example.test`,
    role: "user",
  });
  await next();
};

const approvals = new Hono<{ Variables: AppVariables }>();
approvals.route("/api/approvals", createApprovalRoutes(service, asOwner));

/** L'appel du collègue IA dans sa conversation, tel que l'app le porte à la route des validations. */
function inConversation(
  bot: string,
  toolName: string,
  args: Record<string, unknown>,
  options: { answered?: boolean } = {},
) {
  const toolCallId = randomUUID();
  const continuation: ApprovalContinuation = {
    runId: randomUUID(),
    threadId: `${owner}-fil-${randomUUID()}`,
    toolCallId,
    toolName,
    args,
    messages: [
      { id: "u1", role: "user", content: "Fais-le" },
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
      // Une étape déjà répondue n'attend plus : la route la refuse (`approval.call_not_waiting`).
      ...(options.answered
        ? [{ id: "t1", role: "tool" as const, content: "ok", toolCallId }]
        : []),
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
  return approvals.request(`/api/approvals/computer/${bot}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(continuation),
  });
}

/** Le même appel, sans conversation : la route directe de l'ordinateur. */
const computer = createComputerRoutes(
  gateway,
  {} as PolicyStore,
  asOwner,
  async () => true,
);
function direct(bot: string, path: string, body: unknown) {
  return computer.request(`http://openbot.test/${bot}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Le statut et le corps d'une réponse. */
async function answer(response: Response) {
  return { status: response.status, body: await response.json() };
}

let bots = 0;
function freshBot() {
  bots += 1;
  return `${owner}-bot-${bots}`;
}

beforeEach(() => {
  policy = { mode: "enforce", allow: ["true"], deny: [] };
  writeAnswer = () => Response.json({ path: "notes.txt", bytes: 2 });
  reached.length = 0;
  audit.length = 0;
});

describe("un refus de l'ordinateur, par la route des validations (#946)", () => {
  test("une commande qu'une règle d'action refuse répond 403 avec sa raison et sa règle, comme la route directe, et rien n'est lancé", async () => {
    const rule = 'intent == "run_command"';
    policy = { mode: "enforce", allow: ["true"], deny: [rule] };
    const command = "rm -rf /tmp/rapport";

    const viaGate = await answer(
      await inConversation(freshBot(), "computer_run_command", { command }),
    );
    expect(viaGate).toEqual({
      status: 403,
      body: {
        error: policyRefusal({ kind: "command", command }, rule),
        rule,
      },
    });
    // Ni le code d'une panne, ni celui d'une demande invalide : un refus.
    expect(viaGate.body).not.toHaveProperty("code");
    expect(reached).toEqual([]);
    // Le registre l'inscrit comme un refus de la règle, quelle que soit la route.
    expect(audit.map((event) => event.eventType)).toEqual([
      "computer.action_refused",
    ]);

    // La route directe répond la même chose au même appel.
    expect(
      await answer(await direct(freshBot(), "/exec", { command })),
    ).toEqual(viaGate);
    expect(reached).toEqual([]);
  });

  test("un clic qu'aucune règle n'autorise répond 403, sans règle à nommer", async () => {
    policy = { mode: "enforce", allow: [], deny: [] };
    const viaGate = await answer(
      await inConversation(freshBot(), "computer_click", {
        ref: "e3",
        snapshotId: 1,
      }),
    );
    expect(viaGate).toEqual({
      status: 403,
      body: { error: POLICY_NO_RULE_PERMITS, rule: null },
    });
    expect(reached).toEqual([]);
  });

  test("une navigation que la politique réseau refuse répond 403 avec sa raison, comme la route directe", async () => {
    const url = "http://10.0.0.8/admin";
    const viaGate = await answer(
      await inConversation(freshBot(), "computer_navigate", { url }),
    );
    expect(viaGate).toEqual({
      status: 403,
      body: {
        error: `That address is inside ${productName()}'s own network, so the Bot can't open it.`,
      },
    });
    expect(reached).toEqual([]);
    expect(
      await answer(await direct(freshBot(), "/navigate", { url })),
    ).toEqual(viaGate);
  });

  test("un fichier que l'ordinateur refuse hors de son espace de travail répond 403 avec sa raison, comme la route directe", async () => {
    const refusal = "That path is outside the workspace.";
    writeAnswer = () => Response.json({ error: refusal }, { status: 403 });
    const args = { path: "../../etc/passwd", contents: "x" };
    const viaGate = await answer(
      await inConversation(freshBot(), "computer_write_file", args),
    );
    expect(viaGate).toEqual({ status: 403, body: { error: refusal } });
    expect(
      await answer(await direct(freshBot(), "/files/write", args)),
    ).toEqual(viaGate);
  });

  test("un refus de la porte des validations reste un 400, que l'app reconnaît à sa phrase (#722)", async () => {
    const response = await inConversation(
      freshBot(),
      "computer_run_command",
      { command: "ls" },
      { answered: true },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "approval.call_not_waiting",
    });
    expect(reached).toEqual([]);
  });

  test("une panne de l'ordinateur reste une panne : 500, jamais un refus", async () => {
    writeAnswer = () =>
      Response.json({ error: "Disk is full." }, { status: 500 });
    const response = await inConversation(freshBot(), "computer_write_file", {
      path: "notes.txt",
      contents: "x",
    });
    expect(response.status).toBe(500);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.code).toBe("request.failed");
    expect(body).not.toHaveProperty("rule");
  });
});
