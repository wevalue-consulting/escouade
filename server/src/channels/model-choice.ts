/**
 * The model and thinking effort a person picked for one conversation, kept on the server and read
 * when a run starts.
 *
 * WHY THE SERVER HOLDS IT. A run is the server's own decision about which model to pay for, so the
 * browser never names the model on the run itself: it saves a pick here, through a route that checks
 * the switch, the conversation and the catalogue, and every later run of that conversation reads it
 * back by its thread. A pick therefore follows the person to another browser, applies to runs the
 * browser does not start, and cannot be forged on the wire.
 *
 * Per person, on the row that already maps a person and a conversation to their thread
 * (`channel_threads`), so a run finds its pick by the thread it is answering in.
 *
 * What may be picked is the catalogue's to say: every model the credential lists for one person on
 * their own machine, the models an admin allowed in a team (`model-catalogue.ts`). A saved pick the
 * catalogue no longer offers (an admin withdrew it, the provider retired it, the deployment moved to
 * another provider) is not used: the run takes the default, which is also what the picker then
 * shows, and the pick is kept for when it is offered again. An effort is only ever sent to a model
 * that takes it.
 */
import {
  invalidRequest,
  type PersonError,
  personError,
} from "@openbot/shared/person-messages";
import { and, eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { RuntimeModel } from "../copilot";
import type { Database } from "../db/client";
import { channelThreads } from "../db/schema";
import type { ModelCatalogueReader, RunChoice } from "../model-catalogue";

/**
 * A refused pick. Escouade (#196) : it carries a code of the catalogue (`shared/person-messages.ts`),
 * and its message is that code's English sentence, the same as before.
 */
export class ModelChoiceError extends Error {
  readonly body: PersonError;
  constructor(
    code:
      | "conversation.not_found"
      | "conversation.model_choice_off"
      | "conversation.model_unavailable"
      | "conversation.effort_unavailable",
    readonly status: 400 | 403 | 404,
  ) {
    const body = personError(code);
    super(body.error);
    this.body = body;
    this.name = "ModelChoiceError";
  }
}

/** One person's pick for one conversation, as the routes answer it. Null: the default. */
export type ConversationModel = { model: string | null; effort: string | null };

type Saved = {
  provider: string;
  model?: string | null;
  effort?: string | null;
} | null;

export function createModelChoices(deps: {
  database: Database;
  model: RuntimeModel;
  catalogue: ModelCatalogueReader;
  /** Injected so a test can flip it; the deployment reads the admin switch. */
  enabled?: () => boolean;
}) {
  const { database, model, catalogue } = deps;
  /*
   * Always, now that what may be picked is the catalogue's to say: everything for one person on
   * their own machine, what an admin allowed in a team. A pick of anything else is refused below.
   */
  const enabled = deps.enabled ?? (() => true);

  /** The saved pick, when it was made under this deployment's provider and picking is on. */
  const applicable = (saved: Saved | undefined) =>
    enabled() && saved && saved.provider === model.provider ? saved : null;

  /** What the pick means today: a model still offered, and an effort that model still takes. */
  async function shown(saved: Saved | undefined): Promise<ConversationModel> {
    const pick = applicable(saved);
    if (!pick) return { model: null, effort: null };
    const choice = await catalogue.choose(pick);
    const read = await catalogue.read();
    return {
      model:
        pick.model &&
        choice.model === pick.model &&
        choice.model !== read.default
          ? choice.model
          : null,
      effort: choice.effort ?? null,
    };
  }

  // #1074 : la lecture du catalogue précède la transaction du premier message.
  async function prepare(picked: ConversationModel) {
    if (!enabled())
      throw new ModelChoiceError("conversation.model_choice_off", 403);
    const current = await catalogue.read();
    const nextModel =
      picked.model === null || picked.model === current.default
        ? null
        : picked.model;
    if (nextModel !== null && !(await catalogue.allows(nextModel)))
      throw new ModelChoiceError("conversation.model_unavailable", 400);
    const efforts = await catalogue.effortsFor(nextModel ?? current.default);
    if (picked.effort !== null && !efforts.includes(picked.effort))
      throw new ModelChoiceError("conversation.effort_unavailable", 400);
    const next: ConversationModel = {
      model: nextModel,
      effort: picked.effort,
    };
    const save = async (
      connection: Pick<Database, "update">,
      actorId: string,
      channelId: string,
    ) => {
      const updated = await connection
        .update(channelThreads)
        .set({
          modelSelection:
            next.model === null && next.effort === null
              ? null
              : { provider: model.provider, ...next },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(channelThreads.userId, actorId),
            eq(channelThreads.channelId, channelId),
          ),
        )
        .returning({ channelId: channelThreads.channelId });
      if (updated.length === 0)
        throw new ModelChoiceError("conversation.not_found", 404);
    };
    return { next, save };
  }

  return {
    prepare,
    /**
     * What one person's conversation runs on, as they picked it: their model and effort when they
     * can be used, null for each that falls back to the default. Null too while picking is off.
     */
    async read(actorId: string, channelId: string): Promise<ConversationModel> {
      const [row] = await database
        .select({ saved: channelThreads.modelSelection })
        .from(channelThreads)
        .where(
          and(
            eq(channelThreads.userId, actorId),
            eq(channelThreads.channelId, channelId),
          ),
        )
        .limit(1);
      if (!row) throw new ModelChoiceError("conversation.not_found", 404);
      return shown(row.saved);
    },

    /**
     * Save a pick, or forget it with nulls. Refused while picking is off, for a model not offered,
     * and for an effort the model does not take.
     */
    async save(
      actorId: string,
      channelId: string,
      picked: ConversationModel,
    ): Promise<ConversationModel> {
      const prepared = await prepare(picked);
      await prepared.save(database, actorId, channelId);
      return prepared.next;
    },

    /**
     * The model and effort a run in this thread uses: the person's pick when it can be used,
     * otherwise the default, which is the middle of the provider's current line. Bound to the
     * person running it: the thread is theirs, so another person's pick is never read.
     */
    async forRun(
      actorId: string,
      threadId: string,
      /**
       * A run nobody is watching (`runModeOf`): with no effort picked, it thinks at `high` where the
       * model takes it, since early stops are more frequent at `low` and `medium`. Escouade (#1837) : jamais
       * pour les niveaux de Mistral, qui ne partent que si la personne en choisit un (`choose`).
       */
      options: { unattended?: boolean } = {},
    ): Promise<RunChoice> {
      const [row] = enabled()
        ? await database
            .select({ saved: channelThreads.modelSelection })
            .from(channelThreads)
            .where(
              and(
                eq(channelThreads.userId, actorId),
                eq(channelThreads.threadId, threadId),
              ),
            )
            .limit(1)
        : [];
      return catalogue.choose(
        applicable(row?.saved),
        options.unattended ? "high" : undefined,
      );
    },
  };
}

export type ModelChoices = ReturnType<typeof createModelChoices>;

/**
 * `GET` and `PUT /api/channels/:channelId/model`: one person's pick for one conversation.
 *
 * Answers `{ model, effort }`, null meaning the default for each. A conversation the person is not
 * in has no mapping row for them, so it is a 404 like any conversation they cannot see.
 */
export function createModelChoiceRoutes(
  choices: ModelChoices,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.onError((error, context) => {
    if (error instanceof ModelChoiceError)
      return context.json(error.body, error.status);
    console.error(
      JSON.stringify({ type: "model-choice-route-error", error: error.name }),
    );
    return context.json(personError("conversation.model_save_failed"), 500);
  });

  routes.get("/:channelId/model", async (context) =>
    context.json(
      await choices.read(context.var.actor.id, context.req.param("channelId")),
    ),
  );

  routes.put("/:channelId/model", async (context) => {
    const body = (await context.req.json().catch(() => null)) as {
      model?: unknown;
      effort?: unknown;
    } | null;
    const picked = body?.model;
    const effort = body?.effort ?? null;
    if (picked !== null && (typeof picked !== "string" || !picked.trim()))
      return context.json(
        invalidRequest("Send a model id, or null for the default."),
        400,
      );
    if (effort !== null && (typeof effort !== "string" || !effort.trim()))
      return context.json(
        invalidRequest("Send an effort, or null for the model's own."),
        400,
      );
    return context.json(
      await choices.save(context.var.actor.id, context.req.param("channelId"), {
        model: picked === null ? null : picked.trim(),
        effort: effort === null ? null : effort.trim().toLowerCase(),
      }),
    );
  });

  return routes;
}
