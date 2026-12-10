// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#835, suites de la revue de la PR 833) : une touche sans ref jugée sur l'élément qui
 * avait le focus au dernier instantané, et ce que la personne en lit.
 *
 * 1. Le refus d'une telle touche par une règle d'action porte une précision pour le collègue IA
 *    (`POLICY_REFUSAL_ON_FOCUS`) : reprendre un instantané, ou passer la ref. Elle ne vient que si
 *    l'élément fait le refus, la touche sans lui passant : une règle qui ne lit pas l'élément
 *    (`tool.name == "computer_key"`) la refuse de toute façon. La personne la lit dans ses mots, en
 *    deux phrases en français, et en anglais aussi, sans la consigne du collègue IA.
 * 2. Après une carte, l'ordinateur peut répondre que le focus a bougé (409, `FOCUS_MOVED`) : la
 *    touche n'est pas pressée. La personne le lit dans ses mots (`COMPUTER_FOCUS_MOVED`).
 * 5. Entrée sans ref dans le champ « Numéro de carte » qui a le focus ne se juge pas sur lui : elle
 *    ne demande comme un paiement que par l'adresse de la page, ou avec sa ref. C'est ce que dit
 *    `docs/approvals.md` (« Ce qui n'est pas reconnu »).
 *
 * Les points 3 (un bouton qui peut être un lien) et 4 (la liste déroulante ouverte) sont dans
 * `touche-envoi-focus.test.ts`, `touche-bouton-focus.test.ts` et
 * `agent-computer/tests/liste-ouverte.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  COMPUTER_FOCUS_MOVED,
  isFixedOutcome,
  outcomeForPerson,
} from "@openbot/shared/approval-outcomes";
import {
  POLICY_REFUSAL_ON_FOCUS,
  policyRefusalForPerson,
  policyRefusalOnFocus,
} from "@openbot/shared/policy-refusal";
import { FOCUS_MOVED } from "../../agent-computer/src/focused-key";
import { judgedKinds } from "../src/approvals/policy";
import {
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalGate,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import { StaleSnapshotError } from "../src/computer/client";
import { botSeat } from "../src/computer/computer-key";
import {
  ActionRefusedError,
  createComputerGateway,
} from "../src/computer/gateway";
import type { ActionPolicy } from "../src/computer/policy";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";

const MAIL = "https://mail.example.org/boite/nouveau";
const PANIER = "https://shop.example.org/panier";
const CHECKOUT = "https://shop.example.org/checkout";

const SEAT = botSeat("bot-835");
const ACTOR = { id: "personne-835" };

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "button", name: "Supprimer" },
  { ref: "e3", role: "button", name: "Gras" },
  { ref: "e4", role: "textbox", name: "Numéro de carte" },
];

/** L'instantané d'une page, et l'élément qui a le focus quand il a été pris. */
function instantane(focus: string, url = MAIL): SnapshotResult {
  return {
    snapshotId: 7,
    url,
    title: "Page",
    truncated: false,
    elements: ELEMENTS.map((element) =>
      element.ref === focus ? { ...element, focused: true as const } : element,
    ),
  };
}

const PERMISSIVE: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };

/**
 * Un ordinateur qui note les actions qui l'atteignent, une porte qui note ce qu'elle reçoit et
 * laisse passer, et les lignes du registre. `key` : ce que l'ordinateur répond à la touche.
 */
async function setup(
  snapshot: SnapshotResult,
  options: { policy?: ActionPolicy; key?: Response } = {},
) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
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
    if (path === "/snapshot") return Response.json(snapshot);
    calls.push({
      path: path.slice(1),
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {},
    });
    if (path === "/key" && options.key) return options.key;
    return Response.json({ action: path.slice(1), url: snapshot.url });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    return undefined;
  };
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async (event) => void rows.push(event) },
    policy: () => options.policy ?? PERMISSIVE,
    approvalGate,
  });
  await gateway.snapshot(SEAT);
  return { gateway, calls, rows, asked };
}

function continuation(
  args: Record<string, unknown>,
  toolName = "computer_key",
): ApprovalContinuation {
  return {
    runId: "run-835",
    threadId: "thread-835",
    toolCallId: "call-835",
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** Une touche sous l'appel du modèle, avec ou sans ref. */
function presser(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  input: { key: string; ref?: string },
) {
  const args = input.ref ? { ...input, snapshotId: 7 } : { key: input.key };
  return withApprovalContext(continuation(args), () =>
    gateway.key(SEAT, ACTOR, args),
  );
}

const refusDe = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("La touche n'a pas été refusée.");
    },
    (error: unknown) => error as Error,
  );

const elementOf = (candidate: ApprovalCandidate | undefined) =>
  (candidate?.target as { element?: SnapshotElement } | undefined)?.element;

describe("1. le refus d'une touche jugée au focus (#835)", () => {
  test("une règle qui ne lit pas l'élément refuse la touche sans la précision du focus, même quand la touche s'est jugée sur lui", async () => {
    // Entrée sur le bouton « Supprimer » au focus se juge sur lui : une suppression, qu'elle n'est
    // pas sans lui. La règle refuse toute touche : un nouvel instantané n'y changerait rien.
    const { gateway, calls, rows } = await setup(instantane("e2"), {
      policy: {
        mode: "enforce",
        deny: ['tool.name == "computer_key"'],
        allow: ["true"],
      },
    });
    const refused = await refusDe(presser(gateway, { key: "Enter" }));
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(refused.message).not.toContain(POLICY_REFUSAL_ON_FOCUS);
    expect(refused.message).not.toContain("snapshot");
    expect(calls).toEqual([]);
    // La ligne du registre nomme toujours l'élément jugé.
    expect(rows.at(-1)?.payload).toMatchObject({
      focused: true,
      element: { name: "Supprimer" },
    });
  });

  test("une règle qui refuse l'élément, et deux refus d'une autre règle sans lui : la précision ne vient que si la touche sans lui passe", async () => {
    // L'élément fait le refus : la précision.
    const parLui = await setup(instantane("e2"), {
      policy: {
        mode: "enforce",
        deny: ['element.name == "Supprimer"'],
        allow: ["true"],
      },
    });
    const refusParLui = await refusDe(
      presser(parLui.gateway, { key: "Enter" }),
    );
    expect(refusParLui.message.endsWith(POLICY_REFUSAL_ON_FOCUS)).toBe(true);

    // Sans lui, aucune règle ne permet la touche : refusée de même, sans la précision.
    const sansRegle = await setup(instantane("e2"), {
      policy: {
        mode: "enforce",
        deny: ['element.name == "Supprimer"'],
        allow: ['element.role == "link"'],
      },
    });
    const refusSansRegle = await refusDe(
      presser(sansRegle.gateway, { key: "Enter" }),
    );
    expect(refusSansRegle).toBeInstanceOf(ActionRefusedError);
    expect(refusSansRegle.message).toContain("“Supprimer”");
    expect(refusSansRegle.message).not.toContain(POLICY_REFUSAL_ON_FOCUS);
  });

  test("en français, la précision tient en deux phrases simples, sans la consigne du collègue IA", () => {
    const reason = `This deployment's policy does not allow that: “Supprimer” on mail.example.org is blocked by the rule \`element.name == "Supprimer"\`.`;
    const forPerson = policyRefusalForPerson(policyRefusalOnFocus(reason));
    expect(forPerson).toBe(
      'La politique de ce déploiement ne le permet pas : l\'élément « Supprimer » sur mail.example.org est bloqué par la règle `element.name == "Supprimer"`. La touche ne visait aucun élément. Elle a été jugée sur celui qui avait le focus quand le collègue IA a lu la page pour la dernière fois.',
    );
    expect(outcomeForPerson(policyRefusalOnFocus(reason), "fr")).toBe(
      forPerson as string,
    );
  });

  test("en anglais, la personne lit le refus et sa précision, sans la consigne du collègue IA", () => {
    const reason = `This deployment's policy does not allow that: “Supprimer” on mail.example.org is blocked by the rule \`element.name == "Supprimer"\`.`;
    const onFocus = policyRefusalOnFocus(reason);
    const expected = `${reason} The key named no element. It was judged on the one that had the focus when the Bot last read the page.`;
    expect(policyRefusalForPerson(onFocus, "en")).toBe(expected);
    expect(outcomeForPerson(onFocus, "en")).toBe(expected);
    for (const fragment of ["snapshot", "pass the ref", "press it again"])
      expect(outcomeForPerson(onFocus, "en")).not.toContain(fragment);
    // Un refus sans la précision, en anglais, reste tel quel ; une autre phrase aussi.
    expect(policyRefusalForPerson(reason, "en")).toBeUndefined();
    expect(outcomeForPerson(reason, "en")).toBe(reason);
    expect(
      policyRefusalForPerson(
        `Sign-in pages are off limits.${POLICY_REFUSAL_ON_FOCUS}`,
        "en",
      ),
    ).toBeUndefined();
  });
});

