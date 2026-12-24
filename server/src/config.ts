/**
 * What the runtime can do. Configuration the product cannot function without belongs at the boot
 * boundary.
 *
 * Fork souverain : une seule réponse. Les conversations sont tenues par le déploiement lui-même
 * (`THREAD_STORE=postgres`, runner persistant sur la base). Le mode CopilotKit Intelligence est
 * retiré, avec son code (voir `runtimeCapabilities`).
 */

import { elide } from "@openbot/shared/elision";
import { listenPort } from "@openbot/shared/listen-port";
import { BROWSER_URL_ENV } from "@openbot/shared/openbot-browser";
import { DEFAULT_PRODUCT_NAME } from "@openbot/shared/product-name";
import {
  addressesBeyondThisMachine,
  deploymentAddresses,
  isLoopbackHost,
} from "@openbot/shared/this-machine";
import { singleUserEnabled } from "./auth/dev-actor";
import {
  emailDomainAllowed,
  normalizeDomain,
  normalizeEmailAddress,
} from "./auth/email-domain";
import { organizationAuthority } from "./auth/organization";
import type { ActionPolicy } from "./computer/policy";
import { parseActionPolicy } from "./computer/policy-store";
import {
  type ReglesConsommation,
  reglesConsommation,
} from "./consommation/regles";
import {
  type TranscriptionConfig,
  transcriptionConfig,
} from "./dictation/config";
import { type OcrConfig, ocrConfig } from "./documents/ocr-config";
import { type Edition, parseEdition } from "./edition";
import {
  type CleDeFonctionNonRetenue,
  clesRouvertes,
} from "./fonctions-non-retenues";
import { declareServices } from "./identity/service-declaration";
import {
  refusDeLaListeHorsUe,
  refusDesModelesHorsUe,
} from "./lieu-des-modeles";
import {
  lireReglagesRappelParSens,
  type ReglagesRappelParSens,
} from "./memory/rappel-par-sens";
import { malformedModelAddress, modelKeyWithoutAddress } from "./model-address";
import type { BrokerProvider } from "./plugins/access";
import { gristSetupCause } from "./plugins/catalogue";
import { gristRequested } from "./plugins/grist-config";
import { environnementPisteProbleme } from "./plugins/legifrance-config";
import { searxngAddressProblem } from "./plugins/searxng-address";
import { type VoiceConfig, voiceConfig } from "./voice/config";
import { type WebBotAuth, webBotAuthFromEnv } from "./web-bot-auth";

export type RuntimeCapabilities = {
  /** Conversations dans la base du déploiement ; aucun appel à CopilotKit. */
  mode: "postgres";
  durableHistory: true;
};

/** Où vivent les conversations : `THREAD_STORE`. */
export type ThreadStore = RuntimeCapabilities["mode"];

