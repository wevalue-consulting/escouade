// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#978, relevé par la revue de la PR 968) : une touche de modification sous tous ses noms.
 *
 * Playwright tient `AltLeft`, `AltRight`, `ControlLeft`, `ControlRight`, `MetaLeft`, `MetaRight`,
 * `ShiftLeft` et `ShiftRight` comme leur touche simple, et `ControlOrMeta` comme Control sur
 * l'ordinateur (playwright-core 1.62.1, `USKeyboardLayout`, `kModifiers`). La porte des validations
 * ne lisait que `alt`, `shift` et `control`, `meta` ou `cmd` : `ControlLeft+Enter` dans la zone
 * « Message », `ShiftLeft+Enter` sur un bouton « Supprimer » ou `ControlLeft+Enter` sur un lien qui
 * se dit bouton passaient sans carte, avec les réglages par défaut.
 *
 * 1. Chaque nom, en majuscules ou en minuscules, et chaque alias (`Ctrl`, `Cmd`, `Command`,
 *    `Option`) donne le même jugement que la touche simple, sur un lien, un bouton (dont
 *    « Supprimer »), une entrée de menu, un interrupteur et la zone « Message ».
 * 2. Au doute, la carte : une combinaison qu'elle ne sait pas lire (une touche tenue qui n'en est
 *    pas une) se juge au plus strict, un envoi et la catégorie d'un clic sur l'élément, et demande à
 *    chaque fois, carte fermée, quoi que disent les règles et les réglages.
 * 3. Par la passerelle de l'ordinateur, sans ref, sur l'élément qui a le focus.
 */
import { describe, expect, test } from "bun:test";
import { readKey } from "@openbot/shared/touches";
import {
  decideAction,
  judgedKinds,
  pressedLikeAClick,
  pressesElement,
  recognizedSend,
  unreadableKey,
} from "../src/approvals/policy";
import {
  type ActionKind,
  type ActionKindPolicy,
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalGate,
  type ApprovalRule,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway, intentOf } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";

const PAGE = "https://mail.example.org/boite/nouveau";

/** Une touche de l'ordinateur sur un élément, par sa ref, comme `computer/gateway.ts` la passe. */
const touche = (
  name: string,
  role: string,
  key: string,
): ApprovalCandidate => ({
  actorId: "personne-978",
  botId: "bot-978",
  toolRef: "computer_key",
  effect: "write",
  scope: new URL(PAGE).host,
  args: { key, ref: "e9", snapshotId: 4 },
  target: {
    pageUrl: PAGE,
    element: { ref: "e9", role, name },
    snapshotId: 4,
  },
});

/** La même touche, sans élément. */
const sansElement = (key: string): ApprovalCandidate => ({
  ...touche("", "textbox", key),
  args: { key },
  target: { pageUrl: PAGE },
});

/** Chaque touche de modification que Playwright tient, et chacun de ses autres noms. */
const NOMS: [simple: string, autres: string[]][] = [
  ["Alt", ["AltLeft", "AltRight", "Option"]],
  ["Control", ["ControlLeft", "ControlRight", "ControlOrMeta", "Ctrl"]],
  ["Meta", ["MetaLeft", "MetaRight", "Cmd", "Command"]],
  ["Shift", ["ShiftLeft", "ShiftRight"]],
];

/** Chaque nom, tel qu'écrit, en minuscules et en majuscules, avec sa touche simple. */
const PAIRES: [nom: string, simple: string][] = NOMS.flatMap(
  ([simple, autres]) =>
    [simple, ...autres].flatMap((nom) => [
      [nom, simple] as [string, string],
      [nom.toLowerCase(), simple] as [string, string],
      [nom.toUpperCase(), simple] as [string, string],
    ]),
);

/** Les éléments où une touche se juge : un lien, des boutons, une entrée de menu, un interrupteur, des champs. */
const ELEMENTS_JUGES: [name: string, role: string][] = [
  ["Supprimer", "link"],
  // Un vrai bouton, ou un lien qui se dit bouton (`<a href role="button">`) : l'instantané ne les
  // distingue pas (#835).
  ["Supprimer", "button"],
  ["Envoyer", "button"],
  ["Payer", "button"],
  ["Gras", "button"],
  ["Supprimer", "menuitem"],
  ["Rendre public", "switch"],
  ["Message", "textbox"],
  ["Objet", "textbox"],
];

