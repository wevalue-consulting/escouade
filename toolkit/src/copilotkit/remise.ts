// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type BaseEvent, EventType } from "@ag-ui/client";
import {
  type BuiltInAgentClassicConfig,
  type BuiltInAgentConfiguration,
  resolveModel,
} from "@copilotkit/runtime/v2";
import {
  QUEUED_MESSAGE_NOTICE,
  QUEUED_MESSAGE_NOTICE_WITH_REACTION,
} from "@openbot/shared/run-notices";
import {
  catchError,
  concatMap,
  concatWith,
  defer,
  EMPTY,
  finalize,
  from,
  ignoreElements,
  type Observable,
  of,
  tap,
  throwError,
} from "rxjs";
import { lastStepOf, type RunSteps, turnsIn } from "./last-step";

/**
 * Escouade (#428, spec 14 §2 et §3) : le message qu'une personne écrit à son collègue IA pendant
 * qu'il travaille, remis entre deux pas de son exécution, au lieu d'attendre la fin du tour.
 *
 * POURQUOI ICI. Le runtime ne prend que `maxSteps` et n'offre aucun point d'entrée entre deux pas.
 * L'enveloppe autour de l'appel au modèle, elle, est appelée avant chaque pas (`last-step.ts`).
 *
 * LE PROMPT. Avant chaque pas, l'enveloppe lit les messages en attente du fil (la file de #427, par
 * {@link RemiseEntreDeuxPas}) et les ajoute à la fin du prompt, donc après les résultats d'outils du
 * pas précédent, jamais entre un appel et son résultat : l'AI SDK ne lance le pas suivant qu'une fois
 * tous les résultats rendus. Ils forment un seul message de la personne, précédé de
 * {@link QUEUED_MESSAGE_NOTICE}. Au contraire de `told` (`last-step.ts`), ce message n'est pas d'une
 * fois : l'AI SDK refait le prompt de chaque pas avec ce que le modèle a dit et fait, sans lui, et
 * l'enveloppe le remet donc au même endroit dans le prompt de chaque pas qui suit, dans cette
 * exécution ({@link enPlace}). Il ne compte pas comme un pas : les pas se comptent par les tours du
 * modèle (`turnsIn`), et il n'en ajoute aucun.
 *
 * LES BORNES. Rien n'est remis dans les deux derniers pas d'une exécution (question 2) : le collègue
 * IA n'aurait plus le temps d'en tenir compte, le message attend. La remise n'ajoute aucun pas. Le
 * serveur ne rend que du texte (question 1) : un message qui porte une pièce jointe attend la fin du
 * tour, et ceux qui le suivent aussi.
 *
 * L'HISTORIQUE. L'enveloppe ne fait que le prompt. Le message doit aussi entrer dans la conversation,
 * à sa place : le navigateur le garde et le renvoie à l'exécution suivante, et le runner l'écrit en
 * base. Il passe donc par le flux de l'exécution, comme un message de la personne : `TEXT_MESSAGE_START`
 * de rôle `user`, `TEXT_MESSAGE_CONTENT` et `TEXT_MESSAGE_END` d'AG-UI 1.0.2, sous l'identifiant de
 * la file. Que ces événements appliqués (`defaultApplyEvents`) donnent un message de la personne,
 * c'est ce que le runner, le navigateur et la validation native font tous trois.
 *
 * Pour qu'ils arrivent à leur place, après les résultats d'outils du pas précédent et avant ce que dit
 * le pas qui les lit, l'enveloppe pose une marque au début du flux de ce pas : un début d'appel d'outil
 * (`tool-input-start`, fermé aussitôt) sous un nom que rien ne porte ({@link OUTIL_DE_REMISE}). L'AI
 * SDK le laisse passer dans l'ordre du flux sans l'ajouter à la réponse du pas (seul un `tool-call`
 * y entre) ; le runtime en fait un `TOOL_CALL_START` ; l'agent remplace cet événement par le message
 * ({@link avecLesMessagesRemis}). Émis directement depuis l'enveloppe, le message aurait pu précéder
 * des résultats d'outils que le runtime n'avait pas encore lus dans le flux.
 *
 * « LU ». La ligne de la file passe à « lu » juste avant l'appel, par un passage conditionnel : un
 * message pris pour cet appel ne se retire plus. Si le fournisseur accepte l'appel, la personne en est
 * prévenue (👀), et le message entre dans le flux : c'est le début du flux de ce pas qui le porte.
 *
 * UN REFUS DU FOURNISSEUR. Certains modèles refusent un message de la personne juste après un
 * résultat d'outil. Si le fournisseur refuse l'appel qui porte des messages remis, ils reviennent en
 * attente, à leur place, et le même pas est refait une fois, sans eux. Plus rien n'est remis dans
 * cette exécution : les messages attendent la fin du tour, comme avant la remise entre deux pas. Le
 * tour n'échoue que si le fournisseur refuse aussi le pas sans eux.
 *
 * DÉJÀ DANS LA CONVERSATION. Un message rendu à la file (exécution arrêtée, en erreur) est déjà dans
 * l'historique, sous l'identifiant de sa ligne. Une exécution qui le trouve dans ses messages ne le
 * remet pas : il part à la fin du tour, sous un nouvel identifiant, et ceux qui le suivent aussi.
 *
 * RIEN DE PERDU. Une exécution arrêtée, en erreur ou échue rend ses messages lus à la file
 * ({@link rendLaRemiseInterrompue}) : ils partent aussi dans le tour suivant, avec les messages non
 * remis. Stop reste une façon de réorienter.
 */