export type DockerComputerConfig = {
  provider: "docker";
  baseUrl: string;
  supervisorToken?: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

export type SharedComputerConfig = {
  provider: "shared";
  baseUrl: string;
  token?: string;
  allowPrivateHosts: boolean;
  policy?: ActionPolicy;
};

export type ComputerConfig = DockerComputerConfig | SharedComputerConfig;

/**
 * Who a deployment lets in, and through which front door.
 *
 * One identity provider is a product decision somebody else already made. A company running this
 * has Google or Entra or Okta and is not going to acquire another, so the shape here is a set of
 * optional providers rather than one required one, and the deployment turns on whichever it has.
 */
export type AuthProviderId = "google" | "microsoft" | "okta" | "proconnect";

/**
 * ProConnect (DINUM), l'identité des agents publics. Un fournisseur OIDC identifié par son domaine
 * (`PROCONNECT_DOMAIN`), qui fixe aussi l'environnement (intégration ou production, Internet ou RIE).
 * Voir auth/proconnect.ts.
 */
export type ProConnectAuthConfig = OAuthClient & {
  domain: string;
  scopes: string[];
  acrValues?: string;
  /**
   * Où ProConnect renvoie l'agent après la déconnexion (`post_logout_redirect_uri`) : la page de
   * connexion de l'application, `<adresse de l'application>/sign`. ProConnect la compare au caractère
   * près à celle déclarée pour le Fournisseur de Services, et le guide la fait déclarer telle quelle
   * (#4). Elle vient de la configuration seule : Better Auth 1.7.1 lui préférerait le `callbackURL`
   * qu'un navigateur envoie à `/sign-out`, et c'est le crochet de `/sign-out` (auth/index.ts) qui
   * vide ce champ avant que Better Auth le lise.
   */
  postLogoutRedirectUri: string;
};

/** An OAuth client, as every provider here needs one. */
export type OAuthClient = { clientId: string; clientSecret: string };

export type MicrosoftAuthConfig = OAuthClient & {
  tenantId: string;
  apiScope: string;
  allowedClients: string[];
};

export type GithubAppConfig = {
  clientId: string;
  clientSecret: string;
};

export type AuthConfig = {
  baseUrl: string;
  secret: string;
  trustedOrigins: string[];
  initialAdminEmails: string[];
  /**
   * Email domains this deployment admits, on top of whatever the provider decided.
   *
   * Empty means no opinion, which is what every deployment running today already does. See
   * `auth/email-domain.ts` for why the provider's own answer is not this question.
   */
  allowedEmailDomains: string[];
  /**
   * Escouade (#633) : les adresses admises à la connexion (`SIGNIN_ALLOWED_EMAILS`), écrites comme
   * `normalizeEmailAddress` les rend. Vide : pas d'avis, comme aujourd'hui. Posée, une connexion
   * doit y figurer, en plus de passer la liste de domaines.
   */
  allowedEmails: string[];
  google?: OAuthClient;
  /**
   * `tenantId` decides who may sign in at all, so it is not a detail. `common` admits any Microsoft
   * account including personal ones, `organizations` any work or school account anywhere, and a GUID
   * admits one directory. A deployment that wants only its own company needs the GUID.
   *
   * `apiScope` is OpenBot's own API in Entra, as a scope: what a person's app asks for a token to
   * OpenBot with, and what OpenBot asks for from a person's stored sign-in before exchanging it on
   * their behalf (`auth/entra.ts`). `api://<client id>/.default` unless MICROSOFT_OAUTH_API_SCOPE says
   * otherwise.
   *
   * `allowedClients` is which apps may call OpenBot with a person's token, by application (client)
   * id, lower-cased: a token's `azp` must be one of them. Entra issues a token for OpenBot's API to
   * any app a person or an admin consents to, so the token alone does not say the app is one this
   * company meant. Empty, from MICROSOFT_OAUTH_ALLOWED_CLIENTS unset, no app's token is taken.
   */
  microsoft?: MicrosoftAuthConfig;
  /** Okta is an OIDC provider rather than a named one, so it is identified by its issuer. */
  okta?: OAuthClient & { issuer: string };
  proconnect?: ProConnectAuthConfig;
};

/**
 * The providers this deployment can actually sign somebody in with.
 *
 * Ordered, and deliberately not alphabetically: this is the order the buttons appear in, and it is
 * fixed here rather than left to object key order so the sign-in screen cannot change shape because
 * of how a configuration happened to be written.
 */
export function configuredAuthProviders(
  auth: AuthConfig | undefined,
): AuthProviderId[] {
  if (!auth) return [];
  const providers: AuthProviderId[] = [];
  if (auth.google) providers.push("google");
  if (auth.microsoft) providers.push("microsoft");
  if (auth.proconnect) providers.unshift("proconnect");
  if (auth.okta) providers.push("okta");
  return providers;
}

export type ManagedAgentConfig = {
  /** The bundled Bot, absent when this deployment's provider cannot run it. */
  endpoint?: URL;
  /** Secret sent only to endpoints this deployment runs. Never stored in an agent row. */
  token: string;
  /**
   * The harness picked during setup, when there is one.
   *
   * Also an endpoint this deployment runs: its container was started by this deployment, on a port
   * it chose, holding this token. It gets the same header for the same reason.
   */
  alsoRun?: URL;
};

/**
 * How far one Bot handing work to another may go.
 *
 * NUMBERS A DEPLOYMENT CHOOSES, not constants. A small team and a company running this across
 * departments want different answers, and neither should have to edit code to get one.
 *
 * Both defaults are deliberately mean. A hop costs a whole agent turn at the other end, fan-out
 * shapes cost several times a single run because each Bot spends its own full budget, and a hop to
 * a Bot whose computer is stopped also pays for starting it. One level of delegation is what most
 * systems allow by default, and a deployment that wants more can say so.
 */
export type HandoffCaps = {
  /** How many Bots deep a chain may go. `0` switches the whole capability off. */
  maxDepth: number;
  /** How many other Bots one run may address. */
  maxPerRun: number;
};

/**
 * Which requests a single-user deployment admits as its one administrator.
 *
 * `thisMachineOnly` is true for a server running on the person's own machine (OpenBot Desktop,
 * `scripts/start.sh`, `bun run dev`) with no address beyond it configured: only a caller connecting
 * from this machine's loopback is the administrator. False in a container, where every caller arrives
 * through the engine's network and none of them is on loopback, and wherever the operator named an
 * address on their network, which is them saying other machines reach it.
 *
 * `hosts` are the names, besides this machine's loopback names, a request may be addressed to: the
 * hosts of the configured URLs. A request addressed to any other name is a page whose name an attacker
 * pointed at this machine (DNS rebinding), which is same-origin with itself and sends no telling
 * `Origin`. Where `thisMachineOnly` is false, any IP address is accepted too: a name can be rebound,
 * an address typed into the browser cannot.
 */
export type SingleUserAccess = {
  thisMachineOnly: boolean;
  hosts: string[];
};

export type DeploymentConfig = {
  services?: string[];
  /**
   * Browser extension ids OpenBot trusts as the Recorder besides its own fixed id, for a fork or a
   * build signed with another key. From OPENBOT_RECORDER_EXTRA_EXTENSION_IDS, never from NODE_ENV.
   */
  recorder: { extraExtensionIds: string[] };
  /**
   * Escouade : la liste des modèles qu'une équipe peut choisir, fixée par la configuration
   * (`MODEL_ALLOWLIST`, `fournisseur/modèle` séparés par des virgules). Absente : la liste se règle
   * dans l'écran d'administration, comme avant. Voir `modelAllowlistFromEnvironment`.
   */
  modelAllowlist?: string[];
  /**
   * Memory sources and background research OpenBot switches on for each person (memory/defaults.ts).
   * Sources: on unless OPENBOT_MEMORY_SOURCE_DEFAULTS is "false" or "0" (Escouade : `sovereign-defaults.ts`
   * writes "false" when nothing is written, and any value other than true, 1, false or 0 refuses to
   * start). Research: off unless OPENBOT_PROACTIVE_DEFAULTS is "true" or "1".
   * Switching either off stops new defaults and leaves every existing row as it is.
   */
  memoryDefaults: { sources: boolean; research: boolean };
  /**
   * Escouade (#8) : le rappel par sens des mémoires (`memory/rappel-par-sens.ts`). Actif par défaut,
   * il n'appelle que l'adresse et la clé des modèles ; `MEMOIRE_RAPPEL_PAR_SENS=coupe` le coupe, et
   * toute autre valeur que `actif` ou `coupe` refuse le démarrage.
   */
  memoireRappelParSens: ReglagesRappelParSens;
  /** Audio configuration is independent of agent model providers. */
  transcription?: TranscriptionConfig;
  /**
   * Escouade (#108) : l'OCR des PDF scannés, coupé sans les quatre variables `OCR_*`
   * (`documents/ocr-config.ts`). Posé, le PDF scanné entier part chez le fournisseur.
   */
  ocr?: OcrConfig;
  voice?: VoiceConfig;
  /** The port the API listens on. Named `PORT` or `SERVER_PORT`; see `serverPort`. */
  port: number;
  databaseUrl: string;
  keyEncryptionKey: string;
  /**
   * Authentication for the bundled Bot and/or the installed picked harness.
   *
   * The bundled endpoint is optional: plan credentials can run a picked harness without it.
   * Its presence, not this auth configuration, determines whether a bundled Bot is available.
   */
  managedAgent?: ManagedAgentConfig;
  /**
   * Private addresses an agent may be registered at, named one at a time.
   *
   * WHY THIS EXISTS. `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` is a floor, not a permission: it opens this
   * deployment's whole network, to browsing and to agent endpoints alike, which is why a production
   * deployment refuses to start with it on. That left bring-your-own-agent — a headline capability —
   * unusable in the image people are told to deploy, because a company's own agent legitimately lives
   * at an internal address and the only way to reach it was to drop the floor.
   *
   * So the address is named instead. Nothing else is opened, browsing is not widened, and the
   * never-allowed list is still checked first, so the metadata address cannot be named back in.
   * Empty by default, which is the same posture as before for anybody who does not set it.
   */
  agentEndpointAllowedHosts: ReadonlySet<string>;
  /**
   * The name this server's container reaches the person's machine by, from
   * `OPENBOT_THIS_MACHINE_HOST`. OpenBot Desktop sets it (`host.docker.internal`), because there the
   * server runs in a container and `127.0.0.1` is the container, so an agent the person registers on
   * their own loopback is dialled through this name (`onThisMachine` in agents/endpoint.ts). Absent
   * wherever the server is a host process or hosted, and nothing is translated.
   */
  thisMachineHost?: string;
  /**
   * What this deployment calls itself, when more than one shares a thread store.
   *
   * Absent, the tenant package's id stands in, which separates deployments running different
   * packages but not a copy of one running alongside the original. See channels/thread-identity.ts.
   */
  deploymentId: string | undefined;
  /**
   * The OpenBot release this server runs, such as `v0.3.1`, from OPENBOT_BUILD_VERSION: release CI
   * bakes it into the image, and OpenBot Desktop sets it from the release it installed. Absent in
   * development and in a local image build.
   */
  version?: string;
  /**
   * The key this deployment talks to Composio with, the broker that holds people's accounts for a
   * few hundred apps so a Bot can act in Gmail or Slack without an OAuth client of this
   * deployment's own registered with each of them.
   *
   * Optional, and undefined is the ordinary state rather than a degraded one. A deployment that has
   * not bought Composio is not a deployment missing something: there is nothing to connect, nothing
   * to grant and no Composio tool for a Bot to call, what remains on screen is one row that goes
   * nowhere under More apps on the admin Plugins page naming this variable, and nothing else it does
   * is any worse for that.
   *
   * Nothing here validates the key. There is no shape to check it against and no call worth making
   * at boot to find out, so the first real request is what says whether it works — which is also
   * where a key that was revoked last week would have surfaced regardless.
   */
  composioApiKey: string | undefined;
  /** GitHub App user sign-in, so people can link their GitHub account. Both or neither of GITHUB_APP_CLIENT_ID / GITHUB_APP_CLIENT_SECRET. */
  githubApp?: GithubAppConfig;
  /**
   * The Arcade API key, from `ARCADE_API_KEY`. Unset is the ordinary state. Trimmed and never
   * validated here, for the same reason as `composioApiKey`.
   */
  arcadeApiKey: string | undefined;
  /**
   * Which tool broker the operator asked for, from `OPENBOT_BROKER_PROVIDER`. Only read and
   * validated here: which provider is active is decided elsewhere. Unset is `undefined`.
   */
  brokerProvider: BrokerProvider | undefined;
  /**
   * Where this deployment is reached from outside, with no trailing slash.
   *
   * Needed because an OAuth redirect URI has to match what an administrator registered with the
   * vendor character for character, and it is shown on the Plugins page for them to copy. Built from
   * configuration rather than from the incoming request: a redirect URI assembled out of a Host
   * header is one an attacker has a say in.
   *
   * `OPENBOT_PUBLIC_URL` when set, otherwise `BETTER_AUTH_URL`, which is the same public address for
   * every deployment that has real sign-in. Undefined only where neither exists, which is a local
   * deployment running without authentication — and there is nothing to connect there anyway.
   */
  publicUrl: string | undefined;
  /**
   * The key Bots' browsers sign their requests with, and the address its public half is published
   * under. Undefined when Web Bot Auth is off; see `web-bot-auth.ts` for when that is.
   */
  webBotAuth?: WebBotAuth;
  /**
   * Where the browser app is served from, with no trailing slash.
   *
   * Separate from {@link DeploymentConfig.publicUrl} because they are genuinely two addresses: the
   * app is a Vite process on its own port locally, and the API is another. An OAuth callback lands on
   * the API and has to send the person back to a page, so a relative redirect would put them on the
   * API's origin, where no page exists.
   *
   * `OPENBOT_APP_URL` when set, otherwise the first `TRUSTED_ORIGINS` entry, which is already defined
   * as where the app is served from. Falls back to the API's own public URL, which is right for a
   * deployment serving both from one origin.
   */
  appUrl: string | undefined;
  tenantPackageDirectory: string;
  runtime: RuntimeCapabilities;
  /**
   * How long a Bot's stream may say nothing before this deployment ends the turn, in milliseconds.
   *
   * Zero means no watchdog, and an unset variable means zero. A turn that is ended is a turn
   * somebody loses, so a deployment that has not said it wants that gets the behaviour it already
   * had. `.env.example` ships a value, so a new clone starts with the watch on and an upgraded
   * deployment does not acquire it without being asked.
   */
  agentStallTimeoutMs: number;
  /** Silence du modèle intégré pendant une demande du navigateur, hors outils. Zéro désactive la limite. */
  modelStallTimeoutMs: number;
  /** Temps cumulé attendu du modèle pendant un tour du navigateur. Zéro désactive la limite. */
  modelTurnTimeoutMs: number;
  /** Attente cumulée des consultations nommées du tour du navigateur. Zéro désactive la limite. */
  consultationTurnTimeoutMs: number;
  /**
   * How many days of audit trail this deployment keeps, or undefined to keep everything.
   *
   * Undefined by default. Deleting somebody's audit trail because a default said so is the worse of
   * the two failures, and a deployment that has not thought about retention should keep everything
   * until it has.
   */
  auditRetentionDays: number | undefined;
  oauth: {
    google?: { clientId: string; clientSecret: string };
  };
  auth?: AuthConfig;
  /** Customer OpenBot authority for employee desktop sessions. */
  organizationAuthUrl?: string;
  /**
   * Admit everybody as one fixed administrator instead of requiring sign-in.
   *
   * True only when no identity provider is configured. See auth/dev-actor.ts for what stops this
   * reaching somewhere other people can get to.
   *
   * Escouade (#496) : ni aucune autorité d'organisation. La règle est `modeUnePersonne`, que l'image
   * tout-en-un lit aussi pour séparer les dossiers des collègues IA.
   */
  singleUser: boolean;
  /**
   * Which requests single-user mode admits as its administrator. Undefined unless {@link singleUser}.
   *
   * The flag says there is one person. It cannot say that every request is theirs, and before this,
   * every request was: a page on any website could drive the install, anybody on the same network
   * could reach it, and a name an attacker controls could be pointed at it. See `request-trust.ts`.
   */
  singleUserAccess?: SingleUserAccess;
  /**
   * The origins this deployment's own pages are served from, besides the server's own: the public URL,
   * the app's URL, `TRUSTED_ORIGINS`, and in single-user mode the app's port on this machine's loopback
   * names and on each of those addresses' hosts. A browser request from any other origin may read nothing
   * and change nothing (`request-trust.ts`).
   *
   * Origins, not URLs: `scheme://host:port`, as a browser writes its `Origin` header.
   */
  browserOrigins: string[];
  /** Which product this is. `personal` requires single-user mode and the one shared computer. */
  edition: Edition;
  /** Names OpenBot on the analytics the runtime already sends. Off with OPENBOT_ACCESSIBILITY_DISABLED. */
  accessibility: boolean;
  /**
   * Whether a Bot may answer with an interface it composes itself, for this one answer.
   *
   * This is not the component catalogue. A component is something this deployment holds: it was
   * either compiled into the build or authored in the playground, an administrator granted it to a
   * Bot, and all a Bot decides is which of them to draw. Here there is nothing to grant, because
   * there is nothing yet — the Bot composes the interface for this one answer, and it is gone when
   * the conversation moves on.
   *
   * A deployment switch rather than a per-Bot grant because the SDK offers no seam for one. The
   * interface is painted from activity events that only the runtime middleware emits, and the tool
   * the model calls is registered by the browser for every Bot the moment that middleware is on.
   * Narrowing the middleware to some Bots would leave the rest able to call the tool and draw
   * nothing at all, which is a worse answer than never offering it.
   *
   * Escouade : fermé par défaut, ouvert par OPENBOT_GENERATIVE_UI=true seul ; toute autre valeur
   * le laisse fermé (voir `generativeUiEnabled`). OpenBot l'ouvrait par défaut.
   *
   * Escouade (#490) : cet interrupteur n'ouvre que les interfaces A2UI (`render_ui`), dessinées par
   * le catalogue d'Escouade : aucune ne charge d'elle-même une adresse écrite par le modèle (médias
   * en texte, #433 ; fonds `url(…)` retirés, #463). `Link` ouvre la sienne au clic de la personne,
   * dans un nouvel onglet, comme un lien d'une réponse. L'interface écrite en HTML a son propre
   * interrupteur, `generativeHtml`.
   */
  generativeUi: boolean;
  /**
   * Escouade (#490) : si un collègue IA peut aussi répondre par une interface qu'il écrit en HTML, CSS
   * et JavaScript (`generateSandboxedUi`, l'« Open Generative UI » du SDK).
   *
   * What it runs is sandboxed by the SDK, in an iframe with no same-origin access to this app, so a
   * generated interface reaches this deployment's data only through what the host hands it. This
   * deployment hands it nothing.
   *
   * SON PROPRE INTERRUPTEUR, FERMÉ. Le cadre (`sandbox="allow-scripts"`) charge ce que le HTML
   * demande : une bibliothèque d'un CDN public, une image, une police, un `fetch`, un cadre, une
   * navigation… vers une adresse que le modèle a écrite, chaîne de requête comprise. Une politique de
   * sécurité du contenu posée dans le cadre arrêterait les ressources, pas la navigation du cadre
   * lui-même, que seule la politique de la page de l'application règle (`frame-src`) ; l'application
   * n'en impose aucune. Mesuré dans Chromium (`app/tests/images-exterieures-navigateur.test.tsx`).
   *
   * Ouvert seulement par OPENBOT_GENERATIVE_UI_HTML=true avec OPENBOT_GENERATIVE_UI=true (voir
   * `generativeHtmlEnabled`). Projeté sur /api/capabilities, comme `generativeUi` : le navigateur
   * tient la moitié de cette capacité.
   */
  generativeHtml: boolean;
  /**
   * Escouade (#1041) : si les composants écrits dans le banc d'essai (`custom_*`) sont proposés aux
   * collègues IA et dessinés dans les conversations.
   *
   * Leur HTML, leur CSS et leur code sont écrits par un administrateur, mais tournent dans le même
   * cadre du SDK que l'interface en HTML (`sandbox="allow-scripts"`), qui charge ce qu'ils demandent,
   * et reçoivent par `window.__args` des arguments écrits par le modèle. Un code qui met un argument
   * dans une adresse (image, `fetch`, lien, `location`) laisse le modèle choisir où le navigateur de
   * la personne envoie sa requête, et ce qu'elle porte.
   *
   * FERMÉ PAR DÉFAUT, ouvert seulement par OPENBOT_SANDBOXED_COMPONENTS=true (voir
   * `sandboxedComponentsEnabled`). Fermé, `/api/sandboxed/published` ne rend aucun composant, et le
   * navigateur n'en propose ni n'en dessine aucun, même d'une conversation d'avant. Le banc d'essai
   * reste ouvert à l'administration : l'aperçu y tourne sur le code et les arguments d'exemple de
   * l'administrateur, sans rien d'écrit par le modèle. Projeté sur /api/capabilities.
   */
  sandboxedComponents: boolean;
  /**
   * Escouade (#110) : si le composeur peut dicter sans fournisseur de transcription, avec la
   * reconnaissance vocale du navigateur (Web Speech API) ou celle de la fenêtre OpenBot Desktop.
   *
   * Projeté sur /api/capabilities : c'est le navigateur qui décide d'afficher le micro « live ».
   * Faux, aucun micro « live » ; le mode `recording` (TRANSCRIPTION_*) n'en dépend pas. Vrai, le
   * navigateur ne reconnaît la parole que sur l'appareil (`processLocally`) et le micro n'apparaît
   * que là où il en est capable (app/src/lib/dictation/live.ts).
   *
   * Lu de OPENBOT_BROWSER_DICTATION (voir `browserDictationEnabled`) : vrai sans variable, comme
   * l'amont, mais `sovereign-defaults.ts` écrit `false` quand rien n'est écrit.
   */
  browserDictation: boolean;
  /**
   * Escouade (#206) : les fonctions d'OpenBot non retenues que l'exploitant a rouvertes, par leur
   * clé, lues de OPENBOT_UPSTREAM_FEATURES (`fonctions-non-retenues.ts`). Projeté sur
   * /api/capabilities. Une clé inconnue refuse le démarrage.
   */
  upstreamFeatures: CleDeFonctionNonRetenue[];
  /**
   * Escouade (#132) : la valeur de « Vigilance renforcée » (`approval_preferences.enabled`) pour une
   * personne qui n'a pas de ligne, dans les deux éditions. Lue de OPENBOT_ASK_BEFORE_CHANGES_DEFAULT
   * (voir `askBeforeChangesDefault`) ; faux sans variable, la valeur d'avant.
   *
   * Lue au démarrage du serveur (la changer demande un redémarrage), jamais écrite : une personne qui
   * a sa ligne garde son choix quand la variable change (`approvals/store.ts`).
   */
  askBeforeChangesDefault: boolean;
  /**
   * Where the built app is, when this process serves it.
   *
   * Set in a container image that carries both. Unset in development, where Vite serves the app and
   * proxies the API here, so the server stays an API and nothing shadows a route.
   */
  appDistDir?: string;
  /**
   * The Bot computer. Absent means the feature is off and its routes are not mounted, rather than
   * mounted and failing: a capability that is not configured should be missing, not broken.
   */
  computer?: ComputerConfig;
  /**
   * The computer that runs people's own OpenBot browsers here when it is not the Bots' (`OPENBOT_BROWSER_URL`): a
   * host-side local Chrome computer (`scripts/start-local-chrome-computer.ts`), so a person's browser is a window on
   * their own desktop while Bots' computers stay where they are. Called with the same COMPUTER_TOKEN as every computer.
   * Absent, the Bots' computer provider runs people's browsers too, shown in the page.
   */
  browser?: { url: string; token?: string };
  /** How far one Bot handing work to another may go. */
  handoff: HandoffCaps;
  /** Le budget de jetons par personne et la règle de l'usage inconnu (#69). Voir `consommation/`. */
  consommation: ReglesConsommation;
  /**
   * The secret a Bot presents when it calls a tool back through this server.
   *
   * A framework Bot runs its own tool loop, in its own process, which is what makes it a real
   * harness rather than a shape the browser drives. It still may not reach a vendor directly: it
   * calls here, and here is where the grant, the policy and the audit row are. This is what tells
   * that call apart from anybody else on the network.
   *
   * Absent means no Bot may call tools back, and a deployment that wanted them gets a refusal rather
   * than an open door.
   */
  agentToolToken?: string;
  /**
   * The secret the worker presents when it hands a routine run back to this server.
   *
   * Absent means the internal routines endpoint refuses everything, which is the correct state of a
   * deployment with no worker — a deployment that has not asked for scheduled turns should not have a
   * door for them standing open.
   */
  workerSharedSecret?: string;
};

type Environment = Record<string, string | undefined>;

/**
 * The caps, read from the environment, refusing anything that is not a whole number at least zero.
 *
 * Refused rather than coerced. A cap is a safety number, and a deployment that typed `two` and got
 * the default would believe it had set one: the failure has to be at start-up where somebody is
 * looking, not at the first loop.
 */
function handoffCaps(environment: Environment): HandoffCaps {
  const read = (name: string, fallback: number): number => {
    const raw = optional(environment, name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${name} must be a whole number of zero or more`);
    }
    return value;
  };
  return {
    // One level of delegation, which is what most systems allow before anybody asks for more.
    maxDepth: read("BOT_HANDOFF_MAX_DEPTH", 1),
    maxPerRun: read("BOT_HANDOFF_MAX_PER_RUN", 3),
  };
}

function required(environment: Environment, name: string): string {
  const value = environment[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured`);
  }
  return value;
}

function optional(environment: Environment, name: string): string | undefined {
  return environment[name]?.trim() || undefined;
}

function brokerProvider(environment: Environment): BrokerProvider | undefined {
  const raw = optional(environment, "OPENBOT_BROKER_PROVIDER");
  if (raw === undefined) return undefined;
  if (raw !== "composio" && raw !== "arcade") {
    throw new Error(
      `OPENBOT_BROKER_PROVIDER must be "composio" or "arcade", got "${raw}". Leave it unset to choose by which API key is configured.`,
    );
  }
  return raw;
}

/**
 * Whether this deployment says it is in production, which is what the two hard refusals turn on.
 *
 * ONE PLACE, BECAUSE THE TWO GATES DID NOT AGREE. Both refuse a local-only setting on a deployed
 * server — the example encryption key, and private-host browsing — and both compare `NODE_ENV`
 * against `"production"`. The private-hosts gate read it through `optional`, so the comparison
 * trimmed; the key gate compared `environment.NODE_ENV` raw.
 *
 * Both sides of that comparison come out of the same file. `NODE_ENV=production ` with a trailing
 * space — invisible in an env file, and preserved verbatim by Docker's `env_file` and by every
 * hosting dashboard with a text box — therefore tripped one refusal and slipped past the other. The
 * one it slipped past is the one that decides whether the credential vault may be encrypted with a
 * key printed in this repository.
 *
 * A helper rather than a second `optional` call, so the next gate that needs this question cannot
 * pick the wrong way to ask it.
 *
 * Escouade (#179) : la clé d'exemple ne passe plus par ici ; elle est refusée partout sauf dans la
 * suite de tests (`isTestSuite`).
 */
function isProduction(environment: Environment): boolean {
  return optional(environment, "NODE_ENV") === "production";
}

/**
 * The key `.env.example` used to ship, which every clone of this repository started with until
 * Escouade #179, and which the test suite still uses.
 *
 * It is a valid key, which is the whole problem: it is the right length and the right encoding, so
 * nothing about it fails a check. A deployment that never changed it encrypts its credential vault
 * with a key printed in a public repository, and looks exactly like one that did.
 */
const PLACEHOLDER_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

/**
 * Escouade (#179) : le texte d'une clé absente, celui de la spec 08 (§6).
 */
export const MISSING_KEY_MESSAGE = `KEY_ENCRYPTION_KEY manque : c'est la clé qui chiffre le coffre ${elide("de", DEFAULT_PRODUCT_NAME)}. Générez-la avec openssl rand -base64 32, écrivez-la dans .env et gardez-en une copie hors de la machine : sans elle, le coffre est illisible.`;

/**
 * Escouade (#179) : le texte de la clé d'exemple, celui de la spec 08 (§6).
 */
export const PLACEHOLDER_KEY_MESSAGE = `KEY_ENCRYPTION_KEY est la clé d'exemple de .env.example, publiée dans le dépôt : quiconque a lu le dépôt pourrait lire le coffre. Générez-en une avec openssl rand -base64 32, écrivez-la dans .env, puis redémarrez ${DEFAULT_PRODUCT_NAME}.`;

/**
 * Escouade (#179) : la suite de tests, seule à pouvoir garder la clé d'exemple.
 *
 * `bun test` pose `NODE_ENV=test` quand la variable manque ; rien d'autre ne la pose. Lue dans
 * l'environnement donné à `loadConfig`, jamais dans `process.env` à côté : un serveur lancé par
 * `scripts/start.sh` ou par `docker-compose.yml`, qui ne posent pas `NODE_ENV`, refuse la clé comme
 * l'image (`NODE_ENV=production`).
 */
function isTestSuite(environment: Environment): boolean {
  return optional(environment, "NODE_ENV") === "test";
}

/**
 * Escouade (#2056) : comment essayer seul, sans fournisseur d'identité. La fin des refus que rencontre une
 * installation d'essai qui reporte tout le profil souverain. Rien ne s'ouvre pour autant : ce mode n'admet
 * que cette machine, et refuse une adresse publique (`singleUserAccess`).
 */
export const ESSAI_SEUL =
  "Pour un essai seul sur cette machine, sans connexion : videz PROCONNECT_DOMAIN, BETTER_AUTH_URL et BETTER_AUTH_SECRET, et écrivez OPENBOT_SINGLE_USER=true. Puis redémarrez.";

function keyEncryptionKey(environment: Environment): string {
  const value = optional(environment, "KEY_ENCRYPTION_KEY");
  if (!value) {
    throw new Error(MISSING_KEY_MESSAGE);
  }
  const decoded = Buffer.from(value, "base64");

  if (decoded.byteLength !== 32 || decoded.toString("base64") !== value) {
    throw new Error(
      "KEY_ENCRYPTION_KEY n'est pas une clé valide : il faut 32 octets en base64. Si un coffre existe déjà, remettez sa clé d'origine : avec une autre, il serait illisible. Sinon, générez-en une avec openssl rand -base64 32 et écrivez-la dans .env.",
    );
  }

  /**
   * Escouade (#179) : refusée partout, et plus seulement sous `NODE_ENV=production`, sauf dans la
   * suite de tests (spec 08, question 7). Avant, hors production, elle n'était qu'un avertissement
   * au démarrage : `scripts/start.sh` et le service `server` de `docker-compose.yml`, qui ne posent
   * pas `NODE_ENV`, démarraient un coffre chiffré par une clé publique.
   */
  if (value === PLACEHOLDER_KEY && !isTestSuite(environment)) {
    throw new Error(PLACEHOLDER_KEY_MESSAGE);
  }

  return value;
}

/**
 * Whether this deployment may run with no sign-in at all.
 *
 * {@link singleUserEnabled} answers whether somebody ASKED for it, and the flag is how they say so.
 * That design is deliberate and stays: `single-user.test.ts` pins it, and the boot comment in
 * `.github/workflows/ci.yml` says the same thing in the same words. This asks the second question
 * the flag cannot answer, which is not "is this production" but "can anybody else reach it".
 *
 * NOT `NODE_ENV`. It looks like the signal and is not one here: `Dockerfile` sets
 * `NODE_ENV=production` for every container, a trial on one's own machine included. Gating on it
 * would refuse that trial and would fail the image-boot job in CI, which runs exactly this
 * combination on purpose.
 *
 * The question is the one OpenBot's deployment chart asked before it left the repository (#105),
 * asked here of every deployment:
 *
 *   config.singleUser + config.publicUrl -> refused
 *
 * So: one administrator and no sign-in is a thing you run where only you can reach it. A public
 * URL, or a trusted origin that is not loopback, says somebody else can. `.env.example` ships the
 * flag on so a clone runs, and README's "Deploy it" hands that same `.env` to `docker run`; what
 * separates those two is an address, which is what this reads.
 */
function singleUserAllowed(
  environment: Environment,
  hasProvider: boolean,
): boolean {
  if (!singleUserEnabled(environment, hasProvider)) return false;

  const reachable = [
    optional(environment, "OPENBOT_PUBLIC_URL"),
    optional(environment, "OPENBOT_APP_URL"),
    ...commaSeparated(environment, "TRUSTED_ORIGINS"),
  ].filter((value): value is string => value !== undefined);

  const published = reachable.filter((value) => reachOf(value) === "public");
  if (published.length > 0) {
    throw new Error(
      `OPENBOT_SINGLE_USER admits every request as one administrator with no sign-in, so it cannot be combined with an address the public internet reaches: ${published.join(", ")}. Configure GOOGLE_OAUTH_*, MICROSOFT_OAUTH_* or OKTA_OAUTH_* with BETTER_AUTH_SECRET and BETTER_AUTH_URL, or serve it somewhere only you reach.`,
    );
  }

  /*
   * A private address is allowed and said out loud. index.ts already warns every boot that there is
   * no sign-in; what it cannot say, because it never reads an address, is that this one is carried
   * beyond the machine. Whoever is on that network is an administrator here.
   */
  const shared = reachable.filter((value) => reachOf(value) === "private");
  if (shared.length > 0) {
    console.warn(
      `OPENBOT_SINGLE_USER admits every request as one administrator with no sign-in, and this deployment answers on an address beyond this machine: ${shared.join(", ")}. Anybody on that network is that administrator. Configure a sign-in provider before anybody else is on it.`,
    );
  }

  return true;
}

/**
 * Which requests single-user mode admits. See {@link SingleUserAccess}.
 *
 * WHERE THE SERVER RUNS IS SAID BY THE IMAGE, NOT GUESSED. `OPENBOT_IN_CONTAINER=true` is set by both
 * Dockerfiles that run this server (`server/Dockerfile`, used by Compose, and the
 * one-container `Dockerfile`), so every container gets it without anybody writing it down, and every
 * other way of starting the server (OpenBot Desktop, `scripts/start.sh`, `bun run dev`) does not.
 * The default is the strict one: a server nobody said is in a container admits only this machine.
 * Inside a container that would refuse everybody, because the engine's proxy is the peer of every
 * request, which is the one place the flag is needed and the one place it is always present.
 */
function singleUserAccess(environment: Environment): SingleUserAccess {
  const inContainer = optional(environment, "OPENBOT_IN_CONTAINER") === "true";
  const hosts = new Set<string>();
  for (const address of deploymentAddresses(environment)) {
    try {
      const { hostname } = new URL(address);
      if (hostname) hosts.add(hostname.toLowerCase().replace(/\.+$/, ""));
    } catch {
      // singleUserAllowed has already refused an address that does not parse.
    }
  }
  return {
    thisMachineOnly:
      !inContainer && addressesBeyondThisMachine(environment).length === 0,
    hosts: [...hosts],
  };
}

/**
 * The origins this deployment's own pages are served from. See {@link DeploymentConfig.browserOrigins}.
 *
 * In single-user mode the app's port as well, on all three loopback names, whatever else is configured,
 * because that is where OpenBot Desktop and `scripts/start.sh` open it, and on the host of every configured
 * address, because that is where another machine opens it once one is configured
 * (`OPENBOT_PUBLIC_URL=http://192.168.1.10:3001` puts the app at `http://192.168.1.10:3010`). The app's
 * servers proxy API calls to this one, so the browser's `Origin` names the app's port and the request's
 * `Host` this server's, and the socket the app opens in development goes straight to this port from the
 * app's origin. Only that port on those hosts: another port, or another host, is still another site.
 */
function browserOrigins(
  environment: Environment,
  input: {
    publicUrl: string | undefined;
    appUrl: string | undefined;
    auth: AuthConfig | undefined;
    singleUser: boolean;
  },
): string[] {
  const appPort = listenPort(environment.APP_PORT, 3010);
  const port = appPort.ok ? appPort.port : 3010;
  const configured = [
    input.publicUrl,
    input.appUrl,
    input.auth?.baseUrl,
    ...commaSeparated(environment, "TRUSTED_ORIGINS"),
    ...(input.auth?.trustedOrigins ?? []),
  ].flatMap((value) => {
    if (!value) return [];
    try {
      const url = new URL(value);
      return url.origin === "null" ? [] : [url];
    } catch {
      // Not an origin anybody's browser could send.
      return [];
    }
  });
  const origins = new Set(configured.map((url) => url.origin));
  if (input.singleUser) {
    for (const host of [
      new URL("http://127.0.0.1"),
      new URL("http://localhost"),
      new URL("http://[::1]"),
      ...configured,
    ]) {
      const app = new URL(host.origin);
      app.port = String(port);
      origins.add(app.origin);
    }
  }
  return [...origins];
}

/**
 * How far an address reaches, which is the question `OPENBOT_SINGLE_USER` actually turns on.
 *
 * Not two answers but three, because the middle one is most of the deployments this flag exists
 * for. "No sign-in, one administrator" is a thing people run on a home server at `192.168.1.10`,
 * over Tailscale at `100.something`, on a VPN, or at `openbot.local`. None of those is loopback and
 * none of them is a stranger's to reach, so refusing them would refuse the feature's own audience
 * while the operator's only recourse is to turn off the flag that describes what they are doing.
 *
 * A routable public address is the different thing, and it is the one that refuses.
 *
 * UNPARSEABLE COUNTS AS PUBLIC, and so does an unrecognised name. A value nobody could read is not
 * a value anybody checked, and the safe reading of "I cannot tell" is never "it is fine".
 */
type Reach = "loopback" | "private" | "public";

function reachOf(raw: string): Reach {
  let bare: string;
  try {
    bare = new URL(raw).hostname.toLowerCase();
  } catch {
    return "public";
  }
  bare = bare.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare) return "public";

  // The one definition the app's own servers use too, so the address that decides whether this mode is
  // allowed is the address that decides who it admits and where the app listens.
  if (isLoopbackHost(bare)) return "loopback";

  if (bare.includes(":")) {
    // fc00::/7 is the unique local range and fe80::/10 the link-local one. Both are unroutable on
    // the public internet, which is the only property being asked about here.
    return /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare) ? "private" : "public";
  }

  const octets = bare.split(".");
  if (octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part))) {
    const [a, b] = octets.map(Number) as [number, number, number, number];
    const privateV4 =
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      // 169.254/16 is link-local, and 100.64/10 is the carrier-grade NAT range Tailscale hands out.
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127);
    return privateV4 ? "private" : "public";
  }

  // A name rather than an address. `.local` is mDNS, `.internal` and `.home.arpa` are reserved for
  // exactly this, and a single label with no dot at all is a LAN name that no public resolver
  // answers. Anything else is a name somebody could look up.
  const privateName =
    !bare.includes(".") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".lan") ||
    bare.endsWith(".home.arpa");
  return privateName ? "private" : "public";
}

