import type { Message, RunAgentInput } from "@ag-ui/client";
import { type AbstractAgent, HttpAgent } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { CopilotRuntime, resolveModel } from "@copilotkit/runtime/v2";
import { createCopilotHonoHandler } from "@copilotkit/runtime/v2/hono";
import {
  type ComputerGuidance,
  frameworkGuidance,
  modelGuidance,
  promptSection,
  ROLE_SCOPE_GUIDANCE,
  type RunMode,
  runModeGuidance,
  todayGuidance,
  workingGuidance,
} from "@openbot/shared/bot-prompt";
import { chaineDesProps } from "@openbot/shared/chaine";
import { apiAddress } from "@openbot/shared/model-address";
import {
  defaultModelFor,
  requiresResponsesApi,
} from "@openbot/shared/model-providers";
import { MODEL_TOOL_LIMIT } from "@openbot/shared/model-tool-limit";
import { runTimeZone } from "@openbot/shared/person-time-zone";
import {
  DEFAULT_PRODUCT_NAME,
  productName,
} from "@openbot/shared/product-name";
import { checklistNotice } from "@openbot/shared/run-notices";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import {
  BuiltInAgentWithSaneHistory,
  CloningRemoteAgent,
  RUNTIME_STATE_TOOLS,
  RunBuiltAgent,
  UnavailableAgent,
} from "@openbot/toolkit/copilotkit/agents";
import { firingChecklist } from "@openbot/toolkit/copilotkit/firing-checklist";
import { UNATTENDED_STEPS } from "@openbot/toolkit/copilotkit/last-step";
import {
  type HistoriquePret,
  lanceAvecLesPieces,
} from "@openbot/toolkit/copilotkit/pieces-ecartees";
import type { ReactionsDuCollegue } from "@openbot/toolkit/copilotkit/reactions";
import type { RemiseEntreDeuxPas } from "@openbot/toolkit/copilotkit/remise";
import type { GrantedTool, ToolExecution } from "@openbot/toolkit/granted-tool";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import { HeadlessToolsMiddleware } from "@openbot/toolkit/headless-tools";
import {
  etapeRepriseEnDernier,
  jusquAuPassage,
} from "@openbot/toolkit/etape-reprise";
import { sanitizeSeededHistory } from "@openbot/toolkit/history-sanitize";
import { executeNativeApprovalTool } from "@openbot/toolkit/native-approval";
import {
  type ArretDuRun,
  observeDetachedRun,
  suivreLesArrets,
} from "@openbot/toolkit/run-stop";
import type { RunnerLike } from "@openbot/toolkit/run-turn";
import { defer, EMPTY, finalize, from, switchMap } from "rxjs";
import { z } from "zod";
import {
  type ActorAgentResolver,
  CoworkerUnavailableError,
} from "./agents/agent-resolver";
import { attributeBotAnswers } from "./agents/bot-answers";
import { withChatReasoning } from "./agents/chat-reasoning";
import { isConsultationInitiator } from "./agents/consultation";
import {
  avecLaDescriptionPourConsulter,
  type Coequipier,
  consignesDuChef,
  equipeDuChef,
} from "./agents/equipe";
import { frameworkOf } from "./agents/framework";
import { takesModelChoice } from "./agents/harness-model";
import {
  consignesDesMethodes,
  loadSkillTool,
  methodesLisibles,
} from "./agents/methodes";
import {
  PlanModel,
  type PlanModelConfig,
  planModelForEnvironment,
} from "./agents/plan-model";
import type { AgentActor } from "./agents/profile-types";
import {
  type RefusingProvider,
  sayingProviderRefusals,
} from "./agents/provider-refusal";
import { isUnattended, runModeOf } from "./agents/run-mode";
import {
  OPENBOT_TOOL_LIMIT,
  toolLimitFor,
  toolLimitRefusal,
} from "./agents/tool-limit";
import {
  fitToolLimit,
  isSearchingModel,
  planToolSearch,
  SEARCH_RESULTS_LIMIT,
  searchesTools,
  searchToolsTool,
  withoutTools,
  withToolSearch,
} from "./agents/tool-search";
import { sayingWhenUnreachable } from "./agents/unreachable";
import { fusionnerCompetences } from "./apprentissage/livraison";
import {
  type DecisionWaits,
  watchDecisionWaits,
} from "./approvals/decision-waits";
import {
  demandeAvecEtat,
  type EtatDesAppels,
} from "./approvals/etat-des-appels";
import { CADRE_LIGNE_CITEE } from "./approvals/destinataires-ecrits";
import type { AuditInitiator } from "./audit";
import { consignesAjoutees } from "./catalogue/consignes";
import {
  attachmentIdsIn,
  aucunTelechargement,
  newInlineBudget,
  piecesEcartees,
  resolveAttachmentParts,
  type StoredAttachment,
  type StoredWeight,
} from "./channels/attachment-parts";
import {
  attachedSpreadsheetNote,
  attachedSpreadsheetTools,
  READ_ATTACHED_SPREADSHEET,
} from "./channels/classeur-joint";
import {
  BrouillonSansOutilsDuNavigateur,
  minutesAttachment,
} from "./channels/first-minutes";
import type { AgentFetch, StallGuard } from "./channels/stall-guard";
import {
  attachedTextCut,
  attachedTextTools,
  READ_ATTACHED_TEXT,
} from "./channels/texte-joint";
import { installChatCompletionsNormalizer } from "./chat-completions-content";
import type { DeploymentConfig } from "./config";
import { observeModelConnection } from "./desktop-connection-failure";
import { desktopTelemetryProperties } from "./desktop-telemetry";
import { currentEdition } from "./edition";
import {
  type LoadPersonalMemory,
  PersonalMemoryMiddleware,
} from "./memory/tools";
import { ModelAddressMissingError } from "./model-address";
import { providerName } from "./model-billing";
import { modelSourceFor, type RunChoice } from "./model-catalogue";
import {
  type PickableSkill,
  pickedSkillCommand,
  pickedSkillGuidance,
} from "./plugins/picked-skill";
import { refFromToolName } from "./plugins/plugin-store/model";
import { appCallsOfRun, withAppCallsOf } from "./plugins/run-calls";
import type { SelectableSkill, Selection } from "./plugins/selection";
import { askedText, SELECTION_FLOOR, selectTools } from "./plugins/selection";
import {
  type BotApp,
  grantedToolGuidance,
  holdsWebSearch,
} from "./plugins/tools";
import { corsOrigin } from "./request-trust";
import {
  createLocalThreadLock,
  createLocalThreadPlatform,
  isServerRun,
  serverRunnerView,
  toThreadMessage,
} from "./runtime/local-thread-platform";
import {
  type PostgresAgentRunner,
  runtimeThreadId,
  unreadThreadResponse,
} from "./runtime/postgres-agent-runner";
import type { ProductTelemetry } from "./telemetry/product";
import { productRuntimeHook } from "./telemetry/product-boundaries";
import { inlineToolImages } from "./tool-images";
import { UNTRUSTED_GUIDANCE } from "./untrusted-content";

/**
 * The CopilotKit runtime, in SSE mode on the deployment's own durable runner.
 *
 * Package-declared built-in Bots run as CopilotKit `BuiltInAgent` instances. External Bots are
 * reached over AG-UI as `HttpAgent` instances, so anything that speaks the protocol remains a Bot
 * with no framework adapter here: LangGraph, Pydantic-AI, CrewAI, Mastra, ADK, or a hand-written
 * server.
 *
 * Fork souverain : les conversations vivent dans la base du déploiement
 * (`runtime/postgres-agent-runner.ts`). Le mode CopilotKit Intelligence et son code ont été
 * retirés (lot 3) : aucun appel ne part vers un service CopilotKit.
 */

/** Resolve the signed-in person for a request. Threads and memory are scoped to whoever this returns. */
export type IdentifyUser = (
  request: Request,
) => Promise<{ id: string; name: string }>;

type RegisteredBuiltInAgent = {
  id: string;
  name: string;
  type: "built_in";
  systemPrompt: string;
  /**
   * The subtitle under its name ("Everyday life. Powered by OpenBot."). Told to the Bot with its
   * name (`identityGuidance`), as a remote Bot's standing role tells it.
   */
  title?: string;
  /** What runs it, which for a Bot here is OpenBot (`frameworkOf`). Told with its name too. */
  framework?: string;
  /**
   * Escouade (#98, spec 02 §4) : la seconde couche des consignes d'un collègue installé depuis le
   * catalogue, celle de l'administration (`configuration.addedInstructions`). La première est
   * `systemPrompt`, la couche de la fiche. Absente pour tout autre collègue.
   */
  addedInstructions?: string;
  /**
   * Escouade (#1347) : le paquet le déclare avec `load_skills: true` (`configuration.loadSkills`) :
   * le collègue lit lui-même la méthode d'une de ses compétences (`agents/methodes.ts`).
   */
  loadSkills?: true;
};

/**
 * Escouade (#98, spec 02 §4) : la section « rôle » d'un collègue qui tourne ici. Ses consignes (pour
 * un collègue installé depuis le catalogue, celles de la fiche), puis, s'il y en a, les consignes
 * ajoutées par l'administration avec leur phrase d'introduction (`catalogue/consignes.ts`), puis la
 * portée du rôle. Un collègue sans seconde couche garde exactement la section d'avant.
 */
export function roleSection(
  systemPrompt: string,
  addedInstructions?: string,
): string {
  return [
    systemPrompt,
    ...(addedInstructions ? [consignesAjoutees(addedInstructions)] : []),
    ROLE_SCOPE_GUIDANCE,
  ].join("\n\n");
}

type RegisteredRemoteAgentFacts = {
  id: string;
  name: string;
  endpoint: string;
  /** Which agent on the endpoint, for a server that serves a roster. See `remoteTransport`. */
  remoteAgentId?: string;
  standingMessage: StandingRoleMessage;
  /** The key this agent sits behind, resolved from the vault at load time. Never logged. */
  headers?: Record<string, string>;
};

/**
 * A Bot at somebody else's endpoint, in the two ways this deployment knows how to dial one.
 *
 * The kinds differ in transport and in nothing else: the difference ends at `remoteTransport`, which
 * returns an `AbstractAgent` either way, and every control after that is written against that
 * interface. What is deliberate here is the SHAPE. This is a union of two single-literal variants
 * rather than one type whose `type` is `"remote_ag_ui" | "remote_mastra"`, because TypeScript will
 * not eliminate a union member whose discriminant is itself a union: excluding both literals narrows
 * the property and keeps the member, so the built-in path below would silently stop being narrowed
 * to a built-in Bot. Verified against tsc 5.x; collapsing these two back into one costs that.
 */
type RegisteredRemoteAgent =
  | (RegisteredRemoteAgentFacts & { type: "remote_ag_ui" })
  | (RegisteredRemoteAgentFacts & { type: "remote_mastra" });

/**
 * A coworker the caller may see but may not run: its profile was deleted while a channel it worked
 * in still exists. It is registered so Intelligence can restore that thread and the person can read
 * what was said; every run is refused here, without contacting the endpoint.
 */
type RegisteredUnavailableAgent = {
  id: string;
  name: string;
  type: "unavailable";
  reason: string;
  /** Appelé quand on le lance quand même, avant le refus : pour l'inscrire au registre. */
  onRun?: () => void;
};

export type RegisteredAgent =
  | RegisteredBuiltInAgent
  | RegisteredRemoteAgent
  | RegisteredUnavailableAgent;

type AgentRunInput = Parameters<AbstractAgent["run"]>[0];
type AgentMessage = AgentRunInput["messages"][number];
type AgentContext = NonNullable<AgentRunInput["context"]>[number];
export type StandingRoleMessage = Extract<AgentMessage, { role: "system" }>;

/** The durable part of a coworker: who it is and what its standing job is. */
export type AgentStandingProfile = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
};

/*
 * The ids of the system messages this server writes for a remote Bot: its standing role and its
 * granted-tools summary. A remote Bot may take a message carrying one of them as the server's own
 * instruction (the Claude Agent SDK harness puts them in its system prompt), so `runWith` drops
 * every incoming message whose id starts with either, whatever follows the colon, before adding
 * the copies it wrote itself. The browser inserts system rows of its own, and those still pass.
 */
const STANDING_ROLE_ID_PREFIX = "standing-role:";
const GRANTED_TOOLS_ID_PREFIX = "granted-tools:";

function claimsServerInstructionId(message: Message): boolean {
  const { id } = message as { id?: unknown };
  return (
    typeof id === "string" &&
    (id.startsWith(STANDING_ROLE_ID_PREFIX) ||
      id.startsWith(GRANTED_TOOLS_ID_PREFIX))
  );
}

/**
 * How a Bot knows a request is for it.
 *
 * People address a Bot as "Knowledge" or "the Knowledge Bot", and the router sends "ask the
 * Knowledge Bot for one sentence on Helm" to Knowledge, rightly. A Bot that was never told its own
 * name read that as a request to reach somebody else: Knowledge went looking for a way to ask the
 * Knowledge Bot, found none, and told the person it could not. So every Bot is told the names it
 * answers to, and that a request to ask one of them is a request to answer.
 */
export function selfAddressGuidance(name: string): string {
  const named = /\bbot$/i.test(name.trim()) ? `the ${name}` : `the ${name} Bot`;
  return `People call you "${name}" or "${named}". A request to ask, message or hand work to ${name} is a request to you, so answer it yourself.`;
}

/**
 * The first thing a built-in Bot reads: its name, and the subtitle under it. A Bot's prompt is
 * whatever somebody wrote about its job, and the package's own Knowledge prompt never says what it
 * is called.
 *
 * Then the subtitle under its name, the way a remote Bot's standing role says it
 * (`standingRoleMessage`), and the framework it runs on, which is the product's own whatever the
 * subtitle says (`frameworkOf`).
 *
 * Escouade (#24) : le produit est celui du paquet (`product_name` de `brand.yaml`, « Escouade » par
 * défaut), et non OpenBot. Un collègue IA à qui l'on demandait qui il est répondait « l'Assistant
 * général d'OpenBot » (constaté en production le 2026-12-04).
 */
function identityGuidance(
  name: string,
  title?: string,
  framework?: string,
): string {
  const subtitle = title?.trim();
  return [
    `You are ${name}, a Bot in ${productName()}.`,
    ...(subtitle ? [/[.!?]$/.test(subtitle) ? subtitle : `${subtitle}.`] : []),
    selfAddressGuidance(name),
    ...(framework ? [frameworkGuidance(framework)] : []),
  ].join(" ");
}

/**
 * The coworker's job, as one system message.
 *
 * It is an ordinary AG-UI system message rather than `forwardedProps` or framework-specific state
 * because the endpoint on the other side may be LangGraph, Mastra, ADK or a hand-written server, and
 * a system message is the only thing all of them already understand. The id is derived from the
 * agent so a run can recognise a copy of it and refuse to send a second.
 */
export function standingRoleMessage(
  profile: AgentStandingProfile,
  instructions?: string,
  /** What runs it, when this deployment knows (`frameworkOf`). Its subtitle may say anything. */
  framework?: string,
): StandingRoleMessage {
  const title = profile.title.trimEnd();
  const titleEnd = /[.!?]$/.test(title) ? "" : ".";
  return {
    id: `${STANDING_ROLE_ID_PREFIX}${profile.id}`,
    role: "system",
    content: [
      ...promptSection(
        "identity",
        [
          `You are ${profile.name}, ${title}${titleEnd} ${selfAddressGuidance(profile.name)}`,
          ...(framework ? [frameworkGuidance(framework)] : []),
        ].join(" "),
      ),
      ...promptSection(
        "role",
        [
          profile.roleDescription,
          ...(instructions ? [instructions] : []),
          ROLE_SCOPE_GUIDANCE,
        ].join("\n\n"),
      ),
    ]
      .join("\n\n")
      .concat(broughtBotGuidance()),
  };
}

/**
 * The working rules every brought Bot is sent after its role, the same ones a Bot OpenBot runs is
 * given (`workingGuidance`): how to work, when to ask, where answers come from, how to answer, when
 * to use subagents, and what untrusted content is.
 *
 * Shared by every remote Bot, whatever runs it. Its own role describes the work, and OpenBot adds
 * these to the same message, the one every framework reads as its instructions. The compliance Bot
 * that answered a filing question with thresholds and deadlines and no source was a `remote-ag-ui`
 * agent whose entire prompt was "Investigate policies, transaction monitoring, and control
 * evidence." And the Claude Agent SDK harness hands this message to Claude Code as its whole system
 * prompt (`agent-claude-sdk/src/replay.py`), which replaces Claude Code's own: without the
 * how-to-work and asking sections a Claude SDK Bot lost "act when you have enough" and "report what
 * you skipped" along with it.
 *
 * Left off a role run on OpenBot's own runner (`onOpenBotRunner`), which is given the built-in
 * version instead, so it is not said twice.
 */
function broughtBotGuidance(): string {
  /*
   * Escouade (#24) : une fonction et non une constante, parce que ces règles nomment le produit
   * (`productName()`), qui n'est connu qu'une fois le paquet lu.
   */
  return `\n\n${workingGuidance({
    brought: true,
    untrusted: UNTRUSTED_GUIDANCE,
  }).join("\n\n")}`;
}

/**
 * A Bot as OpenBot's own runner builds it, whatever it runs on elsewhere: what a check-in runs.
 *
 * A CHECK-IN NEVER CALLS A BOT'S OWN ENDPOINT. A Bot on another framework (a harness, an agent an
 * admin registered) holds tools of its own there, and OpenBot cannot see them, so it cannot hold them
 * to reads; a check-in that called the endpoint could act through them with nobody watching. Run
 * here instead, as that Bot (its name and role, from the same standing role it is sent), on the
 * deployment's model, with the person's connected tools through OpenBot's own dispatcher, every tool
 * a check-in can touch is one OpenBot can refuse. The check-in's job is set by OpenBot's own
 * instruction, so little of the framework's own logic is lost.
 *
 * A built-in Bot, or one OpenBot cannot run at all, is returned as it is.
 */
export function onOpenBotRunner(agent: RegisteredAgent): RegisteredAgent {
  if (agent.type !== "remote_ag_ui" && agent.type !== "remote_mastra")
    return agent;
  const brought = broughtBotGuidance();
  return {
    id: agent.id,
    name: agent.name,
    type: "built_in",
    systemPrompt: agent.standingMessage.content.endsWith(brought)
      ? agent.standingMessage.content.slice(0, -brought.length)
      : agent.standingMessage.content,
  };
}

/**
 * Whether this deployment runs the agent behind a remote Bot: a harness it installed, which holds the
 * deployment's own token. Any other address is somebody's own agent, run for their own purposes.
 */
function runByThisDeployment(agent: RegisteredAgent): boolean {
  const token = process.env.MANAGED_AGENT_TOKEN;
  return (
    (agent.type === "remote_ag_ui" || agent.type === "remote_mastra") &&
    !!token &&
    agent.headers?.["x-openbot-agent-token"] === token
  );
}

/**
 * Whether the runtime's own runs on this Bot are answered here rather than at its endpoint.
 *
 * The runtime makes runs of its own on a Bot (a suggestion, and once a title for a new conversation,
 * which `generateThreadNames: false` now turns off). On an agent somebody registered by its address,
 * those were runs nobody asked for: answered as if the person had said it, spending their model and
 * written into their agent's own history. So those runs are answered on OpenBot's own runner
 * instead, as the Bot (`onOpenBotRunner`) on the deployment's model, the way a check-in runs. A
 * harness this deployment runs is its own, and answers them itself.
 */
function answersOwnRunsHere(
  agent: RegisteredAgent,
  holdsTools: HoldsTools | undefined,
): boolean {
  return (
    !!holdsTools &&
    (agent.type === "remote_ag_ui" || agent.type === "remote_mastra") &&
    !runByThisDeployment(agent)
  );
}