// Le contrat de modèle du runtime livré, comme `last-step.ts` le lit.
type Model = Extract<
  BuiltInAgentClassicConfig["model"],
  { specificationVersion: "v3" }
>;
type CallOptions = Parameters<Model["doStream"]>[0];
type Prompt = CallOptions["prompt"];
type StreamResult = Awaited<ReturnType<Model["doStream"]>>;
type Part = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

/** Un message de la file à remettre : ses mots, sous l'identifiant de sa ligne. */
export type MessageARemettre = { id: string; text: string };

/**
 * Ce que le serveur fait pour la remise, dans le fil de la personne (`server/src/channels/
 * file-d-attente.ts`). Chaque méthode est appelée avec le fil de l'exécution : un fil qui n'a pas de
 * file (celui d'un sous-agent, d'un relais en brouillon) n'a rien à remettre.
 */
export type RemiseEntreDeuxPas = {
  /**
   * Les messages en attente du fil, dans l'ordre d'arrivée, qui peuvent être remis maintenant : du
   * texte seul, jusqu'au premier message qui doit attendre la fin du tour, exclu.
   */
  aRemettre(threadId: string): Promise<readonly MessageARemettre[]>;
  /** Les passe à « lu », s'ils attendent encore. Rend ceux qui sont passés. */
  prendre(threadId: string, ids: readonly string[]): Promise<readonly string[]>;
  /** Le fournisseur a accepté l'appel qui les porte : la personne voit qu'ils sont lus. */
  remis(threadId: string): Promise<void>;
  /** Les rend à la file, à leur place, s'ils sont encore « lus ». */
  rendre(threadId: string, ids: readonly string[]): Promise<void>;
};

/** Les messages remis par un même appel, et où ils entrent dans le prompt. */
type Lot = {
  /** La longueur du prompt de l'AI SDK au moment de la remise : ils entrent après ce message. */
  position: number;
  /** L'identifiant de la marque qui les porte dans le flux. */
  marque: string;
  messages: readonly MessageARemettre[];
  /**
   * La ligne qui les précède dans le prompt : {@link QUEUED_MESSAGE_NOTICE}, ou, quand l'exécution
   * a l'outil des réactions (#429), {@link QUEUED_MESSAGE_NOTICE_WITH_REACTION}.
   */
  avis: string;
};