function url(environment: Environment, name: string): string | undefined {
  const value = optional(environment, name);
  if (!value) {
    return undefined;
  }

  try {
    new URL(value);
  } catch {
    throw new Error(
      `${name} n'est pas une adresse valide. Écrivez-la en entier dans .env, avec https:// (http:// pour un essai sur cette machine).`,
    );
  }
  return value;
}

function optionalHttpUrl(
  environment: Environment,
  name: string,
): URL | undefined {
  const value = optional(environment, name);
  if (!value) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }

  return parsed;
}

/**
 * The Bot in the box, if this deployment has one.
 *
 * A URL with no token would send unauthenticated calls to a Bot that refuses them, so that half
 * alone refuses to start. A token with no URL is the leftover `scripts/start.sh` writes into
 * `.env`; it names nothing and is ignored, so a one-container image can boot from that file.
 */
function managedAgentConfig(
  environment: Environment,
): ManagedAgentConfig | undefined {
  const endpoint = optionalHttpUrl(environment, "MANAGED_AGENT_AG_UI_URL");
  // BYO writes a URL too, but does not run our image or hold our deployment token.
  const alsoRun = optional(environment, "PICKED_HARNESS_IMAGE")
    ? optionalHttpUrl(environment, "PICKED_HARNESS_URL")
    : undefined;
  const token = optional(environment, "MANAGED_AGENT_TOKEN");
  if (endpoint && !token) {
    throw new Error(
      "MANAGED_AGENT_TOKEN must be set when MANAGED_AGENT_AG_UI_URL is set",
    );
  }
  if (alsoRun && !token) {
    throw new Error(
      "MANAGED_AGENT_TOKEN must be set when an installed PICKED_HARNESS_URL is set",
    );
  }
  if ((!endpoint && !alsoRun) || !token) {
    return undefined;
  }
  /*
   * The harness somebody picked during setup is also an endpoint this deployment runs.
   *
   * It is a container this deployment started, on a port this deployment chose, holding the token
   * this deployment generated — the same relationship the Bot in the box has. It was not getting
   * the token because that was attached by matching one endpoint exactly, so the picked Bot was
   * registered, addressable, routed to, and answered every call with 401. Only visible by asking it
   * something in the window.
   */
  return {
    ...(endpoint ? { endpoint } : {}),
    token,
    ...(alsoRun ? { alsoRun } : {}),
  };
}

