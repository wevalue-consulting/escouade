// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#818, suite de #803) : aucune ligne du registre, ancienne ou nouvelle, ne montre en clair
 * un secret que la carte de validation masque.
 *
 * - Le masque est idempotent : une ligne déjà masquée à l'écriture se relit telle quelle, sans
 *   devenir `token=[private value] value]`.
 * - Les lignes écrites avant #794 et #803 sont masquées à la lecture (`sansSecretEnClair`), champ par
 *   champ, comme les lignes d'après le sont à l'écriture. Seuls les champs que la carte montre, sur les
 *   lignes d'une action, changent.
 * - La portée d'une action (pour un fichier, le dossier de son chemin) est masquée au registre
 *   seulement : l'essai d'une règle la lit masquée, de la ligne comme de la demande, et rapproche
 *   toujours les deux.
 * - Le message d'erreur (`failure`) et la raison d'un refus (`reason`) d'une action d'un ordinateur
 *   sont masqués à l'écriture ; le collègue IA reçoit l'erreur entière.
 * - Escouade (#827) : l'essai d'une règle masque aussi le sujet d'une ligne passée telle qu'en base,
 *   et l'aperçu d'une liste réseau compte une visite masquée sous son propre site, ou la saute quand
 *   on ne peut pas savoir lequel (revue de la PR 969).
 *
 * `registre-masque-lecture.integration.test.ts` tient la lecture et l'écriture sur la vraie base :
 * le lecteur du registre, son export CSV, « Ce qui se passerait », le rapport des refus, et les
 * lignes que la vraie porte écrit.
 */
import { describe, expect, test } from "bun:test";
import {
  isFixedOutcome,
  SECRET_HIDDEN_ON_CARD,
} from "@openbot/shared/approval-outcomes";
import { destinationOf } from "../src/admin/controls";
import { siteOfVisit } from "../src/admin/network-replay";
import { backtestGuidance } from "../src/approvals/reviewer-guidance";
import { backtestApprovalRules } from "../src/approvals/rule-backtest";
import {
  type ApprovalContinuation,
  type ApprovalGate,
  type ApprovalRecord,
  ApprovalRefusedError,
  maskSecretsInText,
  messageAuRegistre,
  targetSubject,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEvent, AuditEventInput } from "../src/audit";
import { sansSecretEnClair } from "../src/audit-secrets-masques";
import { botSeat } from "../src/computer/computer-key";
import {
  type ComputerGateway,
  createComputerGateway,
} from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotResult } from "../src/computer/schema";
import {
  type HostAccessBroker,
  HostAccessRefusedError,
} from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";

describe("le masque est idempotent (#818)", () => {
  const TEXTES = [
    "https://intranet.example.org/rapports?token=zz818a&page=2",
    "https://intranet.example.org/rapports?access_token=zz818b;x=1",
    'curl -H "Authorization: Bearer zz818c" https://api.example.org',
    "password: zz818d; secret=zz818e api_key=zz818f",
    "Bearer token=zz818g",
    "token= Bearer zz818h",
    "TOKEN=zz818i",
    "exports/api_key=zz818j/rapport.csv",
    "Coffre token: zz818k",
    "token=zz818l[private value]",
    "Bearer  zz818m",
    "rien à masquer ici",
  ];

  test("masqué deux fois, un texte est masqué comme une fois", () => {
    for (const texte of TEXTES) {
      const une = maskSecretsInText(texte);
      expect(maskSecretsInText(une)).toBe(une);
      expect(maskSecretsInText(maskSecretsInText(une))).toBe(une);
    }
  });

  test("un masque déjà posé reste tel quel, et un secret à côté est masqué", () => {
    for (const masque of [
      "token=[private value]",
      "https://intranet.example.org/rapports?token=[private value]",
      'curl -H "Authorization: Bearer [private value] https://api.example.org',
      "password: [private value]; secret=[private value]",
      "Bearer [private value]",
    ])
      expect(maskSecretsInText(masque)).toBe(masque);
    expect(maskSecretsInText("token=[private value] password=zz818n")).toBe(
      "token=[private value] password=[private value]",
    );
  });

  test("une valeur qui commence comme le masque, sans l'être, est masquée", () => {
    expect(maskSecretsInText("token=[privatezz818o")).toBe(
      "token=[private value]",
    );
    expect(maskSecretsInText("Bearer [private_value]zz818p")).toBe(
      "Bearer [private value]",
    );
    // #844 : l'option qui suit `Bearer` emporte son mot, s'il n'est pas déjà masqué.
    expect(maskSecretsInText("http -A Bearer -a [privatezz844")).toBe(
      "http -A Bearer [private value]",
    );
  });

  // #844 : un masque déjà posé ne cache plus ce qui le suit dans du code.
  test("après un masque déjà posé, la valeur de repli et le commentaire sont masqués", () => {
    expect(maskSecretsInText('token = [private value] || "zz844abc"')).toBe(
      "token = [private value]",
    );
    expect(maskSecretsInText("export TOKEN=[private value] # ou zz844")).toBe(
      "export TOKEN=[private value]",
    );
  });

  test("sans secret, le texte ne change pas", () => {
    expect(maskSecretsInText("https://intranet.example.org/rapports")).toBe(
      "https://intranet.example.org/rapports",
    );
  });
});