/** L'état de la remise pour une exécution. Un par agent, donc un par exécution (`commencerLaRemise`). */
export type RemiseEnCours = {
  /** Absent : rien n'est remis, et l'agent fait exactement ce qu'il faisait avant. */
  source?: RemiseEntreDeuxPas;
  threadId?: string;
  /** Les lots acceptés par le fournisseur, dans l'ordre. */
  lots: Lot[];
  /** Les lots dont le message n'est pas encore entré dans le flux, par leur marque. */
  aEmettre: Map<string, readonly MessageARemettre[]>;
  /**
   * Les marques que cette exécution a posées dans le flux. Seules elles sont remplacées : un appel
   * du modèle à {@link OUTIL_DE_REMISE} passe tel quel, comme tout appel à un outil inconnu.
   */
  marques: Set<string>;
  /** Les identifiants des messages déjà dans la conversation quand l'exécution a commencé. */
  dejaLa: Set<string>;
  /** Le fournisseur a refusé un appel qui portait des messages remis : plus rien n'est remis. */
  refusee: boolean;
  /** Les identifiants pris dans cette exécution, pour ne jamais les remettre deux fois. */
  pris: Set<string>;
  /** Les identifiants déjà rendus à la file. */
  rendus: Set<string>;
  /** Tient quand la file a repris tout ce qui lui a été rendu ({@link rendreLaRemise}). */
  renduEnCours: Promise<void>;
  /** L'exécution a été arrêtée (Stop, échéance, verrou perdu). */
  arretee: boolean;
  /**
   * Escouade (#429) : l'exécution a l'outil des réactions (`reactions.ts`). La ligne qui précède les
   * messages remis l'invite alors à réagir en même temps que son action suivante. Posé une fois, à
   * la construction de l'agent : il ne change pas d'une exécution à l'autre.
   */
  reagit: boolean;
};

/**
 * Le nom de l'outil de la marque. Aucun collègue IA n'a d'outil de ce nom. Un modèle peut quand même
 * l'appeler, comme tout outil qu'on ne lui a pas donné : son appel n'est pas une marque (l'identifiant
 * vient du fournisseur, pas de {@link RemiseEnCours.marques}), et l'AI SDK lui répond par une erreur
 * d'outil ordinaire.
 */
export const OUTIL_DE_REMISE = "escouade_message_remis";

const PREFIXE_DE_MARQUE = "escouade-remise:";

export function nouvelleRemise(source?: RemiseEntreDeuxPas): RemiseEnCours {
  return {
    ...(source ? { source } : {}),
    lots: [],
    aEmettre: new Map(),
    marques: new Set(),
    dejaLa: new Set(),
    refusee: false,
    pris: new Set(),
    rendus: new Set(),
    renduEnCours: Promise.resolve(),
    arretee: false,
    reagit: false,
  };
}

/**
 * Une nouvelle exécution part de rien, dans son fil, avec les identifiants des messages qu'elle
 * reçoit : un message de la file déjà parmi eux n'est pas remis une seconde fois.
 */
export function commencerLaRemise(
  remise: RemiseEnCours,
  threadId: string,
  messages: readonly { id: string }[] = [],
) {
  remise.threadId = threadId;
  remise.lots = [];
  remise.aEmettre = new Map();
  remise.marques = new Set();
  remise.dejaLa = new Set(messages.map((message) => message.id));
  remise.refusee = false;
  remise.pris = new Set();
  remise.rendus = new Set();
  remise.renduEnCours = Promise.resolve();
  remise.arretee = false;
}

function journal(type: string, error: unknown) {
  console.error(
    JSON.stringify({
      type,
      error: error instanceof Error ? error.name : "UnknownError",
    }),
  );
}

/** Le message de la personne qu'un lot ajoute au prompt : la ligne de contexte, puis ses mots. */
function messageDuLot(lot: Lot): Prompt[number] {
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: [lot.avis, ...lot.messages.map((message) => message.text)].join(
          "\n\n",
        ),
      },
    ],
  };
}

/**
 * Le prompt de l'AI SDK avec chaque lot remis à sa place : après le message où il était la fin du
 * prompt quand il a été remis. L'AI SDK refait le prompt de chaque pas en ajoutant à la fin ce que
 * le modèle a dit et fait : une position relevée dans un pas reste juste dans les suivants.
 */
