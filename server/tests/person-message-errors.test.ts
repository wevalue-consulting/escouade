// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
} from "@openbot/shared/attachments";
import {
  personError,
  readPersonMessage,
} from "@openbot/shared/person-messages";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { pdfRefusalError } from "../src/documents/pdf-text";
import { createRoutingRoutes } from "../src/routing/routes";
import type {
  CoworkerRouteDetail,
  HttpCoworkerRoutingService,
} from "../src/routing/service";

/**
 * Escouade (#196, spec 11 §2) : `error` est un contrat. L'extension, les scripts et les journaux le
 * lisent ; il garde la phrase anglaise d'avant les codes, mot pour mot. Les tests des routes n'en
 * vérifient souvent qu'un fragment : cette table fixe la phrase entière de chaque code qui porte des
 * valeurs, avec les limites réelles des routes (revue de la PR #478, remarque 1).
 */
describe("la phrase exacte de error", () => {
  const cases: [ReturnType<typeof personError>, string][] = [
    [
      personError("attachment.upload_too_large", {
        limitBytes: MAX_IMAGE_BYTES,
      }),
      "That upload is larger than the 8MB limit.",
    ],
    [
      personError("attachment.image_too_large", {
        name: "photo.png",
        limitBytes: MAX_IMAGE_BYTES,
      }),
      "'photo.png' is larger than the 8MB limit for images.",
    ],
    [
      personError("attachment.file_too_large", {
        name: "notes.txt",
        limitBytes: MAX_FILE_BYTES,
      }),
      "'notes.txt' is larger than the 1MB limit for files.",
    ],
    [
      personError("attachment.message_limit", {
        limit: MAX_ATTACHMENTS_PER_MESSAGE,
        staged: MAX_ATTACHMENTS_PER_MESSAGE,
      }),
      `You can attach ${MAX_ATTACHMENTS_PER_MESSAGE} files to a message, and ${MAX_ATTACHMENTS_PER_MESSAGE} are already waiting to send.`,
    ],
    [
      personError("attachment.held_limit", { held: 50 }),
      "You have 50 files waiting to send across your conversations, which is the limit. Send or remove some first. Files in a conversation you can't open anymore have to be cleared by an admin.",
    ],
    [
      personError("conversation.title_too_long", { limit: 80 }),
      "Keep the name to 80 characters or fewer.",
    ],
    [
      pdfRefusalError("too-large", "devis.pdf"),
      `"devis.pdf" is larger than the ${Math.round(MAX_PDF_BYTES / (1024 * 1024))} MB limit for a PDF. Save it at a smaller size or split it, then attach it again.`,
    ],
    [
      pdfRefusalError("protected", "devis.pdf"),
      `The author of "devis.pdf" doesn't allow copying its text, and this restriction is respected. Ask for a version without it.`,
    ],
  ];

  for (const [body, sentence] of cases) {
    test(body.code, () => {
      expect(body.error).toBe(sentence);
    });
  }

  // Les codes sans valeur de #196 : la phrase d'avant, recopiée des littéraux qu'ils remplacent.
  const fixed = [
    ["request.failed", "That request failed. Try again in a moment."],
    ["conversation.not_found", "Couldn't find that conversation."],
    [
      "conversation.rename_not_owner",
      "Only the person who started this conversation can rename it.",
    ],
    [
      "conversation.built_in",
      "This conversation is built in and can't be deleted.",
    ],
    ["conversation.status_check_failed", "Could not check thread status."],
    [
      "conversation.model_choice_off",
      "Choosing a model is turned off. Ask an admin to turn it on.",
    ],
    [
      "conversation.model_unavailable",
      "That model isn't available. Pick another one.",
    ],
    [
      "conversation.effort_unavailable",
      "That model can't think at that level. Pick another one.",
    ],
    ["conversation.model_save_failed", "Couldn't save the model. Try again."],
    ["agent.not_found", "Couldn't find that Bot."],
    ["group.not_found", "That group conversation was not found."],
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
    ["routing.agent_unavailable", "That Bot isn't one you can use."],
    [
      "routing.no_agent_for_skills",
      "No Bot offers all the selected skills. Choose different skills or a Bot with @.",
    ],
    ["routing.no_agent", "No Bot is available."],
    ["routing.bot_name_ambiguous", "More than one Bot has that name."],
  ] as const;

  for (const [code, sentence] of fixed) {
    test(code, () => {
      expect(personError(code).error).toBe(sentence);
    });
  }

  test("un refus de PDF : error en anglais, la phrase française au catalogue", () => {
    const body = pdfRefusalError("encrypted", "secret.pdf");
    expect(body.error).toBe(
      `"secret.pdf" is protected by a password and can't be read. Save a copy without a password, then attach it.`,
    );
    expect(readPersonMessage(body.code, body.params, "fr")).toBe(
      "« secret.pdf » : ce PDF est protégé par un mot de passe et ne peut pas être lu. Enregistrez-en une copie sans mot de passe, puis joignez-la.",
    );
  });

  test("un PDF protégé nomme le produit en français, sans nom écrit en dur", () => {
    const body = pdfRefusalError("protected", "devis.pdf");
    expect(body.params).toMatchObject({ product: expect.any(String) });
    const french = readPersonMessage(
      body.code,
      { ...body.params, product: "Brigade" },
      "fr",
    );
    expect(french).toContain("et Brigade respecte cette restriction");
  });
});

/** Le routage, devant un service qui répond ce qu'on lui dit. */
function routing(detail: CoworkerRouteDetail) {
  const asActor: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", { id: "u1", email: "p@openbot.test", role: "user" });
    await next();
  };
  const service = {
    routeDetailed: async () => detail,
  } as unknown as HttpCoworkerRoutingService;
  const server = new Hono<{ Variables: AppVariables }>();
  server.route("/api/route", createRoutingRoutes(service, asActor));
  return (body: unknown) =>
    server.request("/api/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
}

describe("les refus du routage portent un code", () => {
  test("un nom porté par plusieurs collègues IA : le code, la phrase d'avant et les noms", async () => {
    const post = routing({
      result: { kind: "ambiguous", names: ["Analyste", "Analyste (2)"] },
      undecided: null,
    } as CoworkerRouteDetail);
    const response = await post({ text: "Analyste, aide-moi" });
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      error: string;
      code: string;
      params: unknown;
      names: string[];
    };
    expect(body).toEqual({
      error: "More than one Bot has that name.",
      code: "routing.bot_name_ambiguous",
      params: {},
      names: ["Analyste", "Analyste (2)"],
    });
    expect(readPersonMessage(body.code, body.params, "fr")).toBe(
      "Plusieurs collègues IA portent ce nom.",
    );
  });

  test.each([
    [{ agentId: "x" }, 404, "routing.agent_unavailable"],
    [{ skillSlugs: ["a"] }, 409, "routing.no_agent_for_skills"],
    [{}, 409, "routing.no_agent"],
  ] as const)(
    "aucun destinataire (%p) : %d, %s",
    async (extra, status, code) => {
      const post = routing({
        result: { kind: "none" },
        undecided: null,
      } as CoworkerRouteDetail);
      const response = await post({ text: "Bonjour", ...extra });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(personError(code));
    },
  );

  test("une saisie que l'interface empêche : request.invalid, et error garde sa phrase", async () => {
    const post = routing({
      result: { kind: "none" },
      undecided: null,
    } as CoworkerRouteDetail);
    const response = await post({ text: "  " });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "A message is required.",
      code: "request.invalid",
      params: {},
    });
  });
});
