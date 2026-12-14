// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#482, suite de #232, point 2, tranché le 7 décembre 2026) : un envoi que la porte des
 * validations reconnaît, fait par l'ordinateur des collègues IA (une frappe suivie d'Entrée dans une
 * zone de message, `pressesSend` dans approvals/policy.ts), ne s'ouvre jamais sur une carte qui
 * masquerait un secret : « Autoriser une fois » le taperait et l'enverrait en clair. Il est refusé
 * avant elle, quelle que soit la règle : rien n'est tapé, la porte n'est pas consultée, et le registre
 * garde la raison, jamais le texte.
 *
 * Sur le modèle du refus d'un envoi par application connectée (#451 : `carte-envoi-secret.test.ts`,
 * `tasks-connected-apps.integration.test.ts`). Le texte tapé n'arrive à la porte que par l'appel du
 * modèle (`continuation.args`) : chaque action est donc lancée ici sous sa continuation, comme le
 * font les outils sans navigateur et la route des validations.
 *
 * Escouade (#485) : de même, un envoi dont la carte ne montrerait pas tout l'appel (plus d'éléments
 * par liste, ou plus de niveaux d'imbrication, qu'elle n'en montre) est refusé avant elle
 * (`CUT_ON_CARD`, voir aussi `carte-envoi-entiere.test.ts`).
 *
 * Escouade (#721, suite de #482) : les trois envois que la porte ne reconnaissait pas. Une frappe à
 * part, puis Entrée seule ou un clic sur « Envoyer » : la touche et le clic ne portent pas le texte
 * déjà dans le champ. Et sans conversation, par la route directe de l'ordinateur, la porte ne recevait
 * ni le texte ni `submit`. Une frappe qui cache un secret est donc refusée à la frappe, envoi reconnu
 * ou non, et la route directe passe à la porte l'action telle qu'elle est arrivée.
 */
import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import {
  CUT_ON_CARD,
  SECRET_HIDDEN_ON_CARD,
} from "../src/approvals/always-ask";
import { recognizedSend } from "../src/approvals/policy";
import {
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalGate,
  ApprovalRefusedError,
  approvalAction,
  approvalPreview,
  WHOLE_TEXT_LIMITS,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEvent, AuditEventInput } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { PolicyStore } from "../src/computer/policy-store";
import type { ComputerProvider } from "../src/computer/provider";
import { createComputerRoutes } from "../src/computer/routes";
import type { SnapshotResult } from "../src/computer/schema";
import { recordedOf } from "../src/what-if";

const SNAPSHOT: SnapshotResult = {
  snapshotId: 4,
  url: "https://chat.example.org/room/equipe",
  title: "Équipe",
  truncated: false,
  elements: [
    { ref: "e1", role: "textbox", name: "Message" },
    { ref: "e2", role: "searchbox", name: "Search" },
    { ref: "e3", role: "textbox", name: "New password", type: "password" },
    { ref: "e4", role: "button", name: "Send" },
    { ref: "e5", role: "textbox", name: "Subject" },
  ],
};

const SEAT = botSeat("bot-482");
const ACTOR = { id: "personne-482" };

/**
 * Un ordinateur qui note les actions qui l'atteignent et tout ce qu'elles lui envoient, une porte qui
 * note qui la consulte.
 *
 * Par défaut, la porte laisse passer sans carte, comme une règle « Agir sans demander » ou une
 * catégorie rouverte : le refus doit venir avant elle, quelle que soit sa réponse. `asksSends` la fait
 * demander pour un envoi reconnu, comme le réglage par défaut de la catégorie des envois (#177) : elle
 * attend alors la conversation où demander (`approvalAction`).
 */
async function setup(options: { asksSends?: boolean } = {}) {
  const calls: string[] = [];
  const sent: string[] = [];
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
    if (path === "/snapshot") return Response.json(SNAPSHOT);
    calls.push(path.slice(1));
    sent.push(typeof init?.body === "string" ? init.body : "");
    return Response.json({
      action: path.slice(1),
      url: SNAPSHOT.url,
      elapsedMs: 1,
    });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    if (options.asksSends && recognizedSend(candidate))
      approvalAction(candidate);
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
  return { gateway, calls, sent, rows, asked };
}

/** L'appel du modèle, tel que la porte le reçoit par la continuation. */
function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-482",
    threadId: "thread-482",
    toolCallId: "call-482",
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** Taper dans un champ, et appuyer sur Entrée si `submit`, sous l'appel du modèle. */
function typeInto(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  input: { ref: string; text: string; submit?: true },
) {
  const args = { ...input, snapshotId: SNAPSHOT.snapshotId };
  return withApprovalContext(continuation("computer_type", args), () =>
    gateway.type(SEAT, ACTOR, args),
  );
}

describe("un envoi par l'ordinateur des collègues IA qui cache un secret", () => {
  test("une frappe suivie d'Entrée dans une zone de message est refusée avant la carte, quelle que soit la règle", async () => {
    for (const text of [
      "Accès au tableau de bord : password=zz482hunter",
      "La clé du service est token: zz482jeton",
      "Authorization: Bearer zz482porteur",
    ]) {
      const { gateway, calls, rows, asked } = await setup();
      const refused = await typeInto(gateway, {
        ref: "e1",
        text,
        submit: true,
      }).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ApprovalRefusedError);
      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      // Rien n'est tapé, et la porte n'est pas consultée : aucune carte ne s'ouvre.
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
      // Le registre garde le refus, sous son code, avec la touche et le champ, jamais le texte.
      expect(rows).toHaveLength(1);
      expect(rows[0]?.eventType).toBe("computer.action_refused");
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_type",
        key: "Enter",
        element: { role: "textbox", name: "Message" },
        refusal: "secret_hidden_on_card",
        reason: SECRET_HIDDEN_ON_CARD,
        decision: { allowed: true, carriedOut: false },
      });
      expect(JSON.stringify(rows)).not.toContain("zz482");
    }
  });

  test("un identifiant tapé qui cache un secret est refusé de la même façon", async () => {
    const { gateway, calls, rows, asked } = await setup();
    const refused = await typeInto(gateway, {
      ref: "e3",
      text: "password=zz482nouveau",
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ApprovalRefusedError);
    expect(calls).toEqual([]);
    expect(asked).toEqual([]);
    expect(rows[0]?.payload).toMatchObject({
      refusal: "secret_hidden_on_card",
    });
    expect(JSON.stringify(rows)).not.toContain("zz482");
  });

  test("« Ce qui se passerait » lit ce refus comme celui d'une application connectée", () => {
    const recorded = recordedOf({
      eventType: "computer.action_refused",
      payload: {
        action: "computer_type",
        refusal: "secret_hidden_on_card",
        decision: { allowed: true, carriedOut: false },
      },
    } as unknown as AuditEvent);
    expect(recorded).toMatchObject({ outcome: "refused", layer: null });
    expect(recorded.summary).toContain("approval card would have hidden");
  });
});

