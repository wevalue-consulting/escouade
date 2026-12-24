// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#841, relevé par la revue de la PR 840) : une frappe ou une touche par ref en échec, et
 * la touche sans ref lancée avec elle.
 *
 * Une frappe par ref note son champ au focus une fois faite (#834), et une touche sans ref lancée
 * dans le même tour se juge sur lui, puisque les deux passent une à une (#837). Mais une frappe en
 * échec rendait son tour sans rien noter, dans deux cas :
 *
 * 1. elle a atteint l'ordinateur puis a échoué : délai dépassé, connexion coupée, Arrêter. Le `fill`
 *    a pu être fait, et le focus mis dans le champ ;
 * 2. la note elle-même a échoué : la base ne répondait pas, et le texte était tapé.
 *
 * Entrée sans ref se jugeait alors sur la marque d'avant (« Rechercher »), sans carte, et
 * l'ordinateur la pressait après le `fill`, dans « Message » : le message partait sans carte.
 * Désormais, le focus du siège est perdu : une touche sans ref qui presserait l'élément au focus est
 * refusée sans être faite (`FOCUS_UNKNOWN`), comme une ref périmée, jusqu'à un instantané demandé
 * après l'échec, ou une frappe ou une touche par ref notée après lui.
 *
 * Escouade (#846, suites de la revue de la PR 843) : le refus dit vrai quand seule la note a échoué ;
 * un instantané que la base n'enregistre pas ne rend pas le focus connu ; et un refus de
 * l'ordinateur (ref périmée pour lui, personne aux commandes, instantané exigé après la main
 * rendue) perd le focus comme un échec, par choix (point 4, `computer/gateway.ts`).
 *
 * Escouade (#849) : une action qui dépasse le plafond de l'ordinateur court encore quand il fait la
 * suivante. Il le dit dans sa réponse, et le focus du siège est perdu.
 */
import { describe, expect, test } from "bun:test";
import { recognizedSend } from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalContinuation,
  ApprovalGate,
} from "../src/approvals/types";
import { withApprovalContext } from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import {
  ComputerStoppedError,
  ComputerUnavailableError,
  HumanHasControlError,
  StaleSnapshotError,
} from "../src/computer/client";
import { botSeat, seatText } from "../src/computer/computer-key";
import { createComputerGateway, FOCUS_UNKNOWN } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";
import {
  createInMemorySnapshotStore,
  type SnapshotStore,
  type StoredSnapshot,
} from "../src/computer/snapshot-store";

const PAGE = "https://mail.example.org/boite/nouveau";
const SEAT = botSeat("bot-841");
const AUTRE_SIEGE = botSeat("bot-841-autre");
const ACTOR = { id: "personne-841" };

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "textbox", name: "Objet" },
  { ref: "e6", role: "button", name: "Gras" },
  { ref: "e7", role: "textbox", name: "Rechercher un message" },
];

