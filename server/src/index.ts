import "./sovereign-defaults";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { computerGuidance } from "@openbot/shared/bot-prompt";
import {
  DEFAULT_PRODUCT_NAME,
  setProductName,
} from "@openbot/shared/product-name";
import { workOwner } from "@openbot/shared/work-owner";
import {
  createTurnRunner,
  type RunnerLike,
  type ThreadPlatform,
} from "@openbot/toolkit/run-turn";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  cataloguePourAccueil,
  installationsVisibles,
} from "./accueil/catalogue";
import { createAccueil, departPour } from "./accueil/propositions";
import { createActivityStore } from "./activity/activity";
import {
  auditRoutineStore,
  enterpriseControls,
  guardDeliveryStore,
  installEnterpriseControls,
  proactiveAdmin,
} from "./admin/controls";
import {
  modelAllowlistProblems,
  modelSettingsFixedBy,
} from "./admin/model-allowlist-config";
import { fixSettings } from "./admin/settings-store";
import { createActorAgentResolver } from "./agents/agent-resolver";
import {
  constructeurDuTour,
  coordinationDuTour,
} from "./agents/cablage-du-tour";
import {
  mintRunAssertion,
  readApprovedRunAssertion,
  readRunAssertion,
} from "./agents/callback-token";
import {
  installerChainesDesRuns,
  installerLecteurDeReprise,
} from "./agents/chaine";
import { createChainesDesRuns } from "./agents/chaine-des-runs";
import { canUseComputer } from "./agents/computer-access";
import { createConsultationScope } from "./agents/consultation";
import { wireCoordination } from "./agents/coordination-wiring";
import { createAgentFetch } from "./agents/endpoint";
import { createEquipes, lignesDAgents } from "./agents/equipe";
import { createHandoffDesk } from "./agents/handoff";
import { createHandoffRunner } from "./agents/handoff-runner";
import { startHandoffDelivery } from "./agents/handoff-wiring";
import { deploymentComputerSeats } from "./agents/isolation";
import {
  configureBotLifecycle,
  createBotLifecycleStore,
  isBotPaused,
} from "./agents/lifecycle";
import { createBotReset } from "./agents/lifecycle-reset";
import { createAgentProfileStore } from "./agents/profile-store";
import type { AgentActor } from "./agents/profile-types";
import { isUnattended, runModeOf } from "./agents/run-mode";
import {
  createRuntimeAgentLoader,
  recordExternalRunRefusal,
} from "./agents/runtime-agents";
import { createSubagents } from "./agents/subagent";
import { toolLimitRecorder } from "./agents/tool-limit";
import { serverTurnAdmission } from "./agents/turn-admission";
import {
  createWakeUpRunner,
  createWakeUpStore,
  wakeUpTools,
} from "./agents/wake-up";
import { createApp } from "./app";
import { cablerApprentissage, demarrerBalayage } from "./apprentissage/cablage";
import {
  CONTROLE_IMPOSSIBLE,
  controlerModeGrist,
} from "./approvals/bascule-grist";
import { lireChaineDeReprise } from "./approvals/chaine-reprise";
import { createDecisionWaits } from "./approvals/decision-waits";
import {
  createEtatDesAppels,
  createResultatsDuFil,
  filsAvecEtat,
} from "./approvals/etat-des-appels";
import { createParolesDepuis } from "./approvals/paroles-depuis";
import { createApprovedActionExecutor } from "./approvals/execute";
import {
  createPersonResponseTick,
  lanceurDesReprises,
} from "./approvals/person-response-sweep";
import { repeatApprovalPurges } from "./approvals/purge";
import { createQuestionAuthority } from "./approvals/question-authority";
import { createApprovalQuestions } from "./approvals/questions";
import { waitForReplyInTranscript } from "./approvals/reply-in-transcript";
import {
  createApprovalResumeTick,
  repeatApprovalResumes,
} from "./approvals/resume-sweep";
import { loadRuleVocabulary } from "./approvals/rule-vocabulary";
import { createApprovalStore } from "./approvals/store";
import { ApprovalRefusedError } from "./approvals/types";
import { createServerApprovalService } from "./approvals/wiring";
import {
  type AuditInitiator,
  addAuditTap,
  auditSink,
  createAuditReader,
  createAuditStore,
  DEPLOYMENT_INITIATOR,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "./audit";
import { readAuditVocabulary } from "./audit-ask";
import { startRetentionSweeps } from "./audit-retention";
import { createAuth, sessionLifetimeMs } from "./auth";
import { DEV_ACTOR, initializeDevActorUser } from "./auth/dev-actor";
import { signInAllowedEmailsLine } from "./auth/email-domain";
import { createEntra, withEntraBearer } from "./auth/entra";
import type { AuthService } from "./auth/guards";
import { createRoleRepository } from "./auth/guards";
import { createIdentityProviderStore } from "./auth/identity-provider-store";
import { createOrganizationAuth } from "./auth/organization";
import { organizationUserStore } from "./auth/organization-store";
import { openbotAddress } from "./browser/address";
import { botBrowserNetwork } from "./browser/bot-browser";
import { personBrowserEgressPolicy } from "./browser/egress";
import {
  botRecordRefusalHere,
  directBrowserComputers,
  gatewayBrowserComputers,
  personBrowserPlace,
  withPersonBrowsers,
} from "./browser/host";
import { personBrowserId, personBrowserInstallId } from "./browser/person";
import { CATALOGUE_LIVRE, chargerCatalogue } from "./catalogue/fiches";
import { createCatalogueAdmin } from "./catalogue/mise-a-jour";
import { activiteDuGroupe } from "./channels/apercu";
import {
  loadActorAttachment,
  markAttachmentsSent,
} from "./channels/attachments";
import {
  createChannelEventHub,
  startChannelActivityListener,
} from "./channels/events";
import { createFileDAttente, forgetTurn } from "./channels/file-d-attente";
import {
  answersFromQueue,
  channelBotOf,
  createFileServeur,
  queueTurn,
  SERVER_DRAIN_EVERY_MS,
} from "./channels/file-d-attente-serveur";
import {
  createGroupConversations,
  createGroupStore,
  type GroupBot,
  purgeSettledGroupTurns,
} from "./channels/group";
import { initializeGroupServices } from "./channels/group-service";
import { createModelChoices } from "./channels/model-choice";
import { installPdfOcr } from "./channels/pdf-attachments";
import { createReactions } from "./channels/reactions";
import {
  type ChannelStore,
  createChannelStore,
  supprimerPourLaReinitialisation,
} from "./channels/routes";
import { createRunSources } from "./channels/run-source";
import { createStallGuard } from "./channels/stall-guard";
import {
  purgeConversationSubthreads,
  purgingSubthreadsOnDelete,
  subagentGuard,
} from "./channels/subthreads";
import {
  forgetSettledSummaries,
  offerChannelsAwaitingSummary,
  summariseClaimedChannels,
} from "./channels/summary";
import { createThreadIdentity } from "./channels/thread-identity";
import { createChannelTitler } from "./channels/titler";
import { installChatCompletionsNormalizer } from "./chat-completions-content";
import { headlessComponentCatalog } from "./components/headless";
import { createSandboxedStore } from "./components/sandboxed";
import { createComponentStore } from "./components/store";
import { computerNavigationOptions } from "./computer/bot-navigation";
import { createComputerGateway } from "./computer/gateway";
import { createHeadlessComputerTools } from "./computer/headless-tools";
import {
  createRepriseParLeServeur,
  createVeiller,
} from "./computer/help-queue";
import { createHelpResumeTick, purgeSettledHelp } from "./computer/help-resume";
import { createHelpWatchTick } from "./computer/help-watch";
import { createPageFrameStore } from "./computer/page-frames";
import { startPolicyListener } from "./computer/policy-listener";
import {
  pushEgressPolicy,
  withPolicyPushOnWake,
} from "./computer/policy-network";
import {
  createPolicyStore,
  DEFAULT_ACTION_POLICY,
} from "./computer/policy-store";
import { setActionPolicySource } from "./computer/policy-withheld";
import {
  createComputerProvider,
  describeComputerIsolation,
} from "./computer/provider";
import { createSeatTurns } from "./computer/seat-turns";
import { createSnapshotStore } from "./computer/snapshot-store";
import { intelligenceLeftovers, loadServerConfig } from "./config";
import { installerConsommation } from "./consommation/budget";
import { middlewareConsommation } from "./consommation/enregistrement";
import { enregistrerExecution } from "./consommation/store";
import {
  chooseOpenAIApi,
  type LoadAttachment,
  mountCopilotRuntime,
  normalizeModelBaseUrls,
  runtimeModelForEnvironment,
  type ToolSelection,
} from "./copilot";
import {
  createCredentialAdminService,
  createCredentialStore,
  credentialNamesReader,
  resolveModelApiKey,
} from "./credentials";
import { createDatabase, type Database } from "./db/client";
import { reasonWithoutStatement } from "./db/query-failure";
import { brokeredConnections, recorderConnections, users } from "./db/schema";
import { createDeliveryRouter, DELIVERY_WORK_KINDS } from "./delivery/router";
import { configuredDeliveryProviders } from "./delivery/routes";
import { createDeliveryScopes } from "./delivery/scope";
import { createDeliveryStore } from "./delivery/store";
import { deliveryTurn } from "./delivery/turn";
import type { DeliveryScope } from "./delivery/types";
import { DeliveryRefusedError } from "./delivery/types";
import { createPdfOcr } from "./documents/pdf-ocr";
import { editionHasMemory, setEdition } from "./edition";
import { startHttpServer } from "./http-server";
import { githubCallbackRoutes } from "./identity/github-callback";
import { retireIdentityLinks, retireOwnedAccounts } from "./identity/retire";
import { createServiceDirectory } from "./identity/services";
import { slackCodeRedeemer } from "./identity/slack-redeem";
import { createIdentityStore } from "./identity/store";
import { avertissementDeLaListeHorsUe } from "./lieu-des-modeles";
import { createMemoryDefaults } from "./memory/defaults";
import { createMemoryIngestion } from "./memory/ingestion";
import {
  createRappelParSens,
  RATTRAPAGE_PREMIER_MS,
  RATTRAPAGE_TOUTES_LES_MS,
  vectoriseurDuFournisseur,
} from "./memory/rappel-par-sens";
import { createMemoryRuntime } from "./memory/runtime";
import { createMemoryStore } from "./memory/store";
import { offeredMemoryTools } from "./memory/tools";
import { storedKeyWithoutAddressWarning } from "./model-address";
import { reportModelAvailability } from "./model-availability-check";
import { createModelCatalogue } from "./model-catalogue";
import {
  createGrantBotCheck,
  createGrantBotNames,
  instanceIdentityProviderOrigins,
} from "./passwords/grants";
import { createGrantNotice, createSignInNotifier } from "./passwords/resume";
import { mettreEnFileLaReprise } from "./passwords/resume-queue";
import {
  createSignInResumeTick,
  purgeSettledSignInResumes,
} from "./passwords/resume-sweep";
import { createSignInService } from "./passwords/service";
import { createPasswordStore } from "./passwords/store";
import { createEcartDeLaPersonne, SansRole } from "./people/ecart";
import { createOnboardingStore } from "./people/onboarding";
import { createProfileStore } from "./people/profile";
import { createPeopleStore } from "./people/store";
import { BROKERED_PROFILE } from "./plugins/access";
import { UNFINISHED_REVOCATION_AFTER_MS } from "./plugins/account-check";
import { createAccountModeSwitch } from "./plugins/account-mode";
import { appAccessTools } from "./plugins/app-access-tool";
import { useArcadeClient } from "./plugins/arcade";
import { createArcadeClient } from "./plugins/arcade-adapter";
import { assertActivatable, providerDecision } from "./plugins/broker";
import { useRoutineTools } from "./plugins/builtin-routines";
import {
  catalogueAppsWarning,
  publicSourcesWarning,
} from "./plugins/catalogue";
import { useComposioClient } from "./plugins/composio";
import { createComposioClient } from "./plugins/composio-adapter";
import { preparerDepotSurOrdinateur } from "./plugins/fichier-ordinateur";
import { groupScopeForThread, sourceThreadId } from "./plugins/group-source";
import { backfillBrokeredLogos } from "./plugins/logos";
import { installerCoffreAgenda } from "./plugins/agenda-coffre";
import { installerCoffreMessagerie } from "./plugins/messagerie-coffre";
import { redirectUriFor } from "./plugins/oauth";
import { createAttendreLaConnexion } from "./plugins/connexion-attendue";
import {
  createCompteConnecteDepuis,
  createConnexionResumeTick,
  createConnexionWatchTick,
  purgeSettledConnexions,
} from "./plugins/connexion-reprise";
import {
  ensureAlwaysOnApp,
  ensurePersonalSkills,
  ensurePersonalSkillsOwned,
  personalDefaultAppsMemory,
  personalDefaultsDeps,
  startPersonalDefaultApps,
  withPersonalDefaults,
} from "./plugins/personal-defaults";
import {
  arcadeVerifierNotice,
  ownsBrokerProject,
  selectProviderWiring,
  storedProvider,
} from "./plugins/provider-wiring";
import { startBrokeredRelist } from "./plugins/relist";
import { searxngSearchPage } from "./plugins/searxng-address";
import {
  createSharedUseGate,
  createSharedUseStore,
} from "./plugins/shared-use-store";
import { ensureSingleUserIdentity } from "./plugins/single-user-identity";
import { createServerPluginStore } from "./plugins/store";
import {
  connectedSystems,
  grantedSkills,
  grantedTools,
  REFUSAL_MARKER,
  vendorAnswer,
} from "./plugins/tools";
import { createProactiveEngine } from "./proactive/engine";
import { checkInOfferTools } from "./proactive/offer-tool";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "./proactive/private-share";
import {
  guardProactiveCallback,
  restrictToolsForRun,
} from "./proactive/restriction";
import { checkInToolsFor, createCheckInScope } from "./proactive/scope";
import { createProactiveStore } from "./proactive/store";
import { createProviderOAuthProxy } from "./provider-oauth";
import { createRecorderExtension } from "./recorder/wiring";
import {
  ligneDuJournal,
  lireProtectionDuRegistre,
} from "./registre-protection";
import { createRequestActor } from "./request-actor";
import { createResponsibilityBindingStore } from "./responsibilities/bindings";
import {
  useGoalTools,
  withoutGoalCopiesInGoalRun,
} from "./responsibilities/chat-tools";
import {
  createEmailTriggerRoutes,
  createSnsVerifier,
  fetchText as fetchSnsText,
  inboundEmailConfigFromEnv,
} from "./responsibilities/email";
import {
  createSlackTriggerIngest,
  slackAccessFrom,
  useSlackChannelMembership,
  useSlackTriggerIngest,
} from "./responsibilities/slack";
import { createResponsibilityStore } from "./responsibilities/store";
import { responsibilityTools } from "./responsibilities/tools";
import { createTriggerIngressRoutes } from "./responsibilities/trigger-routes";
import { useTriggerTools } from "./responsibilities/trigger-tools";
import { createTriggerStore } from "./responsibilities/triggers";
import type {
  Responsibility,
  ResponsibilityEventResult,
} from "./responsibilities/types";
import { createServerResponsibilityEngine } from "./responsibilities/wiring";
import { createRoutineRunner } from "./routines/runner";
import { createRoutineStore } from "./routines/store";
import { createIntentRouter } from "./routing/classify";
import {
  createModelCompleter,
  createSkillChooser,
  routingModelFor,
} from "./routing/model";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "./runtime/local-thread-platform";
import { PostgresAgentRunner } from "./runtime/postgres-agent-runner";
import { createSetupSources, modelKeyOf } from "./setup/checklist";
import { createComputerCheck } from "./setup/computer-check";
import { createTaskRunner } from "./tasks/runner";
import { createTaskStore } from "./tasks/store";
import { createTaskTurn } from "./tasks/turn";
import { createTeamBots } from "./team-bots/team-bots";
import { createProductTelemetry } from "./telemetry/product";
import { productHeadlessBoundary } from "./telemetry/product-boundaries";
import {
  createPackageStatusReader,
  deploymentNameOf,
  loadTenantPackage,
  synchronizeTenantPackage,
} from "./tenant-package";
import { reglerLesImagesDOutils } from "./tool-images";
import type { Inscription } from "./trace-obligatoire";
import { createUserInstructionsStore } from "./user-instructions";
import { createUserPreferencesStore } from "./user-preferences";
import {
  CODE_SORTIE_SERVEUR_DEJA_LANCE,
  MESSAGE_SERVEUR_DEJA_LANCE,
  prendreVerrouInstance,
} from "./verrou-instance";
import { createVoiceSessionStore } from "./voice/sessions";
import { createVoiceSummarizer } from "./voice/summary";
import { readAuditEvent, readWhatIfVocabulary } from "./what-if";
import { repeatAfterEach, repeatHousekeeping } from "./work/loop";
import { createWorkQueue, type WorkOfferedListener } from "./work/queue";
import type { DependancesDeReprise } from "./work/reprise-d-une-attente";

const config = loadServerConfig();
const servicesEnabled = Boolean(config.services?.length);
// Escouade (#31) : un ancien déploiement CopilotKit Intelligence démarre ici sur Postgres, où ses
// conversations ne sont pas. Le dire au démarrage, par le nom des variables seulement.
{
  const leftovers = intelligenceLeftovers(process.env);
  if (leftovers.length > 0)
    console.warn(
      JSON.stringify({
        type: "intelligence-variables-ignored",
        variables: leftovers,
        message: `Ces variables de CopilotKit Intelligence ne sont plus lues : ${DEFAULT_PRODUCT_NAME} garde les conversations dans Postgres, où celles d'Intelligence ne sont pas. Retirez-les de la configuration.`,
      }),
    );
}
// Escouade (#996) : une clé inconnue dans OPENBOT_CATALOGUE_APPS n'ouvre rien. Le dire au démarrage,
// par la clé seule, plutôt que laisser fermée sans un mot l'application que l'exploitant voulait ouvrir.
{
  const catalogueApps = catalogueAppsWarning(process.env);
  if (catalogueApps) console.warn(JSON.stringify(catalogueApps));
}
// Escouade (#1577) : de même, un nom inconnu dans OPENBOT_PUBLIC_SOURCES (« données-ouvertes »
// accentué) laisse « Données ouvertes » fermée. Le dire au démarrage, par le nom seul.
{
  const publicSources = publicSourcesWarning(process.env);
  if (publicSources) console.warn(JSON.stringify(publicSources));
}
/*
 * Escouade (#198) : un seul serveur par base. Le verrou d'instance est pris avant toute autre
 * lecture de la base, et tenu jusqu'à la sortie du processus, qui ferme sa connexion : l'arrêt
 * (SIGTERM, plus bas) écrit les conversations en base avant de sortir, verrou encore tenu. Voir
 * `verrou-instance.ts`.
 *
 * Verrou perdu : le serveur vide d'abord les conversations en file vers la base, 5 s au plus (si
 * Postgres est tombé, elles échouent vite ; si seule la connexion du verrou est tombée, le pool les
 * écrit), puis sort en erreur. Dans l'image, s6 le relance : il reprend le verrou, ou est refusé.
 * Refusé, il sort avec `CODE_SORTIE_SERVEUR_DEJA_LANCE`, sur lequel l'image arrête le conteneur
 * (`docker/s6/s6-rc.d/api/finish`).
 */
const VIDAGE_SUR_PERTE_MS = 5_000;
let viderAvantSortie: () => Promise<unknown> = async () => undefined;
const verrouInstance = await prendreVerrouInstance(config.databaseUrl, {
  surPerte: (raison) => {
    console.error(
      JSON.stringify({
        type: "verrou-instance-perdu",
        raison,
        message:
          "Ce serveur ne tient plus le verrou d'instance de sa base : il s'arrête, pour qu'aucun second serveur ne tourne à côté de lui. Relancé, il reprend le verrou, ou refuse de démarrer si un autre serveur l'a pris.",
      }),
    );
    void Promise.race([
      viderAvantSortie().catch(() => undefined),
      Bun.sleep(VIDAGE_SUR_PERTE_MS),
    ]).finally(() => process.exit(1));
  },
});
if (!verrouInstance) {
  console.error(
    JSON.stringify({
      type: "serveur-deja-lance",
      message: MESSAGE_SERVEUR_DEJA_LANCE,
    }),
  );
  process.exit(CODE_SORTIE_SERVEUR_DEJA_LANCE);
}
// Before anything resolves a capability or reads an enterprise setting. See edition.ts.
setEdition(config.edition);
// One person on their own machine is shown every model their credential lists; nothing narrows it.
// Escouade (#29) : en équipe, MODEL_ALLOWLIST fixe la liste des modèles ; l'écran ne la change plus.
{
  const fixedModels = modelSettingsFixedBy(config);
  if (fixedModels) fixSettings(fixedModels);
}
// Read with the rest of the configuration, where an empty variable is an absent one. See
// `serverPort` in config.ts for what `process.env.PORT ?? …` did with `PORT=` instead.
const port = config.port;
const database = createDatabase(config.databaseUrl);
const refusGrist = await controlerModeGrist(
  database.$client,
  servicesEnabled ? "services" : "instance",
  "demarrage",
).catch(() => CONTROLE_IMPOSSIBLE);
if (refusGrist) {
  console.error(
    JSON.stringify({ type: "mode-grist-refuse", message: refusGrist }),
  );
  process.exit(78); // EX_CONFIG : s6 arrête le conteneur au lieu de relancer les reprises.
}
/*
 * Fork souverain : les conversations sont tenues par ce runner, en base, et en mémoire dans les
 * bornes ci-dessous. C'est le seul mode : CopilotKit Intelligence est retiré d'Escouade.
 *
 * Les bornes sont celles du runtime (`ɵINMEMORY_DEFAULTS` de `@copilotkit/runtime`), écrites ici
 * pour qu'on les lise : 1 000 conversations en mémoire pour tout le processus (fils de sous-agents
 * et de consultations compris), 100 runs par conversation, 512 Mo. Au-delà, la conversation la
 * moins récemment utilisée quitte la mémoire, reste en base, et y est relue à sa prochaine lecture
 * (#190, `docs/deployment.md`). Le démarrage ne remet en mémoire que les plus récentes.
 */
const durableRunner = await PostgresAgentRunner.create({
  database,
  maxThreads: 1_000,
  maxRunsPerThread: 100,
  maxBytes: 512 * 1024 ** 2,
});
viderAvantSortie = () => durableRunner.flush();
const productTelemetry = await createProductTelemetry({
  privacyKey: config.keyEncryptionKey,
  deploymentId: config.deploymentId,
});
addAuditTap(productTelemetry.recordAudit);
const prepareProductRunInput = productHeadlessBoundary(productTelemetry);
const profileStore = createProfileStore(database);
// Every dispatch point asks this database whether its person paused the Bot. See agents/lifecycle.ts.
configureBotLifecycle({ database });
// Escouade (#83) : où la porte du navigateur lit la chaîne d'une demande qu'une relance reprend.
installerLecteurDeReprise(lireChaineDeReprise(database));
// Escouade (#155) : la chaîne de chaque run du navigateur, relue par ses actions d'ordinateur.
const chainesDesRuns = createChainesDesRuns(database);
installerChainesDesRuns(chainesDesRuns);
// Le budget de jetons, lu aux deux portes d'un tour (consommation/budget.ts, #69).
installerConsommation({ database, regles: config.consommation });
await initializeDevActorUser(database, config.singleUser);
// The vault, built before the agent store because a customer's agent may sit behind a key and that
// key belongs here rather than on the agent row. See agents/auth-header.ts.
const credentialStore = createCredentialStore(database);
// Escouade (#5) : l'accès de chaque personne à sa messagerie, lu dans le coffre par le seul transport
// de la messagerie, pour la personne de la session (plugins/messagerie-coffre.ts).
installerCoffreMessagerie({
  store: credentialStore,
  encryptionKey: config.keyEncryptionKey,
});
// Escouade (#1051) : de même, l'accès de chaque personne à son agenda CalDAV (plugins/agenda-coffre.ts).
installerCoffreAgenda({
  store: credentialStore,
  encryptionKey: config.keyEncryptionKey,
});
const identityStore = createIdentityStore(database, credentialStore);
const agentVault = {
  store: credentialStore,
  reader: credentialStore,
  encryptionKey: config.keyEncryptionKey,
};
const agentProfileStore = createAgentProfileStore(
  database,
  config.managedAgent?.endpoint,
  agentVault,
  // Escouade (#42) : la seule personne du mode mono-utilisateur est administrateur. Voir `ownerRoleOf`.
  { singleUser: config.singleUser },
);
// Read here rather than beside the synchronise below, because the package names the deployment and
// the channel store needs that name before it can mint a thread id.
const tenantPackage = await loadTenantPackage(config.tenantPackageDirectory);
// Escouade (#24) : le nom du produit que lisent les collègues IA et les personnes, celui du paquet,
// avant que quoi que ce soit ne construise une consigne ou une notification. Voir product-name.ts.
setProductName(tenantPackage.productName);
// The package's id unless DEPLOYMENT_ID says otherwise, and the id the deployment was set up under if
// the package has since been renamed. See `deploymentNameOf`.
const deploymentId =
  config.deploymentId ?? (await deploymentNameOf(database, tenantPackage));
const threadIdentity = createThreadIdentity(deploymentId);
await initializeGroupServices(database, config.services ?? []);
const baseChannelStore = createChannelStore(
  database,
  agentProfileStore,
  threadIdentity,
  config.services,
  (userId) => ecartDeLaPersonne(userId),
);
/**
 * A person spoke in one of their conversations. Bound once memory defaults exist (memory/defaults.ts):
 * a conversation with one Bot switches on that Bot's research and memory sources for this person.
 */
let personSpoke: ((ownerUserId: string, channelId: string) => void) | undefined;
/*
 * Supprimer une conversation supprime aussi les fils de ses sous-agents et consultations, de la
 * mémoire du runner durable et de la base (channels/subthreads.ts).
 */
const channelStore: ChannelStore = purgingSubthreadsOnDelete(
  {
    ...baseChannelStore,
    async recordActivity(actor, channelId, activity, source) {
      await baseChannelStore.recordActivity(actor, channelId, activity, source);
      if (activity.agentId === null) personSpoke?.(actor.id, channelId);
    },
  },
  { database, ...(durableRunner ? { memory: durableRunner } : {}) },
);
const channelEvents = createChannelEventHub();
/**
 * Which components each Bot may answer with.
 *
 * Nothing is seeded here. The catalogue is a fact about the build; a fork that ships four components
 * of its own should start with four rows, and the only thing that can enumerate them is
 * the app that compiled them. It announces itself on load; this process learns what exists from that,
 * and owns only what may be done with it.
 */
const componentStore = createComponentStore(database);
// Its own connection is held for the life of the process; announced activity from any instance
// arrives here and is fanned out to connected members.
const channelActivityListener = await startChannelActivityListener(
  config.databaseUrl,
  channelEvents,
);
const roleRepository = createRoleRepository(database);
const loadAgentsForActor = createRuntimeAgentLoader(
  database,
  agentVault,
  config.managedAgent,
  /*
   * Un collègue IA à adresse externe refusé au lancement, au registre (voir `external-endpoint.ts`).
   * Son propre magasin du registre : `bootAuditStore` n'est construit que plus bas, et un magasin ne
   * garde rien d'autre que la base.
   */
  recordExternalRunRefusal(createAuditStore(database), DEV_ACTOR.id),
  { singleUser: config.singleUser },
);
await synchronizeTenantPackage(database, tenantPackage);
/*
 * Escouade (#96, spec 02 §1) : le catalogue de collègues IA livré avec Escouade. Une fiche fautive
 * est écartée, et le journal le dit (`catalogue-entry-skipped`) ; le serveur démarre quand même.
 * L'écran Catalogue (#97) en montre les fiches et les raisons, et installe les fiches proposées
 * (`catalogue/installation.ts`). Lu une fois : une fiche change avec la version du serveur.
 */
const catalogueLivre = await chargerCatalogue(CATALOGUE_LIVRE);
/*
 * Built before `auth`, because the deny list is consulted during sign-in and the store is what
 * holds it. It needs the administrator list too, so it can tell the screen which people the
 * deployment's configuration has already decided about.
 */
const serviceDirectory = createServiceDirectory(
  database,
  config.services,
  config.scimEnabled,
);
const peopleStore = createPeopleStore(
  database,
  config.auth?.initialAdminEmails ?? [],
  /*
   * Removing somebody retires what they connected: their plugin credentials and connections, and
   * their linked outside accounts (which keep resolving to them, now refused; the tokens are revoked
   * and every link needs reconnecting). Both halves run whichever fails, and the failure is rethrown
   * after (see retireOwnedAccounts).
   *
   * A closure, because `pluginStore` is built further down: this has to exist before `auth` does,
   * and that one needs the vault and the policy. `pluginStore` is read only when the closure runs —
   * an administrator or the directory removing somebody, never during module initialisation — so by
   * then the binding is there. The linked-account half writes its audit rows through a store made
   * when it runs, after its transaction (#909 : au mieux), so it reads no later binding
   * (`bootAuditStore` included).
   */
  (userId, by) =>
    retireOwnedAccounts({
      plugins: () => pluginStore.retireConnectionsFor(userId, by),
      identities: () =>
        retireIdentityLinks(
          database,
          credentialStore,
          (executor) => createAuditStore(executor),
          userId,
          by,
        ),
      /*
       * Removing somebody ends their sessions, so it ends their browsers' Recorders too. Escouade
       * (#909) : the rows the trail refused are counted with the rest (`notRecorded`).
       */
      recorders: () => signOutRecorders(userId, "person_removed"),
    }),
  serviceDirectory,
);
const identityProviderStore = createIdentityProviderStore(database);
/*
 * Built before `auth` for the same reason the people store is: sign-in writes to the trail, and the
 * store that receives those rows has to exist before anything can sign in.
 */
const signInAuditStore = createAuditStore(database);
/*
 * A person's sign-in ending here ends their browsers' Recorders with it, however it ends: they sign out, their sessions
 * are ended (by them, an administrator, the directory, the identity provider), or they are removed. Retried, and when it
 * still fails the sign-in does not end either (recorder/sign-out.ts). Called only once something ends, which comes after
 * the Recorder's wiring below exists.
 */
const signOutRecorders = (userId: string, ending: string) =>
  recorderExtension.signOut(userId, ending);
// Its own const so the Recorder can re-check a stored session through `verifySessionQuietly`.
const organizationAuth = config.organizationAuthUrl
  ? createOrganizationAuth({
      authorityUrl: config.organizationAuthUrl,
      materializeUser: organizationUserStore(database),
      signOutRecorders,
    })
  : undefined;
// Its own const so the Recorder's connections can last as long as one of its sessions does.
const betterAuth =
  !organizationAuth && config.auth
    ? createAuth(
        config,
        database,
        (email) => peopleStore.isRevoked(email),
        signInAuditStore,
        {
          signOutRecorders,
          // Read when somebody signs in, by which time `entra` below exists.
          vouchesForMicrosoftToken: (token: string): boolean =>
            entra?.vouches(token) ?? false,
        },
      )
    : undefined;
/*
 * Escouade (#645) : la liste d'adresses admises, dite au démarrage quand cette instance admet
 * elle-même les personnes : posée, et combien d'entrées, ou absente. Jamais une adresse.
 */
if (betterAuth && config.auth)
  console.info(
    JSON.stringify(signInAllowedEmailsLine(config.auth.allowedEmails)),
  );
/*
 * Microsoft Entra on both sides: a person's app calling OpenBot with their Entra token, and a server
 * an admin marked as reached as the signed-in person called with a token Entra issues for them.
 * Built on Better Auth's sign-in, so only where Microsoft sign-in is what this deployment runs.
 */
const entra: ReturnType<typeof createEntra> | undefined =
  betterAuth && config.auth?.microsoft
    ? createEntra({
        microsoft: config.auth.microsoft,
        authConfig: config.auth,
        auth: betterAuth,
        database,
        isRevoked: (email) => peopleStore.isRevoked(email),
      })
    : undefined;
const auth: AuthService | undefined =
  organizationAuth ??
  (betterAuth && entra ? withEntraBearer(betterAuth, entra) : betterAuth);
const { resolveRequestActor, identifyUser, identifyActor } = createRequestActor(
  {
    singleUser: config.singleUser,
    getSession: async (headers) =>
      (await auth?.api.getSession({ headers })) ?? null,
    rolesForUser: (id) => roleRepository.rolesForUser(id),
  },
);
// Where a person's own OpenBot browser may go: not where Bots may, but where their browser on their own laptop would
// (browser/egress.ts). On a host-side computer of people's browsers that is their own desktop, so everywhere.
const personBrowserPolicy = personBrowserEgressPolicy({
  native: config.browser !== undefined,
  allowPrivateHosts: config.computer?.allowPrivateHosts ?? false,
  openbotUrls: [config.publicUrl, config.appUrl],
  // Escouade : la page de recherche que sa barre d'adresse ouvre, quand le déploiement a un SearXNG (#41).
  searchPage: searxngSearchPage(),
});
// Escouade : la politique réseau de chaque poste (la même pour la poussée et pour la navigation d'un collègue
// IA, qui refuse un nom interne qu'aucune règle de domaine ne couvre) et le SearXNG qu'un collègue IA
// n'ouvre jamais (#63). Voir computer/bot-navigation.ts.
const computerNavigation = computerNavigationOptions({
  personBrowserPolicy,
  controls: enterpriseControls,
});
// Each computer is pushed its network policy on the way to the action that woke it, because a
// computer refuses every connection until one arrives (see `withPolicyPushOnWake`). A person's own
// browser is found where it runs (OPENBOT_BROWSER_URL, else the same provider) and pushed theirs.
const computerProvider = config.computer
  ? withPolicyPushOnWake(
      withPersonBrowsers(
        createComputerProvider(config.computer),
        config.browser?.url,
        config.edition,
      ),
      {
        policyForBot: computerNavigation.networkPolicyFor,
        ...(config.computer.token ? { token: config.computer.token } : {}),
        ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
      },
    )
  : undefined;

/** Why Record is refused in a Bot's browser here: always, since a recording has no destination (#32), and where every
 * Bot shares one computer, for that reason first (browser/host.ts). */
const recordRefused = botRecordRefusalHere(computerProvider, config.edition);

// What Bots may do on their computers. Configuration supplies the deployment's default; an
// administrator can change it while running, and a restart returns to the configured one.
const policyStore = createPolicyStore(
  config.computer?.policy ?? DEFAULT_ACTION_POLICY,
  database,
);
// A boundary an administrator set is read back before the first action is decided, so a restart no
// longer silently returns to the configured default.
const policySource = await policyStore.load();
// Escouade (#23) : les outils refusés sans condition par la politique en vigueur ne sont pas proposés
// au modèle. Voir computer/policy-withheld.ts.
setActionPolicySource(() => policyStore.get());
/*
 * And kept current afterwards.
 *
 * A boundary an administrator changes arrives at one server. Without this, every other server keeps
 * enforcing what it read at boot, so a new deny rule stops roughly one action in N while the screen
 * and the audit row both report success. See policy-listener.ts.
 */
const policyListener = await startPolicyListener(
  config.databaseUrl,
  policyStore,
);

/*
 * Record which boundary this process started with.
 *
 * The trail records the boundary a process starts with, so later audit reads can distinguish the
 * configured default from any administrator-updated policy that was persisted before restart.
 *
 * Not awaited and never fatal. A deployment must not fail to start because its audit trail is
 * unavailable, and the row is a note for a reader rather than something the server depends on.
 */
const bootAuditStore = createAuditStore(database);
// The gallery every headless turn offers its Bot, refusals written to the same trail.
const componentCatalog = headlessComponentCatalog({
  store: componentStore,
  audit: auditSink(bootAuditStore),
});
// One store: the gateway writes through it, a route reads it, and the sweep below takes the old ones out.
const pageFrameStore = createPageFrameStore(database);
let deliveryNotifications: (
  scope: DeliveryScope,
  input: {
    id: string;
    text: string;
    kind: "reply" | "question" | "approval";
    requestId?: string;
  },
) => Promise<void> = async () => {
  throw new Error("Delivery is not initialized.");
};

/**
 * Who a routine acts as, resolved the way {@link resolveRequestActor} resolves it.
 *
 * THE ROLE IS READ, NOT ASSUMED. Which coworkers exist is decided per person and an administrator
 * sees Bots a user does not, so hardcoding `role: "user"` here would hide an administrator's own Bots
 * from their own routine — the routine would fail with "that Bot is no longer registered" for a Bot
 * sitting in front of them in chat. This asks the same repository the request path asks, so a routine
 * sees exactly the coworkers its owner sees.
 */
const actorFor = async (
  ownerUserId: string,
  connection?: Pick<Database, "select">,
): Promise<AgentActor> => {
  // One person, and they are an administrator. The id stays the routine owner's rather than being
  // rewritten to DEV_ACTOR's: in this mode they are the same person, and if they ever were not,
  // silently borrowing the dev actor's identity would be worse than finding nothing.
  if (config.singleUser) return { id: ownerUserId, role: DEV_ACTOR.role };
  const repository = connection
    ? createRoleRepository(connection)
    : roleRepository;
  const roles = await repository.rolesForUser(ownerUserId);
  if (!roles.includes("admin") && !roles.includes("user")) {
    // Escouade (#645) : une classe à part, que la vérification de la personne distingue d'une panne.
    throw new SansRole("A routine requires an authorized owner.");
  }
  return {
    id: ownerUserId,
    role: roles.includes("admin") ? "admin" : "user",
  };
};
/*
 * Escouade (#645) : la personne écartée (accès retiré, ou plus de rôle), lue en base avant chaque
 * passage d'une tâche programmée et chaque reprise d'une décision. La même lecture que les canaux de
 * remise : la personne, puis le rôle que lit `actorFor`.
 */
const ecartDeLaPersonne = createEcartDeLaPersonne({
  people: peopleStore,
  actorFor,
});
/*
 * A run's source conversation: a channel's own thread, or a Bot's thread in a group conversation.
 * Escouade (#512) : dans channels/run-source.ts, que les tests des reprises lisent aussi.
 */
const { channelSourceForRun, sourceForCoordinationRun } =
  createRunSources(database);

// Escouade (#196) : la règle d'une question enregistrée, dans approvals/question-authority.ts.
const groupScopeOfThread = groupScopeForThread(database, config.services ?? []);
const authoriseQuestion = createQuestionAuthority({
  sourceForCoordinationRun,
  groupScopeOfThread,
  botAvailable: async (actorId, botId) =>
    Boolean(await agentProfileStore.get(await actorFor(actorId), botId)),
});
// Lu à chaque appel : le magasin des applications est créé plus bas.
const gristOrganizationsOf = (owner: string, thread: string) =>
  pluginStore.gristOrganizationsOf(owner, thread);
// Escouade (#132) : « Vigilance renforcée » pour qui n'a rien choisi, réglée par le déploiement.
const storedApprovals = createApprovalStore(database, {
  servicesEnabled,
  askBeforeChangesDefault: config.askBeforeChangesDefault,
  gristOrganizationsOf,
});
// Before anything reads the model environment: blank base URLs removed, Anthropic given its `/v1`.
normalizeModelBaseUrls();
// Escouade : avant le premier appel du modèle, les réponses de `/chat/completions` sous
// OPENAI_BASE_URL ramenées à la forme d'OpenAI (blocs « thinking » de Mistral, issue #52).
installChatCompletionsNormalizer();
// Escouade (#108) : l'OCR des PDF scannés, seulement si les variables `OCR_*` sont posées. Sans elles,
// un PDF scanné est refusé comme avant (#40) et rien ne part.
if (config.ocr) installPdfOcr(createPdfOcr(config.ocr));
const runtimeModel = runtimeModelForEnvironment(tenantPackage.model);
/*
 * Escouade (#29) : ce qui, dans MODEL_ALLOWLIST, ferait refuser sans le dire : une entrée d'un autre
 * fournisseur ne laisse jamais passer aucun modèle, et un modèle par défaut absent fait refuser
 * chaque collègue IA intégré qui l'utilise. Dit au démarrage plutôt que découvert à l'usage.
 * Escouade (#308) : une entrée sans fournisseur est dite à part, pour qu'une faute de frappe s'y lise.
 */
if (!config.singleUser && config.modelAllowlist) {
  const { foreign, withoutProvider, defaultMissing } = modelAllowlistProblems(
    config.modelAllowlist,
    runtimeModel,
  );
  if (foreign.length > 0)
    console.warn(
      JSON.stringify({
        type: "model-allowlist-foreign-provider",
        provider: runtimeModel.provider,
        entries: foreign,
        message: `MODEL_ALLOWLIST names models of another provider than ${runtimeModel.provider}: they will never be offered.`,
      }),
    );
  if (withoutProvider.length > 0)
    console.warn(
      JSON.stringify({
        type: "model-allowlist-without-provider",
        entries: withoutProvider,
        message:
          "MODEL_ALLOWLIST names models without a provider: they are never offered, and only allow a remote Bot whose answer gives exactly that name.",
      }),
    );
  if (defaultMissing)
    console.warn(
      JSON.stringify({
        type: "model-allowlist-default-missing",
        model: `${runtimeModel.provider}/${runtimeModel.defaultModel}`,
        message: `MODEL_ALLOWLIST does not list ${runtimeModel.provider}/${runtimeModel.defaultModel}, the built-in Bots' default model: every built-in Bot on it will be refused.`,
      }),
    );
}
// And before any Bot's model is resolved: behind a gateway, the API that model takes tools on (chooseOpenAIApi).
if (chooseOpenAIApi(runtimeModel) === "responses")
  console.info(
    JSON.stringify({
      type: "openai-api",
      api: "responses",
      model: runtimeModel.defaultModel,
      message: `${runtimeModel.defaultModel} takes tools only through the Responses API, so the built-in Bots call /responses at OPENAI_BASE_URL. Set COPILOTKIT_OPENAI_API=chat to call /chat/completions instead.`,
    }),
  );

/** The deployment's own model key, resolved on every call so a rotated one is used by the next. */
const resolveDeploymentModelKey = () =>
  resolveModelApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    environment: process.env,
  });