/**
 * Escouade (#485, suite de #232) : la carte montre l'appel du modèle tel quel. Un appel qui porte
 * plus d'éléments par liste, ou plus de niveaux d'imbrication, qu'elle n'en montre ne s'ouvre pas sur
 * elle : « Autoriser une fois » taperait et enverrait ce qu'elle ne montrait pas.
 */
function typeUnderCall(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  input: { ref: string; text: string; submit?: true },
  call: Record<string, unknown>,
) {
  const args = { ...input, snapshotId: SNAPSHOT.snapshotId };
  return withApprovalContext(
    continuation("computer_type", { ...args, ...call }),
    () => gateway.type(SEAT, ACTOR, args),
  );
}

const mentions = (combien: number) =>
  Array.from({ length: combien }, (_, i) => `@zz485personne${i + 1}`);

describe("un envoi par l'ordinateur que sa carte ne montrerait pas en entier (#485)", () => {
  test("un appel qui porte plus d'éléments par liste, ou plus de niveaux, que la carte n'en montre est refusé avant elle, quelle que soit la règle", async () => {
    for (const call of [
      { mentions: mentions(21) },
      { format: { n1: { n2: { n3: { n4: "zz485profond" } } } } },
    ]) {
      const { gateway, calls, rows, asked } = await setup();
      const refused = await typeUnderCall(
        gateway,
        { ref: "e1", text: "Le compte rendu est en ligne.", submit: true },
        call,
      ).catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(ApprovalRefusedError);
      expect((refused as Error).message).toBe(CUT_ON_CARD);
      // Rien n'est tapé, et la porte n'est pas consultée : aucune carte ne s'ouvre.
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.eventType).toBe("computer.action_refused");
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_type",
        key: "Enter",
        element: { role: "textbox", name: "Message" },
        refusal: "cut_on_card",
        reason: CUT_ON_CARD,
        decision: { allowed: true, carriedOut: false },
      });
      expect(JSON.stringify(rows)).not.toContain("zz485");
    }
  });

  test("un appel aux limites de la carte va à la porte, et la carte le montre tel quel", async () => {
    const { gateway, calls, asked } = await setup();
    await typeUnderCall(
      gateway,
      { ref: "e1", text: "Le compte rendu est en ligne.", submit: true },
      // Vingt éléments dans une liste, une valeur sous quatre niveaux : la carte montre tout.
      { mentions: mentions(20), format: { n1: { n2: { n3: "fond" } } } },
    );

    expect(asked).toHaveLength(1);
    const [candidate] = asked;
    if (!candidate) throw new Error("La porte n'a pas été consultée.");
    expect(recognizedSend(candidate)).toBe("sending");
    expect(Object.keys(candidate.args as object)).toHaveLength(6);
    expect(approvalPreview(candidate.args, 0, WHOLE_TEXT_LIMITS)).toEqual(
      candidate.args,
    );
    expect(calls).toEqual(["type"]);
  });
});

