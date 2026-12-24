import { sourceThreadId, withSourceThread } from "./source-thread";
/**
 * The tool every Bot uses to give a piece of its own work to a subagent.
 *
 * A SUBAGENT IS THE SAME BOT, RUN AGAIN. A fresh headless turn of the Bot that called it, as the same
 * person and the same initiator, one level deeper, in a thread of its own: so it holds exactly the
 * Bot's granted tools, its computer, its approval rules and its standing instructions, and nothing
 * the Bot was not given. What it does not have is the conversation. It starts from the task alone and
 * hands back only its answer, which is the point: the Bot's own context stays clean for planning and
 * deciding, and twenty pages of reading stay in the subagent's thread.
 *
 * EXECUTED HERE, FOR EVERY KIND OF BOT. A built-in Bot holds it among its tools; a remote AG-UI agent
 * is offered it with its grants and calls it like any of them, and the headless middleware runs it on
 * this server. So an agent somebody brings needs no change to have subagents, and a subagent of a
 * remote Bot is that remote Bot again, at its own endpoint.
 *
 * A SUBAGENT NEVER WAITS ON THE PERSON. Nobody watches its thread, so a question put there would be
 * answered by nobody. An action that needs a yes stops it; the request it opened is withdrawn so the
 * person is not asked twice, and the Bot is told exactly what it wanted to do, to do itself in the
 * conversation where the person is asked as usual.
 *
 * No nesting: a subagent is built with no coordination at all, so it is offered neither this nor
 * `message_bot` nor `ask_person`, and its thread is no conversation a coordination callback accepts.
 *
 * Escouade (#82, spec 16) : UN COLLÈGUE IA CONSULTE UN COLLÈGUE QU'IL PEUT SOLLICITER par le même
 * outil, en le nommant dans `colleague`. L'exécution lancée est alors celle de ce collègue, pas une
 * copie du demandeur : ses propres consignes et applications, pour la même personne, en lecture seule
 * (initiateur `consultation`, `agents/consultation.ts`), sans outil d'ordinateur ni coordination. Le
 * type du demandeur (intégré), le droit `bot`, la visibilité et la pause sont relus à chaque appel
 * (`agents/equipe.ts`). Elle a son
 * propre délai, et sa réponse revient dans l'enveloppe de contenu non fiable. Nommer le chef
 * lui-même, ou personne, lance un sous-agent comme avant.
 *
 * Escouade (#152) : le collègue consulté reçoit ses propres consignes, en français, à la place du
 * cadrage d'un sous-agent (`messageDeConsultation`), et chaque consultation lancée écrit sa ligne au
 * registre quand elle finit (`agent.consulted` ou `agent.consultation_failed`).
 */

