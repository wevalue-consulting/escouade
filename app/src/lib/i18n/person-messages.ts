// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  type PersonMessageCode,
  readPersonMessage,
} from "@openbot/shared/person-messages";
import { locale } from "./index";

/**
 * Escouade (#599) : le code du refus d'une relance qui referait ce que le collègue IA a déjà fait.
 * Le serveur l'envoie dans un RUN_ERROR (`PostgresAgentRunner.run`), et la conversation le lit pour
 * ne pas proposer de nouvelle relance (`refusedAsRedo` de `lib/copilot/retry-request.ts`).
 */
export const RETRY_WOULD_REDO_CODE =
  "conversation.retry_would_redo" satisfies PersonMessageCode;

/**
 * Escouade (#187, spec 11 §2) : la phrase d'une réponse d'erreur du serveur, dans la langue de
 * l'interface.
 *
 * Une réponse d'erreur porte un `code` et ses `params` à côté de `error`. Code connu, avec les
 * valeurs attendues : le texte du catalogue (`shared/person-messages.ts`), dans la langue de
 * l'interface. Sinon undefined, et l'appelant fait comme avant : il montre `error`, ou son repli.
 *
 * `client`, la dictée (`lib/dictation/recording.ts`) et les pièces jointes
 * (`components/channels/composer/attachments.ts`) lisent tous le code par ici. Le catalogue ne se
 * lit jamais directement depuis l'interface (`tests/interface-en-francais-imports.test.ts`).
 */
export function personMessage(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { code, params } = body as { code?: unknown; params?: unknown };
  return readPersonMessage(code, params, locale());
}