/**
 * Pass one of tool selection, on the model the built-in Bots run on: their key, or their plan's
 * harness. See `createSkillChooser`. Built once rather than per request, because it holds nothing
 * about a person.
 */
const chooseSkills = createSkillChooser(
  runtimeModel,
  resolveDeploymentModelKey,
);

/**
 * The approval reviewer's model: the deployment's own, with its key or on its plan's harness (see
 * `createModelCompleter`). On a plan it threw on every call and failed closed, so Auto-review asked
 * the person about everything. It still fails closed on an error or a timeout (`reviewAction`).
 */
const reviewActions = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
});

/**
 * Writes a boundary from an admin's description, and reads it back (computer/policy-translate.ts).
 * The deployment's own model, with longer to answer than the router: an admin pressed a button and
 * is waiting for a rule, which is a longer answer than a router's one name, and a reasoning model
 * spends seconds before it starts.
 */
const writeBoundaries = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  // Room for the thinking a current Claude model does before it answers, which counts against it.
  maxTokens: 16_000,
});

/**
 * Reads an admin's question about the audit trail as filters, and reads the filters back
 * (audit-ask.ts). The deployment's own model, given as long as a boundary's writer for the same
 * reason: an admin pressed Ask and is waiting.
 */
const askTheAuditTrail = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  maxTokens: 16_000,
});