/** L'instantané de la page, et l'élément qui a le focus quand il est pris. */
function instantane(focus: string, snapshotId = 7): SnapshotResult {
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
 * Comment l'ordinateur fait échouer une action. Les trois derniers sont des refus de l'ordinateur,
 * avant que rien n'atteigne la page (409, agent-computer/src/index.ts) : une ref périmée pour lui,
 * une personne aux commandes, l'instantané qu'il exige après la main rendue (#846).
 */
type Echec =
  | "erreur"
  | "délai"
  | "coupure"
  | "périmée"
  | "aux commandes"
  | "instantané exigé";

/**
 * Un ordinateur qui note les actions qui l'atteignent, peut en retenir une (`retenir`, par chemin,
 * instantané compris) et la faire échouer (`echouer`, par chemin, une fois) ; il suit Arrêter
 * pendant qu'il la retient. Une porte qui note ce qu'elle reçoit et laisse passer. Un instantané
 * gardé qui peut refuser la note du focus (`panne.note`) et l'enregistrement d'un instantané
 * (`panne.instantane`, #846). `instantanes` : ce que rend chaque instantané, dans l'ordre (le
 * dernier se répète).
 */
async function setup(
  instantanes: SnapshotResult[] = [instantane("e7")],
  options: { focusKept?: Record<string, boolean> } = {},
) {
  const calls: { path: string; seat: string; body: Record<string, unknown> }[] =
    [];
  const asked: ApprovalCandidate[] = [];
  const rows: AuditEventInput[] = [];
  const retenir: Partial<Record<string, Promise<void>>> = {};
  const echouer: Partial<Record<string, Echec>> = {};
  /** Escouade (#849) : une action d'avant court encore, dit l'ordinateur dans toutes ses réponses. */
  const plafond = { depasse: false };
  const courtEncore = () =>
    plafond.depasse ? { earlierActionRunning: true as const } : {};
  let pris = 0;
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
    const path = new URL(url).pathname.slice(1);
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const seat = new Headers(init?.headers).get("x-openbot-bot-id") ?? "";
    if (path !== "snapshot") calls.push({ path, seat, body });
    const tenue = retenir[path];
    if (tenue)
      await Promise.race([
        tenue,
        new Promise<never>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            ),
          ),
        ),
      ]);
    if (path === "snapshot")
      return Response.json({
        ...instantanes[Math.min(pris++, instantanes.length - 1)],
        ...courtEncore(),
      });
    const echec = echouer[path];
    if (echec) {
      delete echouer[path];
      if (echec === "délai")
        throw new DOMException("The operation timed out.", "TimeoutError");
      if (echec === "coupure") throw new TypeError("fetch failed");
      if (echec === "périmée")
        return Response.json(
          {
            error: `Nothing on this page has the ref ${String(body.ref)}. Take a new snapshot and use the refs it returns.`,
            stale: true,
          },
          { status: 409 },
        );
      if (echec === "aux commandes")
        return Response.json(
          {
            error: "A person has control of this browser.",
            humanHasControl: true,
          },
          { status: 409 },
        );
      if (echec === "instantané exigé")
        return Response.json(
          {
            error:
              "Take a fresh browser snapshot after handback before acting.",
            stale: true,
            snapshotRequired: true,
          },
          { status: 409 },
        );
      return Response.json({ error: "The action failed." }, { status: 502 });
    }
    if (path === "key" && typeof body.ref === "string") {
      const kept = options.focusKept?.[String(body.key)];
      return Response.json({
        action: "key",
        key: body.key,
        ref: body.ref,
        url: PAGE,
        elapsedMs: 1,
        ...(kept === undefined ? {} : { focusKept: kept }),
        ...courtEncore(),
      });
    }
    return Response.json({
      action: path,
      url: PAGE,
      elapsedMs: 1,
      ...courtEncore(),
    });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    return undefined;
  };
  const memoire = createInMemorySnapshotStore();
  const panne = { note: false, instantane: false };
  const store: SnapshotStore = {
    ...memoire,
    save: async (computerId, snapshot) => {
      if (panne.instantane)
        throw new Error("Connection terminated unexpectedly");
      await memoire.save(computerId, snapshot);
    },
    moveFocus: async (computerId, focus) => {
      if (panne.note) throw new Error("Connection terminated unexpectedly");
      await memoire.moveFocus(computerId, focus);
    },
  };
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async (event) => void rows.push(event) },
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate,
    snapshots: store,
  });
  await gateway.snapshot(SEAT);
  await gateway.snapshot(AUTRE_SIEGE);
  return {
    gateway,
    calls,
    asked,
    rows,
    store,
    retenir,
    echouer,
    panne,
    plafond,
  };
}

type Gateway = Awaited<ReturnType<typeof setup>>["gateway"];

function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-841",
    threadId: "thread-841",
    toolCallId: `call-${toolName}-${JSON.stringify(args)}`,
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

function taper(
  gateway: Gateway,
  ref: string,
  text: string,
  extra: { signal?: AbortSignal; snapshotId?: number } = {},
) {
  const input = { ref, snapshotId: extra.snapshotId ?? 7, text };
  return withApprovalContext(continuation("computer_type", input), () =>
    gateway.type(SEAT, ACTOR, input, extra.signal),
  );
}