/** Une ligne du registre telle qu'une version d'avant l'a écrite. */
function ligne(
  eventType: string,
  targetType: string,
  payload: Record<string, unknown>,
): AuditEvent {
  return {
    id: crypto.randomUUID(),
    actorUserId: "personne-818",
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType,
    targetId: null,
    payload,
    createdAt: new Date().toISOString(),
  };
}

const PAGE = "https://intranet.example.org/rapports?token=zz818page";
const PAGE_MASQUEE =
  "https://intranet.example.org/rapports?token=[private value]";

describe("à la lecture, une ligne d'avant #794 et #803 (#818)", () => {
  test("la décision de la porte et la réponse de la personne : la page, le fichier, la commande, le dossier et la portée", () => {
    const outcome = { behaviour: "ask", source: "default", reason: "Ask." };
    for (const eventType of ["approval.evaluated", "approval.person_decided"]) {
      const avant = ligne(eventType, "approval", {
        decidedBy: "policy",
        bot: "bot-818",
        tool: "computer_write_file",
        effect: "write",
        scope: "exports/api_key=zz818dossier",
        file: "exports/api_key=zz818dossier/rapport.csv",
        page: PAGE,
        command: "curl -H 'Authorization: Bearer zz818porteur' x",
        folder: "Coffre token: zz818coffre",
        outcome,
      });
      const lu = sansSecretEnClair(avant);

      expect(lu.payload).toEqual({
        decidedBy: "policy",
        bot: "bot-818",
        tool: "computer_write_file",
        effect: "write",
        scope: "exports/api_key=[private value]",
        file: "exports/api_key=[private value]",
        page: PAGE_MASQUEE,
        command: "curl -H 'Authorization: Bearer [private value] x",
        folder: "Coffre token: [private value]",
        outcome,
      });
      // La ligne en base n'est pas touchée.
      expect(JSON.stringify(avant)).toContain("zz818");
      expect(JSON.stringify(lu)).not.toContain("zz818");
    }
  });

  test("une action de l'ordinateur du collègue IA : la page, la commande, le fichier, le nom de l'élément, l'erreur", () => {
    const decision = {
      allowed: true,
      mode: "enforce",
      source: "policy",
      // L'expression de l'administrateur reste telle qu'il l'a écrite.
      rule: 'contains(page.url, "token=zz818regle")',
      carriedOut: true,
    };
    const lu = sansSecretEnClair(
      ligne("computer.action_failed", "computer", {
        action: "computer_click",
        bot: "bot-818",
        page: PAGE,
        ref: "e1",
        command: "export API_KEY=zz818commande",
        file: "exports/password=zz818fichier.csv",
        element: { role: "button", name: "Copier token: zz818nom" },
        failure: `Navigation to ${PAGE} failed.`,
        attempt: "a-818",
        decision,
      }),
    );

    expect(lu.payload).toEqual({
      action: "computer_click",
      bot: "bot-818",
      page: PAGE_MASQUEE,
      ref: "e1",
      command: "export API_KEY=[private value]",
      file: "exports/password=[private value]",
      element: { role: "button", name: "Copier token: [private value]" },
      failure: `Navigation to ${PAGE_MASQUEE} failed.`,
      attempt: "a-818",
      decision,
    });
  });

  test("une action dans un dossier de l'ordinateur de l'agent : le dossier, le fichier, la commande, la raison", () => {
    for (const [eventType, champ] of [
      ["computer.action_refused", "reason"],
      ["computer.action_failed", "failure"],
      ["computer.action_stopped", "failure"],
      ["computer.action_allowed", "reason"],
    ] as const) {
      const lu = sansSecretEnClair(
        ligne(eventType, "host_access", {
          action: "host/run_command",
          bot: "bot-818",
          grant: "grant-818",
          folder: "Coffre secret=zz818dossier",
          file: "notes/token=zz818chemin.txt",
          command: "cat notes/token=zz818chemin.txt",
          refusal: "person_declined",
          [champ]: "cat: notes/token=zz818chemin.txt: refusé",
        }),
      );

      expect(lu.payload).toEqual({
        action: "host/run_command",
        bot: "bot-818",
        grant: "grant-818",
        folder: "Coffre secret=[private value]",
        file: "notes/token=[private value]",
        command: "cat notes/token=[private value]",
        refusal: "person_declined",
        [champ]: "cat: notes/token=[private value] refusé",
      });
    }
  });

  test("le retrait d'un accord pour la conversation : sa portée ; une règle écrite par une personne, telle quelle", () => {
    const accord = sansSecretEnClair(
      ligne("approval.rule_changed", "approval_rule", {
        change: "revoked",
        layer: "conversation",
        rule: {
          botId: "bot-818",
          toolRef: "computer_write_file",
          effect: "write",
          scope: "exports/api_key=zz818accord",
        },
        threadId: "fil-818",
      }),
    );
    expect(accord.payload.rule).toEqual({
      botId: "bot-818",
      toolRef: "computer_write_file",
      effect: "write",
      scope: "exports/api_key=[private value]",
    });
    expect(accord.payload.threadId).toBe("fil-818");

    const regle = ligne("approval.rule_changed", "approval_rule", {
      change: "created",
      layer: "team",
      rule: { scope: "exports/token=*", behaviour: "ask" },
    });
    expect(sansSecretEnClair(regle)).toBe(regle);
  });

  test("« Ce qui se passerait » sur une ligne : l'action recopiée ; sur une question tapée, telle quelle", () => {
    const action = {
      bot: "bot-818",
      surface: "computer",
      intent: "activate",
      host: "intranet.example.org",
      label: "Copier token: zz818libelle",
      command: "export API_KEY=zz818commande",
      file: "exports/password=zz818fichier.csv",
    };
    const surLaLigne = sansSecretEnClair(
      ligne("what_if.checked", "what_if", {
        from: "audit_row",
        eventId: "e-818",
        action,
        outcome: "allowed",
      }),
    );
    expect(surLaLigne.payload).toEqual({
      from: "audit_row",
      eventId: "e-818",
      action: {
        ...action,
        label: "Copier token: [private value]",
        command: "export API_KEY=[private value]",
        file: "exports/password=[private value]",
      },
      outcome: "allowed",
    });

    const question = ligne("what_if.checked", "what_if", {
      from: "question",
      question: "Et avec token=zz818tape ?",
      action,
    });
    expect(sansSecretEnClair(question)).toBe(question);
  });

  test("une ligne déjà masquée, ou sans secret, est rendue telle quelle", () => {
    const masquee = ligne("approval.evaluated", "approval", {
      scope: "exports/api_key=[private value]",
      file: "exports/api_key=[private value]",
      page: PAGE_MASQUEE,
    });
    expect(sansSecretEnClair(masquee)).toBe(masquee);
    const action = ligne("computer.action_failed", "computer", {
      page: PAGE_MASQUEE,
      element: { role: "button", name: "Copier token: [private value]" },
      failure: `Navigation to ${PAGE_MASQUEE} failed.`,
    });
    expect(sansSecretEnClair(action)).toBe(action);
    const propre = ligne("computer.action_allowed", "computer", {
      page: "https://intranet.example.org/rapports",
      element: "not in the current snapshot",
    });
    expect(sansSecretEnClair(propre)).toBe(propre);
  });

  test("une ligne d'un autre type passe telle quelle, même avec un champ du même nom", () => {
    for (const autre of [
      ligne("computer.help_requested", "computer", {
        reason: "Connecte-toi avec token=zz818aide",
      }),
      ligne("agent.escalation_failed", "agent", {
        failure: "token=zz818question",
      }),
      ligne("mcp.call_failed", "mcp_tool", { page: PAGE }),
    ])
      expect(sansSecretEnClair(autre)).toBe(autre);
  });
});

