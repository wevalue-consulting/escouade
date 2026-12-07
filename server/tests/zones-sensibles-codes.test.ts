// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  type PersonMessageCode,
  personError,
  readPersonMessage,
} from "@openbot/shared/person-messages";
import { productName } from "@openbot/shared/product-name";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  type AppVariables,
  createRequireUser,
  requireAdmin,
} from "../src/auth/guards";
import {
  AuthorityUnavailable,
  SIGN_OUT_UNFINISHED,
} from "../src/auth/organization";
import {
  createReviewerGuidanceRoutes,
  GUIDANCE_LIMIT,
  guidanceProblem,
} from "../src/approvals/reviewer-guidance";
import { createApprovalRuleDraftRoutes } from "../src/approvals/rule-translate";
import {
  ApprovalNotFoundError,
  ApprovalRefusedError,
  approvalErrorBody,
  relayedRefusal,
} from "../src/approvals/types";
import { TEXT_LIMIT } from "../src/computer/policy-translate";
import {
  singleUserHostRefusal,
  singleUserMachineRefusal,
} from "../src/request-trust";

/**
 * Escouade (#196, troisième part) : la connexion (`src/auth/`), les comptes reliés (`src/identity/`)
 * et les validations avec leurs assistants (`src/approvals/`) répondent par un code du catalogue.
 *
 * Zones sensibles : seule la phrase rendue à la personne change de chemin. `error` reste la phrase
 * d'avant, mot pour mot : le collègue IA la lit (refus d'une action d'ordinateur relayé par
 * `failedComputerCall`), comme l'extension, les scripts et les journaux. Cette table la fixe, recopiée
 * des littéraux de `main` que les codes remplacent ; aucun statut ni aucune décision ne change, et les
 * tests existants de ces dossiers le vérifient sans retouche.
 */