function presser(
  gateway: Gateway,
  key: string,
  ref?: string,
  extra: { seat?: typeof SEAT; snapshotId?: number } = {},
) {
  const input = ref ? { key, ref, snapshotId: extra.snapshotId ?? 7 } : { key };
  return withApprovalContext(continuation("computer_key", input), () =>
    gateway.key(extra.seat ?? SEAT, ACTOR, input),
  );
}

const erreur = (promesse: Promise<unknown>) =>
  promesse.then(
    () => undefined,
    (error: unknown) => error,
  );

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

const payload = (row: AuditEventInput | undefined) =>
  (row?.payload ?? {}) as Record<string, unknown>;

/** Le refus d'une touche sans ref quand le focus est perdu. */
function refuseeFocusPerdu(refus: unknown) {
  expect(refus).toBeInstanceOf(StaleSnapshotError);
  expect((refus as Error).message).toBe(FOCUS_UNKNOWN);
}

/**
 * Une frappe dans « Message » que l'ordinateur retient, Entrée sans ref lancée dans le même tour,
 * puis l'échec de la frappe. Rend la frappe et la touche, réglées.
 */
async function frappeEnEchecPuisEntree(
  monte: Awaited<ReturnType<typeof setup>>,
  echec: Echec | "arrêt",
  options: { ref?: string; key?: string } = {},
) {
  const frappe = retenue();
  monte.retenir.type = frappe.promesse;
  if (echec !== "arrêt") monte.echouer.type = echec;
  const arret = new AbortController();
  const tapee = erreur(
    taper(monte.gateway, options.ref ?? "e1", "Le compte rendu est en ligne.", {
      signal: arret.signal,
    }),
  );
  const touche = erreur(presser(monte.gateway, options.key ?? "Enter"));
  await unInstant();
  // La frappe est chez l'ordinateur ; la touche attend son tour.
  expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
  if (echec === "arrêt") arret.abort();
  else frappe.rendre();
  return { tapee: await tapee, touche: await touche };
}

