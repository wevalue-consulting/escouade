import { droitsDuPaquetMethods } from "../agents/droits-du-paquet";
import { accountMethods } from "./plugin-store/accounts";
import { connectorActorAccess } from "./plugin-store/actor-access";
import { appAccessMethods } from "./plugin-store/app-access";
import { callMethods } from "./plugin-store/calls";
import { connectionMethods } from "./plugin-store/connections";
import { createStoreContext } from "./plugin-store/context";
import { docsAcces } from "./plugin-store/docs-acces";
import { docsTranscripts } from "./plugin-store/docs-transcripts";
import { grantMethods } from "./plugin-store/grants";
import { lectureConfirmeeMethods } from "./plugin-store/lectures-confirmees";
import type { PluginStoreOptions } from "./plugin-store/model";
import { serverMethods } from "./plugin-store/servers";
import { skillMethods } from "./plugin-store/skills";
import { sourceScopeMethods } from "./plugin-store/source-scopes";

export type { CatalogueEntry } from "./catalogue";
export type { BrokeredAccountRecord } from "./plugin-store/accounts";
export type {
  AccessToken,
  BrokeredDisconnectReason,
  BrokeredProbe,
  ConnectionFootprint,
  GrantedPlugins,
  OAuthClient,
  PendingAuthorization,
  PluginDecision,
  PluginKind,
  PluginStoreOptions,
  ServerAddress,
  ServerRecord,
  SkillActor,
  SkillRecord,
  ToolRecord,
  WithdrawnGrant,
} from "./plugin-store/model";
export {
  BROKERED_PROBE_OUTCOMES,
  CatalogueEntryUnknownError,
  CustomServerRefusedError,
  connectionSiblings,
  deploymentFaultSentence,
  exchangeRefreshTokenOverHttp,
  INVALID_CLIENT,
  isDeploymentFault,
  OAuthClientReadError,
  PluginInvariantError,
  PluginRefusedError,
  PrivateShareSentError,
  refFromToolName,
  SkillCommandTakenError,
  SkillNotEditableError,
  TokenRefusedError,
  toolNameFor,
  unlistedAdvertisedTools,
} from "./plugin-store/model";

/** Le serveur doit explicitement désigner son mode d'admission. */
export function createServerPluginStore({
  singleUser,
  ...options
}: Omit<PluginStoreOptions, "actorAccess"> & { singleUser: boolean }) {
  return createPluginStore({
    ...options,
    actorAccess: connectorActorAccess(options.database, singleUser),
  });
}

export function createPluginStore(options: PluginStoreOptions) {
  const context = createStoreContext(options);
  const calls = callMethods(context);
  // In the order the methods were always declared. Each group's methods call each other through
  // `this`, which is the whole store when a method is called on it.
  return {
    ...serverMethods(context),
    ...sourceScopeMethods(context),
    ...skillMethods(context),
    ...grantMethods(context),
    // Escouade (#887) : confirmer qu'un outil d'un serveur ajouté par adresse ne fait que lire.
    ...lectureConfirmeeMethods(context),
    ...connectionMethods(context),
    ...calls,
    docsTranscripts: docsTranscripts(context, calls),
    accesDocsDesDestinataires: docsAcces(context),
    ...appAccessMethods(context),
    ...accountMethods(context),
    /*
     * Escouade (#81, spec 16) : l'origine des droits `bot`, pour la page d'un collègue IA. Ici parce
     * que ce magasin tient déjà les droits `bot`.
     */
    ...droitsDuPaquetMethods(options.database),
  };
}

export type PluginStore = ReturnType<typeof createPluginStore>;