/** Une écriture dans un dossier au nom secret, comme la porte l'a vue, et la personne qui a dit oui. */
function ecriture(key: string, minute: number) {
  const owner = "personne-818";
  const bot = "bot-818";
  const scope = "exports/api_key=zz818dossier";
  const target = { filePath: `${scope}/rapport.csv` };
  const at = new Date(Date.UTC(2026, 11, 9, 10, minute));
  const outcome = { behaviour: "ask" as const, source: "default" as const };
  const continuation: ApprovalContinuation = {
    runId: `run-${key}`,
    threadId: `thread-${key}`,
    toolCallId: `call-${key}`,
    toolName: "computer_write_file",
    args: { path: target.filePath, contents: "x" },
    messages: [{ id: "u1", role: "user", content: "Écris le rapport." }],
    state: {},
    context: [],
    forwardedProps: {},
  };
  /** La ligne de la porte, telle qu'une version d'avant #818 l'écrivait : portée en clair. */
  const row: AuditEvent = {
    id: `audit-${key}`,
    actorUserId: owner,
    initiatorKind: "person",
    initiatorId: null,
    eventType: "approval.evaluated",
    targetType: "approval",
    targetId: "computer_write_file",
    createdAt: at.toISOString(),
    payload: {
      decidedBy: "policy",
      bot,
      tool: "computer_write_file",
      effect: "write",
      scope,
      ...targetSubject(target),
      outcome: { ...outcome, reason: "Ask before making changes." },
    },
  };
  const request: ApprovalRecord = {
    id: `request-${key}`,
    ownerUserId: owner,
    action: {
      actorId: owner,
      botId: bot,
      toolRef: "computer_write_file",
      effect: "write",
      scope,
      args: continuation.args,
      target,
      continuation,
      runId: `run-${key}`,
      threadId: `thread-${key}`,
      // Un autre appel que celui de la ligne : seuls la personne, le collègue IA, l'outil, la portée
      // et l'heure les rapprochent.
      toolCallId: `autre-${key}`,
      actionDigest: `digest-${key}`,
      policy: { ...outcome, reason: "Ask before making changes." },
    },
    status: "completed",
    decision: "deny",
    result: null,
    createdAt: new Date(at.getTime() + 1_000),
    decidedAt: new Date(at.getTime() + 60_000),
    consumedAt: null,
    completedAt: null,
  };
  return { row, request };
}

