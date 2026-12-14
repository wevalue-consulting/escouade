// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#803, suite de #794) : aucune ligne du registre ne garde en clair un secret que la carte
 * de validation masque.
 *
 * Depuis #794, les lignes `computer.*` d'une action de l'ordinateur masquent un secret dans l'adresse
 * de la page et dans la commande, comme la carte (`maskSecretsInText`, `[private value]`). Les lignes
 * `approval.*` de la même action gardaient l'adresse en clair (`targetSubject`) : un clic sur une
 * page dont l'adresse porte un jeton le laissait lisible au registre et dans ses exports. Le sujet
 * de ces lignes est maintenant masqué champ par champ, comme la carte masque sa cible ; de même le
 * nom de l'élément et le chemin du fichier dans les lignes `computer.*`, et le dossier et le fichier
 * dans celles de l'ordinateur de la personne (`host_access`).
 *
 * Le rejeu des règles et celui des consignes du relecteur montrent ce sujet masqué, et décident
 * comme avant : ni l'un ni l'autre ne lit le sujet pour décider.
 */
import { describe, expect, test } from "bun:test";
import { requestOf, reviewAction } from "../src/approvals/policy";
import { backtestGuidance } from "../src/approvals/reviewer-guidance";
import { backtestApprovalRules } from "../src/approvals/rule-backtest";
import { equivalenceOf } from "../src/approvals/service";
import {
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalGate,
  type ApprovalRecord,
  approvalAction,
  approvalPreview,
  targetSubject,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEvent, AuditEventInput } from "../src/audit";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotResult } from "../src/computer/schema";
import { createHostAccessBroker } from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";

/** Une page dont l'adresse porte un jeton, et ce que la carte en montre. */
const PAGE = "https://intranet.example.org/rapports?token=zz803page";
const PAGE_MASQUEE =
  "https://intranet.example.org/rapports?token=[private value]";

describe("le sujet des lignes approval.* (#803)", () => {
  test("une action de l'ordinateur : la page et le fichier, tels que la carte les montre", () => {
    const target = {
      pageUrl: PAGE,
      element: { ref: "e1", role: "button", name: "Ajouter une ligne" },
      snapshotId: 9,
      filePath: "exports/api_key=zz803fichier.csv",
    };
    const subject = targetSubject(target);

    expect(subject).toEqual({
      page: PAGE_MASQUEE,
      file: "exports/api_key=[private value]",
    });
    // Ce que la carte montre de la même cible, champ pour champ.
    const card = approvalPreview(target) as typeof target;
    expect(subject.page).toBe(card.pageUrl);
    expect(subject.file).toBe(card.filePath);
    expect(JSON.stringify(subject)).not.toContain("zz803");
  });

  test("une action sur l'ordinateur de la personne : le fichier, la commande et le dossier aussi", () => {
    const target = {
      grantId: "grant-803",
      displayName: "Coffre token: zz803dossier",
      relativePath: "notes/password=zz803chemin.txt",
      command: 'curl -H "Authorization: Bearer zz803porteur" https://x.example',
    };
    const subject = targetSubject(target);

    expect(subject).toEqual({
      file: "notes/password=[private value]",
      command:
        'curl -H "Authorization: Bearer [private value] https://x.example',
      folder: "Coffre token: [private value]",
    });
    const card = approvalPreview(target) as typeof target;
    expect(subject.file).toBe(card.relativePath);
    expect(subject.command).toBe(card.command);
    expect(subject.folder).toBe(card.displayName);
    expect(JSON.stringify(subject)).not.toContain("zz803");
  });

  test("sans secret, le sujet est le même qu'avant", () => {
    expect(
      targetSubject({
        pageUrl: "https://intranet.example.org/rapports?trimestre=4",
        filePath: "exports/rapport.csv",
      }),
    ).toEqual({
      page: "https://intranet.example.org/rapports?trimestre=4",
      file: "exports/rapport.csv",
    });
    expect(
      targetSubject({
        grantId: "grant-803",
        displayName: "Rapports",
        relativePath: "notes.txt",
        command: "wc -c notes.txt",
      }),
    ).toEqual({
      file: "notes.txt",
      command: "wc -c notes.txt",
      folder: "Rapports",
    });
  });
});

