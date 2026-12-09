// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#837, relevé par la revue de la PR 836) : les frappes et les touches d'un même siège,
 * jugées une à une.
 *
 * 1. Le modèle peut envoyer, dans un même tour et en appels parallèles, une frappe dans « Message »
 *    et Entrée sans ref. Jugées en même temps, la touche lisait l'instantané gardé avant que la frappe
 *    y note le champ tapé (`moveFocus`), se jugeait sur la marque d'avant (« Rechercher »), sans
 *    carte, et l'ordinateur, qui fait une action à la fois dans l'ordre d'arrivée, la pressait dans la
 *    zone remplie : le message partait sans carte. Sur un même siège, la passerelle juge maintenant
 *    une frappe ou une touche après que la précédente a été jugée, faite et notée (`govern`,
 *    seat-turns.ts). Les autres sièges, et les autres actions, n'attendent pas.
 * 2. Une touche par ref met l'élément au focus avant d'appuyer. Quand l'ordinateur dit qu'il l'a
 *    encore après l'appui (`focusKept`), la passerelle note l'élément au focus, comme après une
 *    frappe : `End` dans « Message », puis Entrée sans ref, se juge sur la zone.
 */
import { describe, expect, test } from "bun:test";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { recognizedSend } from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalContinuation,
  ApprovalGate,
} from "../src/approvals/types";
import { withApprovalContext } from "../src/approvals/types";
import { ComputerStoppedError } from "../src/computer/client";
import { botSeat, seatText } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";
import { createInMemorySeatTurns } from "../src/computer/seat-turns";
import {
  createInMemorySnapshotStore,
  type StoredSnapshot,
} from "../src/computer/snapshot-store";

const PAGE = "https://mail.example.org/boite/nouveau";
const SEAT = botSeat("bot-837");
const AUTRE_SIEGE = botSeat("bot-837-autre");
const ACTOR = { id: "personne-837" };

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "textbox", name: "Objet" },
  { ref: "e6", role: "button", name: "Gras" },
  { ref: "e7", role: "textbox", name: "Rechercher un message", focused: true },
];

const SNAPSHOT: SnapshotResult = {
  snapshotId: 7,
  url: PAGE,
  title: "Nouveau message",
  truncated: false,
  elements: ELEMENTS,
};

/** Une promesse que le test tient, puis rend. */
function retenue() {
  let rendre = () => {};
  const promesse = new Promise<void>((resolve) => {
    rendre = resolve;
  });
  return { promesse, rendre };
}

/** Laisse passer tout ce qui n'attend pas une promesse retenue. */
const unInstant = () => Bun.sleep(20);

/**
 * Un ordinateur qui note les actions qui l'atteignent, dans l'ordre, et peut en retenir une
 * (`retenir`) ; une porte qui note ce qu'elle reçoit, et laisse passer sauf `carte` ; les deux sièges
 * ont pris le même instantané (« Rechercher » au focus).
 */
async function setup(
  options: {
    retenir?: Partial<Record<string, Promise<void>>>;
    /** Ce que l'ordinateur dit du focus après une touche par ref, par touche. */
    focusKept?: Record<string, boolean>;
    /** La porte ouvre une carte (et rend la main) pour cet outil. */
    carte?: string;
  } = {},
) {
  const calls: { path: string; seat: string; body: Record<string, unknown> }[] =
    [];
  const asked: ApprovalCandidate[] = [];
  const completed: unknown[] = [];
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
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const seat = new Headers(init?.headers).get("x-openbot-bot-id") ?? "";
    calls.push({ path: path.slice(1), seat, body });
    await options.retenir?.[path.slice(1)];
    if (path === "/key" && typeof body.ref === "string") {
      const kept = options.focusKept?.[String(body.key)];
      return Response.json({
        action: "key",
        key: body.key,
        ref: body.ref,
        url: PAGE,
        elapsedMs: 1,
        ...(kept === undefined ? {} : { focusKept: kept }),
      });
    }
    return Response.json({ action: path.slice(1), url: PAGE, elapsedMs: 1 });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    if (candidate.toolRef === options.carte)
      throw new HeadlessToolSuspension(
        "This action is waiting for your approval.",
        {
          kind: "approval",
          requestId: `demande-${asked.length}`,
        },
      );
    return { complete: async (result) => void completed.push(result) };
  };
  const store = createInMemorySnapshotStore();
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async () => {} },
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate,
    snapshots: store,
  });
  await gateway.snapshot(SEAT);
  await gateway.snapshot(AUTRE_SIEGE);
  return { gateway, calls, asked, completed, store };
}

