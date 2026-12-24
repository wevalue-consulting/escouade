import type { AbstractAgent, MiddlewareFunction } from "@ag-ui/client";
import type { ComputerGuidance } from "@openbot/shared/bot-prompt";
import type { RemiseEntreDeuxPas } from "@openbot/toolkit/copilotkit/remise";
import { estUnRunDeLaPersonne } from "../apprentissage/livraison";
import type { AuditInitiator } from "../audit";
import type { AgentFetch, StallGuard } from "../channels/stall-guard";
import {
  type HandoffForRun,
  type HoldsTools,
  type LoadAgentsForActor,
  type LoadAppsForBot,
  type LoadAttachment,
  type LoadInstructions,
  type LoadPersonalSkills,
  type LoadToolsForBot,
  type MarkAttachmentsSent,
  onOpenBotRunner,
  type PickedModel,
  type ReactionsPourLesCollegues,
  type RecordToolLimitRefusal,
  type RuntimeModel,
  resolveRuntimeAgents,
  type SignRun,
  type ToolSelection,
} from "../copilot";
import type { LoadPersonalMemory } from "../memory/tools";
import { NameContextMiddleware } from "../people/name-context";
import { isProactiveInitiator } from "../proactive/initiator";
import type { ProductTelemetry } from "../telemetry/product";
import { isConsultationInitiator } from "./consultation";
import type { AgentActor } from "./profile-types";

export type AgentResolutionContext = {
  initiator?: AuditInitiator;
  depth?: number;
  /**
   * A subagent's run (agents/subagent.ts): the same Bot with no coordination at all, so it can
   * neither start a subagent of its own nor reach past itself to another Bot or a person.
   */
  subagent?: boolean;
  /**
   * Escouade (#82) : l'échéance du tour sans navigateur pour lequel le collègue IA est construit
   * (`createTurnRunner`). Un chef d'équipe arrête ses consultations au moins une minute avant.
   */
  echeance?: number;
  /**
   * Which runs on the Bots built may hold their tools. Absent means every run does. Set only for the
   * runtime's own map, which it also runs for itself (`isAskedRun` in copilot.ts).
   */
  holdsTools?: HoldsTools;
  /**
   * Escouade (#2195) : la requête ne demande que la liste des collègues IA (`/api/copilotkit/info`),
   * et ne lance rien. Ils sont construits sans lire ce qu'ils peuvent faire : outils, applications,
   * compétences et relais coûtent plusieurs lectures en base par collègue IA.
   */
  listeSeulement?: boolean;
};

export class CoworkerUnavailableError extends Error {}

export type ActorAgentResolver = {
  resolveAgentsForActor(
    actor: AgentActor,
    context?: AgentResolutionContext,
    /** Escouade (#2195) : ne construire que ce collègue IA. Invisible pour la personne, il est absent. */
    seulement?: string,
  ): Promise<Record<string, AbstractAgent>>;
  resolveAgentForActor(
    actor: AgentActor,
    agentId: string,
    context?: AgentResolutionContext,
  ): Promise<AbstractAgent>;
};