import type { AbstractAgent, Message } from "@ag-ui/client";
import {
  type ConnectPrompt,
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import {
  appelsDuFil,
  avecLigneDesSources,
  decodeUneFois,
  type SourceLue,
  sourcesLuesDuFil,
} from "@openbot/shared/sources-lues";
import {
  SUBAGENT_TOOL,
  SUBAGENTS_PER_ANSWER,
  type SubagentResult,
  subagentThreadId,
} from "@openbot/shared/subagent";
import type { ToolExecution } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { createTurnRunner, TurnTimedOutError } from "@openbot/toolkit/run-turn";
import { ligneDeLaPersonne } from "@openbot/shared/consultation";
import {
  PERSON_TIME_ZONE_PROP,
  runTimeZone,
} from "@openbot/shared/person-time-zone";
import { z } from "zod";
import { CADRE_SOUS_AGENT } from "../approvals/destinataires-ecrits";
import {
  hasReadOutsideContent,
  OUTSIDE_CONTENT_INHERITED,
} from "../approvals/outside-content";
import { currentApprovalContext } from "../approvals/types";
import { chaineCourante, chaineDesProps } from "./chaine";
import type { AuditInitiator, AuditSink } from "../audit";
import { reasonWithoutStatement } from "../db/query-failure";
import { type EcartDeLaPersonne, sousAgentRefuseParce } from "../people/ecart";
import { REFUSAL_MARKER } from "../plugins/tools";
import type { ProductSurface } from "../telemetry/product";
import { propsAvecSousFil } from "../channels/subthreads";
import { markUntrusted } from "../untrusted-content";
import { attenteConsultations, delaiDepasse } from "./attente-consultations";
import { consultationEnCours } from "./retrait-consultation";
import { consultationInitiator } from "./consultation";
import {
  type Coequipier,
  consultables,
  type DeuxTextes,
  delaiDeConsultation,
  type Equipes,
  echecs,
  estUnRefusPourQuota,
  type LimitesDeConsultation,
  messageDeConsultation,
  refus,
  type SubagentTool,
  verdictDeConsultation,
} from "./equipe";

const parameters = z.object({
  task: z
    .string()
    .describe(
      "The piece of work, complete in itself. The subagent sees none of this conversation, so include every name, date, id and constraint it needs",
    ),
  answer: z
    .string()
    .describe(
      "What to hand back: a list, a figure, a short summary with its sources, a yes or no with the reason",
    ),
  /*
   * Escouade (#82, spec 16) : nommé dans le schéma pour tous les collègues. Un champ inconnu est
   * retiré par l'analyse : sans lui, un collègue qui nomme quelqu'un lancerait une copie de lui-même
   * sans le savoir. Ici, il est refusé pour un collègue qu'il ne peut pas consulter.
   */
  colleague: z
    .string()
    .nullish()
    .describe(
      "L'identifiant d'un collègue IA que tu peux consulter, tel que tes consignes le donnent. C'est lui qui fait ce travail, avec ses propres outils, en lecture seule. Sans ce champ, c'est une copie de toi qui le fait.",
    ),
});

/**
 * What a withdrawn request says in the person's approvals. The Bot asks again in the conversation,
 * so this is where they say yes, not here.
 */
export const SUBAGENT_HANDED_BACK =
  "Handed back to your conversation with this Bot, where you're asked instead.";

/** The run asking, as this deployment knows it. */
export type SubagentParent = {
  runId?: string;
  /** The asking run's root task, as its analytics context states it; the subagent works for it. */
  rootTaskId?: string;
  /** Where the asking run's person is: the subagent's work reaches them there. */
  surface?: ProductSurface;
  actorId: string;
  botId: string;
  threadId: string;
  initiator: AuditInitiator;
  depth?: number;
  /**
   * Escouade (#82) : l'échéance du tour qui demande, en millisecondes depuis l'époque, quand il en a
   * une : un tour sans navigateur, lancé pour `turnTimeoutMs`. Une consultation s'arrête au moins
   * `TURN_LIMITS.consultationMarginMs` avant. Absente pour un tour lancé depuis le navigateur.
   */
  echeance?: number;
  /** Uniquement pour une demande du navigateur marquée par le serveur (#1180). */
  consultationTurnTimeoutMs?: number;
};

/** Escouade (#82) : le délai d'une consultation, et s'il a été raccourci par l'échéance du chef. */
type Delai = { ms: number; raccourci: boolean };

/**
 * Escouade (#152) : pourquoi une consultation lancée n'a pas rendu de réponse, tel que sa ligne
 * `agent.consultation_failed` le dit (`payload.reason`, spec 01, §5).
 */
export type RaisonDeLEchec =
  | "timeout"
  | "quota"
  | "error"
  | "approval_needed"
  | "stopped";

/** Escouade (#82) : un refus, derrière `Refused.`, avec la ligne que la carte lit pour la personne. */
function refuse(textes: DeuxTextes): string {
  return `${REFUSAL_MARKER} ${textes.modele}${ligneDeLaPersonne(textes.personne)}`;
}

type TurnOptions = Parameters<typeof createTurnRunner>[0];

/**
 * The subagent's only message: the task, framed for a run nobody is watching.
 *
 * Written for the model. It is a user message rather than a prompt, so the Bot's own prompt, role
 * and standing instructions are exactly what they are in the conversation.
 */
function framed(task: string, answer: string, inherited: boolean): string {
  return [
    // Écrite par le serveur : la carte d'un courriel la reconnaît (approvals/destinataires-ecrits.ts).
    CADRE_SOUS_AGENT,
    "If an action needs the person's approval, it is handed back to the main conversation; do not look for another way to do it.",
    // Écrite par le serveur, jamais par un modèle : la règle des lectures web la retrouve dans la
    // conversation du sous-agent (approvals/outside-content.ts).
    ...(inherited ? [OUTSIDE_CONTENT_INHERITED] : []),
    `Task: ${task}`,
    `Answer wanted: ${answer}`,
  ].join("\n\n");
}

/** Every tool call the subagent made, which is what its card counts as a step. */
function stepsIn(messages: readonly Message[]): number {
  return messages.reduce(
    (sum, message) =>
      sum +
      (message.role === "assistant" ? (message.toolCalls?.length ?? 0) : 0),
    0,
  );
}

/**
 * Escouade (#1521) : ce que le collègue consulté a lu avec l'application « Données ouvertes », d'après
 * la partie structurée des résultats de ses propres appels (`@openbot/shared/sources-lues`). Un
 * résultat peut arriver encodé une fois de plus en chaîne JSON, comme le fil le garde.
 */
export function sourcesDuConsulte(messages: readonly Message[]): SourceLue[] {
  return [...sourcesLuesDuFil(appelsDuFil(messages)).values()];
}

/**
 * Escouade (#1584) : les applications que le collègue consulté n'a pas pu utiliser faute d'un geste de
 * la personne, d'après les résultats de ses propres appels, lus comme la conversation les lit
 * (`asksThePerson` et `cardApp`, `app/src/components/channels/tool-activity.tsx`) : un refus qui porte
 * une carte de connexion, ou la réponse de `show_app_access`, seulement quand elle dit l'application
 * hors de portée. Une par application, la dernière lue, au nom du collègue consulté : sans cela, la
 * carte resterait dans son fil, que personne ne regarde.
 */
export function connexionsDuConsulte(
  messages: readonly Message[],
  collegue: string,
): ConnectPrompt[] {
  const outils = new Map<string, string>();
  for (const message of messages)
    if (message.role === "assistant")
      for (const appel of message.toolCalls ?? [])
        outils.set(appel.id, appel.function.name);
  const parApplication = new Map<string, ConnectPrompt>();
  for (const message of messages) {
    if (message.role !== "tool" || typeof message.content !== "string")
      continue;
    const texte = decodeUneFois(message.content).trim();
    const carte = texte.startsWith(REFUSAL_MARKER)
      ? readConnectPrompt(texte.slice(REFUSAL_MARKER.length).trim())
      : outils.get(message.toolCallId) === SHOW_APP_ACCESS_TOOL
        ? readConnectPrompt(texte)
        : null;
    if (!carte || (carte.reason === "access" && carte.blocked !== true))
      continue;
    parApplication.delete(carte.serverId);
    parApplication.set(carte.serverId, { ...carte, agentId: collegue });
  }
  return [...parApplication.values()];
}

/** What it had said before it stopped, which is its own account of why. */
function saidIn(messages: readonly Message[]): string | undefined {
  const said = messages
    .flatMap((message) =>
      message.role === "assistant" &&
      typeof message.content === "string" &&
      message.content.trim()
        ? [message.content.trim()]
        : [],
    )
    .join("\n\n");
  return said || undefined;
}

export function createSubagents(options: {
  /** The headless turn a subagent runs, as every background turn is built. No components. */
  turn: Omit<TurnOptions, "buildAgentFor" | "components">;
  /** The same Bot as the person's run gets, built for a subagent: no coordination, no nesting. */
  buildAgentFor: TurnOptions["buildAgentFor"];
  /**
   * Close every approval request the subagent's run opened, without carrying that run on.
   *
   * Escouade (#150) : `reason` est le texte que garde chaque demande retirée. Celui d'un sous-agent
   * (`SUBAGENT_HANDED_BACK`), ou celui d'une consultation (`echecs.demandeRetiree`), choisi ici.
   */
  withdrawApprovals: (
    ownerUserId: string,
    runId: string,
    reason: string,
  ) => Promise<unknown>;
  /**
   * Escouade (#224) : fermer la demande de connexion que le sous-agent a ouverte et sur laquelle il
   * s'est arrêté (`computer_request_sign_in`), sans reprendre son tour, comme ses validations.
   * `reason` est le même texte que celui des validations retirées.
   */
  withdrawSignIn?: (
    ownerUserId: string,
    requestId: string,
    reason: string,
  ) => Promise<unknown>;
  /**
   * Whether the conversation is a check-in task's, where every step is asked about in it. Those are
   * kept in the conversation: a subagent's own thread is not one the gate knows to ask in that way.
   */
  asksEveryStep?: (ownerUserId: string, threadId: string) => Promise<boolean>;
  /**
   * La conversation supprimée pendant que ses sous-agents travaillent (`channels/subthreads.ts`).
   * La purge faite à la suppression ne voit pas un fil qui n'existe pas encore : on refuse donc de
   * lancer un sous-agent dans une conversation supprimée, et on efface le fil d'un sous-agent qui
   * finit après la suppression.
   */
  deletedConversations?: {
    deleted: (ownerUserId: string, threadId: string) => Promise<boolean>;
    discard: (ownerUserId: string, threadId: string) => Promise<void>;
  };
  perAnswer?: number;
  /**
   * Escouade (#82) : la consultation d'un collègue. Absente, nommer un collègue est refusé comme
   * pour un collègue qu'il ne peut pas consulter.
   */
  consultation?: {
    equipes: Equipes;
    /** L'heure, injectable pour les tests. */
    maintenant?: () => number;
    /** Horloge de durée, indépendante de l'heure du registre. */
    monotone?: () => number;
    /** Les deux durées de `TURN_LIMITS`, injectables pour les tests. */
    limites?: LimitesDeConsultation;
    /**
     * Escouade (#152) : le registre, où chaque consultation lancée écrit sa ligne quand elle finit.
     * Absent, rien n'est écrit.
     */
    registre?: AuditSink;
  };
  /**
   * Escouade (#663) : la personne du tour qui lance est-elle écartée, lu en base à chaque appel
   * (`people/ecart.ts`). Exigé, pour que le câblage ne puisse pas l'oublier.
   */
  ecart: EcartDeLaPersonne;
}) {
  const perAnswer = options.perAnswer ?? SUBAGENTS_PER_ANSWER;
  const consultation = options.consultation;
  return {
    /** The tool for one run. Its count of subagents is that run's, which is one answer. */
    toolForRun(parent: SubagentParent): SubagentTool {
      let started = 0;
      const attente = parent.consultationTurnTimeoutMs
        ? attenteConsultations(
            parent.consultationTurnTimeoutMs,
            consultation?.monotone,
          )
        : undefined;
      /*
       * Escouade (#82) : ce qui se décide avant de lancer quoi que ce soit. Un refus, ou de quoi
       * lancer : le collègue consulté et son délai, ou rien pour un sous-agent. Relu à chaque appel,
       * comme pour un passage de relais : le demandeur intégré, le droit `bot`, le fait que la
       * personne voit le collègue, qu'il est intégré et pas en pause. Puis le délai, compté d'ici.
       */
      const decider = async (
        nomme: string,
      ): Promise<
        string | { collegue?: Coequipier; delai?: Delai; chef?: string }
      > => {
        /*
         * Escouade (#663) : UNE PERSONNE ÉCARTÉE NE LANCE PLUS RIEN. Le tour qui appelle a été admis
         * avant que son accès soit retiré, ou qu'elle perde son rôle, et va au bout ; un sous-agent,
         * ou une consultation, serait un tour de plus en son nom. Refusé, avant tout le reste, sans
         * tour. Une vérification qui n'a pas pu lire refuse aussi : une panne n'est pas une réponse.
         */
        let ecartee: Awaited<ReturnType<EcartDeLaPersonne>> | "illisible";
        try {
          ecartee = await options.ecart(parent.actorId);
        } catch {
          ecartee = "illisible";
        }
        if (ecartee)
          return `${REFUSAL_MARKER} ${sousAgentRefuseParce(ecartee)}`;
        // Nommer le chef lui-même revient à ne nommer personne : un sous-agent, comme avant.
        const consulte =
          nomme && nomme.toLowerCase() !== parent.botId.toLowerCase()
            ? nomme
            : undefined;
        if (await options.asksEveryStep?.(parent.actorId, parent.threadId))
          return consulte
            ? refuse(refus.pointDeSuivi())
            : `${REFUSAL_MARKER} No subagent was started: in a task from a check-in, every step is checked with the person in this conversation. Do this part yourself.`;
        if (
          await options.deletedConversations?.deleted(
            parent.actorId,
            parent.threadId,
          )
        )
          return `${REFUSAL_MARKER} No subagent was started: this conversation has been deleted. Stop here.`;
        if (consulte === undefined) return {};
        if (!consultation)
          return refuse(refus.horsEquipe(consulte, [], parent.botId));
        const equipe = await consultation.equipes.equipe(
          parent.actorId,
          parent.botId,
        );
        const verdict = verdictDeConsultation(equipe, consulte);
        if (!verdict.ok) return refuse(verdict.refus);
        const delai = delaiDeConsultation(
          parent.echeance,
          (consultation.maintenant ?? Date.now)(),
          consultation.limites,
        );
        if (!delai)
          return refuse(refus.tempsInsuffisant(verdict.collegue.name));
        // Escouade (#152) : le nom du collègue qui consulte, que le collègue consulté lira.
        return { collegue: verdict.collegue, delai, chef: equipe.chef.name };
      };
      return {
        /*
         * Escouade (#82, spec 16 question 7) : les collègues que celui-ci peut consulter, relus à
         * chaque tour. La section du prompt va à tout collègue intégré qui a au moins un droit `bot`.
         */
        equipe: async () => {
          // Ses droits d'abord : la plupart des collègues n'en ont pas.
          if (
            !consultation ||
            !(await consultation.equipes.consulte(parent.botId))
          )
            return null;
          const equipe = await consultation.equipes.equipe(
            parent.actorId,
            parent.botId,
          );
          return equipe.chef.integre ? consultables(equipe) : null;
        },
        name: SUBAGENT_TOOL,
        ref: `bot/${SUBAGENT_TOOL}`,
        /*
         * The rule the prompt's subagents section gives, cost first. This used to say "whenever work
         * takes more than two or three calls", the threshold the prompt had already dropped after a
         * Bot split one web search three ways, so the two disagreed on every run. Anthropic found a
         * subagent tool whose description states its cost first is called about a third less often,
         * with the same results.
         */
        description:
          "Give one self-contained part of your work to a subagent: a fresh copy of you, with your tools, acting for the same person, that sees none of this conversation and returns only its answer. " +
          "Each one is slower than doing the work yourself and is more for the person to follow, so use it only when a request falls into several independent parts that each need a lot of reading of their own, such as one account, document or company each. " +
          "A single question, one search, or a lookup that takes a handful of tool calls, do yourself. " +
          "Give it everything it needs to know and say what answer you want back. Call it several times in one step to run independent parts at the same time. " +
          "If the subagent reaches an action that needs the person's approval, it stops and hands that action back to you.",
        parameters,
        initiator: parent.initiator,
        concurrent: true,
        execute: async (args: unknown, execution?: ToolExecution) => {
          const parsed = parameters.safeParse(args);
          if (!parsed.success)
            return `${REFUSAL_MARKER} No subagent was started: say what the task is and what answer you want back.`;
          /*
           * Counted before anything is awaited, so calls arriving together cannot all pass the cap.
           *
           * Escouade (#82) : un plafond commun aux sous-agents et aux consultations, avec un refus en
           * français pour les deux. Seul compte ce qui est lancé : un refus rend la place qu'il a prise.
           */
          if (started >= perAnswer) return refuse(refus.plafond(perAnswer));
          started += 1;
          let decide: Awaited<ReturnType<typeof decider>> | undefined;
          try {
            decide = await decider(parsed.data.colleague?.trim() ?? "");
          } finally {
            if (typeof decide !== "object") started -= 1;
          }
          if (typeof decide === "string") return decide;
          const { collegue, delai, chef } = decide;
          const minuterie =
            collegue && delai ? new AbortController() : undefined;
          using periode =
            minuterie && delai
              ? attente?.commencer(delai.ms, minuterie)
              : undefined;
          if (collegue && attente && !periode) {
            started -= 1;
            execution?.signal?.throwIfAborted();
            return refuse(echecs.attenteEpuisee(collegue.name));
          }
          const signal = minuterie
            ? AbortSignal.any([
                ...(execution?.signal ? [execution.signal] : []),
                minuterie.signal,
                ...(periode ? [periode.signal] : []),
              ])
            : execution?.signal;
          const gone = options.deletedConversations;
          // Escouade (#152) : la durée d'une consultation, au registre, compte depuis son lancement.
          const maintenant = consultation?.maintenant ?? Date.now;
          const lancement = maintenant();

          const toolCallId =
            execution?.toolCallId ??
            currentApprovalContext()?.toolCallId ??
            crypto.randomUUID();
          /*
           * La conversation qui lance le sous-agent a-t-elle lu un contenu tiers ? Il en hérite : sinon
           * un collègue IA qui a lu un courriel piégé ferait lire l'adresse par un sous-agent qui, lui,
           * n'a rien lu. Sans conversation pour le dire, il en hérite aussi.
           */
          const parentContext = currentApprovalContext();
          const inherited =
            parentContext === undefined || hasReadOutsideContent(parentContext);
          const threadId = await subagentThreadId(parent.threadId, toolCallId);
          const chaine =
            chaineDesProps(parentContext?.forwardedProps) ?? chaineCourante();
          /*
           * Escouade (#1757) : le fuseau de la personne, que le tour qui lance tient de son navigateur.
           * Sans lui, le collègue consulté, ou le sous-agent, lisait la date du jour en UTC
           * (`todayGuidance`) : entre minuit et une heure à Paris, il datait « aujourd'hui » de la
           * veille, et ses outils lisaient « 9 h » en UTC. Vérifié comme au premier tour.
           */
          const fuseau = runTimeZone(parentContext?.forwardedProps);
          const runId = crypto.randomUUID();
          let agent: AbstractAgent | undefined;
          const runTurn = createTurnRunner({
            ...options.turn,
            /*
             * Escouade (#82) : un collègue consulté a son propre délai, et aucun outil d'ordinateur,
             * que tout autre tour sans navigateur reçoit ici.
             */
            ...(collegue && delai
              ? { turnTimeoutMs: delai.ms, toolsForTurn: async () => [] }
              : {}),
            buildAgentFor: async (input) => {
              periode?.verifier();
              if (periode) signal?.throwIfAborted();
              agent = await options.buildAgentFor(input);
              periode?.verifier();
              return agent;
            },
            /*
             * Escouade (#154) : le lien du run vers son fil parent et l'appel, écrit en base avec son
             * `RUN_STARTED`. La suppression de la conversation retrouve par lui ce fil même quand le
             * tour parent n'a jamais été écrit (redémarrage). Posé avant et après la préparation de
             * l'hôte, qui ne doit pas le perdre, même en échec.
             */
            prepareRunInput: async (input, turn) => {
              const lien = { parent: parent.threadId, appel: toolCallId };
              const lie = (prepared: typeof input) => ({
                ...prepared,
                forwardedProps: propsAvecSousFil(
                  fuseau
                    ? {
                        ...(prepared.forwardedProps &&
                        typeof prepared.forwardedProps === "object"
                          ? prepared.forwardedProps
                          : {}),
                        [PERSON_TIME_ZONE_PROP]: fuseau,
                      }
                    : prepared.forwardedProps,
                  lien,
                ),
              });
              const prepare = options.turn.prepareRunInput;
              try {
                if (!prepare) return lie(input);
                return lie(await prepare(lie(input), turn));
              } catch {
                console.warn(
                  JSON.stringify({
                    type: "product-telemetry",
                    reason: "headless_context_failed",
                  }),
                );
                return lie(input);
              } finally {
                periode?.verifier();
              }
            },
          });
          const messages = () => agent?.messages ?? [];
          const answer = (result: SubagentResult) => JSON.stringify(result);
          // Escouade (#82) : ce que porte de plus tout résultat d'une consultation, et son enveloppe.
          /*
           * Escouade (#1584) : et les applications que le collègue consulté n'a pas pu utiliser faute
           * d'un geste de la personne, relevées dans son fil quand la consultation finit.
           */
          const consulte = () => {
            if (!collegue) return {};
            const aConnecter = connexionsDuConsulte(messages(), collegue.id);
            return {
              colleague: { id: collegue.id, name: collegue.name },
              ...(aConnecter.length ? { aConnecter } : {}),
            };
          };
          const enveloppe = (text: string) =>
            collegue ? markUntrusted(text, `${collegue.name}'s answer`) : text;
          /*
           * Escouade (#152) : la ligne du registre d'une consultation lancée, écrite quand elle finit
           * (spec 01, §5) : rendue (`agent.consulted`), ou non (`agent.consultation_failed`, avec sa
           * raison). La tâche n'y est que par sa longueur ; ni la réponse ni un message d'erreur, qui
           * peuvent porter ce que le spécialiste a lu. Ne lève jamais : une ligne qui ne s'écrit pas
           * ne change pas ce que reçoit le collègue qui consulte. Rien pour un sous-agent.
           */
          const inscrire = async (echec?: {
            reason: RaisonDeLEchec;
            tool?: string;
          }) => {
            const registre = consultation?.registre;
            if (!collegue || !registre) return;
            try {
              await registre.record({
                eventType: echec
                  ? "agent.consultation_failed"
                  : "agent.consulted",
                targetType: "agent",
                targetId: collegue.id,
                actorUserId: parent.actorId,
                initiator: parent.initiator,
                payload: {
                  // La clé que lit la colonne du collègue IA du registre : celui qui consulte.
                  bot: parent.botId,
                  from: parent.botId,
                  to: collegue.id,
                  // L'identifiant que portent aussi les actions du spécialiste (son initiateur).
                  run: parent.runId ?? parent.threadId,
                  characters: [parsed.data.task, parsed.data.answer].join(
                    "\n\n",
                  ).length,
                  durationMs: Math.max(0, maintenant() - lancement),
                  steps: stepsIn(messages()),
                  ...(echec ? { reason: echec.reason } : {}),
                  ...(echec?.tool ? { tool: echec.tool.slice(0, 120) } : {}),
                  ...(chaine ? { chaine } : {}),
                },
              });
            } catch (failure) {
              console.error(
                JSON.stringify({
                  type: "consultation-audit-error",
                  to: collegue.id,
                  error: reasonWithoutStatement(failure),
                }),
              );
            }
          };
          const retirer = async (suspension?: HeadlessToolSuspension) => {
            // Escouade (#150) : une consultation retire sa demande avec un texte à elle, en français.
            const retrait = collegue
              ? echecs.demandeRetiree(collegue.name)
              : SUBAGENT_HANDED_BACK;
            /*
             * Escouade (#980) : les deux retraits sont essayés, et chaque échec est noté au journal du
             * serveur : la demande a pu rester ouverte, et rien d'autre ne le dirait. Le premier échec
             * part ensuite, comme avant.
             */
            const echoues: unknown[] = [];
            const essayer = async (
              demande: "approval" | "sign_in",
              fermer: () => Promise<unknown>,
            ) => {
              try {
                await fermer();
              } catch (failure) {
                echoues.push(failure);
                console.error(
                  JSON.stringify({
                    type: "subagent-withdraw-failed",
                    request: demande,
                    run: runId,
                    error: reasonWithoutStatement(failure),
                    timestamp: new Date().toISOString(),
                  }),
                );
              }
            };
            await essayer("approval", () =>
              options.withdrawApprovals(parent.actorId, runId, retrait),
            );
            // Escouade (#224) : la demande de connexion déjà notifiée est fermée elle aussi.
            const connexion = suspension?.waiting.signInRequestId;
            const { withdrawSignIn } = options;
            if (
              withdrawSignIn &&
              suspension?.waiting.kind === "computer_sign_in" &&
              typeof connexion === "string"
            )
              await essayer("sign_in", () =>
                withdrawSignIn(parent.actorId, connexion, retrait),
              );
            if (echoues.length > 0) throw echoues[0];
          };
          /*
           * Escouade (#82) : le délai d'une consultation compte depuis son lancement (spec 01, §2).
           * Le minuteur du tour, lui, ne part qu'une fois le collègue admis et construit : celui-ci
           * arrête le tour à l'heure dite, et `turnTimeoutMs` reste son filet. Un arrêt par la
           * personne garde son chemin (`execution.signal`).
           *
           * Escouade (#150) : arrêté avec un `TurnTimedOutError` pour raison, le tour se sait arrêté
           * par son délai, et la télémétrie le compte `timeout`, pas `cancelled` (`run-turn.ts`).
           */
          const echu = minuterie
            ? setTimeout(() => minuterie.abort(delaiDepasse()), delai?.ms)
            : undefined;
          echu?.unref?.();
          try {
            periode?.verifier();
            const lancer = () =>
              withSourceThread(sourceThreadId() ?? parent.threadId, () =>
                runTurn({
                  ownerUserId: parent.actorId,
                  // Il poursuit le tour du collègue qui l'a lancé, déjà admis (#69, #562).
                  continuing: true,
                  telemetry: {
                    trigger: "subagent",
                    surface: parent.surface,
                    parentRunId: parent.runId,
                    inheritedRootTaskId: parent.rootTaskId,
                  },
                  routineId: SUBAGENT_TOOL,
                  agentId: collegue?.id ?? parent.botId,
                  threadId,
                  runId,
                  instruction: parsed.data.task,
                  userMessage: {
                    id: crypto.randomUUID(),
                    role: "user",
                    // Escouade (#152) : un collègue consulté lit ses consignes, pas celles d'un sous-agent.
                    content: collegue
                      ? messageDeConsultation({
                          chef: chef ?? parent.botId,
                          tache: parsed.data.task,
                          reponse: parsed.data.answer,
                          herite: inherited,
                        })
                      : framed(parsed.data.task, parsed.data.answer, inherited),
                  },
                  initiator: collegue
                    ? consultationInitiator(
                        parent.runId ?? parent.threadId,
                        parent.initiator,
                      )
                    : parent.initiator,
                  depth: (parent.depth ?? 0) + 1,
                  // Escouade (#83) : la consultation porte la chaîne de la demande qui la lance.
                  ...(chaine ? { chain: chaine } : {}),
                  ...(signal ? { signal } : {}),
                }),
              );
            const { replyText } = await (collegue
              ? consultationEnCours.run(
                  {
                    actorId: parent.actorId,
                    botId: collegue.id,
                    runId,
                    threadId,
                    retrait: echecs.demandeRetiree(collegue.name),
                  },
                  lancer,
                )
              : lancer());
            // Un fournisseur peut avoir terminé sans écouter l'arrêt, avant le réveil du minuteur.
            periode?.verifier();
            if (periode) signal?.throwIfAborted();
            await inscrire();
            return answer({
              /*
               * Escouade (#1521) : ce que le collègue consulté a lu dans les données ouvertes, en
               * dernière ligne de sa réponse, dans l'enveloppe : la mention « Lu à la source » suit
               * ainsi la réponse jusqu'au fil de la personne. Écrite ici, jamais par le modèle.
               */
              answer: enveloppe(
                collegue
                  ? avecLigneDesSources(
                      replyText,
                      sourcesDuConsulte(messages()),
                    )
                  : replyText,
              ),
              threadId,
              steps: stepsIn(messages()),
              ...consulte(),
            });
          } catch (error) {
            periode?.verifier();
            const epuisee =
              periode?.signal.aborted &&
              signal?.reason === periode.signal.reason;
            const suspension =
              error instanceof HeadlessToolSuspension ? error : undefined;
            // Une interruption peut masquer une demande déjà ouverte. Retrait sans reprise.
            if (execution?.signal?.aborted) {
              await inscrire({ reason: "stopped" });
              if (periode) await retirer(suspension);
              throw error;
            }
            if (collegue && (epuisee || !suspension)) {
              const raison: RaisonDeLEchec =
                epuisee ||
                error instanceof TurnTimedOutError ||
                minuterie?.signal.aborted
                  ? "timeout"
                  : estUnRefusPourQuota(error)
                    ? "quota"
                    : "error";
              const textes = epuisee
                ? echecs.attenteEpuisee(collegue.name)
                : raison === "timeout"
                  ? echecs.delai(collegue.name, delai?.raccourci === true)
                  : raison === "quota"
                    ? echecs.quota(collegue.name)
                    : echecs.autre(
                        collegue.name,
                        error instanceof Error ? error.message : String(error),
                      );
              await inscrire({ reason: raison });
              if (periode && raison === "timeout") await retirer(suspension);
              return answer({
                error: textes.modele,
                threadId,
                steps: stepsIn(messages()),
                ...consulte(),
                personne: textes.personne,
              });
            }
            if (!(error instanceof HeadlessToolSuspension))
              return answer({
                error: `The subagent did not finish: ${error instanceof Error ? error.message : String(error)}`,
                threadId,
                steps: stepsIn(messages()),
              });
            const waited = error.waiting.continuation as
              | { toolName?: unknown; args?: unknown }
              | undefined;
            const tool =
              typeof waited?.toolName === "string"
                ? waited.toolName
                : "unknown";
            /*
             * Escouade (#854) : la ligne du registre avant le retrait des demandes en cours. Un
             * retrait qui lève ne laisse pas une consultation lancée sans sa ligne (spec 01, §5).
             */
            await inscrire({ reason: "approval_needed", tool });
            await retirer(error);
            const said = saidIn(messages());
            /*
             * Escouade (#82) : le chef d'équipe n'a pas les outils du collègue consulté. Il n'est pas
             * invité à appeler l'outil, mais à renvoyer la personne au bouton « Demander à » de la
             * carte. Ce que le collègue a écrit (ses arguments, ce qu'il a dit) arrive dans
             * l'enveloppe.
             */
            if (collegue) {
              const textes = echecs.arretAvantValidation(collegue.name, tool);
              return answer({
                handedBack: {
                  tool,
                  args: enveloppe(JSON.stringify(waited?.args ?? {})),
                  reason: error.message,
                  ...(said ? { said: enveloppe(said) } : {}),
                },
                next: textes.modele,
                threadId,
                steps: stepsIn(messages()),
                ...consulte(),
                personne: textes.personne,
              });
            }
            return answer({
              handedBack: {
                tool,
                args: waited?.args ?? {},
                reason: error.message,
                ...(said ? { said } : {}),
              },
              next: "The subagent stopped before this action and nothing was done; the person has not been asked. If it still needs doing, call that tool yourself in this conversation with those arguments, so the person is asked here.",
              threadId,
              steps: stepsIn(messages()),
            });
          } finally {
            clearTimeout(echu);
            /*
             * La conversation a pu être supprimée pendant que le sous-agent travaillait : son fil,
             * écrit à la fin du run, part alors avec elle. Quelle que soit l'issue du run.
             */
            if (gone) {
              try {
                if (await gone.deleted(parent.actorId, parent.threadId))
                  await gone.discard(parent.actorId, threadId);
              } catch (error) {
                console.error(
                  JSON.stringify({
                    type: "subthread-discard-failed",
                    threadId,
                    error: String(error),
                  }),
                );
              }
            }
          }
        },
      };
    },
  };
}