describe("une frappe dans « Message » qui atteint l'ordinateur puis échoue, et Entrée sans ref lancée dans le même tour (#841)", () => {
  test.each([
    ["erreur", ComputerUnavailableError],
    ["délai", ComputerUnavailableError],
    ["coupure", ComputerUnavailableError],
    ["arrêt", ComputerStoppedError],
  ] as const)(
    "%s : la touche ne se juge pas sur la marque d'avant, elle est refusée sans atteindre l'ordinateur ni la porte",
    async (echec, attendue) => {
      const monte = await setup();
      const { tapee, touche } = await frappeEnEchecPuisEntree(monte, echec);
      expect(tapee).toBeInstanceOf(attendue);
      refuseeFocusPerdu(touche);
      expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
      expect(monte.asked.map((each) => each.toolRef)).toEqual([
        "computer_type",
      ]);
      // La marque d'avant reste dans l'instantané gardé : rien ne la déplace sans savoir.
      expect(marques(await monte.store.load(seatText(SEAT)))).toEqual(["e7"]);
    },
  );

  test.each(["\n", "\r", "Space", "Control+Enter", "Shift+Enter"])(
    "« %j » sans ref, qui lirait l'élément au focus, est refusée de même",
    async (key) => {
      const monte = await setup();
      const { touche } = await frappeEnEchecPuisEntree(monte, "délai", { key });
      refuseeFocusPerdu(touche);
      expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
    },
  );

  test("la ligne du registre de la touche dit le refus, sans élément ni ref", async () => {
    const monte = await setup();
    await frappeEnEchecPuisEntree(monte, "coupure");
    const ligne = monte.rows.at(-1);
    expect(ligne?.eventType).toBe("computer.action_failed");
    expect(payload(ligne)).toMatchObject({
      action: "computer_key",
      key: "Enter",
      ref: null,
      failure: FOCUS_UNKNOWN,
    });
    expect(payload(ligne).focused).toBeUndefined();
  });

  test("lancée plus tard, après avoir lu l'échec, la touche est refusée de même", async () => {
    const monte = await setup();
    monte.echouer.type = "délai";
    expect(await erreur(taper(monte.gateway, "e1", "Bonjour"))).toBeInstanceOf(
      ComputerUnavailableError,
    );
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
    expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
  });

  /*
   * Escouade (#846, point 4 de la revue de la PR 843) : un refus de l'ordinateur, alors que rien
   * n'a atteint la page, perd le focus comme un échec. Gardé par choix (voir
   * `computer/gateway.ts`) : ces refus font presque toujours reprendre un instantané avant la
   * touche utile, qui rend le focus connu, et la passerelle ne croit pas sur parole que le 409
   * d'un autre processus vient d'avant le `fill`.
   */
  test.each([
    ["périmée", StaleSnapshotError],
    ["aux commandes", HumanHasControlError],
    ["instantané exigé", StaleSnapshotError],
  ] as const)(
    "refus de l'ordinateur, %s : rien n'a atteint la page, et la touche est refusée de même (#846)",
    async (echec, attendue) => {
      const monte = await setup();
      const { tapee, touche } = await frappeEnEchecPuisEntree(monte, echec);
      expect(tapee).toBeInstanceOf(attendue);
      refuseeFocusPerdu(touche);
      expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
    },
  );

  test("une touche par ref en échec perd aussi le focus : Playwright met l'élément au focus avant d'appuyer", async () => {
    const monte = await setup();
    const touche = retenue();
    monte.retenir.key = touche.promesse;
    monte.echouer.key = "délai";
    const parRef = erreur(presser(monte.gateway, "End", "e1"));
    const sansRef = erreur(presser(monte.gateway, "Enter"));
    await unInstant();
    touche.rendre();
    expect(await parRef).toBeInstanceOf(ComputerUnavailableError);
    refuseeFocusPerdu(await sansRef);
    expect(monte.calls.map((call) => call.body)).toEqual([
      { key: "End", ref: "e1", snapshotId: 7 },
    ]);
  });
});

describe("« Objet » reste vérifié (#841)", () => {
  test("l'instantané marquait « Message » ; une frappe dans « Objet » échoue : Entrée sans ref n'est ni jugée sur « Objet » ni pressée sans vérification", async () => {
    const monte = await setup([instantane("e1")]);
    const { tapee, touche } = await frappeEnEchecPuisEntree(monte, "délai", {
      ref: "e2",
    });
    expect(tapee).toBeInstanceOf(ComputerUnavailableError);
    refuseeFocusPerdu(touche);
    expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
    // La marque reste sur « Message », qui fait vérifier le focus : elle n'est pas passée à « Objet ».
    expect(marques(await monte.store.load(seatText(SEAT)))).toEqual(["e1"]);
    // Ni la politique ni le registre ne voient la marque d'avant comme l'élément de la touche.
    expect(payload(monte.rows.at(-1))).toMatchObject({
      action: "computer_key",
      ref: null,
      failure: FOCUS_UNKNOWN,
    });
    expect(payload(monte.rows.at(-1)).focused).toBeUndefined();
  });

  test("une frappe faite dans « Objet », puis Entrée sans ref : une touche ordinaire, sans carte ni vérification, comme avant", async () => {
    const { gateway, calls, asked } = await setup([instantane("e1")]);
    await Promise.all([
      taper(gateway, "e2", "Compte rendu"),
      presser(gateway, "Enter"),
    ]);
    expect(elementOf(derniereTouche(asked))).toBeUndefined();
    expect(calls.at(-1)?.body).toEqual({ key: "Enter" });
  });
});