type Gateway = Awaited<ReturnType<typeof setup>>["gateway"];

function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-837",
    threadId: "thread-837",
    toolCallId: `call-${toolName}-${JSON.stringify(args)}`,
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

function taper(gateway: Gateway, ref: string, text: string, seat = SEAT) {
  const input = { ref, snapshotId: 7, text };
  return withApprovalContext(continuation("computer_type", input), () =>
    gateway.type(seat, ACTOR, input),
  );
}

function presser(
  gateway: Gateway,
  key: string,
  ref?: string,
  extra: { seat?: typeof SEAT; signal?: AbortSignal } = {},
) {
  const input = ref ? { key, ref, snapshotId: 7 } : { key };
  return withApprovalContext(continuation("computer_key", input), () =>
    gateway.key(extra.seat ?? SEAT, ACTOR, input, extra.signal),
  );
}

const elementOf = (candidate: ApprovalCandidate | undefined) =>
  (candidate?.target as { element?: SnapshotElement } | undefined)?.element;

function derniereTouche(asked: ApprovalCandidate[]): ApprovalCandidate {
  const candidate = asked.findLast((each) => each.toolRef === "computer_key");
  if (!candidate) throw new Error("La porte n'a reçu aucune touche.");
  return candidate;
}

const marques = (stored: StoredSnapshot | undefined) =>
  [...(stored?.elements.values() ?? [])]
    .filter((element) => element.focused)
    .map((element) => element.ref);

describe("une frappe et Entrée sans ref, en appels parallèles d'un même tour (#837)", () => {
  test.each(["Enter", "\n"])(
    "la frappe d'abord : « %j » attend qu'elle soit faite et notée, puis se juge sur « Message », et l'ordinateur vérifie la zone",
    async (key) => {
      const frappe = retenue();
      const { gateway, calls, asked } = await setup({
        retenir: { type: frappe.promesse },
      });
      const lances = Promise.all([
        taper(gateway, "e1", "Le compte rendu est en ligne."),
        presser(gateway, key),
      ]);
      await unInstant();
      // La frappe est chez l'ordinateur ; la touche n'a été ni jugée ni envoyée.
      expect(calls.map((call) => call.path)).toEqual(["type"]);
      expect(asked.map((each) => each.toolRef)).toEqual(["computer_type"]);
      frappe.rendre();
      await lances;

      expect(calls.map((call) => call.path)).toEqual(["type", "key"]);
      const touche = derniereTouche(asked);
      expect(elementOf(touche)?.name).toBe("Message");
      expect(recognizedSend(touche)).toBe("sending");
      expect(calls.at(-1)?.body).toEqual({ key, focused: "e1", snapshotId: 7 });
    },
  );

  test("la touche d'abord : elle se juge sur « Rechercher » et part avant la frappe, quand la zone est encore vide", async () => {
    const touche = retenue();
    const { gateway, calls, asked, store } = await setup({
      retenir: { key: touche.promesse },
    });
    const lances = Promise.all([
      presser(gateway, "Enter"),
      taper(gateway, "e1", "Le compte rendu est en ligne."),
    ]);
    await unInstant();
    expect(calls.map((call) => call.path)).toEqual(["key"]);
    expect(asked.map((each) => each.toolRef)).toEqual(["computer_key"]);
    touche.rendre();
    await lances;

    expect(calls.map((call) => call.path)).toEqual(["key", "type"]);
    expect(elementOf(derniereTouche(asked))).toBeUndefined();
    expect(calls[0]?.body).toEqual({ key: "Enter" });
    expect(marques(await store.load(seatText(SEAT)))).toEqual(["e1"]);
  });

  test("dans les deux ordres, la touche n'atteint jamais l'ordinateur après la frappe sans la zone à vérifier", async () => {
    for (const ordre of ["frappe", "touche"] as const) {
      const { gateway, calls } = await setup();
      const frappe = () => taper(gateway, "e1", "Bonjour");
      const touche = () => presser(gateway, "Enter");
      await Promise.all(
        ordre === "frappe" ? [frappe(), touche()] : [touche(), frappe()],
      );
      const paths = calls.map((call) => call.path);
      const key = calls.find((call) => call.path === "key");
      if (paths.indexOf("key") > paths.indexOf("type"))
        expect(key?.body).toMatchObject({ focused: "e1" });
      else expect(key?.body).toEqual({ key: "Enter" });
    }
  });

  test("plusieurs touches lancées ensemble passent une à une, dans l'ordre des appels", async () => {
    const { gateway, calls } = await setup();
    await Promise.all([
      taper(gateway, "e2", "Objet"),
      presser(gateway, "a"),
      presser(gateway, "b"),
      taper(gateway, "e1", "Message"),
      presser(gateway, "Enter"),
    ]);
    expect(
      calls.map((call) => `${call.path} ${call.body.key ?? call.body.ref}`),
    ).toEqual(["type e2", "key a", "key b", "type e1", "key Enter"]);
    expect(calls.at(-1)?.body).toMatchObject({ focused: "e1" });
  });
});