describe("l'essai d'une règle sur la portée masquée (#818)", () => {
  const regle = {
    botId: "bot-818",
    toolRef: "computer_write_file",
    effect: "*",
    scope: "exports/*",
    behaviour: "allow" as const,
  };

  test("la ligne, lue masquée, et sa demande, portée entière, se rapprochent : une seule action", () => {
    const { row, request } = ecriture("paire", 1);
    const report = backtestApprovalRules(
      [regle],
      [sansSecretEnClair(row)],
      [request],
    );

    expect(report).toMatchObject({
      scanned: 1,
      matched: 1,
      removedAsks: 1,
      removedDenied: 1,
    });
    expect(report.changes[0]).toMatchObject({
      scope: "exports/api_key=[private value]",
      subject: { file: "exports/api_key=[private value]" },
      person: "deny",
    });
    expect(JSON.stringify(report)).not.toContain("zz818");
  });

  test("une ligne passée en base telle quelle, et une demande seule, nomment la portée masquée", () => {
    const paire = ecriture("brute", 2);
    const seule = ecriture("seule", 30);
    const report = backtestApprovalRules(
      [regle],
      [paire.row],
      [paire.request, seule.request],
    );

    expect(report).toMatchObject({ scanned: 2, matched: 2, removedAsks: 2 });
    expect(report.changes.map((change) => change.scope)).toEqual([
      "exports/api_key=[private value]",
      "exports/api_key=[private value]",
    ]);
    expect(JSON.stringify(report)).not.toContain("zz818");
  });

  test("le banc des consignes du relecteur nomme la portée masquée", async () => {
    const { request } = ecriture("consigne", 3);
    const report = await backtestGuidance({
      guidance: "Demande avant toute écriture.",
      sample: [request],
      skippedSafety: 0,
      review: async () =>
        JSON.stringify({
          verdict: "ask",
          preApproved: false,
          reason: "Une écriture.",
          safety: "none",
        }),
      viewerId: "quelqu-un-d-autre",
      rulesFor: async () => ({ team: [], personal: [] }),
    });

    expect(report.rows[0]?.scope).toBe("exports/api_key=[private value]");
    expect(JSON.stringify(report)).not.toContain("zz818");
  });
});