export function enPlace(prompt: Prompt, lots: readonly Lot[]): Prompt {
  if (lots.length === 0) return prompt;
  const out: Prompt = [];
  let suivant = 0;
  const poser = (jusqua: number) => {
    while (suivant < lots.length && (lots[suivant]?.position ?? 0) <= jusqua) {
      const lot = lots[suivant];
      if (lot) out.push(messageDuLot(lot));
      suivant += 1;
    }
  };
  prompt.forEach((message, index) => {
    poser(index);
    out.push(message);
  });
  poser(Number.POSITIVE_INFINITY);
  return out;
}

/**
 * Escouade (#429) : le dernier message de la personne remis dans cette exécution, et accepté par le
 * fournisseur, ou rien. C'est celui que vise une réaction du collègue IA (`reactions.ts`).
 */
export function dernierMessageRemis(remise: RemiseEnCours): string | undefined {
  return remise.lots.at(-1)?.messages.at(-1)?.id;
}

/** Les identifiants des messages remis dans cette exécution qui n'ont pas encore été rendus. */
function aRendre(remise: RemiseEnCours): string[] {
  return remise.lots
    .flatMap((lot) => lot.messages.map((message) => message.id))
    .filter((id) => !remise.rendus.has(id));
}

/**
 * Rend à la file ces messages, une fois. Ne lève jamais. La promesse rendue ne se tient qu'une fois
 * rendus tous ceux que cette exécution a déjà commencé à rendre : un second appel, qui n'a rien de
 * nouveau, attend le premier (un arrêt rend tout de suite, et la fin de l'exécution l'attend).
 */
function rendreDesMessages(
  remise: RemiseEnCours,
  ids: readonly string[],
): Promise<void> {
  const { source, threadId } = remise;
  const nouveaux = ids.filter((id) => !remise.rendus.has(id));
  if (!source || threadId === undefined || nouveaux.length === 0)
    return remise.renduEnCours;
  for (const id of nouveaux) remise.rendus.add(id);
  remise.renduEnCours = remise.renduEnCours.then(() =>
    source.rendre(threadId, nouveaux).catch((error) => {
      journal("queue-delivery-give-back-failed", error);
    }),
  );
  return remise.renduEnCours;
}

/** Rend à la file tout ce que cette exécution a remis. Pour une exécution arrêtée ou en erreur. */
export function rendreLaRemise(remise: RemiseEnCours): Promise<void> {
  return rendreDesMessages(remise, aRendre(remise));
}

/** La marque d'un lot, au début du flux du pas qui le lit, ou seule si le flux n'a rien. */
function marquer(
  stream: ReadableStream<Part>,
  id: string,
): ReadableStream<Part> {
  let posee = false;
  const poser = (controller: TransformStreamDefaultController<Part>) => {
    posee = true;
    controller.enqueue({
      type: "tool-input-start",
      id,
      toolName: OUTIL_DE_REMISE,
    } as Part);
    controller.enqueue({ type: "tool-input-end", id } as Part);
  };
  return stream.pipeThrough(
    new TransformStream<Part, Part>({
      transform(part, controller) {
        if (posee) {
          controller.enqueue(part);
          return;
        }
        if (part.type === "stream-start") {
          controller.enqueue(part);
          poser(controller);
          return;
        }
        poser(controller);
        controller.enqueue(part);
      },
      flush(controller) {
        if (!posee) poser(controller);
      },
    }),
  );
}

/**
 * Le modèle d'une configuration enveloppé pour remettre, avant chaque pas, ce que la personne a écrit
 * pendant l'exécution. Voir le haut du fichier.
 *
 * Rendu tel quel, sans rien changer à ce qu'il faisait : sans source de messages, pour une
 * configuration par fabrique, sans outils ni pas à suivre (un seul pas : il n'y a pas d'« entre deux
 * pas »), ou un modèle que le runtime ne résout pas ici. Seul `doStream` remet : c'est le seul appel
 * de `streamText`, que le runtime fait pour chaque pas.
 */
