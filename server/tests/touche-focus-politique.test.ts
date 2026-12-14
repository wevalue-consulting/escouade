// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#826, relevé par la revue de la PR 824) : une touche sans ref presse l'élément qui a le
 * focus. Depuis #815, la passerelle la jugeait sur lui quand c'était un bouton, un lien ou une entrée
 * de menu. Deux cas restaient ouverts :
 *
 * 1. Espace sur un interrupteur, une case ou un bouton radio qui a le focus (« Rendre public »,
 *    « Double authentification ») passait sans carte, alors qu'un clic sur lui demandait. Vérifié dans
 *    Chrome : Espace les coche ou les bascule, quelle que soit la touche tenue, et Entrée clique un
 *    interrupteur fait d'un bouton (`<button role="switch">`). Une telle touche se juge maintenant
 *    comme un clic (`pressedLikeAClick`, approvals/policy.ts).
 * 2. La politique de l'ordinateur (`element.*`) ne voyait pas l'élément jugé au focus : une règle
 *    `deny` sur `element.name` n'arrêtait pas Entrée sans ref sur le bouton qu'elle nomme, et la
 *    ligne `computer.*` du registre ne le nommait pas. La touche se juge maintenant sur l'élément
 *    quand il change ce que décide la porte ou la politique, et la ligne le nomme (`govern`,
 *    computer/gateway.ts).
 *
 * Avec un ordinateur qui ne relève pas le focus, la touche se juge comme avant.
 */
import { describe, expect, test } from "bun:test";
import {
  judgedKinds,
  pressedLikeAClick,
  recognizedSend,
  safetyRequirement,
} from "../src/approvals/policy";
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
import {
  type ActionPolicy,
  evaluateActionPolicy,
} from "../src/computer/policy";
import { contextFromAuditPayload } from "../src/computer/policy-dry-run";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement, SnapshotResult } from "../src/computer/schema";

const PAGE = "https://compte.example.org/profil";

/** Un clic de l'ordinateur sur un élément, comme `computer/gateway.ts` le passe à la porte. */
const clic = (name: string, role: string): ApprovalCandidate => ({
  actorId: "personne-826",
  botId: "bot-826",
  toolRef: "computer_click",
  effect: "write",
  scope: new URL(PAGE).host,
  args: { ref: "e9", snapshotId: 4 },
  target: {
    pageUrl: PAGE,
    element: { ref: "e9", role, name },
    snapshotId: 4,
  },
});

/** Une touche sur ce même élément. */
const touche = (
  name: string,
  role: string,
  key: string,
): ApprovalCandidate => ({
  ...clic(name, role),
  toolRef: "computer_key",
  args: { key, ref: "e9", snapshotId: 4 },
});

const categorie = (candidate: ApprovalCandidate) =>
  safetyRequirement(candidate)?.id;

/** Le libellé français, son équivalent anglais, le rôle de l'élément et la catégorie d'un clic. */
const CASES: [string, string, string, string][] = [
  ["Rendre public", "Make public", "switch", "security_settings"],
  ["Rendre public", "Make public", "checkbox", "security_settings"],
  ["Rendre public", "Make public", "radio", "security_settings"],
  [
    "Double authentification",
    "Two-factor authentication",
    "switch",
    "credentials",
  ],
  ["Partager avec l'équipe", "Share with the team", "checkbox", "sharing"],
  ["Partager avec l'équipe", "Share with the team", "radio", "sharing"],
  [
    "Supprimer les messages après 30 jours",
    "Delete messages after 30 days",
    "switch",
    "deleting",
  ],
  ["Publier sur mon profil", "Post to my profile", "checkbox", "publishing"],
  ["Payer maintenant", "Pay now", "radio", "payments"],
];

/**
 * Les touches qui cochent une case ou basculent un interrupteur qui a le focus (vérifié dans Chrome) :
 * Espace avec ou sans touche tenue, et Entrée seule ou avec Maj, qui clique un interrupteur ou une
 * case faits d'un bouton.
 */