/** Reads "what would happen if…" as one action (what-if.ts), for an admin who pressed Ask. */
const readWhatIfQuestions = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  maxTokens: 16_000,
});

/*
 * The pair a headless turn is driven through, built ONCE.
 *
 * Fork souverain : la face locale du runner durable (`runtime/local-thread-platform.ts`), sans
 * réseau. Les tours du serveur prennent le même verrou local que les relais, et tournent dans le
 * runner du runtime au nom de la personne. Une seule pour le processus, comme le runner lui-même.
 */
const filsEnregistres: ThreadPlatform =
  createLocalThreadPlatform(durableRunner);
// Escouade (#1845) : tout tour lit ce que sont devenues ses actions à valider. Le contrôle d'un appel
// encore sans réponse (`createServerApprovalService`) lit le fil tel qu'il est enregistré.
const etatDesAppels = createEtatDesAppels(database, gristOrganizationsOf);
const threadPlatform = filsAvecEtat(filsEnregistres, etatDesAppels);
// Escouade (#1868) : un tour arrêté sur son ordinateur reprend quand la personne a répondu.
const veillerSurLAide = createVeiller(database);
const approvalComputerTools = async (
  ownerUserId: string,
  agentId: string,
  initiator: AuditInitiator,
) => {
  const actor = await actorFor(ownerUserId);
  const profile = await agentProfileStore.get(actor, agentId);
  if (!profile)
    throw new ApprovalRefusedError("That Bot is no longer available to you.");
  // Le tour utilise le siège autorisé pour la personne qui agit.
  return computerGateway && canUseComputer(profile, actor, servicesEnabled)
    ? createHeadlessComputerTools({
        gateway: computerGateway,
        seat: await computerGateway.seatFor(agentId, actor.id),
        actor: { id: actor.id, userId: actor.id, initiator },
        auditStore: bootAuditStore,
        veiller: veillerSurLAide,
        ...(signInService ? { signIn: signInService } : {}),
      })
    : [];
};

const approvalService = createServerApprovalService({
  gristOrganizationsOf,
  resultatsDuFil: createResultatsDuFil(database, etatDesAppels),
  parolesDepuis: createParolesDepuis(filsEnregistres, durableRunner),
  storedApprovals,
  config,
  sourceForCoordinationRun,
  agentProfileStore,
  actorFor,
  database,
  authoriseQuestion,
  threadPlatform: filsEnregistres,
  approvalComputerTools,
  review: (prompt, signal) => reviewActions(prompt, signal),
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});
// Check-ins' settings, items, run ledger and pings. See proactive/store.ts.
const proactiveStore = createProactiveStore(database);
// Housekeeping on a schedule: audit rows when asked for, screenshots and the check-in ledger always,
// one timer. See audit-retention.ts.
const retentionSweeps = startRetentionSweeps(
  config.databaseUrl,
  config.auditRetentionDays,
  pageFrameStore,
  { proactive: proactiveStore, chainesDesRuns },
);
/*
 * Escouade (#549) : au démarrage, dire au journal si le registre d'audit tient contre le compte de
 * base de données de l'application. Un avertissement tant qu'il ne tient pas, avec la marche à
 * suivre ; le démarrage, lui, continue comme avant : la protection est un geste de l'exploitant.
 */
void lireProtectionDuRegistre(database)
  .then((protection) => {
    const { niveau, ligne } = ligneDuJournal(
      protection,
      config.auditRetentionDays,
    );
    (niveau === "warn" ? console.warn : console.info)(JSON.stringify(ligne));
  })
  .catch((error: unknown) => {
    console.warn(
      JSON.stringify({
        type: "registre-protection-illisible",
        note: "La protection du registre d'audit n'a pas pu être lue au démarrage. Voir docs/guide/rssi.md, « Protéger le registre ».",
        error: reasonWithoutStatement(error),
      }),
    );
  });
/**
 * Le résolveur commun aux tours et aux essais à deux comptes choisit le poste pour
 * la personne qui agit. Il tient compte du fournisseur, de la publication et du mode services.
 */
const computerSeats = computerProvider
  ? deploymentComputerSeats(database, computerProvider, servicesEnabled)
  : undefined;

/*
 * Escouade (#837) : une frappe ou une touche à la fois par siège, de son jugement à la note du focus,
 * sur tous les réplicas (computer/seat-turns.ts). Sa connexion à part est rendue à l'arrêt.
 */
const computerSeatTurns = computerProvider
  ? createSeatTurns(config.databaseUrl)
  : undefined;

const computerGateway = computerProvider
  ? createComputerGateway({
      provider: computerProvider,
      ...(computerSeats ? { seats: computerSeats } : {}),
      // Who each person's computer belongs to, for the admin list.
      people: async (ids) =>
        new Map(
          (
            await database
              .select({ id: users.id, name: users.name, email: users.email })
              .from(users)
              .where(inArray(users.id, ids))
          ).map((row) => [row.id, { name: row.name, email: row.email }]),
        ),
      // Whose OpenBot browser each one is: the server minted its Recorder connection under the browser's own install id.
      browserOwners: async (computerIds) => {
        const rows = await database
          .selectDistinct({ userId: recorderConnections.userId })
          .from(recorderConnections)
          .where(
            and(
              eq(recorderConnections.via, "openbot-browser"),
              inArray(
                recorderConnections.installId,
                computerIds.map(personBrowserInstallId),
              ),
            ),
          );
        const wanted = new Set(computerIds);
        return new Map(
          rows
            .map((row) => [personBrowserId(row.userId), row.userId] as const)
            .filter(([computerId]) => wanted.has(computerId)),
        );
      },
      auditStore: bootAuditStore,
      approvalGate: approvalService.gate,
      policy: () => policyStore.get(),
      // In Postgres, so the ref a click carries resolves against the snapshot that produced it even
      // when the snapshot was taken by another server. A Map here would be blank on every replica
      // but the one that snapshotted, and the boundary would decide with no element to look at.
      snapshots: createSnapshotStore(database),
      ...(computerSeatTurns ? { turns: computerSeatTurns } : {}),
      // So wiping a profile takes the pictures of its signed-in pages with it, which is what the
      // sentence on that button already promised.
      pageFrames: pageFrameStore,
      allowPrivateHosts: config.computer?.allowPrivateHosts,
      // Escouade : la navigation d'un collègue IA refuse un nom interne qu'aucune règle de domaine de sa
      // politique ne couvre, et le SearXNG du déploiement toujours (#63).
      ...computerNavigation,
      token: config.computer?.token,
    })
  : undefined;

/**
 * What a Bot can reach beyond its own computer.
 *
 * Built here rather than beside the component store because it needs the policy, and it needs the
 * same policy the computer gateway enforces rather than one of its own. A deployment that has said
 * "this Bot may not change anything in Jira" has said one thing, and it should not matter whether
 * the change would arrive through a browser or through a tool call.
 */
const sandboxedStore = createSandboxedStore(database, bootAuditStore);

/**
 * Composio, built ONCE: the client the transport calls through and the broker behind the app
 * directory are the same client, and the store below and the routes further down share it.
 *
 * ONE CLIENT, TWO SEAMS, INSTALLED TWO DIFFERENT WAYS, because the two are reached two different
 * ways. The transport is reached as a MODULE — `transportFor` maps a kind to one, exactly as the
 * builtin routines transport above is reached — so there is no constructor to hand a client to and
 * the registry is built at IMPORT TIME, long before there is configuration to read. That is why the
 * actions seam is installed globally, from here, the one place that has the key. The broker has no
 * such problem: it is an ordinary argument, passed to the store and to `createApp`.
 *
 * A DEPLOYMENT WITH NO KEY INSTALLS NEITHER, which is the state the transport is written for rather
 * than an edge of it. The seam stays null and every Composio listing and call refuses saying the
 * connector is not configured here; the store gets no broker and the app directory says the same.
 * Installing a client built from an absent key would turn all of that into a vendor error at first
 * use, which sends an operator looking for a broken Composio instead of at their own configuration.
 */
/*
 * EXACTLY ONE PROVIDER, DECIDED ONCE. `selectProviderWiring` answers which transport client is
 * installed and which broker goes on to the store and the routes; the other client is installed as
 * an explicit `null`, so a deployment holding both keys (legal, and needed to end accounts at the
 * old vendor) never has two seams live. It refuses, rather than wiring nothing, both configurations
 * it cannot decide: a named provider whose key is unset, and both keys set with nothing named.
 */
const providerWiring = selectProviderWiring(config, {
  composio: createComposioClient,
  arcade: createArcadeClient,
});
useComposioClient(providerWiring.install.composio);
useArcadeClient(providerWiring.install.arcade);
/*
 * Escouade (#983) : une image rendue par un outil ne se télécharge du stockage de Composio que si un
 * courtier Composio est construit. Sans lui, aucun résultat d'outil ne fait sortir de requête.
 */
reglerLesImagesDOutils(config);
const wiredProvider = providerWiring.provider;
const composio =
  wiredProvider && providerWiring.broker
    ? { broker: providerWiring.broker, provider: wiredProvider }
    : null;
/*
 * Activation is refused while the OTHER provider still holds connection rows. Keyed on rows, never
 * on keys: having both keys set is the expected state while the old provider's connections are ended.
 */
if (wiredProvider) {
  const [{ count: otherProviderRows }] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(brokeredConnections)
    .where(ne(brokeredConnections.provider, wiredProvider));
  assertActivatable(wiredProvider, otherProviderRows);
}
/*
 * Arcade's client checks its project's user verifier names this deployment before every consent it
 * mints, and a single-user install, which owns its project, points it here when it does not. A
 * deployment that signs people in only checks, and one that does not know its origin can do
 * neither; both say so once, at startup. See `arcadeVerifierNotice`.
 */
if (wiredProvider === "arcade") {
  const notice = arcadeVerifierNotice(config.publicUrl, {
    ownsProject: ownsBrokerProject(config),
  });
  if (notice) console.warn(notice);
}

/**
 * The private sign-in form and the Passwords vault. A Bot asks to be signed in; the person answers
 * in a form outside the conversation; the computer types the login. See passwords/service.ts.
 */
const passwordStore = createPasswordStore(database);
const signInService = computerGateway
  ? createSignInService({
      store: passwordStore,
      gateway: computerGateway,
      // The admin switch, read at call time; installed further down, and absent in scripts.
      passwordManagerEnabled: async (ownerUserId) =>
        (await enterpriseControls()?.capabilityFor(
          ownerUserId,
          "passwordManager",
        )) ?? true,
      encryptionKey: config.keyEncryptionKey,
      auditStore: bootAuditStore,
      /*
       * Escouade (#225, spec 13 §3 à §5) : l'accord de connexion. La capacité est lue à chaque usage ;
       * le collègue IA, la personne et l'ordinateur aussi. Sur l'ordinateur partagé (fournisseur
       * `shared`), aucun accord (question 14, tranchée le 7 décembre 2026).
       */
      grants: {
        enabled: async (ownerUserId) =>
          (await enterpriseControls()?.capabilityFor(
            ownerUserId,
            "savedLoginGrants",
          )) ?? true,
        checkBot: createGrantBotCheck({
          servicesEnabled,
          database,
          perPersonComputer: computerProvider?.isolation === "per-person",
          seatFor: (botId, personId) =>
            computerGateway.seatFor(botId, personId),
          actorFor,
          canUseBot: async (actor, botId) =>
            (await agentProfileStore.get(actor, botId)) !== null,
        }),
        botNames: createGrantBotNames(database),
        identityProviderOrigins: instanceIdentityProviderOrigins(
          config.auth ?? {},
        ),
        firstUse: createGrantNotice({
          database,
          recordNotice: async ({
            ownerUserId,
            channelId,
            botId,
            text,
            messageId,
          }) => {
            await channelStore.recordActivity(
              await actorFor(ownerUserId),
              channelId,
              { text, agentId: botId, at: new Date() },
              { id: messageId },
            );
          },
          notify: (scope, input) => deliveryNotifications(scope, input),
        }),
      },
      notify: createSignInNotifier({
        database,
        appUrl: config.appUrl,
        notify: (scope, input) => deliveryNotifications(scope, input),
      }),
      // Escouade (#1856) : le tour qui attendait est repris par la file (`signInResumeSweep`).
      onResolved: mettreEnFileLaReprise,
    })
  : undefined;

/*
 * Whether a Bot may act through a Shared app at all, kept apart from the policy boundary above
 * because it answers a different question: not "is this action allowed" but "is this Bot's
 * audience narrow enough for what an administrator approved for the shared account." Kept in
 * module scope because the publication, assignment and grant routes below also need to reapprove
 * or refile against it when a Bot's exposure changes.
 */
/*
 * WHICH SLICE of `brokered_connections` this deployment reads, decided ONCE, at the one boundary
 * that can see both the configuration and the rows.
 *
 * THERE IS NO `?? "composio"` HERE ANY MORE, AND THAT WAS A BUG RATHER THAN A SHORTHAND.
 * Configuration names no provider for three different reasons, and the one that matters is "both
 * keys set, OPENBOT_BROKER_PROVIDER unset" — legal, documented, and exactly what a deployment
 * migrating off Composio sits in while it ends its old accounts. Defaulting it to `composio` gave
 * the plugin store and the shared-use store a filter that excludes every Arcade row this deployment
 * holds, so live Arcade connections read as absent and the accounts behind them could not be
 * revoked. `storedProvider` takes the three causes apart and, where configuration is silent, lets
 * the rows name themselves. The shared-use store and the plugin store are both given this one
 * value, so the gate and the approvals it reads agree.
 */
