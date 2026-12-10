// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#834, relevé par la revue de la PR 833) : une touche sans ref après une frappe par ref.
 *
 * Le collègue IA tape dans la zone « Message » en citant sa ref, puis appuie sur Entrée sans ref.
 * L'ordinateur remplit le champ par `fill`, qui y met le focus : Entrée part de la zone. Mais la
 * passerelle jugeait la touche sur l'élément que le dernier instantané marquait au focus, pris avant
 * la frappe (« Rechercher », « Objet », aucun) : pas de catégorie, pas de carte, et le message
 * partait sans elle avec les réglages par défaut.
 *
 * Après une frappe par ref qui a eu lieu, l'instantané gardé note que le champ tapé a le focus
 * (`moveFocus`, `govern`) : la touche sans ref qui suit se juge sur lui, la carte le nomme, et
 * l'ordinateur vérifie qu'il a toujours le focus. Une liste déroulante native, qui se choisit sans
 * recevoir le focus, et un clic ne déplacent pas la marque ; une touche par ref non plus, sauf quand
 * l'ordinateur dit que l'élément a gardé le focus (#837, `actions-une-a-une.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import { POLICY_REFUSAL_ON_FOCUS } from "@openbot/shared/policy-refusal";
import {
  decideAction,
  recognizedSend,
  safetyRequirement,
} from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalContinuation,
  ApprovalGate,
} from "../src/approvals/types";
import { withApprovalContext } from "../src/approvals/types";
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
import {
  createInMemorySnapshotStore,
  type StoredSnapshot,
} from "../src/computer/snapshot-store";

const PAGE = "https://mail.example.org/boite/nouveau";
const SEAT = botSeat("bot-834");
const ACTOR = { id: "personne-834" };

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "textbox", name: "Objet" },
  { ref: "e3", role: "link", name: "Supprimer" },
  { ref: "e6", role: "button", name: "Gras" },
  { ref: "e7", role: "textbox", name: "Rechercher un message" },
  {
    ref: "e12",
    role: "combobox",
    name: "Priorité",
    options: ["Basse", "Haute"],
  },
];

/** L'instantané d'une page de messagerie, et l'élément qui a le focus quand il est pris. */
function instantane(focus?: string, snapshotId = 7): SnapshotResult {
  return {
    snapshotId,
    url: PAGE,
    title: "Nouveau message",
    truncated: false,
    elements: ELEMENTS.map((element) =>
      element.ref === focus ? { ...element, focused: true as const } : element,
    ),
  };
}

const PERMISSIVE: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };

/**
 * Un ordinateur qui note les actions qui l'atteignent, une porte qui note ce qu'elle reçoit et laisse
 * passer, et les lignes du registre. `snapshots` : ce que rend chaque instantané, dans l'ordre (le
 * dernier se répète). `session` : l'exécution de l'ordinateur que le fournisseur dit, quand il le dit.
 */
async function setup(
  snapshots: SnapshotResult[],
  options: {
    policy?: ActionPolicy;
    type?: Response;
    key?: Response;
    session?: string;
  } = {},
) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const rows: AuditEventInput[] = [];
  const asked: ApprovalCandidate[] = [];
  let taken = 0;
  const provider: ComputerProvider = {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
    ...(options.session ? { sessionOf: async () => options.session } : {}),
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/snapshot")
      return Response.json(snapshots[Math.min(taken++, snapshots.length - 1)]);
    calls.push({
      path: path.slice(1),
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {},
    });
    if (path === "/type" && options.type) return options.type;
    if (path === "/key" && options.key) return options.key;
    return Response.json({ action: path.slice(1), url: PAGE, elapsedMs: 1 });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    return undefined;
  };
  const store = createInMemorySnapshotStore();
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async (event) => void rows.push(event) },
    policy: () => options.policy ?? PERMISSIVE,
    approvalGate,
    snapshots: store,
  });
  await gateway.snapshot(SEAT);
  return { gateway, calls, rows, asked, store };
}

type Gateway = Awaited<ReturnType<typeof setup>>["gateway"];

/** L'appel du modèle, tel que la porte le reçoit par la continuation. */
function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-834",
    threadId: "thread-834",
    toolCallId: `call-${toolName}`,
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** Une frappe par ref, sous l'appel du modèle. */
function taper(
  gateway: Gateway,
  ref: string,
  text: string,
  extra: { submit?: boolean; snapshotId?: number } = {},
) {
  const input = {
    ref,
    snapshotId: extra.snapshotId ?? 7,
    text,
    ...(extra.submit ? { submit: true } : {}),
  };
  return withApprovalContext(continuation("computer_type", input), () =>
    gateway.type(SEAT, ACTOR, input),
  );
}