export type RuntimeModel = {
  /** Silence du modèle intégré pendant les demandes explicites du navigateur (#1044). */
  modelStallTimeoutMs?: number;
  /** Temps cumulé des appels au modèle intégré dans un tour du navigateur (#1044). */
  modelTurnTimeoutMs?: number;
  provider: "openai" | "anthropic";
  defaultModel: string;
  plan?: PlanModelConfig;
  /** How hard this run thinks, only ever one the model takes. Absent: the model's own default. */
  effort?: string;
  /** Whether `defaultModel` came from the provider's listing rather than configuration. */
  listed?: boolean;
  /**
   * What the composer's model picker calls `defaultModel`, for a run whose model the catalogue
   * chose (`modelForRun`). The Bot is told it (`modelGuidance`). Absent where nothing chose it: a
   * plan whose own listing was not read leaves its harness to its own model, which OpenBot can't name.
   */
  label?: string;
  /**
   * Whether an operator named `defaultModel` (`BOT_MODEL`, the Desktop setup screen). Named, it is
   * the default while the credential lists it; otherwise the middle of the provider's line is.
   */
  pinned?: boolean;
  /**
   * Escouade (#175) : pourquoi aucune clé n'a été rendue, quand une clé existe mais que l'adresse de
   * son fournisseur n'est pas écrite. Présent, chaque tour d'un collègue IA intégré est refusé avec
   * ce texte au lieu du « credential is not configured » générique.
   */
  keyRefusal?: string;
};

/**
 * Optional desktop environment values may be present but blank; SDKs treat them as URLs.
 *
 * Escouade (#486) : `ANTHROPIC_BASE_URL` et `GOOGLE_GENERATIVE_AI_BASE_URL` sont ramenées à
 * l'adresse avec sa version par la règle partagée avec les harnais (`apiAddress`,
 * `shared/model-address.ts`) : le SDK d'IA du runtime n'y ajoute que `/messages` ou `/models/…`.
 * Écrite avec ou sans `/v1` (`/v1beta` pour Google), avec ou sans barre finale, la même valeur sert
 * au serveur et à `agent-langgraph`.
 */
export function normalizeModelBaseUrls(
  environment: Record<string, string | undefined> = process.env,
): void {
  for (const key of [
    "OPENAI_BASE_URL",
    "ANTHROPIC_BASE_URL",
    "GOOGLE_GENERATIVE_AI_BASE_URL",
  ]) {
    const value = environment[key]?.trim();
    if (!value) {
      delete environment[key];
    } else if (key === "ANTHROPIC_BASE_URL") {
      environment[key] = apiAddress("anthropic", value).versioned;
    } else if (key === "GOOGLE_GENERATIVE_AI_BASE_URL") {
      environment[key] = apiAddress("google", value).versioned;
    } else {
      environment[key] = value;
    }
  }
}

/**
 * The OpenAI model the built-in Bot falls back to when someone switches it to OpenAI and names none.
 *
 * DELIBERATELY NOT `defaultModelFor("openai")`, which is `gpt-5.5`. That default is for the remote
 * Bots: `agent-bot` and several framework Bots speak `/v1/chat/completions`, where the 5.6 models
 * refuse function tools (`agent-bot/src/index.ts`, and `docker-compose.yml` on `AGENT_BOT_MODEL`).
 * The built-in Bot speaks the Responses API, so it can run the newer model, and matches the tenant
 * package's own default (`examples/fintech/model.yaml`). The Anthropic fallback has no such split and
 * is read from the shared spec.
 */
const BUILT_IN_OPENAI_FALLBACK_MODEL = "gpt-5.6-terra";

export function runtimeModelForEnvironment(
  packageModel: RuntimeModel,
  environment: Record<string, string | undefined> = process.env,
): RuntimeModel {
  const selectedModel = environment.BOT_MODEL?.trim();
  const selectedProvider = environment.BOT_PROVIDER?.trim().toLowerCase();
  // The desktop writes an empty provider when switching back to OpenAI. An absent
  // choice leaves the tenant package authoritative.
  const provider =
    selectedProvider === "anthropic"
      ? "anthropic"
      : selectedProvider === "openai" || selectedProvider === ""
        ? "openai"
        : packageModel.provider;
  const defaultModel =
    provider === packageModel.provider
      ? packageModel.defaultModel
      : provider === "anthropic"
        ? defaultModelFor("anthropic")
        : BUILT_IN_OPENAI_FALLBACK_MODEL;
  /*
   * A model an operator named is the deployment's, on every provider. Nothing injects one any more
   * (compose leaves `BOT_MODEL` empty when unset, and the Desktop writes it only for a model the
   * person chose), so set means chosen, and the model list keeps it as the default while the
   * credential lists it (`model-catalogue.ts`).
   */
  const plan = planModelForEnvironment(environment);
  if (selectedModel)
    return { provider, plan, defaultModel: selectedModel, pinned: true };
  return { provider, plan, defaultModel };
}

/**
 * The OpenAI API the built-in Bots' model is called on, where `OPENAI_BASE_URL` points somewhere: `responses` when
 * that model takes tools only there, and nothing otherwise. Returns what it set.
 *
 * The CopilotKit runtime decides by host since 1.79: OpenAI and Azure get the Responses API, and any other host gets
 * Chat Completions, because most OpenAI-compatible servers serve only `/chat/completions`. A gateway or a proxy in
 * front of OpenAI (LiteLLM, Portkey, a company's own proxy) is any other host, and on Chat Completions
 * `gpt-5.6-terra`, the model the built-in Bots run on by default, refuses every function tool: every turn of every
 * built-in Bot failed with "Function tools with reasoning_effort are not supported". The host cannot say which API a
 * model takes, so the model decides where it has to (`requiresResponsesApi`), and every other model keeps the
 * runtime's rule, so a server that serves only Chat Completions, or serves it better (Groq's `/responses` refuses
 * tool calls), is asked as it always was.
 *
 * Set on the environment because `COPILOTKIT_OPENAI_API` is the runtime's own switch, read whenever a Bot's model is
 * resolved, and a deployment runs its built-in Bots on one model, decided once at boot. An operator who set the
 * switch has decided, and that stands, `chat` included.
 */
export function chooseOpenAIApi(
  model: RuntimeModel,
  environment: Record<string, string | undefined> = process.env,
): "responses" | undefined {
  if (
    model.provider !== "openai" ||
    environment.COPILOTKIT_OPENAI_API?.trim() ||
    !environment.OPENAI_BASE_URL?.trim() ||
    !requiresResponsesApi(model.defaultModel)
  )
    return undefined;
  environment.COPILOTKIT_OPENAI_API = "responses";
  return "responses";
}

type RuntimeAgentRow = {
  id: string;
  name: string;
  type: "built_in" | "remote_ag_ui" | "remote_mastra";
  configuration: unknown;
  title: string;
  roleDescription: string;
};