const providerConfiguration = providerDecision(config);
const brokerProvider = storedProvider(
  providerConfiguration,
  (
    await database
      .selectDistinct({ provider: brokeredConnections.provider })
      .from(brokeredConnections)
  ).map((row) => row.provider),
);
if (providerConfiguration.kind === "ambiguous") {
  /*
   * Said out loud, once, at startup: this deployment has two keys and no answer, so nothing is
   * active and nothing can be connected or revoked until one is named. The rows it already holds
   * are read as their own provider's (above), which is why this is a warning and not a refusal —
   * the screens stay honest, the vendor calls stay impossible.
   */
  console.warn(
    `${providerConfiguration.configured.map((provider) => BROKERED_PROFILE[provider].envVar).join(" and ")} are both set and OPENBOT_BROKER_PROVIDER names neither, so no broker is active: connected apps can be neither connected nor revoked until it is set. Existing connections are read as ${BROKERED_PROFILE[brokerProvider].vendor}'s.`,
  );
}
const sharedUseStore = createSharedUseStore(database, brokerProvider);

/*
 * A single-user deployment's own name at its broker, Composio or Arcade, settled before the store
 * resolves anybody's account. Every single-user deployment's person is `dev-local-user`, so without
 * this every one of them on the same broker key shared one set of grants. Connections recorded under
 * that shared name are retired here, never ended at the broker. See `ensureSingleUserIdentity`.
 */
await ensureSingleUserIdentity(database, {
  singleUser: config.singleUser,
  provider: composio?.provider ?? null,
});

// In the personal edition, every tool an app lists goes to every Bot; in every edition, Routines
// is given to every Bot. See personal-defaults.ts.
const pluginStore = withPersonalDefaults(
  createServerPluginStore({
    singleUser: config.singleUser,
    sourceServicesOf: serviceDirectory.servicesOf,
    unaskedOwnAccount: (
      owner,
      bot,
    ): Promise<((ref: string) => Promise<boolean>) | null> =>
      teamBots.unaskedOwnAccount(owner, bot),
    sourceGroupOfThread: groupScopeOfThread,
    declaredSourceServices: config.services,
    prepareComputerFile: preparerDepotSurOrdinateur({
      servicesEnabled,
      gateway: computerGateway,
      isolation: computerProvider?.isolation,
      singleUser: config.singleUser,
      actorFor,
      profileFor: (actor, botId) => agentProfileStore.get(actor, botId),
    }),
    database,
    deploymentId,
    auditStore: bootAuditStore,
    credentials: credentialStore,
    encryptionKey: config.keyEncryptionKey,
    policy: () => policyStore.get(),
    mayReuseRead: approvalService.mayReuseRead,
    mayReadForApproval: approvalService.mayReadForApproval,
    approvalGate: approvalService.gate,
    sharedUse: createSharedUseGate(sharedUseStore, bootAuditStore),
    // A connector send to other people asks the owner first. See plugins/share-target.ts.
    privateShareCheck: createPrivateShareCheck({
      approvals: approvalService.store,
    }),
    /*
     * Where a vendor sends people back, for a vendor whose client this deployment registers itself.
     *
     * The same value the connect and callback routes build, from the same config field, because it has
     * to match what was registered character for character. Undefined without a public URL, which is
     * the honest state: there is nowhere for a consent flow to come back to, so there is nothing worth
     * registering.
     */
    redirectUri: config.publicUrl
      ? redirectUriFor(config.publicUrl)
      : undefined,
    /*
     * The same client the transport seam above was installed with, never a second one. Enabling an
     * app writes the row here and creates the auth config at the vendor, and a store holding a
     * different client from the one the call goes out through is two deployments' worth of state
     * behind one screen. Undefined without a key, which leaves enabling an app refused rather than
     * attempted.
     */
    broker: composio?.broker,
    brokerProvider,
    ...(entra ? { entra } : {}),
  }),
  // Escouade (#657) : la clé du courtier, pour clore les demandes qu'un don d'office rend sans objet.
  personalDefaultsDeps(database, { composioConfigured: Boolean(composio) }),
);

/*
 * Personal ⇄ Shared for a brokered app. Built here because it needs the plugin store, the shared-use
 * store and the approval policy at once: making an app Shared ends people's accounts, approves each
 * Bot that holds it and adds an ask-before-write rule for its writes.
 */
const accountModes = createAccountModeSwitch({
  store: pluginStore,
  sharedUse: sharedUseStore,
  teamRules: approvalService.store.policy,
  deploymentId,
  audit: bootAuditStore,
});

// Logo metadata is optional; a vendor outage must not prevent the API from starting.
if (composio) {
  void backfillBrokeredLogos(
    database,
    composio.provider,
    composio.broker,
  ).catch(() => {
    console.warn(
      `${BROKERED_PROFILE[composio.provider].vendor} app logos could not be updated. Existing icons remain available; missing logos will be retried on the next restart.`,
    );
  });
}

/**
 * Routines, and the one moment its tools are told what to act on.
 *
 * The builtin transport is reached as a MODULE — `transportFor` maps a kind to one — so there is no
 * constructor to hand a store to and no request-time seam either: the transport registry is built at
 * import time, long before there is a database. So the store is installed here, once, from the place
 * that already owns building stores. Without this call the four tools are advertised and every one of
 * them refuses, which is the honest behaviour for a deployment that never wired it, and would be a
 * silent outage for this one.
 */
const routineStore = createRoutineStore(database);
useRoutineTools(routineStore);
// Routines is on from the start in every edition, for every Bot. See personal-defaults.ts.
await ensureAlwaysOnApp(
  pluginStore,
  personalDefaultsDeps(database, { composioConfigured: Boolean(composio) }),
);
/*
 * The personal edition gives each Bot every skill once, so the skills there are reach every Bot and
 * one switched off for a Bot stays off. A failure is a warning: a Bot is given them again the first
 * time it is listed or runs. Does nothing in the team edition.
 */
await ensurePersonalSkills(pluginStore, personalDefaultsDeps(database)).catch(
  (error: unknown) => {
    console.warn(
      `Couldn't give every Bot its skills at startup; each Bot gets them the first time it runs. ${error instanceof Error ? error.message : String(error)}`,
    );
  },
);
/*
 * The personal edition's skills the person wrote on Settings > Skills before the route gave them an
 * owner become theirs, so a Bot's "Your skills" lists them. A failure is a warning, and the next
 * start tries again. Does nothing in the team edition.
 */
await ensurePersonalSkillsOwned(database, DEV_ACTOR, bootAuditStore).catch(
  (error: unknown) => {
    console.warn(
      `Couldn't mark the skills you wrote as yours at startup; the next start tries again. ${error instanceof Error ? error.message : String(error)}`,
    );
  },
);
/*
 * The personal edition turns Parallel's keyless web search on once, on its first start. Not awaited:
 * adding it asks search.parallel.ai for its tools, and an offline start must still start. It keeps
 * retrying until the tools arrive. Does nothing in the team edition.
 */
startPersonalDefaultApps(
  pluginStore,
  personalDefaultsDeps(database),
  personalDefaultAppsMemory(database),
);
/*
 * An app of the broker listed by an older build is listed again once, so an upgraded install records
 * its actions as a fresh one would (see `relistOutdatedBrokeredApps`). Not awaited, for the reason
 * above, and it keeps trying until every app is listed.
 */
startBrokeredRelist(pluginStore);
const responsibilityStore = createResponsibilityStore(database, {
  resolveTarget: async (ownerUserId, agentId, channelId) => {
    const actor = await actorFor(ownerUserId);
    const [bot, channel] = await Promise.all([
      agentProfileStore.get(actor, agentId),
      channelStore.get(actor, channelId),
    ]);
    return bot && channel?.active && channel.agentIds.includes(agentId)
      ? { threadId: channel.threadId }
      : null;
  },
  // Escouade (#663) : le run d'un objectif d'une personne écartée est sauté, sans tour.
  ecart: ecartDeLaPersonne,
});
const responsibilityBindings = createResponsibilityBindingStore(database, {
  store: credentialStore,
  reader: credentialStore,
  encryptionKey: config.keyEncryptionKey,
});
const deliveryStore = createDeliveryStore(database);

/*
 * Event triggers. Every kind authenticates with its vendor's own scheme and then goes through the
 * responsibility engine's one ingest (event + run + queue in one transaction), so dispatch is the
 * same headless AG-UI path as every other responsibility run. `responsibilityEngine` is read at
 * delivery time, long after it is constructed further down.
 */
/*
 * Slack access: the owner's own linked Slack identity comes from the delivery bindings (read at call
 * time; `deliveryStore` is built further down), and channel membership from the Slack pairing via
 * `useSlackChannelMembership`. Until the pairing installs that, Slack triggers are refused.
 */
const slackAccess = slackAccessFrom(async (ownerUserId, teamId) => {
  const bindings = await deliveryStore.listBindings(ownerUserId);
  return (
    bindings.find(
      (binding) =>
        binding.transport === "slack" &&
        binding.realm === teamId &&
        binding.enabled,
    )?.identity ?? null
  );
});
const responsibilityTriggerStore = createTriggerStore(
  database,
  {
    store: credentialStore,
    reader: credentialStore,
    encryptionKey: config.keyEncryptionKey,
  },
  { slackAccess },
);
const triggerIngressDeps = {
  directory: responsibilityTriggerStore.directory,
  ingest: (event: unknown, inscrire?: Inscription<ResponsibilityEventResult>) =>
    responsibilityEngine.ingest(event, inscrire),
  auditStore: bootAuditStore,
};
const inboundEmail = inboundEmailConfigFromEnv(process.env);
const responsibilityTriggers = {
  store: responsibilityTriggerStore,
  emailDomain: inboundEmail?.domain ?? null,
  ingressRoutes: createTriggerIngressRoutes(triggerIngressDeps),
  emailRoutes: inboundEmail
    ? createEmailTriggerRoutes({
        ...triggerIngressDeps,
        config: inboundEmail,
        verify: createSnsVerifier(fetchSnsText),
        confirmSubscription: fetchSnsText,
      })
    : null,
};
// The Slack pairing calls `ingestSlackEvent` from responsibilities/slack.ts; this installs it.
useSlackTriggerIngest(
  createSlackTriggerIngest({ ...triggerIngressDeps, slackAccess }),
);
// Bots manage triggers from chat through the builtin Routines transport; keys never reach the model.
useTriggerTools({
  triggers: responsibilityTriggerStore,
  responsibilities: responsibilityStore,
  publicUrl: config.publicUrl ?? null,
  emailDomain: inboundEmail?.domain ?? null,
});
// And goals, through the same transport: asked for a goal, a Bot makes one. See chat-tools.ts.
useGoalTools({
  store: responsibilityStore,
  // Read when a goal is run, long after the engine further down is made.
  engine: { ingest: (event) => responsibilityEngine.ingest(event) },
  conversationFor: routineStore.conversationFor,
  linkRoutine: routineStore.linkGoal,
});

/**
 * Where a Bot handing work to another gets decided.
 *
 * The queue is the one #216 shipped, shared with routines (and once with the idle-computer culler,
 * retired with the Sandbox, #321): durable work claimed by whichever replica gets to it, leased so
 * a dead replica's work comes back. A hop is that, because the Bot being addressed will very likely
 * run on a different pod from the Bot that addressed it, and a hop held in memory is lost the
 * moment either is rescheduled.
 */
const handoffDesk = createHandoffDesk({
  queue: createWorkQueue(database),
  profiles: agentProfileStore,
  // Read per hop and never held, so revoking a grant applies to the next hop rather than after a
  // restart.
  mayAddress: async (fromBotId, toBotId) =>
    (
      await pluginStore
        .botsReachableFrom(fromBotId)
        // A grant that cannot be read is not a grant. Failing closed here costs a hop; failing open
        // would let a Bot address one nobody gave it because the database blinked.
        .catch(() => [] as string[])
    ).includes(toBotId),
  // The same grants, listed, so a name that matches no Bot is answered with the ones it may ask.
  addressable: (fromBotId) => pluginStore.botsReachableFrom(fromBotId),
  /*
   * Deferred rather than passed directly, because `actorFor` is defined further down with the rest
   * of the run-building collaborators. It is only ever called during a hop, long after this module
   * has finished loading.
   */
  actorFor: (userId) =>
    // Null rather than a throw: see the seam's own note. A role that cannot be read is not a role,
    // and the hop is refused with a sentence rather than ending the run in silence.
    actorFor(userId).catch(() => null),
  auditStore: bootAuditStore,
  caps: config.handoff,
  // Escouade (#631) : sur une instance à services, la ligne d'un relais ne garde que sa longueur.
  servicesEnabled,
  // The asking conversation, told it is now waiting on the Bot it asked. See `onOffered`.
  onOffered: (threadId) => channelStore.signalWork(threadId),
});

void recordAuditEvent(bootAuditStore, {
  eventType: "computer.policy_loaded",
  targetType: "policy",
  initiator: DEPLOYMENT_INITIATOR,
  payload: {
    ...policyStore.get(),
    source:
      policySource === "the database"
        ? "an administrator, saved in this deployment"
        : config.computer?.policy
          ? "configuration"
          : "the built-in default",
    note:
      policySource === "the database"
        ? "Set while running and kept. A restart returns to this."
        : "The deployment default. Anything an administrator sets from here is kept.",
  },
}).catch(() => undefined);

/*
 * Record whether each Bot has a computer of its own.
 *
 * A shared provider is a fine way to run on a laptop, but the shared isolation state must be visible
 * rather than inferred.
 */
const isolation = describeComputerIsolation(computerProvider);

void recordAuditEvent(bootAuditStore, {
  eventType: "computer.isolation_loaded",
  targetType: "computer",
  initiator: DEPLOYMENT_INITIATOR,
  payload: {
    isolation: isolation.isolation,
    note: isolation.note,
  },
}).catch(() => undefined);

console.info(
  JSON.stringify({
    type: "computer-isolation",
    provider: computerProvider ? computerProvider.name : "none",
    isolation: isolation.isolation,
    ...(isolation.warning ? { warning: isolation.warning } : {}),
  }),
);
/**
 * One Bot's endpoint must not take down the platform.
 *
 * Restarting a remote agent while a run is in flight resets the socket. The rejection reaches the top
 * of the process, and Bun kills the whole server: every other person's conversation, every other Bot
 * and the admin surface go with it, because somebody redeployed their own agent.
 *
 * That blast radius is created by design the moment people can register their own endpoints,
 * so it belongs to that feature. A remote agent is untrusted infrastructure: it will restart, it will
 * time out, it will close a stream halfway through, and none of that is exceptional.
 *
 * Logged loudly rather than swallowed. A process that hides unhandled rejections is worse than one
 * that dies, so this prints the full reason and keeps serving; what it must never do is stay quiet.
 */
process.on("unhandledRejection", (reason) => {
  console.error(
    JSON.stringify({
      type: "unhandled-rejection",
      message: reason instanceof Error ? reason.message : String(reason),
      code:
        reason && typeof reason === "object" && "code" in reason
          ? String((reason as { code: unknown }).code)
          : undefined,
      note: "The server kept running. A remote agent's connection failing must not stop everyone else.",
    }),
  );
});

/**
 * The watch on Bot streams, built once and shared by every run.
 *
 * It has to outlive the request that opens a stream: the sweep that notices a silent one is still
 * running long after the run request has been answered, because in Intelligence mode that request is
 * answered in about a second and the Bot keeps writing for as long as it has something to say.
 *
 * The same audit store as everything else, so a Bot that hangs is recorded beside what Bots do.
 */
const stallGuard = createStallGuard({
  stallMs: config.agentStallTimeoutMs,
  auditStore: bootAuditStore,
});

const intentRouter = createIntentRouter({
  complete: createModelCompleter({
    model: runtimeModel,
    /*
     * Picking a Bot sits between send and the conversation opening; see `routingModelFor`. Never a
     * model the admin's allowlist leaves out: the router then stays on the deployment's own model,
     * which the allowlist already governs for every run.
     */
    fastModel: () => {
      const fast = routingModelFor(runtimeModel, process.env);
      const allowlist =
        enterpriseControls()?.snapshot()?.settings.modelAllowlist;
      return fast &&
        (!allowlist?.enabled ||
          allowlist.models.includes(`${runtimeModel.provider}/${fast}`))
        ? fast
        : undefined;
    },
    resolveApiKey: () =>
      resolveModelApiKey({
        encryptionKey: config.keyEncryptionKey,
        reader: credentialStore,
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        environment: process.env,
      }),
  }),
});

// Escouade (#175) : une clé de modèle du coffre sans l'adresse de son fournisseur est ignorée, et le
// démarrage le dit. Il ne refuse pas : l'administrateur doit pouvoir ouvrir l'écran qui la retire.
void storedKeyWithoutAddressWarning({
  provider: runtimeModel.provider,
  keyId: tenantPackage.model.credentialSecretRef,
  credentials: credentialStore,
  environment: process.env,
})
  .then((warning) => {
    if (warning) console.warn(warning);
  })
  .catch(() => undefined);

// Named collaborators are bound once in actorAgentResolver for chat, hops, and headless turns.

/** The deployment's model key, resolved per call so a credential rotated a moment ago is used next. */
const resolveRuntimeModelApiKey = () =>
  resolveModelApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    environment: process.env,
  });

/*
 * Escouade : l'apprentissage par personne (#39, #61 ; `docs/souverainete/apprentissage.md`).
 *
 * Le modèle, la clé et l'adresse du titreur des conversations, plus bas : aucun hôte nouveau. La
 * boucle offre les conversations terminées, les analyse, oublie la file et entretient les
 * propositions, toutes les cinq minutes, dans le processus de l'API. Les routes sont montées par
 * `createApp` (`coworker.apprentissage`), la livraison par le résolveur des collègues IA
 * (`loadPersonalSkillsForActor`). Ici, avant le résolveur qui s'en sert.
 */
const apprentissage = cablerApprentissage({
  database,
  auditStore: bootAuditStore,
  modele: runtimeModel,
  resolveApiKey: resolveRuntimeModelApiKey,
  owner: workOwner("apprentissage"),
});
const balayageApprentissage = demarrerBalayage(apprentissage.passe);
// Arrêtée avec les autres boucles : ce gestionnaire passe avant celui du bas de ce fichier, qui sort.
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => balayageApprentissage.stop());

/**
 * The models a person may pick for a Bot's run, and how hard each can think, asked of whatever
 * serves the model: the provider, the gateway in OPENAI_BASE_URL, or a signed-in plan's own listing.
 * One person on their own machine picks from all of them; in a team, people pick among the models an
 * admin allowed (Admin, Providers), and get the default until there are any. Read now and then every
 * few hours in the background, and early when a provider refuses a model; never per message.
 */