/** Une touche, sans ref ou par ref, sous l'appel du modèle. */
function presser(gateway: Gateway, key: string, ref?: string) {
  const input = ref ? { key, ref, snapshotId: 7 } : { key };
  return withApprovalContext(continuation("computer_key", input), () =>
    gateway.key(SEAT, ACTOR, input),
  );
}

/** Un clic par ref, sous l'appel du modèle. */
function cliquer(gateway: Gateway, ref: string) {
  const input = { ref, snapshotId: 7 };
  return withApprovalContext(continuation("computer_click", input), () =>
    gateway.click(SEAT, ACTOR, input),
  );
}

const elementOf = (candidate: ApprovalCandidate | undefined) =>
  (candidate?.target as { element?: SnapshotElement } | undefined)?.element;

const payload = (row: AuditEventInput | undefined) =>
  (row?.payload ?? {}) as Record<string, unknown>;

/** Le candidat de la dernière touche que la porte a reçue. */
function derniereTouche(asked: ApprovalCandidate[]): ApprovalCandidate {
  const candidate = asked.findLast((each) => each.toolRef === "computer_key");
  if (!candidate) throw new Error("La porte n'a reçu aucune touche.");
  return candidate;
}

/** Les éléments marqués au focus dans l'instantané gardé. */
const marques = (stored: StoredSnapshot | undefined) =>
  [...(stored?.elements.values() ?? [])]
    .filter((element) => element.focused)
    .map((element) => element.ref);

/** La décision de la porte avec les réglages par défaut, sans « Vigilance renforcée ». */
const parDefaut = (candidate: ApprovalCandidate) =>
  decideAction({
    candidate,
    team: [],
    personal: [],
    conversation: [],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
    actionKinds: {},
  });

/** Ce que l'instantané marquait au focus avant la frappe : rien, une recherche, un champ, un bouton, un lien. */
const AVANT = [undefined, "e7", "e2", "e6", "e3"] as const;

describe("une frappe par ref dans la zone « Message », puis une touche d'envoi sans ref (#834)", () => {
  for (const avant of AVANT)
    test.each(["Enter", "\n", "\r", "NumpadEnter"])(
      `focus de l'instantané : ${avant ?? "aucun"} ; « %j » sans ref ouvre la carte d'un envoi qui nomme la zone, et l'ordinateur vérifie qu'elle a toujours le focus`,
      async (key) => {
        const { gateway, calls, asked, rows } = await setup([
          instantane(avant),
        ]);
        await taper(gateway, "e1", "Le compte rendu est en ligne.");
        await presser(gateway, key);

        const touche = derniereTouche(asked);
        expect(elementOf(touche)).toEqual(ELEMENTS[0]);
        expect(safetyRequirement(touche)?.id).toBe("sending");
        expect(recognizedSend(touche)).toBe("sending");
        expect(await parDefaut(touche)).toMatchObject({
          behaviour: "ask",
          kind: "sending",
        });
        expect(calls.at(-1)).toEqual({
          path: "key",
          body: { key, focused: "e1", snapshotId: 7 },
        });
        expect(payload(rows.at(-1))).toMatchObject({
          action: "computer_key",
          ref: "e1",
          focused: true,
          element: { role: "textbox", name: "Message" },
        });
      },
    );

  test("la frappe elle-même ne change pas : ni carte de plus, ni élément vérifié", async () => {
    const { gateway, calls, asked } = await setup([instantane("e7")]);
    await taper(gateway, "e1", "Brouillon");
    expect(asked).toHaveLength(1);
    expect(safetyRequirement(asked[0] as ApprovalCandidate)).toBeUndefined();
    expect(calls).toEqual([
      { path: "type", body: { ref: "e1", snapshotId: 7, text: "Brouillon" } },
    ]);
  });

  test("l'instantané gardé note la zone au focus, et elle seule ; le collègue IA ne lit toujours pas le focus", async () => {
    const { gateway, store } = await setup([instantane("e7")]);
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e7"]);
    await taper(gateway, "e1", "Bonjour");
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e1"]);

    const relu = await gateway.snapshot(SEAT);
    expect(
      relu.elements.some((element) => "focused" in (element as object)),
    ).toBe(false);
  });

  test("avec une exécution de l'ordinateur que le fournisseur dit, la zone est notée de même", async () => {
    const { gateway, calls, asked } = await setup([instantane("e7")], {
      session: "2026-12-09T10:00:00.000Z",
    });
    await taper(gateway, "e1", "Bonjour");
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))?.name).toBe("Message");
    expect(calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 7,
    });
  });

  test("après une frappe avec Entrée dans la zone, une seconde Entrée sans ref se juge encore sur elle", async () => {
    const { gateway, calls, asked } = await setup([instantane("e7")]);
    await taper(gateway, "e1", "Bonjour", { submit: true });
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))?.name).toBe("Message");
    expect(calls.at(-1)?.body).toMatchObject({ focused: "e1" });
  });

  test("le focus a quitté la zone depuis la frappe (la page l'a déplacé) : l'ordinateur refuse la touche, et le collègue IA reprend un instantané", async () => {
    // L'ordinateur répond comme `focused-key.ts` quand l'élément jugé n'a plus le focus.
    const { gateway, rows } = await setup([instantane("e7")], {
      key: Response.json(
        { error: "The focus has moved since the last snapshot.", stale: true },
        { status: 409 },
      ),
    });
    await taper(gateway, "e1", "Bonjour");
    const refused = await presser(gateway, "Enter").catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(StaleSnapshotError);
    expect(rows.at(-1)?.eventType).toBe("computer.action_failed");
    expect(payload(rows.at(-1))).toMatchObject({
      ref: "e1",
      focused: true,
      element: { name: "Message" },
    });
  });
});

