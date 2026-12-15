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
  type ApprovalPolicyStore,
  type ApprovalRule,
  type ApprovalTeamRule,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway, intentOf } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";
import { factsFromAuditRow } from "../src/what-if";
import { checkAction } from "../src/what-if-check";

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

/** Escouade (#1006) : ce que la porte ne sait pas d'une combinaison illisible. */
const INCONNU =
  "This key combination presses its keys one after another, and the element that receives them after the first one isn't known.";

/** La carte d'une combinaison illisible : un envoi, et l'élément inconnu. */
const DEMANDE_INCONNU = `Sending something to other people asks you every time. ${INCONNU}`;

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
      // Escouade (#1006) : la carte dit aussi l'élément inconnu (`key_element_unknown`).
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
          reason: DEMANDE_INCONNU,
          reasonId: "key_element_unknown",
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

/**
 * Escouade (#1006, relevé par la revue de la PR 988) : Playwright presse les parties d'une
 * combinaison illisible l'une après l'autre. `Tab+Enter` dans un champ presse l'élément suivant, que
 * l'instantané ne nomme pas : si c'est « Supprimer » et que l'administrateur a laissé les suppressions
 * aux membres, la carte d'un envoi ne l'appliquait pas. La porte dit maintenant l'élément inconnu, et
 * applique le réglage le plus strict de l'administrateur, toutes catégories comprises.
 */
