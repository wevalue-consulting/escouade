import {
  DECLINED_BY_PERSON,
  doneByPerson,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
} from "@openbot/shared/approval-outcomes";
import { connectAppRefusal } from "@openbot/shared/connect-prompt";
import { GRIST_ADD, GRIST_UPDATE } from "@openbot/shared/grist-update";
import { REFUS_DEPOT } from "@openbot/shared/lasuite-drive";
import { REPLI_AGENDA } from "@openbot/shared/microsoft-calendar";
import { MICROSOFT_EVENT } from "@openbot/shared/microsoft-event";
import type { NotionDestination } from "@openbot/shared/notion-approval";
import { productName } from "@openbot/shared/product-name";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  isConsultationInitiator,
  luEnConsultation,
  refusHorsConsultation,
} from "../../agents/consultation";
import { sourceThreadId } from "../../agents/source-thread";
import {
  CUT_ON_CARD,
  notShownWholeRefusal,
  SECRET_HIDDEN_ON_CARD,
} from "../../approvals/always-ask";
import { eventOf, withEvent } from "../../approvals/event";
import {
  confirmedAddition,
  confirmedAdditionIds,
} from "../../approvals/grist-add";
import {
  confirmedUpdate,
  GRIST_RECEIPT_UNAVAILABLE,
  isConfirmedUpdate,
  unverifiedGristHistory,
} from "../../approvals/grist-update";
import { mailOf, usesMailSender, withMail } from "../../approvals/mail";
import { recognizedSend, safetyRequirement } from "../../approvals/policy";
import { approvalBeingCarriedOut } from "../../approvals/service";
import {
  ApprovalAlreadyAnsweredError,
  type ApprovalCandidate,
  ApprovalNeedsConversationError,
  ApprovalRefusedError,
  currentApprovalContext,
  hidesSecret,
  shownWholeOnSendCard,
} from "../../approvals/types";
import {
  type AuditEventInput,
  type AuditEventType,
  type AuditInitiator,
  type AuditStore,
  recordAuditEvent as recordAnyAuditEvent,
} from "../../audit";
import { evaluateActionPolicy } from "../../computer/policy";
import {
  approvalRequests,
  brokeredAccounts,
  brokeredConnections,
  credentials as credentialRows,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
} from "../../db/schema";
import { isProactiveInitiator } from "../../proactive/initiator";
import type { PrivateShareDenial } from "../../proactive/private-share";
import type { RecordedRefusal } from "../../refus-consignes";
import { inCheckInTask } from "../../tasks/check-in-thread";
import { isMarkedUntrusted } from "../../untrusted-content";
import { accountArgumentFor } from "../account-argument";
import { appelArrete, messagerieAnnulee } from "../arret-des-appels";
import {
  classifyTool,
  closedAddressRefusal,
  closedEntryRefusal,
  gristDeploymentFor,
  labelledRead,
  reviewedRead,
  tokenHeaderFor,
} from "../catalogue";
import { VERSION_ARG } from "../composio";
import { inspectToolArguments } from "../content-governance";
import {
  isBlockedGristWrite,
  prepareWrite as prepareGristWrite,
} from "../grist";
import { gristForServices, gristOrganizationId } from "../grist-config";
import { sourceGroup, sourceMemberships, turnServices } from "../group-source";
import { creationPeutEtreFaite, docsReadingOf } from "../lasuite-docs";
import { expediteurPourCarte } from "../messagerie";
import type { EchecAgenda } from "../microsoft-calendar";
import { notionDestinationReader } from "../notion-destination";
import { pendantLaSession, refusHorsSession } from "../pendant-la-session";
import { shareTargetOf } from "../share-target";
import { type AccountMode, filedUnderPerson } from "../shared-accounts";
import { decideSourceService } from "../source-service";
import { withReadRetries } from "../transient";
import {
  refusalBeforeApprovalFor,
  transportFor,
  type VendorTransport,
} from "../transport";
import { withVendorDeadline } from "../vendor-deadline";
import { accountBook, type PinnedAccount } from "./accounts";
import { appCallPolicyContext } from "./call-policy";
import type { StoreContext } from "./context";
import {
  docsScope,
  READ_DOCS,
  type ReviewDocs,
  saveDocsReading,
} from "./docs-transcripts";
import { lectureConfirmeePour } from "./lectures-confirmees";
import {
  effectiveUrl,
  failureForTheTrail,
  GristWriteRefusal,
  type PluginDecision,
  type PluginKind,
  PluginRefusedError,
  PrivateShareSentError,
  reachedAsFor,
  reportedFailureForTheTrail,
  UNATTRIBUTED_ACTOR,
  withoutEmptyOptionals,
} from "./model";
import { advertisedTool, grantOf, localReadCheck } from "./read-reuse";
import { readSourceServiceScope } from "./source-scopes";

/**
 * Escouade (#73) : l'âge au-delà duquel le jeton ouvert pour la lecture d'avant la carte n'est plus
 * repris pour l'appel lui-même. Un jeton d'accès de Keycloak vit cinq minutes par défaut.
 */
const EARLY_TOKEN_MAX_AGE_MS = 60_000;

// #1057. Même après consommation de l'accord, le dernier contrôle peut
// refuser le dépôt avant réservation. Un reçu inaccessible ne le prouve pas.
const REFUS_AVANT_RESERVATION = Object.values(REFUS_DEPOT).filter(
  (motif) => motif !== REFUS_DEPOT.recuInaccessible,
);

/** Le refus est déjà consigné avant de lever, y compris pendant une nouvelle tentative de lecture. */
class OtherServiceError extends PluginRefusedError {}

/**
 * Escouade (#749) : une ligne que ce fichier écrit au registre. Une ligne `mcp.call_rejected` n'y
 * porte qu'un code de refus que « Pourquoi ? » sait lire ({@link RecordedRefusal}, les clés de
 * `REFUSALS` dans `server/src/refus-consignes.ts`) : un code nouveau ne compile pas tant qu'il n'y a
 * pas sa phrase. Seul ce fichier écrit ce type de ligne (`server/tests/pourquoi-refus.test.ts`).
 */
export type CallAuditRow =
  | (AuditEventInput & {
      eventType: Exclude<AuditEventType, "mcp.call_rejected">;
    })
  | (Omit<AuditEventInput, "eventType" | "payload"> & {
      eventType: "mcp.call_rejected";
      payload: Record<string, unknown> & { refusal?: RecordedRefusal };
    });

/** `recordAuditEvent`, au type de {@link CallAuditRow} : toutes les lignes de ce fichier y passent. */
function recordAuditEvent(store: AuditStore, event: CallAuditRow) {
  return recordAnyAuditEvent(store, event);
}

/**
 * Escouade (#441) : le motif de `mcp.call_rejected` pour un partage privé que le propriétaire n'a
 * pas refusé. `private_share_denied` reste à son seul refus : la colonne « Décision » le lit « L'agent
 * a refusé… » (`app/src/lib/audit/partage-prive.ts`), et ne le dit plus quand personne n'a refusé.
 */
const PRIVATE_SHARE_DENIALS: Readonly<
  Record<PrivateShareDenial, RecordedRefusal>
> = {
  not_shown_whole: "private_share_not_shown_whole",
  no_run: "private_share_no_run",
  withdrawn: "private_share_withdrawn",
  not_carried_out: "private_share_not_carried_out",
};

