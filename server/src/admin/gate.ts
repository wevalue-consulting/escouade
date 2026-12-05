/**
 * The HTTP half of the capability switches, and the model allowlist.
 *
 * Mounted once in app.ts as `app.use("/api/*", createEnterpriseGate(requireUser))`. A request that
 * matches none of the routes below passes straight through without a session lookup. One that
 * matches is authenticated by the same `requireUser` the route itself uses, checked, and refused with
 * a 403 carrying a sentence the person can act on. The route then runs its own guard as before.
 *
 * Fail closed: a capability that cannot be read refuses (503). Where the enterprise controls were
 * never installed (a unit test, a script) the gate passes everything, which is the product as it was.
 */
import { eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { recordAuditEvent } from "../audit";
import type { AppVariables } from "../auth/guards";
import { poursuitUnTour, refusDeConsommation } from "../consommation/budget";
import { isDecisionTool } from "@openbot/shared/decision-tools";
import {
  CHAINE_PROP,
  chaineDesProps,
  chaineDuRunPrecedent,
  garderLaChaineDuRun,
  lecteurDeReprise,
  ouvrirChaine,
  propsAvecChaine,
  REPRISE_PROP,
  type RunDuNavigateur,
  SOUS_FIL_PROP,
  sansChaine,
} from "../agents/chaine";
import { agents } from "../db/schema";
import { type Capability, capabilityRefusal } from "./capabilities";
import { builtInModelFor, enterpriseControls } from "./controls";

type Ctx = Context<{ Variables: AppVariables }>;

type Rule = {
  method: string | string[];
  path: RegExp;
  /** The capabilities this request needs, possibly depending on its body. */
  needs: (context: Ctx) => Promise<Capability[]>;
};

async function body(context: Ctx): Promise<Record<string, unknown>> {
  try {
    const parsed = await context.req.raw.clone().json();
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const COPILOT_BASE = "/api/copilotkit";

/**
 * A run or connect of a Bot through the CopilotKit runtime, matched the way the runtime matches it.
 *
 * The runtime does not anchor its routes: its router (`fetch-router` `matchSegments`) takes any path
 * under its base whose LAST segments are `agent/<id>/run`, `agent/<id>/connect` or `agent/<id>/suggest`
 * (a suggestion runs the Bot's model on whatever messages the caller sends). So
 * `/api/copilotkit/x/agent/<id>/run` runs the Bot exactly as `/api/copilotkit/agent/<id>/run` does,
 * and an anchored pattern here would let the first one through ungoverned.
 */
export function runtimeRun(
  path: string,
): { agentId: string; action: "run" | "connect" | "suggest" } | null {
  if (path !== COPILOT_BASE && !path.startsWith(`${COPILOT_BASE}/`))
    return null;
  const segments = path.split("/").filter(Boolean);
  const count = segments.length;
  const action = segments[count - 1];
  if (count < 3 || segments[count - 3] !== "agent") return null;
  if (action !== "run" && action !== "connect" && action !== "suggest")
    return null;
  try {
    return { agentId: decodeURIComponent(segments[count - 2] ?? ""), action };
  } catch {
    return null;
  }
}

const RUNTIME_RUN: Rule = {
  method: "POST",
  path: /$^/,
  needs: async () => ["useBots"],
};

export const GATED_ROUTES: Rule[] = [
  {
    method: ["POST", "PATCH"],
    path: /^\/api\/agents(\/[^/]+)?$/,
    needs: async (context) =>
      String((await body(context)).visibility ?? "").trim() === "public"
        ? ["useBots", "teamBots"]
        : ["useBots"],
  },
  {
    method: "POST",
    path: /^\/api\/agents\/[^/]+\/duplicate$/,
    needs: async () => ["useBots"],
  },
  // Picking the model a Bot answers on is part of using Bots.
  {
    method: "PUT",
    path: /^\/api\/channels\/[^/]+\/model$/,
    needs: async () => ["useBots"],
  },
  {
    method: "POST",
    path: /^\/api\/host-access\/grants$/,
    needs: async () => ["localComputer"],
  },
  {
    method: "POST",
    path: /^\/api\/delivery\/(slack|teams)(\/.*)?$/,
    needs: async () => ["slackTeams"],
  },
  {
    method: ["POST", "PUT", "PATCH"],
    path: /^\/api\/approvals\/(preferences|rules)(\/.*)?$/,
    needs: async () => ["customRules"],
  },
  {
    method: "POST",
    path: /^\/api\/approvals\/[^/]+\/decision$/,
    needs: async (context) =>
      (await body(context)).decision === "allow_always" ? ["customRules"] : [],
  },
  {
    method: ["POST", "PUT", "PATCH"],
    path: /^\/api\/passwords(\/.*)?$/,
    needs: async () => ["passwordManager"],
  },
  {
    method: "POST",
    path: /^\/api\/computers\/[^/]+\/(control|human)\/(secret|sign-in)$/,
    needs: async () => ["passwordManager"],
  },
];

function matches(rule: Rule, method: string, path: string) {
  const methods = Array.isArray(rule.method) ? rule.method : [rule.method];
  return methods.includes(method) && rule.path.test(path);
}

/**
 * Escouade (#83) : la chaîne d'un run lancé depuis le navigateur, posée dans ses `forwardedProps`.
 *
 * Par {@link ouvrirChaine}, la fonction que la porte des tours sans navigateur appelle aussi. Une
 * chaîne envoyée par le navigateur est retirée sans être lue. Le run garde la chaîne d'une demande
 * de validation seulement quand il la reprend : celle que le navigateur nomme (`REPRISE_PROP`), ou
 * la carte à laquelle ses derniers messages répondent. Le lecteur vérifie que la demande est à
 * cette personne et dans cette conversation (`approvals/chaine-reprise.ts`).
 *
 * Escouade (#155) : un run sans nouveau message de la personne (son dernier message n'est pas
 * `role: "user"`) continue la demande, par exemple après un outil que le navigateur a exécuté. Il
 * reprend la chaîne du dernier run gardé pour cette personne, cette conversation et ce collègue IA.
 * Un message de la personne ouvre toujours une chaîne neuve.
 *
 * Rend le run à garder (`garderLeRun`), une fois que le runtime l'a admis.
 */
export async function poserLaChaine(
  context: Ctx,
  personneId: string | undefined,
  agentId: string,
): Promise<(RunDuNavigateur & { chaine: string }) | undefined> {
  const raw = context.req.raw;
  let corps: unknown;
  try {
    corps = await raw.clone().json();
  } catch {
    // Pas du JSON : le runtime refusera ce run de lui-même.
    return undefined;
  }
  if (!corps || typeof corps !== "object" || Array.isArray(corps))
    return undefined;
  const requete = corps as Record<string, unknown>;
  const threadId =
    typeof requete.threadId === "string" ? requete.threadId : undefined;
  const reprise = repriseDemandee(requete);
  const lire = lecteurDeReprise();
  let portee: string | undefined;
  if (lire && personneId && threadId && reprise) {
    try {
      portee = await lire({ personneId, threadId, reprise });
    } catch (error) {
      // Une reprise illisible ouvre une chaîne : le run n'en est pas refusé.
      console.error(
        JSON.stringify({
          type: "chaine-reprise-illisible",
          error: String(error),
        }),
      );
    }
  }
  if (
    !portee &&
    personneId &&
    threadId &&
    agentId &&
    continueLaDemande(requete)
  )
    portee = await chaineDuRunPrecedent({ personneId, threadId, agentId });
  const chaine = ouvrirChaine(portee);
  const forwardedProps = propsAvecChaine(
    sansChaine(requete.forwardedProps),
    chaine,
  );
  remplacerLeCorps(context, { ...requete, forwardedProps });
  const runId = typeof requete.runId === "string" ? requete.runId : undefined;
  return personneId && threadId && runId && agentId
    ? { personneId, threadId, runId, agentId, chaine }
    : undefined;
}

/**
 * Escouade (#155) : garder la chaîne d'un run une fois que le runtime l'a admis (une réponse qui
 * n'est pas une erreur). Les actions d'ordinateur que le navigateur exécute pendant le run la
 * relisent là (`agents/chaine-des-runs.ts`), puisqu'elles ne passent pas par le runtime. Un run
 * refusé (collègue inconnu, interdit, hors budget) n'écrit rien.
 */
async function garderLeRun(
  context: Ctx,
  run: (RunDuNavigateur & { chaine: string }) | undefined,
): Promise<void> {
  if (run && context.res.status < 400) await garderLaChaineDuRun(run);
}

/** Un run dont le dernier message n'est pas de la personne : il continue la demande en cours. */
function continueLaDemande(requete: Record<string, unknown>): boolean {
  const messages = Array.isArray(requete.messages) ? requete.messages : [];
  const dernier = messages.at(-1) as { role?: unknown } | undefined;
  return dernier !== undefined && dernier.role !== "user";
}

/**
 * Escouade (#83) : une suggestion ne tient aucun outil et n'écrit rien au registre, mais la règle
 * reste la même : une chaîne écrite par le navigateur n'est jamais lue. Elle est retirée, avec un
 * lien de sous-agent (#202).
 */
export async function retirerLaChaine(context: Ctx): Promise<void> {
  let corps: unknown;
  try {
    corps = await context.req.raw.clone().json();
  } catch {
    return;
  }
  if (!corps || typeof corps !== "object" || Array.isArray(corps)) return;
  const requete = corps as Record<string, unknown>;
  const props = requete.forwardedProps;
  if (
    !props ||
    typeof props !== "object" ||
    Array.isArray(props) ||
    (!Object.hasOwn(props, CHAINE_PROP) &&
      !Object.hasOwn(props, REPRISE_PROP) &&
      !Object.hasOwn(props, SOUS_FIL_PROP))
  )
    return;
  remplacerLeCorps(context, { ...requete, forwardedProps: sansChaine(props) });
}

/** La requête du run avec ce corps, que le runtime lit ensuite (`c.req.raw`). */
function remplacerLeCorps(context: Ctx, corps: Record<string, unknown>): void {
  const raw = context.req.raw;
  const headers = new Headers(raw.headers);
  headers.delete("content-length");
  context.req.raw = new Request(raw.url, {
    method: raw.method,
    headers,
    body: JSON.stringify(corps),
    signal: raw.signal,
  });
}

/**
 * La demande que ce run dit reprendre : celle que le navigateur nomme, sinon la carte de décision à
 * laquelle répondent les derniers messages du run, quand rien n'a été dit depuis.
 */
function repriseDemandee(requete: Record<string, unknown>): string | undefined {
  const props = requete.forwardedProps;
  const nommee =
    props && typeof props === "object" && !Array.isArray(props)
      ? (props as Record<string, unknown>)[REPRISE_PROP]
      : undefined;
  if (typeof nommee === "string" && nommee) return nommee;
  const messages = Array.isArray(requete.messages) ? requete.messages : [];
  const dernier = messages.at(-1) as
    | { role?: unknown; toolCallId?: unknown }
    | undefined;
  if (dernier?.role !== "tool" || typeof dernier.toolCallId !== "string")
    return undefined;
  const appel = dernier.toolCallId;
  const pourUneCarte = messages.some(
    (message) =>
      (message as { role?: unknown }).role === "assistant" &&
      Array.isArray((message as { toolCalls?: unknown }).toolCalls) &&
      (
        message as {
          toolCalls: { id?: unknown; function?: { name?: unknown } }[];
        }
      ).toolCalls.some(
        (call) =>
          call.id === appel &&
          typeof call.function?.name === "string" &&
          isDecisionTool(call.function.name),
      ),
  );
  return pourUneCarte ? appel : undefined;
}

/** The serving model a run's stream names, if it names one: `"model":"..."` in any event. */
const MODEL_IN_STREAM = /"model"\s*:\s*"([^"]{1,200})"/;

export function createEnterpriseGate(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    const controls = enterpriseControls();
    /*
     * Both spellings of the path. Hono routes on the DECODED path (`c.req.path`), so
     * `/api/%61gents/<id>` reaches the agents route; a rule tested only against the raw URL would
     * never see it. The runtime, behind its own sub-app, reads the raw URL. A rule that matches
     * either one applies.
     */
    const raw = new URL(context.req.url).pathname;
    const paths = [...new Set([context.req.path, raw])];
    const path = paths[0] ?? raw;
    const method = context.req.method;
    const run =
      method === "POST"
        ? paths.map(runtimeRun).find((found) => found !== null)
        : undefined;
    const rule = controls
      ? run
        ? RUNTIME_RUN
        : GATED_ROUTES.find((candidate) =>
            paths.some((candidatePath) =>
              matches(candidate, method, candidatePath),
            ),
          )
      : undefined;
    if (!controls || !rule) {
      /*
       * Escouade (#83) : sans contrôles d'entreprise, la porte laisse passer le run, mais pose quand
       * même sa chaîne. La personne n'est lue que pour vérifier une reprise ; non identifiée, le
       * runtime refusera le run de lui-même, et la chaîne posée reste neuve.
       */
      if (run?.action === "run") {
        let personneId: string | undefined;
        await requireUser(context, async () => {
          personneId = context.var.actor?.id;
        });
        const aGarder = await poserLaChaine(context, personneId, run.agentId);
        await next();
        await garderLeRun(context, aGarder);
        return;
      }
      if (run?.action === "suggest") await retirerLaChaine(context);
      return next();
    }

    let refused: Response | undefined;
    const authenticated = await requireUser(context, async () => {
      let needed: Capability[];
      try {
        needed = await rule.needs(context);
        for (const capability of needed) {
          if (
            !(await controls.capabilityFor(context.var.actor.id, capability))
          ) {
            refused = context.json(
              { error: capabilityRefusal(capability), capability },
              403,
            );
            return;
          }
        }
        // The token budget, by the same function headless turns meet (consommation/budget.ts, #69).
        // A run that carries on a turn already admitted is not cut.
        if (run?.action === "run") {
          const overBudget = await refusDeConsommation({
            personneId: context.var.actor.id,
            agentId: run.agentId,
            enCours: poursuitUnTour(await body(context)),
          });
          if (overBudget) {
            refused = context.json({ error: overBudget }, 403);
            return;
          }
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "capability-check-failed",
            path,
            error: String(error),
          }),
        );
        refused = context.json(
          {
            error:
              "This deployment's enterprise controls could not be checked, so nothing was done.",
          },
          503,
        );
      }
    });
    // requireUser answered on its own: not signed in, or no role.
    if (authenticated instanceof Response) return authenticated;
    if (refused) return refused;

    // Escouade (#83) : la chaîne du run, une fois la personne admise.
    let aGarder: Awaited<ReturnType<typeof poserLaChaine>>;
    if (run?.action === "run")
      aGarder = await poserLaChaine(context, context.var.actor.id, run.agentId);
    else if (run?.action === "suggest") await retirerLaChaine(context);
    // Escouade (#155) : gardée seulement pour un run que le runtime a admis.
    const suivant = async () => {
      await next();
      await garderLeRun(context, aGarder);
    };
    // A suggestion runs the model as a run does, so the allowlist governs it the same way.
    if ((run?.action === "run" || run?.action === "suggest") && run.agentId)
      return governRun(context, suivant, run.agentId);
    return suivant();
  };
}