export type ActorAgentResolverDependencies = {
  productTelemetry?: Pick<ProductTelemetry, "middleware">;
  /** Les jetons de chaque exécution, par personne et par collègue IA (#69). Voir `consommation/`. */
  consommation?: (personneId: string, agentId: string) => MiddlewareFunction;
  loadNameForActor?: (actorId: string) => Promise<string | null>;
  loadAgents: LoadAgentsForActor;
  model: RuntimeModel;
  resolveModelApiKey: () => Promise<string | null>;
  stallGuard?: StallGuard;
  loadToolsForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => LoadToolsForBot;
  /** The apps each Bot holds, as they stand for whoever is asking. See `LoadAppsForBot`. */
  loadAppsForActor?: (actorId: string) => LoadAppsForBot;
  signRunForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
  ) => SignRun;
  computerGuidance?: ComputerGuidance;
  loadVendors?: (actorId: string) => Promise<readonly string[]>;
  selectionForActor?: (actorId: string) => ToolSelection;
  agentFetch?: AgentFetch;
  /**
   * What a Bot may reach past itself for, resolved for whoever is asking.
   *
   * Per actor for the same reason the tools are: which Bots may be reached is decided against the
   * roster that person can see, so a Bot must never be able to address one they cannot.
   */
  handoffForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
    /** Escouade (#82) : l'échéance du tour, quand il en a une. */
    echeance?: number,
    holdsTools?: HoldsTools,
  ) => HandoffForRun;
  loadInstructionsForActor?: (actorId: string) => LoadInstructions;
  loadAttachmentForActor?: (actorId: string) => LoadAttachment;
  markAttachmentsSentForActor?: (actorId: string) => MarkAttachmentsSent;
  loadPersonalMemoryForActor?: (actorId: string) => LoadPersonalMemory;
  /**
   * The model a person picked for the conversation a run answers in. Absent, the deployment's. Given
   * what started the run, so a run nobody is watching can think harder (`runModeOf`).
   */
  pickedModelForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => PickedModel;
  /** Writes the row for a run refused for sending more tools than its model accepts. */
  recordToolLimitRefusalForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => RecordToolLimitRefusal;
  /**
   * Escouade : les compétences apprises d'une personne (#61). Demandé seulement pour un run de cette
   * personne ({@link estUnRunDeLaPersonne}) : jamais un relais, une tâche programmée, un objectif, un
   * sous-agent ni un run du serveur.
   */
  loadPersonalSkillsForActor?: (actorId: string) => LoadPersonalSkills;
  /**
   * Escouade (#428) : les messages que la personne écrit pendant le tour, remis entre deux pas
   * (`channels/file-d-attente.ts`). Demandé pour tout run sauf un sous-agent et une consultation
   * ({@link recoitLesMessagesDuTour}) : la file ne rend que les messages de cette personne, dans le
   * fil de l'exécution.
   */
  remiseForActor?: (actorId: string) => RemiseEntreDeuxPas;
  /**
   * Escouade (#429) : où les collègues IA intégrés posent leurs réactions sur les messages de la
   * personne (`channels/reactions.ts`). Demandé pour les mêmes runs que {@link remiseForActor}
   * ({@link recoitLesMessagesDuTour}) : un sous-agent et un spécialiste consulté n'ont pas l'outil.
   * `surLeLanceur` : le run est celui de la personne ({@link estUnRunDeLaPersonne}), et une réaction
   * peut viser le message qui l'a lancé ; sinon, seulement un message remis pendant le tour.
   */
  reactionsForActor?: (
    actorId: string,
    options: { surLeLanceur: boolean },
  ) => ReactionsPourLesCollegues;
};

/**
 * Escouade (#428, spec 14 §2) : un run qui reçoit, entre deux pas, ce que la personne écrit pendant
 * le tour. Tout run du collègue IA de la conversation : un tour de l'onglet, une tâche programmée, la
 * reprise après une validation, un relais qui revient, une réponse à une question. Jamais un
 * sous-agent ni un spécialiste consulté : le message va au collègue IA de la conversation, qui a
 * lancé l'un ou l'autre et le lira à son pas suivant.
 */
export function recoitLesMessagesDuTour(
  context?: AgentResolutionContext,
): boolean {
  if (context?.subagent) return false;
  return !isConsultationInitiator(context?.initiator);
}

/**
 * Resolves the coworkers available to one OpenBot actor.
 *
 * Every surface enters through this boundary so it shares the same visibility, grants, assertions,
 * skill selection, and endpoint dial policy for a person.
 */