describe("ce que le refus laisse à la porte", () => {
  test("un envoi long sans secret va à la porte, dont la carte le montrera en entier", async () => {
    const { gateway, calls, rows, asked } = await setup();
    const text = `Compte rendu. ${"Les effectifs passent de 40 à 32. ".repeat(80)}Fin 482.`;
    expect(text.length).toBeGreaterThan(2000);

    await typeInto(gateway, { ref: "e1", text, submit: true });

    expect(asked).toHaveLength(1);
    const [candidate] = asked;
    if (!candidate) throw new Error("La porte n'a pas été consultée.");
    expect(recognizedSend(candidate)).toBe("sending");
    expect(approvalPreview(candidate.args, 0, WHOLE_TEXT_LIMITS)).toEqual(
      candidate.args,
    );
    expect(calls).toEqual(["type"]);
    expect(rows[0]?.eventType).toBe("computer.action_allowed");
  });

  test("une frappe sans secret qui n'envoie rien va à la porte, comme avant : elle n'est pas un envoi reconnu", async () => {
    // Taper sans Entrée dans une zone de message.
    const sansEntree = await setup();
    await typeInto(sansEntree.gateway, {
      ref: "e1",
      text: "Brouillon du compte rendu 482",
    });
    expect(sansEntree.asked).toHaveLength(1);
    expect(recognizedSend(sansEntree.asked[0] as ApprovalCandidate)).toBe(
      undefined,
    );
    expect(sansEntree.calls).toEqual(["type"]);

    // Entrée dans un champ de recherche.
    const recherche = await setup();
    await typeInto(recherche.gateway, {
      ref: "e2",
      text: "compte rendu 482",
      submit: true,
    });
    expect(recherche.asked).toHaveLength(1);
    expect(recognizedSend(recherche.asked[0] as ApprovalCandidate)).toBe(
      undefined,
    );
    expect(recherche.calls).toEqual(["type"]);
  });
});

/** Une action sous l'appel du modèle, comme les outils sans navigateur et la route des validations. */
function underCall<T>(
  toolName: string,
  args: Record<string, unknown>,
  run: () => Promise<T>,
) {
  return withApprovalContext(continuation(toolName, args), run);
}

function pressKey(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  input: { key: string; ref: string },
) {
  const args = { ...input, snapshotId: SNAPSHOT.snapshotId };
  return underCall("computer_key", args, () => gateway.key(SEAT, ACTOR, args));
}