export function registeredAgentFromRow(
  row: RuntimeAgentRow,
): RegisteredAgent | null {
  if (!isPlainObject(row.configuration)) {
    return null;
  }
  const configuration = row.configuration;
  if (row.type === "built_in") {
    const systemPrompt = configuration?.systemPrompt;
    const trimmedSystemPrompt =
      typeof systemPrompt === "string" ? systemPrompt.trim() : "";
    // Escouade (#98) : la couche de l'administration, pour un collègue installé depuis le catalogue.
    const added = configuration?.addedInstructions;
    const addedInstructions = typeof added === "string" ? added.trim() : "";
    return trimmedSystemPrompt.length > 0
      ? {
          id: row.id,
          name: row.name,
          type: "built_in",
          systemPrompt: trimmedSystemPrompt,
          ...(addedInstructions ? { addedInstructions } : {}),
          ...(configuration?.loadSkills === true
            ? { loadSkills: true as const }
            : {}),
          ...(row.title.trim() ? { title: row.title.trim() } : {}),
          framework: frameworkOf(row),
        }
      : null;
  }

  const endpoint = configuration?.endpoint;
  /*
   * Which agent on that endpoint, when the endpoint serves more than one.
   *
   * Mastra servers are rosters rather than single agents, so a Bot row has to say which one it is.
   * Absent falls back to this Bot's own id and then, on a single-agent server, to the only one
   * there: see `remoteTransport`.
   */
  const remoteAgentId = configuration?.remoteAgentId;
  return typeof endpoint === "string" && isHttpUrl(endpoint)
    ? {
        id: row.id,
        name: row.name,
        type: row.type === "remote_mastra" ? "remote_mastra" : "remote_ag_ui",
        endpoint,
        ...(typeof remoteAgentId === "string" && remoteAgentId.length > 0
          ? { remoteAgentId }
          : {}),
        standingMessage: standingRoleMessage(
          row,
          typeof configuration.standingInstructions === "string"
            ? configuration.standingInstructions.trim()
            : undefined,
          frameworkOf(row),
        ),
      }
    : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isHttpUrl(value: string) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/**
 * What the person asking has said they want, in every channel, from every coworker.
 *
 * The OpenBot equivalent of a CLAUDE.md, and the third instruction carrier beside the two that
 * already existed. A role is the coworker's and reads the same to everybody who talks to it; a skill
 * is pulled in for one task. This is the person's, and it is true of every task they ever ask for —
 * how they want to be written to, what their company is called, what it is not to be called.
 *
 * THE PRECEDENCE SENTENCE IS PART OF THE BLOCK, not decoration. Two standing instructions in one
 * prompt is a conflict waiting to be resolved by whichever the model read last, and the answer is
 * not symmetric: a person may say how they want things done, and must not be able to say what a
 * coworker is for. Without the sentence, "always answer in one line" quietly overrides a role that
 * exists to produce a filing with its sources in it.
 *
 * BUILT-IN COWORKERS ONLY. A remote AG-UI bot runs its own loop at somebody else's endpoint, and
 * everything this deployment sends it is a standing system message rather than a prompt it composes
 * — see `remoteAgentWithStandingRole`. Adding a third message there is a real change with its own
 * questions (whether an endpoint that ignores the role would honour this, and whether one
 * deployment's person may address another's server with their own prose), and it is deliberately not
 * made here.
 *
 * Null for anything blank, so the caller has one thing to test rather than an empty paragraph to
 * detect.
 */
export function standingInstructionsGuidance(
  instructions: string | null | undefined,
): string | null {
  const trimmed = instructions?.trim() ?? "";
  if (trimmed.length === 0) return null;

  /*
   * "Their own instructions", not "standing instructions": "standing" also named a brought Bot's
   * role and a routine, three different things in one prompt. Wrapped in its own section by the
   * caller.
   */
  return [
    `The person you are working with has written instructions of their own, for every conversation and every task, alongside your role: ${trimmed}`,
    "Where the two conflict, the role decides what you do and these decide how you do it.",
  ].join("\n\n");
}

/**
 * Escouade (#109) : le modèle d'un collègue IA intégré, enveloppé par {@link withChatReasoning},
 * quand le runtime l'appelle sur Chat Completions (`openai.chat` : `OPENAI_BASE_URL` désigne un hôte
 * qui n'est ni OpenAI ni Azure, Mistral en direct par exemple). Undefined partout ailleurs, et le
 * modèle reste alors la chaîne que le runtime résout lui-même.
 *
 * Résolu par le `resolveModel` du runtime, pour la raison que donne {@link builtInAgentConfiguration} :
 * l'API choisie, la clé et l'adresse sont décidées là. Si la résolution échoue (une valeur de
 * `COPILOTKIT_OPENAI_API` inconnue), rien n'est enveloppé : le runtime la refait au tour, et
 * l'erreur arrive où elle arrivait.
 */
function chatCompletionsModel(
  model: RuntimeModel,
  apiKey: string | null,
): ReturnType<typeof withChatReasoning> | undefined {
  if (model.provider !== "openai" || !process.env.OPENAI_BASE_URL?.trim())
    return undefined;
  let resolved: unknown;
  try {
    resolved = resolveModel(
      `${model.provider}/${model.defaultModel}`,
      apiKey ?? undefined,
    );
  } catch {
    return undefined;
  }
  return isSearchingModel(resolved) && resolved.provider === "openai.chat"
    ? withChatReasoning(resolved)
    : undefined;
}

export function builtInAgentConfiguration(
  agent: RegisteredBuiltInAgent,
  model: RuntimeModel,
  apiKey: string | null,
  /**
   * What this Bot may call, resolved for the person asking.
   *
   * Handed to the agent rather than registered by the surface, so a run needs no browser. These are
   * not raw MCP servers on purpose: each one executes through the plugin store, which checks the
   * grant, evaluates the policy and writes the audit row. Passing `mcpServers` here instead would
   * let the agent reach a vendor directly and walk around all three.
   */
  tools: GrantedTool[] = [],
  /**
   * What this Bot should know about the computer, when this deployment has one.
   *
   * Appended to the role rather than replacing it: the package says what the Bot is for, this says
   * what its hands are. Absent leaves the role alone, which is right for a deployment with no
   * computer configured, where the browser routes are not mounted and a Bot promised a browser would
   * be promising something that does not exist.
   *
   * Worded for the tools passed here, which are what this run is offered: whether one of them finds
   * sources decides whether the browser is told to leave searching to it or never to search at all.
   */
  computerGuidance?: ComputerGuidance,
  /**
   * Vendors this deployment connects to, whether or not this Bot holds any of their tools.
   *
   * A Bot holding nothing was told nothing, so it treated a connected vendor as an ordinary website
   * and browsed to it. See `grantedToolGuidance`.
   */
  connectedVendors: readonly string[] = [],
  /**
   * The standing instructions of the person this run belongs to. Absent means they have written
   * none, which is most people on most days and costs the prompt nothing.
   */
  standingInstructions?: string | null,
  planModel?: PlanModel,
  /**
   * Which of `tools` wait behind `search_tools` instead of being sent on every step, decided by
   * `planToolSearch`. Empty sends everything, which is every Bot at or under the floor.
   */
  waiting: ReadonlySet<string> = new Set(),
  /** When this run is, for the date the prompt ends with. A test pins it. */
  now: Date = new Date(),
  /**
   * The person's IANA time zone, already checked (`runTimeZone`), so the date is theirs. Absent: the
   * date is given in UTC, and said to be.
   */
  timeZone?: string,
  /**
   * The instructions of the skill the person picked for this message, from this deployment's own
   * store (`picked-skill.ts`). Absent when they picked none.
   */
  pickedSkill?: string,
  /**
   * The apps this Bot holds, as they stand for this person: connected, needing a connection, and so
   * on. Absent says nothing about apps. See `grantedToolGuidance`.
   */
  apps?: readonly BotApp[],
  /**
   * What this run is, beyond its tools. Appended last for the positional reason `buildAgents` gives.
   *
   * `mode` says whether anybody is watching (`runModeOf`): a routine or a check-in is told it runs
   * unattended, and a run told that may take up to `UNATTENDED_STEPS.most` steps rather than chat's
   * {@link TOOL_STEPS} (which step it answers on is decided per run, from the routine's parts, in
   * `unattendedLastStep`). One reading, so a run is never told to finish with chat's budget.
   * `usesComputer` says whether this run was offered a computer tool. Absent means
   * nobody knows yet (a Bot built before its first request), and the computer guidance goes in
   * whenever the deployment has a computer, as it always did.
   */
  run: {
    mode?: RunMode;
    usesComputer?: boolean;
    /**
     * Escouade (#82, spec 16) : les collègues que ce collègue peut consulter dans ce tour, lus avec
     * son outil `run_subagent` (`equipeDuChef`). Présente, le prompt porte la section `consultation`.
     */
    equipe?: readonly Coequipier[];
    /**
     * Escouade (#150) : le tour d'un spécialiste consulté par un autre collègue. Son modèle ne reçoit
     * pas les deux outils d'état que le runtime ajoute à tout tour (`RUNTIME_STATE_TOOLS`) : la liste
     * blanche d'une consultation tient au fournisseur, à la lettre.
     */
    consultation?: boolean;
    /**
     * Escouade (#1347) : les compétences dont ce collègue lit lui-même la méthode, quand son paquet
     * le déclare (`load_skills`). Présentes, le prompt porte la section `methodes` et le tour l'outil
     * `load_skill` (`agents/methodes.ts`).
     */
    methodes?: readonly (PickableSkill & {
      summary?: string;
      tools?: readonly string[];
    })[];
  } = {},
): BuiltInAgentConfiguration {
  const unattended = isUnattended(run.mode);
  if (!apiKey && !planModel) {
    return {
      type: "custom",
      // biome-ignore lint/correctness/useYield: this agent must fail when iteration starts.
      factory: async function* () {
        throw new Error(
          model.keyRefusal ??
            `Model credential is not configured for ${agent.name}. Add the package credential or set ${model.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY"}.`,
        );
      },
    };
  }

  /*
   * Escouade : les réponses de `/chat/completions` sous OPENAI_BASE_URL ramenées à la forme d'OpenAI
   * (blocs « thinking » de Mistral, issue #52). Le démarrage la pose déjà ; la poser ici aussi, une
   * seule fois, garantit qu'aucun collègue IA intégré n'appelle le modèle sans elle, d'où qu'il soit
   * construit.
   */
  if (!planModel && model.provider === "openai")
    installChatCompletionsNormalizer();
  const standing = standingInstructionsGuidance(standingInstructions);
  /*
   * The model, wrapped when some tools wait, so each step is sent only what it has found.
   *
   * Resolved by the runtime's own `resolveModel` and not by a copy of it: which OpenAI API a model
   * is called on, its key and `OPENAI_BASE_URL` are all decided there, and a second copy here would
   * drift from the first and bring back the Chat Completions refusal it exists to avoid. A model the
   * wrapper cannot hold is sent as it was, with every tool, and the pre-flight count says so.
   */
  /*
   * Escouade (#109) : sur Chat Completions, le modèle enveloppé pour que le raisonnement que la
   * normalisation a mis dans `reasoning_content` arrive au runtime, puis à l'écran. Posé au plus près
   * du modèle, sous les deux enveloppes qui suivent : `searchesTools` reconnaît celle du dessus.
   */
  const reasoning = planModel ? undefined : chatCompletionsModel(model, apiKey);
  const unwrapped =
    waiting.size > 0 || run.consultation
      ? (planModel ??
        reasoning ??
        resolveModel(
          `${model.provider}/${model.defaultModel}`,
          apiKey ?? undefined,
        ))
      : undefined;
  /*
   * Escouade (#150) : pour une consultation, le modèle ne reçoit pas les outils d'état du runtime,
   * ajoutés après la liste blanche (`withoutTools`). Posé sous la recherche d'outils, que
   * `searchesTools` reconnaît au modèle du dessus.
   */
  const sansEtat =
    run.consultation && isSearchingModel(unwrapped)
      ? withoutTools(unwrapped, new Set(RUNTIME_STATE_TOOLS))
      : undefined;
  const base = sansEtat ?? unwrapped;
  const wrapped =
    waiting.size > 0 && isSearchingModel(base)
      ? withToolSearch(base, waiting)
      : undefined;
  const searching = wrapped !== undefined;
  const shown = searching ? waiting : new Set<string>();
  const allTools = [
    ...tools,
    ...(searching
      ? [searchToolsTool(tools.filter((tool) => waiting.has(tool.name)))]
      : []),
    // Escouade (#1347) : la méthode d'une compétence, que le collègue lit lui-même.
    // Escouade (#1505) : les outils du tour, pour une méthode qui en nomme qu'il ne tient pas.
    ...(run.methodes?.length
      ? [loadSkillTool(run.methodes, new Set(tools.map((tool) => tool.ref)))]
      : []),
  ];

  return {
    model:
      wrapped ??
      sansEtat ??
      planModel ??
      reasoning ??
      `${model.provider}/${model.defaultModel}`,
    /*
     * Tagged sections in a fixed order: who it is, its role, the person's own instructions, the
     * working rules every Bot gets, what this Bot holds, its computer, then
     * what this run is (unattended or not), the model and the date, and the picked skill.
     *
     * The grants go BEFORE the computer prose on purpose. That prose is long and about the browser
     * and mentions connectors nowhere, so a Bot that read it last reached for the browser even when
     * it held a tool for the exact system being asked about.
     *
     * The person's instructions go straight after the role, because they are the other half of the
     * same question — who you are and who you are working for — and because their precedence
     * sentence only means anything next to the role it defers to.
     *
     * The run mode goes after everything that is the same for every run of this Bot, so a routine's
     * prompt shares its prefix with a person's chat for a provider's cache.
     */
    prompt: [
      /*
       * Who it is, first. A remote Bot run here for a check-in (`onOpenBotRunner`) carries its
       * standing role, which is already in sections and names it the same way.
       */
      ...(agent.systemPrompt.startsWith("<identity>")
        ? [agent.systemPrompt]
        : [
            ...(agent.systemPrompt.includes(selfAddressGuidance(agent.name))
              ? []
              : promptSection(
                  "identity",
                  identityGuidance(agent.name, agent.title, agent.framework),
                )),
            ...promptSection(
              "role",
              roleSection(agent.systemPrompt, agent.addedInstructions),
            ),
          ]),
      /*
       * Escouade (#82, spec 16 question 7) : comment un collègue qui a des droits `bot` consulte les
       * autres, juste après ce qu'il fait (son rôle) et avant les consignes de la personne. La liste
       * est celle du tour.
       */
      ...(run.equipe
        ? promptSection("consultation", consignesDuChef(run.equipe))
        : []),
      /*
       * Escouade (#1347) : la liste des méthodes que le collègue lit lui-même avec `load_skill`, une
       * ligne chacune. Les mêmes à chaque tour du collègue : le préfixe reste le même pour le cache.
       */
      ...(run.methodes?.length
        ? promptSection("methodes", consignesDesMethodes(run.methodes))
        : []),
      ...promptSection("person_instructions", standing),
      /*
       * Unconditional: how to work, when to ask (OpenBot asks before consequential actions, so the
       * Bot does not ask as well), where answers come from (a Bot with no tools needs that most: all
       * it says is its own knowledge), when to draw a component, when to use subagents, and how to
       * read the untrusted-content envelope every outside result arrives in.
       */
      ...workingGuidance({ untrusted: UNTRUSTED_GUIDANCE }),
      ...promptSection(
        "apps",
        grantedToolGuidance(tools, connectedVendors, shown, apps),
      ),
      /*
       * Only for a run that holds the computer. A third of the prompt is about the browser, and a
       * Linear-and-Notion routine that never opens one read all of it ahead of its own job.
       */
      ...(computerGuidance && run.usesComputer !== false
        ? promptSection(
            "computer",
            computerGuidance({
              search: holdsWebSearch(tools),
              personal: currentEdition() === "personal",
            }),
          )
        : []),
      // A routine or a check-in, with nobody watching. Nothing for a person's own turn.
      ...promptSection("run_mode", runModeGuidance(run.mode ?? "attended")),
      /*
       * The model it answers on, as the person sees it named, and the date. Near the end: the model
       * changes only when the person picks another, and a new model starts a new cache anyway. The
       * date last, so everything above stays one prefix a provider can cache. See `todayGuidance`.
       */
      ...promptSection(
        "model_and_date",
        [
          ...(model.label ? [modelGuidance(model.label)] : []),
          todayGuidance(now, timeZone),
        ].join("\n\n"),
      ),
      /*
       * After the date, because it changes with the message: the skill the person picked for this
       * one. Here, in the prompt this deployment writes, because a system row the browser sent is
       * dropped before the model (`forwardSystemMessages` is never set). See `picked-skill.ts`.
       */
      ...promptSection("picked_skill", pickedSkill),
    ].join("\n\n"),
    ...(planModel ? {} : { apiKey: apiKey ?? undefined }),
    /*
     * Escouade (#1008) : aucun fichier désigné par une adresse n'est téléchargé, ni confié au
     * fournisseur. Le téléchargeur par défaut du runtime téléchargeait toute adresse publique. Le
     * deuxième verrou, derrière `resolveAttachmentParts` : voir `aucunTelechargement`.
     */
    urlDownload: aucunTelechargement,
    // The run's thinking effort, when the person picked one the model takes. A plan's harness is
    // told through its own run instead (`planChoice`).
    ...(!planModel && effortProviderOptions(model)
      ? { providerOptions: effortProviderOptions(model) }
      : {}),
    /*
     * A run stops after one step unless told otherwise, which for a Bot with tools means it calls
     * one and never speaks: the tool executes, the result arrives, and the run ends before the model
     * can say what it found. The person sees their own question and nothing else.
     *
     * Only set when there are tools, because a Bot with none has nothing to continue for. The cap
     * bounds a model that would otherwise call tools in a circle. Interrupt tools, if any are ever
     * added here, require the default of one and must not be mixed in.
     */
    ...(allTools.length > 0
      ? {
          tools: allTools.map((tool) => ({
            ...tool,
            execute: (
              args: unknown,
              execution?: { toolCallId?: string; abortSignal?: AbortSignal },
            ) =>
              executeNativeApprovalTool(
                tool.name,
                args,
                execution?.toolCallId,
                tools.find((granted) => granted.name === tool.name)?.initiator,
                () =>
                  tool.execute(args, {
                    ...(execution?.toolCallId
                      ? { toolCallId: execution.toolCallId }
                      : {}),
                    ...(execution?.abortSignal
                      ? { signal: execution.abortSignal }
                      : {}),
                  }),
              ),
          })),
          // Each search is a step of its own, so a run that searches gets two more.
          maxSteps:
            (unattended ? UNATTENDED_STEPS.most : TOOL_STEPS) +
            (searching ? SEARCH_STEPS : 0),
        }
      : {}),
  };
}

/** One of the computer's own tools, which the surface offers by these names (`computer/schema.ts`). */
function isComputerTool(tool: { name: string }): boolean {
  return tool.name.startsWith("computer_");
}

/**
 * How many turns of the tool loop one run may take.
 *
 * Enough for a Bot to search, read what came back, search again on a better term, and answer.
 * Beyond that a model is not making progress, and every extra step is somebody's money. That holds
 * for chat, where a person is there to say "carry on"; a run nobody is watching gets
 * `UNATTENDED_STEPS` instead, and either is told when it reaches its last (`answersOnLastStep`).
 */
const TOOL_STEPS = 8;

/** The steps a run that holds tools behind search gets on top, one per search it may need. */
const SEARCH_STEPS = 2;

/**
 * Build the built-in and remote AG-UI agent map the runtime serves.
 *
 * Keyed by the registry id, which is what the browser sends as the agent name, so the two cannot
 * drift apart without the lookup failing loudly rather than silently running the wrong Bot.
 */
export async function buildAgents(
  agents: RegisteredAgent[],
  model: RuntimeModel,
  apiKey: string | null,
  /** Absent leaves every stream unwatched, which is what an unconfigured timeout means. */
  stallGuard?: StallGuard,
  /** Absent leaves every Bot with no tools, which is the correct answer when nothing is granted. */
  loadTools: LoadToolsForBot = async () => [],
  signRun?: SignRun,
  /** What every built-in Bot is told about the computer. Absent means this deployment has none. */
  computerGuidance?: ComputerGuidance,
  /**
   * Which vendors this deployment connects to. Asked once per build rather than per Bot, because it
   * is a fact about the deployment; what differs per Bot is which of them it holds.
   */
  loadVendors: () => Promise<readonly string[]> = async () => [],
  /** How a run's tools are narrowed to what it is about. Absent means they are not. */
  selection?: ToolSelection,
  /**
   * The fetch a remote agent is dialled with.
   *
   * Absent uses the runtime's own, which follows redirects wherever they point. A deployment passes
   * one that re-checks each hop, because the address a registration was validated against and the
   * address a run finally reaches are only the same address while nobody redirects.
   */
  agentFetch?: AgentFetch,
  /** How a run gets its tool for handing work on. Absent means no Bot is offered one. */
  handoff?: HandoffForRun,
  /**
   * What the person asking has told every coworker they run. Absent means this deployment does not
   * carry standing instructions, which is what every deployment did before they existed.
   */
  loadInstructions?: LoadInstructions,
  initiator?: AuditInitiator,
  /**
   * How a message's attached files are put in front of the model.
   *
   * Appended last on purpose, like the collaborators above it: these are positional, so inserting
   * one anywhere else silently shifts every existing call site's arguments by one.
   *
   * Absent means nothing is inlined and a Bot is shown the URL a file is stored behind rather than
   * the file, which is what every deployment did before this existed.
   */
  loadAttachment?: LoadAttachment,
  /**
   * How a run says the files on the message it is answering went out in a send. Appended after
   * `loadAttachment` for the positional reason it gives. Absent means nothing is recorded.
   */
  markAttachmentsSent?: MarkAttachmentsSent,
  loadPersonalMemory?: LoadPersonalMemory,
  /** How a run refused for holding too many tools is put on record. Absent writes no row. */
  recordToolLimitRefusal?: RecordToolLimitRefusal,
  /**
   * Which runs on these Bots may hold their tools. Absent means every run does, which is right for
   * every Bot this deployment runs itself; the runtime's own map passes {@link isAskedRun}.
   */
  holdsTools?: HoldsTools,
  /**
   * The model the person picked for the conversation a run answers in. Appended last for the
   * positional reason `loadInstructions` gives. Absent, every run uses the deployment's model.
   */
  pickedModel?: PickedModel,
  /**
   * The display name of every Bot whose answer may be in a conversation, by id, so the model is
   * told which Bot answered (`bot-answers.ts`). After `pickedModel`, for the positional reason
   * `loadInstructions` gives. Absent, the Bots being built are the ones named.
   */
  botNames: ReadonlyMap<string, string> = new Map(
    agents.map((agent) => [agent.id, agent.name]),
  ),
  /** The apps each Bot holds, as they stand for the person asking. Absent says nothing about apps. */
  loadApps?: LoadAppsForBot,
  /**
   * Escouade : les compétences apprises de la personne qui lance ce run (#61). Dernier, pour la
   * raison positionnelle que donne `loadInstructions`. Absent : aucune, ce qui est la réponse pour
   * tout run qui n'est pas celui de la personne (`estUnRunDeLaPersonne`, `agent-resolver.ts`).
   */
  loadPersonalSkills?: LoadPersonalSkills,
  /**
   * Escouade (#428) : les messages que la personne écrit pendant le tour, remis entre deux pas aux
   * collègues IA intégrés (`toolkit/src/copilotkit/remise.ts`). Dernier, pour la raison positionnelle
   * que donne `loadInstructions`. Absent : rien n'est remis, et un message attend la fin du tour, ce
   * qui est la réponse pour un sous-agent et une consultation (`agent-resolver.ts`).
   */
  remise?: RemiseEntreDeuxPas,
  /**
   * Escouade (#429) : où chaque collègue IA intégré pose ses réactions sur les messages de la
   * personne (`toolkit/src/copilotkit/reactions.ts`), par son identifiant. Dernier, pour la raison
   * positionnelle que donne `loadInstructions`. Absent : l'outil des réactions n'est pas offert, ce
   * qui est la réponse pour un sous-agent et une consultation (`agent-resolver.ts`).
   */
  reactions?: ReactionsPourLesCollegues,
): Promise<Record<string, AbstractAgent>> {
  let vendors: readonly string[] = [];
  try {
    vendors = await loadVendors();
  } catch {
    // Vendor guidance is best-effort: losing it must not prevent a run or change its grants.
    // Report once per build here, including failures from the production plugin-store loader.
    // Never log the thrown value: database errors can contain connection details or row contents.
    console.error({
      error: "connected_vendor_lookup_failed",
      context: { operation: "loadVendors", agentCount: agents.length },
      timestamp: new Date().toISOString(),
    });
  }
  /*
   * Read once per build and only when somebody will be told it, like the vendors above and the model
   * key below: it is a fact about the person, not about a coworker, and asking per Bot would be the
   * same row fetched once for each of them. Skipped entirely when nothing built-in is being built,
   * because the remote path does not carry this at all.
   *
   * A failed read costs a paragraph, not a conversation. Report it once per build so operators can
   * distinguish a failed read from a person who has written no instructions.
   */
  let instructions: string | null = null;
  if (agents.some((agent) => agent.type === "built_in")) {
    try {
      instructions = (await loadInstructions?.()) ?? null;
    } catch {
      // Never log the thrown value: database errors can expose instructions or credentials.
      console.error({
        error: "standing_instruction_read_failed",
        context: { operation: "loadInstructions", agentCount: agents.length },
        timestamp: new Date().toISOString(),
      });
    }
  }
  /*
   * Escouade : les compétences apprises de la personne, lues une fois par construction comme ses
   * consignes, et pour les collègues IA intégrés seulement. Un collègue sur un agent externe compose
   * son prompt à une adresse que l'instance ne fait pas tourner : le texte, tiré des conversations de
   * la personne, y partirait (`docs/souverainete/apprentissage.md`, section 8). Une lecture qui
   * échoue coûte le choix par `/` de ces compétences, jamais le run.
   */
  let apprises: readonly SelectableSkill[] = [];
  if (loadPersonalSkills && agents.some((agent) => agent.type === "built_in")) {
    try {
      apprises = await loadPersonalSkills();
    } catch {
      // Jamais la valeur levée : une erreur de base peut porter le texte des compétences.
      console.error({
        error: "personal_skill_read_failed",
        context: {
          operation: "loadPersonalSkills",
          agentCount: agents.length,
        },
        timestamp: new Date().toISOString(),
      });
    }
  }
  return Object.fromEntries(
    await Promise.all(
      agents.map(async (agent) => {
        const built = await buildAgent(
          agent,
          model,
          apiKey,
          stallGuard,
          loadTools,
          signRun,
          computerGuidance,
          vendors,
          selection,
          agentFetch,
          handoff,
          instructions ?? null,
          initiator,
          loadAttachment,
          markAttachmentsSent,
          recordToolLimitRefusal,
          holdsTools,
          pickedModel,
          botNames,
          loadApps,
          agent.type === "built_in" ? apprises : [],
          remise,
          reactions?.(agent.id),
        );
        if (loadPersonalMemory)
          built.use(new PersonalMemoryMiddleware(agent.id, loadPersonalMemory));
        return [agent.id, built];
      }),
    ),
  );
}

/**
 * The standing instructions of whoever this run belongs to, resolved when a run needs them.
 *
 * A closure rather than a string passed down, for the same reason `LoadToolsForBot` is one: it is a
 * per-person fact that a person can change between two runs, and a value captured at boot would
 * serve everybody the first person's preferences. Null means they have written none.
 */
export type LoadInstructions = () => Promise<string | null>;

/**
 * Escouade : les compétences apprises de la personne à qui ce run appartient (#61), pour ses
 * propres runs. Une fermeture liée à une personne, comme {@link LoadInstructions}. Elles ne servent
 * qu'au choix par `/` et ne déclarent aucun outil : elles n'ajoutent aucune capacité.
 */
export type LoadPersonalSkills = () => Promise<readonly SelectableSkill[]>;

/**
 * The bytes behind one stored attachment, fetched when a turn turns out to refer to it.
 *
 * A closure rather than the rows themselves, for the same reason {@link LoadInstructions} is one:
 * which files a turn names is decided by the message, and a request is earlier than a message. It is
 * ALSO bound to one person, like {@link LoadInstructions}: the ids reach it out of browser-supplied
 * message content, so which rows it may return is decided against the asker's channel memberships.
 * Null means this deployment no longer holds it OR it is not this person's to see, and on the
 * message the turn is answering `resolveAttachmentParts` turns either into a failed turn rather
 * than an answer about a file they never sent. Behind that message it becomes a note that the file
 * is gone; see {@link inlineAttachments} for why the two answers differ.
 *
 * TAKES THE RUN'S THREAD, AND TAKES IT AS A REQUIRED SECOND ARGUMENT. Which files a turn may reach
 * is decided by the conversation it is running in, not only by who is asking: an implementation
 * resolves the thread to its channel and refuses a file belonging to another one. Required rather
 * than optional, and second rather than curried in beside the actor, because those are the two
 * shapes that cannot be forgotten — `resolveAttachmentParts` accepts a `(id) => …`, so a
 * `LoadAttachment` is deliberately NOT assignable to it, and the binding that adapts one to the
 * other is the line where the thread id has to be named. A caller that omits it does not compile.
 * Mirrors {@link SignRun}, which takes the thread for the same class of reason.
 *
 * Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting) : `reader`, l'identifiant de la
 * personne à qui la fermeture est liée. {@link inlineAttachments} le passe au budget du tour, pour
 * que les PDF relus par ce tour passent dans la voie de cette personne chez le lecteur de PDF
 * (`PDF_LIMITS` dans `documents/pdf-text.ts`) : ses tours lancés en parallèle n'y occupent qu'une
 * place à la fois. OBLIGATOIRE, pour la même raison que le fil plus haut : un chargeur qui
 * l'oublierait ne compile pas, au lieu de relire dans la file commune sans que rien ne le montre
 * (`server/tests/pdf-turn-reader.test.ts`).
 */
export type LoadAttachment = ((
  id: string,
  threadId: string,
) => Promise<StoredAttachment | null>) & {
  readonly reader: string;
  /**
   * Escouade (#1838) : le type et le poids des pièces que ce tour peut lire, sans leurs octets, par
   * identifiant en minuscules. Il sert à reconnaître un message de l'historique qui n'est jamais parti
   * (`neverSent`, `attachment-parts.ts`). Absent, tout l'historique est tenu pour envoyé.
   */
  weights?: (
    ids: readonly string[],
    threadId: string,
  ) => Promise<ReadonlyMap<string, StoredWeight>>;
  /**
   * #1303. La transcription du premier brouillon, ou null. Escouade (#1403) : `longue` quand elle
   * peut dépasser le plafond d'une pièce jointe, et que le brouillon doit pouvoir en lire la suite.
   */
  firstTranscript?: (
    threadId: string,
    agentId: string,
    id: string,
  ) => Promise<{ longue: boolean } | null>;
};

/**
 * Records that these attachments went out in a message somebody sent.
 *
 * A closure bound to one person, like {@link LoadAttachment}, and for a stricter reason: this one
 * WRITES. `attachedAt` is what the sweeper, the upload cap and the withdrawal route all read as
 * "this file rode in a message somebody sent", so only the person whose send it was may record it,
 * and only for rows they uploaded themselves — see `markAttachmentsSent` in
 * channels/attachments.ts, which puts `uploadedBy` in the WHERE for exactly that.
 *
 * Called with the ids on the message being asked about and nothing else. History is replayed on
 * every turn and by whoever runs it, so a message behind the send is not evidence of one.
 *
 * A FAILURE TO RECORD REFUSES THE TURN, AND THIS PARAGRAPH USED TO PROMISE THE OPPOSITE. It said a
 * failure was swallowed and logged, because a turn is somebody waiting for an answer. The waiting
 * is real; the conclusion was not. {@link inlineAttachments} calls this BEFORE it returns the
 * history, and the history is what the run is given afterwards, so nothing has reached a model when
 * this resolves. A rejection here therefore costs a turn that never started, while a silent one
 * costs the file itself — `attachedAt` is what stops the culler reclaiming it, so a send recorded
 * nowhere is a message that displays a file the sweeper deletes a day later. The long argument, and
 * the four things that still do NOT reject, are in `markAttachmentsSent` in channels/attachments.ts.
 *
 * SO AN IMPLEMENTATION MUST RESOLVE ONLY WHEN THE RECORD IS DURABLE. Resolving because a statement
 * was accepted is not enough: an UPDATE that matched no row is a successful command in Postgres, so
 * an implementation that cannot distinguish "stamped" from "matched nothing" is reporting a send
 * that did not happen. It must also treat a row that is ALREADY sent as recorded, because a replayed
 * message and a retried run are both ordinary and neither is an error.
 *
 * REJECT WITH A SENTENCE, NOT A SYMPTOM. There is no `app.onError` behind this server, and what an
 * implementation throws travels out of the run as an AG-UI error and is shown to the person who was
 * waiting. It is the same road `resolvePart`'s refusals take, and it wants the same kind of message:
 * what happened, and what they can do about it.
 *
 * Absent still means nothing is recorded, which is what every deployment did before this existed.
 */
export type MarkAttachmentsSent = (
  ids: readonly string[],
  /**
   * The conversation the send happened in, required for the reason {@link LoadAttachment} takes
   * one — and here it is the stronger of the two cases, because this WRITES. A stamp recorded
   * against the wrong conversation freezes a row in a channel that never saw the file: it can no
   * longer be withdrawn and the culler will no longer reclaim it.
   */
  threadId: string,
) => Promise<void>;

/**
 * The same history with every attached file put in front of the model.
 *
 * USER MESSAGES ONLY. A stored reference gets into a thread by somebody attaching a file to what
 * they said; rewriting an assistant or tool message would be rewriting what a model already
 * produced. A message that refers to no attachment comes back BY IDENTITY, which is almost all of
 * them, so this pass costs nothing on a thread with no files in it.
 *
 * NOTHING HERE CATCHES, FOR THE MESSAGE BEING ASKED ABOUT. An attachment this deployment cannot load
 * fails that turn, deliberately: see `resolvePart` in `channels/attachment-parts.ts` for why a Bot
 * answering confidently about an image it never received is the worse of the two outcomes.
 *
 * THE MESSAGE BEING ASKED ABOUT IS THE LAST USER MESSAGE. Everything after it in `input.messages` is
 * the Bot's own work on this turn, and everything before it is a turn already answered; the last
 * thing a person said is what the run is a reply to, and so the only message whose attachments the
 * answer is going to be about. It is also the only one whose attachments were just uploaded, which
 * is what makes failing there recoverable: the person is still there, and can re-attach and re-send.
 *
 * OLDER MESSAGES DEGRADE INSTEAD. This maps over the WHOLE history, and history is replayed on every
 * turn, so one vanished row failing here would fail this channel's every future turn for ever — the
 * same geometry as the dangling tool call in `toolkit/history-sanitize.ts`, which opens by recording
 * that exact failure found in production twice: a permanent failure grown out of transient damage,
 * and nothing the person did wrong. It is reachable the same way, too: a send whose run is stopped
 * before the load never stamps `attachedAt`, and the sweeper deletes the row a day later. So an
 * older part whose row is gone becomes text saying so, which keeps the property that matters — the
 * model is never left to answer as though a file it cannot see were in front of it — without the
 * permanence.
 *
 * AND IT WALKS BACKWARDS, WHICH IS WHAT MAKES THE BUDGET FAIR. `MAX_INLINED_BYTES_PER_RUN` bounds
 * what one turn may inline in total — nothing did, before, and a channel that had seen a few large
 * images made every later turn read and base64 all of them again. A budget is only defensible if
 * the person's own question is never what it cuts, so the walk starts at the newest message: the
 * one being asked about is charged first, and is never cut whatever it costs. What runs out is the
 * room left for the history behind it, and that history has already been in front of the model
 * once, in the turn it arrived.
 *
 * NEVER CUT IS NOT THE SAME AS NEVER BOUNDED, and reading the first as the second is what left the
 * asked message with no ceiling at all: `resolvePart` stopped spending only under
 * `onMissing: "note"`, so a message a browser had just written could name two hundred
 * previously-sent files and inline every one of them. It is still never cut — a person is never
 * told their own question's attachment was quietly left out — but a message past
 * `MAX_INLINED_BYTES_PER_RUN` now fails this turn with a sentence naming the file and the limit.
 * Refusing is an answer somebody can act on, since the message is still in front of them; silently
 * serving half of it is not.
 *
 * The walk is sequential for the same reason the parts within a message are: a budget spent by
 * whichever database read happened to settle first would cut a different message on each run over
 * the same thread. The concurrency given up is one round trip per message that carries a file,
 * which is very few messages in very few threads.
 */
async function inlineAttachments(
  messages: Message[],
  load: LoadAttachment,
  /**
   * The conversation this run is in, passed to every load and to the stamp.
   *
   * Taken as a parameter rather than read off anything reachable from here because this function
   * is handed a history, not a run — and it is the ONLY place that both knows which message is
   * being asked about and is called from every path that can send one. Both call sites below have
   * `input.threadId` in hand; neither can supply it by accident, since {@link LoadAttachment} does
   * not typecheck without it.
   */
  threadId: string,
  markSent?: MarkAttachmentsSent,
  /**
   * Escouade (#1316) : ce tour a l'outil qui relit un classeur joint (`read_attached_spreadsheet`).
   * La note d'un classeur joint lu en partie dit alors comment lire la suite ; sinon, elle ne le dit
   * pas, puisque rien ne le permettrait.
   */
  relitLesClasseurs = false,
  /**
   * Escouade (#1403) : ce tour a l'outil qui relit un fichier texte joint (`read_attached_text`). Un
   * fichier texte coupé l'est alors à la fin d'une ligne, et sa note dit où reprendre.
   */
  relitLesTextes = false,
): Promise<HistoriquePret> {
  const asked = messages.reduce(
    (latest, message, index) => (message.role === "user" ? index : latest),
    -1,
  );
  // Escouade : `load.reader`, pour que les PDF relus passent dans la voie de la personne.
  const budget = newInlineBudget(undefined, load.reader);
  if (relitLesClasseurs) budget.classeurRelisible = attachedSpreadsheetNote;
  if (relitLesTextes) budget.texteRelisible = attachedTextCut;
  // Escouade (#1838) : ce que pèsent les pièces de l'historique, pour ne pas compter celles d'un
  // message refusé, que personne n'a reçues.
  const behind = messages.flatMap((message, index) =>
    message.role === "user" && index !== asked
      ? attachmentIdsIn(message.content)
      : [],
  );
  if (behind.length > 0)
    budget.weights = await load.weights?.([...new Set(behind)], threadId);
  const inlined = [...messages];
  /**
   * The ids to stamp once the whole walk has come back, or none.
   *
   * Collected during the walk and spent after it, which is the whole of the fix described at the
   * `markSent` call below: the asked message is the FIRST thing this backward loop resolves, so a
   * stamp written where it is found is written before any older message has been looked at.
   */
  let sentIds: readonly string[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== "user") continue;
    const content = await resolveAttachmentParts(
      message.content,
      /*
       * The seam narrows to `(id) => …` HERE, and this line is the whole reason the thread id is a
       * required parameter rather than something a wiring could forget. `resolveAttachmentParts`
       * asks about one id at a time and knows nothing about runs; a `LoadAttachment` is not
       * assignable to what it takes, so adapting one to the other cannot be done without naming
       * the conversation the ids are being resolved for.
       */
      (id) => load(id, threadId),
      index === asked ? "fail" : "note",
      budget,
    );
    /*
     * AND THIS IS WHERE `attachedAt` IS WRITTEN, for the asked message alone.
     *
     * The send that puts a file in front of a Bot goes out through AG-UI, so there is no request
     * handler in channels/attachments.ts to hook the write onto; this function is the first place
     * in the server that both knows the message and knows it is the one being asked about. Every
     * other message here is history, replayed in full on every turn and by whoever is running it,
     * which is why the write cannot live in `load`: a read happens for all of them.
     *
     * AFTER THE WHOLE HISTORY RESOLVES, NOT AFTER THIS MESSAGE DOES, which is why the ids are only
     * COLLECTED here and the write happens past the end of the loop. The strict `"fail"` above is
     * what refuses a turn that names a file the asker cannot see, and a send is not recorded for a
     * turn that never ran — but this loop walks BACKWARDS, so the asked message is the first thing
     * it resolves and every older message is still ahead of it. Stamping here meant stamping before
     * any of them had been looked at, and a history load that rejects (a pool error, a timeout;
     * `"note"` softens a MISSING row, not a failing read) then failed the turn with `attachedAt`
     * already written for it. The stamp's entire meaning is "this file reached a message somebody
     * actually sent", and three readers act on it — the sweeper's delete, the upload cap, the
     * withdrawal route — so a stamp for a turn that never ran is not a cosmetic inaccuracy.
     *
     * Past the end of the loop is as late as this function can put it, and no later: whether the
     * model ever answers is decided by things well downstream of here, and a stamp that waited for
     * that would be waiting on something this function does not observe. What it can promise is
     * that every message this turn was going to inline was inlined first.
     *
     * AND IT IS NO LONGER CAUGHT HERE, WHICH IS THE REVERSAL OF WHAT THIS SEAM USED TO DO. A
     * `try`/`catch` stood around the call, holding {@link MarkAttachmentsSent}'s old promise that a
     * failure to record would never fail an answer. The promise was kept and the outcome was still
     * wrong: the run carried on to a model with a file whose `attachedAt` was never written, the
     * culler reclaimed the row a day later, and the message went on displaying an attachment that no
     * longer existed. Nobody was told, on either side.
     *
     * THE POINT IS *WHERE* THIS LINE SITS, and it is the reason refusing is affordable at all.
     * Everything above has resolved into `inlined`, and `inlined` is RETURNED — the run is handed to
     * `super.run` / `next.run` by the caller, after this function comes back. So a rejection on this
     * line happens with no model called, no token spent, and the person's message still in front of
     * them, which is the same position `resolvePart`'s `"fail"` refusal leaves them in a few lines
     * above. The turn is not yet spent, so the trade is not "an answer for a file" — it is a retry
     * for a file, and it is only available here.
     *
     * The implementation logs the actor and the ids; what it throws is a sentence naming the files
     * and what to do about them, and that sentence is what leaves through the run as an AG-UI error.
     * Wrapping it again here would only put this seam's words in front of the ones that know which
     * rows are involved.
     */
    if (index === asked && markSent) {
      sentIds = attachmentIdsIn(message.content);
    }
    if (content !== message.content) {
      inlined[index] = { ...message, content } as Message;
    }
  }
  if (markSent && sentIds.length > 0) {
    await markSent(sentIds, threadId);
  }
  // Escouade (#1838) : ce que le modèle ne reçoit pas, dit à la personne par le tour.
  const ecartees = piecesEcartees(messages, budget);
  return { messages: inlined, ...(ecartees ? { ecartees } : {}) };
}

