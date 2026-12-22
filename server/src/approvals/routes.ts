import { invalidRequest, personError } from "@openbot/shared/person-messages";
import { ownApprovalTool } from "@openbot/shared/tool-name";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { RUN_HEADER, enTeteDecode as runNommeDe } from "../agents/chaine";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { computerRefusal } from "../computer/gateway";
import { refusSansTrace } from "../trace-obligatoire";
import { ANSWER_LIMIT } from "./questions";
import type { ApprovalService } from "./service";
import {
  ACTION_KIND_POLICIES,
  ACTION_KINDS,
  APPROVAL_DECISIONS,
  ApprovalNotFoundError,
  ApprovalRefusedError,
  approvalErrorBody,
  approvalPreview,
  CARD_LIMITS,
  RULE_BEHAVIOURS,
} from "./types";

const pattern = z.string().trim().min(1).max(300);
/** An action class: which Bot, which tool or app, which kind of effect, and which target. */
const ruleInput = z.strictObject({
  botId: pattern.default("*"),
  toolRef: pattern,
  effect: pattern.default("*"),
  scope: pattern.default("*"),
  behaviour: z.enum(RULE_BEHAVIOURS),
});
const hostCommands = z.enum(["ask", "allow", "never"]);
/** Escouade (#1845) : les étapes d'un fil dont l'écran cherche le résultat. */
const resultsQuery = z.strictObject({
  threadId: pattern,
  toolCallId: z.array(pattern).min(1).max(100),
});
/** A change to a saved rule: any of its fields, and at least one. */
const ruleChange = z
  .strictObject({
    botId: pattern,
    toolRef: pattern,
    effect: pattern,
    scope: pattern,
    behaviour: z.enum(RULE_BEHAVIOURS),
  })
  .partial()
  .refine(
    (input) => Object.keys(input).length > 0,
    "Change at least one field.",
  );

import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";

/**
 * Escouade (#823, suite de la PR 821) : la boîte des validations ne porte en entier que le texte
 * d'une action d'un ordinateur qui attend encore sa décision.
 *
 * Depuis #804, la carte d'une action de l'ordinateur d'un collègue IA ou d'un dossier partagé de
 * l'ordinateur de l'agent (`ownApprovalTool`) reçoit ses textes en entier, arguments et cible
 * (`cardLimitsOf`, types.ts, lu par `publicApproval`, service.ts) : une commande, une frappe ou un
 * fichier de plusieurs centaines de kilo-octets. Cette route rend les cent dernières demandes (et
 * les attentes au-delà, cent au plus, #1692), et
 * l'écran la relit toutes les dix secondes (`approvalInboxOptions`, `app/src/lib/approvals.ts`) :
 * chaque demande déjà décidée renvoyait son texte entier à chaque lecture, alors que plus aucune
 * carte ne le montre (une carte décidée se replie sur sa réponse, `DecisionCard`).
 *
 * Une demande décidée, ou qui n'attend plus, reprend donc l'aperçu ordinaire (`CARD_LIMITS` :
 * 2 000 caractères par texte), comme sa carte avant #804. Le même prédicat que #1284 dit ce qui
 * attend : `pending`, sans décision. Rien ne change pour une demande en attente, ni pour une autre
 * action (le reçu d'un envoi reconnu relit ses arguments après la décision). L'aperçu est
 * idempotent sur ce qu'il a déjà masqué (#818) : le recouper ne démasque rien.
 */
export function seulesLesAttentesEntieres<
  Boite extends {
    requests: {
      status: string;
      decision: unknown;
      action: { toolRef: string; args: unknown; target: unknown };
    }[];
  },
>(boite: Boite): Boite {
  return {
    ...boite,
    requests: boite.requests.map((request) =>
      !ownApprovalTool(request.action.toolRef) ||
      (request.status === "pending" && request.decision === null)
        ? request
        : {
            ...request,
            action: {
              ...request.action,
              args: approvalPreview(request.action.args, 0, CARD_LIMITS),
              target: approvalPreview(request.action.target, 0, CARD_LIMITS),
            },
          },
    ),
  };
}

/** #1151 : l'accès de chaque destinataire, lu dans Docs avec le compte de la personne. */
export type AccesDocsDesDestinataires = (input: {
  actorId: string;
  documentIds: readonly string[];
  adresses: readonly string[];
  signal?: AbortSignal;
}) => Promise<
  ReadonlyMap<string, "confirme" | "aucun" | "inconnu"> | undefined
>;