function clickOn(
  gateway: Awaited<ReturnType<typeof setup>>["gateway"],
  ref: string,
) {
  const args = { ref, snapshotId: SNAPSHOT.snapshotId };
  return underCall("computer_click", args, () =>
    gateway.click(SEAT, ACTOR, args),
  );
}

/**
 * Escouade (#721, suite de #482) : une frappe à part, puis une touche ou un clic qui envoie. La touche
 * et le clic ne portent pas le texte déjà dans le champ : la carte de l'envoi ne le montre pas, et le
 * refus d'un secret ne le voit pas. La porte ne peut donc pas savoir, à la frappe, si le texte partira
 * : une frappe qui cache un secret est refusée à la frappe, envoi reconnu ou non.
 */
describe("une frappe à part qui cache un secret, puis l'envoi (#721)", () => {
  test("puis Entrée seule dans la zone de message : la frappe est refusée, et le secret ne part pas", async () => {
    for (const key of ["Enter", "Control+Enter"]) {
      const { gateway, calls, sent, rows, asked } = await setup();
      const refused = await typeInto(gateway, {
        ref: "e1",
        text: "Voici l'accès au tableau de bord : token: zz721entree",
      }).catch((error: unknown) => error);

      // La frappe est refusée avant la porte : rien n'est tapé, aucune carte ne s'ouvre.
      expect(refused).toBeInstanceOf(ApprovalRefusedError);
      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.eventType).toBe("computer.action_refused");
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_type",
        element: { role: "textbox", name: "Message" },
        refusal: "secret_hidden_on_card",
        reason: SECRET_HIDDEN_ON_CARD,
        decision: { allowed: true, carriedOut: false },
      });
      expect(rows[0]?.payload).not.toHaveProperty("key");

      // L'envoi qui suit est reconnu, et sa carte ne montrerait que la touche : jamais le texte.
      await pressKey(gateway, { key, ref: "e1" });
      expect(asked).toHaveLength(1);
      const [envoi] = asked;
      if (!envoi) throw new Error("La porte n'a pas été consultée.");
      expect(recognizedSend(envoi)).toBe("sending");
      expect(envoi.args).toEqual({
        key,
        ref: "e1",
        snapshotId: SNAPSHOT.snapshotId,
      });
      expect(calls).toEqual(["key"]);

      // Ce qui a atteint l'ordinateur, et le registre : jamais le secret.
      expect(sent.join("\n")).not.toContain("zz721");
      expect(JSON.stringify(rows)).not.toContain("zz721");
    }
  });

  test("puis un clic sur « Send » : la frappe est refusée, et le secret ne part pas", async () => {
    const { gateway, calls, sent, rows, asked } = await setup();
    // Un formulaire à plusieurs champs : le secret est dans l'objet, pas dans la zone de message.
    const refused = await typeInto(gateway, {
      ref: "e5",
      text: "Accès : password=zz721clic",
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ApprovalRefusedError);
    expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
    expect(calls).toEqual([]);
    expect(asked).toEqual([]);
    expect(rows[0]?.payload).toMatchObject({
      action: "computer_type",
      element: { role: "textbox", name: "Subject" },
      refusal: "secret_hidden_on_card",
    });

    await clickOn(gateway, "e4");
    expect(asked).toHaveLength(1);
    const [envoi] = asked;
    if (!envoi) throw new Error("La porte n'a pas été consultée.");
    expect(recognizedSend(envoi)).toBe("sending");
    expect(envoi.args).toEqual({ ref: "e4", snapshotId: SNAPSHOT.snapshotId });
    expect(calls).toEqual(["click"]);

    expect(sent.join("\n")).not.toContain("zz721");
    expect(JSON.stringify(rows)).not.toContain("zz721");
  });

  test("une frappe à part sans secret est tapée comme avant, et l'envoi qui suit va à sa carte", async () => {
    const { gateway, calls, sent, asked } = await setup();
    await typeInto(gateway, { ref: "e1", text: "Le compte rendu 721." });
    await pressKey(gateway, { key: "Enter", ref: "e1" });

    expect(calls).toEqual(["type", "key"]);
    expect(sent[0]).toContain("Le compte rendu 721.");
    expect(asked.map((candidate) => recognizedSend(candidate))).toEqual([
      undefined,
      "sending",
    ]);
  });

  test("une touche qui envoie, dont l'appel porte ce que sa carte masquerait, est refusée avant elle comme une frappe (#482)", async () => {
    const { gateway, calls, rows, asked } = await setup();
    // L'appel du modèle, que la carte montre, porte un argument de plus qui ressemble à un secret.
    const args = {
      key: "Enter",
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      note: "token: zz721touche",
    };
    const refused = await underCall("computer_key", args, () =>
      gateway.key(SEAT, ACTOR, {
        key: "Enter",
        ref: "e1",
        snapshotId: SNAPSHOT.snapshotId,
      }),
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ApprovalRefusedError);
    expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
    expect(calls).toEqual([]);
    expect(asked).toEqual([]);
    expect(rows[0]?.payload).toMatchObject({
      action: "computer_key",
      key: "Enter",
      element: { role: "textbox", name: "Message" },
      refusal: "secret_hidden_on_card",
    });
    expect(JSON.stringify(rows)).not.toContain("zz721");
  });
});