const modelCatalogue = createModelCatalogue({
  model: runtimeModel,
  apiKey: resolveRuntimeModelApiKey,
  ...(config.singleUser
    ? {}
    : {
        allowlist: () =>
          enterpriseControls()?.snapshot()?.settings.modelAllowlist,
      }),
});
modelCatalogue.start();

// Said once at boot: whether the key can call the model the Bots run on. A key without access to it
// otherwise passes every start-up check and fails at the first message, in front of whoever sent it.
// Kept, with a stamp naming the key it asked about, so the setup checklist can repeat the answer
// for that key and say "not checked yet" for any other. The checklist's "Check again" asks again
// through the same function. Never rejects: a failed read reads as not checked.
// Escouade (#192) : derrière un point d'accès compatible (Albert), la réponse est la lecture de
// `<OPENAI_BASE_URL>/models` par le catalogue, une seule à la fois : au démarrage, celle que
// `start()` vient de lancer ; « Vérifier à nouveau », une lecture de plus, à la même adresse.
// Escouade (#1578) : un modèle épinglé par `BOT_MODEL` fait nommer `BOT_MODEL` à la ligne du refus.
const checkModelAvailability = (reuse?: boolean) =>
  reportModelAvailability({
    provider: runtimeModel.provider,
    model: runtimeModel.defaultModel,
    pinned: runtimeModel.pinned === true,
    apiKey: resolveRuntimeModelApiKey,
    listing: () => modelCatalogue.listingAnswer({ reuse: reuse === true }),
  });
const modelCheckAtBoot = (async () => {
  const { stamp } = await modelKeyOf({
    plan: Boolean(runtimeModel.plan),
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    credentials: credentialStore,
    environment: process.env,
  });
  // La lecture que `start()` vient de lancer suffit : pas de seconde requête au démarrage.
  return { outcome: await checkModelAvailability(true), stamp };
})().catch(() => undefined);

/** Each person's pick per conversation, saved through `/api/channels/:id/model` and read per run. */
const modelChoices = createModelChoices({
  database,
  model: runtimeModel,
  catalogue: modelCatalogue,
});

/**
 * Escouade (#427) : la file des messages écrits pendant un tour, gardée en base, servie par
 * `/api/channels/:id/queue`. Une exécution en cours dans ce processus se lit sur le verrou des
 * tours du serveur et dans le store du runtime pour un run du navigateur ; la base garde l'état
 * « travaille » de chaque fil pour les autres réplicas et entre deux exécutions.
 */
const runsInThisProcess = (threadId: string) =>
  durableRunner.locks.blocks(threadId, "") ||
  ɵGLOBAL_STORE.peek(threadId)?.isRunning === true;
const fileDAttente = createFileDAttente({
  database,
  running: runsInThisProcess,
  // Un run fini est dans la mémoire du runner avant que son instantané soit écrit en base.
  inMemory: (threadId, messageId) =>
    durableRunner
      .peekThread(threadId)
      ?.messages.some(
        (message) => (message as { id?: unknown }).id === messageId,
      ) === true,
});

/**
 * Escouade (#429) : les réactions des collègues IA sur les messages de la personne, servies par
 * `/api/channels/:id/reactions`. Voir channels/reactions.ts.
 */
const reactions = createReactions({
  database,
  threadOf: fileDAttente.threadOf,
});

/*
 * Escouade (#181) : pas de courtier `host-access`. Il servait les dossiers de l'ordinateur à
 * l'application de bureau d'OpenBot, qu'Escouade ne livre pas : il n'est plus construit, ses routes
 * `/api/host-access` ne sont plus montées, et aucun outil `host_*` n'entre dans la liste d'un
 * collègue IA. Le code part avec le bureau (spec 09, issue 4).
 */

// Tools run here, not in the browser. Each connector still executes through the plugin store, so the
// grant, the policy and the audit row are exactly where they were.
// Memory lives in OpenBot's own tables (`personal_memories`), and only there. See memory/store.ts.
// Escouade (#629) : un fait observé porte les services du tour, et n'est rendu que tant que la
// personne en est. Les services se relisent à chaque appel, comme à la porte des applications.
// Escouade (#8) : le rappel par sens, par les vecteurs du fournisseur des modèles (`OPENAI_BASE_URL`,
// `OPENAI_API_KEY`) et de lui seul. Sans lui, coupé ou en panne, le rappel par mots seul.
const rappelParSens = createRappelParSens({
  database,
  vectoriseur: vectoriseurDuFournisseur({
    reglages: config.memoireRappelParSens,
  }),
});
const personalMemoryStore = createMemoryStore(database, {
  servicesOfTurn: pluginStore.servicesOfTurn,
  rappelParSens,
});
const recorderExtension = createRecorderExtension({
  config,
  database,
  organizationAuth,
  roleRepository,
  peopleStore,
  auditStore: bootAuditStore,
  ...(betterAuth
    ? { sessionLifetimeMs: await sessionLifetimeMs(betterAuth) }
    : {}),
  /*
   * A connection is made exactly when its row is written: both in one transaction. Escouade (#909) :
   * one ends even when the trail is down, its row written after, au mieux (recorder/connections.ts).
   */
  auditFor: (executor) => createAuditStore(executor),
});
/*
 * Connections whose lifetime has run out already resolve to nobody; this ends them for good, with the sealed
 * organization session any of them still held, and writes their rows. Every replica runs it, and each row is ended once.
 */
