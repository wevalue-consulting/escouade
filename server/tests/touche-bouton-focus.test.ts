// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#815, relevé par la revue de la PR 814) : Entrée ou Espace sur un bouton, un lien ou une
 * entrée de menu qui a le focus l'active comme un clic. La porte des validations ne lisait le
 * libellé d'un bouton que pour un clic : la touche passait sans la carte de sa catégorie (« Envoyer »,
 * « Programmer l'envoi » et le choix de l'heure, « Supprimer », « Payer »…), et sans les refus d'un
 * envoi reconnu.
 *
 * - Une touche qui cite la ref d'un tel élément se juge comme un clic sur lui (`pressedLikeAClick`,
 *   approvals/policy.ts).
 * - Une touche sans ref presse l'élément qui a le focus : celui que le dernier instantané dit
 *   l'avoir (`focused`, relevé par l'ordinateur). La passerelle la juge sur lui quand il lui donne une
 *   catégorie, et passe à l'ordinateur l'élément jugé, que celui-ci vérifie avant de presser
 *   (`govern`, computer/gateway.ts ; agent-computer/src/focused-key.ts).
 * - Sans élément connu, la touche se juge comme avant.
 */
import { describe, expect, test } from "bun:test";
import {
  CUT_ON_CARD,
  SECRET_HIDDEN_ON_CARD,
} from "../src/approvals/always-ask";
import {
  decideAction,
  judgedKinds,
  pressedLikeAClick,
  recognizedSend,
  safetyRequirement,
} from "../src/approvals/policy";
import {
  type ActionKind,
  type ActionKindPolicy,
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalGate,
  ApprovalRefusedError,
  type ApprovalRule,
  approvalPreview,
  WHOLE_TEXT_LIMITS,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import { StaleSnapshotError } from "../src/computer/client";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";

const PAGE = "https://mail.example.org/boite/nouveau";

/** Un clic de l'ordinateur sur un élément, comme `computer/gateway.ts` le passe à la porte. */
const clic = (
  name: string,
  options: { role?: string; within?: string } = {},
): ApprovalCandidate => ({
  actorId: "personne-815",
  botId: "bot-815",
  toolRef: "computer_click",
  effect: "write",
  scope: new URL(PAGE).host,
  args: { ref: "e9", snapshotId: 4 },
  target: {
    pageUrl: PAGE,
    element: {
      ref: "e9",
      role: options.role ?? "button",
      name,
      ...(options.within === undefined ? {} : { within: options.within }),
    },
    snapshotId: 4,
  },
});

/** Une touche sur ce même élément, par sa ref ou parce qu'il a le focus. */
const touche = (
  name: string,
  options: { role?: string; within?: string; key?: string } = {},
): ApprovalCandidate => ({
  ...clic(name, options),
  toolRef: "computer_key",
  args: { key: options.key ?? "Enter", ref: "e9", snapshotId: 4 },
});

const categorie = (candidate: ApprovalCandidate) =>
  safetyRequirement(candidate)?.id;

/** Le libellé français, son équivalent anglais, le rôle de l'élément et la catégorie d'un clic. */
const BOUTONS: [string, string, string, string][] = [
  ["Envoyer", "Send", "button", "sending"],
  ["Répondre à tous", "Reply all", "button", "sending"],
  ["Valider et envoyer", "Confirm and send", "button", "sending"],
  ["Programmer l'envoi", "Schedule send", "menuitem", "sending"],
  ["Supprimer", "Delete", "button", "deleting"],
  ["Mettre à la corbeille", "Move to trash", "menuitem", "deleting"],
  ["Supprimer définitivement", "Delete forever", "menuitemradio", "deleting"],
  ["Supprimer", "Delete", "link", "deleting"],
  ["Payer", "Pay", "button", "payments"],
  ["Envoyer 20 €", "Send $20", "button", "payments"],
  ["Commander", "Buy now", "button", "payments"],
  [
    "S'abonner pour 9,99 € par mois",
    "Subscribe for $9.99 a month",
    "button",
    "payments",
  ],
  ["Changer le mot de passe", "Change password", "button", "credentials"],
  ["Rendre public", "Make public", "menuitemcheckbox", "security_settings"],
  ["Partager le dossier", "Share folder", "menuitemcheckbox", "sharing"],
  ["Paramètres de sécurité", "Security settings", "link", "security_settings"],
  ["Partager", "Share", "button", "sharing"],
  ["Publier", "Post", "button", "publishing"],
];

/**
 * Les touches qui activent l'élément qui a le focus, comme un clic : Entrée seule ou avec Maj, Espace
 * avec ou sans touche tenue (vérifié dans Chromium, revue de la PR 824).
 */
const TOUCHES = [
  "Enter",
  "Space",
  " ",
  "NumpadEnter",
  "Shift+Enter",
  "Shift+NumpadEnter",
  "Shift+Space",
  "Control+Space",
  "Meta+Space",
  "Alt+Space",
  "Control+ ",
  "\n",
  "\r",
];

/**
 * Ctrl+Entrée et Cmd+Entrée : sur un bouton, Chromium ne le clique pas, c'est le raccourci d'envoi
 * de la page qui part (revue de la PR 824). Elles restent un envoi, comme avant #815.
 */
const RACCOURCIS_ENVOI = [
  "Control+Enter",
  "Meta+Enter",
  "ControlOrMeta+Enter",
  "Control+NumpadEnter",
  "Control+Shift+Enter",
];

describe("Entrée ou Espace sur un bouton, un lien ou une entrée de menu se juge comme un clic sur lui (#815)", () => {
  test.each(BOUTONS)(
    "« %s » et « %s » (%s) : la même catégorie et la même carte qu'un clic",
    (francais, anglais, role, kind) => {
      for (const libelle of [francais, anglais]) {
        const attendu = safetyRequirement(clic(libelle, { role }));
        expect(attendu?.id).toBe(kind as never);
        for (const key of TOUCHES)
          expect(safetyRequirement(touche(libelle, { role, key }))).toEqual(
            attendu,
          );
      }
    },
  );

  test("un identifiant changé par une touche revient à la personne, comme par un clic", () => {
    for (const libelle of ["Changer le mot de passe", "Change password"])
      expect(safetyRequirement(touche(libelle))?.behaviour).toBe("hand_off");
  });

  test("le choix de l'heure dans le menu d'un envoi programmé, à Entrée ou à Espace, est un envoi", () => {
    for (const [heure, menu] of [
      ["Demain matin 10 déc., 08:00", "Programmer l'envoi"],
      ["Tomorrow morning Dec 10, 8:00 AM", "Schedule send"],
    ] as const)
      for (const key of ["Enter", "Space"]) {
        expect(categorie(clic(heure, { role: "menuitem", within: menu }))).toBe(
          "sending",
        );
        expect(
          categorie(touche(heure, { role: "menuitem", within: menu, key })),
        ).toBe("sending");
        expect(
          recognizedSend(
            touche(heure, { role: "menuitem", within: menu, key }),
          ),
        ).toBe("sending");
        // La même heure dans un autre menu reste ordinaire, par une touche comme par un clic.
        expect(
          categorie(
            touche(heure, {
              role: "menuitem",
              within: "Mettre en attente jusqu'à…",
              key,
            }),
          ),
        ).toBeUndefined();
      }
  });

  test("un envoi par une touche est un envoi reconnu, même quand il parle d'argent", () => {
    for (const libelle of ["Envoyer", "Send", "Répondre", "Reply"])
      expect(recognizedSend(touche(libelle))).toBe("sending");
    // « Envoyer 20 € » a la carte d'un paiement, et reste un envoi reconnu (#808).
    expect(categorie(touche("Envoyer 20 €"))).toBe("payments");
    expect(recognizedSend(touche("Envoyer 20 €"))).toBe("sending");
    expect(recognizedSend(touche("Payer"))).toBeUndefined();
  });
});

describe("ce qui reste ordinaire (#815)", () => {
  // Escouade (#978) : « Enter+a » n'y est plus. Playwright n'y tient pas Entrée : il la presse, ce qui
  // clique le bouton au focus, puis tape « a ». La porte la juge au plus strict, comme toute
  // combinaison dont une touche tenue n'est pas une touche de modification (`touches-de-cote.test.ts`).
  test.each(["Tab", "Escape", "ArrowDown", "a", "Shift", "Shift+Tab"])(
    "la touche « %s » sur « Envoyer », « Supprimer » ou « Partager » n'active rien : pas de carte",
    (key) => {
      for (const libelle of [
        "Envoyer",
        "Send",
        "Supprimer",
        "Delete",
        "Partager",
        "Share",
        "Programmer l'envoi",
      ])
        expect(categorie(touche(libelle, { key }))).toBeUndefined();
    },
  );

  // Une case, un bouton radio et un interrupteur se jugent comme un clic depuis #826
  // (`touche-focus-politique.test.ts`).
  test.each(["textbox", "searchbox", "combobox", "tab", "option"])(
    "Entrée sur un élément « %s » nommé « Supprimer » ou « Partager » ne se juge pas comme un clic",
    (role) => {
      for (const libelle of ["Supprimer", "Delete", "Partager", "Share"])
        for (const key of ["Enter", "Space"])
          expect(categorie(touche(libelle, { role, key }))).toBeUndefined();
    },
  );

  test.each(RACCOURCIS_ENVOI)(
    "« %s » sur un bouton, un lien ou une entrée de menu ne le clique pas : il reste un envoi, comme avant",
    (key) => {
      for (const [libelle, role] of [
        ["Supprimer le brouillon", "button"],
        ["Delete", "button"],
        ["Supprimer", "link"],
        ["Partager", "button"],
        ["Share", "menuitem"],
        ["Publier", "button"],
        ["Envoyer", "button"],
        ["Send", "button"],
      ] as const) {
        const candidate = touche(libelle, { role, key });
        expect(pressedLikeAClick(candidate)).toBe(false);
        expect(categorie(candidate)).toBe("sending");
        expect(recognizedSend(candidate)).toBe("sending");
      }
    },
  );

  /*
   * Escouade (#835, revue de la PR 833) : Alt+Entrée n'active pas un vrai bouton, mais un bouton
   * peut être un lien (`<a href role="button">`), qu'elle active, et que l'instantané ne distingue
   * pas : elle s'y juge comme un clic. Sur une entrée de menu, non, comme avant.
   */
  test("Alt+Entrée sur un bouton, qui peut être un lien, se juge comme un clic ; sur une entrée de menu, non (#835)", () => {
    for (const libelle of ["Supprimer", "Delete", "Envoyer", "Send"]) {
      const candidate = touche(libelle, { key: "Alt+Enter" });
      expect(pressedLikeAClick(candidate)).toBe(true);
      expect(categorie(candidate)).toBe(categorie(clic(libelle)));
      const menu = touche(libelle, { key: "Alt+Enter", role: "menuitem" });
      expect(pressedLikeAClick(menu)).toBe(false);
      expect(categorie(menu)).toBeUndefined();
    }
  });

  test("un clic ordinaire reste ordinaire par une touche", () => {
    for (const [libelle, role] of [
      ["Messages envoyés", "link"],
      ["Sent", "link"],
      ["Éléments supprimés", "link"],
      ["Annuler l'envoi programmé", "button"],
      ["Cancel scheduled send", "button"],
      ["Effacer la recherche", "button"],
      ["Gras", "button"],
      ["Bold", "button"],
    ] as const) {
      expect(categorie(clic(libelle, { role }))).toBeUndefined();
      expect(categorie(touche(libelle, { role }))).toBeUndefined();
    }
  });

  test("« Invité », participe, reste ordinaire par une touche comme par un clic ; « Inviter » est un partage", () => {
    for (const key of ["Enter", "Space"]) {
      expect(categorie(touche("Invité", { key }))).toBeUndefined();
      expect(categorie(touche("Invité par Camille", { key }))).toBeUndefined();
      expect(categorie(touche("Inviter", { key }))).toBe("sharing");
      expect(categorie(touche("Invite", { key }))).toBe("sharing");
    }
  });

  test("une touche sans élément se juge comme avant", () => {
    const sansElement: ApprovalCandidate = {
      ...touche("Envoyer"),
      target: { pageUrl: PAGE },
    };
    expect(pressedLikeAClick(sansElement)).toBe(false);
    expect(categorie(sansElement)).toBeUndefined();
    // Ctrl+Entrée envoie toujours, avec ou sans élément.
    expect(categorie({ ...sansElement, args: { key: "Control+Enter" } })).toBe(
      "sending",
    );
  });

  test("seuls un clic et une touche pressent l'élément : un survol du bouton « Envoyer » n'est pas un envoi", () => {
    const survol: ApprovalCandidate = {
      ...touche("Envoyer"),
      toolRef: "computer_hover",
    };
    expect(pressedLikeAClick(survol)).toBe(false);
    expect(categorie(survol)).toBeUndefined();
  });

  test("une frappe suivie d'Entrée sur un bouton n'est pas un clic : elle tape dans un champ", () => {
    expect(
      pressedLikeAClick({
        ...touche("Envoyer"),
        toolRef: "computer_type",
        args: { ref: "e9", text: "Bonjour", submit: true },
      }),
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------------ */
/* Par la passerelle de l'ordinateur                                                                 */
/* ------------------------------------------------------------------------------------------------ */

const SEAT = botSeat("bot-815");
const ACTOR = { id: "personne-815" };

/** Une page de messagerie, son instantané, et l'élément qui a le focus quand il a été pris. */
function instantane(
  elements: SnapshotElement[],
  focus?: string | string[],
  url = PAGE,
): SnapshotResult {
  const focuses = focus === undefined ? [] : [focus].flat();
  return {
    snapshotId: 7,
    url,
    title: "Nouveau message",
    truncated: false,
    elements: elements.map((element) =>
      focuses.includes(element.ref)
        ? { ...element, focused: true as const }
        : element,
    ),
  };
}

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "button", name: "Envoyer" },
  { ref: "e3", role: "button", name: "Supprimer" },
  { ref: "e4", role: "button", name: "Payer" },
  { ref: "e5", role: "button", name: "Changer le mot de passe" },
  { ref: "e6", role: "button", name: "Gras" },
  { ref: "e7", role: "textbox", name: "Objet" },
  {
    ref: "e8",
    role: "menuitem",
    name: "Demain matin 10 déc., 08:00",
    within: "Programmer l'envoi",
  },
  { ref: "e9", role: "link", name: "Send" },
];

/**
 * Un ordinateur qui note les actions qui l'atteignent et ce qu'elles lui envoient, une porte qui note
 * ce qu'elle reçoit et laisse passer. `session` dit quelle exécution de l'ordinateur répond, à la
 * prise de l'instantané puis à la touche.
 */
async function setup(
  snapshot: SnapshotResult,
  options: { sessions?: [string, string]; key?: Response } = {},
) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const rows: AuditEventInput[] = [];
  const asked: ApprovalCandidate[] = [];
  const sessions = [...(options.sessions ?? [])];
  const provider: ComputerProvider = {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
    ...(options.sessions
      ? { sessionOf: async () => sessions.shift() ?? options.sessions?.[1] }
      : {}),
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
  const shown = await gateway.snapshot(SEAT);
  return { gateway, calls, rows, asked, shown };
}

/** L'appel du modèle, tel que la porte le reçoit par la continuation. */
function continuation(args: Record<string, unknown>): ApprovalContinuation {
  return {
    runId: "run-815",
    threadId: "thread-815",
    toolCallId: "call-815",
    toolName: "computer_key",
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** Une touche, sous l'appel du modèle ; `call` ajoute à cet appel ce que la carte en montrerait. */
function presser(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  input: { key: string; ref?: string },
  call: Record<string, unknown> = {},
) {
  const args = input.ref ? { ...input, snapshotId: 7 } : { key: input.key };
  return withApprovalContext(continuation({ ...args, ...call }), () =>
    gateway.key(SEAT, ACTOR, args),
  );
}

const elementOf = (candidate: ApprovalCandidate | undefined) =>
  (candidate?.target as { element?: SnapshotElement } | undefined)?.element;

describe("par l'ordinateur du collègue IA : une touche sur l'élément qui a le focus (#815)", () => {
  test("Entrée sans ref, quand « Envoyer » a le focus : la porte la juge sur ce bouton, et l'ordinateur reçoit l'élément à vérifier", async () => {
    const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e2"));
    const result = await presser(gateway, { key: "Enter" });

    expect(asked).toHaveLength(1);
    expect(recognizedSend(asked[0] as ApprovalCandidate)).toBe("sending");
    // L'élément tel que la cible d'un clic le porte : le focus relevé ne le suit pas.
    expect(elementOf(asked[0])).toEqual({
      ref: "e2",
      role: "button",
      name: "Envoyer",
    });
    // La touche part avec l'élément jugé et son instantané, que l'ordinateur vérifie.
    expect(calls).toEqual([
      {
        path: "key",
        body: { key: "Enter", focused: "e2", snapshotId: 7 },
      },
    ]);
    // Le collègue IA ne lit pas quel élément avait le focus.
    expect(result).not.toHaveProperty("element");
    expect(JSON.stringify(result)).not.toContain("Envoyer");
  });

  test.each([
    ["e3", "Space", "deleting", "ask"],
    ["e4", "Enter", "payments", "ask"],
    ["e5", "Enter", "credentials", "hand_off"],
    ["e8", "Space", "sending", "ask"],
    ["e9", "Enter", "sending", "ask"],
  ])(
    "%s qui a le focus, %s sans ref : la carte de sa catégorie (%s)",
    async (ref, key, kind, behaviour) => {
      const { gateway, calls, asked } = await setup(instantane(ELEMENTS, ref));
      await presser(gateway, { key });

      expect(elementOf(asked[0])?.ref).toBe(ref);
      expect(safetyRequirement(asked[0] as ApprovalCandidate)).toMatchObject({
        id: kind,
        behaviour,
      });
      expect(calls[0]?.body).toEqual({ key, focused: ref, snapshotId: 7 });
    },
  );

  test("une touche qui cite sa ref se juge sur cet élément, pas sur celui qui a le focus", async () => {
    const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e2"));
    await presser(gateway, { key: "Enter", ref: "e3" });
    await presser(gateway, { key: "Enter", ref: "e7" });

    expect(asked.map((candidate) => elementOf(candidate)?.name)).toEqual([
      "Supprimer",
      "Objet",
    ]);
    expect(asked.map((candidate) => categorie(candidate))).toEqual([
      "deleting",
      undefined,
    ]);
    // Avec une ref, la touche presse cet élément : rien d'autre n'est à vérifier.
    expect(calls.map((call) => call.body)).toEqual([
      { key: "Enter", ref: "e3", snapshotId: 7 },
      { key: "Enter", ref: "e7", snapshotId: 7 },
    ]);
  });

  test("un clic ou une touche qui cite l'élément qui a le focus le porte comme avant, sans le focus relevé", async () => {
    const { gateway, asked } = await setup(instantane(ELEMENTS, "e2"));
    await presser(gateway, { key: "Enter", ref: "e2" });
    await withApprovalContext(
      {
        ...continuation({ ref: "e2", snapshotId: 7 }),
        toolName: "computer_click",
      },
      () => gateway.click(SEAT, ACTOR, { ref: "e2", snapshotId: 7 }),
    );
    for (const candidate of asked) {
      expect(elementOf(candidate)).toEqual({
        ref: "e2",
        role: "button",
        name: "Envoyer",
      });
      expect(recognizedSend(candidate)).toBe("sending");
    }
    expect(asked).toHaveLength(2);
  });

  test("un élément qui a le focus sans donner de catégorie, ou un champ, laisse la touche comme avant", async () => {
    // « Gras » n'a pas de catégorie ; « Objet » est un champ, où Entrée se juge par son nom, pas par
    // le focus d'un instantané qui a pu vieillir. La zone « Message », où Entrée envoie, se juge au
    // focus depuis #828 (`touche-envoi-focus.test.ts`).
    for (const ref of ["e6", "e7"]) {
      const { gateway, calls, asked } = await setup(instantane(ELEMENTS, ref));
      await presser(gateway, { key: "Enter" });

      expect(elementOf(asked[0])).toBeUndefined();
      expect(categorie(asked[0] as ApprovalCandidate)).toBeUndefined();
      // Sans vérification : une touche ordinaire après une frappe dans un autre champ part comme
      // avant.
      expect(calls[0]?.body).toEqual({ key: "Enter" });
    }
  });

  test("une touche qui n'active rien ne se juge pas sur l'élément qui a le focus", async () => {
    for (const key of ["Tab", "Escape", "ArrowDown", "a"]) {
      const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e2"));
      await presser(gateway, { key });
      expect(elementOf(asked[0])).toBeUndefined();
      expect(categorie(asked[0] as ApprovalCandidate)).toBeUndefined();
      expect(calls[0]?.body).toEqual({ key });
    }
  });

  test("Ctrl+Entrée et Cmd+Entrée sur le bouton qui a le focus restent un envoi : la page ne clique pas le bouton, son raccourci d'envoi part", async () => {
    // Sur « Envoyer » ou le lien « Send » : la touche se juge sans le bouton, comme avant #815, un
    // envoi reconnu. Elle part sans vérification du focus, qui la refuserait après une frappe dans le
    // corps du message, et la carte ne nomme pas un bouton qui n'ajoute rien à l'envoi.
    for (const ref of ["e2", "e9"])
      for (const key of ["Control+Enter", "Meta+Enter"]) {
        const { gateway, calls, asked } = await setup(
          instantane(ELEMENTS, ref),
        );
        await presser(gateway, { key });
        expect(elementOf(asked[0])).toBeUndefined();
        expect(categorie(asked[0] as ApprovalCandidate)).toBe("sending");
        expect(recognizedSend(asked[0] as ApprovalCandidate)).toBe("sending");
        expect(calls[0]?.body).toEqual({ key });
      }
    /*
     * Escouade (#835, revue de la PR 833) : « Supprimer » ou « Payer » peut être un lien qui se dit
     * bouton, que ces touches activent avec le raccourci d'envoi. La carte nomme le bouton, un envoi
     * et sa catégorie, et l'ordinateur vérifie qu'il a toujours le focus.
     */
    for (const [ref, also] of [
      ["e3", "deleting"],
      ["e4", "payments"],
    ] as const)
      for (const key of ["Control+Enter", "Meta+Enter"]) {
        const { gateway, calls, asked } = await setup(
          instantane(ELEMENTS, ref),
        );
        await presser(gateway, { key });
        expect(elementOf(asked[0])?.ref).toBe(ref);
        expect(judgedKinds(asked[0] as ApprovalCandidate)).toEqual({
          kind: "sending",
          also,
          send: "sending",
        });
        expect(calls[0]?.body).toEqual({ key, focused: ref, snapshotId: 7 });
      }
  });

  test("Ctrl+Entrée sur « Supprimer » qui a le focus, appel qui cache un secret : refusé avant la carte, comme un envoi", async () => {
    for (const ref of [undefined, "e3"]) {
      const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e3"));
      const refused = await presser(
        gateway,
        { key: "Control+Enter", ...(ref ? { ref } : {}) },
        { note: "token: zz824raccourci" },
      ).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ApprovalRefusedError);
      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
    }
  });

  test("un instantané sans focus (un ordinateur d'avant #815, ou la page elle-même), ou avec deux, laisse la touche comme avant", async () => {
    for (const focus of [undefined, ["e2", "e3"]]) {
      const { gateway, calls, asked } = await setup(
        instantane(ELEMENTS, focus),
      );
      await presser(gateway, { key: "Enter" });
      expect(elementOf(asked[0])).toBeUndefined();
      expect(categorie(asked[0] as ApprovalCandidate)).toBeUndefined();
      expect(calls[0]?.body).toEqual({ key: "Enter" });
    }
  });

  test("l'instantané d'une autre exécution de l'ordinateur ne dit pas où est le focus", async () => {
    // Pris avant que l'ordinateur ne soit remplacé : sa page n'existe plus.
    const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e2"), {
      sessions: ["run-1", "run-2"],
    });
    await presser(gateway, { key: "Enter" });
    expect(elementOf(asked[0])).toBeUndefined();
    expect(calls[0]?.body).toEqual({ key: "Enter" });

    // La même exécution : la touche se juge sur le bouton.
    const meme = await setup(instantane(ELEMENTS, "e2"), {
      sessions: ["run-1", "run-1"],
    });
    await presser(meme.gateway, { key: "Enter" });
    expect(elementOf(meme.asked[0])?.name).toBe("Envoyer");
  });

  test("le collègue IA lit l'instantané comme avant : sans l'élément qui a le focus", async () => {
    const { shown } = await setup(instantane(ELEMENTS, "e2"));
    expect(shown.elements.map((element) => element.name)).toEqual(
      ELEMENTS.map((element) => element.name),
    );
    for (const element of shown.elements)
      expect(Object.keys(element)).not.toContain("focused");
  });

  test("l'ordinateur qui répond que le focus a bougé : la touche n'est pas faite, et le collègue IA reprend un instantané", async () => {
    const { gateway, rows } = await setup(instantane(ELEMENTS, "e2"), {
      key: Response.json(
        { error: "The focus has moved since the last snapshot.", stale: true },
        { status: 409 },
      ),
    });
    const refused = await presser(gateway, { key: "Enter" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(StaleSnapshotError);
    expect(rows.at(-1)?.eventType).toBe("computer.action_failed");
  });
});

/** « Toujours ici », tel que la carte de cette catégorie l'enregistre. */
const toujoursIci = (
  action: ApprovalCandidate,
  kind: ActionKind,
): ApprovalRule => ({
  id: `toujours-${kind}`,
  ownerUserId: action.actorId,
  botId: action.botId,
  toolRef: action.toolRef,
  effect: action.effect,
  scope: action.scope,
  behaviour: "allow",
  account: null,
  kind,
  revokedAt: null,
  createdAt: new Date(),
});

/** La décision de la porte sous les réglages d'un administrateur, comme `envoi-qui-parle-paiement`. */
const decider = (
  action: ApprovalCandidate,
  actionKinds: Partial<Record<ActionKind, ActionKindPolicy>>,
  personal: ApprovalRule[] = [],
) =>
  decideAction({
    candidate: action,
    team: [],
    personal,
    conversation: [],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
    actionKinds,
  });

/** Les pages où un clic sur « Supprimer » est de deux catégories (#808). */
const PAGES_DE_DEUX_CATEGORIES = [
  ["une page de paiement", "https://shop.example.org/checkout", "payments"],
  [
    "une page de réglages de sécurité",
    "https://compte.example.org/settings/security",
    "security_settings",
  ],
] as const;

describe("par l'ordinateur : la seconde catégorie que l'élément qui a le focus donne à la touche (#815, revue de la PR 824)", () => {
  test.each(PAGES_DE_DEUX_CATEGORIES)(
    "Entrée sans ref sur « Supprimer » qui a le focus, sur %s : jugée comme le clic, deux catégories, et la carte nomme le bouton",
    async (_page, url, premiere) => {
      const touche = await setup(instantane(ELEMENTS, "e3", url));
      await presser(touche.gateway, { key: "Enter" });
      const clic = await setup(instantane(ELEMENTS, "e3", url));
      await withApprovalContext(
        {
          ...continuation({ ref: "e3", snapshotId: 7 }),
          toolName: "computer_click",
        },
        () => clic.gateway.click(SEAT, ACTOR, { ref: "e3", snapshotId: 7 }),
      );
      const [parTouche] = touche.asked;
      const [parClic] = clic.asked;
      if (!parTouche || !parClic)
        throw new Error("La porte n'a pas été consultée.");

      expect(judgedKinds(parClic)).toMatchObject({
        kind: premiere,
        also: "deleting",
      });
      // Ni l'un ni l'autre n'est un envoi reconnu.
      expect(recognizedSend(parClic)).toBeUndefined();
      expect(judgedKinds(parTouche)).toEqual(judgedKinds(parClic));
      expect(elementOf(parTouche)?.name).toBe("Supprimer");
      expect(touche.calls[0]?.body).toEqual({
        key: "Enter",
        focused: "e3",
        snapshotId: 7,
      });
    },
  );

  test.each(PAGES_DE_DEUX_CATEGORIES)(
    "sur %s, les suppressions réglées « Les membres le font eux-mêmes » : la touche revient à la personne, comme le clic",
    async (_page, url, premiere) => {
      const touche = await setup(instantane(ELEMENTS, "e3", url));
      await presser(touche.gateway, { key: "Enter" });
      const [parTouche] = touche.asked;
      if (!parTouche) throw new Error("La porte n'a pas été consultée.");

      expect(await decider(parTouche, { deleting: "hand_off" })).toMatchObject({
        behaviour: "hand_off",
        kind: "deleting",
      });
      // Sans l'élément, la touche ne serait que de la première catégorie : une carte qui offre
      // « Autoriser une fois ».
      const sansElement: ApprovalCandidate = {
        ...parTouche,
        target: { pageUrl: url },
      };
      expect(
        await decider(sansElement, { deleting: "hand_off" }),
      ).toMatchObject({ behaviour: "ask", kind: premiere });
    },
  );

  test.each(PAGES_DE_DEUX_CATEGORIES)(
    "sur %s, la première catégorie rouverte et « Toujours ici » posé pour elle : la touche demande encore, carte fermée, comme le clic",
    async (_page, url, premiere) => {
      const touche = await setup(instantane(ELEMENTS, "e3", url));
      await presser(touche.gateway, { key: "Enter" });
      const [parTouche] = touche.asked;
      if (!parTouche) throw new Error("La porte n'a pas été consultée.");

      expect(
        await decider(parTouche, { [premiere]: "open" }, [
          toujoursIci(parTouche, premiere),
        ]),
      ).toMatchObject({ behaviour: "ask", kind: "deleting", closed: true });
      // Sans l'élément, « Toujours ici » laisserait passer la suppression.
      const sansElement: ApprovalCandidate = {
        ...parTouche,
        target: { pageUrl: url },
      };
      expect(
        await decider(sansElement, { [premiere]: "open" }, [
          toujoursIci(sansElement, premiere),
        ]),
      ).not.toMatchObject({ behaviour: "ask" });
    },
  );

  test("« Payer » qui a le focus sur une page déjà de paiement : les mêmes catégories que la touche seule, qui part comme avant", async () => {
    const { gateway, calls, asked } = await setup(
      instantane(ELEMENTS, "e4", "https://shop.example.org/checkout"),
    );
    await presser(gateway, { key: "Enter" });
    expect(elementOf(asked[0])).toBeUndefined();
    expect(categorie(asked[0] as ApprovalCandidate)).toBe("payments");
    expect(calls[0]?.body).toEqual({ key: "Enter" });
  });
});

describe("par l'ordinateur : les refus d'un envoi reconnu valent pour une touche sur un bouton d'envoi (#815)", () => {
  test.each([
    ["sans ref, quand « Envoyer » a le focus", undefined],
    ["sur la ref de « Envoyer »", "e2"],
  ])(
    "%s : un appel qui cache un secret est refusé avant la carte",
    async (_cas, ref) => {
      const { gateway, calls, rows, asked } = await setup(
        instantane(ELEMENTS, "e2"),
      );
      const refused = await presser(
        gateway,
        { key: "Enter", ...(ref ? { ref } : {}) },
        { note: "token: zz815touche" },
      ).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ApprovalRefusedError);
      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      // Rien n'atteint l'ordinateur, et la porte n'est pas consultée : aucune carte ne s'ouvre.
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_key",
        key: "Enter",
        refusal: "secret_hidden_on_card",
      });
      expect(JSON.stringify(rows)).not.toContain("zz815");
    },
  );

  test("un appel que la carte ne montrerait pas en entier est refusé avant elle", async () => {
    const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e2"));
    const refused = await presser(
      gateway,
      { key: "Space" },
      {
        mentions: Array.from({ length: 21 }, (_, i) => `@personne${i + 1}`),
      },
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApprovalRefusedError);
    expect((refused as Error).message).toBe(CUT_ON_CARD);
    expect(calls).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("un appel long sans secret va à la porte, dont la carte le montrera en entier", async () => {
    const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e2"));
    const note = `Compte rendu. ${"Les effectifs passent de 40 à 32. ".repeat(80)}Fin 815.`;
    expect(note.length).toBeGreaterThan(2000);
    await presser(gateway, { key: "Enter" }, { note });

    const [candidate] = asked;
    if (!candidate) throw new Error("La porte n'a pas été consultée.");
    expect(recognizedSend(candidate)).toBe("sending");
    expect(approvalPreview(candidate.args, 0, WHOLE_TEXT_LIMITS)).toEqual(
      candidate.args,
    );
    expect(calls.map((call) => call.path)).toEqual(["key"]);
  });

  test("le même appel sur un bouton sans catégorie qui a le focus n'est pas un envoi reconnu : il va à la porte, comme avant", async () => {
    const { gateway, calls, asked } = await setup(instantane(ELEMENTS, "e6"));
    await presser(gateway, { key: "Enter" }, { note: "token: zz815gras" });
    expect(asked).toHaveLength(1);
    expect(recognizedSend(asked[0] as ApprovalCandidate)).toBeUndefined();
    expect(calls.map((call) => call.path)).toEqual(["key"]);
  });
});