/** Who refuses this deployment's model calls, as a person knows them. See `provider-refusal.ts`. */
function refusingProvider(model: RuntimeModel): RefusingProvider {
  return {
    provider: providerName(modelSourceFor(model, process.env)),
    signIn: !!model.plan,
  };
}

async function buildAgent(
  agent: RegisteredAgent,
  model: RuntimeModel,
  apiKey: string | null,
  stallGuard: StallGuard | undefined,
  loadTools: LoadToolsForBot,
  signRun?: SignRun,
  computerGuidance?: ComputerGuidance,
  connectedVendors: readonly string[] = [],
  selection?: ToolSelection,
  agentFetch?: AgentFetch,
  handoff?: HandoffForRun,
  /** Already resolved by {@link buildAgents}, so one roster costs one read. */
  standingInstructions: string | null = null,
  initiator?: AuditInitiator,
  /** How this run's attached files are inlined. See {@link buildAgents}. */
  loadAttachment?: LoadAttachment,
  /** How this run records that those files were sent. See {@link buildAgents}. */
  markAttachmentsSent?: MarkAttachmentsSent,
  /** How a run refused by `admitTools` below is put on record. See {@link buildAgents}. */
  recordToolLimitRefusal?: RecordToolLimitRefusal,
  /** Which runs may hold the Bot's tools. See {@link buildAgents}. */
  holdsTools?: HoldsTools,
  /** The model the person picked for this conversation. See {@link buildAgents}. */
  pickedModel?: PickedModel,
  /** Who answered, by Bot id, for another Bot's answer in this one's thread. See {@link buildAgents}. */
  botNames: ReadonlyMap<string, string> = new Map(),
  /** The apps this Bot holds, as they stand for the person asking. See {@link buildAgents}. */
  loadApps?: LoadAppsForBot,
  /** Escouade : les compétences apprises de la personne, déjà lues. See {@link buildAgents}. */
  apprises: readonly SelectableSkill[] = [],
  /** Escouade (#428) : les messages remis entre deux pas. See {@link buildAgents}. */
  remise?: RemiseEntreDeuxPas,
  /** Escouade (#429) : où ce collègue IA pose ses réactions. See {@link buildAgents}. */
  reactions?: ReactionsDuCollegue,
): Promise<AbstractAgent> {
  if (agent.type === "unavailable") {
    return new UnavailableAgent(agent);
  }

  // Whether anybody is watching this run: a routine or a check-in is told it runs unattended.
  const mode = runModeOf(initiator);
  /*
   * This run's app calls, a few at a time. A subagent is this Bot built again inside the run's
   * `run_subagent` call, and takes the run's calls rather than a set of its own (`appCallsOfRun`).
   */
  const appCalls = appCallsOfRun();
  const granted = await withAppCallsOf(appCalls, () => loadTools(agent.id));
  // Nobody is watching, so the run has to finish on its own: the same reading the prompt is given.
  const unattended = isUnattended(mode);
  /*
   * Best-effort, like the vendors: a failed read leaves the Bot told what its tools say, as before,
   * and must not stop the run. Never log the thrown value: database errors can carry row contents.
   */
  let apps: readonly BotApp[] | undefined;
  try {
    apps = await loadApps?.(agent.id);
  } catch {
    console.error({
      error: "bot_app_lookup_failed",
      context: { operation: "loadApps", agentId: agent.id },
      timestamp: new Date().toISOString(),
    });
  }

  /*
   * Whether narrowing can do anything here at all.
   *
   * A skill that declares no tools is not a unit of retrieval, and a catalogue already small enough
   * to choose from has nothing to gain. In both cases the Bot is built exactly as it was before any
   * of this existed: no deferral, no per-run model call, nothing to go wrong. That is most
   * deployments on their first day, and they should not pay for a feature they are not using.
   */
  let skills: SelectableSkill[] = [];
  if (selection) {
    try {
      skills = await selection.loadSkills(agent.id);
    } catch {
      // Never log the thrown value: database errors can contain connection details or row contents.
      console.error({
        error: "tool_selection_skill_read_failed",
        context: { operation: "loadSkills", agentId: agent.id },
        timestamp: new Date().toISOString(),
      });
    }
  }
  /*
   * The skill this run's message picked, among the ones this Bot holds, as the Bot is told it. Read
   * from the same grants narrowing reads, fresh per request. See `picked-skill.ts`.
   *
   * Escouade : et parmi les compétences apprises de la personne (#61), après celles du collègue IA.
   * Pour ce choix seulement : elles restent hors de `skills`, que la sélection des outils envoie au
   * modèle et dont elle inscrit le choix au registre d'audit, que lisent les admins. Une compétence
   * apprise ne déclare aucun outil : elle n'a rien à y faire.
   */
  const choisissables = fusionnerCompetences(skills, apprises);
  /*
   * Escouade (#1347) : les compétences de ce collègue dont il lit lui-même la méthode, quand son
   * paquet le déclare (`load_skills`). Les siennes seulement : une compétence apprise de la personne
   * reste choisie par `/`.
   */
  const methodes =
    agent.type === "built_in" && agent.loadSkills
      ? methodesLisibles(skills)
      : [];
  const pickedSkillFor = (input: RunAgentInput) =>
    pickedSkillGuidance(input, choisissables);
  const holdsInstructions = choisissables.some((skill) => skill.instructions);
  const narrowing =
    selection &&
    skills.some((skill) => skill.tools.length > 0) &&
    granted.length > (selection.floor ?? SELECTION_FLOOR)
      ? selection
      : undefined;

  const diagnoseRecordFailure = (chosen: Selection<GrantedTool>) => {
    console.error({
      error: "tool_selection_record_failed",
      context: {
        operation: "record",
        agentId: agent.id,
        reason: chosen.reason,
        granted: chosen.granted,
        offered: chosen.offered.length,
        skills: chosen.skills,
      },
      timestamp: new Date().toISOString(),
    });
  };

  /**
   * Pass one and pass two, for one run. Shared by both agent kinds; each applies it differently.
   *
   * `pinned` is what the chosen skills asked for, which a built-in run keeps in front of its model
   * when the rest of what it holds waits behind a search. See `planToolSearch`.
   *
   * Escouade (#1797) : la compétence que la personne a choisie avec `/` en est toujours, quoi que
   * choisisse la première passe. Cherchée parmi `skills`, jamais parmi `apprises` : une compétence
   * apprise ne déclare aucun outil, et ne s'inscrit pas au registre d'audit.
   */
  const selectionFor = async (
    input: RunAgentInput,
    signal?: AbortSignal,
    /**
     * The most tools this run may be offered, for an endpoint sent everything it is offered. See
     * `fitToolLimit`. Absent: a built-in Bot, whose app tools wait behind a search instead.
     */
    limit?: number,
  ): Promise<{ offered: GrantedTool[]; pinned: ReadonlySet<string> }> => {
    const text = askedText(input);
    if (!narrowing)
      return {
        offered:
          limit === undefined
            ? granted
            : fitToolLimit(granted, { limit, text }),
        pinned: new Set(),
      };
    const selected = await selectTools({
      tools: granted,
      skills,
      text,
      // Escouade (#1797) : la même lecture que la consigne (`pickedSkillFor`), un groupe compris.
      picked: pickedSkillCommand(input),
      choose: narrowing.choose,
      signal,
      ...(narrowing.floor === undefined ? {} : { floor: narrowing.floor }),
    });
    signal?.throwIfAborted();
    const pinned = new Set(selected.chosen.map((tool) => tool.name));
    const fitted =
      limit === undefined
        ? selected.offered
        : fitToolLimit(selected.offered, { limit, text, pinned });
    // What the run is actually offered, cut or not, so the row never counts tools it was not sent.
    const chosen =
      fitted.length === selected.offered.length
        ? selected
        : { ...selected, offered: fitted, limit };
    // Awaited, so the row is on record before the model is handed the tools it names. A discovery
    // written afterwards would sit in the trail after the calls it explains.
    await narrowing.record?.(agent.id, chosen).catch(() => {
      diagnoseRecordFailure(chosen);
    });
    return { offered: chosen.offered, pinned };
  };

  if (agent.type === "remote_ag_ui" || agent.type === "remote_mastra") {
    /*
     * The remote path narrows inside its own middleware rather than by being wrapped.
     *
     * `.use()` middleware is applied by `runAgent`, not by `run`, so an outer agent delegating to
     * `remote.run(input)` skips it: the endpoint would get a run with no standing role, no holdings
     * message, no tools and no signed assertion, and every one of those failures is silent.
     *
     * Coordination tools are resolved for this exact run by the same loader built-in Bots use.
     * Their executable half stays in the signed deployment callback, where current grants, source
     * ownership and handoff lease ownership are checked again.
     *
     * AND THE PERSON'S STANDING INSTRUCTIONS ARE NOT SENT HERE EITHER. `standingInstructions` is
     * built-in only, deliberately: a remote Bot composes its own prompt at somebody else's endpoint,
     * so this deployment would be sending one person's prose to a server it does not run, with no
     * way to know whether it is read or how it ranks against the role. See
     * `standingInstructionsGuidance`.
     */
    return remoteAgentWithStandingRole(
      agent,
      await remoteTransport(agent, stallGuard, agentFetch, initiator),
      granted,
      signRun,
      connectedVendors,
      // Every remote run, narrowed or not: its tools all reach its model in one request.
      async (input, limit) =>
        (await selectionFor(input, undefined, limit)).offered,
      loadAttachment,
      markAttachmentsSent,
      handoff,
      initiator,
      holdsTools,
      /*
       * The person's model and effort, for the harness this deployment installed when it takes them.
       * Only a model that came from a listing: otherwise the harness keeps its own configuration.
       */
      pickedModel &&
        takesModelChoice(agent.endpoint) &&
        process.env.MANAGED_AGENT_TOKEN &&
        agent.headers?.["x-openbot-agent-token"] ===
          process.env.MANAGED_AGENT_TOKEN
        ? async (input) => {
            const choice = await pickedModel(input);
            if (!choice?.listed) return undefined;
            logRunModel(agent.id, input, choice.model, choice.effort, {
              harness: true,
            });
            return {
              model: choice.model,
              ...(choice.effort ? { reasoningEffort: choice.effort } : {}),
              ...(choice.label ? { label: choice.label } : {}),
            };
          }
        : undefined,
      botNames,
      /*
       * Built per run and holding nothing: a run the runtime makes for itself offers the Bot no tool
       * on either path. See `answersOwnRunsHere`.
       */
      answersOwnRunsHere(agent, holdsTools)
        ? () =>
            buildAgent(
              onOpenBotRunner(agent),
              model,
              apiKey,
              stallGuard,
              async () => [],
            )
        : undefined,
      refusingProvider(model),
      holdsInstructions ? pickedSkillFor : undefined,
      apps,
    );
  }

  /*
   * Whether a run may be sent to the model with the tools it would send, decided by count.
   *
   * Per run rather than per Bot, because the count is only known then: narrowing may have cut the
   * grants down, a handoff may have added to them, and the client's own tools arrive with the
   * request. Tools waiting behind search are not counted, because they are not sent, but room is
   * kept for one search's answer, so a search never promises tools the next step cannot carry.
   *
   * Two limits. Chat Completions refuses a 129th tool, so a run headed there is held to that. Where a
   * run searches, it is held to `MODEL_TOOL_LIMIT` on every provider, because that is the most
   * `toolsForStep` will send; that number is OpenBot's, and the refusal says so rather than putting
   * it in the provider's mouth. A run on any other path with search off has no count to meet.
   *
   * The refusal is the person's answer; the log line and the audit row are the admin's, because a Bot
   * over the limit fails on every message until somebody looks, and nobody looks at what they cannot
   * see. Ported from #948, with the limit read from the API the runtime resolves.
   */
  const limitFor = (runModel: RuntimeModel) =>
    runModel.plan ? null : toolLimitFor(runModel, apiKey ?? undefined);
  const admitTools = (waiting: ReadonlySet<string>, runModel: RuntimeModel) => {
    const capacity =
      limitFor(runModel) ??
      (waiting.size > 0
        ? { provider: OPENBOT_TOOL_LIMIT, limit: MODEL_TOOL_LIMIT }
        : null);
    if (!capacity) return undefined;
    const reserved = Math.min(waiting.size, SEARCH_RESULTS_LIMIT);
    return (names: readonly string[]) => {
      const count = names.length + reserved;
      if (count <= capacity.limit) return undefined;
      const refused = {
        tools: count,
        limit: capacity.limit,
        provider: capacity.provider,
      };
      console.error({
        error: "tool_limit_exceeded",
        context: { operation: "admitTools", agentId: agent.id, ...refused },
        timestamp: new Date().toISOString(),
      });
      void recordToolLimitRefusal?.(agent.id, refused).catch(() => {
        // Never log the thrown value: database errors can contain connection details.
        console.error({
          error: "tool_limit_record_failed",
          context: { operation: "recordToolLimitRefusal", agentId: agent.id },
          timestamp: new Date().toISOString(),
        });
      });
      return toolLimitRefusal(agent.name, count, capacity);
    };
  };

  /*
   * A built-in Bot takes its tools in its configuration, so narrowing means building it again once
   * the message is known. The guidance it is given is generated from the tools passed here, which is
   * what keeps a narrowed run from being told it holds something it was not offered.
   */
  const withTools = (
    /*
     * #1303. "minutes" : le premier brouillon, sans aucun outil. Escouade (#1403) : `{ minutes }`, le
     * premier brouillon d'une transcription trop longue pour une seule lecture, avec ces seuls outils,
     * ceux qui lisent la suite de la pièce : toujours aucune application.
     */
    offered: GrantedTool[] | "minutes" | { readonly minutes: GrantedTool[] },
    request?: RunAgentInput,
    signal?: AbortSignal,
    pinned?: ReadonlySet<string>,
    /** The model this run asked for and was allowed, or the deployment's. */
    runModel: RuntimeModel = model,
    /** The person's time zone this run carries, for the date its prompt ends with. */
    timeZone?: string,
    /** What the Bot is told for the skill this run's message picked. See `picked-skill.ts`. */
    pickedSkill?: string,
    /** Escouade (#82) : les collègues qu'il peut consulter, pour la section `consultation`. */
    equipe?: readonly Coequipier[] | null,
    /** Escouade (#1347) : les méthodes que ce tour lit lui-même. Aucune pour le premier brouillon. */
    avecMethodes = false,
  ) => {
    const minutes = !Array.isArray(offered);
    const tools = Array.isArray(offered)
      ? offered
      : offered === "minutes"
        ? []
        : offered.minutes;
    const input = minutes && request ? { ...request, tools: [] } : request;
    /*
     * What waits behind a search, decided where the run's tools are final. The count includes what
     * this configuration does not list but the provider is sent anyway: the client's tools when the
     * request is known, and the runtime's two.
     *
     * Escouade (#429) : et l'outil des réactions, que l'agent ajoute à sa configuration quand il a
     * où les poser (`avecLaReaction`). Compté comme le compte `admitTools`, pour qu'un collègue IA
     * juste à la limite passe par la recherche au lieu d'être refusé.
     */
    const waiting = planToolSearch(tools, {
      ...(pinned ? { pinned } : {}),
      alsoSent:
        (input?.tools.length ?? 0) +
        RUNTIME_STATE_TOOLS.length +
        (reactions && !minutes ? 1 : 0),
    });
    const configuration = builtInAgentConfiguration(
      agent,
      runModel,
      apiKey,
      tools,
      computerGuidance,
      minutes ? [] : connectedVendors,
      standingInstructions,
      model.plan && input
        ? new PlanModel(
            model.plan,
            agent.id,
            input,
            new Set(input.tools.map((tool) => tool.name)),
            signal,
            planChoice(runModel),
          )
        : undefined,
      waiting,
      undefined,
      timeZone,
      pickedSkill,
      minutes ? undefined : apps,
      {
        mode,
        /*
         * Whether this run was offered the computer, known once the request is: the browser offers
         * the computer tools only to a Bot the person may drive, and a background turn only to one
         * whose owner's computer it may use. Unknown before the first request.
         */
        ...(input ? { usesComputer: input.tools.some(isComputerTool) } : {}),
        ...(equipe ? { equipe } : {}),
        // Escouade (#150) : le tour d'un spécialiste consulté, que l'initiateur dit.
        ...(isConsultationInitiator(initiator) ? { consultation: true } : {}),
        /*
         * Escouade (#1347) : ni pour le premier brouillon d'un compte rendu (sans outil), ni pour un
         * spécialiste consulté, qui ne fait que lire ce qu'on lui demande.
         */
        ...(avecMethodes &&
        !minutes &&
        methodes.length > 0 &&
        !isConsultationInitiator(initiator)
          ? { methodes }
          : {}),
      },
    );
    // What really waits: nothing, when the model could not be wrapped and is sent every tool.
    const held = searchesTools(
      "model" in configuration ? configuration.model : undefined,
    )
      ? waiting
      : new Set<string>();
    const admit = admitTools(held, runModel);
    return new BuiltInAgentWithSaneHistory(configuration, {
      // Seul le navigateur passe holdsTools. Sa demande est marquée par le serveur,
      // à la différence du titre du sujet et des suggestions que le runtime lance aussi.
      ...(input &&
      holdsTools?.(input) &&
      (runModel.modelStallTimeoutMs || runModel.modelTurnTimeoutMs)
        ? {
            silence: {
              ms: runModel.modelStallTimeoutMs ?? 0,
              totalMs: runModel.modelTurnTimeoutMs,
            },
          }
        : {}),
      ...(unattended ? { unattended } : {}),
      /*
       * A provider's refusal is told in words, naming the provider, rather than as the SDK's text, a
       * "Forbidden" or a retry count. Out of credit keeps its own sentence, from `model-billing.ts`.
       * Outside the connection observer, which reads the provider's own words. See
       * `provider-refusal.ts`.
       */
      observe: (stream) =>
        sayingProviderRefusals(
          observeModelConnection(stream),
          agent,
          refusingProvider(runModel),
          { untilError: true },
        ),
      ...(admit ? { admitTools: admit } : {}),
      ...(held.size > 0 ? { waiting: held } : {}),
      // Escouade (#428) : ce que la personne écrit pendant le tour, remis entre deux pas.
      ...(remise ? { remise } : {}),
      // Escouade (#429) : ses réactions sur les messages de la personne.
      // Escouade (#1403) : un brouillon qui a l'outil de lecture peut l'appeler avant de répondre.
      ...(minutes
        ? tools.length === 0
          ? { answerOnly: true }
          : {}
        : reactions
          ? { reactions }
          : {}),
      /*
       * The person's attached files, then the images a tool handed back. The second runs whether
       * or not there is anything to load, because a tool's picture is not a stored attachment;
       * see `tool-images.ts`.
       */
      // Another Bot's answer, as that Bot's words rather than this one's. See `bot-answers.ts`.
      attribute: (messages) => attributeBotAnswers(messages, botNames),
      inline: async (messages: AgentRunInput["messages"], threadId: string) => {
        const pret: HistoriquePret = loadAttachment
          ? await inlineAttachments(
              messages,
              loadAttachment,
              threadId,
              markAttachmentsSent,
              tools.some((tool) => tool.name === READ_ATTACHED_SPREADSHEET),
              tools.some((tool) => tool.name === READ_ATTACHED_TEXT),
            )
          : { messages };
        return { ...pret, messages: await inlineToolImages(pret.messages) };
      },
    });
  };

  const whole = withTools(
    granted,
    undefined,
    undefined,
    undefined,
    model,
    undefined,
    undefined,
    undefined,
    true,
  );
  // #1303. L'onglet et la file du serveur peuvent lancer le même premier
  // message. La file passe par l'admission des tours sans navigateur.
  const checkDraft =
    (apiKey || model.plan) &&
    (holdsTools ? !initiator : initiator?.kind === "person")
      ? loadAttachment?.firstTranscript
      : undefined;
  // Even a small app grant may need search once the client's tools arrive with the run.
  if (
    !checkDraft &&
    !pickedModel &&
    !narrowing &&
    !handoff &&
    // Escouade (#1316) : un tour qui nomme une pièce jointe reçoit l'outil qui relit un classeur joint.
    !loadAttachment &&
    !model.plan &&
    !holdsTools &&
    !holdsInstructions &&
    !granted.some((tool) => tool.searchable)
  )
    return whole;

  return new RunBuiltAgent(
    { agentId: agent.id, description: agent.name },
    whole,
    async (input, signal) => {
      const runModel = await modelForRun(model, input, pickedModel);
      signal.throwIfAborted();
      logRunModel(agent.id, input, runModel.defaultModel, runModel.effort, {
        plan: runModel.plan?.provider,
      });
      /*
       * The person's own time zone, when the browser that started this run said it, so the date the
       * prompt ends with is theirs. See `person-time-zone.ts`.
       */
      const timeZone = runTimeZone(input.forwardedProps);
      /*
       * A run the runtime makes for itself holds nothing of the Bot's: no grant, no subagent, no
       * handoff, no learned Skill. Built again with none, rather than told not to call them, so a
       * model that asks for one anyway asks for a tool this run does not have. See `isAskedRun`.
       * It still answers on the conversation's model, which is the one the gate judged and recorded.
       */
      if (holdsTools && !holdsTools(input))
        return withTools([], input, signal, undefined, runModel, timeZone);
      // Ni sélection ni délégation. Une panne de la vérification interrompt le tour.
      if (checkDraft) {
        const id = minutesAttachment(input, agent.name);
        const draft = id
          ? await checkDraft(input.threadId, agent.id, id)
          : null;
        if (draft) {
          signal.throwIfAborted();
          /*
           * Escouade (#1403) : une transcription qui peut dépasser le plafond d'une pièce jointe garde
           * son premier brouillon sans application, mais avec l'outil qui en lit la suite : sinon il
           * serait rédigé sur sa seule partie lue.
           */
          const lire =
            draft.longue && loadAttachment
              ? attachedTextTools({
                  messages: input.messages,
                  threadId: input.threadId,
                  load: loadAttachment,
                  ...(initiator ? { initiator } : {}),
                })
              : [];
          const brouillon = withTools(
            lire.length > 0 ? { minutes: lire } : "minutes",
            input,
            signal,
            undefined,
            runModel,
            timeZone,
          );
          return lire.length > 0
            ? new BrouillonSansOutilsDuNavigateur(brouillon)
            : brouillon;
        }
      }
      const pickedSkill = pickedSkillFor(input);
      const { offered, pinned } = narrowing
        ? await selectionFor(input, signal)
        : { offered: granted, pinned: new Set<string>() };
      signal.throwIfAborted();
      /*
       * The tool for handing work to another Bot is made per run, not per request.
       *
       * It has to know which run is asking: how deep the chain already is, and which conversation an
       * answer belongs in. Both live on the run rather than on the request, and both have to be this
       * deployment's own statement rather than anything the model can edit. A request is earlier
       * than a run and knows neither.
       */
      const passing = ((await handoff?.(agent.id, input)) ?? []).map((tool) =>
        tool.name === SUBAGENT_TOOL
          ? {
              ...tool,
              execute: (args: unknown, execution?: ToolExecution) =>
                withAppCallsOf(appCalls, () => tool.execute(args, execution)),
            }
          : tool,
      );
      signal.throwIfAborted();
      // Escouade (#82) : les collègues qu'il peut consulter, relus à chaque tour avec `run_subagent`.
      const equipe = await equipeDuChef(passing);
      signal.throwIfAborted();
      /*
       * Escouade (#1316) : l'outil qui relit un classeur joint, construit pour ce tour comme celui du
       * relais, parce qu'il a besoin de son fil et de ses messages. Aucun si le tour ne nomme aucune
       * pièce jointe. Voir `channels/classeur-joint.ts`.
       */
      const relire = loadAttachment
        ? [
            ...attachedSpreadsheetTools({
              messages: input.messages,
              threadId: input.threadId,
              load: loadAttachment,
              reader: loadAttachment.reader,
              ...(initiator ? { initiator } : {}),
            }),
            // Escouade (#1403) : et celui qui relit un fichier texte joint, une transcription par exemple.
            ...attachedTextTools({
              messages: input.messages,
              threadId: input.threadId,
              load: loadAttachment,
              ...(initiator ? { initiator } : {}),
            }),
          ]
        : [];
      // Escouade (#152) : `run_subagent` décrit pour consulter, quand le tour lit la section.
      const tools = [
        ...(passing.length > 0
          ? [...offered, ...avecLaDescriptionPourConsulter(passing, equipe)]
          : offered),
        ...relire,
      ];
      // Nothing added and nothing narrowed means nothing to rebuild, and reusing the agent already
      // built for this request keeps that path allocation-for-allocation what it was.
      return !model.plan &&
        // Le délai appartient à ce tour. Ne pas le partager avec les autres clones de whole.
        !(
          holdsTools &&
          (runModel.modelStallTimeoutMs || runModel.modelTurnTimeoutMs)
        ) &&
        runModel === model &&
        tools.length === granted.length &&
        passing.length === 0 &&
        // Escouade (#1316) : un outil ajouté peut cacher un outil retiré par la sélection.
        relire.length === 0 &&
        pinned.size === 0 &&
        input.tools.length === 0 &&
        // `whole` carries the computer guidance, and this run holds no computer tool.
        !computerGuidance &&
        !timeZone &&
        !pickedSkill
        ? whole
        : withTools(
            tools,
            input,
            signal,
            pinned,
            runModel,
            timeZone,
            pickedSkill,
            equipe,
            true,
          );
    },
  );
}