describe("ce qui n'attend pas (#837)", () => {
  test("un autre siège n'attend pas : sa touche part pendant la frappe du premier", async () => {
    const frappe = retenue();
    const { gateway, calls } = await setup({
      retenir: { type: frappe.promesse },
    });
    const tapee = taper(gateway, "e1", "Bonjour");
    await unInstant();
    await presser(gateway, "Enter", undefined, { seat: AUTRE_SIEGE });
    expect(calls.map((call) => `${call.path} ${call.seat}`)).toEqual([
      `type ${SEAT.botId}`,
      `key ${AUTRE_SIEGE.botId}`,
    ]);
    frappe.rendre();
    await tapee;
  });

  test("un clic ou un défilement du même siège n'attendent pas la frappe", async () => {
    const frappe = retenue();
    const { gateway, calls } = await setup({
      retenir: { type: frappe.promesse },
    });
    const tapee = taper(gateway, "e1", "Bonjour");
    await unInstant();
    await withApprovalContext(
      continuation("computer_click", { ref: "e6", snapshotId: 7 }),
      () => gateway.click(SEAT, ACTOR, { ref: "e6", snapshotId: 7 }),
    );
    await gateway.scroll(SEAT, ACTOR, { deltaY: 200 });
    expect(calls.map((call) => call.path)).toEqual(["type", "click", "scroll"]);
    frappe.rendre();
    await tapee;
  });

  test("une touche qui attend sa carte rend son tour : la frappe qui la suit passe aussitôt", async () => {
    const { gateway, calls, asked } = await setup({ carte: "computer_key" });
    const [touche, frappe] = await Promise.allSettled([
      presser(gateway, "Enter", "e1"),
      taper(gateway, "e2", "Compte rendu"),
    ]);
    expect(touche.status).toBe("rejected");
    expect((touche as PromiseRejectedResult).reason).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    expect(frappe.status).toBe("fulfilled");
    expect(asked.map((each) => each.toolRef)).toEqual([
      "computer_key",
      "computer_type",
    ]);
    expect(calls.map((call) => call.path)).toEqual(["type"]);
  });

  test("une frappe refusée rend son tour : la touche qui l'attendait passe, jugée comme avant", async () => {
    const { gateway, calls } = await setup();
    // Une ref d'un instantané remplacé : refusée avant l'ordinateur, et rien n'est noté.
    const input = { ref: "e1", snapshotId: 6, text: "Bonjour" };
    const [refusee, touche] = await Promise.all([
      withApprovalContext(continuation("computer_type", input), () =>
        gateway.type(SEAT, ACTOR, input),
      ).catch(() => "refusée"),
      presser(gateway, "Enter"),
    ]);
    expect(refusee).toBe("refusée");
    expect(touche).toMatchObject({ action: "key" });
    expect(calls).toEqual([
      { path: "key", seat: SEAT.botId, body: { key: "Enter" } },
    ]);
  });

  test("Arrêter pendant l'attente : la touche n'est pas faite, et la frappe va à son terme", async () => {
    const frappe = retenue();
    const { gateway, calls, asked } = await setup({
      retenir: { type: frappe.promesse },
    });
    const tapee = taper(gateway, "e1", "Bonjour");
    const arret = new AbortController();
    const touche = presser(gateway, "Enter", undefined, {
      signal: arret.signal,
    }).catch((error: unknown) => error);
    await unInstant();
    arret.abort();
    expect(await touche).toBeInstanceOf(ComputerStoppedError);
    frappe.rendre();
    await tapee;
    expect(calls.map((call) => call.path)).toEqual(["type"]);
    expect(asked.map((each) => each.toolRef)).toEqual(["computer_type"]);
  });

  test("une touche d'un autre appelant, arrêtée en attendant, ne vide pas la file : Entrée lancée ensuite attend toujours la frappe, et se juge sur « Message » (revue de la PR 840)", async () => {
    const frappe = retenue();
    const { gateway, calls, asked } = await setup({
      retenir: { type: frappe.promesse },
    });
    const tapee = taper(gateway, "e1", "Le compte rendu est en ligne.");
    await unInstant();
    // Une autre conversation du même collègue IA, ou la route directe dont le client coupe.
    const arret = new AbortController();
    const arretee = presser(gateway, "a", undefined, {
      signal: arret.signal,
    }).catch((error: unknown) => error);
    await unInstant();
    arret.abort();
    expect(await arretee).toBeInstanceOf(ComputerStoppedError);
    const touche = presser(gateway, "Enter");
    await unInstant();
    // La frappe est toujours chez l'ordinateur : Entrée n'est ni jugée ni envoyée.
    expect(calls.map((call) => call.path)).toEqual(["type"]);
    expect(asked.map((each) => each.toolRef)).toEqual(["computer_type"]);
    frappe.rendre();
    await Promise.all([tapee, touche]);
    expect(calls.map((call) => call.path)).toEqual(["type", "key"]);
    const jugee = derniereTouche(asked);
    expect(elementOf(jugee)?.name).toBe("Message");
    expect(recognizedSend(jugee)).toBe("sending");
    expect(calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 7,
    });
  });
});

