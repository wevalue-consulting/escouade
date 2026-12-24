// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { Segment } from "prompt-area/helpers";
import { useSyncExternalStore } from "react";
import { toDraft } from "@/components/channels/composer/draft";
import {
  outboxSession,
  subscribeSession,
} from "@/components/channels/composer/offline-outbox";
import { toast } from "@/components/ui/toast";
import { t } from "@/lib/i18n";
import { newId } from "@/lib/new-id";

/**
 * Escouade (#779) : ce qu'une personne a envoyé à un groupe, et qui a échoué après son départ, ou
 * alors que le groupe ne lui est plus ouvert.
 *
 * L'envoi part de TanStack Query, même si l'écran du groupe s'est fermé (`lib/groups.ts`). S'il
 * échoue alors, la zone de saisie qui rendrait les mots n'existe plus, et l'erreur n'a plus d'écran.
 * La vue fermée les confie donc ici :
 * - un avis le dit où que soit la personne (`Toaster`, à la racine), avec la raison et ses mots. Il
 *   reste jusqu'à ce qu'elle le ferme. Il porte les mots eux-mêmes, car le groupe peut ne plus lui
 *   être ouvert : retirée du groupe, elle n'y retrouverait pas de zone de saisie ;
 * - la prochaine zone de saisie de ce groupe les reprend, mention comprise, devant ce qui y est déjà
 *   écrit. Rien ne se renvoie tout seul, comme pour un sujet (`offline-outbox.ts`, #555).
 *
 * DE LA MÉMOIRE DANS UN ONGLET, ET D'UNE SEULE SESSION (#1098). Une vue d'avant la déconnexion ne
 * dépose plus rien, et la déconnexion oublie les mots et vide les avis : `Toaster` reste monté sur
 * la page de connexion.
 */
export type ReturnedWords = {
  segments: Segment[];
  /** La question ouverte quand ils ont été écrits : leur brouillon est le sien (#1125). */
  questionId: string | undefined;
};

const NONE: readonly ReturnedWords[] = [];
const waiting = new Map<string, readonly ReturnedWords[]>();
/** Les avis encore à fermer, et leur groupe. */
const notices = new Map<string, string>();
const listeners = new Set<() => void>();
let session = outboxSession();

function changed() {
  for (const listener of listeners) listener();
}

function closeNotice(id: string) {
  notices.delete(id);
  // Vidé d'abord : l'avis reste dans la page le temps de son mouvement de sortie.
  toast.update(id, {
    title: undefined,
    description: undefined,
    actionProps: undefined,
  });
  toast.close(id);
}

subscribeSession(() => {
  if (session === outboxSession()) return;
  session = outboxSession();
  waiting.clear();
  for (const id of [...notices.keys()]) closeNotice(id);
  changed();
});

async function copy(id: string, text: string) {
  let said = t("Copié", "Copied");
  try {
    // Absent hors d'un contexte sûr : c'est un échec, et les mots se sélectionnent dans l'avis.
    await navigator.clipboard.writeText(text);
  } catch {
    said = t("Échec de la copie", "Copy failed");
  }
  if (notices.has(id))
    toast.update(id, {
      actionProps: { children: said, onClick: () => void copy(id, text) },
    });
}

/**
 * L'envoi d'une vue fermée depuis, ou qui ne montre plus le groupe, a échoué. `from` est la session de
 * cette vue. `held` : personne n'a repris les mots, et la prochaine zone de saisie les attend.
 */
export function returnToGroup({
  channelId,
  groupName,
  words,
  error,
  from,
  held,
}: {
  channelId: string;
  groupName: string | undefined;
  words: ReturnedWords;
  error: unknown;
  from: number;
  held: boolean;
}): void {
  if (from !== outboxSession()) return;
  if (held)
    waiting.set(channelId, [...(waiting.get(channelId) ?? NONE), words]);
  const id = `returned-to-group:${newId()}`;
  const { text } = toDraft(words.segments);
  notices.set(id, channelId);
  toast.add({
    id,
    type: "error",
    // « N'a pas abouti », et non « n'est pas parti » : une réponse perdue en route ne dit pas si le
    // serveur a pris le message. La raison, elle, le précise (`unreachable`, `lib/client.ts`).
    title: groupName
      ? t(
          `Votre envoi au groupe « ${groupName} » n'a pas abouti.`,
          `Your message to the group “${groupName}” did not go through.`,
        )
      : t(
          "Votre envoi à un groupe n'a pas abouti.",
          "Your message to a group did not go through.",
        ),
    description: (
      <>
        {error instanceof Error ? (
          <span className="block">{error.message}</span>
        ) : null}
        <span
          className="mt-1 block max-h-32 select-text overflow-y-auto whitespace-pre-wrap break-words text-foreground"
          // Sélectionner les mots ne fait pas glisser l'avis hors de l'écran.
          data-base-ui-swipe-ignore=""
          data-slot="returned-words"
        >
          {text}
        </span>
      </>
    ),
    actionProps: {
      children: t("Copier", "Copy"),
      onClick: () => void copy(id, text),
    },
    onClose: () => notices.delete(id),
  });
  changed();
}

/** Un envoi à ce groupe a abouti : ses avis tombent, si leurs mots ont été repris. */
export function groupTookMessage(channelId: string): void {
  if (waiting.has(channelId)) return;
  for (const [id, group] of [...notices])
    if (group === channelId) closeNotice(id);
}

/** Retire et rend les mots qui attendent la zone de saisie de ce groupe. */
export function takeReturnedWords(channelId: string): readonly ReturnedWords[] {
  const words = waiting.get(channelId) ?? NONE;
  waiting.delete(channelId);
  return words;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Si des mots attendent la zone de saisie de ce groupe. */
export function useHasReturnedWords(channelId: string | undefined): boolean {
  const read = () => channelId !== undefined && waiting.has(channelId);
  return useSyncExternalStore(subscribe, read, read);
}