function oauthClient(
  environment: Environment,
  provider: "GOOGLE" | "MICROSOFT" | "OKTA",
): OAuthClient | undefined {
  const clientId = optional(environment, `${provider}_OAUTH_CLIENT_ID`);
  const clientSecret = optional(environment, `${provider}_OAUTH_CLIENT_SECRET`);

  // Both or neither. One alone is a half-configured sign-in that fails at the first attempt rather
  // than at start-up, which is the worst moment to discover it.
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      `${provider}_OAUTH_CLIENT_ID and ${provider}_OAUTH_CLIENT_SECRET must be set together`,
    );
  }

  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

function githubAppConfig(
  environment: Environment,
): GithubAppConfig | undefined {
  const clientId = optional(environment, "GITHUB_APP_CLIENT_ID");
  const clientSecret = optional(environment, "GITHUB_APP_CLIENT_SECRET");

  // Both or neither. One alone is a half-configured sign-in that fails at the first attempt rather
  // than at start-up, which is the worst moment to discover it.
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      "GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET must be set together",
    );
  }

  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/**
 * Escouade (#29) : `MODEL_ALLOWLIST`, la liste blanche des modèles écrite dans la configuration.
 *
 * Le choix des modèles dit vers quel fournisseur part chaque conversation : une décision de
 * souveraineté, qui doit se relire en PR avec le reste de la configuration d'une instance, et
 * survivre à une base reconstruite. Posée, elle fixe la liste au démarrage et l'écran
 * d'administration ne peut plus la changer (`fixSettings`). Chaque entrée a la forme de la liste de
 * l'écran : `<fournisseur>/<modèle>`, par exemple `openai/gpt-4.1` ou
 * `openrouter/mistralai/mistral-large`.
 *
 * Escouade (#308) : une entrée sans `/` est le nom d'un modèle tel que la réponse d'un collègue IA
 * distant le donne, par exemple `gpt-4o`. Elle ne correspond qu'à ce nom exact, jamais à un modèle
 * des collègues IA intégrés ni à `openai/gpt-4o` : aucun fournisseur n'est deviné. Une entrée qui
 * commence ou finit par `/`, ou qui contient un espace, est refusée au démarrage plutôt que d'ouvrir
 * une liste qui ne laisserait passer aucun modèle sans le dire.
 */
export function modelAllowlistFromEnvironment(environment: Environment): {
  modelAllowlist?: string[];
} {
  const entries = commaSeparated(environment, "MODEL_ALLOWLIST");
  if (entries.length === 0) return {};
  // Escouade (#308) : la dernière barre compte aussi : `openai/mistralai/` ne nomme aucun modèle.
  const malformed = entries.filter(
    (entry) => entry.startsWith("/") || entry.endsWith("/") || /\s/.test(entry),
  );
  if (malformed.length > 0) {
    throw new Error(
      `MODEL_ALLOWLIST lists ${malformed.map((entry) => `\`${entry}\``).join(", ")}, which is not a model name. Write each model as the Models screen lists it, such as openai/gpt-4.1, or a remote Bot's model exactly as its answer gives it, such as gpt-4o, separated by commas.`,
    );
  }
  return { modelAllowlist: [...new Set(entries)] };
}