describe("une combinaison illisible vise un élément inconnu : le réglage le plus strict (#1006)", () => {
  const decider = (
    candidate: ApprovalCandidate,
    actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>,
  ) =>
    decideAction({
      candidate,
      team: [],
      personal: [],
      conversation: [],
      customRulesEnabled: true,
      autoReview: false,
      askBeforeChanges: false,
      ...(actionKinds ? { actionKinds } : {}),
    });

  /** Les éléments dont un clic n'a pas de catégorie : l'élément suivant reste inconnu. */
  const SANS_CATEGORIE = (key: string) => [
    touche("Message", "textbox", key),
    touche("Objet", "textbox", key),
    touche("Gras", "button", key),
    sansElement(key),
  ];

  test.each(ILLISIBLES)(
    "« %j » dans un champ, sur « Gras » ou sans élément : les suppressions laissées aux membres s'appliquent",
    async (key) => {
      for (const actionKinds of [
        { deleting: "hand_off" },
        { sending: "open", deleting: "hand_off" },
      ] as const)
        for (const candidate of SANS_CATEGORIE(key))
          expect(await decider(candidate, actionKinds)).toEqual({
            behaviour: "hand_off",
            source: "safety",
            kind: "deleting",
            reason: `${INCONNU} It could be deleting something, which your admin set to be yours to do.`,
            reasonId: "key_element_unknown_yours",
          });
    },
  );

  test("chaque catégorie laissée aux membres s'applique, la première dans l'ordre des catégories", async () => {
    for (const [actionKinds, kind] of [
      [{ payments: "hand_off" }, "payments"],
      [{ security_settings: "hand_off" }, "security_settings"],
      [{ credentials: "hand_off", sharing: "open" }, "credentials"],
      [{ security_settings: "hand_off", publishing: "hand_off" }, "publishing"],
    ] as const)
      expect(
        await decider(touche("Objet", "textbox", "Tab+Enter"), actionKinds),
      ).toMatchObject({
        behaviour: "hand_off",
        kind,
        reasonId: "key_element_unknown_yours",
      });
  });

  test("ce que la touche sait passe d'abord : sa catégorie laissée aux membres le dit dans sa propre phrase", async () => {
    expect(
      await decider(touche("Message", "textbox", "Tab+Enter"), {
        deleting: "hand_off",
        sending: "hand_off",
      }),
    ).toEqual({
      behaviour: "hand_off",
      source: "safety",
      kind: "sending",
      reason:
        "Sending something to other people is yours to do. Your admin set this.",
      reasonId: "kind_yours_set",
    });
    // Sur « Supprimer », la catégorie de son clic, avant celle des paiements, la première de l'ordre
    // après elle.
    expect(
      await decider(touche("Supprimer", "button", "Enter+a"), {
        payments: "hand_off",
        deleting: "hand_off",
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      kind: "deleting",
      reasonId: "kind_yours_set",
    });
    // Les suppressions ouvertes, les paiements laissés aux membres : l'élément inconnu les applique.
    expect(
      await decider(touche("Supprimer", "button", "Enter+a"), {
        payments: "hand_off",
        deleting: "open",
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      kind: "payments",
      reasonId: "key_element_unknown_yours",
    });
  });

  test.each(ILLISIBLES)(
    "« %j » par défaut, ou sous un « Demander » de l'administrateur : une carte fermée qui dit l'élément inconnu",
    async (key) => {
      for (const actionKinds of [
        undefined,
        { sending: "ask" },
        { deleting: "ask", sending: "open" },
      ] as const)
        for (const candidate of SANS_CATEGORIE(key))
          expect(await decider(candidate, actionKinds)).toEqual({
            behaviour: "ask",
            source: "safety",
            kind: "sending",
            closed: true,
            reason: DEMANDE_INCONNU,
            reasonId: "key_element_unknown",
          });
      // Sur « Supprimer », la carte garde ses deux catégories : un envoi d'abord, fermée.
      expect(await decider(touche("Supprimer", "button", key))).toMatchObject({
        behaviour: "ask",
        kind: "sending",
        closed: true,
        reasonId: "key_element_unknown",
      });
    },
  );

  test("tout ouvert : la carte reste fermée, et une relecture automatique ne la passe pas", async () => {
    const ouvert = Object.fromEntries(
      (
        [
          "deleting",
          "sending",
          "sharing",
          "publishing",
          "payments",
          "credentials",
          "security_settings",
        ] as const
      ).map((kind) => [kind, "open"]),
    ) as Record<ActionKind, ActionKindPolicy>;
    const outcome = await decideAction({
      candidate: touche("Objet", "textbox", "Tab+Enter"),
      team: [],
      personal: [],
      conversation: [],
      customRulesEnabled: true,
      autoReview: true,
      model: async () =>
        JSON.stringify({
          verdict: "proceed",
          preApproved: true,
          safety: "none",
          reason: "Fine.",
        }),
      askBeforeChanges: false,
      actionKinds: ouvert,
    });
    expect(outcome).toEqual({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason: DEMANDE_INCONNU,
      reasonId: "key_element_unknown",
    });
  });

  test("une touche lisible ne change pas : les suppressions laissées aux membres ne visent que les suppressions", async () => {
    for (const [candidate, attendu] of [
      [touche("Objet", "textbox", "Enter"), { behaviour: "allow" }],
      [touche("Objet", "textbox", "Tab"), { behaviour: "allow" }],
      [
        touche("Message", "textbox", "Enter"),
        { behaviour: "ask", kind: "sending", reasonId: "kind_asks_every_time" },
      ],
      [
        touche("Payer", "button", "Shift+Enter"),
        {
          behaviour: "ask",
          kind: "payments",
          reasonId: "kind_asks_every_time",
        },
      ],
    ] as const)
      expect(await decider(candidate, { deleting: "hand_off" })).toMatchObject(
        attendu,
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

  /*
   * Escouade (#1006) : `Tab+Enter` dans « Objet » au focus presse l'élément suivant, inconnu. La
   * touche part sans vérification (seul l'élément qu'elle presse en premier se vérifie), et la porte
   * applique le réglage le plus strict de l'administrateur.
   */
  test("e2 au focus, « Tab+Enter » : l'élément suivant est inconnu, et les suppressions laissées aux membres s'appliquent", async () => {
    const { gateway, asked } = await setup(instantane("e2"));
    await presser(gateway, "Tab+Enter");
    const candidate = premier(asked);
    expect(
      await decideAction({
        candidate,
        team: [],
        personal: [],
        conversation: [],
        customRulesEnabled: true,
        autoReview: false,
        askBeforeChanges: false,
        actionKinds: { deleting: "hand_off" },
      }),
    ).toMatchObject({
      behaviour: "hand_off",
      kind: "deleting",
      reasonId: "key_element_unknown_yours",
    });
  });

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

/**
 * Escouade (#1006) : « Pourquoi ? » sur la ligne du registre d'une combinaison illisible dit ce que la
 * porte a décidé, le réglage le plus strict de toutes les catégories, et pourquoi : l'élément inconnu.
 */
describe("« Pourquoi ? » sur une combinaison illisible (#1006)", () => {
  const ligne = (key: string) =>
    factsFromAuditRow(
      {
        id: "ligne-1006",
        actorUserId: "personne-978",
        initiatorKind: "person",
        initiatorId: null,
        eventType: "computer.action_allowed",
        targetType: "computer",
        targetId: "computer_key",
        createdAt: "2026-12-15T00:00:00.000Z",
        payload: {
          actor: "personne-978",
          bot: "bot-978",
          action: "computer_key",
          key,
          page: PAGE,
          decision: { allowed: true, mode: "enforce", rule: "true" },
        },
      },
      { bots: [], people: [], groups: [], apps: [] },
    );

  const pourquoi = async (
    key: string,
    actionKinds: Partial<Record<ActionKind, ActionKindPolicy>>,
    team: ApprovalTeamRule[] = [],
  ) => {
    const lue = ligne(key);
    if (!lue) throw new Error("La ligne n'a pas été lue.");
    const policy = {
      preferences: async () => ({
        enabled: false,
        autoReview: false,
        hostCommands: "ask",
      }),
      teamSettings: async () => ({
        enforceAutoReview: false,
        customRulesEnabled: true,
        hostCommandsCap: "ask",
        actionKinds,
      }),
      teamRules: async () => team,
    } as unknown as ApprovalPolicyStore;
    const resultat = await checkAction(
      lue.facts,
      {
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
        enterprise: () => null,
        grant: async () => ({ allowed: true }),
        approvals: { policy, rules: async () => [] },
      },
      { bot: "Le collègue", person: "Camille" },
    );
    return {
      outcome: resultat.outcome,
      safety: resultat.layers.find((layer) => layer.id === "safety"),
    };
  };

  const PRESSE =
    "This key combination presses its keys one after another, so the element that receives them after the first one isn't known.";

  test("les suppressions laissées aux membres : la porte la laisse à la personne, et la couche le dit", async () => {
    expect(await pourquoi("Tab+Enter", { deleting: "hand_off" })).toMatchObject(
      {
        outcome: "hands_off",
        safety: {
          verdict: "hands_off",
          summary: `${PRESSE} It could be deleting something, which the team set to be left to the person.`,
        },
      },
    );
  });

  test("sa propre catégorie laissée aux membres : la couche le dit dans la phrase d'une catégorie", async () => {
    expect(
      await pourquoi("Tab+Enter", {
        sending: "hand_off",
        deleting: "hand_off",
      }),
    ).toMatchObject({
      outcome: "hands_off",
      safety: {
        verdict: "hands_off",
        summary:
          "The team set sending something to other people to be left to the person.",
      },
    });
  });

  test("tout ouvert : elle demande quand même, et la couche le dit", async () => {
    expect(
      await pourquoi("Tab+Enter", { sending: "open", deleting: "open" }),
    ).toMatchObject({
      outcome: "asks",
      safety: {
        verdict: "asks",
        summary: `${PRESSE} It asks every time, with Allow once and Deny only, whatever the team opened.`,
      },
    });
  });

  test("une règle « Vous laisser la main » passe avant sa carte : la couche ne décide de rien", async () => {
    expect(
      await pourquoi("Tab+Enter", {}, [
        {
          id: "equipe-1006",
          botId: "*",
          toolRef: "computer_key",
          effect: "*",
          scope: "*",
          behaviour: "hand_off",
          revokedAt: null,
          createdAt: new Date(0),
          createdBy: null,
        },
      ]),
    ).toMatchObject({
      outcome: "hands_off",
      safety: {
        verdict: "allows",
        summary: `${PRESSE} It asks every time, with Allow once and Deny only, whatever the team opened. Here a rule that leaves it to the person comes first.`,
      },
    });
  });
});