describe("2. une carte, puis l'ordinateur qui répond que le focus a bougé (#835)", () => {
  test("la phrase que la personne lit est celle que l'ordinateur écrit, mot pour mot", () => {
    expect(COMPUTER_FOCUS_MOVED).toBe(FOCUS_MOVED);
    expect(isFixedOutcome(FOCUS_MOVED)).toBe(true);
  });

  test("la personne lit que la touche n'a pas été pressée, dans ses mots, sans la consigne du collègue IA", () => {
    expect(outcomeForPerson(FOCUS_MOVED, "fr")).toBe(
      "Non fait : l'élément où la touche devait être pressée n'avait plus le focus. Rien n'a été pressé.",
    );
    expect(outcomeForPerson(FOCUS_MOVED, "en")).toBe(
      "Not done: the element the key was meant for no longer had the focus. Nothing was pressed.",
    );
    for (const language of ["fr", "en"] as const)
      for (const fragment of ["snapshot", "ref", "Take a new"])
        expect(outcomeForPerson(FOCUS_MOVED, language)).not.toContain(fragment);
  });

  test("après la carte d'un envoi qui nomme « Message », le focus a bougé : rien n'est pressé, et l'erreur se lit dans les mots de la personne", async () => {
    const { gateway, asked, calls } = await setup(instantane("e1"), {
      key: Response.json({ error: FOCUS_MOVED, stale: true }, { status: 409 }),
    });
    const refused = await refusDe(presser(gateway, { key: "Enter" }));
    // La porte a vu l'envoi dans la zone « Message » : sa carte la nomme.
    expect(elementOf(asked[0])?.name).toBe("Message");
    expect(judgedKinds(asked[0] as ApprovalCandidate).send).toBe("sending");
    expect(calls).toEqual([
      { path: "key", body: { key: "Enter", focused: "e1", snapshotId: 7 } },
    ]);
    expect(refused).toBeInstanceOf(StaleSnapshotError);
    expect(refused.message).toBe(FOCUS_MOVED);
    expect(outcomeForPerson(refused.message, "fr")).toStartWith(
      "Non fait : l'élément où la touche devait être pressée",
    );
  });
});