export function remetEntreDeuxPas(
  configuration: BuiltInAgentConfiguration,
  steps: RunSteps,
  remise: RemiseEnCours,
  run: { unattended?: boolean } = {},
): BuiltInAgentConfiguration {
  const { source } = remise;
  if (!source) return configuration;
  if ("factory" in configuration) return configuration;
  const { maxSteps } = configuration;
  if (!maxSteps || maxSteps < 2 || !configuration.tools?.length)
    return configuration;
  let model: unknown;
  try {
    model = resolveModel(configuration.model, configuration.apiKey);
  } catch {
    return configuration;
  }
  if (!isModel(model)) return configuration;
  const inner = model;

  /**
   * Ce qui peut être remis à ce pas, pris pour lui : rien dans les deux derniers pas de l'exécution.
   * Une lecture ou une prise qui échoue ne fait pas échouer le pas : le message attend.
   */
  const prendrePourCePas = async (
    step: number,
  ): Promise<readonly MessageARemettre[]> => {
    const { threadId } = remise;
    if (threadId === undefined || remise.refusee) return [];
    if (step > lastStepOf(steps, maxSteps, run.unattended) - 2) return [];
    let lus: readonly MessageARemettre[];
    try {
      lus = await source.aRemettre(threadId);
    } catch (error) {
      journal("queue-delivery-read-failed", error);
      return [];
    }
    // Jusqu'au premier déjà dans la conversation, exclu : lui et ceux qui le suivent attendent la
    // fin du tour, pour garder l'ordre.
    const premierDejaLa = lus.findIndex((message) =>
      remise.dejaLa.has(message.id),
    );
    const candidats = (
      premierDejaLa === -1 ? lus : lus.slice(0, premierDejaLa)
    ).filter((message) => !remise.pris.has(message.id) && message.text.trim());
    if (candidats.length === 0) return [];
    let pris: readonly string[];
    try {
      pris = await source.prendre(
        threadId,
        candidats.map((message) => message.id),
      );
    } catch (error) {
      journal("queue-delivery-take-failed", error);
      return [];
    }
    const gardes = new Set(pris);
    const nouveaux = candidats.filter((message) => gardes.has(message.id));
    for (const message of nouveaux) remise.pris.add(message.id);
    return nouveaux;
  };

  const doStream = async (options: CallOptions): Promise<StreamResult> => {
    const turns = turnsIn(options.prompt);
    steps.before ??= turns;
    const step = turns - steps.before + 1;
    const nouveaux = await prendrePourCePas(step);
    if (nouveaux.length === 0)
      return inner.doStream({
        ...options,
        prompt: enPlace(options.prompt, remise.lots),
      });
    const lot: Lot = {
      position: options.prompt.length,
      marque: `${PREFIXE_DE_MARQUE}${crypto.randomUUID()}`,
      messages: nouveaux,
      avis: remise.reagit
        ? QUEUED_MESSAGE_NOTICE_WITH_REACTION
        : QUEUED_MESSAGE_NOTICE,
    };
    let result: StreamResult;
    try {
      result = await inner.doStream({
        ...options,
        prompt: enPlace(options.prompt, [...remise.lots, lot]),
      });
    } catch (error) {
      // Refusé par le fournisseur : rien n'est lu. Les messages reviennent à leur place, et attendent
      // la fin du tour : plus rien n'est remis dans cette exécution.
      remise.refusee = true;
      const ids = nouveaux.map((message) => message.id);
      for (const id of ids) remise.pris.delete(id);
      const { threadId } = remise;
      if (threadId !== undefined)
        await source.rendre(threadId, ids).catch((failure) => {
          journal("queue-delivery-give-back-failed", failure);
        });
      // Arrêtée pendant l'appel : rien à refaire.
      if (options.abortSignal?.aborted) throw error;
      journal("queue-delivery-refused", error);
      // Le même pas, une fois, sans eux. Un second refus est celui du pas : il remonte.
      return inner.doStream({
        ...options,
        prompt: enPlace(options.prompt, remise.lots),
      });
    }
    remise.lots.push(lot);
    remise.marques.add(lot.marque);
    remise.aEmettre.set(lot.marque, lot.messages);
    const { threadId } = remise;
    if (threadId !== undefined)
      void source.remis(threadId).catch((error) => {
        journal("queue-delivery-announce-failed", error);
      });
    return { ...result, stream: marquer(result.stream, lot.marque) };
  };

  const wrapped: Model = {
    specificationVersion: "v3",
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: (options) =>
      inner.doGenerate({
        ...options,
        prompt: enPlace(options.prompt, remise.lots),
      }),
    doStream,
  };
  return { ...configuration, model: wrapped };
}