/** Entrée sous ses noms, et Espace. */
const TOUCHES = ["Enter", "\n", "\r", "NumpadEnter", "Space"];

describe("chaque nom d'une touche tenue se juge comme sa touche simple (#978)", () => {
  test.each(PAIRES)("« %s » est « %s »", (nom, simple) => {
    const lu = readKey(`${nom}+Enter`);
    expect(lu.unreadable).toBe(false);
    expect<string[]>([...lu.held]).toEqual([simple.toLowerCase()]);
    expect(lu.main).toBe("enter");
  });

  test.each(PAIRES)(
    "« %s » + Entrée ou Espace, sur un lien, un bouton, une entrée de menu, un interrupteur ou un champ, donne le jugement de « %s »",
    (nom, simple) => {
      for (const [name, role] of ELEMENTS_JUGES)
        for (const main of TOUCHES) {
          const sous = touche(name, role, `${nom}+${main}`);
          const simplement = touche(name, role, `${simple}+${main}`);
          expect(judgedKinds(sous)).toEqual(judgedKinds(simplement));
          expect(pressedLikeAClick(sous)).toBe(pressedLikeAClick(simplement));
          expect(pressesElement(sous)).toBe(pressesElement(simplement));
          expect(unreadableKey(sous)).toBe(false);
        }
      for (const main of TOUCHES)
        expect(judgedKinds(sansElement(`${nom}+${main}`))).toEqual(
          judgedKinds(sansElement(`${simple}+${main}`)),
        );
    },
  );

  test("les trois cas de l'issue : la carte de la touche simple, sous chaque nom", () => {
    const controles = [
      "Control",
      "ControlLeft",
      "ControlRight",
      "ControlOrMeta",
    ];
    const commandes = ["Meta", "MetaLeft", "MetaRight", "Cmd"];
    for (const nom of [...controles, ...commandes]) {
      // `<a href role="button">Supprimer</a>` : un envoi, et la suppression qu'il active (#835).
      expect(
        judgedKinds(touche("Supprimer", "button", `${nom}+Enter`)),
      ).toEqual({ kind: "sending", also: "deleting", send: "sending" });
      expect(judgedKinds(touche("Supprimer", "link", `${nom}+Enter`))).toEqual({
        kind: "sending",
        also: "deleting",
        send: "sending",
      });
      // Dans la zone « Message » : un envoi.
      expect(
        judgedKinds(touche("Message", "textbox", `${nom}+Enter`)),
      ).toStrictEqual({ kind: "sending", also: undefined, send: "sending" });
      expect(recognizedSend(sansElement(`${nom}+Enter`))).toBe("sending");
    }
    // Un vrai bouton « Supprimer » : une suppression, comme un clic.
    for (const nom of ["Shift", "ShiftLeft", "ShiftRight"])
      expect(
        judgedKinds(touche("Supprimer", "button", `${nom}+Enter`)),
      ).toStrictEqual({ kind: "deleting", also: undefined, send: undefined });
    // Alt+Entrée sur un bouton, qui peut être un lien : un clic (#835).
    for (const nom of ["Alt", "AltLeft", "AltRight", "Option"])
      expect(
        judgedKinds(touche("Supprimer", "button", `${nom}+Enter`)),
      ).toStrictEqual({ kind: "deleting", also: undefined, send: undefined });
  });

  test("plusieurs touches tenues, chacune sous un autre nom, se lisent ensemble", () => {
    for (const [sous, simple] of [
      ["ShiftLeft+ControlRight+Enter", "Shift+Control+Enter"],
      ["AltRight+ShiftLeft+\n", "Alt+Shift+\n"],
      ["MetaLeft+AltLeft+Enter", "Meta+Alt+Enter"],
      ["ShiftLeft+ShiftRight+Enter", "Shift+Enter"],
    ] as const)
      for (const [name, role] of ELEMENTS_JUGES)
        expect(judgedKinds(touche(name, role, sous))).toEqual(
          judgedKinds(touche(name, role, simple)),
        );
  });

  test("l'intention d'une touche ne lit que sa touche principale, sous tous les noms de la touche tenue", () => {
    for (const [nom, simple] of PAIRES) {
      expect(intentOf("computer_key", `${nom}+Enter`)).toBe(
        intentOf("computer_key", `${simple}+Enter`),
      );
      expect(intentOf("computer_key", `${nom}+Tab`)).toBe("type");
    }
    expect(intentOf("computer_key", "Shift++")).toBe("type");
    expect(intentOf("computer_key", "Shift+")).toBe("type");
    expect(intentOf("computer_key", "Control+Space")).toBe("activate");
  });
});