const TOUCHES = [
  "Space",
  " ",
  "Shift+Space",
  "Control+Space",
  "Meta+Space",
  "Alt+Space",
  "Enter",
  "Shift+Enter",
  "NumpadEnter",
  "\n",
  "\r",
];

describe("Espace ou Entrée sur une case, un interrupteur ou un bouton radio se juge comme un clic sur lui (#826)", () => {
  test.each(CASES)(
    "« %s » et « %s » (%s) : la même catégorie et la même carte qu'un clic",
    (francais, anglais, role, kind) => {
      for (const libelle of [francais, anglais]) {
        const attendu = safetyRequirement(clic(libelle, role));
        expect(attendu?.id).toBe(kind as never);
        for (const key of TOUCHES) {
          const candidate = touche(libelle, role, key);
          expect(pressedLikeAClick(candidate)).toBe(true);
          expect(safetyRequirement(candidate)).toEqual(attendu);
          expect(judgedKinds(candidate)).toEqual(
            judgedKinds(clic(libelle, role)),
          );
        }
      }
    },
  );

  test("la double authentification, basculée par une touche, revient à la personne, comme par un clic", () => {
    for (const libelle of [
      "Double authentification",
      "Two-factor authentication",
    ])
      for (const role of ["switch", "checkbox"])
        expect(
          safetyRequirement(touche(libelle, role, "Space"))?.behaviour,
        ).toBe("hand_off");
  });

  test.each(["switch", "checkbox", "radio"])(
    "une touche qui ne coche rien sur un élément « %s » ne se juge pas comme un clic",
    (role) => {
      for (const libelle of [
        "Supprimer les messages après 30 jours",
        "Delete messages after 30 days",
        "Partager avec l'équipe",
        "Share with the team",
        "Publier sur mon profil",
        "Post to my profile",
      ])
        for (const key of ["Tab", "Escape", "ArrowDown", "a", "Alt+Enter"]) {
          const candidate = touche(libelle, role, key);
          expect(pressedLikeAClick(candidate)).toBe(false);
          expect(categorie(candidate)).toBeUndefined();
        }
    },
  );

  test("Ctrl+Entrée sur une case ne la coche pas : elle reste un envoi, comme avant", () => {
    for (const role of ["switch", "checkbox", "radio"])
      for (const key of ["Control+Enter", "Meta+Enter"]) {
        const candidate = touche("Supprimer les messages", role, key);
        expect(pressedLikeAClick(candidate)).toBe(false);
        expect(categorie(candidate)).toBe("sending");
        expect(recognizedSend(candidate)).toBe("sending");
      }
  });

  test("une case ordinaire reste ordinaire par une touche, comme par un clic", () => {
    for (const [libelle, role] of [
      ["Se souvenir de moi", "checkbox"],
      ["Remember me", "checkbox"],
      ["Mode sombre", "switch"],
      ["Dark mode", "switch"],
      ["Livraison standard", "radio"],
    ] as const) {
      expect(categorie(clic(libelle, role))).toBeUndefined();
      expect(categorie(touche(libelle, role, "Space"))).toBeUndefined();
    }
  });
});

/* ------------------------------------------------------------------------------------------------ */
/* Par la passerelle de l'ordinateur                                                                 */
/* ------------------------------------------------------------------------------------------------ */

const SEAT = botSeat("bot-826");
const ACTOR = { id: "personne-826" };

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "switch", name: "Rendre public", checked: false },
  { ref: "e2", role: "checkbox", name: "Double authentification" },
  { ref: "e3", role: "radio", name: "Partager avec l'équipe" },
  { ref: "e4", role: "switch", name: "Make public" },
  { ref: "e5", role: "checkbox", name: "Two-factor authentication" },
  { ref: "e6", role: "checkbox", name: "Se souvenir de moi" },
  { ref: "e7", role: "textbox", name: "Nom" },
  { ref: "e8", role: "button", name: "Gras" },
  { ref: "e9", role: "button", name: "Supprimer" },
  { ref: "e10", role: "button", name: "Archiver token: zz826nom" },
];