describe("une frappe ordinaire ne demande pas plus qu'avant (#834)", () => {
  test.each(["Enter", "\n"])(
    "frappe dans « Objet » alors que l'instantané marquait la zone « Message » : « %j » sans ref se juge sur « Objet », sans carte ni vérification",
    async (key) => {
      const { gateway, calls, asked, rows } = await setup([instantane("e1")]);
      await taper(gateway, "e2", "Compte rendu");
      await presser(gateway, key);

      const touche = derniereTouche(asked);
      expect(elementOf(touche)).toBeUndefined();
      expect(safetyRequirement(touche)).toBeUndefined();
      expect(await parDefaut(touche)).not.toMatchObject({ behaviour: "ask" });
      expect(calls.at(-1)).toEqual({ path: "key", body: { key } });
      expect(payload(rows.at(-1)).focused).toBeUndefined();
    },
  );

  test.each(["Shift+Enter", "Shift+\n"])(
    "« %j » sans ref après une frappe dans la zone « Message » passe à la ligne, sans carte",
    async (key) => {
      const { gateway, calls, asked } = await setup([instantane("e7")]);
      await taper(gateway, "e1", "Première ligne");
      await presser(gateway, key);
      const touche = derniereTouche(asked);
      expect(elementOf(touche)).toBeUndefined();
      expect(safetyRequirement(touche)).toBeUndefined();
      expect(calls.at(-1)).toEqual({ path: "key", body: { key } });
    },
  );

  test("Espace ou Tab sans ref après une frappe dans la zone : des touches ordinaires", async () => {
    for (const key of ["Space", "Tab"]) {
      const { gateway, calls, asked } = await setup([instantane("e7")]);
      await taper(gateway, "e1", "Bonjour");
      await presser(gateway, key);
      expect(elementOf(derniereTouche(asked))).toBeUndefined();
      expect(calls.at(-1)).toEqual({ path: "key", body: { key } });
    }
  });
});