/**
 * The tools a run gets for reaching past itself: handing work to another Bot, and asking a person.
 *
 * Given the Bot and the run, because the answers depend on both: which Bots this one has been
 * granted, and how deep the chain it is already part of has gone. Empty means this run reaches
 * nobody, which is the right shape for a deployment with the capability switched off.
 *
 * The two arrive together because a model chooses between them. Offering the way to hand work
 * sideways without the way to stop and ask leaves the model one exit from a decision it cannot make,
 * and it takes it: it asks a Bot that cannot settle the question either.
 */
export type HandoffForRun = (
  botId: string,
  input: RunAgentInput,
) => Promise<readonly GrantedTool[]>;

/**
 * How a deployment narrows a Bot's tools to the ones a run is about. Absent means it does not.
 *
 * Three collaborators rather than one, because they fail differently and are configured in
 * different places: the skills come from the plugin store, the choosing is a model call on the
 * deployment's own key, and the record goes to the audit trail. A deployment missing any of them
 * should lose the narrowing and keep the Bot, which is why `record` is optional and the other two
 * are allowed to throw.
 */
export type ToolSelection = {
  /** What this Bot's granted skills declare. Failure is diagnosed and treated as "no skills". */
  loadSkills: (botId: string) => Promise<SelectableSkill[]>;
  /** Pass one. Ordinary failures skip narrowing; cancellation stops the run. */
  choose: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  /** Writes the discovery row. Never allowed to fail a run. */
  record?: (botId: string, selection: Selection<GrantedTool>) => Promise<void>;
  /** Overrides the default catalogue size below which nothing is narrowed. */
  floor?: number;
};

/**
 * A remote AG-UI agent that states its standing role on every run.
 *
 * This is standard AG-UI middleware rather than a request transformation on one provider's client,
 * so the same coworker works against any endpoint that speaks the protocol. Any copy of the standing
 * message already in the conversation is dropped: the endpoint must receive exactly one, first,
 * however many times the thread has been replayed.
 *
 * The stall watch is not here but in {@link remoteTransport}, on the fetch: this middleware works in
 * AG-UI events and a stall is the absence of one, so the thing that has to be watched is the
 * response body, and the fetch is where this deployment still holds it.
 */
/** The client `@ag-ui/mastra` asks for, taken from its own signature. See `remoteTransport`. */
type MastraClientForBridge = Parameters<
  typeof import("@ag-ui/mastra").getRemoteAgents
>[0]["mastraClient"];

/**
 * How this deployment dials a remote Bot's endpoint.
 *
 * Both kinds come back as an `AbstractAgent`, which is the whole point of putting them here. Every
 * control the wrapper below adds — the standing role, the holdings message, the offered tools, the
 * signed run assertion — is written against that interface, so a Mastra Bot is governed by exactly
 * the same code as an AG-UI one and cannot skip a control by being a different kind. A second
 * wrapper per transport is how that stops being true, silently, three months later.
 *
 * Mastra is reached through `@ag-ui/mastra`, the bridge Mastra and AG-UI maintain between them,
 * rather than through anything written here. A Mastra server speaks its own client protocol, and the
 * mapping from that protocol to AG-UI events belongs to the people who change both ends of it.
 * Imported dynamically so a deployment that registers no Mastra Bot never loads it.
 */
