// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import {
  REACT_TO_MESSAGE_TOOL,
  REACTIONS_DU_COLLEGUE,
  type ReactionDuCollegue,
} from "@openbot/shared/reactions";
import { z } from "zod";
import { executeNativeApprovalTool } from "../native-approval";
import { dernierMessageRemis, type RemiseEnCours } from "./remise";

/**
 * Escouade (#429, spec 14 §4) : la réaction d'un collègue IA intégré sur un message de la personne,
 * par son outil `react_to_message`.
 *
 * LE MODÈLE NE CHOISIT PAS LE MESSAGE. Il ne voit pas leurs identifiants. L'outil vise le dernier
 * message de la personne remis entre deux pas dans cette exécution (`remise.ts`), ou, à défaut,
 * celui qui a lancé le tour : le dernier message de la personne dans la conversation que l'exécution
 * a reçue, ce qui couvre aussi un message remis par une exécution précédente du même tour. Ce
 * second cas ne vaut que pour un tour de la personne ({@link ReactionsDuCollegue.surLeLanceur}) :
 * une tâche programmée, un relais ou un point de suivi sont lancés par un message qu'elle n'a pas
 * écrit, et seul un message qu'elle envoie pendant ce tour reçoit une réaction.
 *
 * UNE LISTE FIXE. Le modèle n'envoie que l'une des clés de `REACTIONS_DU_COLLEGUE` : le schéma de
 * l'outil refuse tout le reste (👀, que pose Escouade seule, un émoji libre, un mot), et l'outil le
 * refuse encore s'il est appelé sans passer par le schéma.
 *
 * UNE PAR COLLÈGUE IA ET PAR MESSAGE. La nouvelle remplace l'ancienne : c'est le serveur qui la
 * garde (`server/src/channels/reactions.ts`).
 *
 * PAS DE CARTE. Une réaction ne sort pas d'Escouade : elle se pose sur un message de la conversation
 * même, que seule la personne à qui elle appartient voit. Ce n'est pas une écriture au sens des
 * validations, et l'outil ne passe pas par la passerelle. Il suit pourtant la règle de tout outil
 * d'un collègue IA intégré (`executeNativeApprovalTool`, `server/src/copilot.ts`) : une exécution
 * déjà arrêtée sur une carte ne pose plus de réaction. Une réaction ne décide jamais une carte : à
 * côté d'une action qui en demande une, l'action attend la personne.
 *
 * SON COÛT. Un appel d'outil termine le pas : appelé seul, il en coûte un. La ligne qui précède un
 * message remis (`QUEUED_MESSAGE_NOTICE_WITH_REACTION`) et la description de l'outil demandent donc
 * de l'appeler en même temps que l'action suivante. Au dernier pas, le collègue IA n'a plus d'outil
 * et ne réagit pas.
 */

/** Ce que le serveur fait d'une réaction, pour un collègue IA et une personne. */
export type ReactionsDuCollegue = {
  /**
   * Le tour est celui de la personne : lancé par elle, depuis la conversation, une messagerie ou la
   * reprise après une validation. Faute de message remis dans l'exécution, la réaction vise alors le
   * message qui a lancé le tour. Faux : seul un message remis peut en recevoir une.
   */
  surLeLanceur: boolean;
  /**
   * Pose la réaction sur ce message de ce fil, en remplaçant celle que ce collègue IA y avait posée.
   * `"hors-conversation"` : le fil n'est pas celui d'une conversation de cette personne avec ce
   * collègue IA seul (un groupe, un fil de travail), et rien n'est posé.
   */
  poser(cible: {
    threadId: string;
    messageId: string;
    reaction: ReactionDuCollegue;
  }): Promise<"posee" | "hors-conversation">;
};

/** L'état d'une exécution, pour les réactions : son fil, et le message qui a lancé le tour. */
export type ReactionsEnCours = {
  threadId?: string;
  /** Le dernier message de la personne dans la conversation que l'exécution a reçue. */
  lanceur?: string;
};

export function nouvellesReactions(): ReactionsEnCours {
  return {};
}