/** Un clic sur une page de l'intranet, comme la porte l'a vu, et la personne qui a dit oui. */
function clic(key: string, pageUrl: string, minute: number) {
  const owner = "personne-803";
  const bot = "bot-803";
  const target = {
    pageUrl,
    element: { ref: "e1", role: "button", name: "Ajouter une ligne" },
    snapshotId: 9,
  };
  const outcome = { behaviour: "ask" as const, source: "default" as const };
  const at = new Date(Date.UTC(2026, 11, 9, 10, minute));
  /** La ligne de la porte, telle que `recordDecision` l'écrit. */
  const row: AuditEvent = {
    id: `audit-${key}`,
    actorUserId: owner,
    initiatorKind: "person",
    initiatorId: null,
    eventType: "approval.evaluated",
    targetType: "approval",
    targetId: "computer_click",
    createdAt: at.toISOString(),
    payload: {
      decidedBy: "policy",
      bot,
      tool: "computer_click",
      effect: "write",
      scope: "intranet.example.org",
      ...targetSubject(target),
      outcome: { ...outcome, reason: "Ask before making changes." },
      call: { runId: `run-${key}`, toolCallId: `call-${key}` },
    },
  };
  const continuation: ApprovalContinuation = {
    runId: `run-${key}`,
    threadId: `thread-${key}`,
    toolCallId: `call-${key}`,
    toolName: "computer_click",
    args: { ref: "e1", snapshotId: 9 },
    messages: [
      { id: "u1", role: "user", content: "Ajoute une ligne au rapport." },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
  /** La demande, avec l'action entière, telle que la porte l'a gardée. */
  const request: ApprovalRecord = {
    id: `request-${key}`,
    ownerUserId: owner,
    action: {
      actorId: owner,
      botId: bot,
      toolRef: "computer_click",
      effect: "write",
      scope: "intranet.example.org",
      args: { ref: "e1", snapshotId: 9 },
      target,
      continuation,
      runId: `run-${key}`,
      threadId: `thread-${key}`,
      toolCallId: `call-${key}`,
      actionDigest: `digest-${key}`,
      policy: { ...outcome, reason: "Ask before making changes." },
    },
    status: "completed",
    decision: "allow_once",
    result: null,
    createdAt: new Date(at.getTime() + 1_000),
    decidedAt: new Date(at.getTime() + 60_000),
    consumedAt: null,
    completedAt: null,
  };
  return { row, request };
}

describe("les empreintes d'une demande restent sur l'action entière (#803)", () => {
  test("deux clics dont seule la page diffère par son jeton n'ont ni la même empreinte, ni la même équivalence", () => {
    const candidate = (pageUrl: string): ApprovalCandidate => ({
      actorId: "personne-803",
      botId: "bot-803",
      toolRef: "computer_click",
      effect: "write",
      scope: "intranet.example.org",
      args: { ref: "e1", snapshotId: 9 },
      target: {
        pageUrl,
        element: { ref: "e1", role: "button", name: "Ajouter une ligne" },
        snapshotId: 9,
      },
      continuation: {
        runId: "run-803",
        threadId: "thread-803",
        toolCallId: "call-803",
        toolName: "computer_click",
        args: { ref: "e1", snapshotId: 9 },
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
    });
    const un = candidate(PAGE);
    const autre = candidate(
      "https://intranet.example.org/rapports?token=zz803autre",
    );
    // Le registre les nomme de même ; un accord donné pour l'un ne sert pas à l'autre.
    expect(targetSubject(un.target)).toEqual(targetSubject(autre.target));
    expect(approvalAction(un).actionDigest).not.toBe(
      approvalAction(autre).actionDigest,
    );
    expect(equivalenceOf(un)).not.toBe(equivalenceOf(autre));
  });
});

describe("le rejeu des règles sur le sujet masqué (#803)", () => {
  test("il montre la page masquée, de la ligne comme de la demande, et décide comme sans jeton", () => {
    const rules = [
      {
        botId: "bot-803",
        toolRef: "computer_click",
        effect: "*",
        scope: "*",
        behaviour: "allow" as const,
      },
    ];
    const avecJeton = [
      clic("ligne", PAGE, 1),
      // Une demande dont la ligne n'est pas dans la tranche lue : rejouée seule.
      clic("seule", PAGE, 2),
    ];
    const report = backtestApprovalRules(
      rules,
      [avecJeton[0]!.row],
      avecJeton.map((action) => action.request),
    );
    const propre = [
      clic("ligne", "https://intranet.example.org/rapports", 1),
      clic("seule", "https://intranet.example.org/rapports", 2),
    ];
    const sansJeton = backtestApprovalRules(
      rules,
      [propre[0]!.row],
      propre.map((action) => action.request),
    );

    // Les mêmes décisions : le rejeu ne lit pas le sujet.
    const { changes, ...counts } = report;
    const { changes: changesSansJeton, ...countsSansJeton } = sansJeton;
    expect(counts).toEqual(countsSansJeton);
    expect(counts).toMatchObject({ scanned: 2, removedAsks: 2 });
    expect(changes.map((change) => change.subject)).toEqual([
      { page: PAGE_MASQUEE },
      { page: PAGE_MASQUEE },
    ]);
    expect(JSON.stringify(report)).not.toContain("zz803");
    expect(changesSansJeton).toHaveLength(2);
  });
});

describe("le rejeu des consignes du relecteur sur le sujet masqué (#803)", () => {
  test("la ligne nomme la page masquée ; le relecteur rejoué lit l'action comme la porte la lui a donnée", async () => {
    const { request } = clic("consigne", PAGE, 3);
    const guidance = "Demande avant tout clic sur l'intranet.";
    const prompts: string[] = [];
    const answer = JSON.stringify({
      verdict: "proceed",
      preApproved: true,
      reason: "La personne l'a demandé.",
      safety: "none",
    });
    const report = await backtestGuidance({
      guidance,
      sample: [request],
      skippedSafety: 0,
      review: async (prompt) => {
        prompts.push(prompt);
        return answer;
      },
      viewerId: "quelqu-un-d-autre",
      rulesFor: async () => ({ team: [], personal: [] }),
    });

    expect(report).toMatchObject({ sample: 1, reviewed: 1, agreed: 1 });
    expect(report.rows[0]?.subject).toEqual({ page: PAGE_MASQUEE });
    expect(JSON.stringify(report)).not.toContain("zz803");

    // Le même appel que la porte aurait fait pour cette action, mot pour mot.
    const atTheGate: string[] = [];
    await reviewAction({
      model: async (prompt) => {
        atTheGate.push(prompt);
        return answer;
      },
      candidate: request.action,
      request: requestOf(request.action.continuation?.messages),
      guidance,
    });
    expect(prompts).toEqual(atTheGate);
  });
});

const SNAPSHOT: SnapshotResult = {
  snapshotId: 9,
  url: PAGE,
  title: "Rapports",
  truncated: false,
  elements: [
    { ref: "e1", role: "button", name: "Copier token: zz803nom" },
    { ref: "e2", role: "button", name: "Ajouter une ligne" },
  ],
};
const SEAT = botSeat("bot-803");
const ACTOR = { id: "personne-803" };

/** Un ordinateur qui répond, une porte qui note ce qu'on lui présente et laisse passer. */
async function ordinateur() {
  const rows: AuditEventInput[] = [];
  const asked: ApprovalCandidate[] = [];
  const provider: ComputerProvider = {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/snapshot") return Response.json(SNAPSHOT);
    const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string };
    if (path === "/click")
      return Response.json({ action: "click", url: PAGE, elapsedMs: 1 });
    if (path === "/files/write")
      return Response.json({ path: body.path, bytes: 2, appended: false });
    return Response.json({ error: `Unexpected ${path}` }, { status: 404 });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    return undefined;
  };
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async (event) => void rows.push(event) },
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate,
  });
  await gateway.snapshot(SEAT);
  return { gateway, rows, asked };
}