async function remoteTransport(
  agent: RegisteredRemoteAgent,
  stallGuard: StallGuard | undefined,
  agentFetch?: AgentFetch,
  /** Who or what started this run, so a stall is reported against them rather than nobody. */
  initiator?: AuditInitiator,
): Promise<AbstractAgent> {
  // The watch wraps whichever fetch is underneath, so a deployment gets both the stall timeout and
  // the redirect check rather than having to choose.
  const dial = stallGuard
    ? stallGuard.watch(
        { id: agent.id, name: agent.name, ...(initiator ? { initiator } : {}) },
        agentFetch,
      )
    : agentFetch;

  if (agent.type === "remote_ag_ui") {
    return sayingWhenUnreachable(
      withoutGenerativeUIEnvelope(
        heldToToolLimit(
          new HttpAgent({
            url: agent.endpoint,
            agentId: agent.id,
            // The customer's own key, if their agent sits behind one. `HttpAgentConfig` is
            // `{ url, headers?, fetch? }`, verified against @ag-ui/client 0.0.57.
            ...(agent.headers ? { headers: agent.headers } : {}),
            ...(dial ? { fetch: dial } : {}),
          }),
        ),
      ),
      agent,
    );
  }

  const [{ MastraClient }, { getRemoteAgents }] = await Promise.all([
    import("@mastra/client-js"),
    import("@ag-ui/mastra"),
  ]);

  const client = new MastraClient({
    baseUrl: agent.endpoint,
    ...(agent.headers ? { headers: agent.headers } : {}),
    // `MastraClient` types this as the global `fetch`, which carries `preconnect`; the watched fetch
    // is a call signature only, and is never used as anything but a fetch.
    ...(dial ? { fetch: dial as unknown as typeof fetch } : {}),
  });

  const roster = await getRemoteAgents({
    /*
     * The same class, twice, under two names.
     *
     * This server runs zod 4 and `@ag-ui/mastra` depends on zod 3, so the package manager resolves
     * two peer variants of `@mastra/client-js` — identical code at identical version 1.43.0, but
     * two nominal types to TypeScript, which tells them apart by a private field. The cast crosses
     * that and nothing else. It is deliberately written against the bridge's own parameter type, so
     * the day the two versions really do diverge this stops compiling instead of lying.
     *
     * The alternative, forcing zod 4 onto `@ag-ui/mastra` with an override, makes the type error go
     * away by risking a real one at runtime in somebody else's package. Not worth it for a private
     * field.
     */
    mastraClient: client as unknown as MastraClientForBridge,
    /*
     * Mastra scopes its memory by `resourceId`, and this deployment hands it the Bot rather than the
     * person deliberately. History here is ours: it is restored from Intelligence and sanitised
     * before every run, so nothing depends on the endpoint remembering anything. Sending the
     * person's identity would put it on a server this deployment does not run, to drive a feature it
     * does not use, which is the same reason standing instructions stop at the built-in path.
     */
    resourceId: agent.id,
  });

  const picked = pickFromRoster(Object.keys(roster), agent);
  return sayingWhenUnreachable(
    withoutGenerativeUIEnvelope(
      heldToToolLimit(
        quotingConversationSystemRows(roster[picked] as AbstractAgent),
      ),
    ),
    agent,
  );
}

/**
 * A run as an endpoint is sent it, without the browser's generative UI envelope.
 *
 * The browser declares the interface it can draw as `forwardedProps.copilotkit.ui`: the whole
 * component catalog, about 100 KB. It is addressed to the runtime, whose middleware reads it before
 * the run reaches this transport, turns it into the `render_ui` tool and the generative UI guide in
 * `context`, and checks every `render_ui` call against it on the way back. The endpoint gets that
 * tool and that guide either way, so the envelope was the same catalog a second time, on every turn,
 * and was most of what a turn sent. No agent OpenBot runs reads it. The rest of `copilotkit` stays.
 */
function withoutGenerativeUIEnvelope(transport: AbstractAgent): AbstractAgent {
  const run = transport.run.bind(transport);
  const clone = transport.clone.bind(transport);
  return Object.assign(transport, {
    run: (input: RunAgentInput) => {
      const props = input.forwardedProps;
      if (
        !isPlainObject(props) ||
        !isPlainObject(props.copilotkit) ||
        !Object.hasOwn(props.copilotkit, "ui")
      )
        return run(input);
      const { ui: _envelope, ...copilotkit } = props.copilotkit;
      const { copilotkit: _namespace, ...rest } = props;
      return run({
        ...input,
        forwardedProps:
          Object.keys(copilotkit).length > 0 ? { ...rest, copilotkit } : rest,
      });
    },
    clone: () => withoutGenerativeUIEnvelope(clone() as AbstractAgent),
  });
}

/**
 * A run as an endpoint is sent it, never with more tools than one request to a model may carry.
 *
 * The last word, after every middleware has added what it adds, so the count is what reaches the
 * endpoint and, through it, the model: a harness OpenBot installs binds exactly the tools it is sent
 * (`agent-langgraph-agui`'s `bind_tools`; `agent-claude-sdk` adds Claude Code's own only on a
 * provider that documents no count). The Bot's grants are fitted first, where its chosen skills are
 * known (`remoteAgentWithStandingRole`), so this cuts nothing unless that left too little room. What
 * it cuts is an app's tools, the ones least like the person's request (`fitToolLimit`).
 */
function heldToToolLimit(transport: AbstractAgent): AbstractAgent {
  const run = transport.run.bind(transport);
  const clone = transport.clone.bind(transport);
  return Object.assign(transport, {
    run: (input: RunAgentInput) => {
      const tools = input.tools ?? [];
      if (tools.length <= MODEL_TOOL_LIMIT) return run(input);
      const asGranted = tools.map((tool) => {
        const ref = refFromToolName(tool.name);
        return {
          tool,
          granted: {
            name: tool.name,
            description: tool.description ?? "",
            parameters: parametersFor(
              isPlainObject(tool.parameters) ? tool.parameters : {},
            ),
            execute: async () => "",
            // Only an app's tools are named `mcp__<app>__<tool>`; anything else is sent on every step.
            ...(ref ? { ref, searchable: true as const } : { ref: tool.name }),
          } satisfies GrantedTool,
        };
      });
      const kept = new Set(
        fitToolLimit(
          asGranted.map((entry) => entry.granted),
          { limit: MODEL_TOOL_LIMIT, text: askedText(input) },
        ),
      );
      console.warn(
        JSON.stringify({
          type: "tool-limit-trimmed",
          sent: tools.length,
          limit: MODEL_TOOL_LIMIT,
        }),
      );
      return run({
        ...input,
        tools: asGranted
          .filter((entry) => kept.has(entry.granted))
          .map((entry) => entry.tool),
      });
    },
    clone: () => heldToToolLimit(clone() as AbstractAgent),
  });
}

/**
 * What a quoted row says it is. The Claude Agent SDK harness labels its replay the same way.
 * Escouade (#1491) : déclaré dans `approvals/destinataires-ecrits.ts`, qui reconnaît cette ligne
 * pour ne pas compter ses adresses comme écrites par la personne.
 */
const CONVERSATION_ROW_LABEL = CADRE_LIGNE_CITEE;

/**
 * A system row a Mastra Bot would otherwise never see, as a user turn that quotes it.
 *
 * `@ag-ui/mastra` converts user, assistant, developer and tool messages and drops every `system`
 * row. The server's own two, the standing role and the granted-tools summary, reach a Mastra Bot as
 * context instead (`mastraOpenBotContext`), where its harness makes them its instructions, so those
 * are left for the bridge to drop. Every other system row is conversation, not instruction: one a
 * browser inserted (a picked skill's instructions reach the Bot in its standing role instead, see
 * `picked-skill.ts`), the personal-memory records the server quotes as untrusted data. Each now goes where it sat, labelled and quoted as JSON the way
 * agent-claude-sdk/src/replay.py replays one, and never as a `developer` message, which the bridge
 * would turn into a system message.
 */
function quotedConversationRow(message: Message): Message {
  if (message.role !== "system" || claimsServerInstructionId(message)) {
    return message;
  }
  return {
    id: message.id,
    role: "user",
    content: `${CONVERSATION_ROW_LABEL}\n${JSON.stringify({
      id: message.id,
      role: "system",
      content: message.content,
    })}`,
  };
}

/**
 * The Mastra bridge, with a run's other system rows quoted on the way in. See
 * {@link quotedConversationRow}.
 *
 * On the transport rather than in the middleware `remoteAgentWithStandingRole` adds, because
 * personal memory is added by a middleware that runs inside that one: this is the last thing a
 * run's messages pass before the bridge converts them. A clone is wrapped the same way, since the
 * runtime clones the agent before every run.
 */
function quotingConversationSystemRows(bridge: AbstractAgent): AbstractAgent {
  const run = bridge.run.bind(bridge);
  const clone = bridge.clone.bind(bridge);
  return Object.assign(bridge, {
    run: (input: RunAgentInput) =>
      run({ ...input, messages: input.messages.map(quotedConversationRow) }),
    clone: () => quotingConversationSystemRows(clone() as AbstractAgent),
  });
}

/**
 * Which agent on a Mastra server a Bot means.
 *
 * Pure and separate from the dialling so it can be tested without a server, because the failure it
 * prevents is not one a live test would show: picking the wrong agent produces a Bot that answers
 * confidently as somebody else, which reads as a bad model rather than as the misconfiguration it
 * is. Throws rather than guessing, and names what the endpoint does serve, because that is the one
 * fact whoever is reading the error does not have.
 */
export function pickFromRoster(
  served: readonly string[],
  agent: { id: string; remoteAgentId?: string },
): string {
  const wanted = agent.remoteAgentId ?? agent.id;
  if (served.includes(wanted)) {
    return wanted;
  }
  /*
   * One agent and no name asked for is the ordinary single-agent server, and taking it is what was
   * meant. A name that was asked for and is not there is never silently replaced by the only agent
   * present: that turns a typo into a Bot that works and is wrong.
   */
  const only = served.length === 1 ? served[0] : undefined;
  if (!agent.remoteAgentId && only) {
    return only;
  }
  throw new Error(
    `Mastra endpoint for Bot "${agent.id}" serves no agent named "${wanted}". It serves: ${
      served.join(", ") || "none"
    }.`,
  );
}

function remoteAgentWithStandingRole(
  agent: RegisteredRemoteAgent,
  /**
   * The dialled endpoint, already built. See {@link remoteTransport}.
   *
   * Passed in rather than constructed here because building a Mastra transport is asynchronous and
   * this function is not, but the better reason is that it makes the governance below indifferent
   * to the transport: there is one wrapper, and no kind of remote Bot has its own copy of it to
   * drift from.
   */
  remote: AbstractAgent,
  /**
   * What this Bot was granted. Governed vendor and host tools execute through the AG-UI client
   * lifecycle here, where the grant, policy and approval context are. Coordination tools use the
   * signed deployment callback to retain verified delegation and durable person-question routing.
   */
  tools: GrantedTool[] = [],
  signRun?: SignRun,
  /** As for the built-in path: what this deployment connects to, held or not. */
  connectedVendors: readonly string[] = [],
  /**
   * Which of those tools this run is about, decided once the message is known.
   *
   * NARROWED HERE RATHER THAN BY WRAPPING THE AGENT, and the difference is not cosmetic. Middleware
   * registered with `.use()` is applied by `runAgent`, not by `run`: an outer agent that delegated
   * to `remote.run(input)` would skip this whole function's work, and the endpoint would receive a
   * run with no standing role, no holdings message, no tools and no signed assertion. Every one of
   * those is silent — the Bot simply answers worse — so the narrowing goes inside the middleware
   * that is already here.
   *
   * Absent means no narrowing, which is the behaviour every deployment had before this existed.
   */
  narrow?: (input: RunAgentInput, limit: number) => Promise<GrantedTool[]>,
  /*
   * No `agentFetch` and no `initiator` here any more, and they were not dropped: the transport this
   * function used to build itself is now built by `remoteTransport` and handed in as `next`, and
   * that is where both went. Passing them again would be two names for one wiring, and the second
   * one would be the one nothing reads.
   */
  /**
   * How this run's attached files are inlined, applied inside the middleware below for the reason
   * the sanitiser is: `run` skips `.use()`. Absent means nothing is inlined.
   */
  loadAttachment?: LoadAttachment,
  /** How this run records that those files were sent. See {@link buildAgents}. */
  markAttachmentsSent?: MarkAttachmentsSent,
  coordination?: HandoffForRun,
  initiator?: AuditInitiator,
  /** Which runs may hold the Bot's tools. See {@link buildAgents}. */
  holdsTools?: HoldsTools,
  /**
   * The model and effort this run answers on, for a harness this deployment runs that takes them
   * (`takesModelChoice`). Sent as `forwardedProps.openbotModel`, and the model's `label` named in
   * the standing role (`modelGuidance`). Absent for every other remote Bot, which picks its own
   * model, so OpenBot names none.
   */
  chooseModel?: (input: RunAgentInput) => Promise<
    | {
        model: string;
        reasoningEffort?: string;
        /** What the composer's model picker calls it. Never sent on `openbotModel`. */
        label?: string;
      }
    | undefined
  >,
  /** Who answered, by Bot id, for another Bot's answer in this one's thread. See {@link buildAgents}. */
  botNames: ReadonlyMap<string, string> = new Map(),
  /**
   * The Bot on OpenBot's own runner, which answers every run the runtime makes for itself instead of
   * the endpoint. Absent, those runs go to the endpoint holding nothing. See `answersOwnRunsHere`.
   */
  answerOwnRuns?: () => Promise<AbstractAgent>,
  /**
   * Who serves this deployment's model, for a harness this deployment runs. A Bot somebody else runs
   * may be on any provider, so its refusals name the provider only when its own words do.
   */
  ourProvider?: RefusingProvider,
  /**
   * What the Bot is told for the skill a run's message picked, among the ones it holds. Put in the
   * standing role, the one message every harness reads as this deployment's instructions: a system
   * row the browser sent is read there as conversation data. Absent when the Bot holds no skill.
   * See `picked-skill.ts`.
   */
  pickedSkillFor?: (input: RunAgentInput) => string | undefined,
  /** The apps this Bot holds, as they stand for the person asking. See `grantedToolGuidance`. */
  apps?: readonly BotApp[],
) {
  const holds = (input: RunAgentInput) => !holdsTools || holdsTools(input);
  /*
   * What this Bot holds, as a second standing message.
   *
   * Beside the role rather than inside it, because the role comes from the package and this comes
   * from the grants: they change for different reasons and at different times. Sent on every run for
   * the same reason the tools are, so switching a connector on reaches the next run.
   *
   * The remote path needs this more than the built-in one, not less. A framework Bot is handed the
   * tools as an offer and decides for itself what to call, with `computerGuidance` as its whole
   * prompt — a page about the browser that mentions connectors nowhere. That is the Bot that browsed
   * to drive.google.com holding four Drive tools.
   *
   * Built from the tools this run was offered, so a narrowed run is never told it can call a tool it
   * was not sent. What it holds and was not offered is counted beside its system as offered on a turn
   * that needs it: left out, a Bot offered Parallel's feedback tool and not its search told the
   * person it could not search and that an administrator could grant it.
   */
  const holdingsMessageFor = (offered: GrantedTool[], held: boolean) => {
    const sent = new Set(offered.map((tool) => tool.name));
    // A run the runtime makes for itself holds nothing, now or later. See `isAskedRun`.
    const notOffered = held ? tools.filter((tool) => !sent.has(tool.name)) : [];
    const holdings = grantedToolGuidance(
      [...offered, ...notOffered],
      connectedVendors,
      undefined,
      apps,
      new Set(notOffered.map((tool) => tool.name)),
    );
    return holdings
      ? {
          id: `${GRANTED_TOOLS_ID_PREFIX}${agent.id}`,
          role: "system" as const,
          content: holdings,
        }
      : null;
  };

  const runWith = (
    tools: GrantedTool[],
    input: RunAgentInput,
    next: AbstractAgent,
    /** Escouade (#622) : l'arrêt de ce run, pour les outils que ce côté exécute. */
    arret: ArretDuRun,
  ) => {
    const holdingsMessage = holdingsMessageFor(tools, holds(input));
    /*
     * Not signed for a run the runtime makes for itself: the statement is what the Bot hands back to
     * call a tool here, and that run holds none. See `isAskedRun`.
     */
    const held = holds(input);
    const runAssertion =
      signRun && held
        ? signRun(
            agent.id,
            input.runId,
            input.threadId,
            input.forwardedProps?.openbotRun,
            // Escouade (#83) : la chaîne que le serveur a posée sur ce tour, signée avec le reste.
            chaineDesProps(input.forwardedProps),
          )
        : undefined;
    // Governed vendor/host calls use the actual AG-UI client lifecycle, so approvals capture
    // the provider's toolCallId, messages and state. Questions also need this fallback for
    // harnesses that return AG-UI calls rather than executing signed deployment callbacks.
    // Their handler still performs coordination authorization; backend results are not repeated.
    const clientTools = tools.filter(
      (tool) =>
        typeof tool.execute === "function" && tool.name !== "message_bot",
    );
    const clientNames = new Set(clientTools.map((tool) => tool.name));
    // Callback-capable harnesses must retain their signed question route. The client
    // fallback above only executes unanswered calls, so these lists may overlap.
    const deploymentTools = tools
      .filter(
        (tool) => tool.name === "ask_person" || !clientNames.has(tool.name),
      )
      .map((tool) => tool.name);
    /*
     * What this side answers when the endpoint hands a call back unanswered.
     *
     * Coordination as well, because not every endpoint can call back. The Claude Agent SDK harness
     * (the Claude-plan starter Bot) runs every tool it is offered as a client tool: it streams the
     * call and ends its run for the caller to answer. Its `ask_person` then reached the browser,
     * which only draws that tool, so no question was saved, the person saw no notice, and the reply
     * they typed was sent as the unanswered call's "interrupted" result and lost. An endpoint that
     * does call back answers the call in its own stream, and the middleware leaves an answered call
     * alone, so nothing is asked or handed on twice.
     */
    const answeredHere = tools.filter(
      (tool) => typeof tool.execute === "function",
    );
    const forwardedProps = {
      ...(isPlainObject(input.forwardedProps) ? input.forwardedProps : {}),
      openbotBotId: agent.id,
      /*
       * Which of those tools this deployment runs, as opposed to the surface.
       *
       * `tools` mixes two kinds that a name cannot tell apart: the Bot's grants, which execute
       * here through the policy and the audit trail, and the components the browser draws. A Bot
       * that ran the second kind through this deployment asked it to execute a chart, was told it
       * could not, and then apologised to the person for not showing the chart that was on screen
       * in front of them. Only this side knows which is which, so only this side can say.
       */
      openbotDeploymentTools: deploymentTools,
      /*
       * This deployment's own statement of what this run is.
       *
       * Signed, short-lived, and naming the Bot and the person. The agent hands it back when it
       * calls a tool, and that is where the Bot and the actor come from: its own token says which
       * agent is calling, and this says who it is calling for. Neither is taken from the request
       * body any more, which is what used to make the audit trail forgeable by anything holding
       * one shared secret.
       */
      ...(runAssertion
        ? { openbotRun: runAssertion }
        : /*
           * Absent means this deployment cannot sign, so the agent is given nothing to hand back
           * and its tool calls will be refused. That is the right direction to fail: a Bot that
           * cannot prove whose run it is should not be spending anybody's grants.
           */
          {}),
    };
    // Nor one it carried in: a statement copied from another run would still be accepted.
    if (!held) delete forwardedProps.openbotRun;
    // The model is this deployment's decision, never the request's. Set below when it applies.
    delete (forwardedProps as Record<string, unknown>).openbotModel;
    /*
     * The same guard a built-in Bot gets in `BuiltInAgentWithSaneHistory`, applied here because a
     * remote Bot never passes through it: this middleware is the last thing between the browser's
     * `input.messages` and the endpoint. A framework at the other end that converts with the same
     * SDK refuses a dangling call for the same reason, and one that does not would still be
     * shown a call nothing is going to answer. Done inside the middleware rather than by wrapping
     * the agent, for the reason given above `remoteAgentWithStandingRole`: `run` skips `.use()`.
     */
    const answeredByResume = new Set(
      (input.resume ?? []).map((entry) => entry.interruptId),
    );
    /*
     * Every incoming message with a server instruction id goes, not only exact copies of this run's
     * two: the endpoint may give those ids system-prompt authority, and a lookalike, another Bot's
     * role, or a holdings message on a run that holds nothing must not borrow it. See
     * `claimsServerInstructionId`.
     */
    const history = sanitizeSeededHistory(
      input.messages.filter((message) => !claimsServerInstructionId(message)),
      answeredByResume,
    );
    /*
     * And the attached files, inlined here for the same reason that guard is here: this middleware
     * is the last thing between the browser's `input.messages` and the endpoint, and `run` skips
     * `.use()`. Left alone, a file reaches the endpoint as an `/api/attachments/<id>` URL on a
     * server that holds no session here and cannot fetch it, so the Bot answers about a file it
     * never received.
     *
     * ALONGSIDE THE SANITISER, NOT INSTEAD OF IT. One drops what the provider is going to refuse;
     * this puts in front of the model what the person actually attached.
     *
     * Then the images a tool handed back, for the same endpoint that cannot open a storage link
     * either; see `tool-images.ts`.
     */
    return lanceAvecLesPieces(
      async () => {
        const historique: Promise<HistoriquePret> = loadAttachment
          ? inlineAttachments(
              history,
              loadAttachment,
              // The conversation this run is in, which is what decides whose files it may reach.
              input.threadId,
              markAttachmentsSent,
              // Escouade (#1316) : la note dit comment relire un classeur joint si ce tour le peut.
              tools.some((tool) => tool.name === READ_ATTACHED_SPREADSHEET),
              tools.some((tool) => tool.name === READ_ATTACHED_TEXT),
            )
          : Promise.resolve({ messages: history });
        const [pret, chosen] = await Promise.all([
          historique,
          chooseModel?.(input),
        ]);
        return {
          ...pret,
          messages: await inlineToolImages(pret.messages),
          chosen,
        };
      },
      ({ messages, chosen }) => {
        // The harness is sent the model and effort; the name is for the Bot, in its role below.
        const label = chosen?.label;
        const chosenModel = chosen && {
          model: chosen.model,
          ...(chosen.reasoningEffort
            ? { reasoningEffort: chosen.reasoningEffort }
            : {}),
        };
        /*
         * The standing role with what day it is, in the person's time zone when this run carries it,
         * as the last paragraph. A Bot at another endpoint is told the date the way a built-in one
         * is (`todayGuidance`), and in the one message every framework reads as its instructions:
         * told nothing, the Claude Agent SDK harness answered "tomorrow" for the day after the
         * person's. Only the day, so the role still changes once a day at most.
         *
         * Before it, the model this run is sent, where this deployment chose it: the role's first
         * line names the framework ("Powered by ..."), and the Bot is told its model the way a
         * built-in one is (`modelGuidance`). A Bot that picks its own model is told none.
         */
        /*
         * And after the date, because it changes with the message, the skill the person picked for
         * this one. Not for a run the runtime makes for itself, which holds nothing of the Bot's.
         */
        const pickedSkill = held ? pickedSkillFor?.(input) : undefined;
        const standingMessage = {
          ...agent.standingMessage,
          content: [
            agent.standingMessage.content,
            /*
             * A routine firing on a Bot that runs elsewhere is unattended too, and told so the way
             * a built-in Bot is. A check-in never reaches here: it runs on OpenBot's own runner.
             */
            ...promptSection("run_mode", runModeGuidance(runModeOf(initiator))),
            /*
             * A multi-part routine's checklist, worded as a built-in Bot's is (`firingChecklist`).
             * Here rather than on the firing itself, which a harness can echo back into the
             * conversation. Only the words: this deployment cannot hold a loop it does not run to
             * closing it.
             */
            ...promptSection(
              "routine_checklist",
              // Escouade (#1848) : celle du passage repris, pas d'un passage lancé depuis.
              routineChecklistOf(
                jusquAuPassage(messages, input.forwardedProps),
              ),
            ),
            ...promptSection(
              "model_and_date",
              [
                ...(label ? [modelGuidance(label)] : []),
                todayGuidance(new Date(), runTimeZone(input.forwardedProps)),
              ].join("\n\n"),
            ),
            ...promptSection("picked_skill", pickedSkill),
          ].join("\n\n"),
        };
        const prepared: RunAgentInput = {
          ...input,
          messages: [
            standingMessage,
            ...(holdingsMessage ? [holdingsMessage] : []),
            /*
             * Another Bot's answer as that Bot's words, after the sanitiser and the attachments as
             * on the built-in path. See `bot-answers.ts`.
             */
            // Escouade (#1848) : l'étape qu'une carte vient de répondre, lue en dernier.
            ...etapeRepriseEnDernier(
              attributeBotAnswers(messages, botNames),
              answeredByResume,
            ),
          ],
          /*
           * The Bot's own grants, added to whatever the surface offered.
           *
           * Sent on every run rather than configured once on the endpoint, because a grant an
           * administrator adds or revokes has to apply to the next run and the endpoint is somebody
           * else's process.
           */
          tools: [
            ...(input.tools ?? []),
            ...tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              parameters: z.toJSONSchema(tool.parameters) as Record<
                string,
                unknown
              >,
            })),
          ],
          context:
            agent.type === "remote_mastra"
              ? [
                  ...callerMastraContext(input.context ?? []),
                  ...mastraOpenBotContext({
                    standingMessage,
                    holdingsMessage,
                    botId: agent.id,
                    deploymentTools,
                    runAssertion,
                  }),
                ]
              : input.context,
          // Who the Bot is calling back as, so the audit row names it rather than "an agent".
          forwardedProps: chosenModel
            ? { ...forwardedProps, openbotModel: chosenModel }
            : forwardedProps,
        };
        if (answeredHere.length === 0) return next.run(prepared);
        return new HeadlessToolsMiddleware(
          answeredHere.map((tool) => ({
            definition: {
              name: tool.name,
              description: tool.description,
              parameters: z.toJSONSchema(tool.parameters) as Record<
                string,
                unknown
              >,
            },
            ...(tool.concurrent ? { concurrent: true } : {}),
            execute: (args, context) => tool.execute(args, context),
          })),
          initiator,
          /*
           * Escouade (#622) : le drapeau d'arrêt du tour sans navigateur (#603), ici aussi. Le Stop
           * d'une personne n'atteint que le pas en cours du collègue IA (`abortRun`) : pendant qu'un
           * outil accordé s'exécute ici, entre deux pas, il n'y en a pas. Sans ce drapeau, l'appel
           * suivant du même pas partait une fois l'outil fini, et un collègue IA Mastra était rappelé
           * pour le pas suivant.
           */
          arret.demande,
          arret.parUnePersonne,
        ).run(prepared, next);
      },
    );
  };

  /*
   * The tools a run gains after this middleware, so the Bot's grants leave room for them: the
   * generative UI tool the runtime makes from the browser's catalog.
   */
  const toolsAddedAfter = (input: RunAgentInput) =>
    isPlainObject(input.forwardedProps) &&
    isPlainObject(input.forwardedProps.copilotkit) &&
    Object.hasOwn(input.forwardedProps.copilotkit, "ui")
      ? 1
      : 0;

  /*
   * Deferred, because choosing the tools is a model call and middleware has to answer with a stream
   * straight away. `defer` puts the work on the subscription, which is where the run actually
   * begins, so nothing happens until somebody is listening and a retried run chooses again.
   */
  return new CloningRemoteAgent(remote, (target) => {
    /*
     * Escouade (#622) : les arrêts des runs de cet agent. `target` est l'agent que le runner tient :
     * le clone que le runtime fait pour chaque run du navigateur, l'agent du tour pour un tour du
     * serveur. Voir `suivreLesArrets`.
     */
    const arretDuRun = suivreLesArrets(target);
    target.use((input, next) => {
      // L'arrêt de ce run, même demandé avant qu'il ne commence, et oublié à sa fin (#665).
      const arret = arretDuRun();
      /*
       * Escouade (#665) : UN RUN DÉJÀ ARRÊTÉ NE PART PAS. Une pause peut tomber pendant que le
       * runner lance le run, avant que cette chaîne ne l'atteigne : elle interrompt un agent qui n'a
       * pas encore de pas en cours, et un collègue IA Mastra serait appelé quand même. Avec des
       * outils accordés, `HeadlessToolsMiddleware` lit l'arrêt avant le premier pas ; sans eux, rien
       * d'autre ne le lit. Le flux finit sans événement, comme un pas que l'arrêt coupe : le runner
       * clôt le run arrêté.
       */
      if (arret.demande()) {
        arret.fini();
        return EMPTY;
      }
      // First, so the endpoint is never dialled for it. The middleware the runtime adds after this
      // one serves the endpoint's run and is skipped with it.
      if (answerOwnRuns && !holds(input))
        return defer(() => from(answerOwnRuns())).pipe(
          switchMap((own) => own.run(input)),
          finalize(arret.fini),
        );
      const stream = defer(() =>
        from(
          holds(input)
            ? (coordination?.(agent.id, input) ?? Promise.resolve([])).then(
                async (coordinationTools) => {
                  /*
                   * Escouade (#1316) : l'outil qui relit un classeur joint, pour ce tour seulement,
                   * répondu ici par `HeadlessToolsMiddleware` comme les accès accordés. Voir
                   * `channels/classeur-joint.ts`.
                   */
                  const relire = loadAttachment
                    ? [
                        ...attachedSpreadsheetTools({
                          messages: input.messages,
                          threadId: input.threadId,
                          load: loadAttachment,
                          reader: loadAttachment.reader,
                          ...(initiator ? { initiator } : {}),
                        }),
                        // Escouade (#1403) : et celui qui relit un fichier texte joint.
                        ...attachedTextTools({
                          messages: input.messages,
                          threadId: input.threadId,
                          load: loadAttachment,
                          ...(initiator ? { initiator } : {}),
                        }),
                      ]
                    : [];
                  /*
                   * What the browser offers and the coordination tools are always sent, so the
                   * Bot's own grants get what is left of what one request may carry. See
                   * `fitToolLimit`.
                   */
                  const limit =
                    MODEL_TOOL_LIMIT -
                    (input.tools?.length ?? 0) -
                    coordinationTools.length -
                    relire.length -
                    toolsAddedAfter(input);
                  const offered = narrow
                    ? await narrow(input, limit)
                    : fitToolLimit(tools, {
                        limit,
                        text: askedText(input),
                      });
                  return [...offered, ...coordinationTools, ...relire];
                },
              )
            : // A run the runtime makes for itself is offered none of them. See `isAskedRun`.
              Promise.resolve([]),
        ).pipe(switchMap((offered) => runWith(offered, input, next, arret))),
      );
      const owned =
        !!process.env.MANAGED_AGENT_TOKEN &&
        agent.headers?.["x-openbot-agent-token"] ===
          process.env.MANAGED_AGENT_TOKEN &&
        [
          process.env.PICKED_HARNESS_URL,
          process.env.MANAGED_AGENT_AG_UI_URL,
        ].some(
          (url) =>
            url?.replace(/\/$/, "") === agent.endpoint.replace(/\/$/, ""),
        );
      // Outside the connection observer, which reads the provider's own words. See
      // `provider-refusal.ts`.
      return sayingProviderRefusals(
        owned ? observeModelConnection(stream) : stream,
        agent,
        owned ? ourProvider : undefined,
      ).pipe(finalize(arret.fini));
    });
  });
}