/** Deciding whether a Bot may call a tool, and calling it. */
export function callMethods(context: StoreContext) {
  const {
    options,
    database,
    auditStore,
    injectedVendor,
    connectionTokenFor,
    requireServer,
    broker,
    brokerProvider,
    personAccountOf,
  } = context;
  const accounts = accountBook(context);
  const scopeFor = async (
    { row, app, access }: Awaited<ReturnType<typeof requireServer>>,
    toolName: string,
    actorId: string,
    threadId?: string,
  ) => {
    const group = await sourceGroup(options, actorId, threadId);
    return decideSourceService(
      {
        declared: options.declaredSourceServices ?? [],
        servicesOf: group
          ? async () => [group]
          : (options.sourceServicesOf ?? (async () => [])),
      },
      (serverId, tool) => readSourceServiceScope(database, serverId, tool),
      {
        serverId: app?.id ?? row.id,
        title: row.title,
        toolName,
        actorId,
        access,
        accountMode: app ? app.accountMode : row.accountMode,
        authScheme: app ? app.authScheme : row.authScheme,
      },
    );
  };
  const scopedGrist = Boolean(options.declaredSourceServices?.length);
  async function gristOrganizationsOf(
    actorId: string,
    threadId?: string,
  ): Promise<readonly string[] | null> {
    if (!scopedGrist) return null;
    const deployment = gristDeploymentFor();
    if (!actorId || deployment?.mode !== "services") return [];
    return gristForServices(
      deployment,
      await sourceMemberships(options, actorId, threadId),
    ).map(gristOrganizationId);
  }
  return {
    sourceGroupOf: (actorId: string) => sourceGroup(options, actorId),
    /** Escouade (#629) : les services que porte un fait observé, et ceux qui le rendent. */
    servicesOfTurn: (actorId: string) => turnServices(options, actorId),
    gristOrganizationsOf,
    async decideSourceService(input: {
      serverId: string;
      toolName: string;
      actorId: string;
    }) {
      return scopeFor(
        await requireServer(input.serverId),
        input.toolName,
        input.actorId,
      );
    },
    /**
     * May this Bot use this plugin?
     *
     * The single question every caller asks, so there is one place the answer is decided and one
     * place to audit it. A missing row is a refusal, not an oversight.
     */
    async decide(
      kind: PluginKind,
      ref: string,
      agentId: string,
    ): Promise<PluginDecision> {
      const [row] = await database
        .select()
        .from(pluginGrants)
        .where(grantOf(kind, ref, agentId))
        .limit(1);

      if (!row) {
        return {
          allowed: false,
          reason:
            kind === "mcp"
              ? `This Bot has not been given the tool ${ref}.`
              : `This Bot has not been given the skill ${ref}.`,
        };
      }
      return { allowed: true };
    },

    /**
     * Call a tool on somebody else's server, on a Bot's behalf.
     *
     * Decide, record, then act, which is the order the computer gateway uses and for the same
     * reason: a call that was permitted and then failed is exactly what an investigation needs to
     * see, and a trail written only on success cannot show it. The grant is checked first because a
     * tool this Bot was never given should not reach the policy engine, the vault or the network.
     */
    async callTool(input: {
      ref: string;
      args: Record<string, unknown>;
      botId: string;
      actorId: string;
      initiator?: AuditInitiator;
      /**
       * Whose connected account the call goes out on, as `credentialActorFor` (team-bots/team-bots.ts)
       * decided it. Escouade (#601) : always the asker; a call that names anybody else is refused
       * below (`another_persons_account`). Every gate is the asker's.
       */
      credentialActorId?: string;
      /** #1327. Relecture explicite par le propriétaire du fil. */
      reviewDocs?: ReviewDocs;
      /** #1193. Réservé au serveur, hors de la réponse de l'outil. */
      onReusableRead?: (check: () => Promise<boolean>) => void;
      /** #1044 : la même lecture a rencontré ce refus au cours de ce tour. */
      refusOAuth?: PluginRefusedError["refusOAuth"];
      /** #1044 : refus ou délai dépassé pour cette lecture dans le tour. */
      echecAgenda?: {
        precedent: EchecAgenda | undefined;
        retenir: (echec: EchecAgenda) => void;
      };
      /**
       * Escouade (#601) : what must happen as the call goes out, once the grant, the rules and the
       * person's validation have let it through, and before anything reaches the vendor: spending
       * the asker's one-time consent on somebody else's Team Bot (`spendOneTimeConsent`,
       * team-bots/team-bots.ts). A throw stops the call there, with nothing sent. Not run for a call
       * stopped earlier, nor for one answered from an earlier run (`replay`).
       */
      beforeVendorCall?: () => Promise<void>;
      /**
       * The thread of the run making the call. A Bot running here is in a run already, and its
       * thread is read from that run when this is absent; a Bot running its own loop says it
       * through its signed run assertion. See the transport's `threadId`.
       */
      threadId?: string;
      /**
       * Escouade (#317) : le signal d'abandon du tour qui fait l'appel, passé tel quel au transport,
       * qui seul le lit : la messagerie (#317), et depuis #379 Microsoft 365, Docs, Fichiers, Google
       * Drive, les collections Albert, Grist et SearXNG (`arret-des-appels.ts`), lecture d'avant la
       * carte comprise (`readBeforeApproval`). Il ne change ni la règle, ni la validation, ni le
       * registre.
       */
      signal?: AbortSignal;
    }): Promise<{
      text: string;
      isError: boolean;
      note?: string;
      recheckSourceService?: true;
      gristOrganizations?: readonly string[];
      /**
       * Escouade (#696) : la personne a fait l'action elle-même. `text` est alors la phrase de la
       * reprise (`HANDLED_BY_PERSON`), écrite par le produit et non par l'application.
       */
      handledByPerson?: true;
    }> {
      const [serverId, ...rest] = input.ref.split("/");
      const toolName = rest.join("/");
      if (!serverId || !toolName) {
        throw new PluginRefusedError(`${input.ref} is not a tool.`, null);
      }

      /*
       * Who the trail says made this call, which is not what the call is made AS.
       *
       * `input.actorId` stays the value every gate is decided on, and the empty string must go on
       * matching no grant and no connection anywhere. This is only what the row says: a run nobody
       * could be attributed to is `unattributed` rather than blank, on the criterion at
       * {@link DEPLOYMENT_ACTOR}, and never `deployment` — a run this deployment could not put a
       * name to is not the deployment having acted.
       */
      const auditActor = input.actorId || UNATTRIBUTED_ACTOR;

      // #1196. L'outil peut avoir attendu dans la file après l'admission du tour.
      // Aucun détail de la base ni des arguments ne sort en cas de panne.
      let actorRefusal: PluginRefusedError | undefined;
      /** #1338. La relecture d'une transcription Docs dont la portée a changé, déjà inscrite en refus. */
      let scopeRefusal: PluginRefusedError | undefined;
      const verifyActor = async () => {
        if (!options.actorAccess) return;
        let allowed: boolean | undefined;
        try {
          allowed = await options.actorAccess(input.actorId);
        } catch {
          // Un état illisible interdit cet appel sans modifier les droits.
        }
        if (allowed === true) return;
        const reason =
          allowed === false
            ? "Votre accès à Escouade a été retiré. Cette demande est bloquée."
            : "Impossible de vérifier votre accès à Escouade. Cette demande est bloquée.";
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: allowed === false ? "actor_removed" : "actor_unverified",
            reason,
          },
        });
        // Avant l'envoi, le refus atteste aussi qu'aucune écriture Grist n'est partie.
        actorRefusal =
          input.ref === GRIST_ADD || input.ref === GRIST_UPDATE
            ? new GristWriteRefusal(reason, "blocked")
            : new PluginRefusedError(reason, null);
        throw actorRefusal;
      };
      await verifyActor();
      const decision = await this.decide("mcp", input.ref, input.botId);
      if (!decision.allowed) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: "not_granted",
            reason: decision.reason,
          },
        });
        throw new PluginRefusedError(decision.reason, null);
      }

      const server = await requireServer(serverId);
      const { row, entry, access, app } = server;

      /*
       * Escouade : un connecteur dont l'entrée n'est plus offerte n'appelle pas son fournisseur.
       * Refusé ici, avant le coffre, la règle et toute validation : personne n'a à approuver un appel
       * qui ne partira pas. Une ligne ajoutée par adresse sur l'hôte de Notion ou de Google Drive,
       * sans entrée au catalogue, est fermée comme elles (#996).
       */
      const closed =
        closedEntryRefusal(entry) ?? closedAddressRefusal(row, entry);
      if (closed) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: "vendor_closed",
          },
        });
        throw new PluginRefusedError(closed, null);
      }

      /*
       * Escouade : un appel ne part jamais sur le compte d'une autre personne que celle qui demande,
       * quel que soit le chemin qui l'a nommé. D'abord réservé aux connecteurs `askerAccountOnly`
       * (catalogue.ts), le refus vaut pour toute application depuis #601 (spec 17, question 8) :
       * `credentialActorFor` ne rend plus que la personne qui demande, et ce verrou tient la règle
       * si un chemin venait à en nommer une autre.
       */
      if (
        input.credentialActorId !== undefined &&
        input.credentialActorId !== input.actorId
      ) {
        const reason = `${row.title} only works with your own account, so nothing was done.`;
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: "another_persons_account",
            reason,
          },
        });
        throw new PluginRefusedError(reason, null);
      }

      const rejectService = async (reason: string): Promise<never> => {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: "other_service",
            reason,
          },
        });
        throw new OtherServiceError(reason, null);
      };
      const verifyService = async () => {
        try {
          const verdict = await scopeFor(
            server,
            toolName,
            input.actorId,
            input.threadId,
          );
          return verdict.allowed
            ? verdict.scope
            : rejectService(verdict.reason);
        } catch (error) {
          if (error instanceof PluginRefusedError)
            return rejectService(error.message);
          throw error;
        }
      };
      const gristByService = scopedGrist && access.transport === "grist";
      const unauthorizedGristReceipt =
        "Les organisations Grist de ce résultat ne sont plus autorisées. Le résultat n'a pas été remis.";
      // #1129 : la clôture du permis enregistre le reçu. Elle ne donne pas
      // le droit de le remettre si, entre-temps, le fil a perdu son service.
      // Vérifier toutes les organisations, y compris pour la première remise.
      const deliverGrist = async <
        T extends { gristOrganizations?: readonly string[] },
      >(
        answer: T,
      ) => {
        const current = await gristOrganizationsOf(
          input.actorId,
          input.threadId,
        ).catch(() => null);
        if (
          !Array.isArray(answer?.gristOrganizations) ||
          !answer.gristOrganizations.length ||
          !answer.gristOrganizations.every((id) => current?.includes(id))
        ) {
          return rejectService(
            current
              ? unauthorizedGristReceipt
              : "Les accès aux organisations Grist n'ont pas pu être vérifiés. Le résultat n'a pas été remis.",
          );
        }
        return { ...answer, recheckSourceService: true as const };
      };
      // Même personne et même fil source à chaque lecture, sans réutiliser
      // les appartenances obtenues avant les lectures réseau du transport.
      const reloadGristServices = () =>
        sourceMemberships(options, input.actorId, input.threadId);
      const gristConnection = async () => {
        const base = { url: effectiveUrl(row, entry), signal: input.signal };
        const gristServices = await reloadGristServices();
        const deployment = gristDeploymentFor();
        if (
          !input.actorId ||
          deployment?.mode !== "services" ||
          !gristForServices(deployment, gristServices).length
        ) {
          return rejectService(
            "Aucune organisation Grist n'est ouverte à cette personne. Rien n'a été envoyé à Grist.",
          );
        }
        return { ...base, gristServices };
      };
      const sourceService = await verifyService();

      const advertised = await database
        .select(advertisedTool)
        .from(mcpTools)
        .where(
          and(eq(mcpTools.serverId, serverId), eq(mcpTools.name, toolName)),
        )
        .limit(1);

      /*
       * A CHECK-IN ONLY READS, AND THAT IS DECIDED HERE TOO, not only where its tools are loaded.
       *
       * A check-in may call a tool only on an account the person connected themselves and only
       * where the tool says it only reads (see `proactive/scope.ts`). The loader offers nothing else
       * and checks again before each call; this is the same rule at the one door every call passes,
       * so a check-in reaching a tool by any other route is refused before the policy, the vault or
       * the vendor.
       *
       * And a call that passes is judged as the read it says it is. Its chat classification can
       * still be a write (a server's `readOnlyHint` is trusted for a check-in and never for chat),
       * and judged as one it would open an approval for a person who is not there to answer.
       */
      const checkIn = isProactiveInitiator(input.initiator);
      if (
        checkIn &&
        !(
          access.ownCredential &&
          advertised[0] &&
          labelledRead(entry, toolName, advertised[0])
        )
      ) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: "check_in_not_a_read",
          },
        });
        throw new PluginRefusedError(
          `${input.ref} is not available during a check-in, which can only read what the person connected.`,
          null,
        );
      }
      /*
       * Escouade (#82) : UNE CONSULTATION NE FAIT QUE LIRE, ET CELA SE DÉCIDE AUSSI ICI. Le tour d'un
       * spécialiste consulté par son chef d'équipe n'appelle qu'une lecture revue
       * (`luEnConsultation`, sans `ownCredential`). Le chargeur ne lui propose rien d'autre
       * (`restrictToolsForRun`) ; c'est la même règle à la porte que tout appel passe, avant la
       * règle, le coffre et le fournisseur. Une lecture admise est jugée comme en conversation : si
       * elle demande une validation, le spécialiste s'arrête et la rend.
       */
      if (
        isConsultationInitiator(input.initiator) &&
        !(
          advertised[0] &&
          luEnConsultation(entry, serverId, toolName, advertised[0])
        )
      ) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: "consultation_not_a_read",
          },
        });
        throw new PluginRefusedError(refusHorsConsultation(input.ref), null);
      }
      /*
       * Escouade (#5) : UNE APPLICATION DE LA SESSION (`sessionOnly`, la messagerie) ne sert que
       * pendant que la personne parle au collègue IA. Une routine, une responsabilité, la mémoire ou
       * un relais lancé sans elle est refusé ici, avant la règle, le coffre et le serveur.
       */
      if (
        entry?.sessionOnly &&
        !pendantLaSession(
          input.initiator,
          // Fil de la demande d'origine, de la reprise ou du tour distant signé.
          // La présence d'un fil enfant n'efface pas l'origine de la tâche.
          await inCheckInTask(
            database,
            input.actorId,
            sourceThreadId(),
            currentApprovalContext()?.threadId,
            input.threadId,
          ),
        )
      ) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            actor: auditActor,
            bot: input.botId,
            server: serverId,
            tool: toolName,
            refusal: "outside_session",
          },
        });
        throw new PluginRefusedError(refusHorsSession(input.ref), null);
      }
      const effect = checkIn
        ? "read"
        : classifyTool(
            entry,
            toolName,
            advertised.length > 0,
            advertised[0]?.effect,
            /*
             * Escouade (#887) : un outil d'un serveur ajouté par adresse qu'un administrateur a
             * confirmé en lecture, la confirmation relue contre l'outil tel qu'il est enregistré à
             * cet appel. Rien n'est lu pour un outil qui ne peut pas être confirmé.
             */
            advertised[0] !== undefined &&
              (await lectureConfirmeePour(
                database,
                serverId,
                entry,
                row,
                advertised[0],
              )),
          );

      const args = withoutEmptyOptionals(
        input.args,
        advertised[0]?.inputSchema as Record<string, unknown> | undefined,
      );

      /*
       * The version this action was listed at, handed to the transport that needs one.
       *
       * Under a reserved key rather than as a parameter on the shared signature, because that
       * signature is MCP's and three other transports implement it. The Composio transport strips
       * the key before anything reaches the vendor, and asserts that it did.
       *
       * A `__version` in the model's own arguments is not an argument: it is this key, and no
       * vendor publishes it. So it is stripped unconditionally, whatever its value, and that strip
       * is the whole protection. The recorded version is then merged into arguments that provably
       * cannot carry the key, which makes both spread orders identical: the merge order has no
       * reachable failure mode. Do not read the strip as belt-and-braces on top of an ordering
       * guarantee — the ordering is the redundant half, and removing the strip is what would let a
       * model choose which revision of an action runs.
       *
       * Absent when the app has not been refreshed since the column existed, and because the key
       * was stripped there is then no version at all for the transport to read, which is what makes
       * its refusal hold rather than guessing — a guessed version is a call against an action's
       * other behaviour.
       */
      /*
       * WHICH OF THE PERSON'S ACCOUNTS, WHERE THE MODEL NAMED ONE. A brokered app's tools take an
       * optional `account` (see `../account-argument`), and it is taken out of the arguments here,
       * before anything else reads them, so it never reaches the vendor as one of the action's own
       * parameters. It is only ever a NAME, matched below against the accounts of the person whose
       * account this call opens. An action whose own schema has an `account` keeps it.
       */
      const accountArg =
        access.credential === "brokered"
          ? accountArgumentFor(
              advertised[0]?.inputSchema as Record<string, unknown> | undefined,
            )
          : null;
      const namedAccount =
        accountArg !== null && Object.hasOwn(args, accountArg)
          ? args[accountArg]
          : undefined;
      const callArgs =
        accountArg !== null && Object.hasOwn(args, accountArg)
          ? Object.fromEntries(
              Object.entries(args).filter(([key]) => key !== accountArg),
            )
          : args;

      const { [VERSION_ARG]: _dropped, ...modelArgs } = callArgs;
      // Escouade (#73) : `let`, parce que la lecture avant la carte (`readBeforeApproval`, plus bas)
      // rend les arguments que la carte, la règle et le transport voient ensuite.
      let vendorArgs: Record<string, unknown> = advertised[0]?.version
        ? { ...modelArgs, [VERSION_ARG]: advertised[0].version }
        : modelArgs;

      /*
       * THE ACCOUNT THIS CALL RUNS IN, PICKED FROM THE ACCOUNTS OF THE PERSON IN THE SESSION.
       *
       * Whose accounts are asked about is `credentialActorId ?? actorId`, the same person the call
       * opens below, and never anything in `args`. The name the model passed is matched against
       * those accounts' labels and nothing else, so a name that is not theirs is refused here,
       * before the policy, the approval or the vendor. With no name the person's default account is
       * used. A person with no accounts recorded here (a connection from before they were listed)
       * gets no pin, and the call runs as it always did.
       *
       * A Shared app has one team account and nothing to pick.
       */
      let pinned: PinnedAccount | null = null;
      const opensAs = input.credentialActorId ?? input.actorId;
      if (access.credential === "brokered" && access.toolkit && opensAs) {
        if (app?.accountMode === "shared") {
          if (
            namedAccount !== undefined &&
            namedAccount !== null &&
            namedAccount !== ""
          )
            throw new PluginRefusedError(
              `${row.title} uses one shared account, so there's no account to choose. Leave the account out.`,
              null,
            );
        } else {
          const person = await personAccountOf(opensAs);
          if (person.holder === "person") {
            try {
              pinned = await accounts.pick({
                toolkit: access.toolkit,
                title: row.title,
                account: person,
                named: namedAccount,
              });
            } catch (error) {
              if (error instanceof PluginRefusedError)
                await recordAuditEvent(auditStore, {
                  eventType: "mcp.call_rejected",
                  targetType: "mcp_tool",
                  targetId: input.ref,
                  ...(input.initiator ? { initiator: input.initiator } : {}),
                  payload: {
                    actor: auditActor,
                    bot: input.botId,
                    server: serverId,
                    tool: toolName,
                    refusal: "unknown_account",
                  },
                });
              throw error;
            }
          }
        }
      }

      /*
       * Built by the helper the boundaries backtest rebuilds it with from this call's row, so a rule
       * previewed against past calls decides them as it decides this one. See `./call-policy`.
       */
      const verdict = evaluateActionPolicy(
        options.policy(),
        appCallPolicyContext({
          ref: input.ref,
          botId: input.botId,
          actorId: input.actorId,
          effect,
          ...(input.initiator ? { initiator: input.initiator } : {}),
        }),
      );

      /*
       * The parts of the row that are known before the attempt, held rather than written.
       *
       * Everything here is a fact about the decision, and the decision is final at this point. What
       * is NOT yet known is whether the call worked, which is why this is a variable and not a write:
       * the row goes down once, after the outcome exists.
       */
      const decided = {
        actor: auditActor,
        bot: input.botId,
        server: serverId,
        tool: toolName,
        effect,
        /*
         * One id on every row this call writes, as a computer action's rows share one. A call the
         * boundary refuses in trial mode is recorded refused and then recorded again with what became
         * of it, and a reader counting calls, the boundaries backtest among them, counts it once.
         */
        attempt: crypto.randomUUID(),
        /*
         * Whose credential this call goes out with.
         *
         * Without it the trail cannot answer "who did this run reach as", which is the whole question
         * a per-person connector raises — two rows for the same tool and the same Bot can legitimately
         * have seen entirely different documents, and nothing else in the row says why.
         */
        reachedAs: reachedAsFor(
          access,
          input.credentialActorId ?? input.actorId,
        ),
        /*
         * Which of that person's accounts, where they hold more than one recorded here: the label
         * the person and the model know it by, never the vendor's id for it.
         */
        ...(pinned ? { reachedAccount: pinned.label } : {}),
        decision: {
          allowed: verdict.allowed,
          mode: verdict.mode,
          rule: verdict.matched,
          // Its name from the Boundaries page, where it has one, as a computer action's row carries it.
          ...(verdict.ruleName ? { ruleName: verdict.ruleName } : {}),
          source: verdict.source,
          carriedOut: verdict.forward,
        },
      };

      /*
       * A refusal is written on the POLICY's answer, not on whether the call was then let through.
       *
       * This deployment declining is the whole event, and it is recorded before the throw so that a
       * refusal cannot be lost by the caller's error handling.
       *
       * In `dry-run` the policy still refuses and the mode forwards anyway, which is the whole point
       * of the mode: `evaluateActionPolicy` returns `allowed: false` with `forward: true` so a rule
       * can be tried against live traffic before it starts refusing anybody. Writing this row on
       * `forward` therefore recorded nothing at all on this surface for exactly the traffic an
       * operator switched dry-run on to measure — the browser gateway keys its row on
       * `decision.allowed` and does record it — so `Blocked` on the audit page, and every
       * `eventType=mcp.call_rejected` query behind it, answered "this rule would refuse none of your
       * tool calls" about calls it would refuse. The rule then looked inert, and enforcing it
       * started refusing Bots with no warning in the trail.
       *
       * `decision.carriedOut` is what tells the two rows apart: false is a call this deployment
       * stopped, true is one dry-run recorded and let past. The outcome row below is unchanged, so a
       * forwarded call still says separately whether the vendor answered.
       */
      if (!verdict.allowed) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: decided,
        });
      }
      if (!verdict.forward) {
        throw new PluginRefusedError(verdict.reason, verdict.matched);
      }

      /**
       * Structural policy answers whether this Bot may call this tool. Content inspection answers
       * whether the arguments would carry a credential out of the deployment. It runs after policy
       * and before credentials are read or a vendor is contacted, and its result contains paths and
       * categories only: never the values it refused.
       *
       * IT IS ASKED ABOUT WHAT WOULD BE SENT, WHICH IS `vendorArgs` AND NOT `args`.
       *
       * CRITERION. The object this inspection judges is the object handed to the transport below,
       * identically — not a version of it taken before the reserved key was stripped and the
       * recorded one merged in.
       *
       * REASON. It was asked about `args`, so the gate and the call were about two different
       * objects, and they came apart in both directions. Whatever is merged in below the strip left
       * this deployment WITHOUT HAVING BEEN LOOKED AT, which is not a boundary at all — it is a
       * boundary around a neighbouring value. And the reserved key, which is stripped
       * unconditionally and provably reaches no vendor, was still judged: a model that put anything
       * credential-shaped under `__version` had its granted call refused and its person told the
       * arguments carry credential material, over material that was never going anywhere and a
       * refusal no rule of this deployment's asked for.
       */
      const contentDecision = inspectToolArguments(vendorArgs);
      if (!contentDecision.safe) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            decision: { ...decided.decision, carriedOut: false },
            refusal: "sensitive_tool_arguments",
            contentInspection: {
              reason: contentDecision.reason,
              findings: contentDecision.findings,
            },
          },
        });
        throw new PluginRefusedError(
          contentDecision.reason === "sensitive_content"
            ? "The tool call was refused because its arguments contain a password or key."
            : "The tool call was refused because its arguments could not be inspected safely.",
          null,
        );
      }

      /*
       * Escouade : ce que seul le fournisseur sait, demandé avant la carte, pour que la personne ne
       * valide jamais ce qui serait refusé ensuite. Grist : trop d'enregistrements, une colonne de
       * formule, un document hors de l'espace réservé (spec 05, `refusalBeforeApproval` dans
       * `transport.ts`). Avant la règle suivante, dont la phrase générale ne dit pas ces trois-là.
       *
       * Un secret que l'inspection ci-dessus ne voyait pas sous la forme du modèle (Grist : une
       * colonne `password` nommée dans une liste) est consigné comme elle, en
       * `sensitive_tool_arguments`, avec ses chemins et catégories : un RSSI trouve au registre tous
       * les refus pour secret sous une seule catégorie (#144).
       */
      let answeredUpdate = false;
      const prepareUpdate = async () => {
        // #1093 : afficher les anciennes valeurs exige aussi le droit de les lire.
        const ref = `${serverId}/read_records`;
        const read = await this.decide("mcp", ref, input.botId);
        const permitted =
          read.allowed &&
          evaluateActionPolicy(
            options.policy(),
            appCallPolicyContext({ ...input, ref, effect: "read" }),
          ).forward;
        const call = currentApprovalContext();
        if (
          !permitted ||
          !options.approvalGate ||
          !call ||
          (input.threadId && input.threadId !== call.threadId)
        )
          return "Impossible de lire la ligne pour vérifier la mise à jour. Ne relance pas la modification. Demande à la personne de vérifier la ligne dans Grist.";
        // La continuation contient les arguments du modèle. La preuve vient de la
        // carte du même appel. La porte contrôle ensuite l'empreinte complète.
        const [saved] = await database
          .select({
            id: approvalRequests.id,
            status: approvalRequests.status,
            closedByOperator: sql<boolean>`${approvalRequests.action} ? 'gristClosedByOperator'`,
            verification: sql<unknown>`${approvalRequests.action}->'args'->'verification'`,
            gristInstance: sql<unknown>`${approvalRequests.action}->'gristInstance'`,
            gristOrganizationId: sql<unknown>`${approvalRequests.action}->'gristOrganizationId'`,
            sameCall: sql<boolean>`${approvalRequests.action}->>'threadId' = ${call.threadId}
              AND ${approvalRequests.action}->>'botId' = ${input.botId}
              AND ${approvalRequests.action}->>'toolRef' = ${input.ref}`,
            answered: sql<boolean>`${approvalRequests.result} IS NOT NULL OR ${approvalRequests.decision} IS NOT DISTINCT FROM 'handled'`,
          })
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.ownerUserId, input.actorId),
              eq(approvalRequests.runId, call.runId),
              eq(approvalRequests.toolCallId, call.toolCallId),
            ),
          )
          .limit(1);
        if (saved && !saved.sameCall)
          return "Cette carte Grist concerne un autre appel. Ne relance pas la modification. Demande un nouvel examen.";
        // Un ancien appel peut revenir après une bascule. Ne jamais relire
        // la ligne Grist ni réutiliser sa vérification après clôture à l'arrêt.
        if (saved?.closedByOperator)
          return "Cette demande Grist a été close sans modification. Ne relance pas cet appel.";
        if (saved && unverifiedGristHistory(saved.status, saved))
          throw new ApprovalRefusedError(
            "Impossible de vérifier l'origine de cette ancienne demande Grist. Ne relance pas cet appel.",
          );
        if (
          saved?.status === "consumed" &&
          !saved.answered &&
          approvalBeingCarriedOut()?.approvalId !== saved.id
        )
          return "Le résultat de la mise à jour Grist est inconnu. Ne relance pas la modification. Demande à la personne de vérifier la ligne dans Grist.";
        // La lecture de contrôle passe aussi par les règles de la personne,
        // du service et de la tâche. Aucun contenu de cellule ne leur est transmis.
        const updates = vendorArgs.updates;
        const id = Array.isArray(updates) ? updates[0]?.id : undefined;
        if (
          !(await options.mayReadForApproval?.({
            actorId: input.actorId,
            botId: input.botId,
            toolRef: ref,
            effect: "read",
            scope: serverId,
            args: {
              docId: vendorArgs.docId,
              tableId: vendorArgs.tableId,
              filter: { id: [id] },
            },
            target: {
              serverId,
              toolName: "read_records",
              url: row.url,
              effect: "read",
            },
            continuation: call,
          }))
        )
          return "Impossible de lire la ligne sans une autorisation distincte. Ne relance pas la modification. Demande à la personne de vérifier la ligne dans Grist.";
        answeredUpdate = saved?.answered === true;
        return prepareGristWrite(
          toolName,
          vendorArgs,
          undefined,
          undefined,
          gristByService
            ? await gristConnection()
            : { url: effectiveUrl(row, entry), signal: input.signal },
          saved,
        );
      };
      const gristUpdate =
        access.transport === "grist" && toolName === "update_records";
      const gristAdd =
        access.transport === "grist" && toolName === "add_records";
      if (gristAdd || gristUpdate) await verifyActor();
      const prepared = gristUpdate
        ? await prepareUpdate()
        : gristAdd
          ? await prepareGristWrite(
              toolName,
              vendorArgs,
              undefined,
              undefined,
              gristByService
                ? await gristConnection()
                : { url: effectiveUrl(row, entry), signal: input.signal },
            )
          : await refusalBeforeApprovalFor(
              access.transport,
              toolName,
              vendorArgs,
              gristByService ? await gristConnection() : undefined,
            );
      let gristAddScope: ApprovalCandidate["gristAddScope"];
      let writeOrganization: string | undefined;
      let early = prepared;
      if (early && typeof early !== "string" && "args" in early) {
        vendorArgs = early.args;
        gristAddScope = early.gristAddScope;
        if (gristByService) writeOrganization = early.organizationId;
        early = null;
      }
      if (early) {
        const secret =
          typeof early !== "string" && "inspection" in early
            ? early.inspection
            : null;
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            decision: { ...decided.decision, carriedOut: false },
            ...(secret
              ? {
                  refusal: "sensitive_tool_arguments",
                  contentInspection: {
                    reason: secret.reason,
                    findings: secret.findings,
                  },
                }
              : { refusal: "before_approval" }),
          },
        });
        if (early instanceof GristWriteRefusal) throw early;
        throw new PluginRefusedError(
          typeof early === "string" ? early : early.message,
          null,
        );
      }

      /*
       * Escouade : un outil toujours soumis dont l'effet est aussitôt visible à d'autres (un document
       * Docs sous un parent, et tout outil que le catalogue nomme dans `shownWholeWhen`) doit tenir en
       * entier sur la carte. Sinon, refusé ici, avant la
       * carte : la personne ne valide jamais un texte coupé ou masqué. Voir `always-ask.ts`. Jugé
       * deux fois : sur les arguments du modèle, avant toute lecture, puis sur
       * ceux que la lecture d'avant la carte rend (#73), qui portent ce qui a été lu.
       */
      const refuseNotShown = async (shown: Record<string, unknown>) => {
        const notShown = notShownWholeRefusal(entry, toolName, shown);
        if (!notShown) return;
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            decision: { ...decided.decision, carriedOut: false },
            refusal: "not_shown_whole",
          },
        });
        throw new PluginRefusedError(notShown, null);
      };
      await refuseNotShown(vendorArgs);

      /** The `mcp.call_failed` row of a call that raised, written by both places that can raise. */
      const recordCallFailed = async (error: unknown) => {
        if (
          error instanceof OtherServiceError ||
          (actorRefusal && error === actorRefusal) ||
          (scopeRefusal && error === scopeRefusal)
        )
          return;
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_failed",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            /*
             * Asked through {@link withoutStatement}, because not every throw in this block is a
             * vendor's sentence.
             *
             * The vendor's own words are what this field is for and are kept. But every query on
             * the way here throws a `DrizzleQueryError` whose message is our statement and its
             * bound values — credential ids, user ids, server ids — and `audit_events` is read by
             * an operator and exported. A dump in the row that records a failed call is the same
             * disclosure the tool-list replace was fixed for, in the trail rather than on a page.
             *
             * Escouade (#460) : et le message d'un tiers suit la règle du détail d'une erreur, son
             * adresse retirée (`failureForTheTrail`).
             */
            failure: failureForTheTrail(error),
            ...(mailOf(error)?.outcome === "not_sent"
              ? { identifiers: { smtpOutcome: "not_sent" } }
              : {}),
          },
        });
      };

      /*
       * Escouade (#73) : ce que la carte doit montrer et que seul le fournisseur sait, lu avec le
       * compte de la personne avant la carte (Docs : le titre du document parent, et qui le voit).
       * Les arguments rendus sont ceux que la carte, la règle ci-dessous et le transport voient : la
       * règle juge donc aussi ce qui a été lu. Un refus vient avant la carte, consigné au registre.
       *
       * La connexion n'est ouverte qu'à la demande du transport, et seulement pour un compte de la
       * personne : un compte partagé n'est ouvert qu'après la vérification de qui peut l'utiliser,
       * plus bas. Son jeton resservira à l'appel lui-même s'il est encore frais (`earlyToken`).
       */
      let earlyToken:
        | (Awaited<ReturnType<typeof connectionTokenFor>> & { at: number })
        | undefined;
      /*
       * Ce qui lève ici (la personne n'a pas connecté son compte, le fournisseur d'identité refuse ou
       * ne renouvelle pas son jeton, un compte courtier) est inscrit au registre comme l'échec de
       * l'appel lui-même (`recordCallFailed`, le `catch` de l'appel plus bas), puis relancé tel quel :
       * l'ouverture du jeton se faisait dans ce `try`-là avant #73, et un échec ne doit pas devenir
       * invisible pour avoir été avancé avant la carte. Vaut aussi pour la reprise d'une création
       * validée, qui repasse ici.
       */
      let shownRead:
        | Awaited<
            ReturnType<NonNullable<VendorTransport["readBeforeApproval"]>>
          >
        | undefined;
      let destination: NotionDestination | undefined;
      const depotFichiers =
        access.transport === "lasuite-drive" && toolName === "upload_file";
      let answeredUpload:
        | { folderCheck: string | null; mayHaveUploaded: boolean }
        | undefined;
      // #2161 : un dépôt validé, que sa reprise vérifie ou exécute, avec la ligne que sa carte a montrée.
      let approvedUpload: { folderCheck: string | null } | undefined;
      // #1413 : comme un dépôt, une création Docs déjà répondue ne cherche pas d'homonyme d'elle-même.
      const creationDocs =
        access.transport === "lasuite-docs" && toolName === "create_document";
      let answeredCreation:
        | { partial: boolean; mayHaveCreated: boolean }
        | undefined;
      // #1416, #1430 : une création validée, que sa reprise vérifie ou exécute, avec ce que sa carte
      // a montré : le partage du parent, et si la vérification du titre était partielle.
      let approvedCreation:
        | { parentAccess: string | null; partial: boolean }
        | undefined;
      // #1658 : une écriture d'agenda dont la date est passée n'est refusée qu'avant d'avoir été
      // faite : déjà répondue ou commencée, la porte rend ce qui a été fait ; validée et pas encore
      // faite, son refus vient après l'accord.
      const ecritureAgenda =
        (access.transport === "caldav" &&
          (toolName === "create_reminder" ||
            toolName === "create_invitation")) ||
        (access.transport === "microsoft-graph" && toolName === "create_event");
      let answeredCall = false;
      let approvedCall = false;
      /*
       * #1658 (revues de la PR 1664) : ce que la personne a déjà fait de la demande de cet appel, lu
       * en base sans ouvrir de connexion. Répondu : un résultat, un accord consommé ou exécuté, un
       * refus (`denied`, la porte rend DECLINED_BY_PERSON), une action faite par la personne
       * (`handled`, HANDLED_BY_PERSON) ; une demande retirée porte un résultat. Validé : un accord
       * (`approved`) pas encore exécuté. Lu une seule fois.
       */
      let etatLu = false;
      // #1980 : un dépôt à la racine de Fichiers le lit aussi, pour ne contrôler les noms (et n'ouvrir la
      // connexion) que d'un appel sans réponse. Son accord, lui, garde les règles du dépôt (#1085).
      let folderCheck: string | null = null;
      const etatDeLAppel = async (): Promise<{
        answeredCall?: true;
        approvedCall?: true;
        folderCheck?: string;
      }> => {
        const call = currentApprovalContext();
        if (
          !etatLu &&
          options.approvalGate &&
          (ecritureAgenda || depotFichiers) &&
          call
        ) {
          etatLu = true;
          const [demande] = await database
            .select({
              repondue: sql<boolean>`${approvalRequests.result} IS NOT NULL OR ${approvalRequests.status} IN ('consumed', 'completed', 'denied') OR ${approvalRequests.decision} = 'handled'`,
              validee: sql<boolean>`${approvalRequests.status} = 'approved'`,
              folderCheck: sql<
                string | null
              >`${approvalRequests.action}->'args'->>'folderCheck'`,
            })
            .from(approvalRequests)
            .where(
              and(
                eq(approvalRequests.ownerUserId, input.actorId),
                eq(approvalRequests.runId, call.runId),
                eq(approvalRequests.toolCallId, call.toolCallId),
              ),
            )
            .limit(1);
          answeredCall = demande?.repondue === true;
          approvedCall =
            ecritureAgenda && !answeredCall && demande?.validee === true;
          folderCheck = (answeredCall && demande?.folderCheck) || null;
        }
        return {
          ...(answeredCall ? { answeredCall: true as const } : {}),
          ...(approvedCall ? { approvedCall: true as const } : {}),
          ...(folderCheck ? { folderCheck } : {}),
        };
      };
      try {
        const openConnection = async () => {
          if (access.credential === "brokered")
            throw new PluginRefusedError(
              `${row.title} can't be read before the approval card with a brokered account, so nothing was done.`,
              null,
            );
          const currentService = sourceService ? await verifyService() : null;
          await verifyActor();
          const opened = await connectionTokenFor(
            row,
            entry,
            input.credentialActorId ?? input.actorId,
            access,
            null,
          );
          earlyToken = { ...opened, at: Date.now() };
          // #1081 : après un dépôt, la liste contient le fichier que cet appel
          // vient de créer. Conserver le signal de tout appel déjà répondu,
          // même si le contrôle a refusé le dépôt avant consommation de l'accord.
          // Seule la porte compare l'empreinte et restitue le résultat.
          const call = currentApprovalContext();
          if (options.approvalGate && depotFichiers && call) {
            [answeredUpload] = await database
              .select({
                folderCheck: sql<
                  string | null
                >`${approvalRequests.action}->'args'->>'folderCheck'`,
                mayHaveUploaded: sql<boolean>`${approvalRequests.consumedAt} IS NOT NULL
                  AND COALESCE(${approvalRequests.result}->>'error', '') NOT IN ${REFUS_AVANT_RESERVATION}`,
              })
              .from(approvalRequests)
              .where(
                and(
                  eq(approvalRequests.ownerUserId, input.actorId),
                  eq(approvalRequests.runId, call.runId),
                  eq(approvalRequests.toolCallId, call.toolCallId),
                  isNotNull(approvalRequests.result),
                ),
              )
              .limit(1);
            if (!answeredUpload)
              [approvedUpload] = await database
                .select({
                  folderCheck: sql<
                    string | null
                  >`${approvalRequests.action}->'args'->>'folderCheck'`,
                })
                .from(approvalRequests)
                .where(
                  and(
                    eq(approvalRequests.ownerUserId, input.actorId),
                    eq(approvalRequests.runId, call.runId),
                    eq(approvalRequests.toolCallId, call.toolCallId),
                    inArray(approvalRequests.status, ["approved", "consumed"]),
                    isNull(approvalRequests.result),
                  ),
                )
                .limit(1);
          }
          if (options.approvalGate && creationDocs && call) {
            const [repondue] = await database
              .select({
                partial: sql<boolean>`(${approvalRequests.action}->'args'->>'titleCheck') IS NOT NULL`,
                consommee: sql<boolean>`${approvalRequests.consumedAt} IS NOT NULL`,
                erreur: sql<
                  string | null
                >`${approvalRequests.result}->>'error'`,
              })
              .from(approvalRequests)
              .where(
                and(
                  eq(approvalRequests.ownerUserId, input.actorId),
                  eq(approvalRequests.runId, call.runId),
                  eq(approvalRequests.toolCallId, call.toolCallId),
                  isNotNull(approvalRequests.result),
                ),
              )
              .limit(1);
            // #1046 (revues de la PR 1699) : la création a pu partir, comme `mayHaveUploaded` pour
            // un dépôt (`creationPeutEtreFaite`).
            if (repondue)
              answeredCreation = {
                partial: repondue.partial,
                mayHaveCreated: creationPeutEtreFaite(repondue),
              };
          }
          if (
            options.approvalGate &&
            creationDocs &&
            call &&
            !answeredCreation
          ) {
            const [validee] = await database
              .select({
                parentAccess: sql<
                  string | null
                >`${approvalRequests.action}->'args'->>'parentAccess'`,
                partial: sql<boolean>`(${approvalRequests.action}->'args'->>'titleCheck') IS NOT NULL`,
              })
              .from(approvalRequests)
              .where(
                and(
                  eq(approvalRequests.ownerUserId, input.actorId),
                  eq(approvalRequests.runId, call.runId),
                  eq(approvalRequests.toolCallId, call.toolCallId),
                  inArray(approvalRequests.status, ["approved", "consumed"]),
                  isNull(approvalRequests.result),
                ),
              )
              .limit(1);
            if (validee)
              approvedCreation = {
                parentAccess:
                  typeof validee.parentAccess === "string"
                    ? validee.parentAccess
                    : null,
                partial: validee.partial === true,
              };
          }
          return {
            ...(await etatDeLAppel()),
            ...(answeredUpload ? { answeredUpload } : {}),
            ...(approvedUpload ? { approvedUpload } : {}),
            ...(answeredCreation ? { answeredCreation } : {}),
            ...(approvedCreation ? { approvedCreation } : {}),
            url: effectiveUrl(row, entry),
            ...(opened.token ? { token: opened.token } : {}),
            ...(currentService ? { sourceService: currentService } : {}),
            // Escouade (#379) : l'arrêt du tour coupe aussi la lecture d'avant la carte.
            ...(input.signal ? { signal: input.signal } : {}),
            // Escouade (#1051) : la personne dont l'agenda est lu avant la carte, celle du jeton.
            actorId: input.credentialActorId ?? input.actorId,
          };
        };
        // #569, #650 : créer, déplacer ou copier une page Notion lit sa destination pour la carte.
        const readDestination =
          options.approvalGate && entry?.key === "notion"
            ? notionDestinationReader(toolName)
            : undefined;
        if (readDestination) {
          destination = await readDestination(vendorArgs, openConnection);
        } else {
          shownRead = await transportFor(access.transport).readBeforeApproval?.(
            toolName,
            vendorArgs,
            Object.assign(openConnection, { etatDeLAppel }),
          );
        }
      } catch (error) {
        await recordCallFailed(error);
        throw error;
      }
      if (shownRead && "refusal" in shownRead) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            decision: { ...decided.decision, carriedOut: false },
            // #1439 (revue de la PR 1440) : une création Docs validée, relue à sa reprise, est
            // refusée après l'accord, pas avant la carte.
            refusal:
              approvedCreation || approvedCall
                ? "after_approval_read"
                : "before_approval_read",
          },
        });
        throw new PluginRefusedError(shownRead.refusal, null);
      }
      if (shownRead) {
        vendorArgs = shownRead.args;
        await refuseNotShown(vendorArgs);
      }

      /*
       * Escouade (#232, point 2, tranché le 7 décembre 2026) : un envoi que la porte des
       * validations reconnaît (envoyer, partager, publier, un identifiant) ne s'ouvre jamais sur une
       * carte qui masquerait un secret : « Autoriser une fois » l'enverrait en clair. Refusé ici,
       * avant elle, quelle que soit la règle qui s'appliquerait, comme `notShownWholeRefusal` plus
       * haut. Un texte long n'est pas refusé : la carte le montre en entier dans Escouade.
       */
      /*
       * THE APPROVAL GATE IS ASKED UNDER THE APP'S ID TOO, for a brokered row whose app has an
       * answering row. Rules are written against the app — the Shared default is `${appId}/*`
       * scoped to the app's id — so a write granted through a duplicate row has to be judged as
       * the app's, or it matches no rule and walks past the ask an administrator set. `target`
       * still names the dialled row, which is what the call itself goes to; every other row is
       * asked about exactly as before.
       */
      const gateApp = access.credential === "brokered" ? app : null;
      /*
       * Escouade (#232, revue de la PR 451) : l'action telle que la porte la juge et que sa carte la
       * reclasse (`recognizedSend` dans `publicApproval`), bâtie une seule fois. Le refus ci-dessous
       * et la porte reçoivent le même objet : la catégorie lit aussi l'adresse du serveur, l'id de
       * l'application d'un courtier et la marque « destructive », et un refus qui classait l'appel
       * sur moins que la porte laissait passer à sa carte un secret qu'elle masquait.
       */
      const depotSurOrdinateur =
        toolName === "save_file_to_computer" &&
        access.ownCredential &&
        (access.transport === "microsoft-graph" ||
          access.transport === "lasuite-drive" ||
          access.transport === "google-drive-rest");
      const gateCandidate = {
        /*
         * Whether this is a reviewed read of the person's own app: an app they connected with their
         * own account, and a tool a reviewed read list names (`reviewedRead`). A label is not enough
         * here, though a check-in trusts one: a task's conversation lets this, and only this, run
         * unasked. Chat judges the call by `effect` alone, as before.
         */
        ...(access.ownCredential &&
        advertised[0] &&
        reviewedRead(entry, toolName, advertised[0])
          ? { ownConnectionRead: true as const }
          : {}),

        ...(depotSurOrdinateur ? { writesToComputer: true as const } : {}),
        actorId: input.actorId,
        botId: input.botId,
        toolRef: gateApp ? `${gateApp.id}/${toolName}` : input.ref,
        effect,
        scope: gateApp ? gateApp.id : serverId,
        args: vendorArgs,
        target: { serverId, toolName, url: row.url, effect },
        ...(destination ? { notionDestination: destination } : {}),
        ...(depotFichiers && shownRead?.driveFolderDigest
          ? { driveFolderDigest: shownRead.driveFolderDigest }
          : {}),
        ...(gristAddScope ? { gristAddScope } : {}),
        ...(gristUpdate && writeOrganization
          ? { gristOrganizationId: writeOrganization }
          : {}),
        ...(gristUpdate && !gristByService
          ? { gristInstance: true as const }
          : {}),
        /*
         * WHICH MAILBOX, where the person holds more than one. It is part of what the gate
         * compares and stores, so an approval, a denial or "Always allow here" for one account
         * never answers for another, and the card says which account it is asking about.
         */
        ...(pinned && pinned.among > 1 ? { account: pinned.label } : {}),
        // The app marked this tool destructive when it was listed: it asks as deleting does.
        ...(advertised[0]?.destructive ? { destructive: true as const } : {}),
      };
      if (
        options.approvalGate &&
        recognizedSend(gateCandidate) &&
        hidesSecret(vendorArgs)
      ) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            decision: { ...decided.decision, carriedOut: false },
            refusal: "secret_hidden_on_card",
          },
        });
        throw new PluginRefusedError(SECRET_HIDDEN_ON_CARD, null);
      }
      /*
       * Escouade (#485, suite de #232) : la carte d'un envoi reconnu montre ses textes en entier,
       * mais pas plus d'éléments par liste ou de champs, ni plus de niveaux d'imbrication, que ses
       * limites (`shared/approval-card-limits.ts`) : un 21e destinataire n'y figurerait pas.
       * « Autoriser une fois » l'enverrait quand même. Refusé ici, avant elle, quelle que soit la
       * règle, comme un secret ci-dessus ; la phrase au collègue IA dit les mêmes limites que la
       * carte, lues à la même source. L'étiquette de version que le serveur ajoute (`VERSION_ARG`)
       * compte comme un champ : la carte la montre, et elle relit l'action en base, où `jsonb`
       * range les clés par longueur. Mise à part, elle pourrait y passer devant un champ du modèle
       * et le pousser hors de la carte (revue de la PR 748).
       */
      if (
        options.approvalGate &&
        recognizedSend(gateCandidate) &&
        !shownWholeOnSendCard(vendorArgs)
      ) {
        await recordAuditEvent(auditStore, {
          eventType: "mcp.call_rejected",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          payload: {
            ...decided,
            decision: { ...decided.decision, carriedOut: false },
            refusal: "cut_on_card",
          },
        });
        throw new PluginRefusedError(CUT_ON_CARD, null);
      }

      /*
       * A write that sends content to other people asks the owner first, whatever their general
       * approvals switch says. Pending throws the check's own wait, which a headless turn and the
       * open chat both turn into a paused tool call; denied is a refusal like any other.
       */
      const share =
        effect === "write" &&
        options.privateShareCheck &&
        /*
         * ONE ASK FOR ONE SEND. The approval gate below asks about every send, share and post on the
         * safety policy's own floor, with what it sends, whatever any rule says. Asking here as well
         * put two cards in front of the person for one message.
         */
        !(
          options.approvalGate &&
          safetyRequirement({
            actorId: input.actorId,
            botId: input.botId,
            toolRef: input.ref,
            effect,
            scope: serverId,
            args: vendorArgs,
            ...(advertised[0]?.destructive
              ? { destructive: true as const }
              : {}),
          })
        )
          ? shareTargetOf(serverId, toolName, vendorArgs)
          : null;
      if (share && options.privateShareCheck) {
        const shareVerdict = await options.privateShareCheck({
          ownerUserId: input.actorId,
          botId: input.botId,
          audience: share.audience,
          content: share.content,
          origin: { kind: "unknown" },
          // The approval gate below is asked about this same send, with its arguments, and its card
          // shows all of them (Escouade, #232).
          ...(options.approvalGate
            ? { gatedNext: true as const, shownArgs: vendorArgs }
            : {}),
        });
        /*
         * Escouade (#458) : déjà parti, une fois, sur l'accord du propriétaire. Rien ne repart, et ce
         * n'est pas un refus : aucune ligne `mcp.call_rejected`, que la colonne lirait « refusé »
         * pour un contenu parti. Escouade (#471) : ou peut-être parti. Ni le modèle ni la conversation
         * n'y lisent la marque de refus (`PrivateShareSentError`).
         */
        if (shareVerdict.status === "sent")
          throw new PrivateShareSentError(shareVerdict.message);
        if (shareVerdict.status !== "allowed") {
          await recordAuditEvent(auditStore, {
            eventType: "mcp.call_rejected",
            targetType: "mcp_tool",
            targetId: input.ref,
            ...(input.initiator ? { initiator: input.initiator } : {}),
            payload: {
              ...decided,
              decision: { ...decided.decision, carriedOut: false },
              // Escouade (#217, #441) : `private_share_denied` pour le seul refus du propriétaire ; les
              // autres refus disent leur raison (`PRIVATE_SHARE_DENIALS`), sans prêter de refus à
              // personne.
              /*
               * Escouade (#511, point 5) : le même appel rejoué après l'accord du propriétaire, avant
               * sa reprise, n'attend plus le propriétaire, qui a répondu : il attend la reprise.
               */
              refusal:
                shareVerdict.status === "pending"
                  ? shareVerdict.alreadyAllowed
                    ? "private_share_awaiting_resume"
                    : "private_share_pending"
                  : shareVerdict.refusal
                    ? PRIVATE_SHARE_DENIALS[shareVerdict.refusal]
                    : "private_share_denied",
            },
          });
          // A pending share outside any run that can wait says so and sends nothing.
          if (shareVerdict.status === "pending" && currentApprovalContext())
            throw shareVerdict.suspension;
          throw new PluginRefusedError(shareVerdict.message, null);
        }
      }

      /*
       * A SHARED ACCOUNT ANSWERS TO WHOEVER CAN STEER THE BOT, and that is checked on every call.
       *
       * The grant says this Bot may use the app; it says nothing about who may reach the Bot. A
       * Shared app acts as one team account for everyone, so a Bot opened to more people than an
       * administrator approved would hand that account to all of them. The gate decides that here,
       * at call time, so an audience widened a moment ago is caught on its next call. With no gate
       * wired there is nothing that can answer the question, and the call is refused rather than
       * assumed safe.
       */
      /*
       * DECIDED ON, AND KEYED BY, THE APP'S ANSWERING ROW — never the dialled one. A duplicate row
       * at a Shared app's url saying `personal` must not take the call round this gate, and an
       * approval is a fact about the app, so it is asked for under the app's id whichever row the
       * grant happens to name. `gatedMode` then travels to {@link connectionTokenFor}, which
       * refuses if the account it resolves is not the one this gate was decided about.
       */
      const gatedMode: AccountMode | null =
        access.credential !== "brokered"
          ? null
          : app?.accountMode === "shared"
            ? "shared"
            : "personal";
      if (gatedMode === "shared" && app) {
        const verdict = options.sharedUse
          ? await options.sharedUse({
              botId: input.botId,
              serverId: app.id,
              title: row.title,
              actorId: input.actorId,
              ...(input.initiator ? { initiator: input.initiator } : {}),
            })
          : {
              allowed: false as const,
              message: `${row.title} is shared, and ${productName()} can't check who may use it, so it wasn't called.`,
            };
        if (!verdict.allowed) {
          await recordAuditEvent(auditStore, {
            eventType: "mcp.call_rejected",
            targetType: "mcp_tool",
            targetId: input.ref,
            ...(input.initiator ? { initiator: input.initiator } : {}),
            payload: {
              ...decided,
              decision: { ...decided.decision, carriedOut: false },
              refusal: verdict.refusal ?? "shared_audience",
            },
          });
          throw new PluginRefusedError(verdict.message, null);
        }
      }

      /** Un refus avant envoi, avec le motif que le registre garde. */
      const refusedRow = (refusal: RecordedRefusal, reason: string) => ({
        eventType: "mcp.call_rejected" as const,
        targetType: "mcp_tool",
        targetId: input.ref,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          ...decided,
          decision: { ...decided.decision, carriedOut: false },
          refusal,
          reason,
        },
      });
      const addCall = gristAdd && currentApprovalContext();
      if (
        gristAdd &&
        (!options.approvalGate ||
          !gristAddScope ||
          !addCall ||
          (input.threadId && input.threadId !== addCall.threadId))
      )
        throw new ApprovalRefusedError(
          "Impossible de vérifier l'accord d'ajout dans cette conversation. Rien n'a été ajouté.",
        );
      // #1286. Ne pas remplacer l'expéditeur d'une carte par celui d'une
      // nouvelle boîte. Lors d'une reprise ou d'un rejeu direct, garder la
      // valeur initiale pour la porte et vérifier le coffre au transport.
      let mailSender: string | undefined;
      let existingMailDraft = false;
      if (
        access.transport === "messagerie" &&
        usesMailSender(input.ref) &&
        options.approvalGate
      ) {
        const call = currentApprovalContext();
        const [previous] = call
          ? await database
              .select({
                sender: sql<
                  string | null
                >`${approvalRequests.action}->>'mailSender'`,
              })
              .from(approvalRequests)
              .where(
                and(
                  eq(approvalRequests.ownerUserId, input.actorId),
                  eq(approvalRequests.runId, call.runId),
                  eq(approvalRequests.toolCallId, call.toolCallId),
                  sql`${approvalRequests.action}->>'toolRef' = ${input.ref}`,
                ),
              )
              .limit(1)
          : [];
        try {
          if (previous && !previous.sender)
            throw new PluginRefusedError(
              "Cette ancienne demande ne précise pas l'expéditeur. Demandez une nouvelle proposition.",
              null,
            );
          existingMailDraft = Boolean(previous && toolName === "create_draft");
          mailSender =
            previous?.sender ?? (await expediteurPourCarte(input.actorId));
        } catch (error) {
          await recordCallFailed(error);
          throw error;
        }
      }
      const approval = await options
        .approvalGate?.({
          ...gateCandidate,
          ...(mailSender ? { mailSender } : {}),
          ...(existingMailDraft ? { existingMailDraft: true as const } : {}),
          continuation: currentApprovalContext(),
          declined: refusedRow("person_declined", DECLINED_BY_PERSON),
        })
        ?.catch(async (error: unknown) => {
          /*
           * Turned away at the gate: an equivalent call the person denied earlier in this conversation,
           * or one already waiting for them. On the trail like any other refusal. A call that has to
           * come again through a conversation, and the same call answered already, refuse nothing new.
           */
          if (
            error instanceof ApprovalRefusedError &&
            !(error instanceof ApprovalNeedsConversationError) &&
            !(error instanceof ApprovalAlreadyAnsweredError)
          )
            await recordAuditEvent(
              auditStore,
              refusedRow("approval", error.message),
            );
          throw error;
        });
      if (gristAdd && !approval && !approvalBeingCarriedOut())
        throw new ApprovalRefusedError(
          "L'ajout exige un accord pour cette demande. Rien n'a été ajouté.",
        );
      /*
       * Escouade (#696) : la personne a repris l'action et l'a faite elle-même (« Vous laisser la
       * main »). La porte rend alors la phrase de la reprise, au premier retour comme à la relecture
       * de la carte : une chaîne du produit, pas un résultat de l'application. Rien n'en vient, donc
       * rien n'est à revérifier, ni le service de la source ni les organisations Grist, et rien ne
       * part : l'action n'est pas rejouée. Lue comme un résultat, elle n'avait pas d'organisations,
       * et le registre écrivait un refus de service (`other_service`) pour un geste de la personne.
       * Le registre garde sa décision (`approval.person_decided`, `handled`), et la conversation
       * reçoit la phrase telle quelle (`grantedTools`, `tools.ts`).
       */
      if (
        approval &&
        "replay" in approval &&
        typeof approval.replay === "string" &&
        doneByPerson(approval.replay)
      )
        return {
          text: HANDLED_BY_PERSON,
          isError: false,
          handledByPerson: true,
        };
      const connexionLocale = async () => {
        const [compte] = await database
          .select({ id: credentialRows.id, retrait: credentialRows.revokedAt })
          .from(mcpUserCredentials)
          .innerJoin(
            credentialRows,
            eq(credentialRows.id, mcpUserCredentials.credentialId),
          )
          .where(
            and(
              eq(mcpUserCredentials.serverId, serverId),
              eq(mcpUserCredentials.userId, opensAs),
            ),
          )
          .limit(1)
          .catch(async (error: unknown) => {
            await recordCallFailed(error);
            throw error;
          });
        return {
          compte,
          motif: !compte ? "absente" : compte.retrait ? "revoquee" : null,
        } as const;
      };
      // #1095 : une fois l'accord pris, la reprise concurrente s'efface.
      // L'appel direct clôt aussi son permis quand le transport lève. Seul
      // le refus typé de Grist atteste que l'écriture n'a pas eu lieu.
      const closeFailedGristWrite = async (error: unknown) => {
        if ((gristUpdate || gristAdd) && approval && !("replay" in approval))
          await approval.complete(
            error instanceof GristWriteRefusal
              ? new ApprovalRefusedError(error.message, error.outcome)
              : new ApprovalRefusedError(OUTCOME_UNKNOWN),
          );
      };
      const beforeSend = async (check: () => Promise<unknown>) => {
        try {
          await check();
        } catch (error) {
          await closeFailedGristWrite(error);
          throw error;
        }
      };
      // La carte a pu rester ouverte pendant un changement de service. Un résultat
      // déjà exécuté est lui aussi une lecture pour la personne qui le reçoit.
      if (approval) await beforeSend(verifyActor);
      if (approval && sourceService) await beforeSend(verifyService);
      if (approval && "replay" in approval) {
        // À la racine, la lecture du dossier n’a pas ouvert la connexion.
        // Vérifier son retrait localement, sans redemander de jeton.
        if (depotFichiers && !earlyToken && (await connexionLocale()).motif) {
          const raison =
            "La connexion à Fichiers a été retirée. Le reçu reste indisponible. Le dépôt n’a pas été répété.";
          await recordAuditEvent(
            auditStore,
            refusedRow("connection_removed", raison),
          );
          throw new PluginRefusedError(raison, null);
        }
        // #696, #1181 : la porte associe les reçus d'ajout vérifiés à leur
        // carte. Un texte seul ne peut pas hériter de l'organisation actuelle.
        if (gristAdd && typeof approval.replay === "string") {
          if (gristByService) return rejectService(unauthorizedGristReceipt);
          throw new ApprovalAlreadyAnsweredError(GRIST_RECEIPT_UNAVAILABLE);
        }
        // #1085 : à la racine aussi, sans lecture de dossier, la reprise garde
        // le reçu de vendorAnswer. Seule son enveloppe de succès fait foi.
        // La porte a déjà refusé les erreurs. Un appel direct garde son objet.
        // #1093 : la chaîne de vendorAnswer ne porte pas l’organisation. Pour
        // une écriture déjà exécutée, prepareWrite a revérifié le périmètre
        // de la carte. Seule cette organisation est à contrôler à la sortie.
        // #1270. La reprise d'un événement garde aussi le texte déjà enveloppé.
        const answer = (
          (depotFichiers || answeredUpdate || input.ref === MICROSOFT_EVENT) &&
          typeof approval.replay === "string"
            ? {
                text: approval.replay,
                ...(writeOrganization
                  ? { gristOrganizations: [writeOrganization] }
                  : {}),
                isError: !isMarkedUntrusted(
                  approval.replay,
                  "connector result",
                ),
              }
            : approval.replay
        ) as {
          text: string;
          isError: boolean;
          note?: string;
          gristOrganizations?: readonly string[];
        };
        if (gristByService) return deliverGrist(answer);
        return sourceService
          ? { ...answer, recheckSourceService: true }
          : answer;
      }

      if (answeredUpdate)
        throw new ApprovalAlreadyAnsweredError(
          "La mise à jour Grist a déjà reçu une réponse. Elle n'a pas été répétée.",
        );
      if (answeredUpload)
        throw new ApprovalAlreadyAnsweredError(
          "This upload has already been answered. It was not repeated.",
        );
      if (answeredCreation)
        throw new ApprovalAlreadyAnsweredError(
          "This creation has already been answered. It was not repeated.",
        );

      /*
       * Escouade (#601) : la porte est passée, l'appel part. C'est seulement ici que l'accord
       * « Autoriser une fois » de la personne est dépensé : un appel qu'un don, une règle ou une
       * validation arrête plus haut le lui laisse, et une écriture validée part encore dessus.
       */
      // #1044 : respecter un résultat déjà acquis (relecture ci-dessus). Pour
      // un nouvel appel arrêté, garder l'accord et clore la validation en échec.
      const arretAvantEnvoi = () =>
        access.transport === "messagerie"
          ? messagerieAnnulee()
          : appelArrete("l'application");
      // #1044 : les droits, la règle et la validation viennent d'être relus.
      // Aucun accord à terminer ici. Un échec identique ne doit ni consommer
      // un accord à usage unique ni ouvrir le coffre. Le compte a pu changer,
      // même si la date de première connexion n'a pas bougé.
      const agenda =
        access.transport === "microsoft-graph" &&
        toolName === "list_events" &&
        effect === "read" &&
        access.credential === "person-oauth"
          ? input.echecAgenda
          : undefined;
      if (
        (input.refusOAuth || agenda?.precedent) &&
        !approval &&
        !input.signal?.aborted &&
        effect === "read" &&
        access.credential === "person-oauth"
      ) {
        const { compte, motif } = await connexionLocale();
        if (
          compte &&
          !compte.retrait &&
          compte.id === agenda?.precedent?.connexion &&
          !input.signal?.aborted
        ) {
          const { motif } = agenda.precedent;
          const raison =
            motif === "calendar_timeout"
              ? "La lecture de l’agenda Microsoft 365 a déjà dépassé le délai. Escouade ne l’a pas relancée."
              : "Microsoft 365 a déjà refusé cette lecture de l'agenda. Escouade ne l'a pas relancée. Les créneaux restent à vérifier.";
          await recordAuditEvent(auditStore, refusedRow(motif, raison));
          throw new PluginRefusedError(`${raison} ${REPLI_AGENDA}`, null);
        }
        if (motif === input.refusOAuth && !input.signal?.aborted) {
          const raison =
            "La connexion reste nécessaire. Escouade n'a pas relancé cette lecture.";
          await recordAuditEvent(
            auditStore,
            refusedRow("connection_unchanged", raison),
          );
          throw new PluginRefusedError(raison, null, motif);
        }
      }
      if (input.signal?.aborted) {
        const { text, isError } = arretAvantEnvoi();
        await beforeSend(() => recordCallFailed(new Error(text)));
        if (gristAdd || gristUpdate) {
          const refusal = new GristWriteRefusal(text, "blocked");
          await closeFailedGristWrite(refusal);
          throw refusal;
        }
        await approval?.complete({ text, isError });
        return { text, isError };
      }
      try {
        await input.beforeVendorCall?.();
      } catch (error) {
        await closeFailedGristWrite(error);
        throw error;
      }

      /*
       * Attempt first, record second.
       *
       * The row now says what HAPPENED rather than what was permitted. It used to be written here,
       * before the two lines below, which meant a call that died at the vendor left `call_succeeded`
       * behind it — and a per-person connector fails at exactly these two lines: no connection for
       * the asker, a refresh token the vendor no longer accepts, an API not enabled for the project.
       * Every one of those was invisible, and worse than invisible, because the trail asserted the
       * opposite.
       *
       * `isError` counts as a failure. A vendor that answers the protocol correctly to say the tool
       * itself failed has not completed the call, and a reader counting successes should not be told
       * it did.
       */
      /** How the vendor refused the account, where it did: see below the catch. */
      let refused: "account" | "action" = "account";
      /** The vendor identity the call went out as, for the broker to be asked about below. */
      let reachedVendorAs: string | undefined;
      let completing = false;
      try {
        /*
         * Escouade (#73) : le jeton ouvert pour la lecture d'avant la carte ressert s'il a moins
         * d'une minute. Le renouveler encore consommerait un jeton de rafraîchissement de plus pour
         * un même appel. La minute est une garde : aujourd'hui la validation ne s'attend pas dans cet
         * appel (elle le suspend, et la reprise rouvre le jeton), donc il a toujours quelques
         * millisecondes ; si un jour elle s'y attendait, un jeton plus vieux serait rouvert.
         */
        const {
          token,
          vendorUserId,
          connectedAt,
          oauthCredentialId,
          oauthScope,
        } =
          earlyToken && Date.now() - earlyToken.at < EARLY_TOKEN_MAX_AGE_MS
            ? earlyToken
            : await connectionTokenFor(
                row,
                entry,
                input.credentialActorId ?? input.actorId,
                access,
                gatedMode,
              );
        /*
         * THE PICKED ACCOUNT MUST BE FILED UNDER THE PERSON THIS CALL OPENS. It was read from that
         * person's own rows, so this holds by construction; it is checked again against the id the
         * connection row names, so no row of anybody else's can ever be the account a call runs in.
         */
        if (
          pinned &&
          vendorUserId !== undefined &&
          !filedUnderPerson(pinned.vendorUserId, vendorUserId)
        ) {
          throw new PluginRefusedError(
            `That ${row.title} account isn't yours, so nothing was done.`,
            null,
          );
        }
        const runsAs =
          pinned && vendorUserId !== undefined
            ? pinned.vendorUserId
            : vendorUserId;
        const origin = currentApprovalContext();
        const docsThread = input.reviewDocs
          ? input.threadId
          : origin?.toolName === "mcp__lasuite-docs__read_document" &&
              (!input.threadId || input.threadId === origin.threadId)
            ? origin.threadId
            : undefined;
        const docs =
          docsThread &&
          input.ref === READ_DOCS &&
          access.transport === "lasuite-docs" &&
          effect === "read" &&
          oauthCredentialId
            ? await docsScope(context, {
                threadId: docsThread,
                actorId: input.actorId,
              })
            : undefined;
        const scope =
          docs &&
          docs.botId === input.botId &&
          docs.credentialId === oauthCredentialId
            ? docs.scope
            : undefined;
        if (input.reviewDocs && (!scope || scope !== input.reviewDocs.scope)) {
          // #1338. Rien n'est parti vers Docs : un refus, pas un échec. Le
          // catch ne l'inscrit pas une seconde fois en `mcp.call_failed`.
          const raison = "Cette transcription n’est plus disponible.";
          await recordAuditEvent(
            auditStore,
            refusedRow("docs_scope_changed", raison),
          );
          scopeRefusal = new PluginRefusedError(raison, null);
          throw scopeRefusal;
        }
        const vendor =
          injectedVendor ?? transportFor(access.transport).callTool;
        /*
         * A READ THAT FAILED FOR A REASON THAT PASSES IS TRIED AGAIN HERE, before the Bot hears of
         * it, and a write never is: a write that timed out may have landed. Here rather than around
         * the whole call, so the grant, the policy and the approval above are settled once, and the
         * trail gets one row for what finally happened. See `../transient`.
         */
        const saveFileToComputer = depotSurOrdinateur
          ? await options.prepareComputerFile?.({
              actorId: input.actorId,
              botId: input.botId,
              initiator: input.initiator,
            })
          : undefined;
        const callVendor = async () => {
          // Une nouvelle tentative réseau peut suivre un changement de service.
          const currentService = sourceService ? await verifyService() : null;
          const grist = gristByService
            ? await gristConnection().catch((error) => {
                if (gristUpdate || gristAdd)
                  throw new GristWriteRefusal(
                    "Les droits Grist ne sont plus vérifiables. Rien n'a été écrit.",
                    "blocked",
                  );
                throw error;
              })
            : {};
          await verifyActor();
          // Dernier contrôle après les attentes (accord, compte, service), à
          // chaque tentative. Une écriture déjà partie garde son vrai résultat.
          if (input.signal?.aborted) {
            if (gristAdd || gristUpdate)
              throw new GristWriteRefusal(arretAvantEnvoi().text, "blocked");
            return arretAvantEnvoi();
          }
          return vendor(
            {
              url: effectiveUrl(row, entry),
              token,
              tokenHeader: tokenHeaderFor(entry),
              ...(currentService ? { sourceService: currentService } : {}),
              ...grist,
              ...(gristByService && (gristUpdate || gristAdd)
                ? { reloadGristServices }
                : {}),
              ...(gristAddScope ? { gristAddScope } : {}),
              ...(mailSender ? { mailSender } : {}),
              ...(saveFileToComputer ? { saveFileToComputer } : {}),
              actorId: runsAs ?? input.credentialActorId ?? input.actorId,
              ...(pinned?.accountId && runsAs !== undefined
                ? { accountId: pinned.accountId }
                : {}),
              botId: input.botId,
              threadId: input.threadId ?? currentApprovalContext()?.threadId,
              ...(input.signal ? { signal: input.signal } : {}),
            },
            /*
             * THE NAME THE VENDOR KNOWS, WHICH IS THE ONLY ONE IT WILL ANSWER TO. `toolName` is this
             * deployment's half of the ref and is what the model was offered; Arcade is called by the
             * qualified name its listing gave. They are the same string for every other transport,
             * which is what the fallback records rather than papers over — see
             * {@link mcpTools.vendorName}.
             *
             * FALLING BACK TO `toolName` RATHER THAN REFUSING, because a row this read did not find
             * is not an unknown action: `classifyTool` above is built to decide on an app whose
             * listing predates its catalogue entry, and the call goes on to the vendor to be judged
             * there. The fallback is reached only for an action with no recorded row at all, and for
             * those two names were never distinct.
             */
            advertised[0]?.vendorName ?? toolName,
            vendorArgs,
          );
        };
        /*
         * Escouade (#350) : le signal de l'appel, que le bouton Stop fait tomber avec le tour. Une
         * lecture arrêtée n'est pas relancée.
         */
        const result =
          effect === "read"
            ? await withReadRetries(callVendor, undefined, input.signal)
            : await callVendor();
        if ((gristAdd || gristUpdate) && isBlockedGristWrite(result))
          throw new GristWriteRefusal(result.text, "blocked");
        if (
          agenda &&
          result.isError &&
          oauthCredentialId &&
          !input.signal?.aborted &&
          (result.calendarAccessDenied || result.calendarTimedOut)
        ) {
          agenda.retenir({
            connexion: oauthCredentialId,
            motif: result.calendarAccessDenied
              ? "calendar_access_denied"
              : "calendar_timeout",
          });
        }
        await recordAuditEvent(auditStore, {
          eventType: result.isError ? "mcp.call_failed" : "mcp.call_succeeded",
          targetType: "mcp_tool",
          targetId: input.ref,
          ...(input.initiator ? { initiator: input.initiator } : {}),
          /*
           * The vendor's own words, when it is reporting a failure.
           *
           * Only on the failure branch, and this is the whole point of the distinction. A successful
           * result is somebody's data — a file listing, a document — and it has no business in an
           * audit row that an administrator can read. An `isError` result is a message written for
           * whoever operates this deployment, and it is the most useful sentence available: Google
           * refuses the Drive MCP server with "The caller does not have permission", which named the
           * problem after a generic message had already cost a round of probing.
           *
           * Capped, because the failure branch is not a promise about length.
           *
           * Escouade (#472) : et le texte d'un tiers (serveur MCP distant, Composio, Arcade) suit la
           * règle du détail d'une erreur, son adresse retirée (`reportedFailureForTheTrail`).
           */
          payload: {
            ...decided,
            ...(result.isError
              ? {
                  failure: reportedFailureForTheTrail(
                    result.text,
                    access.transport,
                  ),
                }
              : {}),
            /*
             * Ce que l'appel a touché, par identifiants seulement (messages, événement, fichiers,
             * destinataires), quand le transport le dit. Le contenu, lui, ne vient jamais ici.
             */
            ...(result.identifiers ? { identifiers: result.identifiers } : {}),
          },
        });
        // Escouade (#651) : la note du connecteur suit, quand il en pose une (`McpCallResult.note`).
        const response = withMail(
          {
            text: result.text,
            isError: result.isError,
            ...(result.note ? { note: result.note } : {}),
            ...(gristByService && result.gristOrganizations
              ? { gristOrganizations: result.gristOrganizations }
              : {}),
          },
          mailOf(result),
        );
        const added =
          gristAdd && !result.isError && confirmedAdditionIds(result);
        const answer = added
          ? confirmedAddition(response, added)
          : gristUpdate && !result.isError && isConfirmedUpdate(result)
            ? confirmedUpdate(response)
            : withEvent(response, eventOf(result));
        completing = true;
        await approval?.complete(answer);
        /*
         * The one answer that leaves this block without returning: see below the catch. Thrown
         * from in here, the catch would write a second `mcp.call_failed` row about the same call.
         */
        if (!result.accountGone && !result.actionNotAllowed) {
          // La reprise d'une écriture par le service de validation doit
          // d'abord enregistrer le reçu exact. C'est elle qui en contrôle
          // ensuite la remise au fil, y compris si elle est interrompue.
          if (
            gristByService &&
            (gristUpdate || gristAdd) &&
            !approval &&
            approvalBeingCarriedOut()
          )
            return { ...answer, recheckSourceService: true };
          // Renvoyer la promesse sans l'attendre ici. Un refus de remise
          // ne doit pas inscrire un échec de l'écriture déjà constatée.
          if (gristByService && (!answer.isError || answer.gristOrganizations))
            return deliverGrist(answer);
          if (
            input.onReusableRead &&
            effect === "read" &&
            !answer.isError &&
            !approval &&
            !sourceService &&
            !gristByService &&
            advertised[0]
          ) {
            const check = localReadCheck(context, {
              ref: input.ref,
              server,
              tool: advertised[0],
              candidate: gateCandidate,
              ...(input.initiator ? { initiator: input.initiator } : {}),
              gatedMode,
              pinned,
              namedAccount,
              ...(vendorUserId ? { vendorUserId } : {}),
              ...(connectedAt ? { connectedAt } : {}),
              ...(oauthCredentialId ? { oauthCredentialId, oauthScope } : {}),
              scopeFor,
            });
            if (check)
              input.onReusableRead(async () => {
                if (!(await check())) return false;
                await verifyActor();
                return true;
              });
          }
          if (
            docsThread &&
            scope &&
            !answer.isError &&
            !input.signal?.aborted
          ) {
            const reading = docsReadingOf(result);
            if (input.reviewDocs) input.reviewDocs.receive(reading);
            else if (reading && origin) {
              /*
               * La lecture est déjà réussie et inscrite au registre. Une preuve qui ne s'enregistre
               * pas (base indisponible, délai, verrou) ne retire que le raccourci de relecture :
               * levée ici, elle atteindrait le catch, qui inscrirait un second `mcp.call_failed`
               * pour le même appel et rendrait au collègue IA un échec que Docs n'a pas donné.
               */
              try {
                await saveDocsReading(context, docsThread, {
                  toolCallId: origin.toolCallId,
                  documentId: reading.documentId,
                  scope,
                  fingerprint: reading.fingerprint,
                  first: reading.first,
                  last: reading.last,
                  hasTimestamps: reading.passages
                    .slice(reading.first - 1, reading.last)
                    .some(({ time }) => time !== null),
                });
              } catch {
                // Sans preuve, pas de raccourci : la lecture reste réussie.
              }
            }
          }
          return sourceService || gristByService
            ? { ...answer, recheckSourceService: true }
            : answer;
        }
        refused = result.accountGone ? "account" : "action";
        reachedVendorAs = runsAs;
      } catch (error) {
        /*
         * Recorded, then rethrown unchanged. The caller's behaviour is unaffected — what changes is
         * that the failure now exists in the trail, which is where somebody asking "is this connector
         * working" looks. The vendor's own sentence is kept, since for a 403 that is the sentence
         * naming which API is not enabled.
         *
         * Capped like the `isError` branch above, and for the same reason: parts of this sentence
         * came from the vendor, and a failure is not a promise about length.
         */
        try {
          await recordCallFailed(error);
        } finally {
          // Un échec du registre ne laisse pas le permis ouvert. Une panne
          // de la clôture elle-même ne donne pas une seconde réponse.
          if (!completing) {
            await closeFailedGristWrite(error);
            // Sur le chemin direct, aucun exécuteur ne clôt la carte à notre place.
            const mail = mailOf(error);
            if (
              approval &&
              !("replay" in approval) &&
              error instanceof PluginRefusedError &&
              (input.ref === "messagerie/create_draft" ||
                (input.ref === "messagerie/send_mail" &&
                  mail?.outcome === "not_sent"))
            )
              await approval.complete(
                withMail(new ApprovalRefusedError(error.message), mail),
              );
          }
        }
        throw error;
      }
      /*
       * WHETHER THE ACCOUNT IS GONE, OR ONLY THIS ACTION, AND ONLY THE FIRST ENDS THE ROW.
       *
       * Composio says its account is gone in so many words (`accountGone`). Arcade refuses one action
       * (`actionNotAllowed`) and the same answer covers a connection that is gone and one that holds
       * the app's other actions and not this one, approved one at a time. Ending the row for the
       * second would refuse every action the person did approve, so the broker is asked about the
       * account itself, and the row ends only where it answers that nothing is held for the app.
       * An answer that cannot be had keeps the row: a row cleared on a guess is a connection every
       * screen then calls missing, and the next call that works says otherwise.
       *
       * AND IT IS ASKED UNDER THE VENDOR DEADLINE. This runs inside the Bot's tool call and only
       * chooses which words the card says, so a broker that never answers the question must not
       * hold the run: past {@link withVendorDeadline}'s bound the answer is one that cannot be had,
       * the row stays and the card offers Reconnect.
       */
      const toolkit = access.toolkit;
      const gone =
        refused === "account" ||
        (broker !== undefined &&
          broker !== null &&
          toolkit !== null &&
          toolkit !== undefined &&
          reachedVendorAs !== undefined &&
          (await withVendorDeadline(() =>
            broker.isConnected({
              account:
                gatedMode === "shared"
                  ? { holder: "deployment", vendorUserId: reachedVendorAs }
                  : {
                      holder: "person",
                      userId: input.credentialActorId ?? input.actorId,
                      vendorUserId: reachedVendorAs,
                    },
              toolkit,
            }),
          ).catch(() => true)) === false);
      /*
       * THE ACCOUNT IS GONE AT THE VENDOR, AND THE PERSON CAN PUT IT BACK FROM WHERE THEY ARE. The
       * only way here: every other answer returned inside the block and every throw left the catch.
       *
       * Recorded above as the failure it is, with the vendor's condition in the trail. Handed on as
       * a refusal carrying an app card rather than as the vendor's error, because nothing on this
       * deployment's rows knows the account is gone — the app reads as ready on every screen — and
       * the card is the one place the person is told, with Reconnect beside it. A Shared app's
       * account is the deployment's, so there the card says an administrator has to reconnect it.
       *
       * AND WHERE THE ACCOUNT IS GONE, THE ROW GOES, as it does when a confirm hears the same no
       * from the vendor: the row is
       * only the vendor's last answer, and one that outlived the account would go on reading
       * `ready` on every screen — `show_app_access` telling the model to use the app straight after
       * this card — and would make the connect route refuse a fresh connection until somebody
       * found Disconnect. Deleted, the app reads not connected for the person, or the team account
       * not connected for everybody, which is the truth and the state whose button fixes it. Like
       * the confirm's, the delete files no trail entry: nobody disconnected anything here.
       */
      /*
       * ONE OF SEVERAL ACCOUNTS GONE ENDS THAT ACCOUNT ONLY. The person still holds the others, so
       * the connection row stays and only the account the call ran in is forgotten; the next call
       * runs in their default, and the page lists what is left.
       */
      let othersRemain = false;
      if (gone && pinned && access.toolkit && gatedMode !== "shared") {
        const held = await accounts.rowsFor(access.toolkit, opensAs);
        const ended = held.find(
          (candidate) =>
            candidate.vendorUserId === pinned?.vendorUserId &&
            candidate.accountId === (pinned?.accountId ?? ""),
        );
        othersRemain = held.length > 1 && ended !== undefined;
        if (othersRemain && ended) {
          await database
            .delete(brokeredAccounts)
            .where(eq(brokeredAccounts.id, ended.id));
          await accounts.settleDefault(access.toolkit, opensAs);
        }
      }
      if (
        gone &&
        !othersRemain &&
        access.credential === "brokered" &&
        access.toolkit
      )
        await database
          .delete(brokeredConnections)
          .where(
            gatedMode === "shared"
              ? and(
                  eq(brokeredConnections.provider, brokerProvider),
                  eq(brokeredConnections.app, access.toolkit),
                  eq(brokeredConnections.holder, "deployment"),
                )
              : and(
                  eq(brokeredConnections.provider, brokerProvider),
                  eq(brokeredConnections.app, access.toolkit),
                  eq(brokeredConnections.holder, "person"),
                  eq(
                    brokeredConnections.userId,
                    input.credentialActorId ?? input.actorId,
                  ),
                ),
          );
      throw new PluginRefusedError(
        connectAppRefusal({
          serverId: row.id,
          title: row.title,
          /*
           * The same card either way, and the words say which. An account still connected that
           * does not allow this action is put right by the same Reconnect, which asks for
           * everything the app needs.
           */
          message: gone
            ? gatedMode === "shared"
              ? `The shared ${row.title} account is no longer connected, so this wasn't done. Ask an admin to reconnect it.`
              : othersRemain && pinned
                ? `Your ${row.title} account ${pinned.label} is no longer connected, so this wasn't done. Reconnect it, or ask again with another account.`
                : `Your ${row.title} account is no longer connected, so this wasn't done. Reconnect it and ask again.`
            : gatedMode === "shared"
              ? `The shared ${row.title} account doesn't allow this yet, so this wasn't done. Ask an admin to reconnect it.`
              : `Your ${row.title} account doesn't allow this yet, so this wasn't done. Reconnect it and ask again.`,
          reason: gatedMode === "shared" ? "shared" : "reconnect",
          at: new Date().toISOString(),
        }),
        null,
      );
    },
  };
}