const SNAPSHOT: SnapshotResult = {
  snapshotId: 9,
  url: PAGE,
  title: "Rapports",
  truncated: false,
  elements: [{ ref: "e1", role: "button", name: "Ajouter une ligne" }],
};
const SEAT = botSeat("bot-818");
const ACTOR = { id: "personne-818" };
const ERREUR = `Could not open ${PAGE}: connection refused`;

/** Un ordinateur dont le clic échoue en citant l'adresse de la page, et une porte qui laisse passer. */
async function ordinateurEnPanne(
  approvalGate: ApprovalGate = async () => undefined,
) {
  const rows: AuditEventInput[] = [];
  const provider: ComputerProvider = {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
  };
  const fetchImpl = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/snapshot") return Response.json(SNAPSHOT);
    return Response.json({ error: ERREUR }, { status: 500 });
  }) as unknown as typeof fetch;
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async (event) => void rows.push(event) },
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate,
  });
  await gateway.snapshot(SEAT);
  return { gateway, rows };
}

/** Un clic sur « Ajouter une ligne », dans une conversation, et l'erreur qu'il rend. */
async function clic(gateway: ComputerGateway): Promise<unknown> {
  const args = { ref: "e1", snapshotId: 9 };
  const continuation: ApprovalContinuation = {
    runId: "run-818",
    threadId: "thread-818",
    toolCallId: "call-818",
    toolName: "computer_click",
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
  return withApprovalContext(continuation, () =>
    gateway.click(SEAT, ACTOR, args),
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("l'essai d'une règle sur une ligne passée telle qu'en base, sujet en clair (#827)", () => {
  test("le sujet d'une ligne d'avant #803, page, fichier, commande et dossier, est nommé masqué", () => {
    const { row } = ecriture("sujet-brut", 4);
    // Telle qu'une version d'avant #803 l'écrivait : le sujet en clair, sans `targetSubject`.
    const brute: AuditEvent = {
      ...row,
      payload: {
        ...row.payload,
        file: "exports/api_key=zz827fichier/rapport.csv",
        page: "https://intranet.example.org/rapports?token=zz827page",
        command: 'curl -H "Authorization: Bearer zz827porteur" https://x',
        folder: "Coffre secret=zz827dossier",
      },
    };
    const report = backtestApprovalRules(
      [
        {
          botId: "bot-818",
          toolRef: "computer_write_file",
          effect: "*",
          scope: "exports/*",
          behaviour: "allow",
        },
      ],
      [brute],
      [],
    );

    expect(report).toMatchObject({ scanned: 1, matched: 1, removedAsks: 1 });
    expect(report.changes[0]?.subject).toEqual({
      file: "exports/api_key=[private value]",
      page: "https://intranet.example.org/rapports?token=[private value]",
      command: 'curl -H "Authorization: Bearer [private value] https://x',
      folder: "Coffre secret=[private value]",
    });
    expect(JSON.stringify(report)).not.toContain("zz827");
    expect(JSON.stringify(report)).not.toContain("zz818");
  });

  test("le sujet d'une ligne lue par le registre, déjà masqué, est nommé tel quel", () => {
    const { row } = ecriture("sujet-lu", 5);
    const report = backtestApprovalRules(
      [
        {
          botId: "bot-818",
          toolRef: "computer_write_file",
          effect: "*",
          scope: "exports/*",
          behaviour: "allow",
        },
      ],
      [sansSecretEnClair(row)],
      [],
    );
    expect(report.changes[0]?.subject).toEqual({
      file: "exports/api_key=[private value]",
    });
  });
});

describe("l'aperçu d'une liste réseau sur une page masquée (#827)", () => {
  test("une visite masquée est comptée sous son propre site, ou sautée quand on ne peut pas savoir lequel", () => {
    const pages: [string, { host: string; port: number } | null][] = [
      // L'exemple de l'issue : depuis #483, le port n'est plus pris.
      ["http://vault-token:8200/ui/", { host: "vault-token", port: 8200 }],
      // Le secret dans la requête ou le chemin : le site reste lisible.
      [
        "https://intranet.example.org/rapports?token=zz827a&page=2",
        { host: "intranet.example.org", port: 443 },
      ],
      [
        "https://intranet.example.org:8443/api_key=zz827b/x",
        { host: "intranet.example.org", port: 8443 },
      ],
      // L'identifiant d'avant le nom du site : le masque prend l'hôte.
      ["https://x-access-token:zz827c@git.example.org/depot", null],
      ["https://token:48300@vault-token:8200/ui/", null],
      ["https://user:password=zz827d@intranet.example.org/", null],
      // Le nom du site porte le secret lui-même.
      ["http://password=48300/", null],
      ["https://token=zz827e.example.org/", null],
      // Revue de la PR 969 : le masque prend le `/`, le `?`, le `#`, le `\` ou l'espace qui fermait
      // le nom du site, et ce qui suit le `@` se lirait comme le site. En clair, l'hôte est
      // `token=…`, ou l'adresse ne se lit pas.
      ["https://token=zz827f/;@evil.example.com/", null],
      ["https://token=zz827g?;@evil.example.com/", null],
      ["https://token=zz827h#;@evil.example.com/", null],
      ["https://token=zz827i\\;@evil.example.com/", null],
      ["https://token=zz827j/ @evil.example.com/", null],
      ["https://u:pw=zz827k#;@evil.example.com/", null],
      ["https://a:secret:zz827l/;@evil.example.com/", null],
      // L'identifiant masqué, même devant le vrai site : sautée, on ne sait pas le lire.
      ["https://user:password=zz827m;@intranet.example.org/", null],
    ];
    for (const [page, site] of pages) {
      const masquee = maskSecretsInText(page);
      const lue = siteOfVisit(masquee);
      expect([page, lue]).toEqual([page, site]);
      if (lue) expect(destinationOf(page)).toEqual(lue);
    }
  });

  test("sur des milliers d'adresses masquées, aucune n'est comptée sous un autre site que le sien", () => {
    const debuts = [
      "https://",
      "http://",
      "https://user:",
      "https://a.",
      "https://u@",
      "https://intranet.example.org/",
      "https://intranet.example.org/?",
      "https://intranet.example.org#",
    ];
    const noms = ["token", "password", "api_key", "u:pw", "a:secret", "Bearer"];
    const separateurs = [":", "=", ": ", " ", "%3D"];
    const valeurs = ["zz827", "8200", "a@b", "x y"];
    const fins = ["", "/", "?", "#", "\\", " ", ":81/", "/a/b"];
    const arrets = ["", ";", " ", ",", "&"];
    const suites = ["", "@evil.example.com/", "@evil.example.com:444/x"];
    let masquees = 0;
    let comptees = 0;
    const ailleurs: string[] = [];
    for (const debut of debuts)
      for (const nom of noms)
        for (const separateur of separateurs)
          for (const valeur of valeurs)
            for (const fin of fins)
              for (const arret of arrets)
                for (const suite of suites) {
                  const page = `${debut}${nom}${separateur}${valeur}${fin}${arret}${suite}`;
                  const masquee = maskSecretsInText(page);
                  if (masquee === page) continue;
                  masquees += 1;
                  const lue = siteOfVisit(masquee);
                  if (!lue) continue;
                  comptees += 1;
                  const enClair = destinationOf(page);
                  if (enClair?.host !== lue.host || enClair?.port !== lue.port)
                    ailleurs.push(page);
                }
    expect(ailleurs).toEqual([]);
    // Le banc couvre les trois cas : sautées, et comptées sous leur site.
    expect(masquees).toBeGreaterThan(10_000);
    expect(comptees).toBeGreaterThan(1_000);
    expect(masquees - comptees).toBeGreaterThan(1_000);
  });
});

describe("le message d'erreur d'une action, masqué à l'écriture (#818)", () => {
  test("l'ordinateur du collègue IA : la ligne computer.action_failed masque l'adresse que l'erreur cite", async () => {
    const { gateway, rows } = await ordinateurEnPanne();
    const erreur = await clic(gateway);

    // Le collègue IA reçoit l'erreur entière.
    expect(erreur).toBeInstanceOf(Error);
    expect((erreur as Error).message).toContain("zz818page");
    const echec = rows.find(
      (row) => row.eventType === "computer.action_failed",
    );
    expect(echec?.payload.failure).toEqual(
      expect.stringContaining(PAGE_MASQUEE),
    );
    expect(JSON.stringify(rows)).not.toContain("zz818");
  });

  test("l'ordinateur du collègue IA : la raison d'un refus de la porte, masquée", async () => {
    const raison = `Already declined for ${PAGE} in this conversation.`;
    const { gateway, rows } = await ordinateurEnPanne(async () => {
      throw new ApprovalRefusedError(raison);
    });
    const erreur = await clic(gateway);

    expect((erreur as Error).message).toBe(raison);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_refused",
      payload: {
        refusal: "approval",
        reason: `Already declined for ${PAGE_MASQUEE} in this conversation.`,
      },
    });
    expect(JSON.stringify(rows)).not.toContain("zz818");
  });

  /** Un dossier de l'agent, et un bureau qui répond par cette erreur. */
  async function dossier(erreur: Error) {
    const rows: AuditEventInput[] = [];
    const broker = {
      statusFor: () => ({
        connected: true,
        grants: [
          {
            id: "grant-818",
            botId: "bot-818",
            displayName: "Rapports",
            revoked: false,
          },
        ],
      }),
      callHost: async () => {
        throw erreur;
      },
    } as unknown as HostAccessBroker;
    const tool = hostAccessTools({
      broker,
      botId: "bot-818",
      actorId: "personne-818",
      auditStore: { insert: async (event) => void rows.push(event) },
      initiator: { kind: "person" },
    }).find((candidate) => candidate.name === "host_read_file");
    if (!tool) throw new Error("host_read_file n'est pas offert");
    const answer = await tool.execute({
      grantId: "grant-818",
      path: "notes.txt",
    });
    return { rows, answer: String(answer) };
  }

  test("un dossier de l'agent : la raison d'un refus du bureau, masquée", async () => {
    const { rows, answer } = await dossier(
      new HostAccessRefusedError("Refusé : notes/token=zz818refus.txt"),
    );

    expect(answer).toContain("zz818refus");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_refused",
      targetType: "host_access",
      payload: { reason: "Refusé : notes/token=[private value]" },
    });
    expect(JSON.stringify(rows)).not.toContain("zz818");
  });

  test("un dossier de l'agent : le message d'un échec, masqué", async () => {
    const { rows, answer } = await dossier(
      new Error("Lecture impossible de password=zz818echec.txt"),
    );

    expect(answer).toContain("zz818echec");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_failed",
      targetType: "host_access",
      payload: { failure: "Lecture impossible de password=[private value]" },
    });
    expect(JSON.stringify(rows)).not.toContain("zz818");
  });

  test("un dossier de l'agent : le refus d'une commande qui cache un secret garde sa phrase, coupée", async () => {
    const { rows } = await dossier(
      new HostAccessRefusedError(SECRET_HIDDEN_ON_CARD),
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_refused",
      targetType: "host_access",
      payload: {
        refusal: "secret_hidden_on_card",
        reason: SECRET_HIDDEN_ON_CARD.slice(0, 240),
      },
    });
  });
});