describe("une touche par ref qui laisse le focus sur l'élément (#837)", () => {
  test("`End` dans « Message » après une frappe dans « Objet » : Entrée sans ref se juge sur la zone", async () => {
    const { gateway, calls, asked, store } = await setup({
      focusKept: { End: true },
    });
    await taper(gateway, "e2", "Compte rendu");
    expect(marques(await store.load(seatText(SEAT)))).toEqual(["e2"]);
    await presser(gateway, "End", "e1");
    expect(marques(await store.load(seatText(SEAT)))).toEqual(["e1"]);
    await presser(gateway, "Enter");
    const touche = derniereTouche(asked);
    expect(elementOf(touche)?.name).toBe("Message");
    expect(recognizedSend(touche)).toBe("sending");
    expect(calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 7,
    });
  });

  test("Tab par ref, après quoi l'élément n'a plus le focus : la marque reste, et Entrée sans ref se juge comme avant", async () => {
    const { gateway, calls, asked, store } = await setup({
      focusKept: { Tab: false },
    });
    await taper(gateway, "e2", "Compte rendu");
    await presser(gateway, "Tab", "e1");
    expect(marques(await store.load(seatText(SEAT)))).toEqual(["e2"]);
    await presser(gateway, "Enter");
    expect(elementOf(derniereTouche(asked))).toBeUndefined();
    expect(calls.at(-1)?.body).toEqual({ key: "Enter" });
  });

  test("un ordinateur qui ne dit pas si le focus est resté : la marque ne bouge pas", async () => {
    const { gateway, store } = await setup();
    await presser(gateway, "End", "e1");
    expect(marques(await store.load(seatText(SEAT)))).toEqual(["e7"]);
  });

  test("le collègue IA ne lit pas ce que l'ordinateur dit du focus, et le résultat gardé avec la validation non plus", async () => {
    const { gateway, completed } = await setup({ focusKept: { End: true } });
    const result = await presser(gateway, "End", "e1");
    expect(result).not.toHaveProperty("focusKept");
    expect(result).toMatchObject({
      action: "key",
      key: "End",
      ref: "e1",
      element: { role: "textbox", name: "Message" },
    });
    expect(completed.at(-1)).not.toHaveProperty("focusKept");
  });
});