/** Des combinaisons qu'aucune lecture ne dit sûres : une touche tenue qui n'en est pas une. */
const ILLISIBLES = [
  "Foo+Enter",
  "AltGraph+Enter",
  "CapsLock+Enter",
  "Tab+Enter",
  "Tab+Space",
  "a+Enter",
  "Enter+a",
  "Enter+Tab",
  "\n+a",
  "Shift+Tab+Enter",
  "Control+Enter+a",
  "Alt+Gr+Enter",
  "Tab+a",
  // Revue de la PR 988 : la partie illisible avant une vraie touche tenue. Playwright presse Entrée
  // (qui clique) puis Maj+A, ou passe à l'élément suivant puis Maj+Entrée : pas Maj+A ni Maj+Entrée.
  "Enter+Shift+a",
  "Tab+Shift+Enter",
];

describe("au doute, la carte : une combinaison que la porte ne sait pas lire (#978)", () => {
  test("une touche tenue qui n'est pas une touche de modification rend la combinaison illisible", () => {
    for (const key of ILLISIBLES) expect(readKey(key).unreadable).toBe(true);
    for (const key of [
      "Enter",
      "Space",
      "Tab",
      "Shift++",
      "Control+Shift+Enter",
      "ControlOrMeta+a",
      " ",
      "\n",
    ])
      expect(readKey(key).unreadable).toBe(false);
  });

  test.each(ILLISIBLES)(
    "« %j » sur un élément qu'une touche presse comme un clic : un envoi, et la catégorie de son clic",
    (key) => {
      for (const role of ["link", "button", "menuitem", "checkbox"]) {
        const candidate = touche("Supprimer", role, key);
        expect(unreadableKey(candidate)).toBe(true);
        expect(pressedLikeAClick(candidate)).toBe(false);
        expect(pressesElement(candidate)).toBe(true);
        expect(judgedKinds(candidate)).toEqual({
          kind: "sending",
          also: "deleting",
          send: "sending",
        });
      }
    },
  );

  test.each(ILLISIBLES)(
    "« %j » dans un champ, sur « Gras » ou sans élément : un envoi",
    (key) => {
      for (const candidate of [
        touche("Message", "textbox", key),
        touche("Objet", "textbox", key),
        touche("Gras", "button", key),
        sansElement(key),
      ])
        expect(judgedKinds(candidate)).toStrictEqual({
          kind: "sending",
          also: undefined,
          send: "sending",
        });
      expect(pressesElement(touche("Message", "textbox", key))).toBe(true);
      expect(pressesElement(touche("Objet", "textbox", key))).toBe(false);
    },
  );

  /** Tout ouvert, tout autorisé : la personne a dit « Toujours autoriser » sur les envois. */
  const toutAutorise = (
    candidate: ApprovalCandidate,
    actionKinds: Partial<Record<ActionKind, ActionKindPolicy>> = {
      sending: "open",
      deleting: "open",
    },
  ) =>
    decideAction({
      candidate,
      team: [],
      personal: [
        {
          id: "regle-978",
          ownerUserId: "personne-978",
          botId: "*",
          toolRef: "computer_key",
          effect: "*",
          scope: "*",
          behaviour: "allow",
          kind: "sending",
          revokedAt: null,
          createdAt: new Date(0),
        } satisfies ApprovalRule,
      ],
      conversation: [],
      customRulesEnabled: true,
      autoReview: false,
      askBeforeChanges: false,
      actionKinds,
    });

  test("une touche lisible passe par la règle de la personne quand l'administrateur a ouvert les envois", async () => {
    for (const key of ["Control+Enter", "ControlLeft+Enter", "Cmd+\n"])
      expect(
        await toutAutorise(touche("Message", "textbox", key)),
      ).toMatchObject({ behaviour: "allow", kind: "sending" });
  });

  test.each(ILLISIBLES)(
    "« %j » demande à chaque fois, carte fermée, même sous une règle qui autorise les envois",
    async (key) => {
      for (const candidate of [
        touche("Message", "textbox", key),
        touche("Objet", "textbox", key),
        touche("Gras", "button", key),
        touche("Supprimer", "button", key),
        sansElement(key),
      ])
        expect(await toutAutorise(candidate)).toEqual({
          behaviour: "ask",
          source: "safety",
          kind: "sending",
          closed: true,
          reason: "Sending something to other people asks you every time.",
          reasonId: "kind_asks_every_time",
        });
    },
  );

  test("ce qui est plus strict l'emporte : une catégorie laissée à la personne, ou une règle qui la lui laisse", async () => {
    expect(
      await toutAutorise(touche("Message", "textbox", "Tab+Enter"), {
        sending: "hand_off",
      }),
    ).toMatchObject({ behaviour: "hand_off", kind: "sending" });
    expect(
      await toutAutorise(touche("Supprimer", "button", "Tab+Enter"), {
        sending: "open",
        deleting: "hand_off",
      }),
    ).toMatchObject({ behaviour: "hand_off", kind: "deleting" });
    const laissee = await decideAction({
      candidate: touche("Message", "textbox", "Tab+Enter"),
      team: [
        {
          id: "equipe-978",
          botId: "*",
          toolRef: "computer_key",
          effect: "*",
          scope: "*",
          behaviour: "hand_off",
          revokedAt: null,
          createdAt: new Date(0),
          createdBy: null,
        },
      ],
      personal: [],
      conversation: [],
      customRulesEnabled: true,
      autoReview: false,
      askBeforeChanges: false,
      actionKinds: { sending: "open" },
    });
    expect(laissee).toMatchObject({ behaviour: "hand_off" });
  });

  test("par défaut, la carte d'une combinaison illisible est celle de ses catégories, fermée", async () => {
    expect(
      await decideAction({
        candidate: touche("Supprimer", "menuitem", "AltGraph+Enter"),
        team: [],
        personal: [],
        conversation: [],
        customRulesEnabled: true,
        autoReview: false,
        askBeforeChanges: false,
      }),
    ).toMatchObject({ behaviour: "ask", kind: "sending", closed: true });
  });

  test("un clic, une frappe ou une touche lisible ne sont jamais illisibles", () => {
    expect(
      unreadableKey({
        ...touche("Supprimer", "button", "Tab+Enter"),
        toolRef: "computer_click",
      }),
    ).toBe(false);
    expect(
      unreadableKey({
        ...sansElement("Tab+Enter"),
        toolRef: "computer_type",
        args: { text: "Tab+Enter", submit: true },
      }),
    ).toBe(false);
    expect(unreadableKey(touche("Supprimer", "button", "Shift+Enter"))).toBe(
      false,
    );
  });
});

