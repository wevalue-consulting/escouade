// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { invalidRequest, personError } from "@openbot/shared/person-messages";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AppVariables } from "../src/auth/guards";
import {
  createGroupRoutes,
  type GroupConversations,
  GroupNotFoundError,
  GroupRefusedError,
} from "../src/channels/group";
import {
  createModelChoiceRoutes,
  createModelChoices,
} from "../src/channels/model-choice";
import type { Database } from "../src/db/client";
import type { ModelCatalogueReader } from "../src/model-catalogue";

/**
 * Escouade (#196) : le corps HTTP de chaque refus des conversations de groupe et du choix du
 * modèle. Le `code` dit à l'interface quelle phrase écrire dans sa langue ; `error` garde la phrase
 * anglaise d'avant, écrite ici en toutes lettres, pour l'extension, les scripts et les journaux.
 */

const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", { id: "u1", role: "user" } as AppVariables["actor"]);
  await next();
};

describe("les refus des conversations de groupe", () => {
  /** Des routes de groupe dont le service lève l'erreur donnée, quelle que soit la demande. */
  function groupsThrowing(error: Error) {
    const fail = async () => {
      throw error;
    };
    const service = {
      create: fail,
      addMember: fail,
      removeMember: fail,
      list: fail,
      send: fail,
    } as unknown as GroupConversations;
    return createGroupRoutes(service, signedIn);
  }

  test("introuvable : 404, group.not_found", async () => {
    const response = await groupsThrowing(new GroupNotFoundError()).request(
      "/chan-1",
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "That group conversation was not found.",
      code: "group.not_found",
      params: {},
    });
  });

  test.each([
    [
      "group.person_unknown",
      "Nobody with that email has signed in to this deployment yet.",
    ],
    ["group.unavailable", "Groups cannot be created here."],
    [
      "group.remove_not_owner",
      "Only the person who started this group can take others out of it.",
    ],
    [
      "group.owner_cannot_leave",
      "The person who started this group cannot leave while others are in it.",
    ],
    [
      "group.no_agent_available",
      "None of this conversation's Bots are available to you any more.",
    ],
    ["group.agent_not_member", "That Bot is not in this conversation."],
  ] as const)("refusé : 400, %s", async (code, sentence) => {
    const response = await groupsThrowing(
      new GroupRefusedError(personError(code)),
    ).request("/chan-1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: sentence,
      code,
      params: {},
    });
  });

  test("une saisie refusée par le schéma : 400, request.invalid", async () => {
    const parsed = z.object({ text: z.string() }).safeParse({});
    if (parsed.success) throw new Error("le schéma aurait dû refuser");
    const response = await groupsThrowing(parsed.error).request("/chan-1");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(invalidRequest(parsed.error.message));
  });

  test("une panne inattendue : 500, request.failed", async () => {
    const response = await groupsThrowing(new Error("boom")).request("/chan-1");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "boom",
      code: "request.failed",
      params: {},
    });
  });
});

describe("les refus du choix du modèle", () => {
  /**
   * Le vrai service, devant un catalogue qui n'offre que « ok-model » au niveau « low », et une base
   * qui ne trouve aucune conversation : chaque refus passe par le code de `model-choice.ts`.
   */
  function picks(options: { on?: boolean; broken?: boolean } = {}) {
    const none = {
      from: () => none,
      where: () => none,
      limit: async () => [],
      set: () => none,
      returning: async () => [],
    };
    const database = {
      select: () => none,
      update: () => none,
    } as unknown as Database;
    const catalogue = {
      read: async () => {
        if (options.broken) throw new Error("catalogue unreachable");
        return { default: "default-model" };
      },
      allows: async (model: string) => model === "ok-model",
      effortsFor: async () => ["low"],
      choose: async () => ({ model: "default-model" }),
    } as unknown as ModelCatalogueReader;
    const choices = createModelChoices({
      database,
      model: { provider: "openai", defaultModel: "default-model" },
      catalogue,
      enabled: () => options.on ?? true,
    });
    const routes = createModelChoiceRoutes(choices, signedIn);
    return (body: unknown) =>
      routes.request("/chan-1/model", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
  }

  test("choix désactivé : 403, conversation.model_choice_off", async () => {
    const response = await picks({ on: false })({
      model: "ok-model",
      effort: null,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Choosing a model is turned off. Ask an admin to turn it on.",
      code: "conversation.model_choice_off",
      params: {},
    });
  });

  test("modèle indisponible : 400, conversation.model_unavailable", async () => {
    const response = await picks()({ model: "gone-model", effort: null });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "That model isn't available. Pick another one.",
      code: "conversation.model_unavailable",
      params: {},
    });
  });

  test("niveau de réflexion indisponible : 400, conversation.effort_unavailable", async () => {
    const response = await picks()({ model: "ok-model", effort: "high" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "That model can't think at that level. Pick another one.",
      code: "conversation.effort_unavailable",
      params: {},
    });
  });

  test("conversation introuvable : 404, conversation.not_found", async () => {
    const response = await picks()({ model: "ok-model", effort: "low" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "Couldn't find that conversation.",
      code: "conversation.not_found",
      params: {},
    });
  });

  test("panne inattendue : 500, conversation.model_save_failed, sans le message de la panne", async () => {
    const response = await picks({ broken: true })({
      model: "ok-model",
      effort: null,
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Couldn't save the model. Try again.",
      code: "conversation.model_save_failed",
      params: {},
    });
  });

  test("une saisie que l'interface empêche : 400, request.invalid", async () => {
    const response = await picks()({ model: 42 });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Send a model id, or null for the default.",
      code: "request.invalid",
      params: {},
    });
  });
});