describe("le cas normal ne change pas (#841)", () => {
  test("une frappe faite dans « Message » et Entrée sans ref lancées ensemble : la carte d'un envoi qui nomme la zone, et l'ordinateur la vérifie", async () => {
    const { gateway, calls, asked } = await setup();
    await Promise.all([
      taper(gateway, "e1", "Le compte rendu est en ligne."),
      presser(gateway, "Enter"),
    ]);
    const touche = derniereTouche(asked);
    expect(elementOf(touche)?.name).toBe("Message");
    expect(recognizedSend(touche)).toBe("sending");
    expect(calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 7,
    });
  });

  test("une frappe refusée avant l'ordinateur n'a rien pu déplacer : la touche qui l'attendait se juge comme avant", async () => {
    const { gateway, calls } = await setup();
    const [refusee, touche] = await Promise.all([
      erreur(taper(gateway, "e1", "Bonjour", { snapshotId: 6 })),
      presser(gateway, "Enter"),
    ]);
    expect(refusee).toBeInstanceOf(StaleSnapshotError);
    expect(touche).toMatchObject({ action: "key" });
    expect(calls).toEqual([
      { path: "key", seat: SEAT.botId, body: { key: "Enter" } },
    ]);
  });
});

describe("ce que le focus perdu ne refuse pas (#841)", () => {
  test("une touche sans ref qui ne lit pas le focus (une lettre, Tab) part comme avant", async () => {
    const monte = await setup();
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    await presser(monte.gateway, "a");
    await presser(monte.gateway, "Tab");
    expect(monte.calls.map((call) => call.body)).toMatchObject([
      { ref: "e1" },
      { key: "a" },
      { key: "Tab" },
    ]);
  });

  test("une touche qui cite sa ref se juge sur son élément, et part", async () => {
    const monte = await setup();
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    await presser(monte.gateway, "Enter", "e6");
    expect(elementOf(derniereTouche(monte.asked))?.name).toBe("Gras");
    expect(monte.calls.at(-1)?.body).toEqual({
      key: "Enter",
      ref: "e6",
      snapshotId: 7,
    });
  });

  test("un clic en échec ne perd pas le focus, qu'un clic fait ne note pas non plus : Entrée sans ref se juge sur la zone « Message » que l'instantané marque", async () => {
    const monte = await setup([instantane("e1")]);
    monte.echouer.click = "délai";
    const clic = { ref: "e6", snapshotId: 7 };
    expect(
      await erreur(
        withApprovalContext(continuation("computer_click", clic), () =>
          monte.gateway.click(SEAT, ACTOR, clic),
        ),
      ),
    ).toBeInstanceOf(ComputerUnavailableError);
    await presser(monte.gateway, "Enter");
    expect(elementOf(derniereTouche(monte.asked))?.name).toBe("Message");
    expect(monte.calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 7,
    });
  });

  test("un autre siège garde son focus : sa touche sans ref se juge comme avant", async () => {
    const monte = await setup();
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    await presser(monte.gateway, "Enter", undefined, { seat: AUTRE_SIEGE });
    expect(monte.calls.at(-1)).toEqual({
      path: "key",
      seat: AUTRE_SIEGE.botId,
      body: { key: "Enter" },
    });
  });
});

