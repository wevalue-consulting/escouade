// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { HANDOFF_MAYBE_LOST } from "@openbot/shared/handoff-markers";
import { locale, t } from "@/lib/i18n";
import { outcomeForPerson } from "@/lib/i18n/server-words";
import { asText } from "@/lib/plugins/tool-result";

/**
 * Escouade (#524, point 5) : ce qu'une personne lit de la réponse de `message_bot` ou de
 * `ask_person`, sous la carte dépliée du fil.
 *
 * Cette réponse est écrite pour le collègue IA, en anglais, souvent avec une consigne (« End your
 * turn now… », « Tell the person… »). La carte de `message_bot` la montrait telle quelle. En
 * français, la carte montre la phrase de la personne quand la réponse est connue : une issue des
 * validations ou d'un partage privé déjà parti (`outcomeForPerson`), ou un relais peut-être perdu
 * après la prise de l'accord ({@link HANDOFF_MAYBE_LOST}). Une autre réponse n'est pas montrée : le
 * titre dit déjà ce qui s'est passé (« A demandé à », « Bloqué »), et l'interface française ne
 * montre pas la phrase anglaise du modèle, comme la carte d'aide de l'ordinateur
 * (`handoffReasonForPerson`). En anglais, `keepUnknown` garde la réponse telle quelle, comme avant.
 */
export function coordinationResultForPerson(
  result: unknown,
  options: { keepUnknown: boolean },
): string | undefined {
  if (typeof result !== "string") return undefined;
  const answer = asText(result).trim();
  if (!answer) return undefined;
  if (answer.startsWith(HANDOFF_MAYBE_LOST))
    return t(
      "Peut-être pas parti : l'accord donné pour ce relais a servi, puis l'envoi a échoué. Rien ne repart de lui-même sur cet accord.",
      "May not have been sent: the permission for this handoff was used, then sending it failed. Nothing goes out again on that permission by itself.",
    );
  const said = outcomeForPerson(answer);
  if (said !== answer) return said;
  return locale() !== "fr" && options.keepUnknown ? answer : undefined;
}
