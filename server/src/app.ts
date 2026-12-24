import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import {
  CSP_RAPPORT_SEUL,
  CSP_RAPPORT_SEUL_EN_TETE,
} from "@openbot/shared/csp";
import { personError } from "@openbot/shared/person-messages";
import type { WhatIfVocabulary } from "@openbot/shared/what-if";
import type { Hono as HonoApp, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { serveStatic } from "hono/bun";
import type { AccueilService } from "./accueil/propositions";
import { accueilRoutes } from "./accueil/routes";
import { createCapabilityChangeRoutes } from "./admin/capability-translate";
import { enterpriseControls } from "./admin/controls";
import { createEnterpriseGate } from "./admin/gate";
import { createNetworkAllowlistRoutes } from "./admin/network-routes";
import {
  createEnterpriseAdminRoutes,
  createProactiveAdminRoutes,
} from "./admin/routes";
import {
  authoriseAgentCall,
  parseAgentToolCallInput,
  type RunAssertion,
  sameToken,
} from "./agents/callback-token";
import { avecChaine } from "./agents/chaine";
import { computerAccessCheck } from "./agents/computer-access";
import { deploymentCanIsolate } from "./agents/isolation";
import {
  type BotLifecycleServices,
  createBotLifecycleRoutes,
} from "./agents/lifecycle-routes";
import type { BotAccessCheck } from "./agents/profile-policy";
import type { AgentProfileStore } from "./agents/profile-store";
import { createAgentRoutes } from "./agents/routes";
import { withSourceThread } from "./agents/source-thread";
import type { ApprentissageConfig } from "./apprentissage/config";
import {
  type CompetenceDuMenu,
  commandesPourLeRoutage,
} from "./apprentissage/livraison";
import { apprentissageRoutes } from "./apprentissage/routes";
import type { ApprentissageStore } from "./apprentissage/store";
import { createReviewerGuidanceRoutes } from "./approvals/reviewer-guidance";
import { createApprovalRoutes } from "./approvals/routes";
import { createApprovalRuleDraftRoutes } from "./approvals/rule-translate";
import type { RuleVocabulary } from "./approvals/rule-vocabulary";
import type { ApprovalService } from "./approvals/service";
import {
  type AuditEvent,
  type AuditEventInput,
  type AuditEventType,
  type AuditInitiator,
  AuditQueryError,
  type AuditReader,
  type AuditStore,
  auditExportStream,
  auditQueryFromUrl,
  DEPLOYMENT_INITIATOR,
  recordAuditEvent,
} from "./audit";
import { type AuditVocabulary, createAuditAskRoutes } from "./audit-ask";
import { surveillerAdressePublique } from "./auth/adresse-publique";
import { createDevRequireUser } from "./auth/dev-actor";
import {
  type AppVariables,
  type AuthService,
  createRequireUser,
  type RoleRepository,
  requireAdmin,
  sessionRole,
} from "./auth/guards";
import type { IdentityProviderStore } from "./auth/identity-provider-store";
import {
  type BotBrowserRouteDeps,
  createBotBrowser,
} from "./browser/bot-browser";
import {
  type BrowserRouteDeps,
  browserConnectionRevoked,
  createBrowserRoutes,
} from "./browser/routes";
import type { CatalogueAdmin } from "./catalogue/mise-a-jour";
import { catalogueRoutes } from "./catalogue/routes";
import {
  createAttachmentRoutes,
  createChannelAttachmentRoutes,
} from "./channels/attachments";
import type { ChannelEventHub } from "./channels/events";
import {
  createFileDAttenteRoutes,
  type FileDAttente,
} from "./channels/file-d-attente";
import { createGroupRoutes, type GroupConversations } from "./channels/group";
import {
  createModelChoiceRoutes,
  type ModelChoices,
} from "./channels/model-choice";
import { createReactionRoutes, type Reactions } from "./channels/reactions";
import {
  type ChannelStore,
  claimStarter,
  createChannelRoutes,
} from "./channels/routes";
import type { ThreadIdentity } from "./channels/thread-identity";
import { createThreadRoutes } from "./channels/thread-routes";
import { createThreadReader } from "./channels/thread-status";
import { botsJoignables } from "./components/joignables";
import { createComponentRoutes } from "./components/routes";
import type { SandboxedStore } from "./components/sandboxed";
import { createSandboxedRoutes } from "./components/sandboxed-routes";
import type { ComponentStore } from "./components/store";
import type { createRepriseParLeServeur } from "./computer/help-queue";
import type { ComputerGateway } from "./computer/gateway";
import type { PageFrameStore } from "./computer/page-frames";
import type { PolicyStore } from "./computer/policy-store";
import { createPolicyTranslateRoutes } from "./computer/policy-translate";
import { createComputerRoutes } from "./computer/routes";
import { configuredAuthProviders, type DeploymentConfig } from "./config";
import { routesConsommation } from "./consommation/routes";
import {
  type CredentialAdminService,
  type CredentialInput,
  CredentialRefusedError,
} from "./credentials";
import type { Database } from "./db/client";
import { reasonWithoutStatement, withoutStatement } from "./db/query-failure";
import {
  createDeliveryRoutes,
  createDeliveryWebhookRoutes,
} from "./delivery/routes";
import { mountDesktopConnectionFailure } from "./desktop-connection-failure";
import { createTranscriptionProvider } from "./dictation/provider";
import { createDictationRoutes } from "./dictation/routes";
import { createEditionGate } from "./edition-routes";
import type { HostAccessBroker } from "./host-access/broker";
import { createHostAccessRoutes } from "./host-access/routes";
import { RetirementNotRecordedError } from "./identity/retire";
import { identityRoutes } from "./identity/routes";
import type { IdentityStore } from "./identity/store";
import type { MemoryIngestion } from "./memory/ingestion";
import { createMemoryRoutes } from "./memory/routes";
import type { MemoryStore } from "./memory/store";
import {
  createModelRoutes,
  type ModelCatalogueReader,
} from "./model-catalogue";
import { parsePageLimit } from "./paging";
import { createPasswordRoutes, createSignInRoutes } from "./passwords/routes";
import type { SignInService } from "./passwords/service";
import type { OnboardingStore } from "./people/onboarding";
import { createProfileRoutes, type ProfileStore } from "./people/profile";
import { MAX_PAGE, type PeopleStore } from "./people/store";
import type { BrokerProvider } from "./plugins/access";
import type { AccountModeSwitch } from "./plugins/account-mode";
import type { ComposioBroker } from "./plugins/broker";
import { createAppGrantDraftRoutes } from "./plugins/grant-translate";
import { reseauDit } from "./plugins/markdown-link";
import { createPluginRoutes } from "./plugins/routes";
import { searxngSearchPage } from "./plugins/searxng-address";
import { createSharedUseRoutes } from "./plugins/shared-use-routes";
import type { SharedUseStore } from "./plugins/shared-use-store";
import {
  isDeploymentFault,
  PluginRefusedError,
  type PluginStore,
  PrivateShareSentError,
} from "./plugins/store";
import { REFUSAL_MARKER, vendorAnswer } from "./plugins/tools";
import type { ProactiveEngine } from "./proactive/engine";
import { createProactiveRoutes } from "./proactive/routes";
import type { ProactiveStore } from "./proactive/store";
import {
  type ModelProviderProxy,
  mountProviderOAuthProxy,
} from "./provider-oauth";
import {
  createRequireRecorder,
  RECORDER_BEARER_PREFIX,
} from "./recorder/guard";
import { createRecorderRoutes } from "./recorder/routes";
import type { RecorderExtensionDeps } from "./recorder/wiring";
import type { ProtectionDuRegistre } from "./registre-protection";
import { createReleaseStatusRoutes } from "./release-status";
import { createOriginGuard, createSingleUserGate } from "./request-trust";
import type { ResponsibilityBindingStore } from "./responsibilities/bindings";
import type { ResponsibilityEngine } from "./responsibilities/engine";
import { createGithubResponsibilityRoutes } from "./responsibilities/github";
import { createResponsibilityRoutes } from "./responsibilities/routes";
import type { TriggerStore } from "./responsibilities/triggers";
import type { ResponsibilityStore } from "./responsibilities/types";
import { createRoutineRoutes, type RoutineStore } from "./routines/routes";
import type { RoutineRunner } from "./routines/runner";
import type { IntentRouter } from "./routing/classify";
import type { ModelCompleter } from "./routing/model";
import { createRoutingRoutes } from "./routing/routes";
import {
  createCoworkerRoutingService,
  type HttpCoworkerRoutingService,
  MAX_ROUTING_TEXT_LENGTH,
} from "./routing/service";
import { getLocalThread } from "./runtime/local-thread-platform";
import { createSetupRoutes, type SetupSources } from "./setup/checklist";
import { createTaskRoutes } from "./tasks/routes";
import type { TaskRunner } from "./tasks/runner";
import type { TaskStore } from "./tasks/store";
import { createTeamBotRoutes } from "./team-bots/routes";
import type { TeamBots } from "./team-bots/team-bots";
import type { ProductTelemetry } from "./telemetry/product";
import { createProductTelemetryRoutes } from "./telemetry/product-routes";
import type { PackageStatusReader } from "./tenant-package";
import { auMieux, inscription, refusSansTrace } from "./trace-obligatoire";
import {
  INSTRUCTIONS_LIMIT,
  InstructionsTooLongError,
  type UserInstructionsStore,
} from "./user-instructions";
import type { UserPreferencesStore } from "./user-preferences";
import { userPreferencesRoutes } from "./user-preferences-routes";
import { createVoiceProvider } from "./voice/provider";
import { createVoiceRoutes } from "./voice/routes";
import type { VoiceSessionServices } from "./voice/session-routes";
import {
  DIRECTORY_PATH as WEB_BOT_AUTH_DIRECTORY_PATH,
  directoryResponse as webBotAuthDirectory,
} from "./web-bot-auth";
import { createWhatIfRoutes } from "./what-if";
import type { GovernanceReaders } from "./what-if-check";

/**
 * How much of a multipart body is boundary, headers and other fields rather than file.
 *
 * Generous on purpose. Measured against what the composer actually sends — one `file` part and one
 * `uploadGroup` field — the framing is 360 bytes for a short filename and 614 for a 255-character
 * one; a filename full of non-ASCII percent-encodes to a few times that and is still nowhere near
 * this. 64 KiB is therefore an allowance no honest request can exhaust, and it raises the amount of
 * memory a hostile request can pin by 0.8%, which was never the number that mattered.
 */
const MULTIPART_FRAMING_ALLOWANCE = 64 * 1024;

/**
 * The ceiling on the whole POST body of a channel attachment upload.
 *
 * THIS IS NOT `MAX_IMAGE_BYTES`, AND THE DIFFERENCE IS THE POINT. Every other gate on this path —
 * the composer's pre-check, `attachmentsConfigFor`'s `maxSize`, the handler's own 413 — measures
 * THE FILE. This one measures THE ENVELOPE: `bodyLimit` runs before anything has parsed the
 * multipart body, so all it can count is bytes on the wire, file and framing together.
 *
 * Set to `MAX_IMAGE_BYTES` exactly, those two units were silently treated as one, and the ~360
 * bytes of boundary and headers wrapped around a file at the documented ceiling were enough to push
 * the body over it: an 8,388,608-byte image — the exact number the composer publishes as the limit —
 * was refused 413, while 8,388,308 bytes went through. A limit nobody can reach is a limit that is
 * wrong, so the envelope's ceiling is the file's ceiling plus room for the envelope.
 *
 * The slack costs nothing it was protecting against. A body between the two numbers is still read
 * into memory, and then still refused by the handler once `file.size` is a thing anybody can look
 * at — which is where a text upload, whose real limit is `MAX_FILE_BYTES`, is refused too. What the
 * door exists to stop is the 2GB body, and it still does.
 */
export const UPLOAD_BODY_LIMIT_BYTES =
  MAX_IMAGE_BYTES + MULTIPART_FRAMING_ALLOWANCE;

/**
 * One row for something an administrator did to somebody's access.
 *
 * The address is on the row rather than only the user id, because the id means nothing to a person
 * reading the trail a year later and the user row may be gone by then.
 */
export type DeploymentToolCallInput = {
  name: string;
  args: Record<string, unknown>;
  botId: string;
  actorId: string;
  initiator?: AuditInitiator;
  /** Full verified scope. A caller cannot choose a different source thread, depth or lease. */
  run: RunAssertion;
};
export type DeploymentToolCaller = (
  input: DeploymentToolCallInput,
) => Promise<{ text: string; isError: boolean } | null>;

/**
 * La ligne du registre d'un changement de rôle ou d'accès.
 *
 * Escouade (#909) : elle ne s'écrit plus ici. Un changement (nommer administrateur, retirer ce rôle,
 * rendre l'accès) la passe à son magasin, qui l'écrit dans sa transaction (`inscription`) ; le geste
 * d'arrêt, retirer une personne, l'écrit après lui, au mieux (`auMieux`).
 */
function personEvent(
  context: { var: AppVariables },
  eventType:
    | "person.role_changed"
    | "person.access_revoked"
    | "person.access_restored",
  person: { id: string; email: string },
  payload: Record<string, unknown>,
): AuditEventInput {
  return {
    eventType,
    targetType: "person",
    targetId: person.id,
    actorUserId: context.var.actor.id,
    payload: { email: person.email, ...payload },
  };
}

/**
 * Escouade (#357) : les champs qu'une mise à jour de fournisseur (`/sso/update-provider`) porte,
 * pour le registre. Les noms seulement, jamais une valeur : un secret client changé s'y lit
 * `oidcConfig.clientSecret`, rien de plus. Un nom ne passe que s'il est l'un de ceux que la route
 * accepte (`@better-auth/sso` 1.7.1, `updateSSOProviderBodySchema`) : une clé inventée par la
 * requête, qui pourrait être n'importe quel texte, n'entre pas dans un registre qu'on ne peut plus
 * effacer.
 */
const PROVIDER_UPDATE_FIELDS = new Set([
  "issuer",
  "domain",
  "oidcConfig",
  "samlConfig",
]);
const PROVIDER_CONFIG_FIELDS = new Set([
  // OIDC
  "clientId",
  "clientSecret",
  "authorizationEndpoint",
  "tokenEndpoint",
  "userInfoEndpoint",
  "tokenEndpointAuthentication",
  "privateKeyId",
  "privateKeyAlgorithm",
  "jwksEndpoint",
  "discoveryEndpoint",
  "skipDiscovery",
  "scopes",
  "pkce",
  "overrideUserInfo",
  "mapping",
  // SAML
  "entryPoint",
  "cert",
  "audience",
  "callbackUrl",
  "idpInitiatedCallbackUrl",
  "idpMetadata",
  "spMetadata",
  "wantAssertionsSigned",
  "authnRequestsSigned",
  "signatureAlgorithm",
  "digestAlgorithm",
  "identifierFormat",
  "privateKey",
]);

export function changedProviderFields(
  body: Record<string, unknown> | null,
): string[] {
  if (!body || typeof body !== "object") return [];
  const names: string[] = [];
  for (const [field, value] of Object.entries(body)) {
    if (!PROVIDER_UPDATE_FIELDS.has(field)) continue;
    if (
      (field === "oidcConfig" || field === "samlConfig") &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      for (const inner of Object.keys(value)) {
        if (PROVIDER_CONFIG_FIELDS.has(inner)) names.push(`${field}.${inner}`);
      }
    } else {
      names.push(field);
    }
  }
  return names.sort();
}

export function createApp(
  config: DeploymentConfig,
  auth?: AuthService,
  roleRepository?: RoleRepository,
  auditReader?: AuditReader,
  credentialService?: CredentialAdminService,
  packageStatusReader?: PackageStatusReader,
  /**
   * The CopilotKit endpoint, already built by the caller.
   *
   * Passed in rather than constructed here so this module never imports the runtime. The runtime
   * pulls in `eventsource`, which Bun cannot `require()` from a test, so importing it at module
   * scope broke every server test that touches createApp even though none of them use CopilotKit.
   */
  copilotHandler?: HonoApp,
  /** The single governed computer module: policy, audit trail, transport, and provider lifecycle. */
  computerGateway?: ComputerGateway,
  /** What the gateway enforces, and what an administrator can change while running. */
  computerPolicy?: PolicyStore,
  /** Bots as durable objects: profile, roster, visibility. */
  agentProfileStore?: AgentProfileStore,
  /** The durable channels a Bot runs in. */
  channelStore?: ChannelStore,
  /** Live channel activity. Absent leaves the routes working, just without the socket. */
  channelEvents?: ChannelEventHub,
  /**
   * Where a Bot's own refusal is written.
   *
   * Separate from `auditReader`, which only reads: this writes, and it is the one thing in the trail
   * that is not decided by the gateway, a model declining before it calls anything.
   */
  auditStore?: AuditStore,
  /**
   * Which components each Bot may answer with.
   *
   * Absent leaves the app working and every Bot answering in prose, which is the correct degraded
   * behaviour: a deployment that cannot reach its grant table must not fall back to granting
   * everything.
   */
  componentStore?: ComponentStore,
  /**
   * The MCP servers and packaged skills this deployment has, and which Bots hold them.
   *
   * Absent leaves every Bot with the tools it was born with, which is the correct degraded
   * behaviour: a deployment that cannot reach its grant table must offer nothing extra rather than
   * fall back to offering everything.
   */
  pluginStore?: PluginStore,
  /**
   * Components authored in the browser rather than compiled into the build.
   *
   * Absent leaves the compiled gallery working exactly as before, which is the correct degraded
   * behaviour: the React path is the primary one and does not depend on this.
   */
  sandboxedStore?: SandboxedStore,
  /**
   * How this deployment names the threads it mints.
   *
   * Absent leaves the direct Bot chat generating its own id in the browser, which works and simply
   * says nothing about which deployment the conversation belongs to.
   */
  threadIdentity?: ThreadIdentity,
  /**
   * Who has signed in, and what an administrator may do about them.
   *
   * Absent leaves the people screen answering 503 rather than an empty list, which is the honest
   * degraded behaviour: "nobody has signed in" and "this deployment cannot tell you" are different
   * answers and an administrator deciding who has access needs to know which one they are reading.
   */
  peopleStore?: PeopleStore,
  /**
   * The enterprise identity providers this deployment has registered.
   *
   * Read here rather than through Better Auth's own listing route, which scopes to the person asking:
   * a company's Okta tenant belongs to the deployment, not to whichever administrator pasted the
   * metadata in. See identity-provider-store.ts.
   */
  identityProviders?: IdentityProviderStore,
  /**
   * Chooses which coworker an untagged message is for, before a channel is pinned to one.
   *
   * Passed in already built, like the copilot handler, so this module never imports the model
   * client. Absent leaves the composer's existing behaviour untouched: an untagged message goes to
   * the default coworker, which is exactly the failsafe the router itself falls back to.
   */
  intentRouter?: IntentRouter,
  /**
   * Where the frame a browsing turn ended on is kept.
   *
   * Appended last on purpose: these are positional, so inserting one anywhere else silently
   * shifts every existing call site's arguments by one.
   *
   * Absent leaves the transcript working and past turns without a picture, which is the correct
   * degraded behaviour: a conversation that cannot show what it saw is better than one that shows
   * the wrong thing.
   */
  pageFrames?: PageFrameStore,
  /**
   * Fires one routine run with nobody's browser open, when the worker hands one back.
   *
   * Appended last, like `pageFrames`: these are positional, so inserting one anywhere else silently
   * shifts every existing call site's arguments by one.
   *
   * Absent leaves the internal `/internal/routines/run` route unmounted rather than mounted and
   * refusing every call: a deployment that never built a worker has no door for it, not a locked one.
   */
  routineRunner?: RoutineRunner,
  /**
   * A person's own standing instructions: the list, and a switch to stop one.
   *
   * Appended last, like `routineRunner` beside it: these are positional, so inserting one anywhere
   * else silently shifts every existing call site's arguments by one.
   *
   * Absent leaves the routes unmounted rather than mounted and refusing every call, the same
   * degraded shape every other optional store here takes: a deployment that never built the store
   * has no door for this at all, not a locked one.
   */
  routineStore?: RoutineStore,
  /**
   * Where each person is in first-run onboarding.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Absent leaves /api/me reporting no onboarding to track, which is the correct degraded
   * behaviour: a deployment that cannot read the status must not lock everybody behind a gate
   * nothing can finish.
   */
  onboardingStore?: OnboardingStore,
  /**
   * One person's standing instructions, which every built-in coworker they run is told.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Absent leaves the routes answering 503 rather than "you have written none". The difference
   * matters on exactly this screen: a person who cannot be told what they saved would otherwise be
   * shown an empty box, and the obvious thing to do with an empty box is fill it in again.
   */
  userInstructions?: UserInstructionsStore,
  /**
   * The database behind a channel's staged and sent files: upload, fetch, delete.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Absent leaves the routes unmounted rather than mounted and refusing every call, the same
   * degraded shape every other optional store here takes: a deployment that never built the
   * database has no door for this at all, not a locked one.
   */
  attachmentDatabase?: Database,
  /** Session-only broker for native owner-approved host folder access. */
  hostAccessBroker?: HostAccessBroker,
  /** Fresh desktop-only bearer token for the native host worker poll/result channel. */
  desktopHostToken?: string,
  /** Server-owned tools that are not MCP but use the same signed agent callback route. */
  deploymentToolCaller?: DeploymentToolCaller,
  /**
   * The broker behind apps a person connects through Composio rather than an administrator
   * registering an MCP server.
   *
   * Appended last, like everything above it: these are positional, so inserting one anywhere else
   * silently shifts every existing call site's arguments by one.
   *
   * Passed in already built, like the copilot handler and the intent router, so this module never
   * imports the vendor's package. Absent leaves the plugin surface reporting that no broker is
   * configured, which is the correct degraded behaviour: a deployment with no Composio API key has
   * no app directory to offer, rather than one that lists apps nobody can connect.
   */
  composio?: { broker: ComposioBroker; provider: BrokerProvider },
  /** Native model OAuth stays server-side; callers hold only a separate local bearer. */
  modelProviderProxy?: ModelProviderProxy,
  userPreferences?: UserPreferencesStore,
  voiceSessions?: VoiceSessionServices,
  coworker?: {
    productTelemetry?: ProductTelemetry;
    approvals?: ApprovalService;
    /**
     * Escouade : l'apprentissage par personne (#61). Ses routes sous `/api/apprentissage`, et ce que
     * le menu `/` d'un collègue IA ajoute pour la personne qui demande (`GET /api/plugins/for/:id`,
     * champ `apprises`). Absent, rien n'est monté et les sections des pages Compétences restent
     * masquées.
     */
    apprentissage?: {
      magasin: ApprentissageStore;
      config: ApprentissageConfig;
      menu: (
        personneId: string,
        agentId: string,
      ) => Promise<CompetenceDuMenu[]>;
    };
    /**
     * Escouade (#84) : ce que l'accueil montre à chacun (`GET /api/accueil`), et les collègues dont la
     * première conversation devient la conversation de départ (`depart`). Absent, rien n'est monté
     * et seuls les deux collègues intégrés ouvrent une conversation de départ.
     */
    accueil?: {
      service: AccueilService;
      depart: (actor: {
        id: string;
        role: "admin" | "user";
      }) => Promise<readonly string[]>;
    };
    /**
     * Escouade (#97) : l'écran Catalogue d'Administration (`GET /api/admin/catalogue`) et
     * l'installation d'une fiche. Absent, rien n'est monté.
     */
    catalogue?: CatalogueAdmin;
    /** The Recorder extension's routes and guards (recorder/wiring.ts). Absent, nothing about it is mounted. */
    recorder?: RecorderExtensionDeps;
    /** A person's own OpenBot browser, with the Recorder in it already connected (browser/routes.ts). Absent, nothing
     * about it is mounted and the app shows no Browser button. */
    browser?: Omit<BrowserRouteDeps, "requireUser" | "auditStore">;
    /** A Bot's browser worked by a person: its bar and Record (browser/bot-browser.ts), under the computer routes. Absent,
     * or with no computer, nothing about it is mounted. */
    botBrowser?: Omit<
      BotBrowserRouteDeps,
      "gateway" | "auditStore" | "botName"
    >;
    /**
     * Shared apps: who may use an app's one team account, and the switch that makes an app Shared.
     *
     * A field here rather than another positional parameter. Everything from `auditReader` on is
     * optional and positional, so a 37th argument is one an caller can misplace silently — the trap
     * `composio` and `connect` are both commented for. One object carries both halves because every
     * surface that needs one needs the other: the plugin routes switch modes and record approvals,
     * the approvals inbox answers requests, and publishing or assigning a Bot re-checks what it was
     * approved for. Absent, none of those surfaces exists — and nothing can turn an app Shared.
     */
    shared?: { modes: AccountModeSwitch; use: SharedUseStore };
    /** The private sign-in form and the Passwords vault. See passwords/service.ts. */
    passwords?: SignInService;
    delivery?: {
      authenticated: Omit<
        Parameters<typeof createDeliveryRoutes>[0],
        "requireUser"
      >;
      webhooks: Parameters<typeof createDeliveryWebhookRoutes>[0];
    };
    memory?: { store: MemoryStore; ingestion: MemoryIngestion };
    proactive?: { store: ProactiveStore; engine: ProactiveEngine };
    /** Started items, each run as a task in a conversation of its own. See tasks/runner.ts. */
    tasks?: { store: TaskStore; runner: TaskRunner };
    responsibilities?: {
      store: ResponsibilityStore;
      engine: ResponsibilityEngine;
      bindings: ResponsibilityBindingStore;
      /** Event triggers: owner management, public signed ingress and optional SES/SNS email. */
      triggers?: {
        store: TriggerStore;
        emailDomain: string | null;
        ingressRoutes: Hono;
        emailRoutes: Hono | null;
      };
    };
    groups?: GroupConversations;
    teamBots?: TeamBots;
    /** Pause, reset, Activity and attention for a person's own Bots. See agents/lifecycle.ts. */
    lifecycle?: BotLifecycleServices;
    /**
     * The setup checklist Settings → Setup draws, read from this server's own
     * configuration and state. See setup/checklist.ts. Absent, `/api/setup` is not mounted.
     */
    setup?: SetupSources;
    /** The models a person may pick for a built-in Bot's run. Absent, `/api/models` is not mounted. */
    models?: ModelCatalogueReader;
    /** Each person's pick per conversation. Absent, `/api/channels/:id/model` is not mounted. */
    modelChoices?: ModelChoices;
    /**
     * Escouade (#427) : la file des messages écrits pendant un tour, gardée sur le serveur. Absente,
     * `/api/channels/:id/queue` n'est pas montée. Voir channels/file-d-attente.ts.
     */
    fileDAttente?: FileDAttente;
    /**
     * Escouade (#429) : les réactions des collègues IA sur les messages de la personne. Absentes,
     * `/api/channels/:id/reactions` n'est pas montée. Voir channels/reactions.ts.
     */
    reactions?: Reactions;
    /**
     * The deployment's own model, for writing a boundary from an admin's description
     * (computer/policy-translate.ts), team approval rules from one (approvals/rule-translate.ts), a
     * Bot's actions in one app from one (plugins/grant-translate.ts), the network allowlist from
     * one (admin/network-translate.ts), and for reading an admin's guidance for auto-review
     * (approvals/reviewer-guidance.ts). Absent, `/api/computers/policy-translate` is not mounted,
     * and approval rules, app actions, the network allowlist and guidance
     * say a model is needed.
     */
    boundaryWriter?: ModelCompleter;
    /** Escouade (#1868) : le serveur relance lui-même le tour arrêté sur cet appel (computer/help-queue.ts). */
    repriseParLeServeur?: ReturnType<typeof createRepriseParLeServeur>;
    /**
     * What a team approval rule can name: this OpenBot's apps, their tools and its Bots
     * (approvals/rule-vocabulary.ts). Absent, `/api/approvals/team/rules/{translate,backtest,batch}`
     * are not mounted.
     */
    approvalRules?: { vocabulary: () => Promise<RuleVocabulary> };
    /**
     * Escouade (#549) : le registre d'audit tient-il contre le compte de base de données de
     * l'application (registre-protection.ts) ? Absent, `/api/admin/registre/protection` n'est pas
     * montée.
     */
    registre?: { protection: () => Promise<ProtectionDuRegistre> };
    /**
     * Questions about the audit trail in plain English (audit-ask.ts): the deployment's own model,
     * and what a filter may name. Absent, `/api/admin/audit-events/ask` is not mounted.
     */
    auditQuestions?: {
      complete: ModelCompleter;
      vocabulary: () => Promise<AuditVocabulary>;
      /** The clock a question's "yesterday" is read against. A test fixes it; absent is now. */
      now?: () => Date;
    };
    /**
     * "What would happen if…" (what-if.ts): the deployment's own model to read a question as one
     * action, what an action may name, the stores the real deciders read, and one audit row by id
     * for "Why did this happen?". Absent, `/api/admin/what-if` is not mounted.
     */
    whatIf?: {
      complete: ModelCompleter;
      vocabulary: () => Promise<WhatIfVocabulary>;
      readers: GovernanceReaders;
      event: (id: string) => Promise<AuditEvent | null>;
    };
  },
  /** A person's own linked accounts. Absent answers 503 on /api/identity. */
  identity?: IdentityStore,
  /** The GitHub sign-in callback, built by the caller; mounted behind requireUser ahead of /api/identity. */
  identityGithubCallback?: Hono<{ Variables: AppVariables }>,
  profileStore?: ProfileStore,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  // First, in every auth mode: a page from another website changes nothing here and opens no socket.
  // See request-trust.ts for what passes and why.
  app.use("/api/*", createOriginGuard(config));
  mountDesktopConnectionFailure(app, desktopHostToken);
  mountProviderOAuthProxy(app, modelProviderProxy);

  app.get("/health", (context) => context.json({ status: "ok" }));
  app.route("/", createReleaseStatusRoutes());
  // The public key Bots' browsers sign their requests with, where Cloudflare and any other verifier
  // look for it. Public by design, and absent when Web Bot Auth is off. See web-bot-auth.ts.
  const webBotAuth = config.webBotAuth;
  if (webBotAuth) {
    app.get(WEB_BOT_AUTH_DIRECTORY_PATH, (context) =>
      webBotAuthDirectory(context.req.raw, webBotAuth),
    );
  }
  // Projected, never the raw config: this endpoint is reachable by anyone, and the config carries
  // deployment secrets. Add fields here explicitly.
  app.get("/api/capabilities", async (context) =>
    context.json({
      mode: config.runtime.mode,
      servicesEnabled: Boolean(config.services?.length),
      durableHistory: config.runtime.durableHistory,
      /*
       * Whether a Bot may answer with an interface it wrote itself.
       *
       * Projected because the browser holds half of this capability. The runtime middleware turns a
       * generated interface into the events that paint it, and the SDK's provider registers the tool
       * that produces one; a deployment that switched the runtime half off while the browser went on
       * offering the tool would have Bots writing interfaces nothing ever draws. One flag, read by
       * both halves, so off means off.
       */
      generativeUi: config.generativeUi,
      /*
       * Escouade (#490) : l'interface écrite en HTML, sous son propre interrupteur
       * (`OPENBOT_GENERATIVE_UI_HTML`, fermé). Le navigateur ne passe le réglage du SDK qui l'ouvre
       * que sur ce champ (`app/src/lib/copilot/generative-ui.ts`). Un booléen.
       */
      generativeHtml: config.generativeHtml,
      /*
       * Escouade (#1041) : les composants du banc d'essai (`custom_*`) dans les conversations
       * (`OPENBOT_SANDBOXED_COMPONENTS`, fermé). Le navigateur ne les propose ni ne les dessine que
       * sur ce champ (`app/src/lib/copilot/sandboxed-tools.tsx`) ; `/api/sandboxed/published` n'en
       * rend aucun quand il est faux. Un booléen.
       */
      sandboxedComponents: config.sandboxedComponents,
      /*
       * Whether this is somebody trying OpenBot on their own machine, not an organization's
       * deployment. The app reads it to offer signing out and to show the setup checklist
       * (`app/src/lib/auth/sign-out-offered.ts`, `app/src/lib/setup/queries.ts`). Escouade : l'accueil
       * ne le lit plus depuis le retrait de l'étape « Réserver une démonstration » (#25).
       *
       * Single-user mode, not a new switch: it is already true only with no identity provider and
       * no address anybody else can reach (see `singleUserAllowed` in config.ts), which is exactly
       * a local trial, and an operator cannot forget to set it.
       */
      localEvaluation: config.singleUser,
      // Which product this is: the app shows the personal edition's screens instead of Admin.
      edition: config.edition,
      transcription: Boolean(config.transcription),
      /*
       * Escouade (#108) : si un PDF scanné joint est lu par OCR. Le composeur le dit pendant l'envoi
       * d'un PDF, qui peut alors durer jusqu'à une minute. Un booléen : ni l'adresse ni le modèle.
       */
      pdfOcr: Boolean(config.ocr),
      /*
       * Escouade (#110) : si le composeur peut dicter avec la reconnaissance vocale du navigateur,
       * sans fournisseur de transcription. Le navigateur n'affiche le micro « live » que sur un
       * `true` lu ici : un serveur qui ne l'annonce pas, ou qu'on n'a pas pu lire, n'en a pas.
       */
      browserDictation: config.browserDictation,
      voice: Boolean(config.voice),
      /*
       * Escouade (#206) : les fonctions d'OpenBot non retenues que l'exploitant a rouvertes, par leur
       * clé (OPENBOT_UPSTREAM_FEATURES). Des clés seulement, jamais leurs variables. L'app ne montre
       * un écran d'une fonction non retenue que si sa clé y figure (#182).
       */
      upstreamFeatures: config.upstreamFeatures,
      /*
       * Which identity providers this deployment can sign somebody in with.
       *
       * Ids only, never the credentials: `configuredAuthProviders` returns names, and the clients
       * and secrets behind them stay in `config.auth`, which is not projected here.
       *
       * Answered at runtime rather than baked into the build, because the container image is built
       * once and knows nothing about the deployment that will run it. A sign-in screen compiled on a
       * build machine cannot offer a provider that machine had never heard of.
       */
      authProviders: configuredAuthProviders(config.auth),
      /*
       * Whether any enterprise identity provider has been registered.
       *
       * A count, not a list. The sign-in screen only needs to know whether to offer the email box
       * that routes by domain; naming the providers would tell anybody who loads the page which
       * companies use this deployment, which is not theirs to have before they sign in.
       */
      ssoConfigured: ((await identityProviders?.list()) ?? []).length > 0,
      /*
       * Whether an administrator requires SSO. The screen then leads with SSO and keeps social
       * sign-in only as the administrators' audited break-glass; the server refuses everybody else.
       */
      ssoRequired:
        enterpriseControls()?.snapshot()?.settings.ssoRequired === true,
    }),
  );
  // Ahead of every route it closes, the auth handler's SSO and SCIM routes included.
  app.use("/api/*", createEditionGate(config.edition));
  /*
   * Registering an identity provider is an administrator's decision, not a signed-in one.
   *
   * Better Auth's SSO plugin guards these with `sessionMiddleware`, which asks only that somebody is
   * signed in. That is the wrong bar here: registering an IdP for a domain means anybody it vouches
   * for can sign in, so a plain user reaching this could mint themselves colleagues. The routes are
   * mounted through this handler, so the check goes in front of it.
   */
  const ADMIN_ONLY_AUTH_ROUTES = new Set([
    "/api/auth/sso/register",
    "/api/auth/sso/update-provider",
    "/api/auth/sso/delete-provider",
  ]);

  const AUTH_ROUTE_EVENTS: Record<string, AuditEventType | undefined> = {
    "/api/auth/sso/register": "identity_provider.registered",
    // Escouade (#357) : la mise à jour, secret client compris, laisse sa ligne comme les deux autres.
    "/api/auth/sso/update-provider": "identity_provider.updated",
    "/api/auth/sso/delete-provider": "identity_provider.removed",
  };

  const surveillerAdresse = surveillerAdressePublique(config.auth?.baseUrl);
  app.on(["GET", "POST"], "/api/auth/*", async (context) => {
    if (!auth) {
      /*
       * One person and no sign-in (OpenBot Desktop): there is no session for Sign out to end, so
       * ending it has already happened. The app no longer offers Sign out here; a page loaded
       * before that change still could, and a 503 left the person staring at "No identity provider
       * is configured." for a button that cannot fail.
       */
      if (
        config.singleUser &&
        context.req.method === "POST" &&
        new URL(context.req.url).pathname === "/api/auth/sign-out"
      )
        return context.json({ success: true });
      return context.json(
        { error: "No identity provider is configured." },
        503,
      );
    }

    // Escouade (#2061) : une adresse publique mal écrite se voit ici, avant le départ de la personne.
    surveillerAdresse(context.req.raw);

    if (ADMIN_ONLY_AUTH_ROUTES.has(new URL(context.req.url).pathname)) {
      const session = await auth.api.getSession({
        headers: context.req.raw.headers,
        // Fresh, not the cookie cache: a role changed a moment ago has to apply to this request.
        query: { disableCookieCache: true },
      });
      const roles = session?.user
        ? ((await roleRepository?.rolesForUser(session.user.id)) ?? [])
        : [];
      if (!roles.includes("admin")) {
        return context.json(
          { error: "Only an admin can change identity providers." },
          403,
        );
      }
    }

    const eventType =
      AUTH_ROUTE_EVENTS[new URL(context.req.url).pathname] ?? undefined;

    // Read before the handler runs, because it consumes the stream: a clone taken afterwards is of
    // a request whose body is already gone, and the row would name no provider.
    const named =
      auditStore && eventType
        ? ((await context.req.raw
            .clone()
            .json()
            .catch(() => null)) as { providerId?: unknown } | null)
        : null;

    const answer = await auth.handler(context.req.raw);

    if (auditStore && eventType && answer.ok) {
      const session = await auth.api.getSession({
        headers: context.req.raw.headers,
        query: { disableCookieCache: true },
      });
      const ligne: AuditEventInput = {
        eventType,
        targetType: "identity_provider",
        ...(typeof named?.providerId === "string"
          ? { targetId: named.providerId }
          : {}),
        ...(session?.user ? { actorUserId: session.user.id } : {}),
        payload: {
          ...(typeof named?.providerId === "string"
            ? { providerId: named.providerId }
            : {}),
          ...(session?.user?.email ? { by: session.user.email } : {}),
          ...(eventType === "identity_provider.updated"
            ? { changed: changedProviderFields(named) }
            : {}),
        },
      };
      /*
       * Escouade (#909) : le retrait est un geste d'arrêt, sa ligne au mieux, comme par la route
       * des administrateurs. L'enregistrement et la mise à jour sont des changements, mais Better
       * Auth les valide lui-même, hors de toute transaction d'Escouade : leur ligne s'écrit encore
       * après eux, et un registre en panne y répond par une erreur, le changement fait (reste de
       * #909).
       */
      if (eventType === "identity_provider.removed")
        await auMieux(auditStore, "admin-audit-write-failed", ligne);
      else await recordAuditEvent(auditStore, ligne);
    }

    return answer;
  });

  const authenticationUnavailable: MiddlewareHandler<{
    Variables: AppVariables;
  }> = async (context) =>
    context.json({ error: "No identity provider is configured." }, 503);
  // One administrator, when nothing is configured to sign anybody in. Checked first, and only ever
  // true when there is no provider, so a configured deployment cannot fall back to it. Admitted only
  // from where that one person can be: see `singleUserRefusal`.
  const requireUser = config.singleUser
    ? createDevRequireUser(config.singleUserAccess)
    : auth && roleRepository
      ? createRequireUser(auth, roleRepository)
      : authenticationUnavailable;
  // Enterprise controls: capability switches and the model allowlist in front of the routes they
  // govern, the admin screen's API, and the SCIM verbs the GET/POST auth handler above does not take.
  app.use("/api/*", createEnterpriseGate(requireUser));
  if (coworker?.productTelemetry)
    app.route(
      "/api/telemetry",
      createProductTelemetryRoutes(requireUser, coworker.productTelemetry),
    );
  // Before the enterprise routes it shares a prefix with: describing a network allowlist and
  // replaying one over page visits. The list itself is still saved by `PUT /network` below.
  app.route(
    "/api/admin/enterprise/network",
    createNetworkAllowlistRoutes({
      requireUser,
      ...(coworker?.boundaryWriter
        ? { complete: coworker.boundaryWriter }
        : {}),
      ...(auditStore ? { auditStore } : {}),
      ...(auditReader ? { auditReader } : {}),
    }),
  );
  // Before `/api/admin/enterprise`, which shares the prefix: describing, previewing and saving
  // permission changes together.
  app.route(
    "/api/admin/enterprise/capabilities",
    createCapabilityChangeRoutes({
      requireUser,
      ...(coworker?.boundaryWriter
        ? { complete: coworker.boundaryWriter }
        : {}),
      ...(auditReader ? { auditReader } : {}),
    }),
  );
  app.route("/api/admin/enterprise", createEnterpriseAdminRoutes(requireUser));
  app.route("/api/admin/proactive", createProactiveAdminRoutes(requireUser));
  app.route("/api/admin/consommation", routesConsommation(requireUser));
  // Escouade (#97) : l'écran Catalogue et l'installation d'une fiche, administrateurs seulement.
  if (coworker?.catalogue)
    app.route(
      "/api/admin/catalogue",
      catalogueRoutes(requireUser, coworker.catalogue),
    );
  // Escouade (#84) : l'accueil de la personne qui le demande.
  if (coworker?.accueil)
    app.route(
      "/api/accueil",
      accueilRoutes(requireUser, coworker.accueil.service),
    );
  // Escouade : l'apprentissage par personne (#61). Pas de partage dans l'édition personnelle.
  if (coworker?.apprentissage)
    app.route(
      "/api/apprentissage",
      apprentissageRoutes({
        requireUser,
        magasin: coworker.apprentissage.magasin,
        config: coworker.apprentissage.config,
        partage: config.edition !== "personal",
      }),
    );
  app.on(["PUT", "PATCH", "DELETE"], "/api/auth/scim/*", (context) =>
    auth
      ? auth.handler(context.req.raw)
      : context.json({ error: "No identity provider is configured." }, 503),
  );

  app.route(
    "/api/audio",
    createDictationRoutes(
      requireUser,
      config.transcription
        ? createTranscriptionProvider(config.transcription)
        : undefined,
    ),
  );
  app.route(
    "/api/voice",
    createVoiceRoutes(
      requireUser,
      config.voice ? createVoiceProvider(config.voice) : undefined,
      channelStore,
      agentProfileStore,
      voiceSessions,
    ),
  );

  app.get("/api/me", requireUser, async (context) =>
    context.json({
      user: {
        ...context.var.actor,
        ...(profileStore ? await profileStore.read(context.var.actor.id) : {}),
        ...(peopleStore?.directory?.declared.length
          ? {
              services: await peopleStore.directory.servicesOf(
                context.var.actor.id,
              ),
            }
          : {}),
        /*
         * Read here rather than in the guard, so only this route pays the extra query. Null means
         * this deployment does not track onboarding, which the app reads as nothing to finish;
         * a not-yet-completed status is what sends it to /onboarding.
         */
        onboarding: onboardingStore
          ? await onboardingStore.status(context.var.actor.id)
          : null,
      },
      /*
       * The OpenBot release this server runs, drawn small under the person's name. Here rather than
       * on /api/capabilities, which anybody can read: as with /release, the exact version is not
       * handed to whoever can reach the port. Null when the build has none, such as in development.
       */
      version: config.version ?? null,
      /*
       * Escouade : where the Browser screen's address bar sends words that are not an address, when
       * this deployment runs its own SearXNG (`SEARXNG_URL`); null sends them to the app's fallback.
       * Here rather than on /api/capabilities for the reason `version` is: an internal address is
       * not handed to whoever can reach the port.
       */
      searchPage: searxngSearchPage(),
    }),
  );
  app.route("/api/me/profile", createProfileRoutes(requireUser, profileStore));
  app.post("/api/me/onboarding", requireUser, async (context) => {
    if (!onboardingStore) {
      return context.json({ error: "Onboarding is not available." }, 503);
    }

    const body = (await context.req.json().catch(() => undefined)) as
      | { step?: unknown; completed?: unknown }
      | undefined;

    if (body?.completed === true) {
      await onboardingStore.complete(context.var.actor.id);
    } else if (
      typeof body?.step === "number" &&
      Number.isInteger(body.step) &&
      body.step >= 0 &&
      // The column's range — the only bound the server knows, since the wizard's length is the
      // app's fact rather than the deployment's.
      body.step <= 2_147_483_647
    ) {
      await onboardingStore.setStep(context.var.actor.id, body.step);
    } else {
      return context.json(
        { error: "Send the step to move to, or completed: true." },
        400,
      );
    }

    return context.json({
      onboarding: await onboardingStore.status(context.var.actor.id),
    });
  });
  /*
   * A person's own standing instructions, read and written by the person they belong to.
   *
   * `requireUser` and never `requireAdmin`, and scoped to `context.var.actor.id` rather than to
   * anything in the path or the body. There is deliberately no route here for reading somebody
   * else's or writing on their behalf: these instructions go into a prompt that then speaks as that
   * person's coworker, so a way to set them for another account would be a way to put words in
   * somebody's mouth in every channel they work in. An administrator has no business here either,
   * for the same reason.
   */
  app.route(
    "/api/settings/preferences",
    userPreferencesRoutes(requireUser, userPreferences),
  );

  /*
   * The session must match the sealed state's person, otherwise a link started by one person could
   * attach another person's GitHub account (login CSRF), so the callback requires the same session
   * as the rest of /api/identity; a missing session answers 401 rather than a redirect. Mounted
   * before the identity router so that router never sees a GET to this path; other methods fall
   * through to it and get its own 401/404.
   */
  if (identityGithubCallback) {
    app.use("/api/identity/github/callback", requireUser);
    app.route("/api/identity/github/callback", identityGithubCallback);
  }
  /*
   * A person's own linked accounts at outside providers (Slack, GitHub). Theirs alone: there is no
   * administrator view and no linking on somebody else's behalf. A provider is offered only when
   * its return path is wired: Slack needs the identity redeemer for the codes it issues, and GitHub
   * needs the callback mounted above, otherwise people would be sent away and back to nothing.
   */
  app.route(
    "/api/identity",
    identityRoutes(requireUser, identity, auditStore, {
      slackLinking: Boolean(
        coworker?.delivery?.webhooks.slack &&
          coworker.delivery.webhooks.identity,
      ),
      github:
        identityGithubCallback && config.githubApp && config.publicUrl
          ? {
              clientId: config.githubApp.clientId,
              publicUrl: config.publicUrl,
              encryptionKey: config.keyEncryptionKey,
            }
          : undefined,
    }),
  );

  app.get("/api/settings/instructions", requireUser, async (context) => {
    if (!userInstructions) {
      return context.json(
        { error: "Standing instructions are not available." },
        503,
      );
    }

    return context.json({
      // "" is what having written none looks like to a text box, and the store's null is what it
      // looks like to a database. The translation happens once, here.
      instructions: (await userInstructions.read(context.var.actor.id)) ?? "",
    });
  });
  app.put("/api/settings/instructions", requireUser, async (context) => {
    if (!userInstructions) {
      return context.json(
        { error: "Standing instructions are not available." },
        503,
      );
    }

    const body = (await context.req.json().catch(() => undefined)) as
      | { instructions?: unknown }
      | undefined;

    if (typeof body?.instructions !== "string") {
      return context.json({ error: "Send the instructions to save." }, 400);
    }

    /*
     * The cap is the store's rule, so the store is what enforces it and this catches the refusal
     * rather than checking the length again. A second copy of `> 4000` here is a second place for
     * the number to be changed in only one of them.
     */
    let saved: string;
    try {
      saved = await userInstructions.write(
        context.var.actor.id,
        body.instructions,
        /*
         * The trail records that they changed and how long they now are, NEVER what they say.
         *
         * The audit table is append-only and read by administrators, and this is a person's own
         * note about how they want to be spoken to. Recording the text would put it somewhere they
         * cannot edit it and somebody else can read it, which is not what a preferences screen
         * promises. The length is enough to answer the question a trail is for: when did this
         * change, and to what extent.
         *
         * Escouade (#909, cinquième lot) : enregistrer ses consignes, ou les effacer, est un
         * changement (`trace-obligatoire.ts`) : effacer n'arrête aucun accès. La ligne s'écrit sur
         * la transaction des consignes, et un refus du registre les laisse comme avant.
         */
        inscription(auditStore, (stored: string) => ({
          eventType: "configuration.changed",
          targetType: "user_instructions",
          targetId: context.var.actor.id,
          actorUserId: context.var.actor.id,
          payload: {
            change:
              stored === "" ? "instructions_cleared" : "instructions_saved",
            characters: stored.length,
            limit: INSTRUCTIONS_LIMIT,
          },
        })),
      );
    } catch (error) {
      if (error instanceof InstructionsTooLongError) {
        return context.json({ error: error.message }, 400);
      }
      // Escouade (#909) : les consignes défaites faute de trace, 503 `audit.write_failed`.
      const refus = refusSansTrace(context, error);
      if (refus) return refus;
      throw error;
    }

    return context.json({ instructions: saved });
  });
  app.get("/api/admin/status", requireUser, (context) => {
    const denied = requireAdmin(context);
    return denied ?? context.json({ status: "ok" });
  });
  app.get("/api/admin/audit-events", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!auditReader) {
      return context.json({ error: "Audit logging is not configured." }, 503);
    }

    try {
      const url = new URL(context.req.url);
      const format = url.searchParams.get("format");
      if (
        format !== null &&
        format !== "" &&
        format !== "json" &&
        format !== "csv"
      ) {
        return context.json(
          { error: 'Query parameter "format" must be "json" or "csv".' },
          400,
        );
      }
      /*
       * The export answers the same filtered query as the list — `eventType`,
       * `actorUserId`, `initiatorKind`, `targetType`, `targetId`, `bot`, `app`, `tool`, `effect`,
       * `intent`, `rule`, `chaine` (Escouade, #83), `from`, `to` — so the downloaded file and the table agree. Paging (`cursor`, `limit`) belongs to the
       * JSON list and is ignored here; the export walks every matching page
       * (`auditExportStream`) and names the file after the day it was pulled.
       *
       * Escouade (#549) : sans plafond, en flux. Deux lignes au registre : `audit.export_started`
       * avant le premier octet, et un export dont elle ne peut pas être écrite ne commence pas
       * (comme avant) ; `audit.exported` à la fin, avec le nombre de lignes et l'empreinte SHA-256
       * du fichier, pour qu'un RSSI vérifie un fichier reçu (`sha256sum`).
       */
      if (format === "csv") {
        const query = auditQueryFromUrl(url);
        const { cursor: _cursor, limit: _limit, ...filters } = query;
        const actorUserId = context.var.actor.id;
        if (auditStore) {
          await recordAuditEvent(auditStore, {
            eventType: "audit.export_started",
            targetType: "audit_trail",
            actorUserId,
            payload: { format: "csv", filters },
          });
        }
        const body = auditExportStream(auditReader, query, {
          onEnd: async (summary) => {
            if (!auditStore) return;
            await recordAuditEvent(auditStore, {
              eventType: "audit.exported",
              targetType: "audit_trail",
              actorUserId,
              payload: { format: "csv", ...summary, filters },
            });
          },
        });
        const day = new Date().toISOString().slice(0, 10);
        context.header("Content-Type", "text/csv; charset=utf-8");
        context.header(
          "Content-Disposition",
          `attachment; filename="audit-events-${day}.csv"`,
        );
        return context.body(body);
      }
      return context.json(await auditReader.list(auditQueryFromUrl(url)));
    } catch (error) {
      if (error instanceof AuditQueryError) {
        return context.json({ error: error.message }, 400);
      }
      throw error;
    }
  });
  const registre = coworker?.registre;
  if (registre)
    app.get("/api/admin/registre/protection", requireUser, async (context) => {
      const denied = requireAdmin(context);
      if (denied) return denied;
      try {
        return context.json(await registre.protection());
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "registre-protection-illisible",
            error: reasonWithoutStatement(error),
          }),
        );
        return context.json(personError("audit.protection_unreadable"), 503);
      }
    });
  if (coworker?.auditQuestions)
    app.route(
      "/api/admin/audit-events",
      createAuditAskRoutes({
        requireUser,
        complete: coworker.auditQuestions.complete,
        vocabulary: coworker.auditQuestions.vocabulary,
        ...(coworker.auditQuestions.now
          ? { now: coworker.auditQuestions.now }
          : {}),
        ...(auditStore ? { auditStore } : {}),
      }),
    );
  if (coworker?.whatIf)
    app.route(
      "/api/admin/what-if",
      createWhatIfRoutes({
        requireUser,
        ...coworker.whatIf,
        ...(auditStore ? { auditStore } : {}),
      }),
    );
  /*
   * Who is here, and what they may do.
   *
   * Administrator-only, like every other route in this group. A plain user reading the list would
   * learn every colleague's address and when they last signed in, which is not theirs to have.
   */
  app.get("/api/admin/people", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }

    /*
     * A page, not the deployment.
     *
     * `limit` is parsed strictly and clamped into range at the edge, against the same ceiling the
     * store enforces, so a caller cannot ask for everybody by naming a large number and a typo
     * like `12abc` is a 400 rather than a silently coerced page. `search` is what makes paging
     * usable: an administrator looking for one colleague should not have to walk pages to reach
     * them.
     */
    const url = new URL(context.req.url);
    const parsed = parsePageLimit(url.searchParams.get("limit"), MAX_PAGE);
    if (!parsed.ok) {
      return context.json({ error: parsed.error }, 400);
    }
    // An unbounded `search` becomes a `%...% ILIKE` full scan. Cap it so a multi-megabyte
    // query cannot be used as a cheap denial of service against the people table.
    const search = url.searchParams.get("search");
    if (search !== null && search.length > 200) {
      return context.json(
        { error: "A search of at most 200 characters is required." },
        400,
      );
    }

    const page = await peopleStore.list({
      ...(url.searchParams.get("search")
        ? { search: url.searchParams.get("search") as string }
        : {}),
      ...(url.searchParams.get("cursor")
        ? { cursor: url.searchParams.get("cursor") as string }
        : {}),
      ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    });
    const directory = peopleStore.directory;
    if (!directory?.declared.length) return context.json(page);
    return context.json({
      ...page,
      directory: {
        services: directory.declared,
        scim: directory.scim,
        empty: await directory.emptyServices(),
      },
    });
  });

  app.post(
    "/api/admin/people/:userId/services",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) return denied;
      const directory = peopleStore?.directory;
      if (!directory)
        return context.json({ error: "Les services sont indisponibles." }, 503);
      const body = await context.req.json().catch(() => null);
      const result = await directory.setByAdmin(
        context.req.param("userId"),
        context.var.actor.id,
        body?.services,
      );
      if (result === "interdit")
        return context.json(
          { error: "Modification des services interdite." },
          403,
        );
      if (result === "invalide")
        return context.json(
          { error: "Choisissez des services déclarés." },
          400,
        );
      if (result === "absent")
        return context.json({ error: "Personne introuvable." }, 404);
      return context.json({ ok: true });
    },
  );

  app.post("/api/admin/people/:userId/role", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }

    const body = await context.req.json().catch(() => null);
    const role = (body as { role?: unknown } | null)?.role;
    if (role !== "admin" && role !== "user") {
      return context.json(
        { error: "A role of admin or user is required." },
        400,
      );
    }

    const userId = context.req.param("userId");
    const person = await peopleStore.find(userId);
    if (!person) {
      return context.json({ error: "That person is not here." }, 404);
    }

    /*
     * The configured floor wins over the screen.
     *
     * Somebody named in INITIAL_ADMIN_EMAILS is promoted again at their next sign-in whatever this
     * route writes, so allowing the demotion would produce a screen that lies until they come back.
     * Refusing says the real thing: change the deployment's configuration.
     */
    if (person.configuredAdmin && role !== "admin") {
      return context.json(
        {
          error:
            "This deployment names that address in INITIAL_ADMIN_EMAILS, so they stay an administrator. Change the configuration instead.",
        },
        409,
      );
    }

    /*
     * Nobody demotes themselves.
     *
     * An administrator who does has just locked themselves out of the screen that would undo it,
     * and on a deployment with one administrator that is the whole deployment. Somebody else with
     * the role can do it, which is the check that makes handover possible without making lockout
     * a slip of the finger.
     */
    if (context.var.actor.id === userId && role !== "admin") {
      return context.json(
        { error: "You can't remove your own admin role." },
        409,
      );
    }

    if (person.role !== role) {
      const ligne = personEvent(context, "person.role_changed", person, {
        from: person.role,
        to: role,
      });
      /*
       * Escouade (#909) : un changement de rôle, dans un sens comme dans l'autre, est un
       * changement : le rôle et sa ligne dans la même transaction, ou rien, et la route répond 503
       * `audit.write_failed`. Nommer administrateur ouvre. Retirer ce rôle peut ouvrir aussi : les
       * permissions se règlent par rôle, et une permission fermée au seul rôle administrateur
       * s'ouvre à la personne qui redevient membre (revue de la PR 1645). Le geste d'arrêt, c'est
       * retirer la personne (route suivante).
       */
      try {
        await peopleStore.setRole(
          userId,
          role,
          inscription(auditStore, () => ligne),
        );
      } catch (error) {
        const refus = refusSansTrace(context, error);
        if (refus) return refus;
        throw error;
      }
    }

    return context.json({ person: await peopleStore.find(userId) });
  });

  app.post("/api/admin/people/:userId/access", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!peopleStore) {
      return context.json({ error: "People are not available." }, 503);
    }

    const body = await context.req.json().catch(() => null);
    const revoked = (body as { revoked?: unknown } | null)?.revoked;
    if (typeof revoked !== "boolean") {
      return context.json({ error: "revoked must be true or false." }, 400);
    }

    const userId = context.req.param("userId");
    const person = await peopleStore.find(userId);
    if (!person) {
      return context.json({ error: "That person is not here." }, 404);
    }

    // The same floor, for the same reason: removing somebody the configuration names would last
    // until their next sign-in and no longer.
    if (person.configuredAdmin && revoked) {
      return context.json(
        {
          error:
            "This deployment names that address in INITIAL_ADMIN_EMAILS, so they cannot be removed here. Change the configuration instead.",
        },
        409,
      );
    }

    // Nobody can remove themselves. An administrator who does has locked themselves out of the
    // screen that would undo it.
    if (revoked && context.var.actor.id === userId) {
      return context.json({ error: "You cannot remove your own access." }, 409);
    }

    /*
     * Escouade (#909) : la ligne `person.access_revoked` que le registre a refusée, comptée avec
     * celles du retrait de ses accès dans `notRecorded` (#522 : un registre en échec se dit à part,
     * jamais en silence).
     */
    let ligneManquee = 0;
    if (person.revoked !== revoked) {
      /*
       * Escouade (#645) : le retrait met en pause les tâches programmées de la personne, et la
       * ligne du registre les nomme (`routinesPaused`, leurs identifiants). Rendre l'accès ne les
       * remet pas en marche : la personne le fait elle-même.
       */
      /*
       * Escouade (#909) : retirer une personne est un geste d'arrêt. Il se fait même registre en
       * panne, sa ligne écrite après lui au mieux, et le retrait va au bout (ses accès, plus bas).
       * Avant, un registre en panne faisait échouer la route après le retrait de l'accès, et rien de
       * ce que la personne avait connecté n'était retiré. Rendre l'accès est un changement : la levée
       * et sa ligne dans la même transaction, ou rien, et la route répond 503 `audit.write_failed`.
       */
      if (revoked) {
        const payload = await peopleStore.revoke(userId, context.var.actor.id);
        const ecrite = await auMieux(
          auditStore,
          "admin-audit-write-failed",
          personEvent(context, "person.access_revoked", person, payload),
        );
        if (!ecrite) ligneManquee = 1;
      } else {
        try {
          await peopleStore.restore(
            userId,
            inscription(auditStore, () =>
              personEvent(context, "person.access_restored", person, {}),
            ),
          );
        } catch (error) {
          const refus = refusSansTrace(context, error);
          if (refus) return refus;
          throw error;
        }
      }
    }

    /*
     * Escouade (#522) : le retrait va au bout même quand le registre échoue sur l'un des accès, et
     * la réponse le dit à part (`notRecorded`, un nombre) : la personne est retirée, ses accès
     * aussi, et l'administrateur sait que le registre en a manqué. Le journal du serveur garde
     * chacun (`connector-retire-not-recorded`).
     */
    let retirement: { notRecorded?: number } | undefined;
    if (revoked) {
      try {
        retirement = await peopleStore.retireOwned(
          userId,
          context.var.actor.id,
        );
      } catch (error) {
        /*
         * Escouade (#559) : une partie du retrait a échoué. L'accès est retiré (plus haut), mais pas
         * tout ce que la personne avait connecté : la réponse dit l'échec (500), et compte à part
         * ce que le registre n'a pas pu inscrire du retrait de ses connecteurs, allé au bout
         * (`RetirementNotRecordedError`). Avant, ce nombre se perdait. Le journal du serveur garde
         * l'échec, sans la requête ni ses valeurs.
         */
        const missed =
          (error instanceof RetirementNotRecordedError
            ? error.notRecorded
            : 0) + ligneManquee;
        console.error(
          JSON.stringify({
            type: "person-retire-failed",
            userId,
            error: reasonWithoutStatement(error),
            ...(missed ? { notRecorded: missed } : {}),
          }),
        );
        return context.json(
          {
            ...personError("people.retire_failed"),
            ...(missed ? { notRecorded: missed } : {}),
          },
          500,
        );
      }
    }
    const notRecorded = (retirement?.notRecorded ?? 0) + ligneManquee;

    return context.json({
      person: await peopleStore.find(userId),
      ...(notRecorded ? { notRecorded } : {}),
    });
  });

  /*
   * The identity providers this deployment has registered.
   *
   * Not Better Auth's own `GET /sso/providers`, which answers with the ones the person asking
   * registered themselves. Two administrators therefore saw two different deployments: the second
   * one to open this screen found it empty and registered a provider that was already there. What is
   * registered is a fact about the deployment, so every administrator sees the same list.
   */
  app.get("/api/admin/identity-providers", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!identityProviders) {
      return context.json(
        { error: "Identity providers are not available." },
        503,
      );
    }

    return context.json({ providers: await identityProviders.list() });
  });

  /*
   * Remove one.
   *
   * Ours rather than Better Auth's `delete-provider`, which refuses unless the person asking is the
   * one who registered it. That leaves a provider nobody can remove as soon as the administrator who
   * set it up has left, which is the same moment somebody most needs to.
   */
  app.delete(
    "/api/admin/identity-providers/:providerId",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) {
        return denied;
      }
      if (!identityProviders) {
        return context.json(
          { error: "Identity providers are not available." },
          503,
        );
      }

      const providerId = context.req.param("providerId");
      /*
       * Escouade (#459) : les comptes des personnes restent (identity-provider-store.ts). Le nombre
       * est dit à l'administrateur et inscrit : réenregistré sous cet identifiant avec un autre
       * émetteur, le fournisseur ne retrouverait aucune de ces personnes.
       *
       * Escouade (#469, revue de la PR 462) : compté avant le retrait. Le retrait ne touche pas aux
       * comptes, donc le nombre est celui qui reste ; et un comptage qui échoue arrête la route avant
       * le retrait, au lieu de laisser un fournisseur retiré sans sa ligne au registre.
       */
      const linkedAccountsKept =
        await identityProviders.linkedAccounts(providerId);
      const removed = await identityProviders.remove(providerId);
      if (!removed) {
        // A screen somebody left open, or two administrators removing the same one. Saying so beats
        // reporting success for something that was not there.
        return context.json({ error: "There is no such provider." }, 404);
      }

      /*
       * Escouade (#909) : retirer un fournisseur ne fait que fermer une voie d'entrée (l'obligation
       * d'authentification unique ne dépend pas du nombre de fournisseurs) : c'est un geste d'arrêt,
       * fait même registre en panne, sa ligne écrite après lui au mieux.
       */
      await auMieux(auditStore, "admin-audit-write-failed", {
        eventType: "identity_provider.removed",
        targetType: "identity_provider",
        targetId: providerId,
        actorUserId: context.var.actor.id,
        payload: { removedBy: context.var.actor.email, linkedAccountsKept },
      });

      return context.json({ removed: true, linkedAccountsKept });
    },
  );

  app.get("/api/admin/credentials", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!credentialService) {
      return context.json(
        { error: "Credential storage is not configured." },
        503,
      );
    }

    return context.json({ credentials: await credentialService.list() });
  });
  app.post("/api/admin/credentials", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) {
      return denied;
    }
    if (!credentialService) {
      return context.json(
        { error: "Credential storage is not configured." },
        503,
      );
    }

    const body = await context.req.json().catch(() => null);
    const input = credentialInput(body, context.var.actor.id);
    if (!input) {
      return context.json({ error: "Credential input is invalid." }, 400);
    }

    try {
      return context.json(
        { credential: await credentialService.create(input) },
        201,
      );
    } catch (error) {
      // Escouade (#175) : une clé de genre « Modèle » sans adresse écrite, dite comme telle.
      if (error instanceof CredentialRefusedError) {
        return context.json({ error: error.message }, error.status);
      }
      // Escouade (#909) : la clé défaite faute de trace, 503 `audit.write_failed`.
      const refus = refusSansTrace(context, error);
      if (refus) return refus;
      throw error;
    }
  });
  app.post(
    "/api/admin/credentials/:credentialId/rotate",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) {
        return denied;
      }
      if (!credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }

      const body = await context.req.json().catch(() => null);
      const input = credentialInput(body, context.var.actor.id);
      if (!input) {
        return context.json({ error: "Credential input is invalid." }, 400);
      }

      try {
        return context.json({
          credential: await credentialService.rotate({
            ...input,
            previousCredentialId: context.req.param("credentialId"),
          }),
        });
      } catch (error) {
        if (error instanceof CredentialRefusedError) {
          return context.json({ error: error.message }, error.status);
        }
        // Escouade (#909) : le remplacement défait faute de trace, l'ancienne clé vivante.
        const refus = refusSansTrace(context, error);
        if (refus) return refus;
        throw error;
      }
    },
  );
  app.post(
    "/api/admin/credentials/:credentialId/revoke",
    requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) {
        return denied;
      }
      if (!credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }

      try {
        /*
         * Escouade (#464) : le jeton d'une personne pour un connecteur OAuth du catalogue est d'abord
         * révoqué chez le fournisseur, borné et sans bloquer, puis au coffre, et le registre dit ce
         * que le fournisseur a répondu. Tout autre identifiant passe par le coffre seul.
         */
        const personToken = await pluginStore?.revokePersonTokenAsAdmin({
          credentialId: context.req.param("credentialId"),
          actorUserId: context.var.actor.id,
        });
        if (personToken) {
          // Escouade (#494) : et le connecteur, pour que la page Identifiants dise ce qui s'est passé.
          const {
            id,
            revokedAt,
            connector,
            disconnect,
            notRecorded,
            alsoEnded,
            ...vendorRevocation
          } = personToken;
          return context.json({
            credential: { id, revokedAt },
            vendorRevocation,
            connector,
            disconnect,
            // Escouade (#522) : l'autre connecteur de La Suite tombé avec, et un registre en échec.
            ...(alsoEnded ? { alsoEnded } : {}),
            ...(notRecorded ? { notRecorded } : {}),
          });
        }
        /*
         * Escouade (#522) : révoqué, même quand le registre échoue ; l'échec est dit à part
         * (`notRecorded`), comme pour le jeton d'une personne.
         */
        const { notRecorded, ...credential } = await credentialService.revoke(
          context.req.param("credentialId"),
          context.var.actor.id,
        );
        return context.json({
          credential,
          ...(notRecorded ? { notRecorded } : {}),
        });
      } catch (error) {
        // Not found or already revoked: the second click on Revoke, answered as what it is.
        if (error instanceof CredentialRefusedError) {
          return context.json({ error: error.message }, error.status);
        }
        throw error;
      }
    },
  );
  app.get("/api/admin/package", requireUser, async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    if (!packageStatusReader) {
      return context.json({ error: "Tenant package is not configured." }, 503);
    }
    return context.json({ package: await packageStatusReader.active() });
  });
  /*
   * Where the worker hands a routine run back. Not under /api and not behind requireUser: the
   * worker is not a person with a session, it is another process on this deployment's own network,
   * and the shared secret below is its whole credential.
   *
   * Mounted only when a runner was built, so a deployment that never stood up a worker has no door
   * for this at all, rather than one that is mounted and permanently refuses.
   */
  if (routineRunner) {
    app.post("/internal/routines/run", async (context) => {
      const offered = context.req.header("authorization");
      const expected = config.workerSharedSecret
        ? `Bearer ${config.workerSharedSecret}`
        : null;
      /*
       * The no-secret-configured case is refused here, before any comparison, and with the exact
       * same response as a wrong secret. A deployment with no worker must not answer a guess any
       * differently than a deployment with a worker and a wrong key would.
       */
      if (!expected || !offered || !sameToken(offered, expected)) {
        /*
         * Recorded, because this is a boundary being held and every other one here leaves a row. A
         * worker with a stale or missing secret used to fail here in total silence: every routine
         * stopped firing and nothing anywhere said why, the same false negative `mcp.callback_refused`
         * exists to catch on the sibling unauthenticated boundary above.
         *
         * The reason is short and lives only in the row, never on the wire: the response below stays
         * byte-identical across all three causes on purpose (see the comment above), so this is the
         * one place the distinction is allowed to exist. The offered credential itself is never
         * recorded, not even a fragment of it.
         */
        if (auditStore) {
          try {
            await recordAuditEvent(auditStore, {
              eventType: "routines.dispatch_refused",
              targetType: "worker",
              initiator: DEPLOYMENT_INITIATOR,
              payload: {
                reason: !expected
                  ? "unconfigured"
                  : !offered
                    ? "missing-header"
                    : "mismatch",
                note: "A worker's bearer secret did not check out, so no routine run was dispatched.",
              },
            });
          } catch (error) {
            // Never fatal: the 401 above is already decided and sent. A trail that is briefly
            // unavailable is not a reason to turn a refusal into a 500.
            console.error(
              JSON.stringify({
                type: "routine-dispatch-audit-write-failed",
                error: reasonWithoutStatement(error),
              }),
            );
          }
        }
        return context.json({ error: "This endpoint is the worker's." }, 401);
      }
      const body = await context.req.json().catch(() => null);
      const routineRunId = (body as { routineRunId?: unknown } | null)
        ?.routineRunId;
      // An empty id is a string and used to answer 202 Accepted while the worker swallows the
      // failure. Only a non-empty id is accepted for dispatch.
      if (typeof routineRunId !== "string" || !routineRunId.trim()) {
        return context.json({ error: "A routineRunId is required." }, 400);
      }
      /*
       * Fire and answer: the consumer needs "accepted", not the outcome. The run row in
       * `routine_runs` carries the outcome, and the consumer finishes the work item on this 202.
       * Queue retries exist for DISPATCH failures only — a failed turn is final for this firing, and
       * the fatigue rule owns it. `run()` never throws by contract; this swallow only guards against
       * that contract being wrong without turning a bug there into an unhandled rejection here.
       */
      void routineRunner.run(routineRunId).catch(() => {});
      return context.json({ accepted: true }, 202);
    });
  }
  // The CopilotKit runtime, behind the same session guard as every other API route. Mounted last so
  // its own routing under /api/copilotkit cannot shadow an OpenBot route declared above.
  if (copilotHandler) {
    /*
     * The runtime admits the single-user administrator by itself (`resolveRequestActor`), from a
     * request its hooks may already have copied, so the connection it came on is checked here, in
     * front of it. A Recorder bearer is not the administrator: it resolves to its own connection and
     * is refused everywhere but the capture pass.
     */
    if (config.singleUser)
      app.use(
        "/api/copilotkit/*",
        createSingleUserGate(config.singleUserAccess, (request) =>
          Boolean(
            request.headers
              .get("authorization")
              ?.startsWith(RECORDER_BEARER_PREFIX),
          ),
        ),
      );
    // Mounted at the ROOT with the handler carrying its own basePath. Mounting it at
    // "/api/copilotkit" as well double-prefixes it: Hono strips the prefix before the handler sees
    // the path, so every route lands at /api/copilotkit/api/copilotkit/* and /info 404s. The browser
    // reports that as "Runtime info request failed with status 404" and every run fails before it
    // starts, with nothing at all in the server log.
    app.route("/", copilotHandler);
  }

  /**
   * May this person act as this Bot?
   *
   * The store's own read path already applies `canAccessAgent`, so asking it for the Bot is the same
   * question the roster and the runtime ask, rather than a second copy of the rule.
   *
   * A deployment with no profile store has no agents table and therefore no private Bot to protect:
   * its Bots come from the tenant package and are public to everybody who can sign in. Answering yes
   * there keeps that deployment working without weakening one that has owners.
   */
  const canUseBot: BotAccessCheck = agentProfileStore
    ? async (actor, botId) =>
        (await agentProfileStore.get(actor, botId)) !== null
    : async () => true;

  // The Bot computer. Acting on a page needs the gateway and the policy it enforces, so both arrive
  // together or the routes are not mounted. An ungoverned computer is not a reduced feature. It is
  // the one shape of this feature that must not exist.
  if (computerGateway && computerPolicy) {
    app.route(
      "/api/computers",
      createComputerRoutes(
        computerGateway,
        computerPolicy,
        requireUser,
        // Voir le collègue et pouvoir utiliser son poste sont deux droits distincts.
        agentProfileStore
          ? computerAccessCheck(
              agentProfileStore,
              Boolean(config.services?.length),
            )
          : canUseBot,
        pageFrames,
        auditReader,
        coworker?.botBrowser
          ? createBotBrowser({
              ...coworker.botBrowser,
              gateway: computerGateway,
              ...(auditStore ? { auditStore } : {}),
              ...(agentProfileStore
                ? {
                    botName: async (actor, botId) =>
                      (await agentProfileStore.get(actor, botId))?.name ?? null,
                  }
                : {}),
            })
          : undefined,
        auditStore,
        Boolean(config.services?.length),
        coworker?.repriseParLeServeur,
      ),
    );
    // Beside `/policy` and named in DEPLOYMENT_ROUTES with it: the computer router's Bot guard
    // steps aside for the name, and this answers it.
    if (coworker?.boundaryWriter)
      app.route(
        "/api/computers",
        createPolicyTranslateRoutes({
          requireUser,
          complete: coworker.boundaryWriter,
          ...(auditStore ? { auditStore } : {}),
        }),
      );
  }

  if (hostAccessBroker) {
    app.route(
      "/api/host-access",
      createHostAccessRoutes({
        broker: hostAccessBroker,
        desktopToken: desktopHostToken,
        requireUser,
        canUseBot,
        auditStore,
        botName: agentProfileStore
          ? async (botId, actor) =>
              (await agentProfileStore.get(actor, botId))?.name ?? null
          : undefined,
      }),
    );
  }

  let routing: HttpCoworkerRoutingService | undefined;
  if (agentProfileStore) {
    app.route(
      "/api/agents",
      createAgentRoutes(
        agentProfileStore,
        requireUser,
        // The same stance the computer uses: a laptop legitimately talks to its own services, a hosted
        // deployment must not. Passed from configuration rather than defaulted here, so "hosted and
        // permissive" cannot happen by forgetting something.
        config.computer?.allowPrivateHosts ?? false,
        // A Bot's own refusal goes in the same trail as everything else it does.
        auditStore,
        // Addresses this deployment named, which is how a hosted one reaches an agent on its own
        // network without dropping the floor for everything else.
        config.agentEndpointAllowedHosts,
        /*
         * What the Bot's own screen needs to show, and change, which Bots it may hand work to.
         *
         * Read per request rather than captured, for the reason the desk reads it per hop: a grant
         * made a minute ago counts and one revoked a minute ago stops counting. Absent with no
         * plugin store, which is a deployment where no Bot may address any other.
         */
        pluginStore
          ? {
              enabled:
                config.handoff.maxDepth > 0 && config.handoff.maxPerRun > 0,
              reachableFrom: (agentId) =>
                pluginStore.botsReachableFrom(agentId),
              // The same answer the write path checks, read up front so the screen can say it once.
              canHandOn: (agentId) => pluginStore.agentCanHandOn(agentId),
              // Escouade (#81, spec 16) : ce qui vient du paquet, pour la même section.
              team: {
                packageBotGrants: (agentId) =>
                  pluginStore.packageBotGrants(agentId),
              },
            }
          : undefined,
        // Whether a Bot made with no address can run here. Always: with a managed Bot it runs there,
        // and without one `create` makes a `built_in` Bot that runs in this server on the person's
        // instructions, as the personal edition's Personal Assistant does. Answering "is there a
        // managed Bot" told OpenBot Desktop, which has none, that nobody could make a Bot at all.
        true,
        // The managed Bot's address, so a coworker created without an endpoint — which creation
        // stores as running at this address — can be told apart from one a person hosts.
        config.managedAgent?.endpoint?.toString(),
        coworker?.shared?.use,
        // So testing one of our own addresses knocks with the token the run will use, rather than
        // reporting a refusal for a Bot this deployment started itself.
        config.managedAgent
          ? {
              token: config.managedAgent.token,
              endpoints: [
                config.managedAgent.endpoint,
                config.managedAgent.alsoRun,
              ].filter((url): url is URL => url !== undefined),
            }
          : undefined,
        // Whether a Bot can have a computer of its own here: only where the provider makes computers.
        {
          available: deploymentCanIsolate(config.computer),
          servicesEnabled: Boolean(config.services?.length),
          // Escouade (#1469) : sans ordinateur ici, aucun outil d'ordinateur n'est proposé.
          computer: config.computer !== undefined,
        },
        // An agent on the person's own loopback, dialled from this server's container.
        config.thisMachineHost
          ? { thisMachineHost: config.thisMachineHost }
          : undefined,
      ),
    );
    // Choosing a coworker for an untagged message needs the same permission-filtered roster the
    // agents routes read, so it is mounted here where that store is in scope. Only when a router was
    // configured; without one the composer keeps sending untagged messages to the default.
    if (intentRouter) {
      routing = createCoworkerRoutingService({
        store: agentProfileStore,
        router: intentRouter,
        auditStore,
        /*
         * Escouade : et les compétences apprises de la personne qui écrit (#61). Celles que le
         * collègue IA tient sont lues pour elle, comme son tour (#922, suite de #775).
         */
        skillsFor: pluginStore
          ? commandesPourLeRoutage(
              async (agentId, qui) =>
                (await pluginStore.listForAgent(agentId, qui)).skills.map(
                  (skill) => skill.slug,
                ),
              coworker?.apprentissage?.menu,
            )
          : undefined,
        /*
         * Which vendors each coworker holds tools for, so the router weighs what a coworker can
         * reach and not only what somebody wrote it was for. Only when there is a plugin store to
         * ask: a deployment with no connectors routes exactly as it did.
         */
        reachableSystems: pluginStore
          ? async (agentId, actorId) => {
              const granted = await pluginStore.listForAgent(agentId, actorId);
              return [
                ...new Set(
                  granted.tools.map(
                    (tool) =>
                      tool.toolName.replace(/^mcp__/, "").split("__")[0] ??
                      tool.toolName,
                  ),
                ),
              ];
            }
          : undefined,
      });
      app.route("/api/route", createRoutingRoutes(routing, requireUser));
    }
  }

  if (channelStore) {
    app.route(
      "/api/channels",
      createChannelRoutes(
        channelStore,
        requireUser,
        channelEvents && {
          hub: channelEvents,
          async maySend(headers, userId) {
            // #1265 : le rétablissement du compte ne rétablit pas la session
            // qui a ouvert cette connexion. La réception ne prolonge pas son bail.
            if (config.singleUser) return true;
            if (!auth || !roleRepository || !peopleStore) return false;
            const session = await auth.api.getSession({
              headers,
              query: { disableCookieCache: true, disableRefresh: true },
            });
            if (!session || session.user.id !== userId) return false;
            if (!(await sessionRole(session.user, roleRepository)))
              return false;
            return !(await peopleStore.isRevoked(session.user.email));
          },
        },
        auditStore,
        userPreferences,
        coworker?.accueil?.depart,
      ),
    );
  }

  if (attachmentDatabase) {
    /*
     * `bodyLimit` sits in front of the upload route itself, not beside the mount below: the handler
     * in channels/attachments.ts calls `file.arrayBuffer()` before it has looked at a single byte of
     * size, so an unbounded body is read into memory in full before anything gets the chance to
     * refuse it. A person (or an attacker) posting a 2GB body would have it buffered in RAM before
     * the 413 the handler already knows how to return. `MAX_IMAGE_BYTES` is the largest thing this
     * route could ever legitimately accept — a text upload is refused smaller, inside the handler,
     * once the sniffed type is known — so refusing anything larger at the door costs nothing a real
     * upload was ever going to use.
     *
     * The ceiling is `UPLOAD_BODY_LIMIT_BYTES` and not `MAX_IMAGE_BYTES` itself because THIS GATE
     * MEASURES A DIFFERENT THING FROM EVERY OTHER ONE. See that constant.
     */
    const channelAttachments = new Hono<{ Variables: AppVariables }>();
    channelAttachments.use(
      "*",
      bodyLimit({
        maxSize: UPLOAD_BODY_LIMIT_BYTES,
        /*
         * THE REFUSAL AT THE DOOR HAS TO LOOK LIKE THE HANDLER'S OWN.
         *
         * hono's default `onError` answers with the plain string "Payload Too Large". The composer
         * (app/src/components/channels/composer/attachments.ts) reads `{ error }` off every failed
         * upload and falls back to a generic `Could not upload "<name>"` when the body will not
         * parse as JSON — so the default body cost the person the one sentence that would have told
         * them what went wrong, on the single refusal where the reason is both knowable and
         * actionable. This is the same `{ error }` shape and the same number the handler's own 413
         * names, so the two paths are indistinguishable from the outside.
         *
         * THE FILENAME AND THE KIND ARE BOTH DELIBERATELY ABSENT, and for the same reason: nothing
         * has parsed the multipart body at this point, which is the entire reason this middleware
         * runs ahead of the handler. The handler's sentences can say `'notes.txt' is larger than the
         * 1MB limit for files` because by then it has sniffed the bytes. This one cannot, and must
         * not guess — a 9MB text file refused here as being over "the 8MB limit for images" would
         * send somebody off to shrink it to 7MB, whereupon the handler would refuse it a second time
         * with a different number. So the sentence names the only thing that is true of every body
         * this gate rejects: none of them can be under the largest ceiling the route has.
         */
        onError: (context) =>
          // Escouade (#196) : un code du catalogue (`shared/person-messages.ts`), qui écrit la limite
          // comme les refus du handler (`megabytes`), et que le compositeur dit dans la langue de
          // l'interface.
          context.json(
            personError("attachment.upload_too_large", {
              limitBytes: MAX_IMAGE_BYTES,
            }),
            413,
          ),
      }),
    );
    channelAttachments.route(
      "/",
      createChannelAttachmentRoutes(
        attachmentDatabase,
        requireUser,
        channelStore && agentProfileStore && coworker?.fileDAttente
          ? {
              channels: channelStore,
              profiles: agentProfileStore,
              models: coworker.modelChoices,
              onCreated: async (actor, channel, text) => {
                // Le choix est explicite. Le registre ne reçoit ni les mots ni la pièce.
                const agentId = channel.agentIds[0];
                if (agentId)
                  void routing
                    ?.route({
                      actor,
                      agentId,
                      text: (text.trim() || channel.name).slice(
                        0,
                        MAX_ROUTING_TEXT_LENGTH,
                      ),
                    })
                    .catch(() => undefined);
                await claimStarter(
                  actor,
                  channel,
                  userPreferences,
                  coworker.accueil?.depart,
                );
              },
            }
          : undefined,
      ),
    );
    app.route("/api/channels", channelAttachments);

    app.route(
      "/api/attachments",
      createAttachmentRoutes(attachmentDatabase, requireUser),
    );
  }

  if (routineStore) {
    app.route(
      "/api/routines",
      createRoutineRoutes(routineStore, requireUser, {
        runner: routineRunner,
        auditStore,
      }),
    );
  }

  if (coworker?.delivery) {
    app.route(
      "/api/delivery/webhooks",
      createDeliveryWebhookRoutes(coworker.delivery.webhooks),
    );
    app.route(
      "/api/delivery",
      createDeliveryRoutes({ ...coworker.delivery.authenticated, requireUser }),
    );
  }
  if (coworker?.recorder) {
    app.route(
      "/api/recorder",
      createRecorderRoutes({
        ...coworker.recorder,
        // A Disconnect in Settings, Browsers reaches the person's own OpenBot browser at once.
        ...(coworker.browser
          ? { onRevoked: browserConnectionRevoked(coworker.browser) }
          : {}),
        requireUser,
        requireRecorder: createRequireRecorder(
          coworker.recorder.resolve,
          coworker.recorder.onRefused,
        ),
        auditStore,
      }),
    );
  }
  if (coworker?.browser)
    app.route(
      "/api/browser",
      createBrowserRoutes({ ...coworker.browser, requireUser, auditStore }),
    );
  if (coworker?.lifecycle)
    app.route(
      "/api/bots",
      createBotLifecycleRoutes(coworker.lifecycle, requireUser),
    );
  /*
   * Signed in, unlike `/api/capabilities`, which anybody can read. The checklist names what this
   * deployment has and lacks, and for an admin which variables would close a gap, which is not a
   * visitor's to have before they sign in.
   */
  if (coworker?.setup)
    app.route("/api/setup", createSetupRoutes(coworker.setup, requireUser));
  if (coworker?.models)
    app.route("/api/models", createModelRoutes(coworker.models, requireUser));
  if (coworker?.modelChoices)
    app.route(
      "/api/channels",
      createModelChoiceRoutes(coworker.modelChoices, requireUser),
    );
  if (coworker?.fileDAttente)
    app.route(
      "/api/channels",
      createFileDAttenteRoutes(
        coworker.fileDAttente,
        requireUser,
        // Escouade (#505) : un message mis en attente fait de son sujet le sujet en cours.
        channelStore
          ? (actor, channelId) =>
              channelStore.markCurrentSubject(actor, channelId)
          : undefined,
      ),
    );
  if (coworker?.reactions)
    app.route(
      "/api/channels",
      createReactionRoutes(coworker.reactions, requireUser),
    );
  if (coworker?.groups)
    app.route("/api/groups", createGroupRoutes(coworker.groups, requireUser));
  if (coworker?.teamBots)
    app.route(
      "/api/team-bots",
      createTeamBotRoutes(coworker.teamBots, requireUser, coworker.shared?.use),
    );
  /*
   * BEFORE `/api/approvals`, which would otherwise take every path under it and answer 404 for
   * these. Needs the trail as well as the store: approving a Bot's use of a team account is a
   * decision somebody must be able to find later.
   */
  if (coworker?.shared && auditStore)
    app.route(
      "/api/approvals/shared-use",
      createSharedUseRoutes(coworker.shared.use, requireUser, auditStore),
    );
  // Before `/api/approvals` for the same reason: describing, replaying and saving team rules together.
  if (coworker?.approvals && coworker.approvalRules)
    app.route(
      "/api/approvals/team/rules",
      createApprovalRuleDraftRoutes({
        requireUser,
        service: coworker.approvals,
        vocabulary: coworker.approvalRules.vocabulary,
        ...(coworker.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
        ...(auditStore ? { auditStore } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    );
  // Before `/api/approvals` too: the admin's guidance for auto-review, checked, replayed and saved.
  if (coworker?.approvals)
    app.route(
      "/api/approvals/team/guidance",
      createReviewerGuidanceRoutes({
        requireUser,
        service: coworker.approvals,
        ...(coworker.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
      }),
    );
  if (coworker?.approvals)
    app.route(
      "/api/approvals",
      createApprovalRoutes(
        coworker.approvals,
        requireUser,
        pluginStore?.accesDocsDesDestinataires,
      ),
    );
  if (coworker?.passwords) {
    app.route(
      "/api/sign-in-requests",
      createSignInRoutes(
        coworker.passwords,
        requireUser,
        // A sign-in is typed into the Bot's computer, so it answers to the same rule.
        agentProfileStore
          ? computerAccessCheck(
              agentProfileStore,
              Boolean(config.services?.length),
            )
          : canUseBot,
      ),
    );
    app.route(
      "/api/passwords",
      createPasswordRoutes(coworker.passwords, requireUser),
    );
  }
  if (coworker?.proactive)
    app.route(
      "/api/proactive",
      createProactiveRoutes(
        coworker.proactive.store,
        coworker.proactive.engine,
        requireUser,
      ),
    );
  if (coworker?.tasks)
    app.route(
      "/api/tasks",
      createTaskRoutes(
        coworker.tasks.store,
        coworker.tasks.runner,
        requireUser,
      ),
    );
  if (coworker?.memory)
    app.route(
      "/api/memory",
      createMemoryRoutes(
        coworker.memory.store,
        coworker.memory.ingestion,
        requireUser,
      ),
    );
  if (coworker?.responsibilities) {
    const { store, engine, bindings } = coworker.responsibilities;
    app.route(
      "/api/responsibilities",
      createResponsibilityRoutes(
        store,
        engine,
        requireUser,
        bindings,
        coworker.responsibilities.triggers,
        coworker.shared?.use,
      ),
    );
    if (coworker.responsibilities.triggers) {
      app.route(
        "/api/events/triggers",
        coworker.responsibilities.triggers.ingressRoutes,
      );
      if (coworker.responsibilities.triggers.emailRoutes)
        app.route(
          "/api/events/email",
          coworker.responsibilities.triggers.emailRoutes,
        );
    }
    app.route(
      "/api/events/github",
      createGithubResponsibilityRoutes({
        bindingFor: bindings.githubBindingFor,
        ingest: (event) => engine.ingest(event),
      }),
    );
  }

  if (componentStore) {
    app.route(
      "/api/components",
      createComponentRoutes(
        componentStore,
        requireUser,
        auditStore,
        canUseBot,
        sandboxedStore,
        // Escouade (#631) : sur une instance à services, les fonctions de données ne comptent que
        // les lignes des collègues IA que la personne peut joindre.
        config.services?.length && agentProfileStore
          ? botsJoignables(agentProfileStore)
          : undefined,
      ),
    );
  }

  if (pluginStore) {
    // Describing what one Bot may do in one app, and replaying it. The save is the grants route's own.
    app.route(
      "/api/plugins",
      createAppGrantDraftRoutes({
        requireUser,
        store: pluginStore,
        ...(coworker?.boundaryWriter
          ? { complete: coworker.boundaryWriter }
          : {}),
        ...(auditStore ? { auditStore } : {}),
        ...(auditReader ? { auditReader } : {}),
      }),
    );
    app.route(
      "/api/plugins",
      createPluginRoutes(
        pluginStore,
        requireUser,
        canUseBot,
        {
          encryptionKey: config.keyEncryptionKey,
          /*
           * Whether the person a consent was started for still has access, asked when the callback
           * lands rather than when the flow began.
           *
           * The callback carries no session — identity comes from the state — so this is where the
           * question gets asked at all. `find` answers both halves of it: no row means a user id that
           * names nobody, and `revoked` means an administrator removed them while they were away at
           * the vendor. Either way there is no live person for a fresh refresh token to belong to.
           *
           * No people store means this deployment cannot answer the question, so it refuses rather
           * than assuming yes. It also cannot remove anybody, which is exactly why guessing here
           * would be a hole nothing else closes.
           */
          personHasAccess: async (userId) => {
            if (!peopleStore) return false;
            const person = await peopleStore.find(userId);
            return person !== undefined && !person.revoked;
          },
          // The deployment-wide fallback a Bot may present, as a yes or no. The secret itself stays
          // in config and is checked in `/api/agent-tools/call`; the surface only needs to know
          // whether a Bot without its own credential has any way to call back.
          botsMayCallBack: Boolean(config.agentToolToken),
          publicUrl: config.publicUrl,
          appUrl: config.appUrl,
        },
        composio,
        coworker?.shared,
        coworker?.apprentissage?.menu,
      ),
    );
  }

  /*
   * Where a framework Bot runs a tool.
   *
   * A Bot that runs its own loop, in its own process, is the honest shape: the run does not need a
   * browser and does not stop when one closes. What it must not have is a route to a vendor that
   * goes around this deployment, so it calls here and this calls the plugin store, which asks the
   * same two questions it asks of everything else and writes the same audit row.
   *
   * Authenticated by a shared secret rather than a session, because the caller is a service and has
   * no person behind it. Absent secret means the route does not exist: a deployment that has not
   * configured this refuses rather than accepting anybody who can reach the port.
   */
  if (pluginStore || deploymentToolCaller) {
    const legacyToken = config.agentToolToken ?? "";
    app.post("/api/agent-tools/call", async (context) => {
      /*
       * Who is calling, and on whose behalf. Two questions, two credentials.
       *
       * The header says which agent: its own token, issued to it, stored here only as a hash. The
       * body's `run` says which Bot and which person, signed by this deployment for this run.
       *
       * Both are required, and they are checked against each other. This used to be one
       * deployment-wide token with the Bot and the actor read straight out of the body, which meant
       * anything holding that token could spend any Bot's grants and write any name into the audit
       * trail. A forgeable trail is worse than no trail, because it is believed.
       */
      const body = (await context.req.json().catch(() => null)) as {
        name?: string;
        args?: Record<string, unknown>;
        run?: unknown;
      } | null;

      const verdict = await authoriseAgentCall({
        presented: context.req.header("x-openbot-agent-token") ?? "",
        run: body?.run,
        encryptionKey: config.keyEncryptionKey,
        legacyToken,
        lookup: async (hash) =>
          (await agentProfileStore?.agentForCallbackToken(hash)) ?? null,
      });
      if (!verdict.ok) {
        /*
         * Recorded, because this is a boundary being held and every other one here leaves a row.
         *
         * The three outcomes inside `callTool` are all written after the caller has proved which Bot
         * it is. A caller that fails to prove it never reaches them, so this refusal used to leave
         * nothing at all — and it is the refusal behind the product's most confusing failure: a Bot
         * whose token no longer matches the deployment's has every call rejected here, returns
         * nothing to its own model, and the model tells the person there were no results. A false
         * negative delivered as an answer, with the trail agreeing nothing had happened.
         *
         * No Bot id and no actor. Both live in the credential that just failed to verify, so writing
         * them down would put an unproven claim in the record. The tool name comes from the body and
         * is capped for the same reason: it is untrusted input, kept because "which tool was being
         * reached for" is the useful half of the question.
         */
        if (auditStore) {
          await recordAuditEvent(auditStore, {
            eventType: "mcp.callback_refused",
            targetType: "mcp_tool",
            initiator: DEPLOYMENT_INITIATOR,
            targetId:
              typeof body?.name === "string"
                ? body.name.slice(0, 120)
                : "unknown",
            payload: {
              refusal: verdict.reason,
              status: verdict.status,
              note: "A caller could not prove which Bot it was, so no grant was consulted.",
            },
          });
        }
        return context.json({ error: verdict.reason }, verdict.status);
      }

      const parsedCall = parseAgentToolCallInput(body);
      if (!parsedCall.ok) {
        return context.json({ error: parsedCall.error }, 400);
      }

      // Escouade (#83) : les entrées que cet appel écrit portent la chaîne signée dans l'assertion.
      const call = async () => {
        try {
          const deploymentResult = await deploymentToolCaller?.({
            name: parsedCall.value.ref,
            args: parsedCall.value.args,
            botId: verdict.botId,
            actorId: verdict.actorId,
            initiator: verdict.initiator,
            run: verdict.run,
          });
          if (deploymentResult) return context.json(deploymentResult);

          if (!pluginStore) {
            return context.json({
              text: `${REFUSAL_MARKER} That tool is not registered in this deployment.`,
              isError: true,
            });
          }

          const result = await pluginStore.callTool({
            ref: parsedCall.value.ref,
            args: parsedCall.value.args,
            botId: verdict.botId,
            // From the assertion, never the body: this is the name the audit row will carry.
            actorId: verdict.actorId,
            ...(verdict.initiator ? { initiator: verdict.initiator } : {}),
            // The conversation this run is in, signed with the rest: where a routine asked for "here" posts.
            ...(verdict.run.threadId ? { threadId: verdict.run.threadId } : {}),
          });
          // Worded by the helper the in-process door uses, so a framework Bot's model reads a vendor's
          // error as the vendor's and not as a result. Neither Bot words it on its way through.
          return context.json({
            text: vendorAnswer(result),
            isError: result.isError,
          });
        } catch (error) {
          /*
           * A refusal is an answer, not a failure: the Bot says what was blocked and carries on. The
           * marker leads it so a transcript can draw a refusal without reading the wording.
           *
           * AND THE SAME QUESTION THE IN-PROCESS DOOR ASKS, which this one asked of nothing at all.
           *
           * CRITERION. Nothing on the `isDeploymentFault` shelf has its message relayed from here,
           * and nothing leaving here carries a statement or a value bound to one.
           *
           * WHAT THIS SURFACE IS. The answer goes into the calling Bot's model as the tool result, so
           * it is the widest audience an error message in this deployment reaches: a model repeats
           * what it is handed — to the person asking, into whatever it writes next, and to the next
           * tool it calls. `plugins/tools.ts` wraps the identical `callTool` for a Bot running in
           * this process and has refused that shelf for exactly this reason since the
           * `ServerRowAmbiguousError` finding; the two doors to one store disagreeing meant a query
           * failure came back as `Failed query: … params: linear, usr_…` through one of them and as a
           * fixed sentence through the other. Which door a Bot arrives at is a deployment topology
           * decision and was never a disclosure decision.
           *
           * AND THROUGH {@link withoutStatement} AS WELL, because the two answer different questions
           * and `isDeploymentFault` says so itself: it "settles who may be told, not what". The shelf
           * decides whether this audience may hear a sentence at all; the door decides what any
           * sentence is allowed to contain. Today the two overlap on a query failure and this arm can
           * only be reached by something neither recognises — which is exactly the state the last two
           * findings in this area were found in, one predicate apart from a leak.
           *
           * AND ONLY A REFUSAL CARRIES THE MARKER, which is the in-process door's third question. The
           * transcript draws an answer that starts with it as a boundary holding, and the model reads
           * "Refused." as "not allowed". `callTool` throws `PluginRefusedError` for that, and rethrows
           * a vendor that broke after recording `mcp.call_failed`; marking every throw drew a vendor
           * outage, or a fault of this deployment's own, as a policy refusing.
           */
          /*
           * Escouade (#471) : un envoi déjà parti, ou peut-être parti, sur l'accord du propriétaire,
           * que le partage privé ne refait pas : sa phrase sans la marque de refus, comme à la porte
           * de `plugins/tools.ts`. Avant le refus, dont c'est une sous-classe.
           *
           * Escouade (#524, point 6) : et sans `isError`. Ni une panne ni un refus : rien n'a été
           * appelé. Seul un harnais distant lit ce drapeau ici (une action validée s'exécute dans le
           * serveur, `approvals/execute.ts`, pas par cette porte). Un harnais qui en fait un échec, comme
           * celui du Claude Agent SDK (`{"error": true, "content": …}`, voir `flaggedFailure` dans
           * `app/src/lib/plugins/tool-result.ts`), faisait lire à la personne une étape finie comme
           * les autres, avec cette enveloppe et la phrase anglaise du collègue IA. Sans le drapeau, la
           * phrase arrive seule, comme à la porte de `plugins/tools.ts`, et le fil la dit « non
           * exécutée », en français (`notSentAgain`).
           */
          if (error instanceof PrivateShareSentError) {
            return context.json({ text: error.message, isError: false });
          }
          if (error instanceof PluginRefusedError) {
            return context.json({
              text: `${REFUSAL_MARKER} ${withoutStatement(error)}`,
              isError: true,
            });
          }
          /*
           * Escouade (#412, point 2) : la phrase de la porte de `plugins/tools.ts`, mot pour mot.
           * Ce que dit l'erreur, sans sa requête (`withoutStatement`), suit la règle du détail d'une
           * erreur (PR 377, `reseauDit`) : une ligne, 300 caractères, échappée, et rien du tout si
           * elle porte une adresse.
           */
          return context.json({
            text:
              error instanceof Error && !isDeploymentFault(error)
                ? `That tool could not be called${reseauDit(withoutStatement(error))}`
                : "That tool could not be called.",
            isError: true,
          });
        }
      };
      return withSourceThread(
        verdict.run.sourceThreadId ?? verdict.run.threadId,
        () => avecChaine(verdict.run.chaine, call),
      );
    });
  }

  if (sandboxedStore) {
    app.route(
      "/api/sandboxed",
      // Escouade (#1041) : fermé, aucun composant publié n'est rendu aux conversations.
      createSandboxedRoutes(sandboxedStore, requireUser, {
        inConversations: config.sandboxedComponents,
      }),
    );
  }

  if (threadIdentity) {
    app.route(
      "/api/threads",
      createThreadRoutes(
        threadIdentity,
        requireUser,
        // The runtime's own store, which the durable runner fills at boot.
        createThreadReader({ getThread: getLocalThread }),
        pluginStore?.docsTranscripts,
      ),
    );
  }

  /*
   * The built app, served by the API that serves it.
   *
   * WHY THE SAME PROCESS. The app's API calls get no CORS from this server, deliberately, so the app
   * has to reach `/api` on its own origin. (The runtime answers CORS for this deployment's own origins
   * and the Recorder only; see `cors` in copilot.ts.) Two containers behind one ingress does that too, and costs a
   * path rule on every deployment plus a way for the two to disagree about which host they are on.
   * One process cannot disagree with itself.
   *
   * MOUNTED LAST, so every `/api` route above already claimed its path. The catch-all below would
   * otherwise answer an unmatched `/api` call with the app's HTML, which is the failure that reads
   * as "the API returned HTML" and takes an hour to place.
   *
   * Absent in development: Vite serves the app and proxies `/api` here, so `APP_DIST_DIR` is unset
   * and none of this mounts.
   */
  if (config.appDistDir) {
    const root = config.appDistDir;
    /*
     * Escouade (#433) : chaque page de l'application part avec la politique de sécurité du contenu en
     * rapport seul (`shared/csp.ts`). Rien n'est bloqué : le navigateur note ce que la règle aurait
     * refusé. Posée sur toute réponse HTML, avant `serveStatic`, parce que la page arrive par deux
     * chemins : `serveStatic` pour `/` et `/index.html`, la route ci-dessous pour un lien profond.
     */
    app.use("/*", async (context, next) => {
      await next();
      if (context.res.headers.get("content-type")?.startsWith("text/html"))
        context.res.headers.set(CSP_RAPPORT_SEUL_EN_TETE, CSP_RAPPORT_SEUL);
    });
    app.use("/*", serveStatic({ root }));
    /*
     * A single-page app owns its routing, so a path with no file behind it is not missing: it is a
     * route the browser resolves once index.html has loaded. Without this, every deep link and every
     * refresh away from `/` is a 404, which is the classic way this deployment shape breaks.
     *
     * Written out rather than a second `serveStatic`, whose `path` option is resolved relative to the
     * working directory and silently matches nothing when handed the absolute root used above.
     *
     * `/api` is excluded so an unmatched API route still answers as one. Returning the app's HTML to
     * a fetch that expected JSON is the failure that gets read as "the API returned HTML".
     */
    app.get("*", async (context) => {
      if (context.req.path.startsWith("/api")) return context.notFound();
      const index = Bun.file(`${root}/index.html`);
      if (!(await index.exists())) return context.notFound();
      return new Response(index, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });
  }

  return app;
}

function credentialInput(
  value: unknown,
  actorUserId: string,
): CredentialInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const body = value as Record<string, unknown>;
  /*
   * An allowlist, and deliberately narrower than `CredentialKind`.
   *
   * `CredentialKind` is derived from the schema enum, so it now includes `mcp_oauth_client` and
   * `mcp_user_token`. Neither belongs here. A user token is somebody's own grant and exists only as
   * the outcome of a consent they gave; a client is registered when a connector is added. Both are
   * written by the code that owns those flows, and an administrator hand-posting either would be
   * creating a credential attributed to a person who never agreed to it.
   *
   * So this list is not out of date with the enum — do not widen it to match.
   */
  if (
    (body.kind !== "model" &&
      body.kind !== "connector" &&
      body.kind !== "mcp") ||
    typeof body.provider !== "string" ||
    !body.provider.trim() ||
    typeof body.keyId !== "string" ||
    !body.keyId.trim() ||
    typeof body.plaintext !== "string" ||
    !body.plaintext ||
    !body.metadata ||
    typeof body.metadata !== "object" ||
    Array.isArray(body.metadata) ||
    Object.getPrototypeOf(body.metadata) !== Object.prototype
  ) {
    return null;
  }

  return {
    kind: body.kind,
    provider: body.provider.trim(),
    keyId: body.keyId.trim(),
    metadata: body.metadata as Record<string, unknown>,
    plaintext: body.plaintext,
    actorUserId,
  };
}