describe("ce qui rend le focus connu (#841)", () => {
  test("un instantané demandé après l'échec : la touche se juge sur l'élément qu'il marque", async () => {
    const monte = await setup([instantane("e7"), instantane("e1", 8)]);
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    await monte.gateway.snapshot(SEAT);
    await presser(monte.gateway, "Enter");
    expect(elementOf(derniereTouche(monte.asked))?.name).toBe("Message");
    expect(monte.calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 8,
    });
  });

  /*
   * Escouade (#845) : l'instantané attend maintenant son tour derrière la frappe, et part chez
   * l'ordinateur après son échec. Mais le serveur renonce au délai de 45 s alors que l'ordinateur peut
   * la faire encore, et, passé son plafond (`BROWSER_TURN_LIMIT_MS`), il prendrait l'instantané avant
   * le `fill` (ici, il marque toujours « Rechercher ») : demandé avant l'échec, il ne compte pas.
   */
  test("un instantané demandé avant l'échec, rendu après, a pu être pris avant le `fill` : la touche reste refusée", async () => {
    const monte = await setup([instantane("e7"), instantane("e7", 8)]);
    const frappe = retenue();
    monte.retenir.type = frappe.promesse;
    monte.echouer.type = "délai";
    const tapee = erreur(taper(monte.gateway, "e1", "Bonjour"));
    await unInstant();
    const instantaneEnCours = monte.gateway.snapshot(SEAT);
    await unInstant();
    frappe.rendre();
    expect(await tapee).toBeInstanceOf(ComputerUnavailableError);
    expect(await instantaneEnCours).toMatchObject({ snapshotId: 8 });
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
  });

  /*
   * Escouade (#846, revue de la PR 843) : l'instantané gardé reste celui d'avant, qui marque
   * « Rechercher ». Rendre le focus connu avant de l'enregistrer ferait juger Entrée sur cette marque,
   * sans carte, alors que la frappe en échec a pu remplir « Message ».
   */
  test("un instantané demandé après l'échec, que la base n'enregistre pas, ne rend pas le focus connu : la touche reste refusée (#846)", async () => {
    const monte = await setup([instantane("e7"), instantane("e1", 8)]);
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    monte.panne.instantane = true;
    expect(await erreur(monte.gateway.snapshot(SEAT))).toBeInstanceOf(Error);
    expect(marques(await monte.store.load(seatText(SEAT)))).toEqual(["e7"]);
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
    expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
    // La base revenue, l'instantané suivant est enregistré, et rend le focus connu.
    monte.panne.instantane = false;
    await monte.gateway.snapshot(SEAT);
    await presser(monte.gateway, "Enter");
    expect(monte.calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 8,
    });
  });

  test("une frappe faite après l'échec : Entrée sans ref se juge sur son champ", async () => {
    const monte = await setup();
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    await taper(monte.gateway, "e1", "Bonjour");
    await presser(monte.gateway, "Enter");
    expect(elementOf(derniereTouche(monte.asked))?.name).toBe("Message");
    expect(monte.calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 7,
    });
  });

  test("une touche par ref qui garde le focus, après l'échec : Entrée sans ref se juge sur son élément", async () => {
    const monte = await setup([instantane("e7")], {
      focusKept: { End: true },
    });
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e2", "Compte rendu"));
    await presser(monte.gateway, "End", "e1");
    await presser(monte.gateway, "Enter");
    expect(elementOf(derniereTouche(monte.asked))?.name).toBe("Message");
    expect(monte.calls.at(-1)?.body).toMatchObject({ focused: "e1" });
  });

  test("une touche par ref qui ne garde pas le focus ne le rend pas connu", async () => {
    const monte = await setup([instantane("e7")], {
      focusKept: { Tab: false },
    });
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    await presser(monte.gateway, "Tab", "e2");
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
  });
});

describe("le refus dit vrai, que la frappe ait échoué ou que seule sa note ait échoué (#846)", () => {
  test("après une frappe en échec, il dit qu'elle a pu échouer après avoir atteint la page", async () => {
    const monte = await setup();
    const { touche } = await frappeEnEchecPuisEntree(monte, "délai");
    refuseeFocusPerdu(touche);
    expect((touche as Error).message).toContain(
      "failed after it may have reached the page",
    );
  });

  test("après une frappe faite dont la note a échoué, il ne dit pas seulement qu'elle a échoué : il dit qu'elle a pu être faite sans que le focus soit noté", async () => {
    const monte = await setup();
    monte.panne.note = true;
    const avant = console.error;
    console.error = () => {};
    try {
      const [tapee, touche] = await Promise.all([
        taper(monte.gateway, "e1", "Le compte rendu est en ligne."),
        erreur(presser(monte.gateway, "Enter")),
      ]);
      expect(tapee).toMatchObject({ action: "type" });
      refuseeFocusPerdu(touche);
      expect((touche as Error).message).toContain(
        "was done but where it left the focus could not be recorded",
      );
    } finally {
      console.error = avant;
    }
  });
});