function commaSeparated(environment: Environment, name: string): string[] {
  return (optional(environment, name) ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Microsoft's three multi-tenant audiences, which name no directory.
 *
 * Anything else is a directory this deployment's administrators control, named by GUID or by a
 * verified domain. `organizations` matters as much as `common` here and is the one a hand-written
 * check forgets: Microsoft's own description is that it admits any work or school account in any
 * directory, so a domain allowlist is no more enforceable under it than under `common`.
 *
 * Compared folded, because these arrive from an environment variable and `Common` is the same
 * audience as `common` to Microsoft.
 */
const MULTI_TENANT_AUDIENCES = new Set([
  "common",
  "organizations",
  "consumers",
]);

export function namesNoDirectory(tenantId: string | undefined): boolean {
  return (
    tenantId !== undefined &&
    MULTI_TENANT_AUDIENCES.has(tenantId.trim().toLowerCase())
  );
}

/**
 * Escouade (#633, spec 17, question 17) : les adresses admises à la connexion
 * (`SIGNIN_ALLOWED_EMAILS`), pour une instance qui n'ouvre qu'à un service.
 *
 * Vide ou absente : aucune liste, et rien ne change. Posée, chaque refus ci-dessous arrive au
 * démarrage plutôt qu'à la connexion de quelqu'un, pour la raison que donne
 * `SIGNIN_ALLOWED_EMAIL_DOMAINS` plus haut. Les messages donnent le rang de l'entrée, jamais
 * l'adresse : le journal du serveur n'a pas à porter qui est admis.
 */
function signInAllowedEmails(
  environment: Environment,
  context: {
    allowedEmailDomains: readonly string[];
    tenantId: string | undefined;
  },
): string[] {
  const named = writtenEntries(environment, "SIGNIN_ALLOWED_EMAILS");
  if (named.length === 0) return [];

  /*
   * Une entrée qui n'est pas une adresse, un domaine écrit là par erreur par exemple, ne laisse
   * entrer personne et ne dit rien : refusée. Une adresse hors des domaines admis ne se
   * connecterait jamais, puisque les deux listes se cumulent : refusée aussi.
   *
   * Les deux contrôles jouent avant le retrait des doublons, pour que le rang soit celui de
   * l'entrée écrite. Après, `a@exemple.fr, A@exemple.fr, b@ailleurs.fr` ferait citer l'entrée 2
   * pour la 3.
   */
  const allowedEmails: string[] = [];
  named.forEach(({ entry, rank }) => {
    const address = normalizeEmailAddress(entry);
    if (!address) {
      throw new Error(
        `SIGNIN_ALLOWED_EMAILS entry ${rank} is not an email address. Write it as alice@example.com,bob@example.com; domains go in SIGNIN_ALLOWED_EMAIL_DOMAINS`,
      );
    }
    if (!emailDomainAllowed(address, context.allowedEmailDomains)) {
      throw new Error(
        `SIGNIN_ALLOWED_EMAILS entry ${rank} is at a domain SIGNIN_ALLOWED_EMAIL_DOMAINS does not admit, so it could never sign in. Add its domain, or remove the address`,
      );
    }
    if (!allowedEmails.includes(address)) allowedEmails.push(address);
  });

  /*
   * Sous un locataire qui ne nomme aucun annuaire, l'adresse comparée est celle que le locataire
   * de la personne écrit lui-même : n'importe qui peut en créer un et s'y donner l'adresse d'un
   * agent admis. La liste ne tiendrait pas, pour la raison donnée plus haut pour les domaines.
   */
  if (namesNoDirectory(context.tenantId)) {
    throw new Error(
      `SIGNIN_ALLOWED_EMAILS names addresses, but MICROSOFT_OAUTH_TENANT_ID is \`${context.tenantId}\`, which names no directory and admits accounts from any of them: the address the list is checked against is one the signing-in tenant writes for itself, so the list cannot hold. Set your directory GUID.`,
    );
  }

  /*
   * Un administrateur hors de la liste ne se connecterait plus, et rien d'autre ne donne le rôle :
   * l'instance resterait sans administrateur. La procédure de retrait le rappelle : retirer une
   * personne de la liste, c'est aussi la retirer de `INITIAL_ADMIN_EMAILS` si elle y est.
   */
  writtenEntries(environment, "INITIAL_ADMIN_EMAILS").forEach(
    ({ entry, rank }) => {
      const address = normalizeEmailAddress(entry);
      if (!address || !allowedEmails.includes(address)) {
        throw new Error(
          `INITIAL_ADMIN_EMAILS entry ${rank} is not in SIGNIN_ALLOWED_EMAILS, so that administrator could never sign in. Add the address to SIGNIN_ALLOWED_EMAILS, or remove it from INITIAL_ADMIN_EMAILS`,
        );
      }
    },
  );

  return allowedEmails;
}

/**
 * Escouade (#633) : les entrées non vides d'une liste à virgules, chacune avec son rang tel que
 * l'exploitant l'a écrit. Une entrée vide ne se garde pas, mais elle compte : dans `a,,b`, `b` est
 * l'entrée 3, celle qu'on trouve en comptant les virgules. `commaSeparated` les retire avant de
 * compter.
 */
function writtenEntries(
  environment: Environment,
  name: string,
): { entry: string; rank: number }[] {
  return (optional(environment, name) ?? "")
    .split(",")
    .map((value, index) => ({ entry: value.trim(), rank: index + 1 }))
    .filter(({ entry }) => entry !== "");
}

/**
 * Sign-in, if this deployment has an identity provider to sign people in with.
 *
 * Any one of the three turns authentication on. More than one is allowed and is the normal shape
 * for a company mid-migration, where some people are on Entra and some are still on Okta.
 *
 * Every combination that cannot work refuses at start-up rather than at somebody's first attempt to
 * sign in, which is the worst moment to discover it: a provider with half its credentials, a
 * provider with no session secret to mint against, or a session secret configured with no provider
 * to use it.
 */
function authConfig(
  environment: Environment,
  google: OAuthClient | undefined,
): AuthConfig | undefined {
  const microsoft = microsoftAuth(environment);
  const okta = oktaAuth(environment);
  const proconnect = proconnectAuth(environment);

  const secret = optional(environment, "BETTER_AUTH_SECRET");
  const baseUrl = url(environment, "BETTER_AUTH_URL");

  if (!google && !microsoft && !okta && !proconnect) {
    if (secret || baseUrl) {
      throw new Error(
        `BETTER_AUTH_SECRET ou BETTER_AUTH_URL est remplie dans .env, mais aucun fournisseur d'identité ne l'est. Pour ouvrir l'instance à des agents, remplissez PROCONNECT_CLIENT_ID, PROCONNECT_CLIENT_SECRET et PROCONNECT_DOMAIN (ou GOOGLE_OAUTH_*, MICROSOFT_OAUTH_*, OKTA_OAUTH_*). ${ESSAI_SEUL}`,
      );
    }
    return undefined;
  }
  if (!secret) {
    throw new Error(
      "BETTER_AUTH_SECRET manque : c'est le secret qui signe les sessions. Générez-le avec openssl rand -base64 32, écrivez-le dans .env, puis redémarrez.",
    );
  }
  if (secret.length < 32) {
    throw new Error(
      "BETTER_AUTH_SECRET est trop court : il faut 32 caractères au moins. Générez-le avec openssl rand -base64 32, écrivez-le dans .env, puis redémarrez.",
    );
  }
  if (!baseUrl) {
    throw new Error(
      "BETTER_AUTH_URL manque : c'est l'adresse du serveur où le fournisseur d'identité renvoie la personne. Écrivez-la dans .env (http://localhost:3001 pour un essai sur cette machine), puis redémarrez.",
    );
  }

  /*
   * Somebody has to be an administrator, and only this says who.
   *
   * The role is written from this list and there is no route anywhere that changes one, so a
   * deployment that configures sign-in without it admits everybody as a plain user, shows nobody
   * the admin screens, and offers no way to promote anyone. Refusing at start-up is the only cheap
   * moment to catch that; the expensive one is after the first person has signed in.
   */
  const initialAdminEmails = commaSeparated(
    environment,
    "INITIAL_ADMIN_EMAILS",
  );
  if (initialAdminEmails.length === 0) {
    throw new Error(
      "INITIAL_ADMIN_EMAILS manque : écrivez dans .env l'adresse d'au moins un administrateur, celle que rend le fournisseur d'identité, puis redémarrez. Rien d'autre ne donne ce rôle, et aucun écran ne permet de le donner ensuite.",
    );
  }

  /**
   * Who may sign in, as distinct from who is an administrator once they have.
   *
   * Normalised through the same function the matcher uses, so a rule cannot mean one thing when
   * written and another when matched.
   */
  const namedDomains = commaSeparated(
    environment,
    "SIGNIN_ALLOWED_EMAIL_DOMAINS",
  );
  const allowedEmailDomains = namedDomains
    .map(normalizeDomain)
    .filter((domain): domain is string => domain !== undefined);

  /*
   * A list that names nothing is not an empty list, and the difference is every sign-in.
   *
   * `commaSeparated` drops blank entries BEFORE this normalisation rather than after it, so `@`,
   * `.` and `@.` each survive it and then normalise to nothing. That leaves a non-empty list no
   * address can ever match, every visitor refused at the door, and nothing said at boot. The same
   * reasoning INITIAL_ADMIN_EMAILS gives three lines up applies: start-up is the cheap moment to
   * catch it, and somebody's sign-in is the expensive one.
   */
  if (namedDomains.length > 0 && allowedEmailDomains.length === 0) {
    throw new Error(
      "SIGNIN_ALLOWED_EMAIL_DOMAINS is set but names no domain, so every sign-in would be refused. Write it as example.com,example.co.uk",
    );
  }

  /*
   * A list this deployment cannot enforce is worse than no list.
   *
   * `common` is multi-tenant, and OpenBot never sets `requireEmailVerification` or reads
   * `users.emailVerified`, so the address a rule is applied to is one the signing-in tenant's own
   * administrator wrote. Anybody may create a tenant. So an allowlist under `common` refuses the
   * honest and admits the rest, while reading on the Boundaries page as though it were a control.
   *
   * Refused rather than warned BECAUSE the operator has said what they want: they named domains.
   * The warning below is for the deployment that has said nothing, where multi-tenant may well be
   * the intent.
   */
  if (allowedEmailDomains.length > 0 && namesNoDirectory(microsoft?.tenantId)) {
    throw new Error(
      `SIGNIN_ALLOWED_EMAIL_DOMAINS names domains, but MICROSOFT_OAUTH_TENANT_ID is \`${microsoft?.tenantId}\`, which names no directory and admits accounts from any of them: the address the list is checked against is one the signing-in tenant writes for itself, so the list cannot hold. Set your directory GUID.`,
    );
  }

  const allowedEmails = signInAllowedEmails(environment, {
    allowedEmailDomains,
    tenantId: microsoft?.tenantId,
  });

  /*
   * Nothing at all deciding who may sign in, on a deployment that is deployed. A warning rather
   * than a refusal, because a genuinely multi-tenant deployment is a real thing; arriving there by
   * setting nothing is the case worth naming.
   */
  if (
    isProduction(environment) &&
    allowedEmailDomains.length === 0 &&
    namesNoDirectory(microsoft?.tenantId)
  ) {
    console.warn(
      "MICROSOFT_OAUTH_TENANT_ID is unset, so it is `common` and any Microsoft account may sign in, including personal ones, and SIGNIN_ALLOWED_EMAIL_DOMAINS names no domain either. Set your directory GUID, or name the domains you admit.",
    );
  }

  return {
    baseUrl,
    secret,
    trustedOrigins: commaSeparated(environment, "TRUSTED_ORIGINS").length
      ? commaSeparated(environment, "TRUSTED_ORIGINS")
      : /*
         * All three spellings of the same place, because this is an allowlist of what a browser
         * sends and not an address anything dials. `localhost` alone refused a browser pointed at
         * `127.0.0.1:3010`, which is the address the rest of this deployment hands out.
         */
        ["http://127.0.0.1:3010", "http://[::1]:3010", "http://localhost:3010"],
    initialAdminEmails,
    allowedEmailDomains,
    allowedEmails,
    ...(google ? { google } : {}),
    ...(microsoft ? { microsoft } : {}),
    ...(okta ? { okta } : {}),
    ...(proconnect
      ? {
          proconnect: {
            ...proconnect,
            postLogoutRedirectUri: `${appUrlFrom(environment, baseUrl) ?? baseUrl}/sign`,
          },
        }
      : {}),
  };
}

/**
 * Entra ID, and which directory it admits.
 *
 * `common` by default, matching Microsoft's own default, and said out loud in `.env.example` because
 * it admits personal Microsoft accounts as well as work ones. A company that means "our staff"
 * wants its directory GUID here.
 */
function microsoftAuth(
  environment: Environment,
): MicrosoftAuthConfig | undefined {
  const client = oauthClient(environment, "MICROSOFT");
  if (!client) return undefined;
  return {
    ...client,
    tenantId: optional(environment, "MICROSOFT_OAUTH_TENANT_ID") ?? "common",
    apiScope:
      optional(environment, "MICROSOFT_OAUTH_API_SCOPE") ??
      `api://${client.clientId}/.default`,
    allowedClients: allowedEntraClients(environment),
  };
}

/** An application (client) id as Entra writes it in a token's `azp`: a GUID. */
const ENTRA_CLIENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The apps whose tokens OpenBot takes, from MICROSOFT_OAUTH_ALLOWED_CLIENTS.
 *
 * Refused at start-up when an entry is not a client id, because the likely mistake is pasting the
 * app's `api://` URI or its name, which no token's `azp` will ever equal: every app would then be
 * refused at the door with nothing said about why.
 */
function allowedEntraClients(environment: Environment): string[] {
  const named = commaSeparated(environment, "MICROSOFT_OAUTH_ALLOWED_CLIENTS");
  const wrong = named.find(
    (client) => !ENTRA_CLIENT_ID.test(client.toLowerCase()),
  );
  if (wrong !== undefined) {
    throw new Error(
      `MICROSOFT_OAUTH_ALLOWED_CLIENTS names \`${wrong}\`, which is not an application (client) id. Give each app's client id, a GUID from its app registration, separated by commas.`,
    );
  }
  return named.map((client) => client.toLowerCase());
}

/**
 * Okta, which is an OIDC provider rather than a named one.
 *
 * The issuer is what makes it a particular Okta rather than Okta in general, so it is required
 * alongside the credentials rather than defaulted to anything.
 */
function oktaAuth(
  environment: Environment,
): (OAuthClient & { issuer: string }) | undefined {
  const client = oauthClient(environment, "OKTA");
  const issuer = url(environment, "OKTA_OAUTH_ISSUER");
  if (!client) {
    if (issuer) {
      throw new Error(
        "OKTA_OAUTH_ISSUER is set but OKTA_OAUTH_CLIENT_ID and OKTA_OAUTH_CLIENT_SECRET are not",
      );
    }
    return undefined;
  }
  if (!issuer) {
    throw new Error(
      "Okta sign-in requires OKTA_OAUTH_ISSUER, such as https://example.okta.com/oauth2/default",
    );
  }
  return { ...client, issuer };
}

/**
 * Où l'application est servie, sans barre finale : voir `DeploymentConfig.appUrl`. Une seule règle,
 * lue aussi par ProConnect pour l'adresse de retour après la déconnexion.
 */
function appUrlFrom(
  environment: Environment,
  apiUrl: string | undefined,
): string | undefined {
  return (
    optional(environment, "OPENBOT_APP_URL") ??
    commaSeparated(environment, "TRUSTED_ORIGINS")[0] ??
    optional(environment, "OPENBOT_PUBLIC_URL") ??
    apiUrl
  )?.replace(/\/+$/, "");
}

/**
 * ProConnect, le fédérateur d'identité des agents publics (DINUM).
 *
 * `PROCONNECT_DOMAIN` désigne l'environnement : fca.integ01.dev-agentconnect.fr (intégration,
 * Internet), fca.integ02.agentconnect.rie.gouv.fr (intégration, RIE), auth.agentconnect.gouv.fr
 * (production, Internet), auth.agentconnect.rie.gouv.fr (production, RIE). Pas de valeur par
 * défaut : se tromper d'environnement doit se voir au démarrage, pas à la première connexion.
 */
const PROCONNECT_DEFAULT_SCOPES = [
  "openid",
  "email",
  "given_name",
  "usual_name",
  "uid",
  "siret",
  "idp_id",
];

function proconnectAuth(
  environment: Environment,
): Omit<ProConnectAuthConfig, "postLogoutRedirectUri"> | undefined {
  const clientId = optional(environment, "PROCONNECT_CLIENT_ID");
  const clientSecret = optional(environment, "PROCONNECT_CLIENT_SECRET");
  const rawDomain = optional(environment, "PROCONNECT_DOMAIN");
  if (!clientId && !clientSecret) {
    if (rawDomain) {
      throw new Error(
        `PROCONNECT_DOMAIN est remplie dans .env, mais PROCONNECT_CLIENT_ID et PROCONNECT_CLIENT_SECRET sont vides. Pour ouvrir l'instance à des agents, remplissez-les avec les identifiants de votre application ProConnect. ${ESSAI_SEUL}`,
      );
    }
    return undefined;
  }
  if (!clientId || !clientSecret) {
    throw new Error(
      "PROCONNECT_CLIENT_ID et PROCONNECT_CLIENT_SECRET vont ensemble : l'une des deux est vide dans .env. Remplissez-la avec les identifiants de votre application ProConnect, puis redémarrez.",
    );
  }
  if (!rawDomain) {
    throw new Error(
      "PROCONNECT_DOMAIN manque. Écrivez dans .env le domaine de ProConnect, par exemple fca.integ01.dev-agentconnect.fr (intégration) ou auth.agentconnect.gouv.fr (production), puis redémarrez.",
    );
  }
  const domain = rawDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!/^[a-z0-9.-]+$/i.test(domain)) {
    throw new Error(
      `PROCONNECT_DOMAIN n'est pas un nom d'hôte : \`${rawDomain}\`. Écrivez le domaine seul, par exemple auth.agentconnect.gouv.fr.`,
    );
  }
  const named = commaSeparated(environment, "PROCONNECT_SCOPES");
  const scopes = named.length > 0 ? named : PROCONNECT_DEFAULT_SCOPES;
  if (!scopes.includes("openid") || !scopes.includes("email")) {
    throw new Error(
      `PROCONNECT_SCOPES must include openid and email: ${DEFAULT_PRODUCT_NAME} identifies people by their email`,
    );
  }
  const acrValues = optional(environment, "PROCONNECT_ACR_VALUES");
  return {
    clientId,
    clientSecret,
    domain,
    scopes,
    ...(acrValues ? { acrValues } : {}),
  };
}

/**
 * Où vivent les conversations, ou refus de démarrer.
 *
 * Une seule réponse : le runner persistant sur la base du déploiement (`THREAD_STORE=postgres`, ou
 * rien). `THREAD_STORE=intelligence` est refusé : le mode CopilotKit Intelligence est retiré
 * d'Escouade, et un déploiement qui le demande encore doit l'apprendre au démarrage plutôt que
 * tourner sur un autre stockage sans le savoir. Les anciennes variables `INTELLIGENCE_*` et
 * `CPK_INTELLIGENCE_*` ne sont plus lues ; `intelligenceLeftovers` les nomme pour l'avertissement
 * du démarrage.
 */
function runtimeCapabilities(environment: Environment): RuntimeCapabilities {
  const store = optional(environment, "THREAD_STORE");
  if (store === "intelligence") {
    throw new Error(
      `THREAD_STORE=intelligence n'existe plus : ${DEFAULT_PRODUCT_NAME} garde les conversations dans Postgres, et seulement là. Retirez THREAD_STORE ou mettez « postgres ».`,
    );
  }
  if (store !== undefined && store !== "postgres") {
    throw new Error("THREAD_STORE n'accepte que « postgres ».");
  }
  return { mode: "postgres", durableHistory: true };
}

/** Les variables d'un déploiement CopilotKit Intelligence, que le serveur ne lit plus (#31). */
const INTELLIGENCE_VARIABLE =
  /^(INTELLIGENCE_|CPK_INTELLIGENCE_|OPENBOT_LEARNING_)|^COPILOTKIT_LICENSE_TOKEN$/;

/**
 * Les variables d'un ancien déploiement Intelligence encore posées, par leur nom seul, pour
 * l'avertissement du démarrage (`index.ts`).
 *
 * Avant le retrait, un déploiement qui posait `INTELLIGENCE_API_URL`, `INTELLIGENCE_GATEWAY_WS_URL`
 * et `CPK_INTELLIGENCE_API_KEY` sans `THREAD_STORE` tournait sur Intelligence. Il démarre
 * maintenant sur Postgres, où ses anciennes conversations ne sont pas : le serveur le dit plutôt
 * que de laisser croire à un historique perdu. Seuls les noms sont rendus : une valeur n'est
 * regardée que pour écarter une variable vide, qui compte comme absente, et aucune ne change la
 * configuration.
 */
export function intelligenceLeftovers(environment: Environment): string[] {
  return Object.keys(environment)
    .filter(
      (name) => INTELLIGENCE_VARIABLE.test(name) && optional(environment, name),
    )
    .sort();
}

/**
 * Whether a Bot may reach addresses inside this deployment's own network.
 *
 * Off unless asked for, and the asking is only allowed on a laptop. The switch exists so that a
 * local deployment can browse the services running beside it; what it turns off is not one rule but
 * the whole private-address floor, in navigation and in the endpoint a Bot may be registered
 * against, so with it on a signed-in person can point a Bot at a link-local address.
 *
 * Refused in production for the reason the example encryption key is: the way a deployment ends up
 * with it is not forgetting to set something, it is copying `.env.example`, which shipped it on. The
 * cloud metadata addresses are refused underneath this either way — see `computer/target.ts` — but
 * that floor is the last one, not the only one worth keeping.
 */
/**
 * The private addresses this deployment will let an agent be registered at.
 *
 * A comma-separated list of hosts, each optionally with a port: `agents.internal`,
 * `10.0.0.42:9000`. Matching is exact, so a name with a port pins that port and a name without one
 * covers any port on that host. No suffixes and no wildcards, because a pattern that widens by
 * accident is the usual way a host check fails, and naming three addresses is not onerous.
 *
 * A scheme or a path is a mistake worth catching here rather than at the first registration that
 * silently never matches, so both are refused with the offending entry named.
 */
function agentEndpointAllowedHosts(
  environment: NodeJS.ProcessEnv,
): ReadonlySet<string> {
  const named = commaSeparated(environment, "AGENT_ENDPOINT_ALLOWED_HOSTS");
  const hosts = new Set<string>();
  for (const entry of named) {
    const host = entry.trim().toLowerCase();
    if (!host) continue;
    if (host.includes("/") || host.includes("://")) {
      throw new Error(
        `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must be a host, optionally with a port, and not a URL.`,
      );
    }
    if (host.includes("*")) {
      throw new Error(
        `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must name one host. Patterns are not accepted: list each address instead.`,
      );
    }
    hosts.add(normalizeAllowedHost(entry, host));
  }
  return hosts;
}

/**
 * `OPENBOT_THIS_MACHINE_HOST`, as one host name. See {@link DeploymentConfig.thisMachineHost}.
 *
 * A scheme, port or path is refused at boot, naming the value, rather than producing addresses that
 * silently never connect.
 */
function thisMachineHost(environment: NodeJS.ProcessEnv): {
  thisMachineHost?: string;
} {
  const host = optional(environment, "OPENBOT_THIS_MACHINE_HOST")
    ?.trim()
    .toLowerCase();
  if (!host) return {};
  if (!/^[a-z0-9.-]+$/.test(host)) {
    throw new Error(
      `OPENBOT_THIS_MACHINE_HOST "${host}" must be a host name, without a scheme, port or path.`,
    );
  }
  return { thisMachineHost: host };
}

/**
 * An IPv6 entry, spelled the way the endpoint check will see it.
 *
 * `namedAsAllowed` compares against `URL.hostname`, which the parser canonicalises: compressed,
 * lower-case, in brackets. An entry kept as written matched only when the operator happened to
 * write it that way, so `[0:0:0:0:0:0:0:1]:8443` was a line that silently never matched, which is
 * the failure the URL and wildcard refusals above exist to prevent. Stripping the brackets instead
 * folded two different names into one: `[::1]:8443`, an address and a port, and `[::1:8443]`, an
 * address, both became `::1:8443`, so naming either admitted the other.
 *
 * The address goes through the URL parser rather than a hand-written normaliser, so the spelling
 * here is the parser's own and cannot drift from it. The port is kept as written, since the parser
 * drops a scheme's default port and an operator who wrote `:80` meant that port. A bracketed entry
 * the parser refuses is not an address, and is refused the way a URL is: at boot, naming the entry.
 */
function normalizeAllowedHost(entry: string, host: string): string {
  if (!host.startsWith("[")) return host;
  const close = host.indexOf("]");
  const address = close === -1 ? host : host.slice(0, close + 1);
  const port = close === -1 ? "" : host.slice(close + 1);
  const refusal = () =>
    new Error(
      `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must be a host, optionally with a port, and not a URL.`,
    );
  if (port && !/^:\d{1,5}$/.test(port)) throw refusal();
  let hostname: string;
  try {
    hostname = new URL(`http://${address}`).hostname;
  } catch {
    throw refusal();
  }
  return `${hostname}${port}`;
}

function privateHostsAllowed(environment: Environment): boolean {
  if (optional(environment, "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS") !== "true") {
    return false;
  }

  // Through `isProduction`, so the comparison trims. Read raw, `NODE_ENV="production "` out of an
  // env file would slip past a gate that the switch beside it, which does trim, would still trip.
  if (isProduction(environment)) {
    throw new Error(
      "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true is for local development only: it lets a Bot reach this deployment's own network. Remove it from this deployment's environment.",
    );
  }
  console.warn(
    "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true lets a Bot reach this machine's own services. Fine locally, and for local development only. Remove it before deploying.",
  );

  return true;
}

function browserConfig(
  environment: Environment,
): Pick<DeploymentConfig, "browser"> {
  const address = url(environment, BROWSER_URL_ENV);
  if (!address) return {};
  const token = optional(environment, "COMPUTER_TOKEN");
  return { browser: { url: address, ...(token ? { token } : {}) } };
}

/**
 * Escouade (#303) : les variables des ordinateurs en `Sandbox`, retirés avec le reste du mode
 * Kubernetes (#105). Des noms exacts, pas un préfixe : `COMPUTER_SANDBOX=on`, le bac à sable de
 * Chromium, reste une variable des ordinateurs, et l'image tout-en-un la passe aussi au serveur.
 */
const SANDBOX_COMPUTER_VARIABLES = [
  "COMPUTER_SANDBOX_NAMESPACE",
  "COMPUTER_SANDBOX_IDLE_AFTER",
  "COMPUTER_SANDBOX_TEMPLATE_FILE",
] as const;

/**
 * Refus de démarrer d'un déploiement qui demande encore des ordinateurs en `Sandbox`.
 *
 * Ignorer la variable ferait démarrer ce déploiement sans ordinateur, ou sur l'ordinateur partagé
 * d'un `AGENT_COMPUTER_URL` resté dans l'environnement, sans que personne le sache : la phrase dit
 * ce qui est retiré et quoi poser à la place. `COMPUTER_PROVIDER` n'a jamais été lu par le serveur ;
 * sa valeur `sandbox` est refusée quand même, parce que c'est le nom que l'ancien message d'erreur
 * du mode donnait. Quelle que soit la casse (#321) : `Sandbox` passait sans rien dire. La phrase
 * reprend la valeur telle qu'elle est écrite, pour que l'administrateur retrouve sa ligne.
 */
function refuseSandboxComputers(environment: Environment): void {
  const provider = optional(environment, "COMPUTER_PROVIDER");
  const named = [
    ...(provider?.toLowerCase() === "sandbox"
      ? [`COMPUTER_PROVIDER=${provider}`]
      : []),
    ...SANDBOX_COMPUTER_VARIABLES.filter((name) => optional(environment, name)),
  ];
  if (named.length === 0) return;
  throw new Error(
    `Les ordinateurs en Sandbox sont retirés ${elide("de", DEFAULT_PRODUCT_NAME)}, qui se déploie en un conteneur, avec un seul serveur. Retirez ${named.join(", ")}, puis donnez un ordinateur aux collègues IA par COMPUTER_SUPERVISOR_URL (un par personne) ou AGENT_COMPUTER_URL (un pour tous).`,
  );
}

function computerConfig(environment: Environment): ComputerConfig | undefined {
  // Avant le retour sans ordinateur : un namespace posé seul démarrerait sinon sans rien dire.
  refuseSandboxComputers(environment);
  const supervisorAddress = optional(environment, "COMPUTER_SUPERVISOR_URL");
  const sharedAddress = optional(environment, "AGENT_COMPUTER_URL");
  if (!supervisorAddress && !sharedAddress) {
    return undefined;
  }

  /*
   * The secret the computers require. Without it every call to a computer is refused, and that is the
   * intended failure: `agent-computer` drives a browser holding real logins and must not answer
   * unauthenticated callers that can reach its port.
   */
  const computerToken = optional(environment, "COMPUTER_TOKEN");

  const allowPrivateHosts = privateHostsAllowed(environment);
  const policy = actionPolicy(environment);

  const supervisorUrl = url(environment, "COMPUTER_SUPERVISOR_URL");
  if (supervisorUrl) {
    const supervisorToken = optional(environment, "SUPERVISOR_TOKEN");
    return {
      provider: "docker",
      baseUrl: supervisorUrl,
      allowPrivateHosts,
      ...(supervisorToken ? { supervisorToken } : {}),
      ...(computerToken ? { token: computerToken } : {}),
      ...(policy ? { policy } : {}),
    };
  }

  const baseUrl = url(environment, "AGENT_COMPUTER_URL");
  if (!baseUrl) {
    return undefined;
  }

  return {
    provider: "shared",
    baseUrl,
    allowPrivateHosts,
    ...(computerToken ? { token: computerToken } : {}),
    ...(policy ? { policy } : {}),
  };
}

/**
 * The action policy, as JSON in one variable.
 *
 * Refuses to start on malformed JSON or a policy of the wrong shape, rather than falling back to the
 * default. An operator who wrote a rule and mistyped it would otherwise get a running deployment that
 * silently permits what they had just tried to forbid, and no indication that anything was wrong.
 * Configuration the product cannot honour belongs at the boot boundary; see the note at the top.
 */
function actionPolicy(environment: Environment): ActionPolicy | undefined {
  const raw = optional(environment, "AGENT_COMPUTER_POLICY");
  if (!raw) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("AGENT_COMPUTER_POLICY must be valid JSON");
  }

  const result = parseActionPolicy(parsed);
  if (!result.ok) {
    throw new Error(`AGENT_COMPUTER_POLICY is invalid: ${result.error}`);
  }
  return result.policy;
}