/** Une nouvelle exécution : son fil, et le dernier message de la personne qu'elle a reçu. */
export function commencerLesReactions(
  etat: ReactionsEnCours,
  threadId: string,
  messages: readonly { id: string; role: string }[] = [],
) {
  etat.threadId = threadId;
  etat.lanceur = undefined;
  for (const message of messages)
    if (message.role === "user") etat.lanceur = message.id;
}

/** Le message que vise une réaction posée maintenant, ou rien. */
export function messageVise(
  source: Pick<ReactionsDuCollegue, "surLeLanceur">,
  etat: ReactionsEnCours,
  remise: RemiseEnCours,
): string | undefined {
  return (
    dernierMessageRemis(remise) ??
    (source.surLeLanceur ? etat.lanceur : undefined)
  );
}

/**
 * Ce que le transcript dit d'un appel refusé (`REFUSAL_MARKER`, `server/src/plugins/tools.ts`) : la
 * ligne de l'étape se dessine comme un refus, et le modèle lit pourquoi.
 */
const REFUSE = "Refused.";

const parameters = z.object({
  reaction: z
    .enum(REACTIONS_DU_COLLEGUE)
    .describe(
      "ok (👍, agreed), done (✅), thanks (🙏) or on_it (⏳, you are working on it)",
    ),
});

/** L'outil, tel que la configuration du collègue IA le prend. */
export function outilDeReaction(
  source: ReactionsDuCollegue,
  etat: ReactionsEnCours,
  remise: RemiseEnCours,
) {
  const reagir = async (args: unknown): Promise<string> => {
    const parsed = parameters.safeParse(args);
    if (!parsed.success)
      return `${REFUSE} No reaction was added: use one of ok, done, thanks or on_it.`;
    const messageId = messageVise(source, etat, remise);
    const { threadId } = etat;
    if (threadId === undefined || messageId === undefined)
      return `${REFUSE} No reaction was added: the person has sent you no message in this turn to react to.`;
    // Une réaction ne fait jamais échouer le pas : une panne du serveur se lit comme un refus.
    const posee = await source
      .poser({ threadId, messageId, reaction: parsed.data.reaction })
      .catch(() => "echec" as const);
    if (posee === "echec")
      return `${REFUSE} No reaction was added: it could not be saved. Go on with your work.`;
    return posee === "posee"
      ? "Reaction added to the person's message. Go on with your work."
      : `${REFUSE} No reaction was added: reactions are only for a conversation between the person and you alone.`;
  };
  return {
    name: REACT_TO_MESSAGE_TOOL,
    description:
      "React to the person's message with one fixed reaction, so they see you took it in: ok " +
      "(👍, agreed), done (✅), thanks (🙏) or on_it (⏳, you are working on it). It reacts to the " +
      "last message the person sent you while you were working, or else to the message they " +
      "started this turn with; you do not choose the message. One reaction per message: a new one " +
      "replaces yours. On its own it costs one of your steps, so call it in the same step as your " +
      "next action, and only when it tells the person something.",
    parameters,
    execute: (
      args: unknown,
      execution?: { toolCallId?: string },
    ): Promise<string> =>
      executeNativeApprovalTool(
        REACT_TO_MESSAGE_TOOL,
        args,
        execution?.toolCallId,
        undefined,
        () => reagir(args),
      ),
  };
}

/**
 * La configuration avec l'outil des réactions, ou telle quelle : sans source, pour une configuration
 * par fabrique, et sans outils (un run que le runtime fait pour lui-même n'a aucun outil du collègue
 * IA, et une exécution sans outils n'a qu'un pas : rien à remettre, donc rien à quoi réagir en cours
 * de route). Ni un outil du même nom déjà là.
 */
export function avecLaReaction(
  configuration: BuiltInAgentConfiguration,
  source: ReactionsDuCollegue | undefined,
  etat: ReactionsEnCours,
  remise: RemiseEnCours,
): BuiltInAgentConfiguration {
  if (!source) return configuration;
  if ("factory" in configuration) return configuration;
  const tools = configuration.tools ?? [];
  if (tools.length === 0) return configuration;
  if (tools.some((tool) => tool.name === REACT_TO_MESSAGE_TOOL))
    return configuration;
  return {
    ...configuration,
    tools: [...tools, outilDeReaction(source, etat, remise)],
  } as BuiltInAgentConfiguration;
}