/**
 * Escouade (#193) : les descriptions du contexte que le serveur donne à un collègue IA Mastra, sans
 * nom de produit. Exportées pour `server/tests/tool-selection.integration.test.ts`.
 */
export const MASTRA_CONTEXT = {
  standingRole: "Standing role",
  grantedTools: "Granted tools guidance",
  botId: "Bot id",
  deploymentTools: "Deployment tools",
  runAssertion: "Signed run assertion",
} as const;

/**
 * Les noms d'avant #193. Toujours réservés : une conversation ancienne qui les rejoue, ou un appelant
 * qui les forge, ne les fait pas passer pour ceux du serveur.
 */
export const FORMER_MASTRA_CONTEXT_DESCRIPTIONS = [
  "OpenBot standing role",
  "OpenBot granted tools guidance",
  "OpenBot Bot id",
  "OpenBot deployment tools",
  "OpenBot signed run assertion",
] as const;

const RESERVED_MASTRA_CONTEXT_DESCRIPTIONS: ReadonlySet<string> = new Set([
  ...Object.values(MASTRA_CONTEXT),
  ...FORMER_MASTRA_CONTEXT_DESCRIPTIONS,
]);

function callerMastraContext(context: AgentContext[]): AgentContext[] {
  return context.filter(
    (entry) => !RESERVED_MASTRA_CONTEXT_DESCRIPTIONS.has(entry.description),
  );
}

function mastraOpenBotContext({
  standingMessage,
  holdingsMessage,
  botId,
  deploymentTools,
  runAssertion,
}: {
  standingMessage: StandingRoleMessage;
  holdingsMessage: StandingRoleMessage | null;
  botId: string;
  deploymentTools: string[];
  runAssertion: string | undefined;
}): AgentContext[] {
  return [
    {
      description: MASTRA_CONTEXT.standingRole,
      value: standingMessage.content,
    },
    ...(holdingsMessage
      ? [
          {
            description: MASTRA_CONTEXT.grantedTools,
            value: holdingsMessage.content,
          },
        ]
      : []),
    {
      description: MASTRA_CONTEXT.botId,
      value: botId,
    },
    {
      description: MASTRA_CONTEXT.deploymentTools,
      value: JSON.stringify(deploymentTools),
    },
    ...(runAssertion
      ? [
          {
            description: MASTRA_CONTEXT.runAssertion,
            value: runAssertion,
          },
        ]
      : []),
  ];
}

export async function resolveRuntimeAgents(
  loadAgents: () => Promise<RegisteredAgent[]>,
  model: RuntimeModel,
  resolveModelApiKey: () => Promise<string | null>,
  stallGuard?: StallGuard,
  loadTools?: LoadToolsForBot,
  signRun?: SignRun,
  computerGuidance?: ComputerGuidance,
  loadVendors?: () => Promise<readonly string[]>,
  selection?: ToolSelection,
  agentFetch?: AgentFetch,
  /** How a run gets its tool for handing work on. Absent means no Bot is offered one. */
  handoff?: HandoffForRun,
  /**
   * Build only this one, when the caller wants only this one.
   *
   * A hop delivery and a routine's turn each want a single Bot, and both were resolving the whole
   * roster to reach it: every registered Bot constructed, and a granted-tools query for each, with
   * all but one thrown away. On a hop that is paid again on every retry. The roster is still LOADED
   * in full, because which Bots exist for this person is what decides whether the one asked for is
   * theirs to see at all; what narrows is what gets built.
   */
  onlyBotId?: string,
  /**
   * The standing instructions of the person this build is for.
   *
   * Appended after `onlyBotId` rather than beside the other per-person collaborators, because these
   * are positional and moving one shifts every existing call site by one.
   */
  loadInstructions?: LoadInstructions,
  /** Appended after `loadInstructions`, for the positional reason it gives. */
  initiator?: AuditInitiator,
  /**
   * How a message's attached files are put in front of the model. Appended after `initiator`, for
   * the same positional reason. Absent means nothing is inlined, which is what every deployment did
   * before this existed.
   */
  loadAttachment?: LoadAttachment,
  /**
   * How a send is recorded against the files it carried. Appended after `loadAttachment`, for the
   * same positional reason. Absent means nothing is recorded.
   */
  markAttachmentsSent?: MarkAttachmentsSent,
  loadPersonalMemory?: LoadPersonalMemory,
  /** Appended after `loadPersonalMemory`, for the positional reason `loadInstructions` gives. */
  recordToolLimitRefusal?: RecordToolLimitRefusal,
  /** After `recordToolLimitRefusal`, for the same positional reason. See {@link buildAgents}. */
  holdsTools?: HoldsTools,
  /**
   * The model the person picked for the conversation a run answers in. Appended last for the
   * positional reason `loadInstructions` gives. Absent, every run uses the deployment's model.
   */
  pickedModel?: PickedModel,
  /** Appended last for the positional reason `loadInstructions` gives. See {@link buildAgents}. */
  loadApps?: LoadAppsForBot,
  /** Escouade : après `loadApps`, pour la même raison. See {@link buildAgents}. */
  loadPersonalSkills?: LoadPersonalSkills,
  /** Escouade (#428) : après `loadPersonalSkills`, pour la même raison. See {@link buildAgents}. */
  remise?: RemiseEntreDeuxPas,
  /** Escouade (#429) : après `remise`, pour la même raison. See {@link buildAgents}. */
  reactions?: ReactionsPourLesCollegues,
): Promise<Record<string, AbstractAgent>> {
  const all = await loadAgents();
  if (all.length === 0) {
    throw new Error(
      "No agents are registered. Add one to the tenant package or the agents table.",
    );
  }
  const registered =
    onlyBotId === undefined
      ? all
      : all.filter((agent) => agent.id === onlyBotId);
  // Not an error: a caller asking for a Bot this person cannot see gets an empty result and decides
  // what that means, exactly as it would have from a roster that did not contain it.
  if (registered.length === 0) return {};

  /*
   * Escouade (#175) : une clé sans l'adresse de son fournisseur n'est pas rendue. Le roster se
   * construit quand même, pour les collègues IA distants, et chaque tour d'un collègue IA intégré
   * est refusé avec le texte du refus (`keyRefusal`).
   */
  let apiKey: string | null = null;
  let keyRefusal: string | undefined;
  if (
    registered.some(
      (agent) =>
        agent.type === "built_in" || answersOwnRunsHere(agent, holdsTools),
    )
  ) {
    try {
      apiKey = await resolveModelApiKey();
    } catch (error) {
      if (!(error instanceof ModelAddressMissingError)) throw error;
      keyRefusal = error.message;
    }
  }
  return buildAgents(
    registered,
    keyRefusal ? { ...model, keyRefusal } : model,
    apiKey,
    stallGuard,
    loadTools,
    signRun,
    computerGuidance,
    loadVendors,
    selection,
    agentFetch,
    handoff,
    loadInstructions,
    initiator,
    loadAttachment,
    markAttachmentsSent,
    loadPersonalMemory,
    recordToolLimitRefusal,
    holdsTools,
    pickedModel,
    // Every Bot this person has, not only the one being built: an answer in its thread can be any
    // of theirs.
    new Map(all.map((agent) => [agent.id, agent.name])),
    loadApps,
    loadPersonalSkills,
    remise,
    reactions,
  );
}

/**
 * Escouade (#429) : où un collègue IA intégré pose ses réactions sur les messages de la personne, par
 * l'identifiant du collègue IA (`toolkit/src/copilotkit/reactions.ts`, `channels/reactions.ts`).
 */
export type ReactionsPourLesCollegues = (
  agentId: string,
) => ReactionsDuCollegue;

/**
 * The model the person picked for the conversation this run answers in, already checked against
 * what the deployment offers, or undefined for the configured one. Read by the server from its own
 * record of the pick (`channels/model-choice.ts`), never from anything the request carries.
 */
export type PickedModel = (
  input: RunAgentInput,
) => Promise<RunChoice | undefined>;

/**
 * The model and effort one run of a Bot uses: the person's pick for this conversation, or the
 * default, which is the middle of the provider's current line (`model-catalogue.ts`).
 *
 * Decided here, on the server, and never by the runtime's own `forwardedProps.model` override. That
 * one takes any `provider/model` string from the browser and sends it with this deployment's key,
 * past the allowlist and past the tool-search wrapper this file puts around the model. Here the pick
 * comes from the server's own record and goes through the same configuration as the default.
 *
 * A plan's harness is sent the model only when it came from the plan's own listing, so a plan is
 * never handed the deployment's configured model name on a guess. See {@link planChoice}.
 */
export async function modelForRun(
  model: RuntimeModel,
  input: RunAgentInput,
  pickedModel: PickedModel | undefined,
): Promise<RuntimeModel> {
  if (!pickedModel) return model;
  const choice = await pickedModel(input);
  if (!choice) return model;
  if (model.plan && !choice.listed) return model;
  // The deployment's own model still gets its name, so the Bot can say what it runs on.
  const label = choice.label ? { label: choice.label } : {};
  if (choice.model === model.defaultModel && !choice.effort && !model.plan)
    return { ...model, ...label };
  return {
    ...model,
    defaultModel: choice.model,
    listed: choice.listed,
    ...label,
    ...(choice.effort ? { effort: choice.effort } : {}),
  };
}

/**
 * One line per run naming the model and effort it was sent, so an operator can see what a
 * conversation actually ran on. Ids only: never the prompt, the person, or a credential.
 */
function logRunModel(
  agentId: string,
  input: RunAgentInput,
  model: string,
  effort: string | undefined,
  via: { plan?: string; harness?: boolean },
): void {
  console.info(
    JSON.stringify({
      type: "run-model",
      agentId,
      runId: input.runId,
      model,
      effort: effort ?? null,
      ...(via.plan ? { plan: via.plan } : {}),
      ...(via.harness ? { harness: true } : {}),
    }),
  );
}

