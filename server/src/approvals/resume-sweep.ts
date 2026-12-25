import { isDeepStrictEqual } from "node:util";
import {
  AVIS_DE_PANNE,
  OUTCOME_UNKNOWN,
  RESUME_CUT_OFF_REASON,
  RESUME_GAVE_UP_REASON,
} from "@openbot/shared/approval-outcomes";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { SUITE_WRITES_FR } from "@openbot/shared/tool-name-fr";
import { providerRefusalForPerson } from "@openbot/shared/provider-refusal";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { isThreadBusy } from "@openbot/toolkit/lease";
import {
  isTurnStopped,
  type TurnRunner,
  type TurnStoppedError,
} from "@openbot/toolkit/run-turn";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { headlessTurnRefusal } from "../admin/controls";
import type { RunAssertion } from "../agents/callback-token";
import type { AgentActor } from "../agents/profile-types";
import { inscrireLArret, routineArreteeParce } from "../agents/tour-arrete";
import {
  type AuditStore,
  DEPLOYMENT_INITIATOR,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import type { GroupConversations } from "../channels/group";
import type { ChannelStore } from "../channels/routes";
import { cutAtCodeUnits } from "../channels/text";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import {
  approvalRequests,
  channelThreads,
  groupMessages,
  responsibilityRuns,
  routineRuns,
  workItems,
} from "../db/schema";
import type { DeliveryScope } from "../delivery/types";
import {
  type Ecart,
  type EcartDeLaPersonne,
  type EtatDeLAction,
  etatDeLAction,
  repriseFermeeParce,
  suiteArreteeParce,
} from "../people/ecart";
import { PRIVATE_SHARE_EFFECT } from "../proactive/private-share";
import { BUSY_RETRY, type BusyRetry } from "../responsibilities/engine";
import type { ResponsibilityStore } from "../responsibilities/types";
import { MAX_RUN_ERROR } from "../routines/store";
import { ThreadNotFoundError } from "../runtime/local-thread-platform";
import type { DeadlineLine } from "../runtime/postgres-agent-runner";
import { type Repeating, repeatAfterEach } from "../work/loop";
import {
  DEFAULT_MAX_ATTEMPTS,
  type WorkItem,
  type WorkQueue,
} from "../work/queue";
import { CONNECTOR_ERROR_PREFIX } from "./outside-content";
import type { ApprovalResumeDependencies, ApprovalService } from "./service";
import { ApprovalNotFoundError, type ApprovalRecord } from "./types";
import { aPuAgir } from "./un-seul-tour";
import { reviewedMail } from "./mail";

/**
 * Escouade (#375) : combien de reprises sans demande un même passage clôt au plus. Une telle reprise
 * ne demande rien d'autre qu'une ligne au registre : le passage prend donc la suivante tout de suite.
 * La borne garde un passage court, en temps et en lectures, même si des centaines de reprises
 * perdent leur demande d'un coup (une personne supprimée) ; les suivantes sont closes aux passages
 * d'après. Une reprise dont la demande existe n'attend pas derrière elles : voir {@link
 * REQUEST_STILL_THERE}.
 */
export const ORPHAN_RESUMES_PER_PASS = 50;

/**
 * Escouade (#385) : combien de reprises un processus fait tourner à la fois, chacune d'une
 * personne différente. Une reprise attend la fin du tour repris, appel au modèle compris : avec
 * une seule boucle, une reprise lente faisait attendre toutes les autres. Mesuré sur la boucle du
 * serveur (une passe toutes les 2 s), contre PostgreSQL, avec un tour simulé :
 * - derrière une reprise de 5 s, trois autres personnes étaient reprises au bout de 9, 11 et
 *   13 s ; avec quatre voies, toutes au bout de 2 s ;
 * - douze décisions prises ensemble, avec un tour instantané : la dernière au bout de 24 s, une
 *   toutes les 2 s, alors qu'une reprise sans modèle coûte 4 ms ; avec quatre voies, 6 s.
 *
 * Quatre, une borne petite : autant de tours repris à la fois au plus, donc d'appels au modèle
 * faits en arrière-plan, en plus de ceux des conversations ouvertes. Chaque voie garde l'ordre
 * (la plus ancienne reprise due d'abord) et la borne des reprises sans demande. Voir
 * {@link repeatApprovalResumes}.
 */
export const RESUME_LANES = 4;

/**
 * Escouade (#375, revue de la PR 383) : une reprise dont la demande existe encore, lue sur la ligne
 * de la file avec la même clé que `store.get` (l'identifiant de la demande et sa personne). La borne
 * atteinte, le passage prend la plus ancienne de celles-là, en passant les orphelines encore dues
 * devant elle : une reprise vivante n'attend jamais plus d'un passage, quel que soit leur nombre.
 */
const REQUEST_STILL_THERE = sql`exists (
  select 1 from "approval_requests"
  where "approval_requests"."id" = "work_items"."key"
    and "approval_requests"."owner_user_id" = "work_items"."payload" ->> 'ownerUserId'
)`;

/**
 * Escouade (#385) : combien de temps une reprise reste en file une fois finie, ou arrêtée à ses
 * cinq essais. Rien ne la purgeait : elles restaient en base pour toujours.
 *
 * LA PURGER NE PEUT RIEN REJOUER. La clé d'une reprise est l'identifiant de sa demande. Seules
 * deux écritures en mettent une en file (`approvals/store.ts`) : la décision d'une demande, et son
 * retrait, et chacune exige que la demande soit encore `pending`, sous verrou ou dans sa
 * condition. Rien ne remet une demande décidée à `pending`, et une demande neuve prend un
 * identifiant neuf (`randomUUID`) ; `open` rend la demande existante pour une même action. Une clé
 * purgée ne revient donc jamais en file : la ligne finie n'a pas à rester pour bloquer un doublon.
 *
 * Sept jours, comme les réveils : le temps de lire, sur une reprise arrêtée, la raison de son
 * dernier échec (`last_error`). Ce qui a été fait, décidé ou clos est au registre, qui a sa
 * propre durée de conservation.
 */
export const RESUME_RETENTION_MS = 7 * 24 * 60 * 60_000;

/**
 * Escouade (#457) : ce que le collègue IA dit d'une reprise coupée (`cutOff`, plus bas). L'action
 * validée a pu être faite, et le tour qui suivait a pu agir, avant la coupure : la personne regarde
 * avant de redemander. Une seule phrase, comme celle d'une réponse reprise et coupée
 * (`CUT_OFF_LINE`, `person-response-sweep.ts`).
 */
export const RESUME_CUT_OFF_LINE =
  "J'ai été interrompu en reprenant mon travail après votre décision, et une partie est peut-être déjà faite : vérifiez avant de me la redemander.";

/**
 * Escouade (#512) : la même coupure, dite dans une conversation de groupe. La ligne du collègue IA
 * qui attendait la validation est lue par tous les membres, et la décision n'était que celle de la
 * personne à qui la demande appartient : la phrase ne dit donc pas « votre décision ».
 */
export const RESUME_CUT_OFF_GROUP_LINE =
  "J'ai été interrompu en reprenant mon travail après la décision sur ma demande, et une partie est peut-être déjà faite : vérifiez avant de me la redemander.";

/**
 * Escouade (#2160) : l'action que la personne avait autorisée, pour l'avis écrit dans sa conversation.
 * Sans elle, au milieu d'un lot, rien ne dit quoi vérifier. Les mots sont ceux de la carte ; le nom du
 * document vient des mêmes arguments. Rien après un refus : aucune action n'était autorisée.
 */
export function actionAVerifier(
  request: Pick<ApprovalRecord, "action" | "decision">,
): string {
  if (request.decision === "deny") return "";
  return ` Action autorisée : ${actionNommee(request)}.`;
}

/** Une action par les mots de sa carte, avec le nom de son document quand elle en a un. */
function actionNommee({ action }: Pick<ApprovalRecord, "action">): string {
  const cle = SUITE_WRITES_FR.get(action.toolRef)?.nameKey;
  const nom = cle && (action.args as Record<string, unknown> | null)?.[cle];
  const document =
    typeof nom === "string" && nom.trim()
      ? `, « ${cutAtCodeUnits(nom.replace(/\s+/g, " ").trim(), 120)} »`
      : "";
  return `${approvalPhrase(action, "fr")}${document}`;
}

/** Ce qu'une reprise coupée dit, quand l'action a pu avoir lieu. */
const COUPEE = {
  line: RESUME_CUT_OFF_LINE,
  groupLine: RESUME_CUT_OFF_GROUP_LINE,
  reason: RESUME_CUT_OFF_REASON,
  id: "cut-off",
};

/** Faux quand le refus dit d'ouvrir une autre conversation : celle-ci refuserait encore. */
const peutReprendre = (panne: string) =>
  !providerRefusalForPerson(panne, "fr")?.includes("nouvelle conversation");

/** Combien d'actions à vérifier l'avis nomme, avant de compter les autres. */
const NOMMEES_AU_PLUS = 3;

/**
 * Escouade (#2181) : ce que le collègue IA dit quand tous les essais d'une reprise ont échoué, le modèle
 * en panne le plus souvent. Rien n'a été coupé : la phrase dit la cause, ce qui est fait et le geste qui
 * reprend. `faites` : les actions autorisées pour cette demande, faites à coup sûr (`actionFaite`).
 * `aVerifier` : le nom de celles qui ont pu partir sans que rien ne le dise. `nonFaites` : celles qui ne
 * sont pas parties, un accès retiré entre-temps par exemple. Le tour repris, lui, a pu agir avant la
 * panne, même après un refus : la phrase le dit toujours. `sansNoms` : hors de la conversation (l'aperçu,
 * Slack, un téléphone), le nom d'un document ne sort pas.
 */
export function phraseDePanne({
  panne,
  faites,
  aVerifier,
  nonFaites,
  sansNoms = false,
}: {
  panne: string;
  faites: number;
  aVerifier: readonly string[];
  nonFaites: readonly string[];
  sansNoms?: boolean;
}): string {
  const liste = (debut: string, noms: readonly string[]) => {
    if (sansNoms && noms.length)
      return `${debut} : ${noms.length} action${noms.length > 1 ? "s, nommées" : ", nommée"} dans la conversation.`;
    const autres = noms.length - NOMMEES_AU_PLUS;
    return noms.length
      ? `${debut} : ${noms.slice(0, NOMMEES_AU_PLUS).join(" ; ")}${autres > 0 ? ` ; et ${autres} de plus` : ""}.`
      : "";
  };
  return [
    "Je n'ai pas pu continuer après votre décision.",
    providerRefusalForPerson(panne, "fr") ??
      "Une erreur m'a arrêté à chaque essai.",
    faites > 1
      ? `Les ${faites} actions que vous avez autorisées pour cette demande sont faites : ne les redemandez pas.`
      : faites === 1
        ? aVerifier.length + nonFaites.length > 0
          ? "Une des actions que vous avez autorisées est faite : ne la redemandez pas."
          : "L'action que vous avez autorisée est faite : ne la redemandez pas."
        : "",
    liste("Peut-être faite, à vérifier avant de la redemander", aVerifier),
    liste("Pas faite, malgré votre accord", nonFaites),
    "La suite a pu être faite en partie.",
    peutReprendre(panne) ? "Pour que je reprenne, écrivez « Continuez. »" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Escouade (#512) : ce que le collègue IA dit d'une reprise arrêtée à son dernier recours (voir
 * {@link LAST_RESORT_AFTER}) sans que rien ait pu agir. Ni l'action ni le tour ne sont partis : la
 * phrase le dit, et la personne peut redemander.
 */
export const RESUME_GAVE_UP_LINE =
  "Je n'ai pas pu reprendre mon travail après votre décision : j'ai été arrêté à chaque essai avant d'agir, et rien n'a été fait. Redemandez-le-moi si vous le voulez toujours.";

/** Escouade (#512) : la même, dans une conversation de groupe, pour tous ses membres. */
export const RESUME_GAVE_UP_GROUP_LINE =
  "Je n'ai pas pu reprendre mon travail après la décision sur ma demande : j'ai été arrêté à chaque essai avant d'agir, et rien n'a été fait. Vous pouvez me le redemander.";

/**
 * Escouade (#645) : la ligne d'un groupe qui attendait la décision d'une personne écartée. Lue par
 * tous les membres : elle ne dit pas pourquoi, seulement que la suite ne viendra pas.
 */
export const RESUME_NOT_CARRIED_ON_GROUP_LINE =
  "Je n'ai pas pu reprendre mon travail après la décision sur ma demande.";

/** Escouade (#512) : la raison d'une reprise finie à son dernier recours, sur la ligne de la file. */
const RESUME_LAST_RESORT_REASON =
  "The resume was cut off again after its last try, and is never run again.";

/**
 * Escouade (#512) : le dernier essai qu'une reprise coupée peut encore faire par le chemin normal.
 * Ses cinq essais, plus celui d'une reprise coupée à son cinquième, quand rien n'avait pu agir.
 * Coupée encore au-delà, ou laissée prise par une erreur de base, elle n'est plus refaite : elle est
 * finie d'abord, puis dite (`cutOff`, dernier recours). Sans cette borne, un serveur qui tombe
 * pendant une même reprise tomberait de nouveau, tous les quarts d'heure, pour toujours.
 */
const LAST_RESORT_AFTER = DEFAULT_MAX_ATTEMPTS + 1;

/**
 * Escouade (#512) : le bail d'une reprise. Il est renouvelé tant qu'elle tourne (voir
 * {@link RESUME_RENEWAL_MAX_MS}) : passé, il dit qu'elle a été coupée.
 */
export const RESUME_LEASE_MS = 15 * 60_000;

/**
 * Escouade (#512) : combien de temps, au plus, le bail d'une reprise est renouvelé. L'action validée
 * n'a pas d'échéance à elle (un envoi, un relais, une action de l'ordinateur), et le tour qui suit a
 * la sienne (`TURN_LIMITS`, cinq minutes). Une heure les couvre avec une large marge. Passée cette
 * heure, le bail n'est plus renouvelé : il tombe au plus un bail plus tard, et une autre prise
 * pourrait la lire coupée. Avec un seul serveur par base (PR 453), la reprise en cours n'est de
 * toute façon prise par aucune autre voie (`personnesEnCours`).
 */
export const RESUME_RENEWAL_MAX_MS = 60 * 60_000;

/**
 * Escouade (#457) : ce que la boucle prend. Une reprise sous son nombre d'essais ; ou une reprise
 * coupée, quel que soit son essai : prise et jamais rendue (`claimed_by` encore posé), son bail
 * passé. Sans la seconde moitié, une reprise coupée à son cinquième essai n'était plus jamais prise,
 * et personne n'était prévenu. Une reprise rendue après un échec n'a plus de `claimed_by` : elle
 * reste sous la règle de ses cinq essais. Après le délai, seul son avis peut rester dû : une
 * panne d'historique à la sixième prise le rend au compteur cinq. Il reste à annoncer pendant la
 * durée de conservation, comptée depuis le délai lui-même.
 *
 * Escouade (#512) : c'est la seule borne des essais. La prise n'en ajoute pas d'autre (`claim` sans
 * `maxAttempts`) : une reprise coupée de nouveau, ou laissée prise par une erreur, est toujours
 * reprise, puis finie à son dernier recours ({@link LAST_RESORT_AFTER}). Avant, à six essais, plus
 * rien ne la prenait, et personne n'était prévenu.
 */
const TO_CARRY_ON = sql`(
  "work_items"."attempts" < ${DEFAULT_MAX_ATTEMPTS}
  or "work_items"."claimed_by" is not null
  or ("work_items"."payload"->'avisDelai'->>'at')::timestamptz
    > now() - make_interval(secs => ${RESUME_RETENTION_MS / 1000})
)`;

/** Avis restant à inscrire après la clôture définitive du tour. */
const avisDelaiSchema = z.object({
  ownerUserId: z.string(),
  agentId: z.string(),
  threadId: z.string(),
  runId: z.string(),
  enGroupe: z.boolean(),
  at: z.string().datetime(),
  text: z.string(),
});
type AvisDelai = z.infer<typeof avisDelaiSchema>;

function bilanDeValidation(request: ApprovalRecord): string {
  if (request.decision === "deny") return "L'action a été refusée.";
  if (request.status !== "consumed") return "La décision est enregistrée.";
  if (!request.result || request.result.error === OUTCOME_UNKNOWN)
    return "Le résultat de l'action validée est inconnu.";
  if (request.result.error !== undefined) return "L'action validée a échoué.";
  return "Le résultat de l'action validée a été enregistré.";
}

/**
 * Escouade (#1873) : l'ordinateur a fait ce qu'on lui demandait. Ses outils rendent un objet, même
 * quand rien n'est parti (`computer/headless-tools.ts`) : il démarre encore, ou une personne a la main.
 * Une commande en échec, ou arrêtée à son délai, a pu faire une partie de son travail.
 */
function faitParLOrdinateur(content: string): boolean {
  try {
    const { ok, exitCode = 0, timedOut = false } = JSON.parse(content);
    return ok === true && exitCode === 0 && timedOut === false;
  } catch {
    return false;
  }
}

/**
 * Escouade (#1873) : l'action validée est faite, à coup sûr. Le groupe entier le lira : au moindre
 * doute, faux. Un connecteur rend son erreur comme un texte (`vendorAnswer`), et un reçu peut dire
 * que l'effet n'est pas vérifié. L'accord de partager une réponse n'est pas une action.
 */
export function actionFaite(
  request: Pick<ApprovalRecord, "consumedAt" | "result"> & {
    action: Pick<ApprovalRecord["action"], "effect" | "toolRef">;
  },
): boolean {
  const { result, action } = request;
  return (
    etatDeLAction(request) === "faite" &&
    action.effect !== PRIVATE_SHARE_EFFECT &&
    !result?.content.startsWith(CONNECTOR_ERROR_PREFIX) &&
    (!action.toolRef.startsWith("computer_") ||
      faitParLOrdinateur(result?.content ?? "")) &&
    (result?.mail === undefined || result.mail.outcome === "accepted") &&
    (result?.gristUpdate === undefined || result.gristUpdate === "confirmed") &&
    (result?.gristAdd === undefined || result.gristAdd === "confirmed")
  );
}

/**
 * Escouade (#2181) : rien n'est parti, à coup sûr. L'accord n'a jamais servi, ou le reçu le prouve :
 * courriel non transmis ou refusé pour tous (comme `envoiFait`), écriture Grist arrêtée avant de partir.
 */
function actionPasFaite(request: ApprovalRecord): boolean {
  const { result, action } = request;
  const courriel = result?.mail
    ? reviewedMail(request, action.args)?.outcome
    : undefined;
  return (
    etatDeLAction(request) === "pas-faite" ||
    courriel === "not_sent" ||
    courriel === "rejected" ||
    (result?.gristUpdate !== undefined &&
      ["blocked", "conflict", "unmatched"].includes(result.gristUpdate)) ||
    result?.gristAdd === "blocked"
  );
}

type DemandeEnBase = typeof approvalRequests.$inferSelect;

/**
 * Escouade (#2181) : la même action, demandée deux fois. L'empreinte le dit, sauf quand la cible a
 * changé et que l'action est redemandée pour cela : l'adresse d'expédition, le dossier du dépôt, les
 * valeurs relues dans Grist. Les mêmes arguments suffisent alors, hors ces valeurs. Pas pour
 * l'ordinateur : ce que vise un clic n'est pas dans ses arguments.
 */
function memeDemande(une: DemandeEnBase, autre: DemandeEnBase): boolean {
  if (une.actionDigest === autre.actionDigest) return true;
  const { toolRef, scope } = une.action;
  if (
    toolRef !== autre.action.toolRef ||
    scope !== autre.action.scope ||
    toolRef.startsWith("computer_")
  )
    return false;
  const demandee = ({ action: { args } }: DemandeEnBase) => {
    if (!toolRef.startsWith("grist/") || !args || typeof args !== "object")
      return args;
    const { verification: _relue, ...reste } = args as Record<string, unknown>;
    return reste;
  };
  return isDeepStrictEqual(demandee(une), demandee(autre));
}

/** What a resume carries: the request to carry on, and whose it is. */
const resumePayloadSchema = z.object({
  ownerUserId: z.string().min(1),
  approvalId: z.string().min(1),
});

/**
 * Escouade (#512, revue de la PR 518) : LA MARQUE D'UN RUN D'OBJECTIF QUI A ATTENDU LA DEMANDE,
 * écrite dans la ligne de file de la reprise juste avant que ce run soit remis en file
 * (`resumeWaiting`). Le run, lui, n'attend plus dès cet instant, et son lien à la demande
 * (`waiting`) s'efface quand il finit : la marque dure, elle, autant que la reprise, jusqu'à ce que
 * la coupure ait été lue. `release` la garde, ses champs s'ajoutant à ceux de la ligne.
 *
 * Ce qui a lancé le tour (`continuation.initiator`) ne suffit pas : le tour de réponse d'un objectif
 * (`question-resume.ts`) porte le même, et aucun run n'attend la demande qu'il ouvre. Elle reprend sa
 * conversation, comme toute autre.
 */
const RUN_D_OBJECTIF = "objectifRunId";

/**
 * Escouade (#603) : combien de fois la reprise a déjà attendu une conversation occupée, écrit dans sa
 * ligne de file à chaque attente (`release` ajoute ses champs à ceux de la ligne).
 */
const BUSY_RETRIES = "busyRetries";

/** Escouade (#385) : retire les reprises finies, ou arrêtées, depuis `RESUME_RETENTION_MS`. */
export function purgeSettledResumes(
  queue: Pick<WorkQueue, "purge">,
): Promise<number> {
  return queue.purge({
    kind: "approval.resume",
    olderThanMs: RESUME_RETENTION_MS,
    // Le plafond de la boucle : à ce compte, une reprise rendue n'est plus prise.
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    /*
     * Escouade (#512) : jamais une reprise encore prise. Coupée, elle sera reprise et dite, quel que
     * soit son essai (`TO_CARRY_ON`), même après un serveur arrêté plus de sept jours. Une reprise
     * finie n'est plus prise (`finish` efface `claimed_by`) : elle part comme avant.
     */
    only: sql`"work_items"."claimed_by" is null`,
  });
}

/**
 * One pass of the approval resume loop: claim a decided approval, carry it out, and pick the waiting
 * turn back up — a responsibility run, a group conversation or a routine run — then tell the channel.
 *
 * Moved out of index.ts verbatim. `notify` is taken as a function because index.ts assigns delivery
 * after this loop is created: the loop reads it when it runs, never when it is built.
 */
export function createApprovalResumeTick(deps: {
  recordDeadlineLine: (line: DeadlineLine) => Promise<void>;
  approvalQueue: WorkQueue;
  approvalOwner: string;
  approvalService: ApprovalService;
  executeApprovedAction: ApprovalResumeDependencies["execute"];
  database: Database;
  /** Escouade (#375) : où s'écrit la clôture d'une reprise dont la demande n'existe plus. */
  auditStore: AuditStore;
  responsibilityStore: ResponsibilityStore;
  groupConversations: Pick<GroupConversations, "continueWaiting"> &
    Partial<Pick<GroupConversations, "noterLaDecision">> & {
      /** Ce que dit la ligne close, ou faux quand aucun groupe n'attendait. */
      closeWaiting(approvalId: string, text: string): Promise<string | boolean>;
    };
  approvalContinuationRunner: TurnRunner;
  channelStore: ChannelStore;
  actorFor: (ownerUserId: string) => Promise<AgentActor>;
  /**
   * Escouade (#457) : la conversation d'une demande, directe ou de groupe, comme la boucle des
   * réponses la cherche (`person-response-sweep.ts`), pour y dire qu'une reprise a été coupée.
   */
  sourceForCoordinationRun: (
    run: RunAssertion,
  ) => Promise<{ channelId: string } | null | undefined>;
  notify: (
    scope: DeliveryScope,
    input: { id: string; text: string; kind: "reply" },
  ) => Promise<void>;
  /**
   * Resolves once the thread's stored history holds a carried-on turn's reply, or gives up.
   *
   * The conversation reads its history again when the channel says the Bot replied, and the
   * platform's read of a thread can trail the run that wrote it. Told first, the browser read the
   * reply half written ("...shared with") and kept that half, because a message it already holds is
   * never read twice. So the channel is told, and the request finished, only once the reply is there
   * to read. Absent, the channel is told at once.
   */
  transcriptHolds?: (input: {
    ownerUserId: string;
    threadId: string;
    replyText: string;
  }) => Promise<void>;
  /** Escouade (#512) : le bail d'une reprise, {@link RESUME_LEASE_MS} sauf dans un test. */
  resumeLeaseMs?: number;
  /** Escouade (#512) : sa borne de renouvellement, {@link RESUME_RENEWAL_MAX_MS} sauf dans un test. */
  resumeRenewalMaxMs?: number;
  /**
   * Escouade (#1845) : si ce run tourne encore. Voir `ApprovalResumeDependencies.runEnCours`
   * (./service.ts). Absent, la reprise se fie aux demandes déjà ouvertes.
   */
  runEnCours?: (run: { threadId: string; runId: string }) => boolean;
  /**
   * Escouade (#603) : combien de temps une reprise attend une conversation occupée, comme le run
   * d'un objectif. `BUSY_RETRY` sauf en test.
   */
  busyRetry?: BusyRetry;
  /**
   * Escouade (#645) : la personne de la décision est-elle écartée, lu en base avant chaque reprise
   * (`people/ecart.ts`). Exigé, pour que le câblage ne puisse pas l'oublier.
   */
  ecart: EcartDeLaPersonne;
}): () => Promise<void> {
  const {
    approvalQueue,
    approvalOwner,
    approvalService,
    executeApprovedAction,
    database,
    responsibilityStore,
    groupConversations,
    approvalContinuationRunner,
    channelStore,
    actorFor,
  } = deps;
  const leaseMs = deps.resumeLeaseMs ?? RESUME_LEASE_MS;
  const renewalMaxMs = deps.resumeRenewalMaxMs ?? RESUME_RENEWAL_MAX_MS;
  const busyRetry = deps.busyRetry ?? BUSY_RETRY;
  /*
   * Escouade (#375) : la demande d'une reprise n'existe plus. Une décision met sa reprise en file
   * dans la même transaction (`approvals/store.ts`) ; la demande ne disparaît ensuite qu'avec sa
   * personne (suppression en cascade), entre la décision et la reprise. Rien ne peut alors être fait
   * ni repris, et retentée, la reprise échouait cinq fois, à 10 s d'écart, en prenant chaque fois le
   * tour d'une autre. Seule une lecture qui répond « introuvable » le dit : une autre erreur (base
   * indisponible, délai dépassé) remonte telle quelle, et la reprise est retentée comme avant.
   */
  const requestGone = async (ownerUserId: string, approvalId: string) => {
    try {
      await approvalService.store.get(ownerUserId, approvalId);
      return false;
    } catch (error) {
      if (error instanceof ApprovalNotFoundError) return true;
      throw error;
    }
  };

  /*
   * Escouade (#385) : plusieurs voies jouent ce passage en même temps (`repeatApprovalResumes`),
   * et jamais deux reprises d'une même personne à la fois dans ce processus. Ses reprises tournent
   * dans ses conversations : deux à la fois se disputeraient un fil. Et le bail d'une reprise n'est
   * pas renouvelé : une reprise plus longue que lui redeviendrait libre, et une autre voie la
   * reprendrait pendant qu'elle tourne. La personne est notée dans la même prise que sa reprise,
   * une prise à la fois, sans quoi deux voies prendraient ensemble deux reprises d'une personne.
   */
  const personnesEnCours = new Set<string>();
  let prises: Promise<unknown> = Promise.resolve();
  const uneApresLautre = <T>(prise: () => Promise<T>): Promise<T> => {
    const tour = prises.then(prise, prise);
    prises = tour.catch(() => undefined);
    return tour;
  };
  /** Rien quand aucune reprise ne tourne : la prise reste celle d'avant, sans condition. */
  const horsDesPersonnesEnCours = (): SQL | undefined =>
    personnesEnCours.size === 0
      ? undefined
      : sql`coalesce("work_items"."payload" ->> 'ownerUserId', '') not in (${sql.join(
          [...personnesEnCours].map((personne) => sql`${personne}`),
          sql`, `,
        )})`;

  /**
   * Escouade (#512, revue de la PR 518) : le run d'objectif de cette demande. `attend` : un run attend
   * encore la demande, sa suite est de le remettre en file. `aAttendu` : la reprise l'a déjà remis en
   * file ({@link RUN_D_OBJECTIF}), il n'y a plus rien à faire. Rien : aucun run d'objectif ne l'a
   * attendue, et sa suite est un tour de conversation, comme sur `main`.
   */
  const objectifDeLaDemande = async (
    item: WorkItem,
    approvalId: string,
  ): Promise<{ attend: string } | { aAttendu: string } | undefined> => {
    const [enAttente] = await database
      .select({ id: responsibilityRuns.id })
      .from(responsibilityRuns)
      .where(
        and(
          eq(responsibilityRuns.status, "waiting"),
          sql`${responsibilityRuns.waiting}->>'approvalId' = ${approvalId}`,
        ),
      )
      .limit(1);
    if (enAttente) return { attend: enAttente.id };
    const marque = item.payload[RUN_D_OBJECTIF];
    return typeof marque === "string" ? { aAttendu: marque } : undefined;
  };

  /**
   * Escouade (#512, revue de la PR 518) : écrit {@link RUN_D_OBJECTIF} dans la ligne de cette reprise,
   * tant qu'elle est à ce processus. Perdue, la ligne est à un autre, qui remet lui-même le run en
   * file : celui-ci s'arrête là, sans rien remettre, plutôt que de laisser l'autre sans marque.
   */
  const marquerLObjectif = async (item: WorkItem, runId: string) => {
    const [marquee] = await database
      .update(workItems)
      .set({
        // Envoyé en texte et lu ici, comme `release` : un paramètre jsonb serait encodé deux fois.
        payload: sql`${workItems.payload} || ${JSON.stringify({ [RUN_D_OBJECTIF]: runId })}::text::jsonb`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(workItems.kind, item.kind),
          eq(workItems.key, item.key),
          eq(workItems.claimedBy, approvalOwner),
          isNull(workItems.finishedAt),
        ),
      )
      .returning({ key: workItems.key });
    if (!marquee)
      throw new Error("The approval work lease was lost before completion.");
  };

  /*
   * Escouade (#457, revue de la PR 489) : une reprise coupée par un redémarrage a-t-elle pu agir ?
   * Seule une reprise qui a pu agir n'est jamais refaite (`cutOff`, plus bas). Les autres reprennent
   * le chemin normal, aussi sûr qu'un premier essai :
   * - une demande encore `approved` ou `denied`, sans résultat : rien n'est parti. L'action ne part
   *   qu'une fois, après `consume`, et le tour seulement après `saveResult` (`service.ts`, `resume`).
   *   Traitée comme coupée, la décision de la personne était perdue, et elle lisait qu'une partie
   *   était peut-être faite, même après un refus ;
   * - une demande `completed` : tout est fait, seule la file n'était pas finie. Le chemin normal la
   *   finit sans rien dire ;
   * - une demande qui n'existe plus : le chemin normal la clôt, avec sa ligne au registre ;
   * - la demande d'un objectif, son résultat enregistré : la suite n'est qu'une écriture en base
   *   (`resumeWaiting`, sans effet si le run n'attend plus), pas un tour. Coupé, l'objectif restait
   *   « en attente » pour toujours.
   * Une demande `consumed` sans résultat (coupée pendant l'action), ou dont le résultat est
   * enregistré et le tour de la conversation peut-être parti, a pu agir.
   *
   * Escouade (#512, revue de la PR 518) : l'objectif se reconnaît à `objectifDeLaDemande`, un run
   * qui attend la demande, ou la marque qu'un run l'a attendue ({@link RUN_D_OBJECTIF}). C'est le
   * critère même de la suite (`continue`) : les deux changent ensemble. Coupée après la remise en
   * file du run, avant la fin de la demande, la reprise d'un objectif était lue comme celle d'une
   * conversation : la personne lisait l'avis de coupure, alors que l'objectif continuait. Une demande
   * qu'aucun run n'a attendue, celle du tour de réponse d'un objectif par exemple, est celle d'une
   * conversation : coupée après son résultat, son tour a pu agir.
   */
  const peutAvoirAgi = async (item: WorkItem): Promise<boolean> => {
    const parsed = resumePayloadSchema.safeParse(item.payload);
    if (!parsed.success) return true;
    const { ownerUserId, approvalId } = parsed.data;
    let request: Awaited<ReturnType<typeof approvalService.store.get>>;
    try {
      request = await approvalService.store.get(ownerUserId, approvalId);
    } catch (error) {
      if (error instanceof ApprovalNotFoundError) return false;
      throw error;
    }
    if (request.status === "completed" || request.status === "pending")
      return false;
    // #663 : le refus n'a lancé aucun tour. Il reste seulement à clore les attentes.
    if (request.result?.deploymentRefusal) return false;
    if (!request.result) return request.status === "consumed";
    // Escouade (#1845) : une autre carte du même message retient encore le tour, donc aucun n'est
    // parti. Le chemin normal clôt cette demande sans rien relancer.
    if (await approvalService.store.tour?.retenu(ownerUserId, approvalId))
      return false;
    return !(await objectifDeLaDemande(item, approvalId));
  };

  /*
   * Escouade (#512) : ce qu'une reprise coupée laisse en attente. Une routine ou un objectif dont le
   * run attendait cette demande n'en repartait jamais : le run reste `waiting`, sans fin. Le run
   * finit en échec, avec sa raison, et l'objectif ou la routine repart à son prochain réveil. La
   * personne l'apprend par l'avis de la coupure, dans la conversation de la demande.
   */
  const finirLesRunsEnAttente = async (approvalId: string, reason: string) => {
    await database
      .update(routineRuns)
      .set({
        status: "failed",
        error: reason,
        waiting: null,
        finishedAt: sql`now()`,
      })
      .where(
        and(
          eq(routineRuns.status, "waiting"),
          sql`${routineRuns.waiting}->>'approvalId' = ${approvalId}`,
        ),
      );
    await database
      .update(responsibilityRuns)
      .set({
        status: "failed",
        error: reason,
        waiting: null,
        continuation: null,
        finishedAt: sql`now()`,
      })
      .where(
        and(
          eq(responsibilityRuns.status, "waiting"),
          sql`${responsibilityRuns.waiting}->>'approvalId' = ${approvalId}`,
        ),
      );
  };

  /** Escouade (#1873) : la ligne d'un groupe apprend que la décision est traitée, et l'action faite. */
  const noterLaDecision = async (ownerUserId: string, approvalId: string) => {
    if (!groupConversations.noterLaDecision) return;
    await groupConversations.noterLaDecision(
      approvalId,
      actionFaite(await approvalService.store.get(ownerUserId, approvalId)),
    );
  };

  /**
   * Escouade (#2181) : ce que la personne a autorisé pour cette demande, d'une carte à la suivante. La
   * chaîne les réunit ; sans elle, le run de la carte.
   */
  const bilanDeLaDemande = async ({ ownerUserId, action }: ApprovalRecord) => {
    const demandes = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, ownerUserId),
          sql`${approvalRequests.action}->>'threadId' = ${action.threadId}`,
          action.chaine
            ? sql`${approvalRequests.action}->>'chaine' = ${action.chaine}`
            : eq(approvalRequests.runId, action.runId),
        ),
      )
      .orderBy(approvalRequests.createdAt);
    // L'accord de partager une réponse n'est pas une action.
    const enSuspens = demandes.filter(
      (demande) =>
        demande.action.effect !== PRIVATE_SHARE_EFFECT &&
        aPuAgir(demande) &&
        !actionFaite(demande),
    );
    // Redemandée depuis : c'est la dernière demande qui dit ce qu'elle est devenue.
    const redemandee = (demande: DemandeEnBase) =>
      demandes.findLast((autre) => memeDemande(autre, demande))?.id !==
      demande.id;
    return {
      faites: demandes.filter(actionFaite).length,
      aVerifier: enSuspens
        .filter((demande) => !actionPasFaite(demande))
        .map(actionNommee),
      nonFaites: enSuspens
        .filter((demande) => actionPasFaite(demande) && !redemandee(demande))
        .map(actionNommee),
    };
  };

  /*
   * Escouade (#645) : CE QUI ATTENDAIT LA DÉCISION D'UNE PERSONNE ÉCARTÉE, CLOS SANS SUITE. Le
   * passage d'une routine est sauté, avec sa raison : la règle des dix échecs ne le compte pas, la
   * routine n'a pas failli. Le run d'un objectif aussi, sans être remis en file. La ligne d'un groupe
   * qui l'attendait est close, avec une phrase qui ne dit pas pourquoi : tous les membres la lisent.
   * Rien n'est dit à la personne : elle n'a plus accès, et les canaux de remise la refusent.
   *
   * La raison dit ce qu'est devenue l'action validée (`etat`, lu sur la demande) : une action faite,
   * lue « pas faite » sur la page des tâches, serait refaite une fois l'accès rendu (revue de la
   * PR 662).
   */
  const fermerCeQuiAttend = async (
    approvalId: string,
    ecart: Ecart,
    etat: EtatDeLAction,
  ) => {
    const raison = suiteArreteeParce(ecart, etat);
    await database
      .update(routineRuns)
      .set({
        status: "skipped",
        error: raison,
        waiting: null,
        finishedAt: sql`now()`,
      })
      .where(
        and(
          eq(routineRuns.status, "waiting"),
          sql`${routineRuns.waiting}->>'approvalId' = ${approvalId}`,
        ),
      );
    await database
      .update(responsibilityRuns)
      .set({
        status: "skipped",
        error: raison,
        waiting: null,
        continuation: null,
        finishedAt: sql`now()`,
      })
      .where(
        and(
          eq(responsibilityRuns.status, "waiting"),
          sql`${responsibilityRuns.waiting}->>'approvalId' = ${approvalId}`,
        ),
      );
    await groupConversations.closeWaiting(
      approvalId,
      RESUME_NOT_CARRIED_ON_GROUP_LINE,
    );
  };

  /*
   * Escouade (#645) : LA DÉCISION D'UNE PERSONNE ÉCARTÉE N'EST PAS REPRISE. Elle a décidé, puis un
   * administrateur ou l'annuaire a retiré son accès, ou elle n'a plus de rôle, avant que la reprise
   * passe. Ni l'action validée ni le tour de la conversation ne partent : ils agiraient en son nom.
   * La demande est close, avec la raison si rien n'était enregistré, puis ce qui l'attendait
   * ({@link fermerCeQuiAttend}). Toutes ces écritures se refont sans dommage : une erreur rend la
   * reprise, et le passage suivant les refait.
   *
   * Une demande consommée sans résultat (l'action a commencé, et son résultat n'a pas pu être
   * enregistré) reçoit le résultat inconnu, comme dans `service.ts` : « pas faite » serait peut-être
   * faux (revue de la PR 662).
   */
  const fermerPourLEcart = async (
    ownerUserId: string,
    approvalId: string,
    ecart: Ecart,
  ) => {
    const request = await approvalService.store.get(ownerUserId, approvalId);
    const etat = etatDeLAction(request);
    if (request.status !== "completed" && request.status !== "pending") {
      if (!request.result) {
        const raison =
          etat === "pas-faite" ? repriseFermeeParce(ecart) : OUTCOME_UNKNOWN;
        await approvalService.store.saveResult(ownerUserId, approvalId, {
          content: raison,
          error: raison,
        });
      }
      await approvalService.store.finish(ownerUserId, approvalId);
    }
    // Escouade (#1845) : la personne n'a plus accès. Aucune autre carte du même message ne sera
    // répondue : ce qui attendait l'une d'elles est clos avec celle-ci.
    await approvalService.store.tour?.ramenerLesAttentes(
      ownerUserId,
      approvalId,
    );
    await fermerCeQuiAttend(approvalId, ecart, etat);
  };

  // #663 : le refus du déploiement fait échouer le passage, comme à son admission.
  // La personne n'a pas été écartée. Le groupe ne reçoit pas le motif.
  const fermerApresUnRefus = async (approvalId: string, refus: string) => {
    await finirLesRunsEnAttente(approvalId, refus);
    await groupConversations.closeWaiting(
      approvalId,
      RESUME_NOT_CARRIED_ON_GROUP_LINE,
    );
  };

  /**
   * Escouade (#1873) : la ligne d'un groupe dont la reprise a épuisé ses essais, close AVANT que la
   * reprise soit finie. Si la base tombe ici, la reprise reste prise : la prise suivante la lit coupée,
   * et clôt la ligne. Finie d'abord, plus rien ne l'aurait close, et la ligne attendait sans fin. Rend
   * ce que dit la ligne, ou faux quand aucune n'attendait plus.
   */
  const cloreLaLigne = async (
    { ownerUserId, approvalId }: z.infer<typeof resumePayloadSchema>,
    panne: string,
  ) => {
    const request = await approvalService.store.get(ownerUserId, approvalId);
    const tour = await approvalService.store.tour?.suite(
      ownerUserId,
      approvalId,
    );
    const demandes = [
      request,
      ...(tour?.suite === "reprend" ? tour.voisines : []),
    ];
    // Aucune action n'a pu partir : la cause suffit, comme avant.
    return groupConversations.closeWaiting(
      approvalId,
      demandes.some(aPuAgir) ? RESUME_CUT_OFF_GROUP_LINE : panne,
    );
  };

  /*
   * Escouade (#457) : UNE REPRISE COUPÉE QUI A PU AGIR N'EST JAMAIS REFAITE. Le serveur s'est arrêté
   * pendant la reprise (un redémarrage, une panne) : elle est restée prise, son bail passé. L'action
   * validée a pu être faite, ou le tour qui reprenait la conversation a pu agir (envoyer, écrire),
   * et rien ne dit jusqu'où il est allé. Refaite, la reprise refaisait ce tour depuis le même
   * endroit ; à son cinquième essai, elle restait prise, et personne n'était prévenu. C'est la règle
   * des réponses reprises (#435, `person-response-sweep.ts`).
   *
   * Finie d'abord, avec sa raison pour l'exploitant : rien ne la prend plus, et la tâche ne se lit
   * plus « au travail ». Une seule prise la tient à la fois (`claim`), et seule celle qui la finit
   * continue : l'avis part au plus une fois, même à plusieurs réplicas. Puis la demande est close
   * (`completed`), avec cette raison si rien n'était enregistré, la ligne d'un groupe qui l'attendait
   * est close avec la phrase de la coupure, le run d'une routine ou d'un objectif qui l'attendait
   * finit en échec (#512), et le collègue IA le dit, dans la conversation, directe ou de groupe, et
   * là où la personne a pu décider (Slack, téléphone).
   *
   * Escouade (#512) : LE DERNIER RECOURS (`lastResort`). Une reprise coupée au-delà de
   * {@link LAST_RESORT_AFTER} n'est plus refaite, même si rien n'avait pu agir. Elle est finie
   * avant toute autre lecture : une erreur de base, ou un nouvel arrêt, ne peut plus la laisser
   * prise. Ce qu'elle a pu faire n'est lu qu'ensuite, pour dire vrai : la phrase de la coupure si
   * elle a pu agir, sinon que rien n'a été fait et qu'on peut redemander. « A pu agir » se lit ici
   * sur la demande seule : consommée, ou un résultat enregistré. Pas par `peutAvoirAgi`, qui dit
   * si refaire est sûr : la suite d'un objectif l'est, et pourtant son action a été faite.
   *
   * Escouade (#1873) : `panne`, la raison d'une reprise dont tous les essais ont échoué, l'abandon
   * compris. Rien n'a été coupé, mais il ne reste, là aussi, qu'à dire vrai et à clore. La ligne du
   * groupe, elle, est déjà close ({@link cloreLaLigne}), et `ligne` est ce qu'elle dit.
   */
  const cutOff = async (
    item: WorkItem,
    {
      lastResort = false,
      panne,
      ligne: dejaDite,
    }: {
      lastResort?: boolean;
      panne?: string;
      ligne?: string | boolean;
    } = {},
  ) => {
    if (
      !(await approvalQueue.finish({
        kind: item.kind,
        key: item.key,
        owner: approvalOwner,
        reason:
          panne ??
          (lastResort ? RESUME_LAST_RESORT_REASON : RESUME_CUT_OFF_REASON),
      }))
    )
      return;
    console.warn(
      JSON.stringify({
        type: panne
          ? "approval-resume-exhausted"
          : lastResort
            ? "approval-resume-last-resort"
            : "approval-resume-cut-off",
        timestamp: new Date().toISOString(),
      }),
    );
    const parsed = resumePayloadSchema.safeParse(item.payload);
    if (!parsed.success) return;
    const { ownerUserId, approvalId } = parsed.data;
    try {
      const request = await approvalService.store.get(ownerUserId, approvalId);
      if (request.status === "completed" || request.status === "pending")
        return;
      const acted =
        !lastResort || request.status === "consumed" || Boolean(request.result);
      const words = acted
        ? COUPEE
        : {
            line: RESUME_GAVE_UP_LINE,
            groupLine: RESUME_GAVE_UP_GROUP_LINE,
            reason: RESUME_GAVE_UP_REASON,
            id: "gave-up",
          };
      if (!request.result)
        await approvalService.store.saveResult(ownerUserId, approvalId, {
          content: words.reason,
          error: words.reason,
        });
      await approvalService.store.finish(ownerUserId, approvalId);
      // Avant `suite`, qui peut faire attendre une autre carte à cette ligne.
      await noterLaDecision(ownerUserId, approvalId);
      /*
       * Escouade (#1845) : une autre carte du même message attend encore. La personne apprend la
       * coupure, mais ce qui attendait le tour attend désormais cette carte, et rien n'est clos
       * ci-dessous : sa reprise relancera le tour, avec ce que l'on sait de celle-ci.
       */
      const tour = await approvalService.store.tour?.suite(
        ownerUserId,
        approvalId,
      );
      const autreCarte = tour?.suite === "attend";
      /*
       * Celle-ci n'a rien pu faire, mais une autre carte du même message a agi, et sa réponse
       * attendait ce tour : « nothing was done » la tairait. La personne lit la phrase de la coupure.
       */
      const uneVoisineAPuAgir =
        tour?.suite === "reprend" && tour.voisines.some(aPuAgir);
      const dits = panne
        ? { ...COUPEE, reason: panne }
        : uneVoisineAPuAgir
          ? COUPEE
          : words;
      /*
       * Escouade (#663) : LA REPRISE COUPÉE D'UNE PERSONNE ÉCARTÉE NE COMPTE PAS D'ÉCHEC. Ce qui
       * l'attendait est clos comme pour une décision qu'on ne reprend pas ({@link fermerCeQuiAttend}) :
       * le passage de la routine est sauté, avec ce qu'est devenue l'action, lu sur la demande avant
       * la raison de la coupure, et la règle des dix échecs ne le compte pas. Rien n'est dit : elle n'a
       * plus accès. Une vérification qui n'a pas pu lire n'est pas une réponse : la reprise coupée
       * finit comme avant, en échec, plutôt que de laisser la routine attendre pour toujours.
       */
      let ecartee: Ecart | null;
      try {
        ecartee = await deps.ecart(ownerUserId);
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "approval-resume-cut-off-owner-unchecked",
            error: reasonWithoutStatement(error),
            timestamp: new Date().toISOString(),
          }),
        );
        // Aucune remise si l'accès est invérifiable. On clôt l'attente avec une
        // phrase neutre dans le groupe, sans annoncer la coupure en son nom.
        await finirLesRunsEnAttente(
          approvalId,
          request.result?.deploymentRefusal
            ? request.result.content
            : dits.reason,
        );
        await groupConversations.closeWaiting(
          approvalId,
          RESUME_NOT_CARRIED_ON_GROUP_LINE,
        );
        return;
      }
      if (ecartee) {
        await approvalService.store.tour?.ramenerLesAttentes(
          ownerUserId,
          approvalId,
        );
        await fermerCeQuiAttend(approvalId, ecartee, etatDeLAction(request));
        return;
      }
      // Au dernier recours aussi, un refus enregistré reste définitif.
      if (request.result?.deploymentRefusal) {
        await fermerApresUnRefus(approvalId, request.result.content);
        return;
      }
      /*
       * Escouade (#512) : dans un groupe, tous les membres lisent la ligne, et l'aperçu de la
       * conversation : la phrase sans « your ». Seul l'envoi hors de l'écran (`notify`), qui ne
       * va qu'à la personne qui a décidé, lui parle de sa décision.
       */
      const ligne =
        dejaDite ??
        (await groupConversations.closeWaiting(approvalId, dits.groupLine));
      const enGroupe = Boolean(ligne);
      // Escouade (#1873) : l'aperçu dit ce que dit la ligne, l'action faite comprise.
      const pourTous = typeof ligne === "string" ? ligne : dits.groupLine;
      await finirLesRunsEnAttente(approvalId, dits.reason);
      const threadId =
        request.action.continuation?.threadId ?? request.action.threadId;
      const source = await deps.sourceForCoordinationRun({
        actorId: ownerUserId,
        botId: request.action.botId,
        runId: request.action.runId,
        threadId,
        depth: 0,
      });
      if (!source) return;
      // Escouade (#2181) : une panne n'est pas une coupure. Un groupe garde la phrase de sa ligne.
      const bilan =
        panne && !enGroupe ? await bilanDeLaDemande(request) : undefined;
      const fin = !bilan
        ? `:${dits.id}`
        : peutReprendre(panne ?? "")
          ? AVIS_DE_PANNE
          : ":panne-close";
      const line = {
        id: `approval:${approvalId}${fin}`,
        text:
          panne && bilan
            ? phraseDePanne({ panne, ...bilan, sansNoms: true })
            : dits.line,
      };
      /*
       * Escouade (#2160) : l'avis est aussi dans le fil, où la personne revient. Un groupe a déjà sa
       * ligne. Une autre carte du même message peut attendre encore : sa reprise lit ce que le fil a
       * gagné depuis (#1848). Un fil disparu, ou une panne, n'empêche pas de prévenir ailleurs.
       */
      if (!enGroupe)
        await deps
          .recordDeadlineLine({
            ownerUserId,
            threadId,
            agentId: request.action.botId,
            id: line.id,
            text:
              panne && bilan
                ? phraseDePanne({ panne, ...bilan })
                : `${line.text}${actionAVerifier(request)}`,
          })
          .catch((error: unknown) =>
            console.error(
              JSON.stringify({
                type: "approval-resume-cut-off-thread-error",
                error: reasonWithoutStatement(error),
                timestamp: new Date().toISOString(),
              }),
            ),
          );
      await channelStore.recordActivity(
        await actorFor(ownerUserId),
        source.channelId,
        {
          // Escouade (#1845) : sans « your » aussi quand une autre carte attend, groupe ou non.
          text: enGroupe || autreCarte ? pourTous : line.text,
          agentId: request.action.botId,
          at: new Date(),
        },
        // La phrase fixe du groupe, que sa ligne dit déjà.
        { id: line.id, ...(enGroupe ? { partage: true } : {}) },
      );
      await deps.notify(
        {
          ownerUserId,
          channelId: source.channelId,
          agentId: request.action.botId,
          threadId,
        },
        { ...line, kind: "reply" },
      );
    } catch (error) {
      // La demande partie avec sa personne : il n'y a plus personne à prévenir.
      if (error instanceof ApprovalNotFoundError) return;
      console.error(
        JSON.stringify({
          type: "approval-resume-cut-off-notice-error",
          error: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        }),
      );
    }
  };

  /*
   * Escouade (#512) : LE BAIL TENU TANT QUE LA REPRISE TOURNE. Il était de quinze minutes, jamais
   * renouvelé, et l'action validée n'a pas d'échéance à elle : une action plus longue que lui pouvait
   * être prise par une autre prise, lue coupée, et dite coupée alors qu'elle tournait encore. Il est
   * renouvelé tous les tiers de bail, comme celui du run d'un objectif (`responsibilities/engine.ts`).
   *
   * BORNÉ. Plus aucun renouvellement après {@link RESUME_RENEWAL_MAX_MS} : une reprise qui ne finit
   * jamais (un appel qui ne rend pas la main) ne garde pas sa ligne pour toujours. Le bail tombe au
   * plus un bail après la borne, et la ligne est lue coupée, jamais refaite si elle a pu agir.
   *
   * SI LE SERVEUR S'ARRÊTE PENDANT UN RENOUVELLEMENT, rien de plus que s'il s'arrête ailleurs : un
   * renouvellement est une seule écriture, faite ou non. Le bail tombe au plus un bail après le
   * dernier renouvellement écrit, puis la prise suivante lit la reprise coupée (`cutOff`). Un
   * renouvellement refusé (la ligne finie, ou prise par un autre) arrête les suivants, sans rien
   * dire : la fin de la reprise le découvre (`finish` répond faux). Une erreur de base est notée, et
   * le renouvellement suivant est tenté.
   */
  const tenirLeBail = (item: WorkItem) => {
    const jusqua = Date.now() + renewalMaxMs;
    const intervalle = Math.max(1, Math.floor(leaseMs / 3));
    let arrete = false;
    let minuterie: ReturnType<typeof setTimeout> | undefined;
    const suivant = () => {
      if (arrete || Date.now() + intervalle > jusqua) return;
      minuterie = setTimeout(() => void renouveler(), intervalle);
      minuterie.unref?.();
    };
    const renouveler = async () => {
      if (arrete) return;
      try {
        const tenu = await approvalQueue.renew({
          kind: item.kind,
          key: item.key,
          owner: approvalOwner,
          leaseMs,
        });
        if (!tenu) return;
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "approval-resume-renew-error",
            error: error instanceof Error ? error.message : String(error),
            timestamp: new Date().toISOString(),
          }),
        );
      }
      suivant();
    };
    suivant();
    return () => {
      arrete = true;
      if (minuterie) clearTimeout(minuterie);
    };
  };

  const cloreAuDelai = async (
    item: WorkItem,
    request: ApprovalRecord,
    threadId: string,
    error: TurnStoppedError,
    ligneDeGroupe: string | undefined,
  ): Promise<AvisDelai> => {
    return database.transaction(async (tx) => {
      const [routine] = await tx
        .update(routineRuns)
        .set({
          status: "failed",
          error: routineArreteeParce(error),
          finishedAt: new Date(),
          waiting: null,
        })
        .where(
          and(
            eq(routineRuns.status, "waiting"),
            sql`${routineRuns.waiting}->>'approvalId' = ${request.id}`,
          ),
        )
        .returning({ id: routineRuns.id });
      const decision = bilanDeValidation(request);
      const suite = routine
        ? "La tâche programmée a atteint son délai avant la fin."
        : "Le délai a été atteint avant la fin du travail.";
      const avis: AvisDelai = {
        ownerUserId: request.ownerUserId,
        agentId: request.action.botId,
        threadId: threadId,
        runId: request.action.runId,
        enGroupe: ligneDeGroupe !== undefined,
        at: new Date().toISOString(),
        text: `${decision} ${suite} Les étapes déjà effectuées ne seront pas répétées.`,
      };
      const [prise] = await tx
        .update(workItems)
        .set({
          payload: sql`${workItems.payload} || ${JSON.stringify({ avisDelai: avis })}::text::jsonb`,
        })
        .where(
          and(
            eq(workItems.kind, item.kind),
            eq(workItems.key, item.key),
            eq(workItems.claimedBy, approvalOwner),
            isNull(workItems.finishedAt),
          ),
        )
        .returning({ key: workItems.key });
      if (!prise)
        throw new Error("The approval work lease was lost before completion.");
      await tx
        .update(approvalRequests)
        .set({ status: "completed", completedAt: sql`now()` })
        .where(
          and(
            eq(approvalRequests.ownerUserId, request.ownerUserId),
            eq(approvalRequests.id, request.id),
          ),
        );
      if (ligneDeGroupe !== undefined)
        await tx
          .update(groupMessages)
          .set({ status: "failed", text: avis.text, details: {} })
          .where(eq(groupMessages.id, ligneDeGroupe));
      return avis;
    });
  };

  const annoncerLeDelai = async (item: WorkItem, avis: AvisDelai) => {
    let raison: string | undefined;
    try {
      const { ownerUserId, agentId, threadId, runId, enGroupe, text } = avis;
      const id = `approval:${item.key}:deadline`;
      if (!enGroupe)
        await deps.recordDeadlineLine({
          ownerUserId,
          threadId,
          agentId,
          id,
          text,
        });
      const source = await deps.sourceForCoordinationRun({
        actorId: ownerUserId,
        botId: agentId,
        runId,
        threadId,
        depth: 0,
      });
      if (source)
        await channelStore.recordActivity(
          await actorFor(ownerUserId),
          source.channelId,
          { text, agentId, at: new Date(avis.at) },
          { id, ...(enGroupe ? { partage: true } : {}) },
        );
    } catch (error) {
      if (error instanceof ThreadNotFoundError) {
        raison =
          "La conversation est introuvable. L'avis de délai est abandonné.";
      } else {
        // La demande est close. La file peut réessayer l'avis avec le même identifiant.
        await approvalQueue.release({
          kind: item.kind,
          key: item.key,
          owner: approvalOwner,
          delayMs: 10_000,
          reason: "The deadline notice could not be recorded.",
        });
        throw error;
      }
    }
    if (
      !(await approvalQueue.finish({
        kind: item.kind,
        key: item.key,
        owner: approvalOwner,
        reason: raison,
      }))
    )
      throw new Error("The approval work lease was lost before completion.");
    if (raison)
      console.warn(
        JSON.stringify({
          type: "approval-deadline-thread-gone",
          timestamp: new Date().toISOString(),
        }),
      );
  };

  /**
   * One decided approval off the queue. `orphan` when its request was gone and the item was closed,
   * which costs the pass nothing (Escouade, #375); `done` for anything else, including nothing due
   * and a failure, which is logged here. `only` narrows which item is taken.
   */
  const resumeOne = async (only?: SQL): Promise<"orphan" | "done"> => {
    let personne: string | undefined;
    let lacherLeBail: (() => void) | undefined;
    try {
      const item = await uneApresLautre(async () => {
        const condition =
          and(TO_CARRY_ON, only, horsDesPersonnesEnCours()) ?? TO_CARRY_ON;
        const [pris] = await approvalQueue.claim({
          kind: "approval.resume",
          owner: approvalOwner,
          leaseMs,
          limit: 1,
          // Escouade (#512) : pas d'autre borne que `TO_CARRY_ON`, qui garde les cinq essais d'une
          // reprise rendue et prend toujours une reprise coupée.
          maxAttempts: Number.POSITIVE_INFINITY,
          only: condition,
        });
        const sienne = pris?.payload.ownerUserId;
        if (typeof sienne === "string") {
          personne = sienne;
          personnesEnCours.add(sienne);
        }
        return pris;
      });
      if (!item) return "done";
      /*
       * Escouade (#457) : coupée après avoir peut-être agi, jamais refaite, ni rendue pour un autre
       * essai. Hors du `try` d'en dessous, qui rend la reprise, ou l'abandonne en reprenant la
       * conversation. Coupée sans avoir rien pu faire, elle prend le chemin normal (`peutAvoirAgi`).
       *
       * Escouade (#512) : coupée au-delà de son dernier essai, elle n'est plus refaite du tout. Une
       * erreur de base dans `peutAvoirAgi` la laisse prise : elle revient, coupée, à la prise
       * suivante, et finit au plus tard à son dernier recours.
       */
      // Le tour est déjà clos. Même après un redémarrage, seul son avis peut être repris.
      if (item.payload.avisDelai) {
        await annoncerLeDelai(
          item,
          avisDelaiSchema.parse(item.payload.avisDelai),
        );
        return "done";
      }
      if (item.cutOff && item.attempts > LAST_RESORT_AFTER) {
        await cutOff(item, { lastResort: true });
        return "done";
      }
      if (item.cutOff && (await peutAvoirAgi(item))) {
        await cutOff(item);
        return "done";
      }
      lacherLeBail = tenirLeBail(item);
      // Set once the item is understood, so its last failed try can still tell the Bot.
      let abandon: ((reason: string) => Promise<void>) | undefined;
      let delaiAtteint = false;
      try {
        const input = resumePayloadSchema.parse(item.payload);
        const resumeDependencies: ApprovalResumeDependencies = {
          // Asked before the action runs: with Use Bots off, or the Bot's model off the allowlist,
          // nothing is carried out and the refusal is final rather than retried.
          closeRefusal: fermerApresUnRefus,
          refusal: (action) =>
            headlessTurnRefusal({
              ownerUserId: action.actorId,
              agentId: action.botId,
              threadId: action.threadId,
              // Escouade (#352) : le refus est écrit dans la chaîne gardée avec la demande.
              ...(action.chaine ? { chaine: action.chaine } : {}),
            }),
          validate: (action) =>
            approvalService.validateReentry(action, () =>
              executeApprovedAction(action),
            ),
          execute: executeApprovedAction,
          ...(deps.runEnCours ? { runEnCours: deps.runEnCours } : {}),
          traitee: (approvalId) =>
            noterLaDecision(input.ownerUserId, approvalId),
          continue: async ({
            continuation: snapshot,
            result,
            messageId,
            approvalId,
            reunie,
          }) => {
            /*
             * Escouade (#645) : relu avant la suite, qui est un tour au nom de la personne. La
             * reprise l'a lu avant de commencer (plus bas), mais l'action validée a pu durer, et la
             * reprise abandonnée à son dernier essai (`abandon`) arrive ici sans passer par là.
             * Écartée : aucun tour, rien n'est remis en file, ce qui attendait est clos, avec ce
             * qu'est devenue l'action, lu sur la demande (son résultat y est déjà enregistré).
             */
            const ecartee = await deps.ecart(input.ownerUserId);
            if (ecartee) {
              await fermerCeQuiAttend(
                approvalId,
                ecartee,
                etatDeLAction(
                  await approvalService.store.get(
                    input.ownerUserId,
                    approvalId,
                  ),
                ),
              );
              return;
            }
            /*
             * Escouade (#512, revue de la PR 518) : le run d'objectif qui attend la demande est remis
             * en file, la marque écrite d'abord : coupée entre les deux, la reprise trouve le run qui
             * attend encore. Remis en file par une reprise coupée avant la fin de sa demande, il n'y
             * a plus rien à faire : avant, un tour de conversation partait ici, à sa place, dans le
             * fil de l'objectif. Sans run ni marque, la demande est celle d'une conversation, même
             * ouverte par le tour de réponse d'un objectif : son tour repart.
             */
            const objectif = await objectifDeLaDemande(item, approvalId);
            if (objectif && "attend" in objectif) {
              await marquerLObjectif(item, objectif.attend);
              /*
               * Escouade (#1845) : le run garde l'instantané de la carte qu'il attendait, et reprend
               * de là avec ce résultat. Plusieurs cartes réunies, c'est l'instantané de la dernière
               * qu'il faut, avec les résultats des autres : sans lui, ce résultat répondrait à
               * l'appel d'une autre carte.
               */
              if (reunie)
                await database
                  .update(responsibilityRuns)
                  .set({
                    waiting: sql`${responsibilityRuns.waiting} || ${JSON.stringify({ continuation: snapshot })}::text::jsonb`,
                  })
                  .where(
                    and(
                      eq(responsibilityRuns.id, objectif.attend),
                      eq(responsibilityRuns.status, "waiting"),
                    ),
                  );
              await responsibilityStore.resumeWaiting(
                input.ownerUserId,
                objectif.attend,
                result,
              );
              return;
            }
            if (objectif) return;
            const request = await approvalService.store.get(
              input.ownerUserId,
              approvalId,
            );
            /*
             * ASKING AGAIN IS WHERE THE TURN STOPS, NOT A FAILURE. A carried-on turn that reaches
             * another action needing the person opens its own request and stops on it, nothing
             * done, exactly as a run in the browser does. Thrown on from here, the resume loop
             * took it for a failure: it released this decision and carried the conversation on
             * again, from the same place, until its tries ran out, while the new request sat
             * pending where nobody was shown it. Now this decision is finished, the conversation
             * says what it waits on, and the new request carries it on when it is answered.
             */
            let waitingOn: HeadlessToolSuspension | undefined;
            /**
             * Escouade (#603) : le tour repris, arrêté par une personne ou par son délai. Pas un
             * échec : levé d'ici, la boucle le retentait toutes les 10 s, jusqu'à cinq fois, et
             * chaque essai rappelait le modèle. La décision est finie, rien n'est retenté, et le
             * registre dit l'arrêt.
             */
            let arrete: TurnStoppedError | undefined;
            let ligneDeGroupe: string | undefined;
            let outcome: { replyText: string };
            try {
              // A group turn's approval also writes the resumed reply into the shared transcript.
              outcome = await groupConversations.continueWaiting(
                approvalId,
                () =>
                  approvalContinuationRunner({
                    ownerUserId: input.ownerUserId,
                    routineId: "approval",
                    agentId: request.action.botId,
                    threadId: snapshot.threadId,
                    instruction: "",
                    initiator: snapshot.initiator ?? PERSON_INITIATOR,
                    continuation: { snapshot, result, messageId },
                    // Escouade (#83) : la reprise reprend la chaîne gardée avec la demande.
                    ...(request.action.chaine
                      ? { chain: request.action.chaine }
                      : {}),
                  }),
                (id) => {
                  ligneDeGroupe = id;
                },
                // Escouade (#1873) : la ligne attend l'essai suivant. `cloreLaLigne` la clôt après le dernier.
                true,
              );
            } catch (error) {
              if (isTurnStopped(error)) {
                arrete = error;
                await inscrireLArret(deps.auditStore, {
                  error,
                  ownerUserId: input.ownerUserId,
                  agentId: request.action.botId,
                  threadId: snapshot.threadId,
                  work: "approval_resume",
                  ref: approvalId,
                });
                if (error.stoppedBy === "deadline") {
                  // L'avis, la demande close et le passage en échec sont indissociables.
                  // Une panne de l'historique ou de l'aperçu ne remet jamais le modèle en file.
                  delaiAtteint = true;
                  const avis = await cloreAuDelai(
                    item,
                    request,
                    snapshot.threadId,
                    error,
                    ligneDeGroupe,
                  );
                  await annoncerLeDelai(item, avis);
                  return;
                }
                outcome = { replyText: "" };
              } else {
                if (!(error instanceof HeadlessToolSuspension)) throw error;
                waitingOn = error;
                outcome = { replyText: "" };
              }
            }
            if (outcome.replyText)
              await deps.transcriptHolds?.({
                ownerUserId: input.ownerUserId,
                threadId: snapshot.threadId,
                replyText: outcome.replyText,
              });
            const [source] = await database
              .select({ channelId: channelThreads.channelId })
              .from(channelThreads)
              .where(
                and(
                  eq(channelThreads.userId, input.ownerUserId),
                  eq(channelThreads.threadId, snapshot.threadId),
                ),
              )
              .limit(1);
            if (source && outcome.replyText)
              await channelStore.recordActivity(
                await actorFor(input.ownerUserId),
                source.channelId,
                {
                  text: outcome.replyText,
                  agentId: request.action.botId,
                  at: new Date(),
                },
                { id: messageId },
              );
            // The conversation's last line says what it waits on, and its card is read with it.
            if (source && waitingOn)
              await channelStore.recordActivity(
                await actorFor(input.ownerUserId),
                source.channelId,
                {
                  text: waitingOn.message,
                  agentId: request.action.botId,
                  at: new Date(),
                },
                { id: `${messageId}:waiting` },
              );
            // A decision made in Slack, SMS or the phone gets its result back there too.
            if (source && outcome.replyText)
              await deps.notify(
                {
                  ownerUserId: input.ownerUserId,
                  channelId: source.channelId,
                  agentId: request.action.botId,
                  threadId: snapshot.threadId,
                },
                { id: messageId, text: outcome.replyText, kind: "reply" },
              );
            /*
             * A routine run waiting on this decision now waits on the request its turn opened.
             *
             * Escouade (#1866) : quelle qu'elle soit, avec sa phrase. Seule une autre validation était
             * reportée : arrêté sur une connexion à un site, le passage attendait encore la validation
             * déjà close, et restait « en attente » dans l'historique. Même règle que la reprise après
             * une connexion (`passwords/resume-sweep.ts`).
             */
            if (waitingOn) {
              await database
                .update(routineRuns)
                .set({
                  waiting: waitingOn.waiting,
                  // Coupée comme au premier arrêt (`finishRun`) : une demande peut porter un long texte.
                  error: Array.from(waitingOn.message)
                    .slice(0, MAX_RUN_ERROR)
                    .join(""),
                })
                .where(
                  and(
                    eq(routineRuns.status, "waiting"),
                    sql`${routineRuns.waiting}->>'approvalId' = ${approvalId}`,
                  ),
                );
              return;
            }
            // Le délai a déjà clos la tâche programmée. Un Stop volontaire reste un passage sauté.
            await database
              .update(routineRuns)
              .set({
                status: arrete ? "skipped" : "succeeded",
                finishedAt: new Date(),
                error: arrete ? routineArreteeParce(arrete) : null,
                waiting: null,
              })
              .where(
                and(
                  eq(routineRuns.status, "waiting"),
                  sql`${routineRuns.waiting}->>'approvalId' = ${approvalId}`,
                ),
              );
          },
        };
        abandon = (reason) =>
          approvalService.abandon(
            input.ownerUserId,
            input.approvalId,
            reason,
            resumeDependencies,
          );
        /*
         * Escouade (#375) : close au premier passage, avec une ligne au registre. La ligne ne nomme
         * que la demande, par son identifiant, et la personne : rien de ce qu'elle demandait. Elle
         * n'est écrite que par le passage qui a clos la reprise, une seule fois donc, même à
         * plusieurs réplicas.
         */
        if (await requestGone(input.ownerUserId, input.approvalId)) {
          if (
            await approvalQueue.finish({
              kind: item.kind,
              key: item.key,
              owner: approvalOwner,
            })
          )
            await recordAuditEvent(deps.auditStore, {
              eventType: "approval.resume_closed",
              targetType: "approval",
              targetId: input.approvalId,
              actorUserId: input.ownerUserId,
              initiator: DEPLOYMENT_INITIATOR,
              payload: { reason: "request_not_found" },
            });
          return "orphan";
        }
        /*
         * Escouade (#645) : la personne écartée, lue en base avant que rien ne parte. Rien n'est
         * fait ni repris ({@link fermerPourLEcart}), et la reprise est finie : rien ne la retente.
         */
        const ecartee = await deps.ecart(input.ownerUserId);
        if (ecartee) {
          await fermerPourLEcart(input.ownerUserId, input.approvalId, ecartee);
          if (
            !(await approvalQueue.finish({
              kind: item.kind,
              key: item.key,
              owner: approvalOwner,
            }))
          )
            throw new Error(
              "The approval work lease was lost before completion.",
            );
          return "done";
        }
        await approvalService.resume(
          input.ownerUserId,
          input.approvalId,
          resumeDependencies,
        );
        if (
          !delaiAtteint &&
          !(await approvalQueue.finish({
            kind: item.kind,
            key: item.key,
            owner: approvalOwner,
          }))
        )
          throw new Error(
            "The approval work lease was lost before completion.",
          );
        return "done";
      } catch (error) {
        // L'avis marqué se réessaie seul. Si la transaction a échoué avant la marque,
        // conserver le bail pour que la prise suivante traite cette reprise comme une coupure.
        if (delaiAtteint) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        /*
         * Escouade (#603) : UNE CONVERSATION OCCUPÉE N'EST PAS UN ESSAI. Le tour repris prend le
         * verrou de la conversation avant que rien n'y tourne (`ThreadBusyError`) : un autre tour la
         * tient, par exemple un tour arrêté qui finit l'outil qu'il avait en cours, et qui ne la rend
         * qu'une fois clos (`run-turn.ts`). L'action validée a déjà sa réponse enregistrée, et un
         * nouvel essai ne la refait pas (`approvals/service.ts`). La reprise est donc rendue sans
         * essai compté, après une attente qui double, comme la réponse à une question
         * (`person-response-sweep.ts`) et le run d'un objectif ; au bout de ces attentes, ses
         * essais comptent comme avant. Avant, retentée toutes les 10 s, elle était abandonnée au
         * cinquième essai, et la conversation pouvait ne jamais reprendre.
         */
        if (isThreadBusy(error)) {
          const waited = Number(item.payload[BUSY_RETRIES] ?? 0);
          const tries = Number.isFinite(waited) ? waited : 0;
          if (tries < busyRetry.tries) {
            if (
              !(await approvalQueue.release({
                kind: item.kind,
                key: item.key,
                owner: approvalOwner,
                delayMs: Math.min(
                  busyRetry.firstMs * 2 ** tries,
                  busyRetry.maxMs,
                ),
                reason,
                uncounted: true,
                payload: { [BUSY_RETRIES]: tries + 1 },
              }))
            )
              throw new Error(
                "The approval work lease was lost before it could wait.",
              );
            return "done";
          }
        }
        // The queue will not hand this item out again, so the conversation hears now or never.
        if (abandon && item.attempts >= DEFAULT_MAX_ATTEMPTS) {
          try {
            await abandon(reason);
            await approvalQueue.finish({
              kind: item.kind,
              key: item.key,
              owner: approvalOwner,
            });
            return "done";
          } catch (failure) {
            console.error(
              JSON.stringify({
                type: "approval-abandon-error",
                error:
                  failure instanceof Error ? failure.message : String(failure),
                timestamp: new Date().toISOString(),
              }),
            );
            /*
             * Escouade (#1873, #2181) : ce qui est fait et ce qui manque se disent maintenant, pas un
             * quart d'heure plus tard : la prise suivante la lirait coupée, sans rien refaire
             * (`peutAvoirAgi`). L'abandon le disait par un tour du modèle : en panne, il échoue aussi.
             * Si la base tombe ici, la reprise reste prise, comme ci-dessous.
             */
            if (await peutAvoirAgi(item)) {
              const panne = reasonWithoutStatement(failure);
              const ligne = await cloreLaLigne(
                resumePayloadSchema.parse(item.payload),
                panne,
              );
              await cutOff(item, { panne, ...(ligne ? { ligne } : {}) });
              return "done";
            }
            /*
             * Escouade (#512) : LAISSÉE PRISE, PAS RENDUE. Rendue à son dernier essai, plus rien ne
             * la prenait (`TO_CARRY_ON`), et personne n'apprenait rien. Prise, son bail tombe, et la
             * prise suivante la lit coupée : jamais refaite si elle a pu agir, dite au plus tard à
             * son dernier recours.
             */
            throw error;
          }
        }
        await approvalQueue.release({
          kind: item.kind,
          key: item.key,
          owner: approvalOwner,
          delayMs: 10_000,
          reason,
        });
        throw error;
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "approval-resume-error",
          error: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        }),
      );
      return "done";
    } finally {
      lacherLeBail?.();
      // Escouade (#385) : après `finish` ou `release`, jamais avant.
      if (personne !== undefined) personnesEnCours.delete(personne);
    }
  };

  /*
   * Escouade (#375) : une reprise close faute de demande ne prend pas le tour. Le passage prend la
   * suivante, jusqu'à une reprise faite ou tentée, ou une file vide. La borne des orphelines
   * atteinte, il prend encore la plus ancienne reprise dont la demande existe, s'il y en a une due :
   * au plus `ORPHAN_RESUMES_PER_PASS` + 1 éléments par passage.
   */
  return async () => {
    for (let orphans = 0; orphans < ORPHAN_RESUMES_PER_PASS; orphans += 1)
      if ((await resumeOne()) !== "orphan") return;
    await resumeOne(REQUEST_STILL_THERE);
  };
}

/**
 * Escouade (#385) : la boucle de reprise telle que le serveur la lance. `lanes` voies jouent le
 * même passage, chacune à son rythme : une voie repasse `everyMs` après la fin de son passage, et
 * une reprise lente n'arrête que sa voie. Le passage doit être un seul et même
 * `createApprovalResumeTick`, partagé par les voies : c'est lui qui tient les personnes en cours.
 */
export function repeatApprovalResumes(
  tick: () => Promise<void>,
  options: {
    lanes?: number;
    everyMs?: number;
    schedule?: Parameters<typeof repeatAfterEach>[2];
  } = {},
): Repeating {
  const voies = Array.from({ length: options.lanes ?? RESUME_LANES }, () =>
    repeatAfterEach(tick, options.everyMs ?? 2_000, options.schedule),
  );
  return {
    stop: () => {
      for (const voie of voies) voie.stop();
    },
  };
}