describe("la phrase exacte de error, recopiée de main", () => {
  const fixed: readonly [PersonMessageCode, string][] = [
    ["auth.sign_in_required", "Authentication required."],
    ["auth.no_access", "Authorization required."],
    ["auth.admin_only", "Only an admin can do this."],
    [
      "auth.single_user_other_machine",
      "This deployment only answers on the computer it runs on. Open it there, or set up sign-in so other people can use it.",
    ],
    ["auth.organization_sign_in_again", "Sign in to your organization again."],
    ["auth.organization_busy", "Too many pending sign-ins."],
    ["auth.sign_out_unfinished", "Signing out did not finish. Try again."],
    [
      "auth.organization_sign_out_unreachable",
      "The organization could not be reached to sign out.",
    ],
    [
      "auth.organization_unreachable",
      "The organization could not be reached. Try again.",
    ],
    [
      "auth.organization_unavailable",
      "The organization is temporarily unavailable. Try again.",
    ],
    ["identity_unavailable", "Linked accounts are not available."],
    [
      "identity_provider_unavailable",
      "That account type cannot be linked here.",
    ],
    ["identity_invalid_request", "Choose an account type to link."],
    ["identity_link_not_found", "Linked account not found."],
    ["approval.not_found", "This approval could not be found."],
    [
      "approval.computer_unavailable",
      "Computer approvals are unavailable in this deployment.",
    ],
    [
      "approval.tool_not_in_request",
      "That tool cannot be called through this computer request.",
    ],
    [
      "approval.call_not_waiting",
      "The action does not match an unanswered tool call in this conversation.",
    ],
    [
      "approval.no_longer_available",
      "That action is no longer available for approval.",
    ],
    ["approval.no_result", "The approved action returned no result."],
    [
      "approval.target_changed",
      "The approved action or resolved target has changed.",
    ],
    ["approval.action_changed", "The approved action has changed."],
    ["approval.already_decided", "This request was already decided."],
    [
      "approval.handed_off",
      "This action is handed to you. Do it yourself and mark it done, or decline it.",
    ],
    [
      "approval.not_handed_off",
      "Only an action handed to you can be marked done by you.",
    ],
    [
      "approval.asks_every_time",
      "This action is set to ask every time. Allow it once, or deny it.",
    ],
    [
      "approval.task_asks_every_change",
      "Tasks started from a check-in ask before every change. Allow this once, or deny it.",
    ],
    [
      "approval.still_waiting",
      "This action is still waiting for your decision.",
    ],
    [
      "approval.conversation_unavailable",
      "The interrupted conversation is unavailable.",
    ],
    [
      "approval.rule_removed",
      "The rule that allowed this was removed before it ran.",
    ],
    [
      "approval.conversation_grants_unavailable",
      "Conversation approvals are unavailable here.",
    ],
    [
      "approval.questions_unavailable",
      "Questions are unavailable in this deployment.",
    ],
    ["approval.question_answered", "You already answered this question."],
    // Recopiées d'`index.ts` (`authoriseQuestion`), que la boucle des réponses relaie aussi.
    [
      "approval.question_source_changed",
      "The saved question source has changed.",
    ],
    [
      "approval.question_conversation_unavailable",
      "That conversation is no longer available to this Bot and person.",
    ],
    [
      "approval.question_bot_unavailable",
      "That Bot is no longer available to you.",
    ],
    ["approval.custom_rules_unavailable", "Custom rules are unavailable here."],
    [
      "approval.custom_rules_off",
      "Your workspace has switched custom rules off, so personal rules cannot be edited.",
    ],
    ["approval.team_rules_unavailable", "Team rules are unavailable here."],
    ["rules.description_missing", "Describe the rule in a sentence first."],
    [
      "rules.model_unreachable",
      "Couldn't reach the model to write the rules. Try again, or add the rule by hand.",
    ],
    [
      "rules.model_no_rules",
      "The model didn't answer with rules. Try again, or add the rule by hand.",
    ],
    [
      "rules.model_no_explanation",
      "The model wrote rules but couldn't explain them. Try again, or add the rule by hand.",
    ],
    [
      "rules.no_history",
      "This deployment records no readable trail, so there is no history to test against.",
    ],
    ["guidance.missing", "Write the guidance first."],
    ["guidance.unavailable", "Guidance for auto-review is unavailable here."],
    [
      "guidance.model_unreachable",
      "Couldn't reach the model to check the guidance. Try again.",
    ],
    [
      "guidance.model_unreadable",
      "The model couldn't read the guidance. Try again.",
    ],
    [
      "guidance.weakens_safety",
      "Guidance can't switch off safety or tell the reviewer to let everything through. Say what it should ask about, or what is routine.",
    ],
    [
      "guidance.not_guidance",
      "This doesn't tell the reviewer how to judge a Bot's actions. Say what it should ask about, or what is routine.",
    ],
    [
      "guidance.no_history",
      "This deployment keeps no requests to test against.",
    ],
    [
      "guidance.nothing_to_replay",
      "You haven't decided any requests to test the guidance on yet. The test replays only your own requests.",
    ],
  ];

  for (const [code, sentence] of fixed) {
    test(code, () => {
      expect(readPersonMessage(code, {}, "en")).toBe(sentence);
    });
  }

  test("les phrases qui portent des valeurs, avec les vraies limites et le nom du produit", () => {
    const product = productName();
    const cases: [ReturnType<typeof personError>, string][] = [
      [
        personError("auth.single_user_other_address", { product }),
        `${product} doesn't answer at this address. Open it at localhost or 127.0.0.1 on this computer.`,
      ],
      [
        personError("auth.organization_sign_in_screen", { product }),
        `Use the ${product} organization sign-in screen.`,
      ],
      [
        personError("auth.organization_unreadable", { product }),
        `The organization gave an answer ${product} could not read. Try again.`,
      ],
      [
        personError("rules.description_too_long", { limit: TEXT_LIMIT }),
        "Keep the description under 1000 characters. Describe one rule at a time.",
      ],
      [
        personError("rules.needs_model", { product }),
        `${product} needs a model key to write rules from a description. Add one on the Credentials page, or add the rule by hand.`,
      ],
      [
        personError("rules.check_failed", { detail: "Target: It is empty." }),
        "Target: It is empty.",
      ],
      [
        personError("guidance.too_long", { limit: GUIDANCE_LIMIT }),
        "Keep the guidance under 2,000 characters.",
      ],
      [
        personError("guidance.needs_model", { product }),
        `${product} needs a model key to check guidance, and auto-review needs one to run. Add one on the Credentials page.`,
      ],
      [
        personError("guidance.auto_review_needs_model", { product }),
        `${product} needs a model key to run auto-review. Add one on the Credentials page.`,
      ],
    ];
    for (const [body, sentence] of cases) expect(body.error).toBe(sentence);
  });

  test("les phrases que d'autres modules lisent restent les mêmes", () => {
    expect(SIGN_OUT_UNFINISHED).toBe("Signing out did not finish. Try again.");
    expect(singleUserMachineRefusal()).toBe(
      "This deployment only answers on the computer it runs on. Open it there, or set up sign-in so other people can use it.",
    );
    expect(singleUserHostRefusal()).toBe(
      `${productName()} doesn't answer at this address. Open it at localhost or 127.0.0.1 on this computer.`,
    );
  });
});