/**
 * How long silence on a Bot's stream is allowed to last.
 *
 * Refuses to start on anything that is not a whole number of milliseconds, rather than falling back
 * to the default. Same reasoning as the action policy above it: an operator who meant to write a
 * two-minute timeout and typed something else would otherwise get a running deployment with a
 * silently different boundary, and no indication that anything was wrong.
 *
 * Zero is a legitimate value and means off. It is not the same as a malformed one.
 */
function accessibilityEnabled(environment: Environment): boolean {
  const off = optional(environment, "OPENBOT_ACCESSIBILITY_DISABLED");
  return off !== "true" && off !== "1";
}

/**
 * Whether a Bot may draw an interface it composes itself (A2UI, DeploymentConfig.generativeUi).
 *
 * Escouade : fermé par défaut. Seule la valeur `true`, écrite par l'exploitant, ouvre ; toute autre
 * valeur (`off`, `FALSE`, une faute de frappe) laisse fermé, comme OPENBOT_EXPO_PUSH, et
 * `sovereign-defaults.ts` écrit `false` quand rien n'est écrit. OpenBot faisait l'inverse : ouvert
 * par défaut, fermé seulement par `false` ou `0`.
 *
 * The answer has to reach the browser as well as the runtime, which is why it ends up on
 * /api/capabilities rather than staying server-side. Enabling only the runtime half would leave the
 * browser never offering the tool; enabling only the browser half would have a Bot generate a whole
 * interface that nothing renders. See DeploymentConfig.generativeUi.
 */