/** L'instantané d'une page de profil, et l'élément qui a le focus quand il a été pris. */
function instantane(focus?: string): SnapshotResult {
  return {
    snapshotId: 7,
    url: PAGE,
    title: "Profil",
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
function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-826",
    threadId: "thread-826",
    toolCallId: "call-826",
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
  return withApprovalContext(continuation("computer_key", args), () =>
    gateway.key(SEAT, ACTOR, args),
  );
}

/** Un clic sous l'appel du modèle. */
function cliquer(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  ref: string,
) {
  const args = { ref, snapshotId: 7 };
  return withApprovalContext(continuation("computer_click", args), () =>
    gateway.click(SEAT, ACTOR, args),
  );
}

const elementOf = (candidate: ApprovalCandidate | undefined) =>
  (candidate?.target as { element?: SnapshotElement } | undefined)?.element;

const payload = (row: AuditEventInput | undefined) =>
  (row?.payload ?? {}) as Record<string, unknown>;

describe("par l'ordinateur : Espace sans ref sur la case ou l'interrupteur qui a le focus (#826)", () => {
  test.each([
    ["e1", "Space", "security_settings", "ask"],
    ["e1", "Enter", "security_settings", "ask"],
    ["e2", "Space", "credentials", "hand_off"],
    ["e3", " ", "sharing", "ask"],
    ["e4", "Space", "security_settings", "ask"],
    ["e5", "Shift+Space", "credentials", "hand_off"],
  ])(
    "%s qui a le focus, « %s » sans ref : la même carte qu'un clic sur lui (%s), et l'ordinateur reçoit l'élément à vérifier",
    async (ref, key, kind, behaviour) => {
      const touche = await setup(instantane(ref));
      await presser(touche.gateway, { key });
      const clic = await setup(instantane(ref));
      await cliquer(clic.gateway, ref);
      const [parTouche] = touche.asked;
      const [parClic] = clic.asked;
      if (!parTouche || !parClic)
        throw new Error("La porte n'a pas été consultée.");

      expect(safetyRequirement(parTouche)).toMatchObject({
        id: kind,
        behaviour,
      });
      expect(safetyRequirement(parTouche)).toEqual(safetyRequirement(parClic));
      expect(judgedKinds(parTouche)).toEqual(judgedKinds(parClic));
      // La carte nomme l'élément, tel que la cible d'un clic le porte.
      expect(elementOf(parTouche)).toEqual(elementOf(parClic));
      expect(touche.calls).toEqual([
        { path: "key", body: { key, focused: ref, snapshotId: 7 } },
      ]);
    },
  );

  test("la ligne du registre nomme l'interrupteur, comme la carte, et dit qu'il avait le focus", async () => {
    const { gateway, rows } = await setup(instantane("e1"));
    await presser(gateway, { key: "Space" });
    expect(payload(rows.at(-1))).toMatchObject({
      action: "computer_key",
      key: "Space",
      ref: "e1",
      focused: true,
      element: { role: "switch", name: "Rendre public" },
    });
  });

  test("une case ordinaire qui a le focus laisse la touche comme avant : sans élément, sans vérification", async () => {
    const { gateway, calls, asked, rows } = await setup(instantane("e6"));
    await presser(gateway, { key: "Space" });
    expect(elementOf(asked[0])).toBeUndefined();
    expect(categorie(asked[0] as ApprovalCandidate)).toBeUndefined();
    expect(calls[0]?.body).toEqual({ key: "Space" });
    expect(payload(rows.at(-1))).toMatchObject({ ref: null });
    expect(payload(rows.at(-1))).not.toHaveProperty("focused");
    expect(payload(rows.at(-1)).element).toBeUndefined();
  });

  test("Tab sur l'interrupteur qui a le focus ne le bascule pas : la touche ne se juge pas sur lui", async () => {
    const { gateway, calls, asked } = await setup(instantane("e1"));
    await presser(gateway, { key: "Tab" });
    expect(elementOf(asked[0])).toBeUndefined();
    expect(calls[0]?.body).toEqual({ key: "Tab" });
  });

  test("un ordinateur qui ne relève pas le focus : la touche se juge comme avant", async () => {
    const { gateway, calls, asked, rows } = await setup(instantane());
    await presser(gateway, { key: "Space" });
    expect(elementOf(asked[0])).toBeUndefined();
    expect(categorie(asked[0] as ApprovalCandidate)).toBeUndefined();
    expect(calls[0]?.body).toEqual({ key: "Space" });
    expect(payload(rows.at(-1))).not.toHaveProperty("focused");
  });

  test("l'ordinateur répond que le focus a bougé : l'interrupteur n'est pas basculé, et le collègue IA reprend un instantané", async () => {
    const { gateway, rows } = await setup(instantane("e1"), {
      key: Response.json(
        { error: "The focus has moved since the last snapshot.", stale: true },
        { status: 409 },
      ),
    });
    const refused = await presser(gateway, { key: "Space" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(StaleSnapshotError);
    expect(rows.at(-1)?.eventType).toBe("computer.action_failed");
    expect(payload(rows.at(-1))).toMatchObject({
      ref: "e1",
      focused: true,
      element: { name: "Rendre public" },
    });
  });
});

/** Une règle d'action qui refuse d'activer l'élément qu'elle nomme. */
const refuse = (name: string, mode: "enforce" | "dry-run" = "enforce") =>
  ({
    mode,
    deny: [`intent == "activate" && element.name == "${name}"`],
    allow: ["true"],
  }) satisfies ActionPolicy;

describe("par l'ordinateur : la politique voit l'élément jugé au focus (#826)", () => {
  test.each([
    ["Gras", "e8", "Enter"],
    ["Gras", "e8", "Space"],
    ["Supprimer", "e9", "Enter"],
    ["Rendre public", "e1", "Space"],
  ])(
    "une règle qui refuse « %s » arrête la touche sans ref sur cet élément au focus, comme un clic sur lui",
    async (name, ref, key) => {
      const touche = await setup(instantane(ref), { policy: refuse(name) });
      const refused = await presser(touche.gateway, { key }).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(ActionRefusedError);
      expect((refused as ActionRefusedError).rule).toBe(
        refuse(name).deny[0] as string,
      );
      // Rien n'atteint l'ordinateur, et la porte n'est pas consultée.
      expect(touche.calls).toEqual([]);
      expect(touche.asked).toEqual([]);
      // La ligne du registre nomme l'élément que la règle a vu.
      expect(touche.rows.at(-1)?.eventType).toBe("computer.action_refused");
      expect(payload(touche.rows.at(-1))).toMatchObject({
        key,
        ref,
        focused: true,
        element: { name },
        decision: { allowed: false, rule: refuse(name).deny[0] },
      });

      // Le clic sur le même élément, et la touche qui cite sa ref, sont refusés par la même règle.
      const clic = await setup(instantane(ref), { policy: refuse(name) });
      const parClic = await cliquer(clic.gateway, ref).catch(
        (error: unknown) => error,
      );
      expect(parClic).toBeInstanceOf(ActionRefusedError);
      const citee = await setup(instantane(ref), { policy: refuse(name) });
      const parRef = await presser(citee.gateway, { key, ref }).catch(
        (error: unknown) => error,
      );
      expect(parRef).toBeInstanceOf(ActionRefusedError);
    },
  );

  test("la même règle n'arrête pas la touche quand un autre élément a le focus : elle part comme avant", async () => {
    const { gateway, calls, rows } = await setup(instantane("e8"), {
      policy: refuse("Supprimer"),
    });
    await presser(gateway, { key: "Enter" });
    expect(calls[0]?.body).toEqual({ key: "Enter" });
    expect(payload(rows.at(-1))).not.toHaveProperty("focused");
  });

  test("une touche qui n'active rien ne se juge pas sur l'élément : Tab sur « Gras » passe la règle qui le refuse", async () => {
    const { gateway, calls } = await setup(instantane("e8"), {
      policy: refuse("Gras"),
    });
    await presser(gateway, { key: "Tab" });
    expect(calls[0]?.body).toEqual({ key: "Tab" });
  });

  test("un ordinateur qui ne relève pas le focus : la règle ne voit pas l'élément, et la touche passe comme avant", async () => {
    const { gateway, calls } = await setup(instantane(), {
      policy: refuse("Gras"),
    });
    await presser(gateway, { key: "Enter" });
    expect(calls[0]?.body).toEqual({ key: "Enter" });
  });

  test("une règle qui n'autorise que l'élément au focus : la touche part, et l'ordinateur vérifie qu'il l'a toujours", async () => {
    const policy: ActionPolicy = {
      mode: "enforce",
      deny: [],
      allow: ['intent != "activate"', 'element.name == "Gras"'],
    };
    const { gateway, calls, rows } = await setup(instantane("e8"), { policy });
    await presser(gateway, { key: "Enter" });
    expect(calls[0]?.body).toEqual({
      key: "Enter",
      focused: "e8",
      snapshotId: 7,
    });
    expect(payload(rows.at(-1))).toMatchObject({
      ref: "e8",
      focused: true,
      element: { name: "Gras" },
      decision: { allowed: true, rule: 'element.name == "Gras"' },
    });

    // Sans focus connu, aucune règle ne l'autorise.
    const avant = await setup(instantane(), { policy });
    const refused = await presser(avant.gateway, { key: "Enter" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(avant.calls).toEqual([]);
  });

  test("en mode d'essai, la règle qui vise l'élément au focus est inscrite au registre, et la touche part vérifiée", async () => {
    const { gateway, calls, rows } = await setup(instantane("e8"), {
      policy: refuse("Gras", "dry-run"),
    });
    await presser(gateway, { key: "Enter" });
    expect(calls[0]?.body).toEqual({
      key: "Enter",
      focused: "e8",
      snapshotId: 7,
    });
    expect(rows.at(-1)?.eventType).toBe("computer.action_refused");
    expect(payload(rows.at(-1))).toMatchObject({
      element: { name: "Gras" },
      decision: { allowed: false, carriedOut: true },
    });
  });

  test("« Ce qui se passerait » rejoue la ligne sur le même élément, et trouve la même décision", async () => {
    const policy = refuse("Gras");
    const { gateway, rows } = await setup(instantane("e8"), { policy });
    await presser(gateway, { key: "Enter" }).catch(() => undefined);
    const context = contextFromAuditPayload(payload(rows.at(-1)));
    expect(context?.element).toEqual({
      ref: "e8",
      role: "button",
      name: "Gras",
      type: "",
    });
    expect(
      evaluateActionPolicy(policy, context ?? ({} as never)),
    ).toMatchObject({ allowed: false, matched: policy.deny[0] });
  });

  test("la ligne masque un secret dans le nom de l'élément au focus, comme la carte", async () => {
    const { gateway, rows } = await setup(instantane("e10"), {
      policy: {
        mode: "enforce",
        deny: ['intent == "activate" && contains(element.name, "Archiver")'],
        allow: ["true"],
      },
    });
    const refused = await presser(gateway, { key: "Enter" }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(payload(rows.at(-1))).toMatchObject({
      focused: true,
      element: { name: "Archiver token: [private value]" },
    });
    expect(JSON.stringify(rows)).not.toContain("zz826");
  });
});