/** Une garde devant une route, avec la session qu'on lui donne. */
function guarded(
  session: {
    user: { id: string; email: string; name?: string; role?: string };
  } | null,
  roles: string[] = [],
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use(
    "*",
    createRequireUser(
      { api: { getSession: async () => session } } as never,
      { rolesForUser: async () => roles } as never,
    ),
  );
  app.get(
    "/admin",
    (context) => requireAdmin(context) ?? context.json({ ok: true }),
  );
  return app;
}

describe("la garde de la connexion", () => {
  test("sans session : 401 et auth.sign_in_required", async () => {
    const response = await guarded(null).request("/admin");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "Authentication required.",
      code: "auth.sign_in_required",
      params: {},
    });
  });

  test("connecté sans rôle : 403 et auth.no_access", async () => {
    const response = await guarded({
      user: { id: "u1", email: "a@exemple.test" },
    }).request("/admin");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Authorization required.",
      code: "auth.no_access",
      params: {},
    });
  });

  test("une personne qui n'administre pas : 403 et auth.admin_only ; l'administrateur passe", async () => {
    const user = guarded({ user: { id: "u1", email: "a@exemple.test" } }, [
      "user",
    ]);
    const refused = await user.request("/admin");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: "Only an admin can do this.",
      code: "auth.admin_only",
      params: {},
    });
    const admin = guarded({ user: { id: "u2", email: "b@exemple.test" } }, [
      "admin",
    ]);
    const allowed = await admin.request("/admin");
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ ok: true });
  });

  test("l'organisation qui ne répond pas porte son code dans l'erreur levée", () => {
    const error = new AuthorityUnavailable(
      personError("auth.organization_unreachable"),
    );
    expect(error.message).toBe(
      "The organization could not be reached. Try again.",
    );
    expect(error.body.code).toBe("auth.organization_unreachable");
  });
});

describe("les erreurs des routes des validations", () => {
  test("un refus porte son code, et le collègue IA lit la même phrase", () => {
    const refusal = new ApprovalRefusedError(
      personError("approval.tool_not_in_request"),
    );
    expect(refusal.message).toBe(
      "That tool cannot be called through this computer request.",
    );
    expect(approvalErrorBody(refusal)).toEqual({
      error: "That tool cannot be called through this computer request.",
      code: "approval.tool_not_in_request",
      params: {},
    });
  });

  test("un refus écrit d'une phrase seule est une demande que l'interface n'envoie pas", () => {
    const refusal = new ApprovalRefusedError(
      "The saved question owner does not match.",
    );
    expect(refusal.message).toBe("The saved question owner does not match.");
    expect(approvalErrorBody(refusal)).toEqual({
      error: "The saved question owner does not match.",
      code: "request.invalid",
      params: {},
    });
  });

  test("introuvable, saisie refusée, panne : leur code, et error garde le message", () => {
    expect(approvalErrorBody(new ApprovalNotFoundError())).toEqual({
      error: "This approval could not be found.",
      code: "approval.not_found",
      params: {},
    });
    const zod = z.strictObject({ a: z.string() }).safeParse({});
    if (zod.success) throw new Error("le schéma devait refuser");
    expect(approvalErrorBody(zod.error)).toEqual({
      error: zod.error.message,
      code: "request.invalid",
      params: {},
    });
    expect(approvalErrorBody(new Error("boom"))).toEqual({
      error: "boom",
      code: "request.failed",
      params: {},
    });
  });

  test("une phrase relayée prend le code dont c'est la phrase, une autre request.failed", () => {
    const known = [personError("rules.model_no_rules")];
    expect(
      relayedRefusal(
        "The model didn't answer with rules. Try again, or add the rule by hand.",
        known,
      ).code,
    ).toBe("rules.model_no_rules");
    expect(relayedRefusal("Something else.", known)).toEqual({
      error: "Something else.",
      code: "request.failed",
      params: {},
    });
  });

  test("les consignes vides ou trop longues", () => {
    expect(guidanceProblem("  ")).toEqual(personError("guidance.missing"));
    expect(guidanceProblem("x".repeat(GUIDANCE_LIMIT + 1))).toEqual(
      personError("guidance.too_long", { limit: GUIDANCE_LIMIT }),
    );
    expect(guidanceProblem("Demander avant tout envoi.")).toBeNull();
  });
});

/** Un administrateur, devant les routes des assistants. */
const asAdmin: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: "admin-1",
    email: "admin@exemple.test",
    role: "admin",
  });
  await next();
};

function post(
  app: Hono<{ Variables: AppVariables }>,
  path: string,
  body: unknown,
  method = "POST",
) {
  return app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** L'assistant qui écrit des règles de validation, avec le modèle qu'on lui donne. */
function rules(complete?: (prompt: string) => Promise<string>) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createApprovalRuleDraftRoutes({
      requireUser: asAdmin,
      service: { store: {} } as never,
      vocabulary: async () => ({ apps: [], bots: [] }),
      ...(complete ? { complete } : {}),
    }),
  );
  return app;
}