function generativeUiEnabled(environment: Environment): boolean {
  /*
   * Escouade (#490) : cet interrupteur n'ouvre plus que les interfaces A2UI, qui ne chargent
   * d'elles-mêmes aucune adresse écrite par le modèle. Le HTML généré, qui charge ce qu'il demande
   * (CDN public compris), a le sien : `generativeHtmlEnabled`.
   */
  return optional(environment, "OPENBOT_GENERATIVE_UI") === "true";
}

/**
 * Escouade (#490) : l'interface écrite en HTML par le modèle, séparée de l'interrupteur des
 * interfaces A2UI pour ne pas s'ouvrir avec lui (DeploymentConfig.generativeHtml).
 *
 * Deux `true` écrits par l'exploitant : OPENBOT_GENERATIVE_UI_HTML, et OPENBOT_GENERATIVE_UI, dont
 * elle reste une sorte. Toute autre valeur la laisse fermée, comme pour OPENBOT_GENERATIVE_UI ;
 * `sovereign-defaults.ts` écrit `false` quand rien n'est écrit.
 */
function generativeHtmlEnabled(environment: Environment): boolean {
  return (
    generativeUiEnabled(environment) &&
    optional(environment, "OPENBOT_GENERATIVE_UI_HTML") === "true"
  );
}

/**
 * Escouade (#1041) : les composants du banc d'essai dans les conversations
 * (DeploymentConfig.sandboxedComponents). Un `true` écrit par l'exploitant, et rien d'autre : toute
 * autre valeur les laisse fermés ; `sovereign-defaults.ts` écrit `false` quand rien n'est écrit.
 * Indépendant des interfaces générées : ce sont des composants que l'instance détient, pas une
 * interface que le modèle compose.
 */
function sandboxedComponentsEnabled(environment: Environment): boolean {
  return optional(environment, "OPENBOT_SANDBOXED_COMPONENTS") === "true";
}

/**
 * Escouade (#110) : la dictée du navigateur, sans fournisseur de transcription.
 *
 * Sans variable, ouverte : c'est le comportement de l'amont, que garde un `loadConfig` appelé seul.
 * Le serveur d'Escouade ne la voit jamais absente : `sovereign-defaults.ts`, chargé avant lui, écrit
 * `false` quand rien n'est écrit. Seules `true` et `false` sont admises. Toute autre valeur refuse
 * le démarrage : une faute de frappe (`off`, `FALSE`) ne doit ni rouvrir la dictée sous le profil
 * souverain, ni la couper sans le dire.
 */
function browserDictationEnabled(environment: Environment): boolean {
  const value = optional(environment, "OPENBOT_BROWSER_DICTATION");
  if (value === undefined || value === "true") return true;
  if (value === "false") return false;
  throw new Error(
    "OPENBOT_BROWSER_DICTATION must be true or false. Write false to keep dictation through the browser's speech recognition closed, or true to allow it on the person's own device.",
  );
}

/**
 * Escouade (#132) : « Vigilance renforcée » par défaut, pour qui n'a encore rien choisi.
 *
 * `true` ou `1` l'active, `false` ou `0` la désactive ; absente ou vide, désactivée, comme avant la
 * variable. Toute autre valeur refuse le démarrage (spec 03, §1) : une faute de frappe ne doit ni
 * faire demander toute une administration, ni la laisser sans validation sans le dire.
 */
function askBeforeChangesDefault(environment: Environment): boolean {
  const value = optional(environment, "OPENBOT_ASK_BEFORE_CHANGES_DEFAULT");
  if (value === undefined || value === "false" || value === "0") return false;
  if (value === "true" || value === "1") return true;
  throw new Error(
    `La valeur “${value}” de OPENBOT_ASK_BEFORE_CHANGES_DEFAULT n'est pas reconnue : les valeurs admises sont true, 1, false et 0.`,
  );
}

/**
 * How long the audit trail is kept.
 *
 * Refused rather than coerced, like everything else here. "We accepted your retention policy but not
 * the one you wrote" is a bad answer about a control an auditor will ask to see, and a typo that
 * silently became 0 would delete the trail rather than keep it.
 */
function auditRetentionDays(environment: Environment): number | undefined {
  const raw = optional(environment, "AUDIT_RETENTION_DAYS");
  if (!raw) return undefined;

  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(
      "AUDIT_RETENTION_DAYS must be a whole number of days, at least 1. Leave it unset to keep the audit trail forever.",
    );
  }
  return days;
}

function modelTimeoutMs(
  environment: Environment,
  name:
    | "MODEL_STALL_TIMEOUT_MS"
    | "MODEL_TURN_TIMEOUT_MS"
    | "CONSULTATION_TURN_TIMEOUT_MS",
  fallback: number,
): number {
  const raw = optional(environment, name);
  if (!raw) return fallback;
  const ms = Number(raw);
  // Au-delà, setTimeout ramène la durée à une milliseconde.
  if (!Number.isInteger(ms) || ms < 0 || ms > 2_147_483_647)
    throw new Error(
      `${name} must be a whole number of milliseconds between 0 and 2147483647`,
    );
  return ms;
}

function agentStallTimeoutMs(environment: Environment): number {
  const raw = optional(environment, "AGENT_STALL_TIMEOUT_MS");
  if (!raw) {
    return 0;
  }

  const milliseconds = Number(raw);
  if (!Number.isInteger(milliseconds) || milliseconds < 0) {
    throw new Error(
      "AGENT_STALL_TIMEOUT_MS must be a whole number of milliseconds, or 0 to switch the watchdog off",
    );
  }
  return milliseconds;
}

/** Where the API listens when nothing says otherwise: what `.env.example` and the image ship. */
const DEFAULT_PORT = 3001;

/**
 * The port the API listens on, from either of its two names.
 *
 * `PORT` and `SERVER_PORT` name one number: either moves the server, and two that disagree are
 * refused at boot rather than half-applied. Read through `optional` like every other setting here,
 * and that is the point. An unset variable declared in a compose file, or left as `PORT=` in a
 * `.env`, arrives as an empty string rather than as absent, so `process.env.PORT ??
 * process.env.SERVER_PORT` never fell through to the second name, and `Number.parseInt("")` is
 * `NaN`. Given `NaN`, `Bun.serve` binds an ephemeral port: the server came up somewhere nobody had
 * asked for, `SERVER_PORT` ignored, and the script polling it reported a server that never
 * started — the failure #312 set out to remove, back through the other name.
 *
 * A value that is not a whole port number is refused for the reason the caps above are: `30o1`
 * used to start the server on port 30, and a typo has to fail where somebody is looking.
 */
function serverPort(environment: Environment): number {
  const read = (name: string): number | undefined => {
    const raw = optional(environment, name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new Error(`${name} must be a whole number between 1 and 65535`);
    }
    return value;
  };
  const port = read("PORT");
  const serverPort = read("SERVER_PORT");
  if (port !== undefined && serverPort !== undefined && port !== serverPort) {
    throw new Error(
      `PORT (${port}) and SERVER_PORT (${serverPort}) disagree: set one or set both to the same value`,
    );
  }
  return port ?? serverPort ?? DEFAULT_PORT;
}

/**
 * Escouade (#496) : qui fait se connecter les personnes. Les fournisseurs d'identité de cette instance
 * (`auth`), et l'autorité d'organisation (`OPENBOT_ORGANIZATION_AUTH_URL`), qui confie la connexion au
 * serveur de l'organisation. Chacun refuse ici ce qu'il refuse au démarrage. Lu par
 * {@link loadConfig} et par {@link modeUnePersonne}, de la même façon.
 */
function identityFrom(environment: Environment): {
  google: OAuthClient | undefined;
  auth: AuthConfig | undefined;
  organizationAuthUrl: string | undefined;
} {
  const google = oauthClient(environment, "GOOGLE");
  const auth = authConfig(environment, google);
  const organizationAuthValue = optional(
    environment,
    "OPENBOT_ORGANIZATION_AUTH_URL",
  );
  const organizationAuthUrl = organizationAuthValue
    ? organizationAuthority(organizationAuthValue)
    : undefined;
  return { google, auth, organizationAuthUrl };
}

/**
 * Escouade (#496) : la règle « une personne seule, sans connexion » (`config.singleUser`). Plusieurs
 * personnes peuvent se connecter dès qu'une autorité d'organisation ou un fournisseur d'identité est
 * configuré.
 *
 * The authority short-circuits this, and that ordering is load-bearing: a white-label deployment
 * naming an external authority lets it win, and `singleUserAllowed` is never reached and so cannot
 * refuse a combination that already resolves.
 */
function singleUserFrom(
  environment: Environment,
  identity: Pick<
    ReturnType<typeof identityFrom>,
    "auth" | "organizationAuthUrl"
  >,
): boolean {
  return (
    !identity.organizationAuthUrl &&
    singleUserAllowed(
      environment,
      configuredAuthProviders(identity.auth).length > 0,
    )
  );
}

/**
 * Escouade (#496) : ce que {@link loadConfig} décide pour `singleUser`, sans lire le reste de la
 * configuration : la même lecture de l'identité, la même règle. L'image tout-en-un la lit avant de
 * démarrer l'ordinateur, pour savoir si elle sépare les dossiers des collègues IA
 * (`server/scripts/mode-une-personne.ts`, `docker/s6/scripts/separate-workspaces.sh`).
 *
 * Lève quand le serveur refuserait de démarrer pour son identité : un fournisseur à moitié configuré,
 * une autorité d'organisation illisible, aucune connexion sans `OPENBOT_SINGLE_USER=true`, une
 * personne seule sur une adresse publique. Qui ne peut pas lire la décision compte plusieurs
 * personnes.
 */
export function modeUnePersonne(
  environment: Environment = process.env,
): boolean {
  return singleUserFrom(environment, identityFrom(environment));
}