/* ------------------------------------------------------------------------------------------------ */
/* Par la passerelle de l'ordinateur                                                                 */
/* ------------------------------------------------------------------------------------------------ */

const SEAT = botSeat("bot-978");
const ACTOR = { id: "personne-978" };

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "textbox", name: "Objet" },
  { ref: "e3", role: "link", name: "Supprimer" },
  { ref: "e4", role: "button", name: "Supprimer" },
  { ref: "e5", role: "menuitem", name: "Supprimer" },
];

function instantane(focus: string): SnapshotResult {
  return {
    snapshotId: 7,
    url: PAGE,
    title: "Nouveau message",
    truncated: false,
    elements: ELEMENTS.map((element) =>
      element.ref === focus ? { ...element, focused: true as const } : element,
    ),
  };
}

/** Un ordinateur qui note ce qu'il reçoit, une porte qui note ce qu'elle juge et laisse passer. */
async function setup(snapshot: SnapshotResult) {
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
    return Response.json({ action: path.slice(1), url: PAGE, elapsedMs: 1 });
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
  return { gateway, calls, rows, asked };
}

function continuation(args: Record<string, unknown>): ApprovalContinuation {
  return {
    runId: "run-978",
    threadId: "thread-978",
    toolCallId: "call-978",
    toolName: "computer_key",
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** Une touche sans ref, sous l'appel du modèle. */
function presser(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  key: string,
) {
  return withApprovalContext(continuation({ key }), () =>
    gateway.key(SEAT, ACTOR, { key }),
  );
}

function premier(asked: ApprovalCandidate[]): ApprovalCandidate {
  const [candidate] = asked;
  if (!candidate) throw new Error("La porte n'a pas été consultée.");
  return candidate;
}

const elementOf = (candidate: ApprovalCandidate) =>
  (candidate.target as { element?: SnapshotElement } | undefined)?.element;

describe("par l'ordinateur, sans ref : l'élément au focus, sous chaque nom (#978)", () => {
  test.each([
    ["e1", "ControlLeft+Enter", "Control+Enter"],
    ["e1", "MetaRight+\n", "Meta+\n"],
    ["e1", "ControlOrMeta+Enter", "Control+Enter"],
    ["e3", "AltLeft+Enter", "Alt+Enter"],
    ["e3", "ControlRight+Enter", "Control+Enter"],
    ["e4", "ShiftLeft+Enter", "Shift+Enter"],
    ["e4", "ShiftRight+Space", "Shift+Space"],
    ["e4", "AltRight+Enter", "Alt+Enter"],
    ["e4", "ControlLeft+Enter", "Control+Enter"],
    ["e4", "MetaLeft+Enter", "Meta+Enter"],
  ])(
    "%s au focus, « %j » : la même carte, sur le même élément, que « %j »",
    async (ref, sous, simple) => {
      const nom = await setup(instantane(ref));
      await presser(nom.gateway, sous);
      const simplement = await setup(instantane(ref));
      await presser(simplement.gateway, simple);

      const candidate = premier(nom.asked);
      const attendu = premier(simplement.asked);
      expect(elementOf(candidate)).toEqual(elementOf(attendu));
      expect(judgedKinds(candidate)).toEqual(judgedKinds(attendu));
      expect(judgedKinds(candidate).kind).toBeDefined();
      // L'ordinateur reçoit la touche telle qu'écrite, et l'élément à vérifier quand la touche
      // simple le reçoit.
      expect(nom.calls).toEqual(
        simplement.calls.map((call) => ({
          ...call,
          body: { ...call.body, key: sous },
        })),
      );
    },
  );

  test.each([
    ["e4", "Enter+a"],
    ["e5", "Enter+Tab"],
    ["e4", "Tab+Enter"],
    ["e3", "AltGraph+Enter"],
    ["e5", "Tab+a"],
  ])(
    "%s au focus, « %j », illisible : jugée sur l'élément au focus, un envoi et la catégorie de son clic, quelle que soit sa dernière partie",
    async (ref, key) => {
      const { gateway, calls, rows, asked } = await setup(instantane(ref));
      await presser(gateway, key);
      const candidate = premier(asked);
      expect(elementOf(candidate)?.ref).toBe(ref);
      expect(judgedKinds(candidate)).toEqual({
        kind: "sending",
        also: "deleting",
        send: "sending",
      });
      expect(calls).toEqual([
        { path: "key", body: { key, focused: ref, snapshotId: 7 } },
      ]);
      expect(rows.at(-1)?.payload as Record<string, unknown>).toMatchObject({
        ref,
        focused: true,
      });
    },
  );

  test.each([
    ["e1", "Enter+a"],
    ["e2", "Tab+a"],
  ])(
    "%s au focus, « %j », illisible : l'élément ne change rien à son jugement, un envoi, et la touche part sans vérification",
    async (ref, key) => {
      const { gateway, calls, asked } = await setup(instantane(ref));
      await presser(gateway, key);
      const candidate = premier(asked);
      expect(elementOf(candidate)).toBeUndefined();
      expect(judgedKinds(candidate)).toStrictEqual({
        kind: "sending",
        also: undefined,
        send: "sending",
      });
      expect(calls).toEqual([{ path: "key", body: { key } }]);
    },
  );
});