export function createActorAgentResolver(
  deps: ActorAgentResolverDependencies,
): ActorAgentResolver {
  const resolveRegisteredAgents = (
    actor: AgentActor,
    registered: Awaited<ReturnType<LoadAgentsForActor>>,
    /**
     * Build only this Bot, when the caller already knows which one it wants.
     *
     * The roster is still read in full, so a Bot this person cannot see is still absent. The others
     * are simply neither built nor asked what they hold, which is a query per Bot a headless turn
     * or a Slack thread has no use for.
     */
    onlyAgentId?: string,
    context?: AgentResolutionContext,
  ) => {
    /*
     * A CHECK-IN RUNS EVERY BOT ON OPENBOT'S OWN RUNNER, and offers it everything it may read.
     *
     * A Bot on another framework is built as OpenBot would build it (`onOpenBotRunner`), so its own
     * endpoint, and any tool that endpoint holds out of OpenBot's sight, is never called while nobody
     * is watching. And its tools are not narrowed by skill: narrowing picks tools from the latest
     * message, which for a check-in is OpenBot's own instruction, and its reads are already only what
     * the person connected (`proactive/scope.ts`), so a narrowing could only drop an app.
     */
    const { loadVendors } = deps;
    const agit = context?.listeSeulement !== true;
    const checkIn = isProactiveInitiator(context?.initiator);
    const runnable = checkIn ? registered.map(onOpenBotRunner) : registered;
    const loadAttachment = deps.loadAttachmentForActor?.(actor.id);
    // #1303. Un sous-agent peut hériter de l'initiateur « personne ».
    // Il garde la lecture des pièces, sans qualifier une demande de sa propre initiative.
    const reader =
      context?.subagent && loadAttachment?.firstTranscript
        ? Object.assign(
            (id: string, threadId: string) => loadAttachment(id, threadId),
            {
              reader: loadAttachment.reader,
              weights: loadAttachment.weights,
            },
          )
        : loadAttachment;
    return resolveRuntimeAgents(
      () => Promise.resolve(runnable),
      deps.model,
      deps.resolveModelApiKey,
      deps.stallGuard,
      agit ? deps.loadToolsForActor?.(actor.id, context?.initiator) : undefined,
      deps.signRunForActor?.(actor.id, context?.initiator, context?.depth),
      deps.computerGuidance,
      loadVendors && agit ? () => loadVendors(actor.id) : undefined,
      checkIn || !agit ? undefined : deps.selectionForActor?.(actor.id),
      deps.agentFetch,
      context?.subagent || !agit
        ? undefined
        : deps.handoffForActor?.(
            actor.id,
            context?.initiator,
            context?.depth,
            context?.echeance,
            context?.holdsTools,
          ),
      onlyAgentId,
      agit ? deps.loadInstructionsForActor?.(actor.id) : undefined,
      context?.initiator,
      reader,
      deps.markAttachmentsSentForActor?.(actor.id),
      deps.loadPersonalMemoryForActor?.(actor.id),
      deps.recordToolLimitRefusalForActor?.(actor.id, context?.initiator),
      context?.holdsTools,
      deps.pickedModelForActor?.(actor.id, context?.initiator),
      agit ? deps.loadAppsForActor?.(actor.id) : undefined,
      agit && estUnRunDeLaPersonne(context)
        ? deps.loadPersonalSkillsForActor?.(actor.id)
        : undefined,
      recoitLesMessagesDuTour(context)
        ? deps.remiseForActor?.(actor.id)
        : undefined,
      recoitLesMessagesDuTour(context)
        ? deps.reactionsForActor?.(actor.id, {
            surLeLanceur: estUnRunDeLaPersonne(context),
          })
        : undefined,
    ).then((agents) => {
      const loadName = deps.loadNameForActor;
      if (loadName) {
        for (const registeredAgent of runnable) {
          if (registeredAgent.type !== "built_in") continue;
          agents[registeredAgent.id]?.use(
            new NameContextMiddleware(() => loadName(actor.id)),
          );
        }
      }
      if (deps.productTelemetry)
        for (const agent of Object.values(agents)) {
          agent.use(deps.productTelemetry.middleware(actor.id));
        }
      if (deps.consommation)
        for (const [agentId, agent] of Object.entries(agents))
          agent.use(deps.consommation(actor.id, agentId));
      return agents;
    });
  };

  const resolveAgentsForActor = async (
    actor: AgentActor,
    context?: AgentResolutionContext,
    seulement?: string,
  ) =>
    resolveRegisteredAgents(
      actor,
      await deps.loadAgents(actor),
      seulement,
      context,
    );

  return {
    resolveAgentsForActor,
    async resolveAgentForActor(actor, agentId, context) {
      const registered = await deps.loadAgents(actor);
      if (!registered.some((agent) => agent.id === agentId)) {
        throw new CoworkerUnavailableError(
          `Coworker ${agentId} is unavailable to this user.`,
        );
      }

      const agents = await resolveRegisteredAgents(
        actor,
        registered,
        agentId,
        context,
      );
      const agent = Object.hasOwn(agents, agentId)
        ? agents[agentId]
        : undefined;
      if (!agent) {
        throw new CoworkerUnavailableError(
          `Coworker ${agentId} is unavailable to this user.`,
        );
      }
      return agent;
    },
  };
}