const recorderExpirySweep = repeatAfterEach(async () => {
  try {
    await recorderExtension.connections.expire();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "recorder-expiry-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);
/*
 * Escouade (#364) : une révocation demandée à une reconnexion qui n'a laissé aucune issue au registre
 * (un serveur arrêté entre le rangement et la révocation) est dite sans issue connue, au plus dix
 * minutes après. Chaque réplique balaie ; un verrou en fait passer une à la fois, et chaque ligne de
 * connexion n'est dite sans issue qu'une fois (`settleUnfinishedRevocations`).
 */
const unfinishedRevocationSweep = repeatAfterEach(async () => {
  try {
    await pluginStore.settleUnfinishedRevocations({
      olderThanMs: UNFINISHED_REVOCATION_AFTER_MS,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "unfinished-revocation-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, UNFINISHED_REVOCATION_AFTER_MS);
/*
 * Escouade (#224) : les demandes de connexion échues sont fermées sans que personne les relise, et
 * le tour qui les attendait reprend avec le résultat « expired ». Chaque réplique balaie ; la
 * transition conditionnelle ne laisse qu'un passage fermer une demande et reprendre son tour.
 */
const signInExpirySweep = repeatAfterEach(async () => {
  try {
    await signInService?.sweepExpired();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "sign-in-expiry-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);
const memoryIngestion = createMemoryIngestion({
  store: personalMemoryStore,
  plugins: pluginStore,
  canUseBot: async (owner, bot) =>
    (await pluginStore.agentOwner(bot)) === owner ||
    (await agentProfileStore.get(await actorFor(owner), bot)) !== null,
});
/** Team Bots: published Bots, their audiences, and teammates' consent to their own accounts. */
const teamBots = createTeamBots({
  database,
  singleUser: config.singleUser,
  connectedServers: async (userId) =>
    new Set(
      [
        ...(await pluginStore.connectionsFor(userId)),
        ...(await pluginStore.brokeredConnectionsFor(userId)),
      ].map((connection) => connection.serverId),
    ),
});
/*
 * What a check-in may read: the apps each person connected with their own account, through the
 * tools that say they only read, and never another person's account through a Team Bot. See
 * proactive/scope.ts and proactive/restriction.ts. Read afresh per question, so a connection
 * withdrawn or a label changed applies on the next call.
 */
const checkInScope = createCheckInScope({
  catalogue: pluginStore,
  ownConnections: (userId) => pluginStore.ownConnections(userId),
  unaskedOwnAccount: (ownerUserId, agentId) =>
    teamBots.unaskedOwnAccount(ownerUserId, agentId),
});
/*
 * The person's conversation with a Bot, as delivery addresses it, and whether a scope still names one
 * they can reach: the channel's own thread, or that Bot's own thread in a group. See delivery/scope.ts.
 */
const { scopeFor: deliveryScopeFor, authorise: authoriseDeliveryScope } =
  createDeliveryScopes({
    database,
    people: peopleStore,
    actorFor,
    channels: channelStore,
    bots: agentProfileStore,
  });

/*
 * Memory sources and background research, on by default for each person and Bot, and never switched
 * back on once the person turns one down. See memory/defaults.ts.
 */
const memoryDefaults = createMemoryDefaults({
  database,
  ingestion: memoryIngestion,
  sources: config.memoryDefaults.sources,
  research: config.memoryDefaults.research,
  edition: config.edition,
  channelBots: async (ownerUserId, channelId) =>
    (await channelStore.get(await actorFor(ownerUserId), channelId))
      ?.agentIds ?? null,
  // The same rule research delivery uses, read when a person speaks (long after it is defined).
  canDeliver: async (ownerUserId, channelId, agentId) =>
    (await deliveryScopeFor(ownerUserId, channelId, agentId)) !== null,
  mintThreadId: () => threadIdentity.mint(),
  // Read when a Bot turn starts, long after `teamBots` below is defined.
  publishedByAnother: (ownerUserId, agentId) =>
    teamBots.publishedByAnother(ownerUserId, agentId),
});
personSpoke = memoryDefaults.personSpoke;
// Nothing of it in the personal edition: no memory in a turn, no sync. See memory/runtime.ts.
const memoryRuntime = createMemoryRuntime({
  edition: config.edition,
  defaults: memoryDefaults,
  ingestion: memoryIngestion,
});
const memorySweep = repeatAfterEach(memoryRuntime.sweep, 60_000);
/*
 * Escouade (#8) : les mémoires sans vecteur, celles d'avant la migration comme celles écrites
 * pendant une panne, reçoivent le leur en tâche de fond : un premier passage peu après le
 * démarrage, qu'il ne retarde pas, puis un toutes les cinq minutes. Rien dans une édition sans
 * mémoire. L'état (ouvert, ou fermé et pourquoi) est écrit au journal au démarrage.
 */
const rattrapageDesVecteurs = editionHasMemory(config.edition)
  ? repeatAfterEach(
      async () => {
        await rappelParSens.rattraper();
      },
      RATTRAPAGE_TOUTES_LES_MS,
      setTimeout,
      RATTRAPAGE_PREMIER_MS,
    )
  : null;
if (editionHasMemory(config.edition)) console.info(rappelParSens.etat());
// Follow-ups a Bot schedules for itself, on the shared work queue. See agents/wake-up.ts.
const wakeUpStore = createWakeUpStore(database, { auditStore: bootAuditStore });

/** Escouade (#2021) : une tâche programmée attend le compte à connecter, et reprend avec lui. */
const attendreLaConnexionPour = (
  ownerUserId: string,
  botId: string,
  initiator: AuditInitiator,
) => createAttendreLaConnexion(database, { ownerUserId, botId, initiator });

const loadToolsForActor =
  (actorId: string, initiator: AuditInitiator = PERSON_INITIATOR) =>
  async (botId: string) => [
    ...wakeUpTools({
      store: wakeUpStore,
      ownerUserId: actorId,
      agentId: botId,
      initiator,
    }),
    ...offeredMemoryTools(config.edition, {
      store: personalMemoryStore,
      ingestion: memoryIngestion,
      ownerUserId: actorId,
      agentId: botId,
    }),
    /*
     * Held by every Bot, granted or not: how a Bot puts an app it cannot reach in front of the
     * person with the step that fixes it, instead of naming an administrator. A read; see the file.
     */
    ...appAccessTools({
      store: pluginStore,
      botId,
      actorId,
      attendreLaConnexion: attendreLaConnexionPour(actorId, botId, initiator),
      composioConfigured: Boolean(composio),
      ...(composio ? { directory: () => composio.broker.listApps() } : {}),
      sharedAudience: sharedUseStore.admitsPerson,
    }),
    /*
     * Held by every Bot: offering a check-in on what the person just looked at, which the card turns
     * on only if they accept. A read; see the file. The engine is made further down, and a tool is
     * only ever built for a run, long after.
     */
    ...checkInOfferTools({
      ownerUserId: actorId,
      agentId: botId,
      allowed: (owner) => proactiveEngine.allowed(owner),
      list: (owner) => proactiveStore.list(owner),
    }),
    ...(await grantedTools({
      store: pluginStore,
      botId,
      actorId,
      initiator,
      // Le compte de la personne qui demande, jamais celui du propriétaire (#601) ; sur le collègue IA
      // d'équipe d'un autre, avec son accord, dépensé quand l'appel part.
      credentialActorFor: teamBots.credentialActorFor(actorId, botId),
      spendOneTimeConsent: teamBots.spendOneTimeConsent(actorId, botId),
      attendreLaConnexion: attendreLaConnexionPour(actorId, botId, initiator),
    })),
  ];

/** One person's standing instructions, for both the /api/settings routes and every run they start. */
const userInstructionsStore = createUserInstructionsStore(database);

/*
 * What this person has told every built-in coworker they run.
 *
 * Per actor and read per build, for the reason every other per-person fact here is: somebody who
 * edits their instructions and sends a message expects the message to land on the new ones, and a
 * value captured at boot would serve the whole deployment whatever the first person to sign in had
 * written.
 */
const loadInstructionsForActor = (actorId: string) => () =>
  userInstructionsStore.read(actorId);

/*
 * The file behind an attachment reference, read when a turn turns out to name one.
 *
 * Read per turn rather than held, for the reason the bytes are in the database at all: a message
 * carries a `/api/attachments/<id>` URL, and a model provider is not going to go and fetch it. The
 * row is fetched here and the bytes go up inline, so the Bot sees the file the person attached
 * instead of a link it cannot follow.
 *
 * Built per actor and passed to both turn paths — the request path through `mountCopilotRuntime` and
 * a routine's turn through `buildAgentFor` — so a routine firing at three in the morning inlines
 * exactly as a person's chat turn does, on exactly the same footing.
 *
 * NARROWED BY ACTOR AND BY CONVERSATION, and not silent. The reference reaches the loader out of
 * browser-supplied message content, so a turn can name an attachment in a channel the asker was
 * never in — or in one they ARE in but which is not the channel this turn is running in.
 * `loadAttachmentForTurn` answers both with the same membership join the fetch route uses plus the
 * run's own thread, and null when there is no row this person may see here.
 * `resolveAttachmentParts` fails the turn on that null rather than letting a Bot read a file back
 * to somebody who cannot open it.
 *
 * The thread is the CLOSURE'S ARGUMENT rather than something baked in beside the actor, because one
 * of these is built per actor per request and then used for however many runs that request makes;
 * a thread captured here would be the first run's, silently, for all of them.
 *
 * A PURE READ. `attachedAt` is written by the send rather than by anything here; see
 * `markAttachmentsSentForActor` below.
 */
const loadAttachmentForActor = (actorId: string): LoadAttachment =>
  loadActorAttachment(database, actorId);

/**
 * That the files on a message went out in it, recorded when a turn turns out to be a send.
 *
 * Bound per actor and handed to the same two turn paths as the reader above, so a routine's send at
 * three in the morning is recorded exactly as a person's chat turn is. `inlineAttachments`
 * (copilot.ts) calls it with the ids on the message being asked about and no others: history is
 * replayed on every turn and by whoever is running it, so nothing behind that message is evidence
 * of a send.
 *
 * NARROWED BY ACTOR, and more strictly than the reader is. Reading is scoped to channel
 * membership, because members are meant to see each other's sent files; recording a send is scoped
 * to the UPLOADER, because `attachedAt` is what the sweeper, the upload cap and the withdrawal
 * route all read as "this file rode in a message somebody sent" — and a member who could write it
 * on a colleague's staged row would freeze that colleague's own withdrawal at 409 and leave the row
 * unsweepable. See `markAttachmentsSent` in channels/attachments.ts.
 *
 * AND NARROWED BY CONVERSATION, taking the thread as an argument for the reason the reader does.
 * A stamp written against a channel that never saw the file freezes the row the same way, and is
 * reached without any colleague being involved: one person, two channels of their own, a file
 * named from the wrong one.
 */
const markAttachmentsSentForActor =
  (actorId: string) => (ids: readonly string[], threadId: string) =>
    markAttachmentsSent(database, { actorId, threadId }, ids);

/*
 * What the deployment tells a remote Bot about the run it is starting.
 *
 * Signed here, where the encryption key lives, so the runtime module never holds a secret. The Bot
 * hands this back when it calls a tool, and it is where the Bot id and the person's name come
 * from: its own token proves which agent is calling, this proves who it is calling for, and
 * neither is read out of the request body any more.
 */
const signRunForActor =
  (
    actorId: string,
    initiator: AuditInitiator = PERSON_INITIATOR,
    // How deep in a Bot-to-Bot chain a headless turn already is; see createGroupConversations.
    depth?: number,
  ) =>
  (
    botId: string,
    runId: string,
    threadId?: string,
    previousAssertion?: unknown,
    chaine?: string,
  ) => {
    const previous = readRunAssertion(
      previousAssertion,
      config.keyEncryptionKey,
    );
    if (previous?.handoff) {
      if (previous.botId !== botId || previous.actorId !== actorId)
        throw new Error(
          "The delegated run identity does not match this Bot and owner.",
        );
      return previousAssertion as string;
    }
    const source = sourceThreadId();
    return mintRunAssertion(
      {
        botId,
        actorId,
        runId,
        threadId,
        ...(source ? { sourceThreadId: source } : {}),
        initiator,
        ...(depth ? { depth } : {}),
        ...(chaine ? { chaine } : {}),
      },
      config.keyEncryptionKey,
    );
  };

/*
 * Which vendors this deployment connects to, held by a Bot or not.
 *
 * A Bot holding no grants used to be told nothing about connectors at all, so it treated a
 * connected vendor as an ordinary website and browsed to it: a Bot with no Drive grant opened
 * Google's sign-in page and asked a person to sign in to an account the deployment had already
 * connected. Naming them lets it say which one it has not been granted instead.
 *
 * Only the ones whose tools were listed: an app whose sign-in never finished is not connected, and
 * was being named to every Bot as one an administrator could grant. See `connectedSystems`.
 *
 * Read per request rather than held, because a connector added a minute ago has to count.
 * Let failures reach buildAgents, which reports the missing guidance once and keeps the run usable.
 */
const loadVendors = async (actorId?: string) =>
  connectedSystems(await pluginStore.listServers(actorId));

/*
 * How a run's tools are narrowed to the ones it is about.
 *
 * A model picks the right tool reliably out of about ten, and a deployment of this template
 * clears that as soon as it connects a second vendor. Past it the wrong tool gets called, or
 * none does and the answer comes from memory, and neither says so. So a Bot holding more than a
 * handful is offered the tools of the skills that match the message rather than everything at
 * once. See `plugins/selection.ts`.
 *
 * This narrows the offer and nothing else. What a Bot may call is the grant, checked in
 * `callTool` with the policy and the audit row exactly as before, so every path through here can
 * be wrong without a Bot gaining anything. That is also why every failure below is silent and
 * lands on the whole catalogue: the narrowing is worth an accuracy point, never a capability.
 */
const selectionForActor = (actorId: string): ToolSelection => ({
  loadSkills: (botId) => grantedSkills({ store: pluginStore, botId, actorId }),
  // The deployment's own model and key, the same pair the intent router uses, so selection is
  // never a second thing to configure. It throws on a missing key, which reads as "could not
  // choose" and leaves the whole catalogue offered.
  choose: chooseSkills,
  record: async (botId, selection) => {
    await recordAuditEvent(bootAuditStore, {
      eventType: "mcp.tools_discovered",
      targetType: "bot",
      targetId: botId,
      actorUserId: actorId,
      payload: {
        bot: botId,
        reason: selection.reason,
        granted: selection.granted,
        offered: selection.offered.length,
        skills: selection.skills,
        // Set when the offer was cut to what one request may carry. See `fitToolLimit`.
        ...(selection.limit === undefined ? {} : { limit: selection.limit }),
      },
    });
  },
});

// Every run dials the stored endpoint again, so the check that was applied when it was
// registered has to be applied to wherever it redirects now.
// Absent computer configuration means nothing opted into private hosts, which is the safe
// reading and the same one `createApp` takes.
const agentFetch = createAgentFetch({
  allowPrivateHosts: config.computer?.allowPrivateHosts === true,
  // Named addresses are reachable on every hop, not only the one that was registered.
  allowedHosts: config.agentEndpointAllowedHosts,
  // The deployment's own agent, at exactly its configured addresses: a local deployment keeps it
  // on loopback, which the private-network check would otherwise refuse on every run.
  managedEndpoints: [
    config.managedAgent?.endpoint,
    config.managedAgent?.alsoRun,
  ].filter((url): url is URL => url !== undefined),
  // An agent the person runs on their own loopback, reached from this server's container.
  ...(config.thisMachineHost
    ? { thisMachineHost: config.thisMachineHost }
    : {}),
  // The refusal is what the run already knows; this is what the deployment knows. Written here
  // rather than in `endpoint.ts` so that file keeps deciding and nothing else, the way the
  // target check it reuses does.
  onRefusal: ({ address, reason, chaine }) => {
    void recordAuditEvent(bootAuditStore, {
      eventType: "agent.dial_refused",
      targetType: "agent_endpoint",
      targetId: address,
      // Escouade (#155) : dans la chaîne du run refusé, que son corps porte.
      payload: { address, reason, ...(chaine ? { chaine } : {}) },
    }).catch((error) => {
      // A trail that cannot be written must not take a refusal down with it: the request is
      // already refused by the time this runs, and the alternative to a logged failure here is
      // an unhandled rejection.
      // Escouade (#549) : la raison, sans la requête ni ses valeurs (l'adresse refusée).
      console.error(
        "Could not record a refused agent dial.",
        reasonWithoutStatement(error),
      );
    });
  },
});
const { coordination, coordinationForActor } = wireCoordination({
  handoffDesk,
  config,
  approvalService,
  agentProfileStore,
  actorFor,
  channelSourceForRun,
  database,
  pluginStore,
  bootAuditStore,
  peopleStore,
  sourceForCoordinationRun,
  channelStore,
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});

/**
 * One Bot, built for a routine's turn, as its owner.
 *
 * Per turn rather than per boot, for the same reason the request path rebuilds: a Bot registered or
 * edited since the last firing has to count, and a private coworker must be absent for everybody but
 * its owner. No header and no request are involved — the owner is asserted by construction, from the
 * routine row — which is the whole point of doing it here rather than adding an impersonation path to
 * a public route.
 */
// Escouade (#82) : sorti dans `agents/cablage-du-tour.ts`, où l'échéance du tour est testée.
const buildAgentFor = constructeurDuTour({
  actorFor: (ownerUserId) => actorFor(ownerUserId),
  resolveAgentForActor: (actor, agentId, context) =>
    actorAgentResolver.resolveAgentForActor(actor, agentId, context),
});
const routineAgentRunner: RunnerLike = serverRunnerView(durableRunner);

const routineRunner = createRoutineRunner({
  routineStore,
  channelStore,
  // Escouade (#603) : la ligne d'une routine dont le tour a été arrêté.
  auditStore: bootAuditStore,
  // Escouade (#645) : le passage d'une personne écartée est sauté, sans tour.
  ecart: ecartDeLaPersonne,
  runTurn: createTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: threadPlatform,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator }) => {
      if (!computerGateway) return [];
      const actor = await actorFor(ownerUserId);
      const profile = await agentProfileStore.get(actor, agentId);
      if (!profile) throw new Error("That Bot is not available to this owner.");
      // Le tour utilise le siège autorisé pour la personne qui agit.
      if (!canUseComputer(profile, actor, servicesEnabled)) return [];
      return createHeadlessComputerTools({
        gateway: computerGateway,
        seat: await computerGateway.seatFor(agentId, actor.id),
        actor: { id: actor.id, userId: actor.id, initiator },
        auditStore: bootAuditStore,
        veiller: veillerSurLAide,
        ...(signInService ? { signIn: signInService } : {}),
      });
    },
  }),
});

const equipes = createEquipes({
  // Null plutôt qu'une erreur : un rôle illisible ne donne aucun collègue (échoue fermé).
  actorFor: (userId) => actorFor(userId).catch(() => null),
  roster: (actor) => agentProfileStore.list(actor),
  atteignables: (chefId) => pluginStore.botsReachableFrom(chefId),
  enPause: isBotPaused,
  lignes: lignesDAgents(database),
  // Escouade (#151) : un collègue créé dans l'interface a un refus à lui, pas celui d'un distant.
  ...(config.managedAgent?.endpoint
    ? { adresseDuDeploiement: config.managedAgent.endpoint.toString() }
    : {}),
});

/**
 * Subagents: every Bot's way to give part of its work to a fresh run of itself (agents/subagent.ts).
 *
 * A subagent's turn is a background turn like a routine's, on the same runner and with the same
 * computer, built as a subagent so it holds no coordination. Its approval requests are withdrawn
 * without resuming its thread, because the action goes back to the conversation instead.
 */
const subagents = createSubagents({
  turn: {
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: threadPlatform,
    runner: routineAgentRunner,
    toolsForTurn: ({ ownerUserId, agentId, initiator }) =>
      approvalComputerTools(ownerUserId, agentId, initiator),
  },
  buildAgentFor: (input) => buildAgentFor({ ...input, subagent: true }),
  // Le texte de la demande retirée vient du sous-agent : le sien, ou celui d'une consultation (#150).
  withdrawApprovals: async (ownerUserId, runId, reason) =>
    approvalService.store.policy?.withdrawPending(
      ownerUserId,
      reason,
      (action) => action.runId === runId,
      { resume: false },
    ),
  // Escouade (#224) : sa demande de connexion déjà notifiée est fermée elle aussi, sans reprise.
  ...(signInService
    ? {
        withdrawSignIn: (
          ownerUserId: string,
          requestId: string,
          reason: string,
        ) =>
          signInService.withdraw(
            ownerUserId,
            requestId,
            { id: ownerUserId, initiator: DEPLOYMENT_INITIATOR },
            reason,
          ),
      }
    : {}),
  asksEveryStep: async (ownerUserId, threadId) =>
    (await approvalService.store.asksEveryChange?.(ownerUserId, threadId)) ===
    true,
  // Une conversation supprimée ne lance plus de sous-agent, et perd ceux qui finissent après.
  deletedConversations: subagentGuard({
    database,
    ...(durableRunner ? { memory: durableRunner } : {}),
  }),
  /*
   * Escouade (#82) : un chef d'équipe consulte un collègue de son équipe. Le marqueur, les droits
   * `bot`, la visibilité et la pause, relus à chaque tour et à chaque appel (agents/equipe.ts).
   */
  consultation: {
    equipes,
    // Escouade (#152) : chaque consultation lancée écrit sa ligne au registre quand elle finit.
    registre: auditSink(bootAuditStore),
  },
  // Escouade (#663) : une personne écartée ne lance plus de sous-agent ni de consultation.
  ecart: ecartDeLaPersonne,
});
/*
 * Escouade (#82) : ce qu'un spécialiste consulté peut lire, relu à chaque question : les lectures
 * revues du catalogue, hors recherche sur le web (agents/consultation.ts).
 */
const consultationScope = createConsultationScope({ catalogue: pluginStore });

/**
 * The runtime, and the two things beside it a hop needs.
 *
 * `agentFor` builds the addressed Bot exactly the way a person's run builds it, and `history` reads
 * the conversation through the same client. Taken from here rather than assembled again, because a
 * Bot built by parallel wiring drifts the first time one of these arguments changes, and the drift is
 * invisible: it runs, and quietly holds different tools or a different role from the one the person
 * is talking to.
 */
const actorAgentResolver = createActorAgentResolver({
  productTelemetry,
  // Les jetons de chaque exécution, quelle que soit la surface (consommation/enregistrement.ts).
  consommation: (personneId, agentId) =>
    middlewareConsommation(
      (lignes) => enregistrerExecution(database, lignes),
      personneId,
      agentId,
    ),
  loadAgents: loadAgentsForActor,
  model: {
    ...runtimeModel,
    modelStallTimeoutMs: config.modelStallTimeoutMs,
    modelTurnTimeoutMs: config.modelTurnTimeoutMs,
  },
  resolveModelApiKey: resolveRuntimeModelApiKey,
  pickedModelForActor: (actorId, initiator) => (input) =>
    modelChoices.forRun(actorId, input.threadId, {
      unattended: isUnattended(runModeOf(initiator)),
    }),
  stallGuard,
  loadToolsForActor: (actorId, initiator) =>
    restrictToolsForRun(
      initiator,
      actorId,
      // A goal's run holds the goal's own tools; the Routines copies would be a second set.
      withoutGoalCopiesInGoalRun(
        initiator,
        loadToolsForActor(actorId, initiator),
      ),
      checkInScope,
      consultationScope,
    ),
  /*
   * Which apps each Bot can use for this person, by name and connection state, so a Bot holding
   * Gmail the person connected says so from its first message instead of finding out by searching.
   */
  loadAppsForActor: (actorId) => (botId) =>
    pluginStore.appAccessForBot({
      userId: actorId,
      agentId: botId,
      composioConfigured: Boolean(composio),
      ...(composio ? { directory: () => composio.broker.listApps() } : {}),
      sharedAudience: sharedUseStore.admitsPerson,
    }),
  signRunForActor,
  computerGuidance: config.computer ? computerGuidance : undefined,
  loadVendors,
  selectionForActor,
  agentFetch,
  // Handing work on and asking a person, then a subagent of its own, offered on every run.
  // Escouade (#82) : sorti dans `agents/cablage-du-tour.ts`, où l'échéance du tour est testée.
  handoffForActor: coordinationDuTour({
    coordinationForActor: (actorId, initiator, depth) =>
      coordinationForActor(actorId, initiator, depth),
    consultationTurnTimeoutMs: config.consultationTurnTimeoutMs,
    sousAgentPour: (parent) => subagents.toolForRun(parent),
    lignee: (actorId, forwardedProps) =>
      productTelemetry.lineageOf(actorId, forwardedProps),
  }),
  loadInstructionsForActor,
  loadNameForActor: async (actorId) => {
    const profile = await profileStore.read(actorId);
    return profile.needsName ? null : profile.name;
  },
  loadAttachmentForActor,
  markAttachmentsSentForActor,
  ...(memoryRuntime.loadForActor
    ? { loadPersonalMemoryForActor: memoryRuntime.loadForActor }
    : {}),
  recordToolLimitRefusalForActor: toolLimitRecorder(bootAuditStore),
  // Escouade : les compétences apprises, dans les runs de leur personne seulement (#61), par la
  // livraison du câblage, interrupteurs relus (#143 ; `apprentissage-cablage.test.ts` le tient).
  loadPersonalSkillsForActor: apprentissage.pourLesRuns,
  // Escouade (#428) : ce que la personne écrit pendant le tour, remis entre deux pas, par sa file.
  remiseForActor: (actorId) => fileDAttente.remiseEntreDeuxPas(actorId),
  // Escouade (#429) : les réactions du collègue IA sur les messages de la personne.
  reactionsForActor: (actorId, options) => (agentId) =>
    reactions.pourLesRuns(actorId, agentId, options),
});

const copilotRuntime = mountCopilotRuntime(
  config,
  actorAgentResolver,
  identifyUser,
  identifyActor,
  {
    productTelemetry,
    runner: durableRunner,
    decisionWaits: createDecisionWaits(database),
    etatDesAppels,
    // Escouade (#427) : sous le nom du run qui tient le verrou, pour que sa fin ne retire que lui.
    onRunBusy: (input) => {
      void channelStore
        .signalBusy(input.threadId, input.busy, `execution:${input.runId}`)
        .catch(() => {});
    },
  },
);

const responsibilityEngine = createServerResponsibilityEngine({
  servicesEnabled,
  productTelemetry,
  database,
  responsibilityStore,
  threadPlatform,
  routineAgentRunner,
  componentCatalog,
  buildAgentFor,
  actorFor,
  computerGateway,
  agentProfileStore,
  bootAuditStore,
  signInService,
  veiller: veillerSurLAide,
  channelStore,
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});
/**
 * A turn for a responsibility that is not one of the engine's own firings: a person answering the
 * question its run asked. Same tools, same initiator and the same run to report progress against,
 * so the Bot can carry on with the goal instead of being unable to record it.
 */
const responsibilityAnswerTurn = ({
  responsibility,
  responsibilityRunId,
}: {
  responsibility: Responsibility;
  responsibilityRunId: string | undefined;
}) => {
  const initiator: AuditInitiator = {
    kind: "responsibility",
    id: responsibility.id,
  };
  const tools = responsibilityTools({
    store: responsibilityStore,
    engine: responsibilityEngine,
    ownerUserId: responsibility.ownerUserId,
    agentId: responsibility.agentId,
    channelId: responsibility.channelId,
    ...(responsibilityRunId ? { responsibilityRunId } : {}),
  });
  // Escouade (#457) : un tour que la boucle des réponses reprend, sous son bail.
  return lanceurDesReprises({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: threadPlatform,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor: (input) => buildAgentFor({ ...input, initiator }),
    toolsForTurn: async () => [
      ...(await approvalComputerTools(
        responsibility.ownerUserId,
        responsibility.agentId,
        initiator,
      )),
      ...tools.map((tool) => ({
        definition: {
          name: tool.name,
          description: tool.description,
          parameters: z.toJSONSchema(tool.parameters),
        },
        execute: (args: unknown) => tool.execute(args),
      })),
    ],
  });
};
const responsibilitySweep = repeatAfterEach(async () => {
  try {
    const report = await responsibilityEngine.dispatch({
      owner: workOwner("responsibility"),
      limit: 1,
    });
    if (
      report.succeeded.length ||
      report.failed.length ||
      report.waiting.length ||
      report.busy.length
    )
      console.info(
        JSON.stringify({ type: "responsibility-dispatch", ...report }),
      );
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "responsibility-dispatch-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 2_000);

const approvalQueue = createWorkQueue(database);
const approvalOwner = workOwner("approval");
const executeApprovedAction = createApprovedActionExecutor({
  sourceFor: sourceForCoordinationRun,
  gate: approvalService.gate,
  computerTools: approvalComputerTools,
  // Escouade (#181) : aucun outil `host_*` ; une approbation qui en nomme un est refusée.
  hostTools: () => [],
  callTool: (input) => pluginStore.callTool(input),
  credentialActorFor: (actorId, botId, ref) =>
    teamBots.credentialActorFor(actorId, botId)(ref),
  spendOneTimeConsent: (actorId, botId, ref) =>
    teamBots.spendOneTimeConsent(actorId, botId)(ref),
  coordinationCall: (input) => coordination.call(input),
  readRun: (value) => readApprovedRunAssertion(value, config.keyEncryptionKey),
  answer: vendorAnswer,
  privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
});
// Escouade (#457) : repris aussi par la boucle des réponses, sous son bail.
const approvalContinuationRunner = lanceurDesReprises({
  prepareRunInput: prepareProductRunInput,
  onKnownStop: productTelemetry.stopKnown,
  admission: serverTurnAdmission,
  intelligence: threadPlatform,
  runner: routineAgentRunner,
  components: componentCatalog,
  buildAgentFor,
  toolsForTurn: async ({ ownerUserId, agentId, initiator }) =>
    approvalComputerTools(ownerUserId, agentId, initiator),
});
/**
 * Conversations with several Bots. Each Bot turn is an ordinary headless AG-UI turn into that Bot's
 * own group thread, built exactly as a routine's is, so governance, learning and the computer tools
 * apply unchanged; Bots answering each other reuse the handoff desk's grant and caps.
 */
const groupConversations = createGroupConversations({
  store: createGroupStore(
    database,
    () => threadIdentity.mint(),
    config.services,
  ),
  queue: createWorkQueue(database),
  owner: workOwner("group"),
  roster: async (ownerUserId, channelId) => {
    const actor = await actorFor(ownerUserId);
    const channel = await channelStore.get(actor, channelId);
    if (!channel || channel.agentIds.length < 2) return null;
    const bots: GroupBot[] = [];
    for (const agentId of channel.agentIds) {
      const profile = await agentProfileStore.get(actor, agentId);
      // Escouade (#560) : à qui il est, pour ce que garde au registre un relais vers lui.
      if (profile)
        bots.push({
          id: agentId,
          name: profile.name,
          ownerUserId: profile.ownerUserId,
          visibility: profile.visibility,
        });
    }
    return bots;
  },
  runTurn: createTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: threadPlatform,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator }) => {
      if (!computerGateway) return [];
      const actor = await actorFor(ownerUserId);
      const profile = await agentProfileStore.get(actor, agentId);
      if (!profile) throw new Error("That Bot is not available to this owner.");
      // Le tour utilise le siège autorisé pour la personne qui agit.
      if (!canUseComputer(profile, actor, servicesEnabled)) return [];
      return createHeadlessComputerTools({
        gateway: computerGateway,
        seat: await computerGateway.seatFor(agentId, actor.id),
        actor: { id: actor.id, userId: actor.id, initiator },
        auditStore: bootAuditStore,
        veiller: veillerSurLAide,
        ...(signInService ? { signIn: signInService } : {}),
      });
    },
  }),
  caps: config.handoff,
  // The handoff desk's own grant check, read per hop and failing closed.
  mayAddress: async (fromBotId, toBotId) =>
    (
      await pluginStore.botsReachableFrom(fromBotId).catch(() => [] as string[])
    ).includes(toBotId),
  auditStore: bootAuditStore,
  // Escouade (#631) : sur une instance à services, la ligne d'un relais ne garde que sa longueur.
  servicesEnabled,
  activity: activiteDuGroupe(channelStore, actorFor),
  busy: async (turn, busy) =>
    channelStore.signalChannelBusy(
      await actorFor(turn.ownerUserId),
      turn.channelId,
      busy,
    ),
  createChannel: async (ownerUserId, agentIds, service) =>
    channelStore.create(
      await actorFor(ownerUserId),
      agentIds,
      undefined,
      service,
    ),
  // The owner says whether a Bot's words may reach the other people in a group.
  privateShare: createPrivateShareCheck({ approvals: approvalService.store }),
  // A Team Bot's consent card raised in a group turn is drawn in the shared transcript.
  listenForConsent: (ownerUserId, agentId) =>
    teamBots.listenForConsent(ownerUserId, agentId),
  // Escouade (#663) : le tour de groupe d'une personne écartée ne part pas.
  ecart: ecartDeLaPersonne,
});

/*
 * Escouade (#385) : `RESUME_LANES` voies du même passage, chacune 2 secondes après la fin du
 * sien. Une reprise lente n'arrête plus que sa voie, et deux reprises d'une même personne ne
 * tournent jamais ensemble.
 */
const approvalSweep = repeatApprovalResumes(
  createApprovalResumeTick({
    recordDeadlineLine: (line) => durableRunner.recordDeadlineLine(line),
    approvalQueue,
    approvalOwner,
    approvalService,
    executeApprovedAction,
    database,
    // Escouade (#375) : la clôture d'une reprise dont la demande n'existe plus est au registre.
    auditStore: bootAuditStore,
    responsibilityStore,
    groupConversations,
    approvalContinuationRunner,
    channelStore,
    actorFor,
    // Escouade (#457) : où dire qu'une reprise a été coupée, conversation directe ou de groupe.
    sourceForCoordinationRun,
    // Escouade (#645) : la décision d'une personne écartée n'est pas reprise.
    ecart: ecartDeLaPersonne,
    // Assigned further down, once delivery is wired.
    notify: (scope, input) => deliveryNotifications(scope, input),
    // Escouade (#1845) : le run qui a ouvert la carte tourne encore, d'autres peuvent s'ouvrir.
    runEnCours: (run) => durableRunner.runEnCours(run),
    transcriptHolds: waitForReplyInTranscript({
      read: async ({ ownerUserId, threadId }) =>
        (
          await filsEnregistres.getThreadMessages({
            threadId,
            userId: ownerUserId,
          })
        ).messages,
    }),
  }),
);
/*
 * Escouade (#385, #397) : les reprises réglées, puis les questions et les réponses finies, quittent
 * la file après sept jours (`approvals/purge.ts`). Une boucle à part, comme celle des réveils : une
 * purge en échec ne retarde aucune reprise. Son premier passage vient une minute après le
 * démarrage, sur une minuterie qui ne le retarde pas, puis toutes les heures.
 */
const approvalResumeReaper = repeatApprovalPurges(approvalQueue);
const deliveryProviders = configuredDeliveryProviders(
  config.publicUrl ?? config.auth?.baseUrl ?? `http://localhost:${config.port}`,
);
// Slack channel membership for triggers is answered by OpenTag, which holds the workspace token.
useSlackChannelMembership((input) =>
  deliveryProviders.slack
    ? deliveryProviders.slack.isMember(input)
    : Promise.resolve(false),
);
const deliveryRouter = createDeliveryRouter({
  store: deliveryStore,
  queue: createWorkQueue(database),
  owner: workOwner("delivery"),
  providers: deliveryProviders,
  authoriseScope: authoriseDeliveryScope,
  scopeFor: deliveryScopeFor,
  notifyEvent: (event) => responsibilityEngine.ingest(event),
  runTurn: deliveryTurn({
    authoriseScope: authoriseDeliveryScope,
    actorFor,
    channels: channelStore,
    // Escouade (#430) : un tour refusé par le verrou retire son tour de l'état « travaille ».
    forgetTurn: (threadId, turn) => forgetTurn(database, threadId, turn),
    runner: approvalContinuationRunner,
  }),
  /*
   * Escouade (#430) : un message de Slack ou de Teams arrivé pendant un tour attend la fin de ce
   * tour, comme les messages écrits dans la conversation : la file en sait le tour en cours, dans ce
   * processus, entre deux exécutions et sur les autres réplicas.
   */
  threadBusy: (threadId) => fileDAttente.working(threadId),
  audit: (event) =>
    recordAuditEvent(bootAuditStore, {
      actorUserId: event.ownerUserId,
      initiator: PERSON_INITIATOR,
      eventType:
        event.kind === "inbound"
          ? "delivery.received"
          : event.kind === "sms_opt_out"
            ? "delivery.opted_out"
            : event.state === "failed"
              ? "delivery.failed"
              : "delivery.sent",
      targetType: "channel",
      targetId: event.channelId,
      payload: { deliveryId: event.id, kind: event.kind, state: event.state },
    }),
});
deliveryNotifications = (scope, input) => deliveryRouter.notify(scope, input);

/*
 * Escouade (#427) : les messages écrits pendant un tour que personne n'a pris partent 30 secondes
 * après la fin du tour, en un seul tour de la personne, par la porte d'admission des tours sans
 * navigateur, comme un message arrivé par la messagerie ci-dessus. Voir file-d-attente-serveur.ts.
 */
const queueQuestions = createApprovalQuestions(
  database,
  authoriseQuestion,
  config.services,
);
const fileServeur = createFileServeur({
  database,
  file: fileDAttente,
  running: runsInThisProcess,
  agentOf: channelBotOf(database),
  ...answersFromQueue(queueQuestions),
  runTurn: queueTurn({
    channels: channelStore,
    forgetTurn: (threadId, turn) => forgetTurn(database, threadId, turn),
    actorFor,
    runner: approvalContinuationRunner,
  }),
  // Escouade (#645) : rien ne part au nom d'une personne écartée.
  ecart: ecartDeLaPersonne,
});
// L'arrêt du serveur arrête aussi les tours de la file en cours (`pass`).
const queueStop = new AbortController();
const queueSweep = repeatAfterEach(async () => {
  await fileServeur.pass(queueStop.signal).catch((error) =>
    console.error(
      JSON.stringify({
        type: "queue-sweep-failed",
        error: error instanceof Error ? error.name : "UnknownError",
      }),
    ),
  );
}, SERVER_DRAIN_EVERY_MS);

/*
 * Started work: an item a check-in raised, started by the person, runs as a task in a conversation
 * of its own with the item's Bot, as the person's own turn through the approval continuation runner,
 * so every send or change meets the approval gate. See tasks/runner.ts.
 */
const taskStore = createTaskStore(database);
const taskRunner = createTaskRunner({
  database,
  store: taskStore,
  channels: channelStore,
  actorFor,
  queue: createWorkQueue(database),
  owner: workOwner("tasks"),
  scopeFor: deliveryScopeFor,
  runTask: createTaskTurn({
    channels: channelStore,
    // Escouade (#427) : un essai refusé par le verrou retire son tour de la file des messages.
    forgetTurn: (threadId, turn) => forgetTurn(database, threadId, turn),
    actorFor,
    runTurn: approvalContinuationRunner,
    // Escouade (#603) : la ligne d'une tâche dont le tour a été arrêté.
    auditStore: bootAuditStore,
  }),
});
// The backstop for a task's turn a crash or a restart left behind; Start runs one at once.
const taskSweep = repeatAfterEach(async () => {
  try {
    await taskRunner.sweep();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "task-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);

/*
 * Check-ins: a Bot reading its owner's apps quietly in the background, restricted to reads by its
 * initiator (see proactive/restriction.ts), through the same headless turn runner and work queue as
 * routines. What one raises is listed in the app at once and reaches the person in a ping, at most
 * one an hour, folding every Bot's items (proactive/ping.ts). Started items run as tasks (above).
 */
const proactiveEngine = createProactiveEngine({
  store: proactiveStore,
  // A check-in forms memories only where there is memory.
  ...(editionHasMemory(config.edition) ? { memory: personalMemoryStore } : {}),
  queue: createWorkQueue(database),
  owner: workOwner("proactive"),
  runTurn: createTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: threadPlatform,
    runner: routineAgentRunner,
    buildAgentFor,
    // Only the run's own tools and refusals: no computer, no components.
    toolsForTurn: (input) => proactiveEngine.toolsForTurn(input),
    turnTimeoutMs: 3 * 60_000,
  }),
  resolveScope: deliveryScopeFor,
  // The organization's Check-ins switch and per-Bot daily cap, read fresh on every check.
  admin: proactiveAdmin,
  // A ping: push once to each phone, one message per chat platform, the app list at once.
  attention: deliveryRouter,
  tasks: taskRunner,
  /*
   * Nothing the person connected that this Bot can read means a check-in could find nothing: it
   * never reaches the model. Otherwise these are the apps its instruction names, and every other
   * tool the Bot holds is answered with a refusal if the model calls it anyway.
   */
  ...checkInToolsFor(
    (ownerUserId) => loadToolsForActor(ownerUserId),
    checkInScope,
  ),
  catalogue: pluginStore,
  mintThreadId: () => threadIdentity.mint(),
});
const proactiveSweep = repeatAfterEach(async () => {
  try {
    await proactiveEngine.sweep();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "proactive-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);
/*
 * Follow-ups a Bot scheduled for itself: one headless turn each, through the same turn runner as a
 * routine, into the person's conversation with that Bot. See agents/wake-up.ts.
 */
const wakeUpQueue = createWorkQueue(database);
const wakeUpRunner = createWakeUpRunner({
  queue: wakeUpQueue,
  store: wakeUpStore,
  owner: workOwner("wake-up"),
  actorFor,
  channels: channelStore,
  runTurn: createTurnRunner({
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    intelligence: threadPlatform,
    runner: routineAgentRunner,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator }) => {
      if (!computerGateway) return [];
      const actor = await actorFor(ownerUserId);
      const profile = await agentProfileStore.get(actor, agentId);
      if (!profile) throw new Error("That Bot is not available to this owner.");
      // Le tour utilise le siège autorisé pour la personne qui agit.
      if (!canUseComputer(profile, actor, servicesEnabled)) return [];
      return createHeadlessComputerTools({
        gateway: computerGateway,
        seat: await computerGateway.seatFor(agentId, actor.id),
        actor: { id: actor.id, userId: actor.id, initiator },
        auditStore: bootAuditStore,
        veiller: veillerSurLAide,
        ...(signInService ? { signIn: signInService } : {}),
      });
    },
  }),
  notify: (scope, input) => deliveryNotifications(scope, input),
  // Escouade (#663) : le réveil d'une personne écartée est sauté, sans tour.
  ecart: ecartDeLaPersonne,
});
const wakeUpSweep = repeatAfterEach(async () => {
  try {
    const report = await wakeUpRunner.sweep();
    if (report.ran.length || report.skipped.length)
      console.info(JSON.stringify({ type: "bot-follow-up", ...report }));
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "bot-follow-up-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 5_000);
// Escouade (#410) : une minute après le démarrage, puis toutes les heures.
const wakeUpReaper = repeatHousekeeping(async () => {
  await wakeUpRunner.reap().catch(() => 0);
});
const deliverySweeps = DELIVERY_WORK_KINDS.map((kind) =>
  repeatAfterEach(async () => {
    try {
      await deliveryRouter.sweep(kind);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "delivery-worker-error",
          kind,
          errorType: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }
  }, 2_000),
);

const personResponseOwner = workOwner("person-response");
const groupSweep = repeatAfterEach(async () => {
  try {
    while (await groupConversations.sweep()) {}
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "group-sweep-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 1_000);
/*
 * Escouade (#410) : les tours de groupe réglés quittent la file sept jours plus tard. À part de la
 * boucle des groupes, pour qu'une purge en échec ne retarde aucun tour. Chaque réplica purge : ce
 * sont des suppressions par âge, deux font comme une.
 */
const groupTurnReaper = repeatHousekeeping(async () => {
  try {
    const purged = await purgeSettledGroupTurns(approvalQueue);
    if (purged > 0)
      console.info(JSON.stringify({ type: "group-turns-purged", purged }));
  } catch (error) {
    console.warn(
      JSON.stringify({
        type: "group-turn-purge-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
});

const personResponseSweep = repeatAfterEach(
  createPersonResponseTick({
    recordDeadlineLine: (line) => durableRunner.recordDeadlineLine(line),
    approvalQueue,
    personResponseOwner,
    authoriseQuestion,
    approvalContinuationRunner,
    responsibilityStore,
    responsibilityAnswerTurn,
    sourceForCoordinationRun,
    channelStore,
    actorFor,
    // Assigned further down, once delivery is wired.
    notify: (scope, input) => deliveryNotifications(scope, input),
    // Escouade (#603) : la ligne d'une réponse dont le tour repris a été arrêté.
    auditStore: bootAuditStore,
    // Escouade (#663) : la réponse d'une personne écartée n'est pas reprise.
    ecart: ecartDeLaPersonne,
  }),
  2_000,
);

/*
 * Escouade (#1856) : les tours qui attendaient une connexion à un site. Les mêmes voies que les
 * validations : une reprise lente n'arrête que la sienne.
 */
const reprises: Omit<DependancesDeReprise, "owner"> = {
  queue: approvalQueue,
  database,
  runTurn: approvalContinuationRunner,
  responsibilityStore,
  groupConversations,
  sourceForCoordinationRun,
  channelStore,
  actorFor,
  recordLine: (line) => durableRunner.recordDeadlineLine(line),
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
  auditStore: bootAuditStore,
  ecart: ecartDeLaPersonne,
};
const signInResumeSweep = repeatApprovalResumes(
  createSignInResumeTick({
    ...reprises,
    owner: workOwner("sign-in-resume"),
    requests: passwordStore,
  }),
);
/*
 * Escouade (#1868) : les tours arrêtés sur leur ordinateur (aide, main déjà prise, secret). Une veille
 * lit ce que devient la demande, et les voies des validations font la reprise.
 */
const helpResumeSweep = repeatApprovalResumes(
  createHelpResumeTick({
    ...reprises,
    owner: workOwner("computer-help-resume"),
  }),
);
const helpWatchSweep = computerGateway
  ? repeatAfterEach(
      createHelpWatchTick({
        queue: approvalQueue,
        owner: workOwner("computer-help-watch"),
        database,
        gateway: computerGateway,
      }),
      2_000,
    )
  : undefined;
/*
 * Escouade (#2021) : les tâches programmées arrêtées sur un compte à connecter. Une veille lit si la
 * personne l'a connecté, et les mêmes voies font la reprise.
 */
const connexionResumeSweep = repeatApprovalResumes(
  createConnexionResumeTick({
    ...reprises,
    owner: workOwner("app-connection-resume"),
  }),
);
const connexionWatchSweep = repeatAfterEach(
  createConnexionWatchTick({
    queue: approvalQueue,
    owner: workOwner("app-connection-watch"),
    database,
    recordLine: reprises.recordLine,
    compteConnecteDepuis: createCompteConnecteDepuis(pluginStore, {
      composioConfigured: Boolean(composio),
      ...(composio ? { directory: () => composio.broker.listApps() } : {}),
    }),
  }),
  2_000,
);
const signInResumeReaper = repeatHousekeeping(async () => {
  try {
    const purged = await purgeSettledSignInResumes(approvalQueue);
    if (purged > 0)
      console.info(JSON.stringify({ type: "sign-in-resumes-purged", purged }));
    const aides = await purgeSettledHelp(approvalQueue);
    if (aides > 0)
      console.info(
        JSON.stringify({ type: "computer-help-purged", purged: aides }),
      );
    const comptes = await purgeSettledConnexions(approvalQueue);
    if (comptes > 0)
      console.info(
        JSON.stringify({ type: "app-connections-purged", purged: comptes }),
      );
  } catch (error) {
    console.warn(
      JSON.stringify({
        type: "sign-in-resume-purge-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
});

/**
 * Delivering hops, on every replica.
 *
 * A loop rather than a schedule, because a hop is somebody waiting for an answer rather than
 * housekeeping: a scheduled job's minute granularity would be an unexplainable pause in a
 * conversation. Every replica sweeps, and the queue decides which of them gets which hop, so adding a
 * replica adds delivery capacity rather than contention.
 *
 * Only where the capability is switched on. A deployment with a depth cap of zero never has a hop to
 * deliver, and a loop polling for work that cannot exist is a query a second for nothing.
 */
/*
 * Both zeros switch the capability off, so both have to stop the loop.
 *
 * Gated on the depth alone, a deployment that set the fan-out cap to zero still swept every two
 * seconds for hops that can never be offered: roughly forty thousand claim transactions per replica
 * per day, for a feature it had turned off.
 */
/**
 * The queue's own wake-up, when handing work between Bots is switched on at all.
 *
 * Held at module scope so the shutdown below can give its connection back. Undefined on a
 * deployment with the capability off, which is a deployment that never started one.
 */
let workOfferedListener: WorkOfferedListener | undefined;

if (config.handoff.maxDepth > 0 && config.handoff.maxPerRun > 0) {
  workOfferedListener = await startHandoffDelivery({
    ecart: ecartDeLaPersonne,
    productTelemetry,
    config,
    database,
    bootAuditStore,
    actorFor,
    copilotRuntime,
    threadIdentity,
    groupConversations,
    channelStore,
  });
}

/*
 * And dropping the hops that are over, whether or not the capability is switched on.
 *
 * OUTSIDE THE GATE ABOVE, deliberately. A deployment that switches handing work off still has
 * whatever it made while it was on, and rows that stop being reaped are rows that stay at the head
 * of the queue: switched back on a month later, the first thing that happens is a month-old question
 * being delivered to somebody who has long since stopped waiting. Reaping is housekeeping about the
 * past rather than part of the feature.
 *
 * Every replica reaps; the statement is a delete by age, so two doing it is the same as one doing it.
 * Its own loop rather than a phase of the sweep, so an hour of failing to reap never delays an answer.
 */
const reaper = createHandoffRunner({
  ecart: ecartDeLaPersonne,
  queue: createWorkQueue(database),
  owner: workOwner("reaper"),
  sign: () => "",
  auditStore: bootAuditStore,
  // Never called: `reap` deletes rows by age and claims nothing.
  delivery: {
    deliver: async () => {
      throw new Error("the reaper does not deliver hops");
    },
  },
});
// Escouade (#410) : une minute après le démarrage, puis toutes les heures.
repeatHousekeeping(async () => {
  try {
    const purged = await reaper.reap();
    if (purged > 0) {
      console.info(JSON.stringify({ type: "bot-handoff-reaped", purged }));
    }
  } catch (error) {
    console.warn(
      "[handoff] hops that are over could not be dropped:",
      error instanceof Error ? error.message : error,
    );
  }
});

/*
 * Naming conversations, in the API process rather than `worker/`, which the single-image container
 * does not run. Its own loop, so a slow model never delays a hop.
 */
const channelSummaries = {
  database,
  ecart: ecartDeLaPersonne,
  queue: createWorkQueue(database),
  // The runtime's own store, read without network.
  transcript: filsEnregistres,
  title: createChannelTitler({
    provider: runtimeModel.provider,
    model: runtimeModel.defaultModel,
    ...(runtimeModel.plan ? { plan: runtimeModel.plan } : {}),
    resolveApiKey: resolveRuntimeModelApiKey,
  }),
  owner: workOwner("summariser"),
};
repeatAfterEach(async () => {
  try {
    await offerChannelsAwaitingSummary(channelSummaries);
    const report = await summariseClaimedChannels(channelSummaries);
    if (report.written.length > 0) {
      console.info(
        JSON.stringify({ type: "channel-summaries", written: report.written }),
      );
    }
    // Same pass: one statement, deletes by age, and two replicas running it changes nothing.
    await forgetSettledSummaries(channelSummaries);
  } catch (error) {
    // Never fatal, and never loud enough to drown the log: a deployment with no model configured
    // reaches this on every pass, and it has not gone wrong, it simply has no titles.
    console.warn(
      "[channels] conversations could not be named:",
      error instanceof Error ? error.message : error,
    );
  }
}, 10_000);

/*
 * Enterprise controls (server/src/admin): capability switches, SSO-required, SCIM offboarding,
 * computer termination, network policy push, Action Recording, the model allowlist and the
 * OpenTelemetry/SIEM export of the audit trail. Installed before the app so the computer boundary,
 * the HTTP gate and the guarded stores below all see it from the first request.
 */
await installEnterpriseControls({
  database,
  databaseUrl: config.databaseUrl,
  auditStore: bootAuditStore,
  personBrowserPolicy,
  // Escouade (#112) : sans elle, « tout autoriser » est l'internet public pour un collègue IA.
  allowPrivateHosts: config.computer?.allowPrivateHosts === true,
  // While a person records in a Bot's browser, the Recorder there reaches OpenBot; the Bot does not.
  duringRecording: botBrowserNetwork({
    connections: recorderExtension.connections,
    openbotUrls: [config.publicUrl, config.appUrl],
  }),
  ...(computerProvider ? { provider: computerProvider } : {}),
  ...(config.computer?.token ? { computerToken: config.computer.token } : {}),
  ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
  builtInModel: `${runtimeModel.provider}/${runtimeModel.defaultModel}`,
  // The run gate records and judges the model a built-in run will use: the person's pick, or the
  // default the catalogue chose.
  pickedModel: async (actorId, threadId) =>
    (await modelChoices.forRun(actorId, threadId)).model,
  people: peopleStore,
  initialAdminEmails: config.auth?.initialAdminEmails ?? [],
  recorders: {
    holders: () => recorderExtension.connections.holders(),
    signOut: signOutRecorders,
  },
});
guardDeliveryStore(
  deliveryStore,
  bootAuditStore,
  (message) => new DeliveryRefusedError(message),
);
auditRoutineStore(routineStore, bootAuditStore);
/*
 * Escouade (#589) : une liste des modèles autorisés enregistrée à l'écran avant `MODELES_EN_UE=exige`
 * peut nommer un modèle que l'instance refuse désormais. Le démarrage l'avertit sans refuser : un
 * refus à cause d'une ligne en base empêcherait l'administrateur d'ouvrir l'écran qui la corrige.
 */
{
  const avertissement = avertissementDeLaListeHorsUe(
    enterpriseControls()?.snapshot()?.settings.modelAllowlist?.models ?? [],
    process.env,
  );
  if (avertissement) console.warn(avertissement);
}

const identityGithubCallback =
  config.githubApp && config.publicUrl
    ? githubCallbackRoutes({
        clientId: config.githubApp.clientId,
        clientSecret: config.githubApp.clientSecret,
        publicUrl: config.publicUrl,
        appUrl: config.appUrl,
        encryptionKey: config.keyEncryptionKey,
        personIsActive: async (userId) => {
          const person = await peopleStore.find(userId);
          return person !== undefined && !person.revoked;
        },
        credentials: credentialStore,
        identity: identityStore,
        auditStore: bootAuditStore,
      })
    : undefined;

/*
 * Escouade (#84) : l'accueil de chacun (spec 03 §2 et §3) : les collègues du paquet, dans son ordre
 * (spec 16), et les propositions de première tâche retenues pour la personne, lues sans rien écrire
 * (`accueil/propositions.ts`).
 */
const userPreferencesStore = createUserPreferencesStore(database);
const accueil = createAccueil({
  catalogue:
    config.edition === "personal"
      ? undefined
      : cataloguePourAccueil({
          catalogue: catalogueLivre,
          installations: installationsVisibles(database),
          equipes,
          enPause: isBotPaused,
        }),
  sourceOuverte: async (actorId, serverId, toolName) => {
    if (!servicesEnabled) return true;
    if (serverId === "grist")
      return Boolean((await pluginStore.gristOrganizationsOf(actorId))?.length);
    return (
      await pluginStore.decideSourceService({ actorId, serverId, toolName })
    ).allowed;
  },
  paquet: tenantPackage.agents,
  collegues: (actor) => agentProfileStore.list(actor),
  serveurs: () => pluginStore.listServers(),
  connexions: (userId) => pluginStore.ownConnections(userId),
});

const app = createApp(
  config,
  auth,
  roleRepository,
  // Escouade (#631) : sur une instance à services, le registre ne rend le texte d'aucun relais.
  createAuditReader(database, { servicesEnabled }),
  createCredentialAdminService(
    config.keyEncryptionKey,
    credentialStore,
    createAuditStore(database),
    // Escouade (#175) : une clé de genre « Modèle » exige l'adresse du fournisseur du paquet.
    { provider: runtimeModel.provider, environment: process.env },
    // Escouade (#522) : la page Identifiants nomme le connecteur et la personne.
    credentialNamesReader(database),
  ),
  createPackageStatusReader(database),
  // The runtime call: the model, per-actor agent loading, and the two identity
  // functions are how a run is attributed to a person.
  copilotRuntime.handler,
  // The only path to an acting call.
  computerGateway,
  policyStore,
  // Bots as durable objects, and the channels they run in.
  agentProfileStore,
  channelStore,
  channelEvents,
  // The same store the boot row uses, so a Bot's own refusal lands in the trail beside its actions.
  bootAuditStore,
  componentStore,
  // MCP servers and packaged skills. Judged by the same policy the computer actions are, read
  // fresh on every call for the same reason: a rule added a moment ago applies to the next call.
  pluginStore,
  // Components authored in the browser. Their governance is the component store's; this owns only
  // the source, which is the part a rebuild would otherwise have owned.
  sandboxedStore,
  // How a thread that has no channel is named, so the direct Bot chat is in the same namespace.
  threadIdentity,
  // Who has signed in, and what an administrator may do about them.
  peopleStore,
  // The enterprise identity providers registered here. Read as facts about the deployment rather
  // than through Better Auth's own listing, which answers per person. See identity-provider-store.ts.
  identityProviderStore,
  // Chooses the coworker for an untagged message, on the deployment's own model and key.
  intentRouter,
  // What a browsing turn's screen looked like when it finished, so the transcript can show it later.
  pageFrameStore,
  // What a due routine actually does: a turn, run as its owner, into the thread they will open.
  routineRunner,
  // A person's own standing instructions: the list, and a switch to stop one.
  routineStore,
  // Where each person is in first-run onboarding, read by /api/me and written by the wizard.
  createOnboardingStore(database),
  // The same store every run reads through `loadInstructionsForActor`, so the screen a person edits
  // and the prompt their coworker is built from can never be two different pieces of text.
  userInstructionsStore,
  // The same database every other store here is built from, so a channel's staged and sent files
  // live behind the same connection as the messages that reference them.
  database,
  // Escouade (#181) : ni courtier `host-access` ni jeton du bureau, donc pas de `/api/host-access`.
  undefined,
  undefined,
  async (input) => {
    const proactiveRefusal = await guardProactiveCallback(input, checkInScope);
    if (proactiveRefusal) return proactiveRefusal;
    const coordinated = await coordination.call(input);
    if (coordinated) return coordinated;
    const followUp = wakeUpTools({
      store: wakeUpStore,
      ownerUserId: input.actorId,
      agentId: input.botId,
      ...(input.initiator ? { initiator: input.initiator } : {}),
    }).find((candidate) => candidate.name === input.name);
    if (followUp) {
      const text = await followUp.execute(input.args);
      return { text, isError: text.startsWith(REFUSAL_MARKER) };
    }
    const { name, args, botId, actorId } = input;
    const memory = offeredMemoryTools(config.edition, {
      store: personalMemoryStore,
      ingestion: memoryIngestion,
      ownerUserId: actorId,
      agentId: botId,
    }).find((candidate) => candidate.name === name);
    if (memory) {
      const text = await memory.execute(args);
      return { text, isError: text.startsWith(REFUSAL_MARKER) };
    }
    // Escouade (#181) : plus d'outil `host_*` (pas de courtier `host-access`).
    if (!name.startsWith("host_")) return null;
    return {
      text: `${REFUSAL_MARKER} That host tool is not available in this deployment.`,
      isError: true,
    };
  },
  // The app directory, behind the same client the plugin store and the transport already share.
  // Absent without a key, which leaves the routes reporting no broker rather than listing apps
  // nobody could connect.
  composio ?? undefined,
  process.env.OPENBOT_MODEL_OAUTH_FILE?.trim()
    ? createProviderOAuthProxy(process.env.OPENBOT_MODEL_OAUTH_FILE.trim())
    : undefined,
  userPreferencesStore,
  {
    store: createVoiceSessionStore(database, channelStore),
    summarize: createVoiceSummarizer({
      model: runtimeModel,
      resolveApiKey: resolveRuntimeModelApiKey,
    }),
    channels: channelStore,
  },
  {
    productTelemetry,
    approvals: approvalService,
    /*
     * Escouade (#97, #98) : l'écran Catalogue, l'installation et la mise à jour. Les règles de la
     * fiche passent par le magasin des validations, dans la transaction de l'installation ou de la
     * mise à jour ; le paquet de l'instance sert à signaler un collègue au rôle proche.
     */
    ...(storedApprovals.policy?.createTeamRules
      ? {
          catalogue: createCatalogueAdmin({
            database,
            catalogue: catalogueLivre,
            paquet: tenantPackage.agents,
            reglesDEquipe: {
              createTeamRules: storedApprovals.policy.createTeamRules,
            },
          }),
        }
      : {}),
    // Escouade (#84) : l'accueil, et la conversation de départ tant que la personne n'en a pas.
    accueil: {
      service: accueil,
      depart: departPour(accueil, userPreferencesStore),
    },
    // Escouade : les routes de l'apprentissage et le menu `/` de ses compétences (#61).
    apprentissage: {
      magasin: apprentissage.magasin,
      config: apprentissage.config,
      menu: apprentissage.menu,
    },
    shared: { modes: accountModes, use: sharedUseStore },
    ...(signInService ? { passwords: signInService } : {}),
    recorder: recorderExtension,
    // A Bot's browser, worked by the person holding its wheel: its bar and Record, wherever Bots have computers.
    ...(computerGateway
      ? {
          botBrowser: {
            recorder: recorderExtension,
            openbotUrl: openbotAddress(config),
            // The Bot's policy, which `botBrowserNetwork` widens while a recording runs, to the computer of the seat
            // the recording is on: the person's own, or the isolated Bot's. Under that computer's own token.
            pushPolicy: async (seat) => {
              const policy = await enterpriseControls()?.policyForBot(
                seat.botId,
              );
              if (!policy) return;
              const token = computerGateway.tokenFor(seat);
              await pushEgressPolicy(
                await computerGateway.locate(seat),
                seat.botId,
                policy,
                {
                  ...(token ? { token } : {}),
                  ...(config.webBotAuth
                    ? { webBotAuth: config.webBotAuth }
                    : {}),
                },
              );
            },
            singleUser: config.singleUser,
            // Record is refused in every Bot's browser: a recording has no destination (browser/host.ts).
            recordRefused,
          },
        }
      : {}),
    // Only where a person's browser can run: a host-side computer of people's browsers, computers Bots run on that give
    // each its own, or the personal edition's one computer. Where every Bot shares one, the routes have no computers and
    // say why (browser/host.ts).
    ...(computerGateway || config.browser
      ? {
          browser: {
            ...personBrowserPlace({
              provider: computerProvider,
              browserUrl: config.browser?.url,
              edition: config.edition,
              computers: () =>
                computerGateway
                  ? gatewayBrowserComputers(
                      computerGateway,
                      config.browser?.url,
                    )
                  : directBrowserComputers({
                      browserUrl: (config.browser as { url: string }).url,
                      policy: personBrowserPolicy,
                      ...(config.browser?.token
                        ? { token: config.browser.token }
                        : {}),
                    }),
            }),
            recorder: recorderExtension,
            openbotUrl: openbotAddress(config),
            // On a single-user OpenBot the person is its admin: a setup failure is theirs to see to.
            singleUser: config.singleUser,
          },
        }
      : {}),
    boundaryWriter: writeBoundaries,
    repriseParLeServeur: createRepriseParLeServeur(database),
    approvalRules: { vocabulary: () => loadRuleVocabulary(database) },
    registre: { protection: () => lireProtectionDuRegistre(database) },
    auditQuestions: {
      complete: askTheAuditTrail,
      vocabulary: () => readAuditVocabulary(database, () => policyStore.get()),
    },
    // The stores the live path decides from: the same boundary, controls snapshot, grants and gate.
    whatIf: {
      complete: readWhatIfQuestions,
      vocabulary: () => readWhatIfVocabulary(database),
      readers: {
        policy: () => policyStore.get(),
        enterprise: () => {
          const controls = enterpriseControls();
          return controls ? { snapshot: controls.snapshot() } : null;
        },
        grant: (ref, botId) => pluginStore.decide("mcp", ref, botId),
        ...(approvalService.store.policy
          ? {
              approvals: {
                policy: approvalService.store.policy,
                rules: (owner: string) => approvalService.store.rules(owner),
              },
            }
          : {}),
      },
      event: (id) => readAuditEvent(database, id),
    },
    delivery: {
      authenticated: {
        store: deliveryStore,
        router: deliveryRouter,
        scopeFor: deliveryScopeFor,
        listConversations: async (owner, cursor) =>
          channelStore.list(await actorFor(owner), { cursor, limit: 100 }),
        history: (scope) =>
          filsEnregistres.getThreadMessages({
            threadId: scope.threadId,
            userId: scope.ownerUserId,
          }),
        slack: deliveryProviders.slack,
        twilio: deliveryProviders.sms,
        pushProjectId: deliveryProviders.pushProjectId,
      },
      webhooks: {
        store: deliveryStore,
        router: deliveryRouter,
        approvals: approvalService,
        scopeFor: deliveryScopeFor,
        slack: deliveryProviders.slack,
        twilio: deliveryProviders.sms,
        identity: slackCodeRedeemer(identityStore, bootAuditStore),
      },
    },
    memory: { store: personalMemoryStore, ingestion: memoryIngestion },
    proactive: { store: proactiveStore, engine: proactiveEngine },
    tasks: { store: taskStore, runner: taskRunner },
    responsibilities: {
      store: responsibilityStore,
      engine: responsibilityEngine,
      bindings: responsibilityBindings,
      triggers: responsibilityTriggers,
    },
    groups: groupConversations,
    teamBots,
    lifecycle: {
      lifecycle: createBotLifecycleStore(database),
      reset: createBotReset({
        database,
        // Escouade (#909) : sur la transaction de la réinitialisation, la purge après sa validation.
        softDeleteChannel: (transaction, actor, channelId) =>
          supprimerPourLaReinitialisation(
            transaction,
            config.services ?? [],
            actor,
            channelId,
          ),
        afterDeleted: async (channelId) => {
          await purgeConversationSubthreads(
            { database, ...(durableRunner ? { memory: durableRunner } : {}) },
            channelId,
          );
        },
      }),
      activity: createActivityStore(database),
      wakeUps: wakeUpStore,
      profiles: agentProfileStore,
      tasks: taskRunner,
      auditStore: bootAuditStore,
    },
    models: modelCatalogue,
    modelChoices,
    fileDAttente,
    reactions,
    // The checklist onboarding ends on. Facts and verdicts about this configuration, never values.
    setup: createSetupSources({
      productName: tenantPackage.productName,
      config,
      environment: process.env,
      model: {
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        defaultModel: runtimeModel.defaultModel,
        plan: Boolean(runtimeModel.plan),
        check: checkModelAvailability,
      },
      credentials: credentialStore,
      modelCheckAtBoot,
      computer: Boolean(config.computer),
      computerCheck: createComputerCheck({
        provider: computerProvider,
        controls: enterpriseControls,
        ...(config.computer?.token ? { token: config.computer.token } : {}),
        ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
      }),
      apps: {
        configured: Boolean(composio),
        provider: composio?.provider ?? config.brokerProvider ?? "composio",
      },
      chat: Boolean(deliveryProviders.slack),
    }),
  },
  identityStore,
  identityGithubCallback,
  profileStore,
);

startHttpServer({
  port,
  config,
  resolveRequestActor,
  agentProfileStore,
  computerGateway,
  app,
});

if (config.singleUser) {
  // Loud, every boot. A server that is not checking who is asking should never be a quiet default.
  console.warn(
    "No identity provider is configured, so every request is treated as " +
      `${DEV_ACTOR.email} (administrator). Configure GOOGLE_OAUTH_*, ` +
      "MICROSOFT_OAUTH_* or OKTA_OAUTH_* before anybody else can reach this.",
  );
}

// Each listener holds a connection of its own for the life of the process. Released on the way out,
// so a watch-mode restart does not leave two behind on every reload.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    responsibilitySweep.stop();
    wakeUpSweep.stop();
    wakeUpReaper.stop();
    memorySweep.stop();
    rattrapageDesVecteurs?.stop();
    proactiveSweep.stop();
    taskSweep.stop();
    approvalSweep.stop();
    approvalResumeReaper.stop();
    personResponseSweep.stop();
    groupSweep.stop();
    queueSweep.stop();
    queueStop.abort();
    groupTurnReaper.stop();
    recorderExpirySweep.stop();
    unfinishedRevocationSweep.stop();
    signInExpirySweep.stop();
    signInResumeSweep.stop();
    helpResumeSweep.stop();
    helpWatchSweep?.stop();
    connexionResumeSweep.stop();
    connexionWatchSweep.stop();
    signInResumeReaper.stop();
    for (const sweep of deliverySweeps) sweep.stop();
    void Promise.allSettled([
      // Les conversations terminées sont écrites en base avant de partir (THREAD_STORE=postgres).
      durableRunner?.flush() ?? Promise.resolve(),
      productTelemetry.flush(),
      channelActivityListener.stop(),
      policyListener.stop(),
      // Started only where handing work between Bots is switched on, so it is often not there.
      workOfferedListener?.stop() ?? Promise.resolve(),
      Promise.resolve(retentionSweeps.stop()),
      computerSeatTurns?.close() ?? Promise.resolve(),
    ]).finally(() => process.exit(0));
  });
}

console.info(
  `${DEFAULT_PRODUCT_NAME} server listening on http://127.0.0.1:${port}`,
);