describe("5. Entrée sans ref dans « Numéro de carte » qui a le focus (#835, la documentation)", () => {
  test("elle ne se juge pas sur le champ : sans adresse de paiement, elle part sans carte ni vérification", async () => {
    for (const key of ["Enter", "\n"]) {
      const { gateway, calls, asked, rows } = await setup(
        instantane("e4", PANIER),
      );
      await presser(gateway, { key });
      expect(elementOf(asked[0])).toBeUndefined();
      expect(judgedKinds(asked[0] as ApprovalCandidate).kind).toBeUndefined();
      expect(calls[0]?.body).toEqual({ key });
      expect(rows.at(-1)?.payload).not.toHaveProperty("focused");
    }
  });

  test("sur une page de paiement par son adresse, elle demande comme un paiement, toujours sans le champ", async () => {
    const { gateway, calls, asked } = await setup(instantane("e4", CHECKOUT));
    await presser(gateway, { key: "Enter" });
    expect(elementOf(asked[0])).toBeUndefined();
    expect(judgedKinds(asked[0] as ApprovalCandidate).kind).toBe("payments");
    expect(calls[0]?.body).toEqual({ key: "Enter" });
  });

  test("avec sa ref, elle demande comme un paiement, quelle que soit l'adresse", async () => {
    const { gateway, asked } = await setup(instantane("e4", PANIER));
    await presser(gateway, { key: "Enter", ref: "e4" });
    expect(elementOf(asked[0])?.name).toBe("Numéro de carte");
    expect(judgedKinds(asked[0] as ApprovalCandidate).kind).toBe("payments");
  });

  test("la frappe dans le champ, qui cite sa ref, a déjà demandé comme un paiement ; Entrée qui suit, non, et Ctrl+Entrée reste un envoi", async () => {
    const { gateway, asked, calls } = await setup(instantane("e1", PANIER));
    const frappe = { ref: "e4", snapshotId: 7, text: "1234" };
    await withApprovalContext(continuation(frappe, "computer_type"), () =>
      gateway.type(SEAT, ACTOR, frappe),
    );
    expect(elementOf(asked[0])?.name).toBe("Numéro de carte");
    expect(judgedKinds(asked[0] as ApprovalCandidate).kind).toBe("payments");

    // Le champ tapé est noté au focus (#834), mais Entrée ne se juge pas sur lui.
    await presser(gateway, { key: "Enter" });
    expect(elementOf(asked[1])).toBeUndefined();
    expect(judgedKinds(asked[1] as ApprovalCandidate).kind).toBeUndefined();
    expect(calls.at(-1)?.body).toEqual({ key: "Enter" });

    await presser(gateway, { key: "Control+Enter" });
    expect(elementOf(asked[2])).toBeUndefined();
    expect(judgedKinds(asked[2] as ApprovalCandidate).send).toBe("sending");
  });
});