export function createApprovalRoutes(
  service: ApprovalService,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  accesDocs?: AccesDocsDesDestinataires,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.onError(
    (error, context) =>
      // Escouade (#909, dixième lot) : un changement que le registre n'a pas pu inscrire n'a pas
      // été fait. 503 `audit.write_failed`, comme les autres routes, et plus 500.
      refusSansTrace(context, error) ??
      // A body that is not JSON is the caller's mistake, as the delivery routes answer it, not a
      // 500 carrying the parser's message.
      (error instanceof SyntaxError
        ? context.json(invalidRequest("Supply a valid request."), 400)
        : context.json(
            approvalErrorBody(error),
            error instanceof ApprovalNotFoundError
              ? 404
              : error instanceof ApprovalRefusedError ||
                  error instanceof z.ZodError
                ? 400
                : 500,
          )),
  );
  routes.get("/", async (context) =>
    context.json(
      seulesLesAttentesEntieres(await service.inbox(context.var.actor.id)),
    ),
  );
  /*
   * Escouade (#1845) : le résultat d'actions déjà validées, tant qu'une autre carte du même message
   * retient la reprise qui l'écrira dans le fil. La boîte ci-dessus ne rend jamais ce texte : elle sert
   * partout, hors de toute conversation. Ici, seul le texte que le fil recevra, à la personne qui a
   * répondu et tant que la conversation lui est ouverte (`createResultatsDuFil`, ./etat-des-appels.ts).
   */
  routes.get("/results", async (context) => {
    context.header("Cache-Control", "no-store");
    const { threadId, toolCallId } = resultsQuery.parse({
      threadId: context.req.query("threadId"),
      toolCallId: context.req.queries("toolCallId") ?? [],
    });
    return context.json({
      results: await service.results(
        context.var.actor.id,
        threadId,
        toolCallId,
      ),
    });
  });
  /*
   * #1151 : sur la carte d'un brouillon ou d'un envoi qui cite un document Docs de l'instance,
   * l'accès de chaque destinataire, lu à l'ouverture de la carte avec le compte Docs de la
   * personne : « confirme », « aucun » ou « inconnu ». Seulement sa propre carte ; rien n'est gardé.
   * Une carte sans document à vérifier, ou une instance sans Docs, rend une liste vide.
   */
  routes.get("/:id/acces-docs", async (context) => {
    context.header("Cache-Control", "no-store");
    const actorId = context.var.actor.id;
    const cible = await service.docsAVerifier(actorId, context.req.param("id"));
    if (!cible) return context.json({ destinataires: [], incomplet: false });
    // Sans adresse à comparer (une réponse Outlook), rien n'est lu chez Docs.
    const lu = cible.adresses.length
      ? await accesDocs?.({
          actorId,
          documentIds: cible.documentIds,
          adresses: cible.adresses,
          signal: context.req.raw.signal,
        })
      : undefined;
    return context.json({
      destinataires: cible.adresses.map((adresse) => ({
        adresse,
        acces: lu?.get(adresse) ?? "inconnu",
      })),
      incomplet: cible.incomplet,
    });
  });
  /*
   * Whether this conversation asks before every step: a task's, started from a check-in. The browser
   * asks before it sends a Bot's look at a page straight to the computer, since a look sent that way
   * carries no conversation for the gate to ask in. Answered by the rule the gate itself applies
   * (`asksEveryChange`), for the asker's own conversations only: anybody else's reads as no.
   */
  routes.get("/threads/:threadId", async (context) =>
    context.json({
      asksEveryStep:
        (await service.store.asksEveryChange?.(
          context.var.actor.id,
          context.req.param("threadId"),
        )) === true,
    }),
  );
  routes.post("/computer/:botId", async (context) => {
    try {
      return context.json({
        result: await service.frontendAction(
          context.var.actor.id,
          context.req.param("botId"),
          await context.req.json(),
          // Escouade (#155) : le run que l'app nomme, dont le serveur relit la chaîne.
          runNommeDe(context.req.header(RUN_HEADER)),
        ),
      });
    } catch (error) {
      if (error instanceof HeadlessToolSuspension)
        return context.json(
          {
            waiting: true,
            approvalId: error.waiting.requestId,
            reason: error.message,
          },
          202,
        );
      /*
       * Escouade (#946) : un refus de l'ordinateur (une règle d'action, la politique réseau, la
       * limite de l'espace de travail) répond comme par les routes directes de l'ordinateur : 403,
       * la raison et la règle (`computerRefusal`). Laissé à `onError`, il sortait en panne (500
       * `request.failed`), et la conversation le dessinait « Sans succès » au lieu de « Bloqué ».
       */
      const refusal = computerRefusal(error);
      if (refusal) return context.json(refusal, 403);
      throw error;
    }
  });
  routes.patch("/preferences", async (context) => {
    const input = z
      .strictObject({
        enabled: z.boolean().optional(),
        autoReview: z.boolean().optional(),
        hostCommands: hostCommands.optional(),
      })
      .parse(await context.req.json());
    if (!service.store.policy) {
      if (input.enabled === undefined)
        throw new ApprovalRefusedError("Choose whether to ask first.");
      await service.store.setEnabled(context.var.actor.id, input.enabled);
      return context.json({ enabled: input.enabled });
    }
    return context.json(
      await service.setPreferences(context.var.actor.id, input),
    );
  });
  routes.post("/rules", async (context) =>
    context.json(
      {
        rule: await service.createRule(
          context.var.actor.id,
          ruleInput.parse(await context.req.json()),
        ),
      },
      201,
    ),
  );
  /*
   * Escouade (#909, dixième lot) : une règle qui ne fait que se resserrer l'est même registre en
   * panne, et la réponse compte la ligne manquée (`notRecorded`), à côté de la règle.
   */
  routes.patch("/rules/:id", async (context) => {
    const { notRecorded, ...rule } = await service.updateRule(
      context.var.actor.id,
      context.req.param("id"),
      ruleChange.parse(await context.req.json()),
    );
    return context.json({ rule, ...(notRecorded ? { notRecorded } : {}) });
  });
  /** Team rules and settings. Members read them as locked rows in the inbox; only admins change them. */
  routes.patch("/team", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const input = z
      .strictObject({
        enforceAutoReview: z.boolean().optional(),
        customRulesEnabled: z.boolean().optional(),
        hostCommandsCap: hostCommands.optional(),
        // One or more kinds of action, each open, asked every time, or left to the person.
        actionKinds: z
          .partialRecord(z.enum(ACTION_KINDS), z.enum(ACTION_KIND_POLICIES))
          .optional(),
      })
      .parse(await context.req.json());
    return context.json(
      await service.setTeamSettings(context.var.actor.id, input),
    );
  });
  routes.post("/team/rules", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    return context.json(
      {
        rule: await service.createTeamRule(
          context.var.actor.id,
          ruleInput.parse(await context.req.json()),
        ),
      },
      201,
    );
  });
  routes.patch("/team/rules/:id", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const { notRecorded, ...rule } = await service.updateTeamRule(
      context.var.actor.id,
      context.req.param("id"),
      ruleChange.parse(await context.req.json()),
    );
    return context.json({ rule, ...(notRecorded ? { notRecorded } : {}) });
  });
  routes.delete("/team/rules/:id", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const fait = await service.revokeTeamRule(
      context.var.actor.id,
      context.req.param("id"),
    );
    return context.json({ revoked: true, ...fait });
  });
  routes.post("/questions/:id/respond", async (context) => {
    const input = z
      .strictObject({
        response: z.string().trim().min(1),
        /*
         * Sent from the open conversation, which runs the answer as its own next turn when that is
         * where it belongs, live and stoppable, rather than waiting on a turn run out of its sight.
         */
        inConversation: z.boolean().optional(),
        queueMessageId: z.uuid().optional(),
      })
      .parse(await context.req.json());
    /*
     * Escouade (#196) : la limite d'une réponse, que ni Vous attendent ni la conversation ne posent
     * à la saisie. Toujours un 400, refusé avant toute lecture ; la personne lit la limite, et non
     * « Rechargez la page », qui n'y changerait rien. `questions.ts` garde la même limite.
     */
    if (input.response.length > ANSWER_LIMIT)
      throw new ApprovalRefusedError(
        personError("approval.answer_too_long", { limit: ANSWER_LIMIT }),
      );
    return context.json(
      await service.answerQuestion(
        context.var.actor.id,
        context.req.param("id"),
        input.response,
        {
          inConversation: input.inConversation ?? false,
          ...(input.queueMessageId && { queueMessageId: input.queueMessageId }),
        },
      ),
    );
  });
  routes.post("/questions/:id/dismiss", async (context) =>
    context.json(
      await service.dismissQuestion(
        context.var.actor.id,
        context.req.param("id"),
      ),
    ),
  );
  routes.post("/:id/decision", async (context) => {
    const input = z
      .strictObject({
        decision: z.enum(APPROVAL_DECISIONS),
      })
      .parse(await context.req.json());
    const request = await service.decide(
      context.var.actor.id,
      context.req.param("id"),
      input.decision,
    );
    // Escouade (#909, onzième lot) : un refus compte ses lignes manquées (`notRecorded`).
    const { id, status, notRecorded } = request;
    return context.json({
      id,
      status,
      ...(notRecorded ? { notRecorded } : {}),
    });
  });
  /** Turn off one "Allow for this conversation": the next such call in it asks again. */
  routes.delete("/conversation-grants/:id", async (context) => {
    const fait = await service.revokeConversationGrant(
      context.var.actor.id,
      context.req.param("id"),
    );
    return context.json({ revoked: true, ...fait });
  });
  routes.delete("/rules/:id", async (context) => {
    const fait = await service.revoke(
      context.var.actor.id,
      context.req.param("id"),
    );
    return context.json({ revoked: true, ...fait });
  });
  return routes;
}