function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-803",
    threadId: "thread-803",
    toolCallId: "call-803",
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

describe("les lignes computer.* de la même action (#803)", () => {
  test("un clic : le nom de l'élément et la page masqués au registre, entiers pour la porte", async () => {
    const { gateway, rows, asked } = await ordinateur();
    const args = { ref: "e1", snapshotId: 9 };
    await withApprovalContext(continuation("computer_click", args), () =>
      gateway.click(SEAT, ACTOR, args),
    );

    // La porte, et donc la carte et la règle, reçoit l'élément et la page tels qu'ils sont.
    expect(asked).toHaveLength(1);
    expect(asked[0]?.target).toMatchObject({
      pageUrl: PAGE,
      element: { name: "Copier token: zz803nom" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: {
        action: "computer_click",
        page: PAGE_MASQUEE,
        element: { role: "button", name: "Copier token: [private value]" },
      },
    });
    // Les lignes approval.* de la même action, bâties sur la cible que la porte a reçue.
    expect(targetSubject(asked[0]?.target)).toEqual({ page: PAGE_MASQUEE });
    expect(JSON.stringify(rows)).not.toContain("zz803");
  });

  test("sans secret dans son nom, l'élément est au registre tel quel", async () => {
    const { gateway, rows } = await ordinateur();
    const args = { ref: "e2", snapshotId: 9 };
    await withApprovalContext(continuation("computer_click", args), () =>
      gateway.click(SEAT, ACTOR, args),
    );

    expect(rows[0]?.payload).toMatchObject({
      element: { role: "button", name: "Ajouter une ligne" },
    });
  });

  test("une écriture de fichier : le chemin masqué au registre, entier pour la porte et l'ordinateur", async () => {
    const { gateway, rows, asked } = await ordinateur();
    const args = {
      path: "exports/api_key=zz803chemin.csv",
      contents: "trimestre;total\n",
    };
    const written = await withApprovalContext(
      continuation("computer_write_file", args),
      () => gateway.writeFile(SEAT, ACTOR, args),
    );

    expect(written).toMatchObject({ path: "exports/api_key=zz803chemin.csv" });
    expect(asked[0]?.target).toMatchObject({
      filePath: "exports/api_key=zz803chemin.csv",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: {
        action: "computer_write_file",
        file: "exports/api_key=[private value]",
      },
    });
    expect(targetSubject(asked[0]?.target)).toMatchObject({
      file: "exports/api_key=[private value]",
    });
    expect(JSON.stringify(rows)).not.toContain("zz803");
  });
});

describe("les lignes host_access de la même action (#803)", () => {
  test("une écriture dans un dossier de la personne : le dossier et le fichier masqués au registre, entiers pour la porte", async () => {
    const asked: ApprovalCandidate[] = [];
    const rows: AuditEventInput[] = [];
    const broker = createHostAccessBroker(Date.now, {
      approvalGate: async (candidate) => {
        asked.push(candidate);
        return undefined;
      },
    });
    broker.rememberGrant({
      id: "grant-803",
      botId: "bot-803",
      actorId: "personne-803",
      displayName: "Coffre token: zz803dossier",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: "bot-803",
      actorId: "personne-803",
      auditStore: { insert: async (event) => void rows.push(event) },
      initiator: { kind: "person" },
    }).find((candidate) => candidate.name === "host_write_file");
    if (!tool) throw new Error("host_write_file n'est pas offert");

    const writing = tool.execute({
      grantId: "grant-803",
      path: "notes/password=zz803chemin.txt",
      content: "à relire\n",
    });
    let operation: { operationId: string; relativePath?: string } | undefined;
    for (let attempt = 0; attempt < 50 && !operation; attempt++) {
      operation = broker.nextDesktopOperation()?.operations[0];
      if (!operation) await Bun.sleep(1);
    }
    if (!operation) throw new Error("le bureau n'a reçu aucune opération");
    broker.resolveDesktopOperation({
      operationId: operation.operationId,
      ok: true,
      result: { written: true },
    });
    await writing;

    // Le bureau et la porte reçoivent le chemin et le dossier tels qu'ils sont.
    expect(operation.relativePath).toBe("notes/password=zz803chemin.txt");
    expect(asked[0]?.target).toMatchObject({
      displayName: "Coffre token: zz803dossier",
      relativePath: "notes/password=zz803chemin.txt",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_allowed",
      targetType: "host_access",
      payload: {
        action: "host/write_file",
        folder: "Coffre token: [private value]",
        file: "notes/password=[private value]",
      },
    });
    expect(targetSubject(asked[0]?.target)).toEqual({
      file: "notes/password=[private value]",
      folder: "Coffre token: [private value]",
    });
    expect(JSON.stringify(rows)).not.toContain("zz803");
  });
});