describe("les tours d'un siège dans un processus (#837)", () => {
  test("dans l'ordre des appels, un à la fois ; les autres sièges ne les attendent pas", async () => {
    const turns = createInMemorySeatTurns();
    const vus: string[] = [];
    const premier = retenue();
    const a = turns.take("siege", async () => {
      vus.push("a début");
      await premier.promesse;
      vus.push("a fin");
    });
    const b = turns.take("siege", async () => void vus.push("b"));
    const c = turns.take("autre", async () => void vus.push("c"));
    await unInstant();
    expect(vus).toEqual(["a début", "c"]);
    premier.rendre();
    await Promise.all([a, b, c]);
    expect(vus).toEqual(["a début", "c", "a fin", "b"]);
  });

  test("un appel qui tient déjà le siège y repasse sans s'attendre lui-même", async () => {
    const turns = createInMemorySeatTurns();
    const dedans = await turns.take("siege", () =>
      turns.take("siege", async () => "repassé"),
    );
    expect(dedans).toBe("repassé");
  });

  test("un échec rend le tour", async () => {
    const turns = createInMemorySeatTurns();
    const echec = turns.take("siege", async () => {
      throw new Error("échoué");
    });
    const suivant = turns.take("siege", async () => "passé");
    await expect(echec).rejects.toThrow("échoué");
    expect(await suivant).toBe("passé");
  });

  test("arrêté en attendant, l'appel ne passe pas, et le suivant attend toujours celui d'avant", async () => {
    const turns = createInMemorySeatTurns();
    const vus: string[] = [];
    const premier = retenue();
    const a = turns.take("siege", async () => {
      await premier.promesse;
      vus.push("a");
    });
    const arret = new AbortController();
    const b = turns
      .take("siege", async () => void vus.push("b"), arret.signal)
      .catch((error: unknown) => error);
    const c = turns.take("siege", async () => void vus.push("c"));
    arret.abort();
    expect(await b).toBeInstanceOf(ComputerStoppedError);
    await unInstant();
    expect(vus).toEqual([]);
    premier.rendre();
    await Promise.all([a, c]);
    expect(vus).toEqual(["a", "c"]);
  });

  test("le dernier appel de la file, arrêté en attendant, ne la vide pas : celui qui arrive après attend toujours celui qui tient le tour (revue de la PR 840)", async () => {
    const turns = createInMemorySeatTurns();
    const vus: string[] = [];
    const premier = retenue();
    const a = turns.take("siege", async () => {
      vus.push("a début");
      await premier.promesse;
      vus.push("a fin");
    });
    const arret = new AbortController();
    const b = turns
      .take("siege", async () => void vus.push("b"), arret.signal)
      .catch((error: unknown) => error);
    await unInstant();
    arret.abort();
    expect(await b).toBeInstanceOf(ComputerStoppedError);
    const d = turns.take("siege", async () => void vus.push("d"));
    await unInstant();
    expect(vus).toEqual(["a début"]);
    premier.rendre();
    await Promise.all([a, d]);
    expect(vus).toEqual(["a début", "a fin", "d"]);
  });
});