/**
 * What a harness is told to run on: the model and effort, as `forwardedProps.openbotModel`. Only
 * for a model that came from a listing, so the harness's own fallback applies otherwise.
 */
export function planChoice(
  model: RuntimeModel,
): { model: string; reasoningEffort?: string } | undefined {
  if (!model.listed) return undefined;
  return {
    model: model.defaultModel,
    ...(model.effort ? { reasoningEffort: model.effort } : {}),
  };
}

/**
 * How a built-in Bot's effort reaches the model: the AI SDK's own provider option, which the
 * Responses API sends as `reasoning.effort`, Chat Completions (any OpenAI-compatible endpoint,
 * Google's and xAI's included) as `reasoning_effort`, and Anthropic as `output_config.effort`.
 */
export function effortProviderOptions(
  model: RuntimeModel,
): Record<string, Record<string, string>> | undefined {
  if (!model.effort) return undefined;
  return model.provider === "anthropic"
    ? { anthropic: { effort: model.effort } }
    : { openai: { reasoningEffort: model.effort } };
}

/** What one Bot may call, for the person whose request this is. */
export type LoadToolsForBot = (botId: string) => Promise<GrantedTool[]>;

/**
 * The apps one Bot holds, each as it stands for the person a run is for. Per person for the reason
 * {@link LoadToolsForBot} is: whether Gmail is connected is that person's fact, not the Bot's.
 */
export type LoadAppsForBot = (botId: string) => Promise<readonly BotApp[]>;

/**
 * Writes the row for a run refused before its model call because it would have sent more tools
 * than the provider accepts. Bound to the person asking, like {@link LoadToolsForBot}. Never
 * allowed to change the refusal: a failure is logged and the person still gets the sentence.
 */
export type RecordToolLimitRefusal = (
  botId: string,
  refused: { tools: number; limit: number; provider: string },
) => Promise<void>;

/**
 * The deployment's signed statement of what a run is, for the agent that will run it.
 *
 * A closure rather than a key passed down, so the encryption key stays in the module that owns
 * configuration and this one never holds a secret. Shaped like `LoadToolsForBot` on purpose: both are
 * per-actor facts resolved once per request and asked per Bot.
 */
export type SignRun = (
  botId: string,
  runId: string,
  /** Which conversation, so a Bot handing work on cannot choose where the answer lands. */
  threadId: string,
  /** A prior signed delegation, verified by the deployment signer before being preserved. */
  previousAssertion?: unknown,
  /** Escouade (#83) : la chaîne de la demande que ce tour sert, posée par le serveur. */
  chaine?: string,
) => string;

/** Who is asking. Agent visibility is decided per person, so a run has to know this first. */
export type IdentifyActor = (request: Request) => Promise<AgentActor>;

/** Loads exactly the agents one person may see, already carrying their standing roles. */
export type LoadAgentsForActor = (
  actor: AgentActor,
) => Promise<RegisteredAgent[]>;

/** Whether one run on a Bot may hold the Bot's tools. See {@link isAskedRun}. */
export type HoldsTools = (input: RunAgentInput) => boolean;

/**
 * Where a run says somebody asked for it: on its forwardedProps, written by {@link markAskedRun}.
 *
 * The CopilotKit runtime also runs a Bot for itself, on the same agents. It names a new conversation
 * by building the conversation's Bot again and running it in-process on a title prompt, with
 * forwardedProps of its own making (`{}`), and it answers `agent/<id>/suggest` by running the Bot on
 * whatever the caller sent. Nobody asked for either run and nobody sees either, so neither may hold
 * the Bot's tools. Holding them, a naming run was seen to start a subagent, which acts with every
 * permission the Bot has, and to keep it writing after the person had pressed Stop.
 *
 * A mark this deployment writes on the runs it accepted, not a shape of the runtime's own runs
 * recognised, so it fails closed: a run the runtime starts for some reason added later holds nothing
 * either. And always written, unlike the product telemetry context a run may also carry, which is
 * absent whenever that telemetry is off.
 */
export const ASKED_RUN = "openbotAskedRun";

/** A run somebody asked for, as {@link ASKED_RUN} says. No other run holds the Bot's tools. */
export function isAskedRun(input: RunAgentInput): boolean {
  return (
    isPlainObject(input.forwardedProps) &&
    input.forwardedProps[ASKED_RUN] === true
  );
}

/**
 * The runtime's run route, marked as a run somebody asked for, and a suggestion's claim to be one
 * taken off. Those two are the routes that run a Bot on a body the caller wrote. The mark is set
 * whatever the caller sent under it, so only this deployment ever writes it; the runtime's own runs
 * build their input themselves and never carry it. Undefined leaves the request as it came.
 */
export async function markAskedRun(
  request: Request,
  route: { method: string },
): Promise<Request | undefined> {
  const run = route.method === "agent/run";
  if (!run && route.method !== "agent/suggest") return;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    // Not a body the runtime can run, so there is no run to mark: it is refused as it is.
    return;
  }
  if (!isPlainObject(body)) return;
  const { [ASKED_RUN]: claimed, ...forwardedProps } = isPlainObject(
    body.forwardedProps,
  )
    ? body.forwardedProps
    : {};
  if (!run && claimed === undefined) return;
  return new Request(request, {
    body: JSON.stringify({
      ...body,
      forwardedProps: run
        ? { ...forwardedProps, [ASKED_RUN]: true }
        : forwardedProps,
    }),
  });
}

/**
 * Escouade (#2195) : le collègue IA que nomme l'adresse d'une requête au runtime, le même que lit son
 * routeur (`core/fetch-router`) : `/agent/<id>/run`, `/connect`, `/suggest` et `/stop/<fil>`.
 * Le runtime demande tous les collègues IA de la personne, puis n'en garde qu'un : les autres étaient
 * construits, avec tous leurs outils, à chaque message et à chaque ouverture d'une conversation.
 *
 * Une adresse d'une autre forme rend `undefined`, et ils sont tous construits, comme avant.
 */
export function collegueDeLaRequete(request: Request): string | undefined {
  const id = /\/agent\/([^/]+)\/(?:run|connect|suggest|stop\/[^/]+)\/?$/.exec(
    new URL(request.url).pathname,
  )?.[1];
  if (id === undefined) return undefined;
  try {
    return decodeURIComponent(id);
  } catch {
    return undefined;
  }
}

/** Escouade (#2195) : la requête du navigateur qui ne demande que la liste, `GET …/info`. */
function demandeLaListe(request: Request): boolean {
  return (
    request.method === "GET" && /\/info\/?$/.test(new URL(request.url).pathname)
  );
}

/**
 * Build the runtime's per-request agent factory.
 *
 * Resolution is per request, not per boot, because who may run a coworker is a property of the
 * person asking: a private coworker must be absent for everybody else, and a role edited a moment
 * ago must apply to the next run without a restart. Both fall out of rebuilding the map here.
 *
 * The runtime runs what this returns for the person's request and for itself (see
 * {@link isAskedRun}), so only a run somebody asked for holds the Bot's tools. Every other way this
 * deployment builds a Bot, a headless turn, a hop, a routine, a subagent, runs only what it asked for
 * and is built without that condition.
 */
export function createRequestAgents(
  identifyActor: IdentifyActor,
  resolver: ActorAgentResolver,
) {
  return async ({ request }: { request: Request }) =>
    resolver.resolveAgentsForActor(
      await identifyActor(request),
      { holdsTools: isAskedRun, listeSeulement: demandeLaListe(request) },
      collegueDeLaRequete(request),
    );
}

/**
 * The runtime half of a Bot drawing an A2UI 1.0 interface (`render_ui`).
 *
 * Both settings are explicit, because left out each is decided by the browser. `generativeUI`
 * omitted applies to any run whose request carries a catalog, so `false` is what keeps a stale or
 * hand-built client from switching a deployment's opt-out back on. `true` is safe on a run without
 * one: the middleware passes it through untouched.
 *
 * The older A2UI middleware stays off either way: it streams A2UI 0.9 surfaces, and the browser no
 * longer registers the catalog that drew them.
 *
 * Escouade (#490) : l'interface écrite en HTML (`openGenerativeUI`, plus bas) suit son propre
 * interrupteur, `generativeHtml`, et non celui des interfaces A2UI. Absente, le runtime n'annonce
 * pas `openGenerativeUIEnabled` au navigateur (`/api/copilotkit/info`), qui ne dessine alors aucune
 * interface en HTML.
 */
export function generativeUiMiddlewares(config: {
  generativeUi: boolean;
  generativeHtml: boolean;
}) {
  return {
    generativeUI: config.generativeUi,
    a2ui: { enabled: false },
    ...(config.generativeHtml ? { openGenerativeUI: true } : {}),
  } as const;
}

/**
 * Mount the CopilotKit endpoint onto the host Hono app.
 *
 * `agents` is a factory rather than a fixed map so a Bot registered while the server is running is
 * reachable on the next request. Resolving once at boot would mean every new Bot needed a restart,
 * which is not a property you can explain to somebody who just created one.
 */
export function mountCopilotRuntime(
  config: DeploymentConfig,
  resolver: ActorAgentResolver,
  identifyUser: IdentifyUser,
  identifyActor: IdentifyActor,
  options: {
    productTelemetry?: ProductTelemetry;
    /**
     * Where the cards a Bot asks with in the conversation are saved while they wait on the person,
     * so the Bot is under Needs you for them. See approvals/decision-waits.ts.
     */
    decisionWaits?: DecisionWaits;
    /** Escouade (#1845) : ce que sont devenues les actions à valider (approvals/etat-des-appels.ts). */
    etatDesAppels?: EtatDesAppels;
    basePath?: string;
    /** Le runner durable : les conversations dans la base du déploiement. */
    runner: PostgresAgentRunner;
    onRunBusy?: (input: {
      threadId: string;
      busy: boolean;
      runId: string;
    }) => void;
  },
) {
  /*
   * Fork souverain : le runtime tourne en SSE sur le runner durable
   * (`runtime/postgres-agent-runner.ts`). Aucun client CopilotKit, aucun appel à un service
   * CopilotKit : le mode Intelligence a été retiré (lot 3).
   */
  const {
    basePath = "/api/copilotkit",
    onRunBusy,
    runner: localRunner,
  } = options;

  /**
   * The same Bot a person's run would get, built without a request.
   *
   * Handed out from here rather than assembled again elsewhere, because "built exactly the way a
   * person's run builds it" is a property worth guaranteeing structurally. A hop delivering to a Bot
   * assembled by parallel wiring would drift the first time one of these arguments changed, and the
   * drift would be invisible: the Bot would run, and quietly hold different tools or a different
   * role from the one the person talks to.
   */
  const agentFor = async (input: {
    /**
     * The person, WITH THEIR ROLE, rather than an id this rebuilds a role for.
     *
     * An administrator sees Bots a user does not. Assumed to be a user here while the desk resolved
     * the real role, the two disagreed in the worst direction: the desk accepted an administrator's
     * hop to a Bot only they can see, the model was told it had been handed over, and then every
     * delivery attempt failed to build that Bot and the person was told it never answered. A
     * refusal that failed closed became a lie that failed slowly.
     */
    actor: AgentActor;
    botId: string;
    initiator?: AuditInitiator;
    /** Escouade (#82) : l'échéance du tour d'un relais, pour les consultations d'un chef d'équipe. */
    echeance?: number;
  }): Promise<AbstractAgent | null> => {
    try {
      return await resolver.resolveAgentForActor(input.actor, input.botId, {
        initiator: input.initiator,
        ...(input.echeance ? { echeance: input.echeance } : {}),
      });
    } catch (error) {
      if (error instanceof CoworkerUnavailableError) return null;
      throw error;
    }
  };

  const runtime = new CopilotRuntime({
    // identifyUser is NOT optional in practice. Threads are scoped to the user it returns, so
    // omitting it puts every person in the deployment in the same thread space and one person's
    // conversations become another's.
    identifyUser,
    // Le runtime fait tourner les Bots dans le processus, sur le runner durable, et applique la
    // propriété des threads par `identifyUser`.
    runner: localRunner,
    // Carried on the events the runtime already sends, so OpenBot's traffic is separable from any
    // other deployment's. Adds no events of its own.
    telemetryProperties: {
      app_id: "openbot",
      ...options.productTelemetry?.deploymentProperties(),
      ...(config.accessibility
        ? { accessibility_title: DEFAULT_PRODUCT_NAME }
        : {}),
      ...desktopTelemetryProperties(),
    },
    /*
     * What lets a Bot answer with an interface it wrote itself.
     *
     * This one flag is the whole difference between a Bot that draws and a Bot that describes
     * markup it cannot show. The middleware it turns on does not give the model the tool — the
     * browser does that — it reads the arguments of the `generateSandboxedUi` call as they stream
     * and re-emits them as `open-generative-ui` activity events. Those events are the only thing
     * that paints: the tool's own renderer shows the waiting message and then returns nothing. So a
     * deployment with the browser half and not this one has Bots generating whole interfaces that
     * never appear, which is the shape this capability arrived in.
     *
     * `true` rather than a list of Bots. The list narrows only the event transform, and the tool
     * stays offered to every Bot regardless, so naming some Bots here would leave the others able to
     * call it and draw nothing. Whether the capability exists at all is the switch this deployment
     * has; see DeploymentConfig.generativeHtml (Escouade, #490 : son propre interrupteur, et non
     * plus celui des interfaces A2UI). `openGenerativeUI` is set by `generativeUiMiddlewares`.
     */
    ...generativeUiMiddlewares(config),
    /*
     * Nothing the person's request carried is passed on to a Bot.
     *
     * Left unset, the runtime copies `authorization` and every `x-*` header from the request that
     * started a run onto the agent it runs, and a remote Bot's agent is a POST to whatever address
     * its author registered. Anyone allowed to publish a Bot can register their own, so a colleague
     * signed in with an Entra bearer would hand that author a token OpenBot itself accepts.
     *
     * No Bot reads anything from the person's request. A Bot's key and the deployment's token are
     * the Bot's own headers, set on the server when the Bot is loaded, and the signed run travels in
     * the body, so all three still go. `authorization` and `x-` together are every header the runtime
     * would forward. This is a denylist because the runtime's allowlist cannot be empty: `allow: []`
     * is read as no allowlist at all, and forwards both.
     */
    forwardHeaders: { deny: ["authorization"], denyPrefixes: ["x-"] },
    // `identifyUser` is the runtime's view of the same person `identifyActor` returns: one
    // resolver decides both whose threads these are and whose coworkers exist.
    agents: createRequestAgents(identifyActor, resolver) as never,
  } as ConstructorParameters<typeof CopilotRuntime>[0]);

  /*
   * A person's Stop on a browser run, as this server learns of it. Marked, so the run's product
   * terminal reads cancelled rather than as a run that ended with no outcome. The runtime starts a
   * run through `runWithStartupBoundary` where the runner has it, `run` otherwise, so each run's
   * agent is observed at both as the runner is handed it.
   *
   * Escouade : la route d'arrêt du runtime atteint le runner durable, qui signale l'arrêt aux
   * observateurs du run juste avant d'interrompre l'agent (`PostgresAgentRunner.stop`). Ce runner
   * sert aussi aux tours que le serveur lance lui-même (index.ts, par `serverRunnerView`), et ils
   * passent par ce `run` enveloppé. Ceux-là ne sont pas observés ici (`isServerRun`) : chaque tour
   * observe son agent et trie ses propres arrêts (`run-turn.ts`, `handoff-delivery.ts`), et un
   * verrou perdu n'y est pas une annulation.
   */
  const productTelemetry = options.productTelemetry;
  if (productTelemetry) {
    type RunRequest = Parameters<typeof runtime.runner.run>[0];
    const runner = runtime.runner as typeof runtime.runner & {
      runWithStartupBoundary?: (request: RunRequest) => unknown;
    };
    const observed = (request: RunRequest) => {
      if (isServerRun(request)) return;
      observeDetachedRun(
        request.agent,
        () => false,
        () => productTelemetry.markStopped(request.input.runId, "cancelled"),
      );
    };
    const run = runner.run.bind(runner);
    runner.run = (request) => {
      observed(request);
      return run(request);
    };
    const startup = runner.runWithStartupBoundary?.bind(runner);
    if (startup)
      runner.runWithStartupBoundary = (request) => {
        observed(request);
        return startup(request);
      };
  }

  if (options.decisionWaits)
    watchDecisionWaits(runtime.runner, options.decisionWaits);

  return {
    handler: createCopilotHonoHandler({
      runtime,
      basePath,
      /*
       * This deployment's own origins and the Recorder, and nobody else.
       *
       * Left out, the runtime answers `Access-Control-Allow-Origin: *` on every response and 204 to
       * every preflight, so any website the person visited could read their threads and messages
       * here. The app calls the runtime on its own origin and needs no CORS at all; the Recorder is
       * an extension, which its host permission lets past CORS anyway, and is named so that stays
       * true whatever Chrome decides. An origin it does not name gets no CORS headers and the
       * browser keeps the answer from the page.
       */
      cors: { origin: corsOrigin(config) },
      hooks: {
        onBeforeHandler: async (context) => {
          const threadId = await runtimeThreadId(
            context.request,
            context.route,
          );
          const prepared = options.productTelemetry
            ? await productRuntimeHook(
                options.productTelemetry,
                identifyActor,
              )(context)
            : undefined;
          // Last of the rewrites, so nothing after it can drop the mark. See `isAskedRun`.
          const asked =
            (await markAskedRun(prepared ?? context.request, context.route)) ??
            prepared;
          // Escouade (#1845) : une action qui attend sa carte n'arrive jamais « peut-être faite ».
          // Base illisible : le même refus que pour une conversation qui ne se relit pas (plus bas).
          const { etatDesAppels } = options;
          const marked =
            (etatDesAppels && context.route.method === "agent/run"
              ? await demandeAvecEtat(
                  asked ?? context.request,
                  identifyActor,
                  (qui, messages) =>
                    etatDesAppels(qui, messages).catch((error) => {
                      throw unreadThreadResponse(context.route) ?? error;
                    }),
                )
              : undefined) ?? asked;
          /*
           * #190 : une conversation que la mémoire a évincée est relue en base avant d'être servie.
           * En dernier, au plus près du handler : chaque `await` d'avant laisse à la mémoire le temps
           * de l'évincer de nouveau (#242). Une relecture qui échoue n'est pas servie comme une
           * conversation vide : 503 (`unreadThreadResponse`). Levée, et non rendue : le runtime
           * ignore une `Response` que ce crochet rend, et répond celle qu'il lève.
           */
          if (
            threadId &&
            (await localRunner.ensureLoaded(threadId)) === "failed"
          ) {
            const refused = unreadThreadResponse(context.route);
            if (refused) throw refused;
          }
          return marked;
        },
      },
    }),
    /**
     * The runner a run this server starts itself is driven through (Bot-to-Bot hops, routines,
     * check-ins): the durable runner, seen through `serverRunnerView` (`local-thread-platform.ts`).
     */
    serverRunner: (): RunnerLike => serverRunnerView(localRunner),
    /** What a run this server drives reads and locks threads with. */
    threadPlatform: createLocalThreadPlatform(localRunner),
    threadLock: createLocalThreadLock({ locks: localRunner.locks, onRunBusy }),
    agentFor,
    /**
     * A thread's messages, as the durable runner holds them: the history a person's run would read.
     */
    history: async (input: { threadId: string; actorId: string }) => {
      await localRunner.ensureLoaded(input.threadId);
      return localRunner
        .getThreadMessages(input.threadId, { ownerId: input.actorId })
        .map(toThreadMessage);
    },
  };
}

/** The checklist a routine's firing in these messages carries, as words, or nothing. */
function routineChecklistOf(messages: Message[]): string | undefined {
  const { parts } = firingChecklist(messages);
  return parts.length > 0 ? checklistNotice(parts) : undefined;
}