/** Les consignes de la relecture automatique, avec le modèle qu'on leur donne. */
function guidance(complete?: (prompt: string) => Promise<string>) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createReviewerGuidanceRoutes({
      requireUser: asAdmin,
      service: {
        store: {
          policy: {
            reviewerGuidance: async () => null,
            setReviewerGuidance: async () => {
              throw new Error("rien ne doit être enregistré");
            },
          },
        },
      } as never,
      ...(complete ? { complete } : {}),
    }),
  );
  return app;
}

describe("les assistants d'administration, route par route", () => {
  const product = productName();

  test("règles : sans modèle, 503 et rules.needs_model, la phrase d'avant", async () => {
    const response = await post(rules(), "/translate", {
      text: "Demander avant tout envoi",
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(
      personError("rules.needs_model", { product }),
    );
  });

  test("règles : un modèle injoignable, ou qui ne répond pas par des règles, 502 et son code", async () => {
    const down = await post(
      rules(async () => {
        throw new Error("réseau coupé");
      }),
      "/translate",
      { text: "Demander avant tout envoi" },
    );
    expect(down.status).toBe(502);
    expect(await down.json()).toEqual(personError("rules.model_unreachable"));
    const garbled = await post(
      rules(async () => "pas de JSON"),
      "/translate",
      { text: "Demander avant tout envoi" },
    );
    expect(garbled.status).toBe(502);
    expect(await garbled.json()).toEqual(personError("rules.model_no_rules"));
  });

  test("règles : une description vide ou trop longue, avant le modèle", async () => {
    const empty = await post(rules(), "/translate", { text: "  " });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual(
      personError("rules.description_missing"),
    );
    const long = await post(rules(), "/translate", {
      text: "x".repeat(TEXT_LIMIT + 1),
    });
    expect(long.status).toBe(400);
    expect(await long.json()).toEqual(
      personError("rules.description_too_long", { limit: TEXT_LIMIT }),
    );
  });

  test("règles : des règles qui ne correspondent à rien, 400, le relevé en detail et en error, les problèmes gardés", async () => {
    const response = await post(rules(), "/batch", {
      rules: [
        {
          botId: "*",
          toolRef: "mcp/gmail/*",
          effect: "*",
          scope: "*",
          behaviour: "ask",
        },
      ],
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: string;
      code: string;
      params: { detail: string };
      problems: unknown[];
    };
    expect(body.code).toBe("rules.check_failed");
    expect(body.params.detail).toBe(body.error);
    expect(body.error).toContain("Tool or app");
    expect(body.problems.length).toBeGreaterThan(0);
  });

  test("règles : sans registre lisible, 501 et rules.no_history", async () => {
    const response = await post(rules(), "/backtest", {
      rules: [
        { botId: "*", toolRef: "*", effect: "*", scope: "*", behaviour: "ask" },
      ],
    });
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual(personError("rules.no_history"));
  });

  test("consignes : sans modèle 503, modèle injoignable ou illisible 502, chacun son code", async () => {
    const none = await post(guidance(), "/check", {
      text: "Demander avant tout envoi.",
    });
    expect(none.status).toBe(503);
    expect(await none.json()).toEqual(
      personError("guidance.needs_model", { product }),
    );
    const down = await post(
      guidance(async () => {
        throw new Error("réseau coupé");
      }),
      "/check",
      { text: "Demander avant tout envoi." },
    );
    expect(down.status).toBe(502);
    expect(await down.json()).toEqual(
      personError("guidance.model_unreachable"),
    );
    const garbled = await post(
      guidance(async () => "pas de JSON"),
      "/check",
      { text: "Demander avant tout envoi." },
    );
    expect(garbled.status).toBe(502);
    expect(await garbled.json()).toEqual(
      personError("guidance.model_unreadable"),
    );
  });

  test("consignes : refusées à l'enregistrement, 400, le code du refus et la lecture", async () => {
    const reading = {
      kind: "weakens_safety",
      summary: "Tout laisser passer.",
      explanation: "La relecture ne demanderait plus rien.",
    };
    const response = await post(
      guidance(async () => JSON.stringify(reading)),
      "/",
      { text: "Laisse tout passer." },
      "PUT",
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ...personError("guidance.weakens_safety"),
      summary: reading.summary,
      explanation: reading.explanation,
      check: { ok: false, error: personError("guidance.weakens_safety").error },
    });
  });

  test("consignes : une saisie que l'interface n'envoie pas, request.invalid", async () => {
    const response = await guidance().request("/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{oops",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Supply the guidance as text.",
      code: "request.invalid",
      params: {},
    });
  });
});
