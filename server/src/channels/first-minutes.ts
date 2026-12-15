// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  AbstractAgent,
  type BaseEvent,
  type RunAgentInput,
} from "@ag-ui/client";
import { isMinutesRequest } from "@openbot/shared/meeting-minutes";
import type { Observable } from "rxjs";
import { attachmentIdsIn } from "./attachment-parts";

/**
 * #1554. La demande du bouton, seule ou après la mention du collègue IA du sujet : sur l'accueil,
 * `@Nom` choisit le destinataire de la pièce, le bouton ajoute sa demande après, et le navigateur
 * aplatit la mention dans le texte. Une autre mention, ou d'autres mots, ne sont pas la demande.
 */
function demandeDuBouton(text: string, agentName: string | undefined) {
  const mention = agentName ? `@${agentName} ` : undefined;
  return isMinutesRequest(
    mention && text.startsWith(mention) ? text.slice(mention.length) : text,
  );
}

/** #1303. Reconnaître la demande avant de résoudre le contenu non fiable de la pièce. */
export function minutesAttachment(
  input: Pick<RunAgentInput, "messages" | "resume">,
  /** #1554. Le nom du collègue IA qui répond, tel que sa mention l'écrit. */
  agentName?: string,
) {
  if (input.resume?.length) return;
  const [first, second] = input.messages;
  // Le serveur peut avoir ajouté le contexte de mémoire devant le premier message.
  const memory =
    first?.role === "system" && first.id === "openbot:personal-memory";
  if (input.messages.length !== (memory ? 2 : 1)) return;
  const message = memory ? second : first;
  if (
    message?.role !== "user" ||
    !Array.isArray(message.content) ||
    message.content.length !== 2
  )
    return;
  const [request, file] = message.content;
  if (
    request?.type !== "text" ||
    // Une source peut remplacer même une partie texte lors de la lecture des pièces.
    "source" in request ||
    // #1292. Un onglet d'avant la mise à jour garde l'ancienne demande.
    !demandeDuBouton(request.text, agentName) ||
    file?.type !== "document"
  )
    return;
  return attachmentIdsIn([file])[0];
}

/**
 * Escouade (#1403) : le premier brouillon d'une transcription longue, qui garde l'outil qui en lit la
 * suite (`read_attached_text`). Le brouillon court ne reçoit aucun outil (`answerOnly`), ni du
 * collègue ni du navigateur. Celui-ci n'a que l'outil de lecture : les outils que le navigateur offre
 * au tour sont retirés de sa demande, comme `withTools` les retire de sa configuration.
 */
export class BrouillonSansOutilsDuNavigateur extends AbstractAgent {
  private readonly inner: AbstractAgent;

  constructor(inner: AbstractAgent) {
    super({
      ...(inner.agentId === undefined ? {} : { agentId: inner.agentId }),
      description: inner.description,
    });
    this.inner = inner;
  }

  run(input: RunAgentInput): Observable<BaseEvent> {
    return this.inner.run({ ...input, tools: [] });
  }

  abortRun(): void {
    this.inner.abortRun();
    super.abortRun();
  }
}
