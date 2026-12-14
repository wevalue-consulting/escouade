// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { RunAgentInput } from "@ag-ui/client";
import {
  MINUTES_REQUEST_EN,
  MINUTES_REQUEST_FR,
} from "@openbot/shared/meeting-minutes";
import { attachmentIdsIn } from "./attachment-parts";

/** #1303. Reconnaître la demande avant de résoudre le contenu non fiable de la pièce. */
export function minutesAttachment(
  input: Pick<RunAgentInput, "messages" | "resume">,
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
    (request.text !== MINUTES_REQUEST_FR &&
      request.text !== MINUTES_REQUEST_EN) ||
    file?.type !== "document"
  )
    return;
  return attachmentIdsIn([file])[0];
}