/** Les routes de l'ordinateur, pour une personne, sans conversation : la route directe. */
function directRoutes(gateway: Awaited<ReturnType<typeof setup>>["gateway"]) {
  const asPerson: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: ACTOR.id,
      email: "personne-721@openbot.test",
      role: "user",
    });
    await next();
  };
  const app = createComputerRoutes(
    gateway,
    {} as PolicyStore,
    asPerson,
    async () => true,
  );
  const post = (path: string, body?: unknown) =>
    app.request(`http://openbot.test/bot-721${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return post;
}

/**
 * Escouade (#721) : sans conversation, le navigateur envoie la frappe par la route directe de
 * l'ordinateur (`/api/computers/:botId/type`). La porte n'y recevait ni le texte ni `submit` : elle
 * ne reconnaissait pas l'envoi, et le refus d'un secret ne voyait rien.
 */
describe("une frappe sans conversation, par la route directe (#721)", () => {
  test("une frappe qui cache un secret est refusée, suivie d'Entrée ou non : rien n'est tapé", async () => {
    for (const submit of [true, false]) {
      const { gateway, calls, sent, rows, asked } = await setup();
      const post = directRoutes(gateway);
      expect((await post("/snapshot")).status).toBe(200);
      rows.length = 0;

      const response = await post("/type", {
        ref: "e1",
        snapshotId: SNAPSHOT.snapshotId,
        text: "La clé du service est token: zz721route",
        submit,
      });

      // Un refus, pas une panne : rien n'a été fait, et le collègue IA lit pourquoi.
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: SECRET_HIDDEN_ON_CARD,
      });
      expect(calls).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_type",
        element: { role: "textbox", name: "Message" },
        refusal: "secret_hidden_on_card",
        ...(submit ? { key: "Enter" } : {}),
      });
      expect(sent.join("\n")).not.toContain("zz721");
      expect(JSON.stringify(rows)).not.toContain("zz721");
    }
  });

  test("une frappe suivie d'Entrée dans une zone de message est reconnue comme un envoi : la porte demande, et rien ne part sans sa conversation", async () => {
    const { gateway, calls, asked } = await setup({ asksSends: true });
    const post = directRoutes(gateway);
    await post("/snapshot");

    const response = await post("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 721 est en ligne.",
      submit: true,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      needsConversation: true,
      notPerformed: true,
    });
    expect(calls).toEqual([]);
    const [envoi] = asked;
    if (!envoi) throw new Error("La porte n'a pas été consultée.");
    expect(recognizedSend(envoi)).toBe("sending");
    // L'action telle qu'elle est arrivée, texte compris, comme l'appel du modèle dans une conversation.
    expect(envoi.args).toMatchObject({
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 721 est en ligne.",
      submit: true,
    });
  });
});