describe("la note du focus qui échoue, la base ne répondant pas (#841)", () => {
  test("la frappe, faite, rend son résultat ; Entrée sans ref lancée avec elle est refusée, et le journal le dit", async () => {
    const monte = await setup();
    monte.panne.note = true;
    const journal: string[] = [];
    const avant = console.error;
    console.error = (line: unknown) => void journal.push(String(line));
    try {
      const [tapee, touche] = await Promise.all([
        taper(monte.gateway, "e1", "Le compte rendu est en ligne."),
        erreur(presser(monte.gateway, "Enter")),
      ]);
      expect(tapee).toMatchObject({
        action: "type",
        element: { role: "textbox", name: "Message" },
      });
      refuseeFocusPerdu(touche);
      expect(monte.calls.map((call) => call.path)).toEqual(["type"]);
      expect(
        journal.some((line) =>
          line.includes('"type":"computer-focus-note-failed"'),
        ),
      ).toBe(true);
    } finally {
      console.error = avant;
    }
  });

  test("la base revenue, un nouvel instantané rend le focus connu", async () => {
    const monte = await setup([instantane("e7"), instantane("e1", 8)]);
    monte.panne.note = true;
    const avant = console.error;
    console.error = () => {};
    try {
      await taper(monte.gateway, "e1", "Bonjour");
    } finally {
      console.error = avant;
    }
    monte.panne.note = false;
    await monte.gateway.snapshot(SEAT);
    await presser(monte.gateway, "Enter");
    expect(monte.calls.at(-1)?.body).toEqual({
      key: "Enter",
      focused: "e1",
      snapshotId: 8,
    });
  });
});

describe("une action dépasse le plafond de l'ordinateur, et court encore quand il fait la suivante (#849)", () => {
  test("le cas de l'issue : la frappe échoue au délai du serveur, l'instantané d'après est pris avant son `fill`, et Entrée sans ref est refusée jusqu'à un instantané pris après elle", async () => {
    const monte = await setup([
      instantane("e7"),
      instantane("e7", 8),
      instantane("e1", 9),
    ]);
    monte.echouer.type = "délai";
    await erreur(taper(monte.gateway, "e1", "Bonjour"));
    monte.plafond.depasse = true;
    await monte.gateway.snapshot(SEAT);
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
    expect(monte.calls.map((call) => call.path)).toEqual(["type"]);

    monte.plafond.depasse = false;
    await monte.gateway.snapshot(SEAT);
    await presser(monte.gateway, "Enter");
    expect(elementOf(derniereTouche(monte.asked))?.name).toBe("Message");
  });

  test("l'instantané le dit seul, sans échec lu par le serveur : le focus connu est perdu, sur ce siège seulement", async () => {
    const monte = await setup();
    monte.plafond.depasse = true;
    await monte.gateway.snapshot(SEAT);
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
    monte.plafond.depasse = false;
    await presser(monte.gateway, "Enter", undefined, { seat: AUTRE_SIEGE });
    expect(monte.calls.map((call) => call.seat)).toEqual([AUTRE_SIEGE.botId]);
  });

  test("une frappe faite pendant ce temps dans « Objet » ne rend pas le focus connu : l'autre peut le mettre dans « Message » après elle", async () => {
    const monte = await setup();
    monte.plafond.depasse = true;
    await taper(monte.gateway, "e2", "Compte rendu");
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
    expect(marques(await monte.store.load(seatText(SEAT)))).toEqual(["e7"]);
  });

  test("une touche par ref qui garde le focus non plus", async () => {
    const monte = await setup([instantane("e7")], { focusKept: { End: true } });
    monte.plafond.depasse = true;
    await presser(monte.gateway, "End", "e2");
    refuseeFocusPerdu(await erreur(presser(monte.gateway, "Enter")));
  });

  test("le collègue IA ne lit pas ce que l'ordinateur en dit", async () => {
    const monte = await setup();
    monte.plafond.depasse = true;
    expect(await monte.gateway.snapshot(SEAT)).not.toHaveProperty(
      "earlierActionRunning",
    );
    expect(await taper(monte.gateway, "e2", "Bonjour")).not.toHaveProperty(
      "earlierActionRunning",
    );
  });
});
