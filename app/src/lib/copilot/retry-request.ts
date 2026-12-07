// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { RETRY_WOULD_REDO_CODE } from "@/lib/i18n/person-messages";

/**
 * Escouade (#527) : ce que relance « Réessayer » dans une conversation.
 *
 * La dernière demande de la personne, c'est-à-dire le dernier message `user` du fil, et le fil
 * jusqu'à elle. Ce qui la suit (une réponse à moitié écrite, des étapes, une réponse entière) est
 * retiré avant de relancer, et le run repart sans message nouveau. C'est le « Régénérer » que le
 * serveur sait écrire (#259, `regenerateCut` de `server/src/runtime/postgres-agent-runner.ts`) : un
 * run du navigateur qui ne porte aucun message nouveau remplace, en base, ce qui suit le dernier
 * message qu'il renvoie. La demande n'est donc ni retapée ni ajoutée une seconde fois.
 *
 * Le run lui-même passe par le chemin d'envoi de la conversation (`ChannelChat`), jamais par un
 * second chemin : voir `retry` dans `lib/copilot/conversation.tsx`.
 */

/** L'index de la dernière demande de la personne, ou -1 quand le fil n'en a aucune. */
export function lastRequestIndex(
  messages: readonly { role: string }[],
): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}

/**
 * Le fil jusqu'à la dernière demande de la personne, incluse ; null quand il n'y a rien à relancer.
 * Le même tableau quand rien ne suit la demande, pour qu'un appelant sache qu'il n'a rien à couper.
 */
export function untilLastRequest<Message extends { role: string }>(
  messages: readonly Message[],
): readonly Message[] | null {
  const index = lastRequestIndex(messages);
  if (index === -1) return null;
  return index === messages.length - 1
    ? messages
    : messages.slice(0, index + 1);
}

/**
 * Escouade (#527) : le collègue IA a-t-il déjà agi depuis la dernière demande ? Un appel d'outil, ou
 * son résultat, la suit dans le fil : une page ouverte dans le navigateur, une écriture dans une
 * application, une commande sur l'ordinateur.
 *
 * « Réessayer » coupe le fil après la demande, en base comme à l'écran (`regenerateCut`). Après une
 * action, le collègue IA repartirait sans trace de ce qu'il a fait, et pourrait la refaire en
 * silence : une écriture déjà autorisée, un formulaire déjà envoyé. Le bouton n'est donc pas proposé.
 *
 * Un appel sans résultat compte aussi : l'action a pu partir sans que son résultat arrive jusqu'ici.
 */
export function actedSinceLastRequest(
  messages: readonly { role: string; toolCalls?: readonly unknown[] }[],
): boolean {
  const index = lastRequestIndex(messages);
  if (index === -1) return false;
  return messages.slice(index + 1).some(acts);
}

/**
 * Escouade (#527, seconde revue de la PR 546) : le fil enregistré montre-t-il une action après cette
 * demande, repérée par son id ? Le serveur a pu agir sans que l'écran le voie : réseau coupé pendant
 * le tour, flux cassé, étapes arrivées entre le clic et la coupe. La copie de l'écran ne suffit donc
 * pas : `ChannelChat` relit le fil enregistré juste avant de couper.
 *
 * Une demande absente du fil enregistré n'y a rien derrière elle. Elle peut pourtant avoir un run en
 * cours : le fil enregistré ne montre que les runs finis. La relance part alors, et c'est le runtime
 * qui la refuse (« Thread already running »), car `onConcurrentRun` n'est pas réglé dans
 * `server/src/index.ts` et vaut `throw`. Ce refus protège ce cas : passer à `"supersede"` le
 * retirerait. Le run peut aussi finir entre cette relecture et l'arrivée de la relance : le serveur
 * refuse alors la relance à son arrivée (#599, `refusedAsRedo`).
 */
export function actedAfterRequest(
  messages: readonly {
    id?: string;
    role: string;
    toolCalls?: readonly unknown[];
  }[],
  requestId: string,
): boolean {
  const index = messages.findIndex(
    (message) => message.role === "user" && message.id === requestId,
  );
  if (index === -1) return false;
  return messages.slice(index + 1).some(acts);
}

/**
 * Escouade (#599) : le serveur a-t-il refusé cette relance, parce qu'elle effacerait des étapes déjà
 * faites et que le collègue IA les referait ? Il le dit par un RUN_ERROR qui porte ce code, au lieu de
 * lancer le run (`PostgresAgentRunner.run`). C'est la même vérification que `actedAfterRequest`,
 * faite à l'arrivée du run : elle voit aussi un run qui a fini entre la relecture et la relance.
 */
export function refusedAsRedo(event: unknown): boolean {
  return (
    typeof event === "object" &&
    event !== null &&
    (event as { code?: unknown }).code === RETRY_WOULD_REDO_CODE
  );
}

/** Un appel d'outil, ou son résultat. */
function acts(message: { role: string; toolCalls?: readonly unknown[] }) {
  return (
    message.role === "tool" ||
    (Array.isArray(message.toolCalls) && message.toolCalls.length > 0)
  );
}
