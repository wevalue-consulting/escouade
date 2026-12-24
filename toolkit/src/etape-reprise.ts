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
 * Le premier et le dernier message du pas qui contient cette place. Une phrase écrite entre deux
 * actions coupe un même pas en plusieurs messages du collègue IA, qui se suivent : la réponse d'un
 * outil ou une parole de la personne ferme le pas.
 */
function bornesDuPas(
  messages: readonly Message[],
  place: number,
): [debut: number, fin: number] {
  let debut = place;
  let fin = place;
  while (messages[debut - 1]?.role === "assistant") debut -= 1;
  while (messages[fin + 1]?.role === "assistant") fin += 1;
  return [debut, fin];
}

/** Tous les appels du pas qui a fait celui-ci, dans leur ordre, d'un message à l'autre. */
export function appelsDuPas(messages: readonly Message[], toolCallId: string) {
  const place = placeDeLEtape(messages, new Set([toolCallId]));
  if (place === -1) return [];
  const [debut, fin] = bornesDuPas(messages, place);
  return messages.slice(debut, fin + 1).flatMap(appelsDe);
}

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
    [...appelsDuPas(messages, toolCallId), ...appelsDe(fil[place])].map(
      ({ id }) => id,
    ),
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

/**
 * La clé des `forwardedProps` où une reprise nomme le message de la personne, ou le passage de
 * routine, qu'elle finit. Seul le serveur l'écrit (`sansChaine`, `server/src/agents/chaine.ts`). Elle
 * suit le tour d'un pas à l'autre, et d'une carte à la suivante par l'instantané.
 */
export const PASSAGE_PROP = "escouadePassage";

const dernierDeLaPersonne = (messages: readonly Message[]) =>
  messages.findLast(({ role }) => role === "user")?.id;

/**
 * Les `forwardedProps` d'une reprise, avec le passage qu'elle finit si la personne a réécrit ou si la
 * routine a été relancée depuis. Une seconde carte ouverte par la reprise garde celui de la première.
 */
export function avecLePassage(
  props: unknown,
  instantane: readonly Message[],
  messages: readonly Message[],
): unknown {
  const connues = props && typeof props === "object" ? props : {};
  const passage = dernierDeLaPersonne(instantane);
  if (
    PASSAGE_PROP in connues ||
    !passage ||
    passage === dernierDeLaPersonne(messages)
  )
    return props;
  return { ...connues, [PASSAGE_PROP]: passage };
}

/** La conversation jusqu'au passage que ces `forwardedProps` nomment, lui compris ; entière sinon. */
export function jusquAuPassage(messages: Message[], props: unknown): Message[] {
  const passage =
    props && typeof props === "object"
      ? (props as Record<string, unknown>)[PASSAGE_PROP]
      : undefined;
  const place = messages.findIndex(
    ({ id, role }) => role === "user" && id === passage,
  );
  return place === -1 ? messages : messages.slice(0, place + 1);
}

/**
 * Chaque réponse d'outil juste derrière le message qui a fait l'appel, dans son ordre. Un pas coupé par
 * une phrase se garde « message, message, réponses » ; l'API Chat Completions refuse qu'un autre message
 * vienne entre un appel et ses réponses. La même liste quand rien n'est à déplacer.
 *
 * Une phrase écrite après la dernière action passe avant elle, si la liste finissait sur une réponse :
 * elle finirait sinon sur une parole du collègue IA, que des fournisseurs refusent.
 */
function reponsesRapprochees(messages: Message[]): Message[] {
  // Le dernier message qui a fait l'appel : un fournisseur peut réemployer un identifiant.
  const auteur = new Map<string, number>();
  const derriere = new Map<number, Message[]>();
  const libres: [message: Message, index: number][] = [];
  for (const [index, message] of messages.entries()) {
    for (const { id } of appelsDe(message)) auteur.set(id, index);
    const place =
      message.role === "tool" ? auteur.get(message.toolCallId) : undefined;
    if (place === undefined) libres.push([message, index]);
    else derriere.set(place, [...(derriere.get(place) ?? []), message]);
  }
  const rangees = libres.flatMap(([message, index]) => [
    message,
    ...(derriere.get(index) ?? []),
  ]);
  if (messages.at(-1)?.role === "tool") {
    const fin = rangees.findLastIndex(
      (message) => message.role !== "assistant" || appelsDe(message).length > 0,
    );
    const phrases = rangees.splice(fin + 1);
    const dernierAppel = rangees.findLastIndex(
      (message) => appelsDe(message).length > 0,
    );
    rangees.splice(Math.max(dernierAppel, 0), 0, ...phrases);
  }
  return rangees.every((message, index) => message === messages[index])
    ? messages
    : rangees;
}

/**
 * Pour le modèle seulement : l'étape reprise et ses réponses en dernier, si la conversation a continué
 * depuis. Elle finirait sinon sur une réponse du collègue IA, que des fournisseurs refusent, et rien ne
 * dirait au modèle ce qui vient d'arriver. Sans réponse encore dans la liste, l'étape ne bouge pas :
 * l'agent l'ajoutera lui-même (`input.resume`).
 *
 * Avant ce que la reprise a déjà fait, pourtant ({@link debutDeLEssaiRate}, #2185) : relu avant l'étape
 * de la carte, ce travail semblait venir d'avant elle, et le modèle le refaisait. Chaque réponse déjà dans la liste suit son message
 * ({@link reponsesRapprochees}).
 */
export function etapeRepriseEnDernier(
  messages: Message[],
  appels: ReadonlySet<string>,
): Message[] {
  return reponsesRapprochees(etapeALaFin(messages, appels));
}

/**
 * Où commence, dans la suite de l'étape, ce qu'un essai raté de la reprise a fait. Le modèle a échoué
 * après ses outils : la liste finit sur des appels qui ont tous leur réponse, sans parole ensuite. Un
 * tour fini finit par une parole, et un tour qui attend une carte, par un appel sans réponse. Rend la
 * longueur de la suite quand il n'y en a pas.
 */
function debutDeLEssaiRate(suite: readonly Message[]): number {
  const debut =
    suite.findLastIndex(
      (message) =>
        message.role === "user" ||
        (message.role === "assistant" && appelsDe(message).length === 0),
    ) + 1;
  const essai = suite.slice(debut);
  const repondus = new Set(
    essai.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    ),
  );
  const appels = essai.flatMap(appelsDe);
  return appels.length > 0 && appels.every(({ id }) => repondus.has(id))
    ? debut
    : suite.length;
}

function etapeALaFin(
  messages: Message[],
  appels: ReadonlySet<string>,
): Message[] {
  const place = placeDeLEtape(messages, appels);
  const [debut, fin] = bornesDuPas(messages, place);
  const suite = messages.slice(fin + 1);
  if (
    place === -1 ||
    !suite.some(avance) ||
    !suite.some((m) => m.role === "tool" && appels.has(m.toolCallId))
  )
    return messages;
  const siens = new Set(
    messages
      .slice(debut, fin + 1)
      .flatMap(appelsDe)
      .map(({ id }) => id),
  );
  const deLEtape = (message: Message, index: number) =>
    (index >= debut && index <= fin) ||
    (index > fin && message.role === "tool" && siens.has(message.toolCallId));
  const essai = fin + 1 + debutDeLEssaiRate(suite);
  const autres = (voulu: (index: number) => boolean) =>
    messages.filter(
      (message, index) => voulu(index) && !deLEtape(message, index),
    );
  return [
    ...autres((index) => index < essai),
    ...messages.filter(deLEtape),
    ...autres((index) => index >= essai),
  ];
}