describe("une phrase du produit reste telle quelle au registre (#818)", () => {
  /** La raison de #721, #794 et #800 : elle nomme en exemple `password=…` et `token: …`. */
  const COUPEE = SECRET_HIDDEN_ON_CARD.slice(0, 240);

  test("la phrase entière, ou son début, n'est pas masquée ; une erreur qui la prolonge l'est", () => {
    expect(maskSecretsInText(SECRET_HIDDEN_ON_CARD)).not.toBe(
      SECRET_HIDDEN_ON_CARD,
    );
    expect(maskSecretsInText(COUPEE)).not.toBe(COUPEE);
    expect(messageAuRegistre(SECRET_HIDDEN_ON_CARD)).toBe(
      SECRET_HIDDEN_ON_CARD,
    );
    expect(messageAuRegistre(COUPEE)).toBe(COUPEE);
    expect(messageAuRegistre(` ${SECRET_HIDDEN_ON_CARD}\n`)).toBe(
      ` ${SECRET_HIDDEN_ON_CARD}\n`,
    );

    const prolongee = `${SECRET_HIDDEN_ON_CARD} token=zz818suite`;
    expect(messageAuRegistre(prolongee)).toBe(maskSecretsInText(prolongee));
    expect(messageAuRegistre(prolongee)).not.toContain("zz818suite");
    expect(messageAuRegistre("Refusé : token=zz818autre")).toBe(
      "Refusé : token=[private value]",
    );
  });

  test("un texte vide n'est pas une phrase du produit", () => {
    expect(isFixedOutcome("")).toBe(false);
    expect(isFixedOutcome("   ")).toBe(false);
    expect(isFixedOutcome(SECRET_HIDDEN_ON_CARD)).toBe(true);
    expect(isFixedOutcome(COUPEE)).toBe(true);
    expect(isFixedOutcome("token=zz818")).toBe(false);
  });

  test("à la lecture, la raison d'un refus d'avant, phrase du produit, entière ou coupée, telle quelle", () => {
    const ordinateur = ligne("computer.action_refused", "computer", {
      refusal: "secret_hidden_on_card",
      reason: SECRET_HIDDEN_ON_CARD,
    });
    expect(sansSecretEnClair(ordinateur)).toBe(ordinateur);
    const bureau = ligne("computer.action_refused", "host_access", {
      refusal: "secret_hidden_on_card",
      reason: COUPEE,
    });
    expect(sansSecretEnClair(bureau)).toBe(bureau);
  });
});
