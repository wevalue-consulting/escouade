// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#828, relevé par les revues des PR 824 et 831) : les touches d'envoi par l'ordinateur
 * des collègues IA.
 *
 * 1. `\n` et `\r` sont Entrée pour Playwright et pour Chrome, seuls ou avec une touche tenue. La
 *    porte des validations (`pressesSend`, approvals/policy.ts) les effaçait par `trim()`, et ne
 *    coupait pas « Control+\n » : `\n` dans la zone « Message », `Control+\n` ou `Meta+\n` envoyaient
 *    sans carte avec le réglage par défaut.
 * 2. Une touche d'envoi sans ref dans la zone de message qui a le focus se juge sur elle, comme une
 *    touche sur le bouton qui a le focus (#815, #826) : la carte nomme la zone, et l'ordinateur
 *    refuse la touche en 409 si le focus a bougé (`pressesElement`, `govern`).
 * 3. Ctrl+Entrée et Cmd+Entrée sur un lien l'activent en même temps que le raccourci d'envoi de la
 *    page : la touche reste un envoi, et la catégorie d'un clic sur le lien devient sa seconde
 *    catégorie. Alt+Entrée active un lien comme un clic. Sans ref, la politique de l'ordinateur voit
 *    le lien qui a le focus pour ces trois touches.
 * 4. La politique compte par ce qu'elle décide (`allowed`, `forward`), plus par la règle qui décide
 *    (revue de la PR 831), et un refus jugé sur l'élément au focus dit de reprendre un instantané.
 */
import { describe, expect, test } from "bun:test";
import {
  POLICY_REFUSAL_ON_FOCUS,
  policyRefusalForPerson,
} from "@openbot/shared/policy-refusal";
import { SECRET_HIDDEN_ON_CARD } from "../src/approvals/always-ask";
import {
  decideAction,
  judgedKinds,
  pressedLikeAClick,
  pressesElement,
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
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import { StaleSnapshotError } from "../src/computer/client";
import { botSeat } from "../src/computer/computer-key";
import {
  ActionRefusedError,
  createComputerGateway,
  keyNames,
} from "../src/computer/gateway";
import type { ActionPolicy } from "../src/computer/policy";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";

const PAGE = "https://mail.example.org/boite/nouveau";

/** Une touche de l'ordinateur sur un élément, par sa ref, comme `computer/gateway.ts` la passe. */
const touche = (
  name: string,
  role: string,
  key: string,
  pageUrl = PAGE,
): ApprovalCandidate => ({
  actorId: "personne-828",
  botId: "bot-828",
  toolRef: "computer_key",
  effect: "write",
  scope: new URL(pageUrl).host,
  args: { key, ref: "e9", snapshotId: 4 },
  target: {
    pageUrl,
    element: { ref: "e9", role, name },
    snapshotId: 4,
  },
});

/** Un clic sur le même élément. */
const clic = (
  name: string,
  role: string,
  pageUrl = PAGE,
): ApprovalCandidate => ({
  ...touche(name, role, "Enter", pageUrl),
  toolRef: "computer_click",
  args: { ref: "e9", snapshotId: 4 },
});

/** La même touche, sans élément : ce que la porte voyait d'une touche sans ref avant #815. */
const sansElement = (key: string): ApprovalCandidate => ({
  ...touche("", "textbox", key),
  args: { key },
  target: { pageUrl: PAGE },
});

const categorie = (candidate: ApprovalCandidate) =>
  safetyRequirement(candidate)?.id;

/** Les zones de message, de réponse ou de commentaire, où Entrée seule envoie. */
const ZONES = [
  "Message",
  "Reply",
  "Votre réponse",
  "Ajouter un commentaire",
  "Rédiger",
];

/** Entrée seule, sous toutes les formes que Playwright lit comme elle. */
const ENTREES = ["Enter", "\n", "\r", "NumpadEnter"];

/** Les raccourcis d'envoi, `\n` et `\r` compris. */
const RACCOURCIS = [
  "Control+\n",
  "Meta+\n",
  "Control+\r",
  "Meta+\r",
  "ControlOrMeta+\n",
  "Control+Shift+\n",
];

describe("« \\n » et « \\r » sont Entrée pour la porte (#828)", () => {
  test.each(ENTREES)(
    "« %j » dans une zone de message : un envoi reconnu, comme Entrée",
    (key) => {
      for (const zone of ZONES) {
        const attendu = safetyRequirement(touche(zone, "textbox", "Enter"));
        expect(attendu?.id).toBe("sending");
        expect(safetyRequirement(touche(zone, "textbox", key))).toEqual(
          attendu,
        );
        expect(recognizedSend(touche(zone, "textbox", key))).toBe("sending");
      }
    },
  );

  test.each(RACCOURCIS)(
    "« %j » envoie, comme Ctrl+Entrée : dans un champ, sur un bouton, ou sans élément",
    (key) => {
      for (const candidate of [
        touche("Objet", "textbox", key),
        touche("Message", "textbox", key),
        touche("Gras", "button", key),
        sansElement(key),
      ]) {
        expect(categorie(candidate)).toBe("sending");
        expect(recognizedSend(candidate)).toBe("sending");
      }
    },
  );

  test("Maj+« \\n » passe à la ligne dans une zone de message, comme Maj+Entrée : pas un envoi", () => {
    for (const key of ["Shift+\n", "Shift+\r", "Shift+Enter"])
      for (const zone of ZONES)
        expect(categorie(touche(zone, "textbox", key))).toBeUndefined();
  });

  test("« \\n » dans un champ qui n'écrit pas de message, ou de recherche, reste ordinaire", () => {
    for (const zone of ["Objet", "Rechercher un message", "Search messages"])
      for (const key of ["\n", "\r"])
        expect(categorie(touche(zone, "textbox", key))).toBeUndefined();
  });

  test("Maj+« \\n » sur un bouton, un lien ou un interrupteur l'active comme un clic", () => {
    for (const [libelle, role] of [
      ["Supprimer", "button"],
      ["Supprimer", "link"],
      ["Envoyer", "button"],
      ["Rendre public", "switch"],
    ] as const) {
      const attendu = safetyRequirement(clic(libelle, role));
      expect(attendu).toBeDefined();
      for (const key of ["Shift+\n", "Shift+\r"]) {
        expect(pressedLikeAClick(touche(libelle, role, key))).toBe(true);
        expect(safetyRequirement(touche(libelle, role, key))).toEqual(attendu);
      }
    }
  });
});

/** Les liens, leur catégorie au clic, et leur équivalent anglais. */
const LIENS: [string, string, ActionKind][] = [
  ["Supprimer", "Delete", "deleting"],
  ["Mettre à la corbeille", "Move to trash", "deleting"],
  ["Partager", "Share", "sharing"],
  ["Publier", "Post", "publishing"],
];

describe("une touche qui active un lien (#828, revue de la PR 824)", () => {
  test.each(["Alt+Enter", "Alt+\n", "Alt+Shift+Enter", "Shift+Alt+\r"])(
    "« %j » sur un lien l'active comme un clic : la même carte",
    (key) => {
      for (const [francais, anglais] of LIENS)
        for (const libelle of [francais, anglais]) {
          const candidate = touche(libelle, "link", key);
          expect(pressedLikeAClick(candidate)).toBe(true);
          expect(safetyRequirement(candidate)).toEqual(
            safetyRequirement(clic(libelle, "link")),
          );
        }
      // Un envoi par un lien, de même, et un envoi reconnu.
      expect(recognizedSend(touche("Envoyer", "link", key))).toBe("sending");
    },
  );

  /*
   * Escouade (#835, revue de la PR 833) : un bouton peut être un lien (`<a href role="button">`),
   * que l'instantané ne distingue pas : Alt+Entrée s'y juge comme un clic, comme sur un lien. Une
   * entrée de menu ou une case, elles, restent comme avant.
   */
  test("Alt+Entrée sur un bouton, qui peut être un lien, se juge comme un clic sur lui (#835)", () => {
    for (const key of ["Alt+Enter", "Alt+\n"])
      for (const libelle of ["Supprimer", "Payer", "Partager"]) {
        const candidate = touche(libelle, "button", key);
        expect(pressedLikeAClick(candidate)).toBe(true);
        expect(pressesElement(candidate)).toBe(true);
        expect(categorie(candidate)).toBe(categorie(clic(libelle, "button")));
        expect(categorie(candidate)).toBeDefined();
      }
    for (const role of ["menuitem", "checkbox"]) {
      const candidate = touche("Supprimer", role, "Alt+Enter");
      expect(pressedLikeAClick(candidate)).toBe(false);
      expect(pressesElement(candidate)).toBe(false);
      expect(categorie(candidate)).toBeUndefined();
    }
  });

  test.each([
    "Control+Enter",
    "Meta+Enter",
    "ControlOrMeta+Enter",
    "Control+\n",
    "Meta+\r",
    "Control+Alt+Enter",
  ])(
    "« %j » sur un lien : un envoi, et la catégorie du lien en seconde catégorie",
    (key) => {
      for (const [francais, anglais, kind] of LIENS)
        for (const libelle of [francais, anglais]) {
          const candidate = touche(libelle, "link", key);
          expect(pressedLikeAClick(candidate)).toBe(false);
          expect(judgedKinds(candidate)).toEqual({
            kind: "sending",
            also: kind,
            send: "sending",
          });
        }
      // Un lien qui envoie n'a qu'une catégorie.
      for (const libelle of ["Envoyer", "Send", "Répondre"]) {
        const candidate = touche(libelle, "link", key);
        expect(judgedKinds(candidate)).toMatchObject({
          kind: "sending",
          send: "sending",
        });
        expect(judgedKinds(candidate).also).toBeUndefined();
      }
    },
  );

  test("Ctrl+Entrée sur un bouton « Supprimer », qui peut être un lien : un envoi et une suppression (#835)", () => {
    for (const key of ["Control+Enter", "Meta+\n"]) {
      const candidate = touche("Supprimer", "button", key);
      expect(pressedLikeAClick(candidate)).toBe(false);
      expect(judgedKinds(candidate)).toEqual({
        kind: "sending",
        also: "deleting",
        send: "sending",
      });
    }
    // Une entrée de menu ou une case « Supprimer » : un envoi seul, comme avant.
    for (const role of ["menuitem", "checkbox"]) {
      const candidate = touche("Supprimer", role, "Control+Enter");
      expect(judgedKinds(candidate)).toMatchObject({
        kind: "sending",
        send: "sending",
      });
      expect(judgedKinds(candidate).also).toBeUndefined();
    }
  });

  test("Ctrl+Entrée sur le lien « Supprimer » d'une page de paiement : un paiement et un envoi, deux catégories au plus", () => {
    const candidate = touche(
      "Supprimer",
      "link",
      "Control+Enter",
      "https://shop.example.org/checkout",
    );
    expect(judgedKinds(candidate)).toEqual({
      kind: "payments",
      also: "sending",
      send: "sending",
    });
  });

  test("Ctrl+Entrée sur le lien « Supprimer » suit le plus strict des réglages des envois et des suppressions, carte fermée", async () => {
    const candidate = touche("Supprimer", "link", "Control+Enter");
    expect(await decider(candidate, {})).toMatchObject({
      behaviour: "ask",
      closed: true,
    });
    expect(await decider(candidate, { deleting: "hand_off" })).toMatchObject({
      behaviour: "hand_off",
      kind: "deleting",
    });
    // Sans le lien, la touche n'est qu'un envoi : le réglage des suppressions ne s'y applique pas.
    expect(
      await decider(
        { ...candidate, target: { pageUrl: PAGE } },
        { deleting: "hand_off" },
      ),
    ).toMatchObject({ behaviour: "ask", kind: "sending" });
  });
});

describe("les touches qui se jugent sur l'élément où elles sont pressées (#828)", () => {
  test("une touche d'envoi dans une zone de message, un lien activé, un clic : oui", () => {
    for (const candidate of [
      ...ENTREES.map((key) => touche("Message", "textbox", key)),
      touche("Votre réponse", "textbox", "\r"),
      touche("Message", "textbox", "Control+Enter"),
      touche("Supprimer", "link", "Control+Enter"),
      touche("Supprimer", "link", "Meta+\n"),
      touche("Supprimer", "link", "Alt+Enter"),
      touche("Supprimer", "button", "Enter"),
      touche("Rendre public", "switch", "Space"),
      // Escouade (#835) : un bouton peut être un lien.
      touche("Supprimer", "button", "Control+Enter"),
      touche("Payer", "button", "Meta+\n"),
      touche("Supprimer", "button", "Alt+Enter"),
    ])
      expect(pressesElement(candidate)).toBe(true);
  });

  test("un autre champ, Maj+Entrée dans la zone, Ctrl+Entrée sur une case ou une entrée de menu, une touche qui n'active rien : non", () => {
    for (const candidate of [
      touche("Objet", "textbox", "Enter"),
      touche("Rechercher un message", "textbox", "\n"),
      touche("Message", "textbox", "Shift+Enter"),
      touche("Message", "textbox", "Shift+\n"),
      touche("Message", "textbox", "Space"),
      touche("Supprimer", "menuitem", "Control+Enter"),
      touche("Payer", "checkbox", "Meta+\n"),
      touche("Supprimer", "link", "Tab"),
      touche("Supprimer", "tab", "Control+Enter"),
    ])
      expect(pressesElement(candidate)).toBe(false);
  });
});

/** La décision de la porte sous les réglages d'un administrateur, comme `touche-bouton-focus`. */
const decider = (
  action: ApprovalCandidate,
  actionKinds: Partial<Record<ActionKind, ActionKindPolicy>>,
) =>
  decideAction({
    candidate: action,
    team: [],
    personal: [],
    conversation: [],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
    actionKinds,
  });

/* ------------------------------------------------------------------------------------------------ */
/* Par la passerelle de l'ordinateur                                                                 */
/* ------------------------------------------------------------------------------------------------ */

const SEAT = botSeat("bot-828");
const ACTOR = { id: "personne-828" };

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "textbox", name: "Objet" },
  { ref: "e3", role: "link", name: "Supprimer" },
  { ref: "e4", role: "button", name: "Supprimer" },
  { ref: "e5", role: "link", name: "Send" },
  { ref: "e6", role: "button", name: "Gras" },
  { ref: "e7", role: "textbox", name: "Rechercher un message" },
  { ref: "e8", role: "textbox", name: "Reply" },
  { ref: "e9", role: "button", name: "Payer" },
  { ref: "e10", role: "link", name: "Partager" },
  { ref: "e11", role: "button", name: "Paramètres de sécurité" },
];

