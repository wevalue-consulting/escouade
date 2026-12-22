// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message } from "@ag-ui/client";

/*
 * Escouade (#1848) : UNE CARTE RÉPONDUE APRÈS UN AUTRE MESSAGE.
 *
 * Une carte attend sans limite de temps. La personne écrit autre chose, le collègue IA fait et répond,
 * puis elle répond à la carte. La reprise repartait de l'instantané pris à l'ouverture de la carte : le
 * modèle ne voyait ni ces messages, ni ces actions, et refaisait ce qui était fait.
 *
 * La reprise lit donc aussi la suite du fil ({@link ecritDepuis}). Et comme la réponse à la carte est
 * ce qui vient d'arriver, le modèle lit l'étape reprise en dernier ({@link etapeRepriseEnDernier}). Le
 * fil enregistré, lui, garde son ordre : l'étape reste où la carte s'est ouverte.
 */

const appelsDe = (message: Message | undefined) =>
  message?.role === "assistant" ? (message.toolCalls ?? []) : [];

/** Une parole ou une étape, par opposition à la réponse d'un outil. */
const avance = ({ role }: Message) => role === "user" || role === "assistant";

/** La place du message qui a fait l'un de ces appels, le dernier s'il y en a plusieurs ; -1 sinon. */
const placeDeLEtape = (
  messages: readonly Message[],
  appels: ReadonlySet<string>,
) =>
  messages.findLastIndex((message) =>
    appelsDe(message).some(({ id }) => appels.has(id)),
  );

/**
 * Ce que le fil contient depuis l'étape reprise, et que l'instantané n'a pas. Rien tant que personne
 * n'a parlé ni agi depuis : la reprise est alors celle d'avant. Rien non plus si le fil n'a plus
 * l'étape : rien ne dit ce qui la suit.
 */
export function ecritDepuis(
  reprise: {
    messageId: string;
    snapshot: { messages: readonly Message[]; toolCallId: string };
  },
  fil: readonly Message[],
): Message[] {
  const { messages, toolCallId } = reprise.snapshot;
  const appel = new Set([toolCallId]);
  const etape = messages[placeDeLEtape(messages, appel)];
  // Par le message d'abord : un fournisseur peut réemployer l'identifiant d'un appel.
  const parMessage = fil.findIndex(({ id }) => id === etape?.id);
  const place = parMessage === -1 ? placeDeLEtape(fil, appel) : parMessage;
  if (place === -1) return [];
  const connus = new Set([reprise.messageId, ...messages.map(({ id }) => id)]);
  const deLEtape = new Set(
    [...appelsDe(etape), ...appelsDe(fil[place])].map(({ id }) => id),
  );
  const suite = fil
    .slice(place + 1)
    .filter(
      (message) =>
        !connus.has(message.id) &&
        !(message.role === "tool" && deLEtape.has(message.toolCallId)),
    );
  return suite.some(avance) ? suite : [];
}

/** La conversation jusqu'à l'étape que ces appels désignent, elle comprise ; entière sans elle. */
export function jusquALEtape(
  messages: Message[],
  appels: ReadonlySet<string>,
): Message[] {
  const place = placeDeLEtape(messages, appels);
  return place === -1 ? messages : messages.slice(0, place + 1);
}

/**
 * Pour le modèle seulement : l'étape reprise et ses réponses en dernier, si la conversation a continué
 * depuis. Elle finirait sinon sur une réponse du collègue IA, que des fournisseurs refusent, et rien ne
 * dirait au modèle ce qui vient d'arriver. Sans réponse encore dans la liste, rien ne bouge : l'agent
 * l'ajoutera lui-même (`input.resume`).
 */
export function etapeRepriseEnDernier(
  messages: Message[],
  appels: ReadonlySet<string>,
): Message[] {
  const place = placeDeLEtape(messages, appels);
  const suite = messages.slice(place + 1);
  if (
    place === -1 ||
    !suite.some(avance) ||
    !suite.some((m) => m.role === "tool" && appels.has(m.toolCallId))
  )
    return messages;
  const siens = new Set(appelsDe(messages[place]).map(({ id }) => id));
  const deLEtape = (message: Message, index: number) =>
    index === place ||
    (index > place && message.role === "tool" && siens.has(message.toolCallId));
  return [
    ...messages.filter((message, index) => !deLEtape(message, index)),
    ...messages.filter(deLEtape),
  ];
}