/** Les événements d'un message de la personne, comme le navigateur l'aurait envoyé. */
function evenementsDuMessage(message: MessageARemettre): BaseEvent[] {
  return [
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: message.id,
      role: "user",
    } as BaseEvent,
    {
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: message.id,
      delta: message.text,
    } as BaseEvent,
    {
      type: EventType.TEXT_MESSAGE_END,
      messageId: message.id,
    } as BaseEvent,
  ];
}

/**
 * Le flux du runtime, chaque marque de cette exécution remplacée par les messages de la personne
 * qu'elle porte, un message par ligne de la file, sous son identifiant. Une marque qui ne porte plus
 * rien (déjà émise) est retirée : un faux appel d'outil n'entre jamais dans la conversation. Tout
 * autre début d'appel passe, même au nom de {@link OUTIL_DE_REMISE} : retiré, il laisserait la suite
 * de cet appel (arguments, fin, résultat) sans début, et l'exécution échouerait.
 */
export function avecLesMessagesRemis(
  source: Observable<BaseEvent>,
  remise: RemiseEnCours,
): Observable<BaseEvent> {
  if (!remise.source) return source;
  return source.pipe(
    concatMap((event) => {
      if (event.type !== EventType.TOOL_CALL_START) return of(event);
      const start = event as BaseEvent & { toolCallId?: unknown };
      const marque =
        typeof start.toolCallId === "string" ? start.toolCallId : "";
      if (!remise.marques.has(marque)) return of(event);
      const messages = remise.aEmettre.get(marque);
      remise.aEmettre.delete(marque);
      return messages ? from(messages.flatMap(evenementsDuMessage)) : EMPTY;
    }),
  );
}

/** Une fin d'exécution qui n'en est pas une : arrêtée par le runtime (`outcome.type: "cancelled"`). */
function annulee(event: BaseEvent): boolean {
  const outcome = (event as { outcome?: { type?: unknown } }).outcome;
  return outcome?.type === "cancelled";
}

/**
 * L'exécution, qui rend à la file ses messages lus si elle ne finit pas : arrêtée, en erreur, échue
 * (arrêtée par l'échéance d'un tour sans navigateur), ou abandonnée en route. Ils partent alors aussi
 * dans le tour suivant, avec les messages non remis.
 *
 * La fin attend que la file les ait repris : le runner n'écrit l'exécution et ne libère le fil
 * qu'après, si bien qu'une prise de l'onglet ou du serveur à la fin du tour les trouve en attente.
 * Une exécution qui finit (une réponse, une carte de validation, une question) garde ses messages
 * « lus » : ils sont dans l'historique, à leur place.
 */
export function rendLaRemiseInterrompue(
  source: Observable<BaseEvent>,
  remise: RemiseEnCours,
): Observable<BaseEvent> {
  if (!remise.source) return source;
  return defer(() => {
    let finie = false;
    let terminee = false;
    return source.pipe(
      tap((event) => {
        if (event.type === EventType.RUN_FINISHED) finie = !annulee(event);
        if (event.type === EventType.RUN_ERROR) {
          finie = false;
          void rendreLaRemise(remise);
        }
      }),
      concatWith(
        defer(() =>
          finie && !remise.arretee
            ? EMPTY
            : from(rendreLaRemise(remise)).pipe(ignoreElements()),
        ),
      ),
      catchError((error: unknown) =>
        from(rendreLaRemise(remise)).pipe(
          ignoreElements(),
          concatWith(throwError(() => error)),
        ),
      ),
      tap({
        complete: () => {
          terminee = true;
        },
        error: () => {
          terminee = true;
        },
      }),
      finalize(() => {
        if (!terminee) void rendreLaRemise(remise);
      }),
    );
  });
}

function isModel(model: unknown): model is Model {
  return (
    typeof model === "object" &&
    model !== null &&
    (model as { specificationVersion?: unknown }).specificationVersion === "v3"
  );
}