describe("ce qui ne déplace pas la marque du focus (#834)", () => {
  test("une liste déroulante native se choisit sans recevoir le focus : Entrée sans ref reste jugée sur la zone que l'instantané marquait", async () => {
    const { gateway, calls, asked, store } = await setup([instantane("e1")]);
    await taper(gateway, "e12", "Haute");
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e1"]);
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))?.name).toBe("Message");
    expect(calls.at(-1)?.body).toMatchObject({ focused: "e1" });
  });

  test("avec Entrée, la liste déroulante reçoit le focus : la touche sans ref qui suit se juge sur elle, sans carte", async () => {
    const { gateway, calls, asked, store } = await setup([instantane("e1")]);
    await taper(gateway, "e12", "Haute", { submit: true });
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e12"]);
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))).toBeUndefined();
    expect(calls.at(-1)).toEqual({ path: "key", body: { key: "Enter" } });
  });

  test("un clic sur « Gras » après la frappe : la marque reste sur la zone, où un bouton de mise en forme laisse souvent le focus", async () => {
    const { gateway, calls, asked, store } = await setup([instantane("e7")]);
    await taper(gateway, "e1", "Bonjour");
    await cliquer(gateway, "e6");
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e1"]);
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))?.name).toBe("Message");
    expect(calls.at(-1)?.body).toMatchObject({ focused: "e1" });
  });

  test("une touche par ref dont l'ordinateur ne dit pas qu'elle a laissé le focus sur l'élément ne déplace pas la marque (#837)", async () => {
    const { gateway, store } = await setup([instantane("e1")]);
    await presser(gateway, "Tab", "e2");
    await presser(gateway, "a", "e2");
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e1"]);
  });

  test("une frappe refusée par une règle d'action n'a rien déplacé : Entrée sans ref se juge comme avant", async () => {
    const { gateway, calls, asked, store } = await setup([instantane("e7")], {
      policy: {
        mode: "enforce",
        deny: ['tool.name == "computer_type" && element.name == "Message"'],
        allow: ["true"],
      },
    });
    const refused = await taper(gateway, "e1", "Bonjour").catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e7"]);
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))).toBeUndefined();
    expect(calls.at(-1)).toEqual({ path: "key", body: { key: "Enter" } });
  });

  test("une frappe que l'ordinateur refuse n'a rien déplacé", async () => {
    const { gateway, store } = await setup([instantane("e7")], {
      type: Response.json(
        { error: "Nothing on this page has the ref e1.", stale: true },
        { status: 409 },
      ),
    });
    const refused = await taper(gateway, "e1", "Bonjour").catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(StaleSnapshotError);
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e7"]);
  });

  test("une frappe par une ref d'un instantané remplacé est refusée avant l'ordinateur, et ne déplace rien", async () => {
    const { gateway, calls, store } = await setup([instantane("e7")]);
    const refused = await taper(gateway, "e1", "Bonjour", {
      snapshotId: 6,
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StaleSnapshotError);
    expect(calls).toEqual([]);
    expect(marques(await store.load("bot:bot-834"))).toEqual(["e7"]);
  });

  test("un nouvel instantané après la frappe : ses marques, relevées par l'ordinateur, l'emportent", async () => {
    const { gateway, calls, asked } = await setup([
      instantane("e7"),
      instantane("e2", 8),
    ]);
    await taper(gateway, "e1", "Bonjour");
    await gateway.snapshot(SEAT);
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))).toBeUndefined();
    expect(calls.at(-1)).toEqual({ path: "key", body: { key: "Enter" } });
  });
});

describe("la politique de l'ordinateur voit la zone tapée (#834)", () => {
  test("une règle qui refuse les touches dans « Message » arrête Entrée sans ref après une frappe dans la zone, quel que soit le focus de l'instantané", async () => {
    const { gateway, calls, rows } = await setup([instantane("e7")], {
      policy: {
        mode: "enforce",
        deny: ['tool.name == "computer_key" && element.name == "Message"'],
        allow: ["true"],
      },
    });
    await taper(gateway, "e1", "Bonjour");
    const refused = await presser(gateway, "Enter").catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect((refused as Error).message).toContain(POLICY_REFUSAL_ON_FOCUS);
    expect(calls.map((call) => call.path)).toEqual(["type"]);
    expect(payload(rows.at(-1))).toMatchObject({
      action: "computer_key",
      ref: "e1",
      focused: true,
    });
  });
});

describe("un ordinateur qui ne relève pas le focus (#834)", () => {
  test("aucun élément marqué par l'instantané : la frappe suffit à juger Entrée sur la zone, et l'ordinateur reçoit la zone à vérifier", async () => {
    const { gateway, calls, asked } = await setup([instantane()]);
    await taper(gateway, "e1", "Bonjour");
    await presser(gateway, "\n");
    expect(elementOf(derniereTouche(asked))?.name).toBe("Message");
    // Un ordinateur d'avant #815 ignore `focused` et presse la touche là où est le focus : la carte
    // s'ouvre, mais rien ne vérifie que la zone l'a toujours (docs/approvals.md).
    expect(calls.at(-1)?.body).toEqual({
      key: "\n",
      focused: "e1",
      snapshotId: 7,
    });
  });
});