/**
 * The model allowlist, and one usage row per run with the model that served it.
 *
 * A built-in Bot runs on the deployment's configured model, so it is known before the run and a model
 * off the list refuses the run outright. A remote Bot chooses its own model; the stream is read as it
 * passes and the first model it names is recorded (`observed`), or `unknown` when it names none.
 */
async function governRun(
  context: Ctx,
  next: () => Promise<void>,
  agentId: string,
): Promise<Response | undefined> {
  const controls = enterpriseControls();
  if (!controls) {
    await next();
    return undefined;
  }
  const request = await body(context);
  const threadId =
    typeof request.threadId === "string" ? request.threadId : null;
  const runId = typeof request.runId === "string" ? request.runId : null;
  /*
   * Escouade (#155) : la chaîne que la porte vient de poser sur ce run (le corps relu est celui
   * qu'elle a remplacé). Un refus écrit après le flux est hors de toute portée : il la nomme.
   */
  const chaine = chaineDesProps(request.forwardedProps);
  const dansLaChaineDuRun = chaine ? { chaine } : {};
  const actor = context.var.actor;

  let builtIn = false;
  try {
    const [row] = await controls.deps.database
      .select({ type: agents.type })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);
    builtIn = row?.type === "built_in";
  } catch {
    builtIn = false;
  }
  const allowlist = controls.snapshot()?.settings.modelAllowlist;
  const isAllowed = (model: string) =>
    !allowlist?.enabled || allowlist.models.includes(model);
  // A built-in Bot answers on the person's pick for this conversation, when there is one.
  const configured = builtIn
    ? await builtInModelFor(controls.deps, actor.id, threadId)
    : undefined;

  const record = (
    model: string,
    source: "configured" | "observed" | "unknown",
    allowed: boolean,
  ) =>
    controls.store
      .recordModelUsage({
        userId: actor.id,
        agentId,
        threadId,
        runId,
        model,
        source,
        allowed,
      })
      .catch((error) =>
        console.error(
          JSON.stringify({
            type: "model-usage-write-failed",
            error: String(error),
          }),
        ),
      );

  if (configured && !isAllowed(configured)) {
    await record(configured, "configured", false);
    await recordAuditEvent(controls.deps.auditStore, {
      eventType: "model.refused",
      targetType: "agent",
      targetId: agentId,
      actorUserId: actor.id,
      payload: {
        model: configured,
        source: "configured",
        ...dansLaChaineDuRun,
      },
    }).catch(() => undefined);
    return context.json(
      {
        error: `This Bot uses ${configured}, which isn't an allowed model. Ask an admin to allow it.`,
      },
      403,
    );
  }

  await next();

  const response = context.res;
  if (!response.body || configured) {
    if (configured) await record(configured, "configured", true);
    return undefined;
  }

  // A remote Bot: read the model its stream names, without holding the stream back.
  const decoder = new TextDecoder();
  let seen = "";
  let found: string | undefined;
  const tap = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (!found) {
        seen = (seen + decoder.decode(chunk, { stream: true })).slice(-8_192);
        found = MODEL_IN_STREAM.exec(seen)?.[1];
      }
      controller.enqueue(chunk);
    },
    flush() {
      const model = found ?? `remote:${agentId}`;
      const allowed = found ? isAllowed(found) : !allowlist?.enabled;
      void record(model, found ? "observed" : "unknown", allowed);
      if (!allowed) {
        void recordAuditEvent(controls.deps.auditStore, {
          eventType: "model.refused",
          targetType: "agent",
          targetId: agentId,
          actorUserId: actor.id,
          payload: {
            model,
            source: found ? "observed" : "unknown",
            note: "A remote Bot chooses its own model; this run was recorded against the allowlist after it streamed.",
            ...dansLaChaineDuRun,
          },
        }).catch(() => undefined);
      }
    },
  });
  context.res = new Response(response.body.pipeThrough(tap), response);
  return undefined;
}