/** L'instantané d'une page de messagerie, et l'élément qui a le focus quand il a été pris. */
function instantane(focus?: string): SnapshotResult {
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

const PERMISSIVE: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };

/**
 * Un ordinateur qui note les actions qui l'atteignent et ce qu'elles lui envoient, une porte qui note
 * ce qu'elle reçoit et laisse passer, et les lignes du registre.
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
    policy: () => options.policy ?? PERMISSIVE,
    approvalGate,
  });
  await gateway.snapshot(SEAT);
  return { gateway, calls, rows, asked };
}

/** L'appel du modèle, tel que la porte le reçoit par la continuation. */
function continuation(args: Record<string, unknown>): ApprovalContinuation {
  return {
    runId: "run-828",
    threadId: "thread-828",
    toolCallId: "call-828",
    toolName: "computer_key",
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** Une touche sous l'appel du modèle, avec ou sans ref ; `call` ajoute à cet appel. */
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

const payload = (row: AuditEventInput | undefined) =>
  (row?.payload ?? {}) as Record<string, unknown>;

/** Le premier candidat que la porte a reçu, ou une erreur si elle n'a pas été consultée. */
function premier(asked: ApprovalCandidate[]): ApprovalCandidate {
  const [candidate] = asked;
  if (!candidate) throw new Error("La porte n'a pas été consultée.");
  return candidate;
}

describe("par l'ordinateur : une touche d'envoi sans ref dans la zone de message qui a le focus (#828)", () => {
  test.each([
    ["e1", "Enter"],
    ["e1", "\n"],
    ["e1", "\r"],
    ["e1", "NumpadEnter"],
    ["e8", "\n"],
  ])(
    "%s au focus, « %j » sans ref : la carte d'un envoi qui nomme la zone, et l'ordinateur reçoit la zone à vérifier",
    async (ref, key) => {
      const { gateway, calls, asked, rows } = await setup(instantane(ref));
      await presser(gateway, { key });
      const candidate = premier(asked);
      const zone = ELEMENTS.find((element) => element.ref === ref);

      expect(elementOf(candidate)).toEqual(zone);
      expect(categorie(candidate)).toBe("sending");
      expect(recognizedSend(candidate)).toBe("sending");
      expect(calls).toEqual([
        { path: "key", body: { key, focused: ref, snapshotId: 7 } },
      ]);
      expect(payload(rows.at(-1))).toMatchObject({
        ref,
        focused: true,
        element: { role: "textbox", name: zone?.name },
      });

      // La même touche qui cite la zone se juge pareil.
      const citee = await setup(instantane(ref));
      await presser(citee.gateway, { key, ref });
      expect(judgedKinds(premier(citee.asked))).toEqual(judgedKinds(candidate));
    },
  );

  test("« \\n » sans ref dans la zone « Message », appel qui cache un secret : refusé avant la carte, comme un envoi", async () => {
    const { gateway, calls, asked, rows } = await setup(instantane("e1"));
    const refused = await presser(
      gateway,
      { key: "\n" },
      { note: "token: zz828zone" },
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApprovalRefusedError);
    expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
    expect(calls).toEqual([]);
    expect(asked).toEqual([]);
    expect(payload(rows.at(-1))).toMatchObject({
      refusal: "secret_hidden_on_card",
      focused: true,
      element: { name: "Message" },
    });
    expect(JSON.stringify(rows)).not.toContain("zz828");
  });

  test("le focus a bougé depuis l'instantané : l'ordinateur refuse la touche, rien n'est envoyé, et le collègue IA reprend un instantané", async () => {
    const { gateway, rows } = await setup(instantane("e1"), {
      key: Response.json(
        { error: "The focus has moved since the last snapshot.", stale: true },
        { status: 409 },
      ),
    });
    const refused = await presser(gateway, { key: "\n" }).catch(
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

  test.each(["Control+Enter", "Meta+Enter", "Control+\n", "Meta+\n"])(
    "« %j » dans la zone « Message » au focus envoie sans elle : la touche part comme avant, sans vérification",
    async (key) => {
      const { gateway, calls, asked } = await setup(instantane("e1"));
      await presser(gateway, { key });
      expect(elementOf(asked[0])).toBeUndefined();
      expect(recognizedSend(premier(asked))).toBe("sending");
      expect(calls[0]?.body).toEqual({ key });
    },
  );

  /*
   * Escouade (#835, revue de la PR 833) : le bouton au focus peut être un lien, que Ctrl+Entrée
   * active : la touche se juge sur lui quand son nom donne une catégorie, comme avec sa ref, et
   * l'ordinateur vérifie qu'il a toujours le focus. Sur « Gras », rien ne change.
   */
  test("Ctrl+Entrée sur un bouton au focus, qui peut être un lien : la carte le nomme quand son nom donne une catégorie (#835)", async () => {
    for (const ref of ["e4", "e9", "e11"]) {
      const { gateway, calls, asked } = await setup(instantane(ref));
      await presser(gateway, { key: "Control+Enter" });
      const candidate = premier(asked);
      const bouton = elementOf(candidate);
      expect(bouton?.ref).toBe(ref);
      // Un envoi, et la catégorie d'un clic sur le bouton : la plus stricte des deux d'abord.
      const { kind, also, send } = judgedKinds(candidate);
      expect(send).toBe("sending");
      expect([String(kind), String(also)].sort()).toEqual(
        [
          "sending",
          String(categorie(clic(bouton?.name ?? "", "button"))),
        ].sort(),
      );
      expect(calls[0]?.body).toEqual({
        key: "Control+Enter",
        focused: ref,
        snapshotId: 7,
      });

      const citee = await setup(instantane(ref));
      await presser(citee.gateway, { key: "Control+Enter", ref });
      expect(judgedKinds(premier(citee.asked))).toEqual(judgedKinds(candidate));
    }
    const gras = await setup(instantane("e6"));
    await presser(gras.gateway, { key: "Control+Enter" });
    expect(elementOf(gras.asked[0])).toBeUndefined();
    expect(gras.calls[0]?.body).toEqual({ key: "Control+Enter" });
  });

  test("Maj+Entrée dans la zone, Entrée dans un autre champ ou une recherche : la touche part comme avant", async () => {
    for (const [ref, key] of [
      ["e1", "Shift+Enter"],
      ["e1", "Shift+\n"],
      ["e2", "\n"],
      ["e7", "Enter"],
    ] as const) {
      const { gateway, calls, asked } = await setup(instantane(ref));
      await presser(gateway, { key });
      expect(elementOf(asked[0])).toBeUndefined();
      expect(categorie(premier(asked))).toBeUndefined();
      expect(calls[0]?.body).toEqual({ key });
    }
  });
});

describe("par l'ordinateur : Ctrl, Cmd ou Alt+Entrée sans ref sur le lien qui a le focus (#828)", () => {
  test.each(["Control+Enter", "Meta+Enter", "Control+\n", "Meta+\r"])(
    "« %j » sur le lien « Supprimer » au focus : la carte nomme le lien, un envoi et une suppression, comme avec sa ref",
    async (key) => {
      const { gateway, calls, asked } = await setup(instantane("e3"));
      await presser(gateway, { key });
      const candidate = premier(asked);
      expect(elementOf(candidate)).toEqual({
        ref: "e3",
        role: "link",
        name: "Supprimer",
      });
      expect(judgedKinds(candidate)).toEqual({
        kind: "sending",
        also: "deleting",
        send: "sending",
      });
      expect(calls[0]?.body).toEqual({ key, focused: "e3", snapshotId: 7 });

      const citee = await setup(instantane("e3"));
      await presser(citee.gateway, { key, ref: "e3" });
      expect(judgedKinds(premier(citee.asked))).toEqual(judgedKinds(candidate));
      // Les suppressions réglées « Les membres le font eux-mêmes » : la touche revient à la personne.
      expect(await decider(candidate, { deleting: "hand_off" })).toMatchObject({
        behaviour: "hand_off",
        kind: "deleting",
      });
    },
  );

  test("Cmd+Entrée sur le lien « Partager » au focus : un envoi et un partage", async () => {
    const { gateway, asked } = await setup(instantane("e10"));
    await presser(gateway, { key: "Meta+Enter" });
    expect(judgedKinds(premier(asked))).toEqual({
      kind: "sending",
      also: "sharing",
      send: "sending",
    });
  });

  test("Ctrl+Entrée sur le lien « Send » au focus : un envoi seul, comme la touche sans lui, qui part sans vérification", async () => {
    const { gateway, calls, asked } = await setup(instantane("e5"));
    await presser(gateway, { key: "Control+Enter" });
    expect(elementOf(asked[0])).toBeUndefined();
    expect(categorie(premier(asked))).toBe("sending");
    expect(calls[0]?.body).toEqual({ key: "Control+Enter" });
  });

  test.each(["Alt+Enter", "Alt+\n", "Alt+Shift+Enter"])(
    "« %j » sur le lien « Supprimer » au focus : la carte d'une suppression, comme un clic sur lui",
    async (key) => {
      const { gateway, calls, asked } = await setup(instantane("e3"));
      await presser(gateway, { key });
      const candidate = premier(asked);
      expect(elementOf(candidate)?.name).toBe("Supprimer");
      expect(categorie(candidate)).toBe("deleting");
      expect(calls[0]?.body).toEqual({ key, focused: "e3", snapshotId: 7 });
    },
  );

  test("Alt+Entrée sur un bouton au focus, qui peut être un lien : la carte d'un clic sur lui (#835)", async () => {
    for (const [ref, kind] of [
      ["e4", "deleting"],
      ["e9", "payments"],
    ] as const) {
      const { gateway, calls, asked } = await setup(instantane(ref));
      await presser(gateway, { key: "Alt+Enter" });
      expect(elementOf(asked[0])?.ref).toBe(ref);
      expect(categorie(premier(asked))).toBe(kind);
      expect(calls[0]?.body).toEqual({
        key: "Alt+Enter",
        focused: ref,
        snapshotId: 7,
      });
    }
    // Sur « Gras », sans catégorie : la touche part comme avant, sans vérification.
    const gras = await setup(instantane("e6"));
    await presser(gras.gateway, { key: "Alt+Enter" });
    expect(gras.calls[0]?.body).toEqual({ key: "Alt+Enter" });
  });
});

/** Une règle d'action qui refuse d'activer l'élément qu'elle nomme. */
const refuse = (name: string): ActionPolicy => ({
  mode: "enforce",
  deny: [`intent == "activate" && element.name == "${name}"`],
  allow: ["true"],
});

describe("par l'ordinateur : la politique voit la zone ou le lien jugé au focus (#828)", () => {
  test.each(["Control+Enter", "Meta+Enter", "Alt+Enter", "Control+\n"])(
    "une règle qui refuse « Supprimer » arrête « %j » sans ref sur le lien au focus, comme avec sa ref",
    async (key) => {
      const touche = await setup(instantane("e3"), {
        policy: refuse("Supprimer"),
      });
      const refused = await presser(touche.gateway, { key }).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(ActionRefusedError);
      expect(touche.calls).toEqual([]);
      expect(touche.asked).toEqual([]);
      // Escouade (#998) : la ligne nomme la touche comme la porte la lit.
      expect(payload(touche.rows.at(-1))).toMatchObject({
        ...keyNames(key),
        ref: "e3",
        focused: true,
        element: { role: "link", name: "Supprimer" },
        decision: { allowed: false },
      });

      const citee = await setup(instantane("e3"), {
        policy: refuse("Supprimer"),
      });
      const parRef = await presser(citee.gateway, { key, ref: "e3" }).catch(
        (error: unknown) => error,
      );
      expect(parRef).toBeInstanceOf(ActionRefusedError);
    },
  );

  /*
   * Escouade (#835, revue de la PR 833) : le bouton « Supprimer » peut être un lien
   * (`<a href role="button">`), que ces touches activent. Elles le laissaient passer.
   */
  test("la même règle arrête Alt+Entrée, Ctrl+Entrée et Cmd+Entrée sans ref sur le bouton « Supprimer » au focus, qui peut être un lien (#835)", async () => {
    for (const key of ["Alt+Enter", "Control+Enter", "Meta+\n"]) {
      const { gateway, calls, rows } = await setup(instantane("e4"), {
        policy: refuse("Supprimer"),
      });
      const refused = await presser(gateway, { key }).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(ActionRefusedError);
      expect(calls).toEqual([]);
      expect(payload(rows.at(-1))).toMatchObject({
        ...keyNames(key),
        ref: "e4",
        focused: true,
        element: { role: "button", name: "Supprimer" },
      });
    }
  });

  /*
   * Escouade (#998) : la règle voit la touche et l'intention que lit la porte. `Enter+a` presse le
   * bouton au focus avant de taper « a » : son intention était `type`, et la règle le laissait passer.
   */
  test("la même règle arrête une combinaison illisible sans ref sur le bouton « Supprimer » au focus (#998)", async () => {
    const { gateway, calls, asked, rows } = await setup(instantane("e4"), {
      policy: refuse("Supprimer"),
    });
    const refused = await presser(gateway, { key: "Enter+a" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(calls).toEqual([]);
    expect(asked).toEqual([]);
    expect(payload(rows.at(-1))).toMatchObject({
      key: "Enter+a",
      element: { role: "button", name: "Supprimer" },
    });
  });

  test("une règle sur « Control+Enter » arrête `ControlLeft+Enter`, et la ligne garde les deux noms (#998)", async () => {
    const policy: ActionPolicy = {
      mode: "enforce",
      deny: ['key == "Control+Enter"'],
      allow: ["true"],
    };
    const { gateway, calls, rows } = await setup(instantane("e1"), { policy });
    const refused = await presser(gateway, {
      key: "ControlLeft+Enter",
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(calls).toEqual([]);
    expect(payload(rows.at(-1))).toMatchObject({
      key: "Control+Enter",
      keyAsCalled: "ControlLeft+Enter",
    });

    // Sans règle qui l'arrête, l'ordinateur reçoit la touche telle que l'appel l'a écrite.
    const libre = await setup(instantane("e1"));
    await presser(libre.gateway, { key: "ControlLeft+Enter" });
    expect(libre.calls[0]?.body).toEqual({ key: "ControlLeft+Enter" });
  });

  /*
   * Escouade (#1006, revue de la PR 988) : seul l'élément que la touche presse se juge au focus.
   * Maj+Entrée passe à la ligne dans la zone « Message », Entrée dans « Objet » n'y envoie rien :
   * la règle qui nomme l'élément ne les arrête pas, et l'ordinateur ne vérifie pas le focus. Depuis
   * #835, Alt+Entrée presse un bouton (qui peut être un lien) : ce cas ne le montrait plus.
   */
  test.each([
    ["e1", "Message", "Shift+Enter"],
    ["e1", "Message", "Shift+\n"],
    ["e2", "Objet", "Enter"],
  ] as const)(
    "une règle qui refuse « %s » (%s) n'arrête pas « %j » sans ref, qui ne le presse pas : la touche part comme avant",
    async (ref, name, key) => {
      const { gateway, calls, rows } = await setup(instantane(ref), {
        policy: refuse(name),
      });
      await presser(gateway, { key });
      expect(calls[0]?.body).toEqual({ key });
      expect(payload(rows.at(-1))).not.toHaveProperty("focused");
      expect(payload(rows.at(-1))).toMatchObject({
        decision: { allowed: true },
      });
    },
  );

  test("une règle qui refuse la zone « Message » arrête « \\n » sans ref dans cette zone au focus", async () => {
    const { gateway, calls } = await setup(instantane("e1"), {
      policy: refuse("Message"),
    });
    const refused = await presser(gateway, { key: "\n" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(calls).toEqual([]);
  });
});

describe("par l'ordinateur : la politique compte par ce qu'elle décide (#828, revue de la PR 831)", () => {
  test("une règle qui autorise un bouton avant « true » ne fait pas vérifier le focus : la touche part comme avant", async () => {
    const policy: ActionPolicy = {
      mode: "enforce",
      deny: [],
      allow: ['element.role == "button"', "true"],
    };
    const { gateway, calls, rows } = await setup(instantane("e6"), { policy });
    await presser(gateway, { key: "Enter" });
    // Les deux décisions autorisent : rien à vérifier, et une frappe faite ailleurs depuis
    // l'instantané ne vaut pas un 409.
    expect(calls[0]?.body).toEqual({ key: "Enter" });
    expect(payload(rows.at(-1))).not.toHaveProperty("focused");
    expect(payload(rows.at(-1))).toMatchObject({
      decision: { allowed: true, rule: "true" },
    });
  });
});

describe("par l'ordinateur : un refus jugé sur l'élément au focus dit de reprendre un instantané (#828, revue de la PR 831)", () => {
  test("sans ref, le refus nomme l'élément au focus et dit que le focus a pu bouger ; la personne le lit en français", async () => {
    const { gateway } = await setup(instantane("e4"), {
      policy: refuse("Supprimer"),
    });
    const refused = await presser(gateway, { key: "Enter" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    const message = (refused as Error).message;
    expect(message).toContain("“Supprimer”");
    expect(message.endsWith(POLICY_REFUSAL_ON_FOCUS)).toBe(true);
    expect(message).toContain("take a new snapshot");

    const forPerson = policyRefusalForPerson(message);
    expect(forPerson).toStartWith(
      "La politique de ce déploiement ne le permet pas : l'élément « Supprimer » sur mail.example.org est bloqué par la règle",
    );
    expect(forPerson).toContain("La touche ne visait aucun élément.");
    expect(forPerson).not.toContain("snapshot");
  });

  test("avec la ref, ou sur une touche qui ne se juge pas au focus, le refus est celui d'avant", async () => {
    const citee = await setup(instantane("e4"), {
      policy: refuse("Supprimer"),
    });
    const parRef = await presser(citee.gateway, {
      key: "Enter",
      ref: "e4",
    }).catch((error: unknown) => error);
    expect(parRef).toBeInstanceOf(ActionRefusedError);
    expect((parRef as Error).message).not.toContain(POLICY_REFUSAL_ON_FOCUS);

    const touche = await setup(instantane("e6"), {
      policy: {
        mode: "enforce",
        deny: ['tool.name == "computer_key"'],
        allow: ["true"],
      },
    });
    const refused = await presser(touche.gateway, { key: "Enter" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect((refused as Error).message).not.toContain(POLICY_REFUSAL_ON_FOCUS);
  });
});