export function loadConfig(
  environment: Environment = process.env,
): DeploymentConfig {
  const { google, auth, organizationAuthUrl } = identityFrom(environment);
  /*
   * Escouade (#633) : une liste d'adresses que cette instance ne lit pas ne tiendrait rien en
   * paraissant tenir : refusée. Lue sur la variable elle-même, pas sur `auth`, qui n'existe pas sans
   * fournisseur local : c'est la forme ordinaire du mode organisation, et celle du mode à une
   * personne.
   * - En mode organisation, c'est le serveur de connexion de l'organisation qui admet les personnes,
   *   avec ou sans fournisseur local.
   * - Sans fournisseur d'identité ici, personne ne se connecte à cette instance.
   */
  if (commaSeparated(environment, "SIGNIN_ALLOWED_EMAILS").length > 0) {
    if (organizationAuthUrl) {
      throw new Error(
        "SIGNIN_ALLOWED_EMAILS is set, but OPENBOT_ORGANIZATION_AUTH_URL hands sign-in to the organization's server, which this list does not reach. Set the list on that server, or remove it here",
      );
    }
    if (!auth) {
      throw new Error(
        "SIGNIN_ALLOWED_EMAILS is set, but no identity provider is, so nobody signs in here and the list holds nothing. Configure a provider, or remove the list",
      );
    }
  }
  const managedAgent = managedAgentConfig(environment);
  const githubApp = githubAppConfig(environment);
  const publicUrl = (
    optional(environment, "OPENBOT_PUBLIC_URL") ?? auth?.baseUrl
  )?.replace(/\/+$/, "");
  // GitHub sends people back to this address after they approve. Without it linking is silently
  // switched off, so say so at start-up instead.
  if (githubApp && !publicUrl) {
    throw new Error(
      "GITHUB_APP_CLIENT_ID needs OPENBOT_PUBLIC_URL (or BETTER_AUTH_URL) so GitHub can send people back to this server.",
    );
  }
  /*
   * Escouade : une adresse de SearXNG posée mais inutilisable laisserait la recherche fermée sans le
   * dire. Refusée au démarrage, comme VOICE_BASE_URL ; absente ou vide, elle ferme la recherche.
   */
  const searxngProblem = searxngAddressProblem(environment);
  if (searxngProblem) {
    throw new Error(
      `${searxngProblem} Write the internal address of this deployment's SearXNG, such as http://searxng:8080, or leave it empty to keep web search closed.`,
    );
  }
  /*
   * Escouade (#1785) : `PISTE_ENVIRONMENT` choisit les adresses de Légifrance. Une valeur mal écrite
   * arrête le démarrage plutôt que d'appeler la production.
   */
  const pisteProblem = environnementPisteProbleme(environment);
  if (pisteProblem) throw new Error(pisteProblem);
  /*
   * Escouade (#175) : une clé de modèle posée par variable sans l'adresse de son fournisseur refuse
   * le démarrage. Sans adresse, la bibliothèque prenait celle d'OpenAI ou d'Anthropic, et une clé
   * Albert y partait avec les conversations. Sans clé ni adresse, le serveur démarre, et aucun
   * appel au modèle ne part.
   */
  const modelKeyRefusal = modelKeyWithoutAddress(environment);
  if (modelKeyRefusal) throw new Error(modelKeyRefusal);
  // Escouade (#486) : une adresse d'Anthropic ou de Google écrite sans hôte refuse aussi le
  // démarrage, clé ou pas clé : les harnais la reçoivent telle quelle.
  const malformedAddress = malformedModelAddress(environment);
  if (malformedAddress) throw new Error(malformedAddress);
  const workerSharedSecret = optional(environment, "WORKER_SHARED_SECRET");
  const deploymentKey = keyEncryptionKey(environment);
  const webBotAuth = webBotAuthFromEnv(environment, {
    publicUrl,
    keyEncryptionKey: deploymentKey,
  });
  const appUrl = appUrlFrom(environment, auth?.baseUrl);

  const edition = parseEdition(optional(environment, "OPENBOT_EDITION"));

  // Built first and checked after, so every refusal the team edition gives keeps its order.
  const loaded = {
    port: serverPort(environment),
    transcription: transcriptionConfig(environment),
    ocr: ocrConfig(environment),
    voice: voiceConfig(environment),
    databaseUrl: required(environment, "DATABASE_URL"),
    keyEncryptionKey: deploymentKey,
    ...(webBotAuth ? { webBotAuth } : {}),
    ...(managedAgent ? { managedAgent } : {}),
    ...(githubApp ? { githubApp } : {}),
    agentEndpointAllowedHosts: agentEndpointAllowedHosts(environment),
    ...thisMachineHost(environment),
    deploymentId: optional(environment, "DEPLOYMENT_ID"),
    ...(optional(environment, "OPENBOT_BUILD_VERSION")
      ? { version: optional(environment, "OPENBOT_BUILD_VERSION") as string }
      : {}),
    composioApiKey: optional(environment, "COMPOSIO_API_KEY"),
    arcadeApiKey: optional(environment, "ARCADE_API_KEY"),
    brokerProvider: brokerProvider(environment),
    publicUrl,
    appUrl,
    tenantPackageDirectory:
      optional(environment, "TENANT_PACKAGE_DIR") ??
      "../examples/service-public",
    runtime: runtimeCapabilities(environment),
    recorder: { extraExtensionIds: recorderExtraExtensionIds(environment) },
    ...modelAllowlistFromEnvironment(environment),
    memoryDefaults: {
      sources: memorySourceDefaults(environment),
      // Off unless asked for: a Bot offers a check-in in the conversation instead (`offer_check_in`).
      research: ["true", "1"].includes(
        optional(environment, "OPENBOT_PROACTIVE_DEFAULTS") ?? "",
      ),
    },
    memoireRappelParSens: lireReglagesRappelParSens(environment),
    agentStallTimeoutMs: agentStallTimeoutMs(environment),
    modelStallTimeoutMs: modelTimeoutMs(
      environment,
      "MODEL_STALL_TIMEOUT_MS",
      60_000,
    ),
    modelTurnTimeoutMs: modelTimeoutMs(environment, "MODEL_TURN_TIMEOUT_MS", 0),
    consultationTurnTimeoutMs: modelTimeoutMs(
      environment,
      "CONSULTATION_TURN_TIMEOUT_MS",
      0,
    ),
    auditRetentionDays: auditRetentionDays(environment),
    oauth: { google },
    auth,
    ...(organizationAuthUrl ? { organizationAuthUrl } : {}),
    // Escouade (#496) : la règle que lit aussi l'image tout-en-un (`modeUnePersonne`).
    singleUser: singleUserFrom(environment, { auth, organizationAuthUrl }),
    edition,
    accessibility: accessibilityEnabled(environment),
    generativeUi: generativeUiEnabled(environment),
    generativeHtml: generativeHtmlEnabled(environment),
    sandboxedComponents: sandboxedComponentsEnabled(environment),
    browserDictation: browserDictationEnabled(environment),
    upstreamFeatures: clesRouvertes(environment),
    askBeforeChangesDefault: askBeforeChangesDefault(environment),
    ...(optional(environment, "APP_DIST_DIR")
      ? { appDistDir: optional(environment, "APP_DIST_DIR") as string }
      : {}),
    computer: computerConfig(environment),
    ...browserConfig(environment),
    handoff: handoffCaps(environment),
    consommation: reglesConsommation(environment),
    ...(optional(environment, "AGENT_TOOL_TOKEN")
      ? { agentToolToken: optional(environment, "AGENT_TOOL_TOKEN") as string }
      : {}),
    ...(workerSharedSecret ? { workerSharedSecret } : {}),
  };
  /*
   * Escouade (#589) : avec `MODELES_EN_UE=exige`, une adresse de modèle écrite qui n'est servie ni
   * dans l'Union européenne ni sur l'instance refuse le démarrage, chacune nommée avec ce qu'il faut
   * faire. La liste fixée par `MODEL_ALLOWLIST` suit la même règle, là où elle a un effet. Lu une
   * fois le reste lu, pour qu'une adresse mal écrite soit dite par son propre refus d'abord. Voir
   * `lieu-des-modeles.ts`.
   */
  const modelesHorsUe = refusDesModelesHorsUe(environment);
  if (modelesHorsUe) throw new Error(modelesHorsUe);
  if (!loaded.singleUser && loaded.modelAllowlist) {
    const listeHorsUe = refusDeLaListeHorsUe(
      loaded.modelAllowlist,
      environment,
    );
    if (listeHorsUe) throw new Error(listeHorsUe);
  }
  // Read once the rest has been, so a deployment missing something more basic is told that first.
  const config: DeploymentConfig = {
    ...loaded,
    ...(loaded.singleUser
      ? { singleUserAccess: singleUserAccess(environment) }
      : {}),
    browserOrigins: browserOrigins(environment, {
      publicUrl,
      appUrl,
      auth,
      singleUser: loaded.singleUser,
    }),
  };
  if (edition === "personal") personalEditionRequirements(environment, config);
  refuseSharedComputerForSeveral(environment, config);
  return config;
}

/**
 * Escouade (#180) : la phrase du refus de l'ordinateur partagé à plusieurs personnes, mot pour mot.
 * Exportée pour que les tests la comparent entière.
 */
export const SHARED_COMPUTER_REFUSAL = `Plusieurs personnes peuvent se connecter à ce déploiement, et leurs collègues IA partageraient un seul ordinateur (AGENT_COMPUTER_URL) : une commande lancée pour l'une lirait les fichiers et les sessions des autres. Donnez un ordinateur à chaque personne (COMPUTER_SUPERVISOR_URL), ou écrivez OPENBOT_SHARED_COMPUTER=true pour accepter ce partage, puis redémarrez ${DEFAULT_PRODUCT_NAME}.`;

const SHARED_COMPUTER_SERVICES_REFUSAL =
  "Cette instance déclare des services dans OPENBOT_SERVICES. L'ordinateur partagé est refusé, même avec OPENBOT_SHARED_COMPUTER=true. Configurez COMPUTER_SUPERVISOR_URL pour donner un ordinateur à chaque personne, ou retirez AGENT_COMPUTER_URL pour démarrer sans ordinateur.";

/**
 * Escouade (#180, spec 08 §8, question 5 tranchée : (a)) : un seul ordinateur pour plusieurs
 * personnes refuse le démarrage, sauf acceptation écrite.
 *
 * L'ordinateur partagé (`AGENT_COMPUTER_URL` sans superviseur, celui de l'image tout-en-un) sert tous
 * les collègues IA de toutes les personnes : une commande lancée dans son terminal lit les dossiers
 * et les sessions de navigateur des autres. Ce n'est pas une frontière de sécurité. Plusieurs
 * personnes peuvent se connecter dès que le mode mono-utilisateur est éteint, c'est-à-dire dès qu'un
 * fournisseur d'identité ou une autorité d'organisation est configuré.
 *
 * En mode historique, `OPENBOT_SHARED_COMPUTER=true` accepte ce partage en connaissance de cause.
 * Dès qu'un service est nommé, le partage est refusé (#627). Le superviseur l'emporte quand les
 * deux adresses sont posées (`computerConfig`) : il donne un ordinateur à chaque personne.
 *
 * La phrase ne cite plus `COMPUTER_SANDBOX_NAMESPACE`, que l'issue nommait : les ordinateurs en
 * Sandbox sont retirés (#303) et refusent eux-mêmes le démarrage.
 */
function refuseSharedComputerForSeveral(
  environment: Environment,
  config: Pick<DeploymentConfig, "singleUser" | "computer">,
): void {
  if (config.computer?.provider !== "shared") return;
  const declaration = optional(environment, "OPENBOT_SERVICES");
  if (
    declaration &&
    declareServices(declaration, config.singleUser).length > 0
  ) {
    throw new Error(SHARED_COMPUTER_SERVICES_REFUSAL);
  }
  if (config.singleUser) return;
  if (optional(environment, "OPENBOT_SHARED_COMPUTER") === "true") return;
  throw new Error(SHARED_COMPUTER_REFUSAL);
}

const PROVIDER_VARIABLE: Record<AuthProviderId, string> = {
  google: "GOOGLE_OAUTH_CLIENT_ID",
  microsoft: "MICROSOFT_OAUTH_CLIENT_ID",
  okta: "OKTA_OAUTH_CLIENT_ID",
  proconnect: "PROCONNECT_CLIENT_ID",
};

/**
 * What the personal edition is: one person, nobody signing in, one computer.
 *
 * Checked in this order so the sentence names the variable somebody actually has to change. A team
 * deployment's `.env` copied across carries a provider, and that would otherwise read as "single-user
 * mode is off", which is true and not the fix.
 */
function personalEditionRequirements(
  environment: Environment,
  resolved: Pick<
    DeploymentConfig,
    "auth" | "organizationAuthUrl" | "singleUser" | "computer"
  >,
): void {
  const providers = configuredAuthProviders(resolved.auth);
  if (providers.length > 0) {
    throw new Error(
      `OPENBOT_EDITION=personal has nobody signing in, so remove ${providers.map((provider) => PROVIDER_VARIABLE[provider]).join(", ")} and the rest of that provider's settings.`,
    );
  }
  if (resolved.organizationAuthUrl) {
    throw new Error(
      "OPENBOT_EDITION=personal has nobody signing in, so remove OPENBOT_ORGANIZATION_AUTH_URL.",
    );
  }
  if (!resolved.singleUser) {
    throw new Error("OPENBOT_EDITION=personal needs OPENBOT_SINGLE_USER=true.");
  }
  if (resolved.computer?.provider === "shared") return;
  const named = optional(environment, "COMPUTER_SUPERVISOR_URL")
    ? "COMPUTER_SUPERVISOR_URL"
    : undefined;
  throw new Error(
    named
      ? `OPENBOT_EDITION=personal runs one computer, so remove ${named} and set AGENT_COMPUTER_URL instead.`
      : "OPENBOT_EDITION=personal runs one computer. Set AGENT_COMPUTER_URL to its address.",
  );
}

/** Comma separated, each trimmed, each a Chrome extension id (32 letters a to p). */
function recorderExtraExtensionIds(environment: Environment): string[] {
  const value = optional(environment, "OPENBOT_RECORDER_EXTRA_EXTENSION_IDS");
  if (!value) return [];
  const ids = value.split(",").map((id) => id.trim());
  for (const id of ids) {
    if (!/^[a-p]{32}$/.test(id))
      throw new Error(
        `OPENBOT_RECORDER_EXTRA_EXTENSION_IDS lists "${id}", which is not an extension id. An id is 32 letters from a to p; separate several with commas.`,
      );
  }
  return ids;
}

/**
 * Escouade (#178, spec 08 §5) : les sources de mémoire automatiques.
 *
 * `true` ou `1` les ouvre, `false` ou `0` les coupe ; absente ou vide, ouvertes comme dans l'amont,
 * mais `sovereign-defaults.ts` écrit `false` quand rien n'est écrit. Toute autre valeur refuse le
 * démarrage : `off` laissait les sources ouvertes sans le dire.
 */
function memorySourceDefaults(environment: Environment): boolean {
  const value = optional(environment, "OPENBOT_MEMORY_SOURCE_DEFAULTS");
  if (value === undefined || value === "true" || value === "1") return true;
  if (value !== "false" && value !== "0")
    throw new Error(
      `La valeur “${value}” de OPENBOT_MEMORY_SOURCE_DEFAULTS n'est pas reconnue : ` +
        "les valeurs admises sont true, 1, false et 0.",
    );
  return false;
}

/** Le serveur vérifie la déclaration avant toute ouverture de connexion. */
export function loadServerConfig(environment: Environment = process.env) {
  const config = loadConfig(environment);
  const services = declareServices(
    environment.OPENBOT_SERVICES,
    config.singleUser,
  );
  if (
    (services.length || environment.LASUITE_GRIST_SERVICES?.trim()) &&
    gristRequested(environment)
  ) {
    const cause = gristSetupCause(environment, services);
    if (cause) throw new Error(cause);
  }
  return {
    ...config,
    scimEnabled: Boolean(
      !config.organizationAuthUrl &&
        config.auth &&
        environment.SCIM_BEARER_TOKEN?.trim(),
    ),
    services,
  };
}
