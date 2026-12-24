// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1970) : les boîtes de dialogue ouvertes pendant qu'une personne a la main sur le navigateur
 * d'un collègue IA, dites à cette personne, et à elle seule.
 *
 * Elle agit par son écran en direct (`/stream`), et l'avis part par là, dès que la boîte a sa réponse :
 * une boîte tardive, qu'aucun clic n'attend plus, arrive aussi. L'autre chemin, `/human/*`, répond à
 * chaque geste, et dit dans sa réponse les boîtes ouvertes pendant ce geste.
 *
 * L'ordinateur ne sait pas quelle personne regarde un écran : plusieurs voient celui d'un collègue IA
 * partagé. Il sait en revanche quel écran a agi depuis que la main a été prise, ce que seul fait celui de
 * la personne qui l'a. L'avis attend donc ce premier geste, un mouvement de souris suffit, et il est
 * oublié dès que la main change.
 *
 * Le texte de la boîte n'est écrit dans aucun journal.
 */
import {
  createDialogList,
  type DialogAnswer,
  type DialogKind,
  type DialogReport,
} from "./dialogs";

/** Une page qui ouvre des boîtes en boucle n'envoie pas plus d'un message par intervalle. */
const GROUPED_MS = 150;

export type PersonDialogsMessage = {
  type: "page-dialogs";
  dialogs: DialogReport[];
  moreDialogs?: true;
};

export function createPersonDialogs<Screen>(options: {
  /** Ce qui distingue une prise en main d'une autre ; `undefined` quand personne n'a la main. */
  hold: () => string | undefined;
  /** Envoie à cet écran s'il est toujours celui du navigateur. Faux : rien n'est parti. */
  send: (screen: Screen, message: PersonDialogsMessage) => boolean;
  groupedMs?: number;
}) {
  let heldAt: string | undefined;
  let forScreen = createDialogList();
  let forGesture = createDialogList();
  let screen: Screen | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** La prise en main en cours. Ce qui venait d'une autre est oublié. */
  function current(): string | undefined {
    const now = options.hold();
    if (now !== heldAt) {
      heldAt = now;
      forScreen = createDialogList();
      forGesture = createDialogList();
      screen = undefined;
    }
    return now;
  }

  function soon(): void {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (current() === undefined || screen === undefined) return;
      const news = forScreen.take();
      if (!news.dialogs) return;
      const message = { type: "page-dialogs" as const, ...news };
      if (options.send(screen, { ...message, dialogs: news.dialogs })) return;
      // L'écran est parti : gardées pour le suivant de la même personne.
      screen = undefined;
      for (const { kind, text, answer } of news.dialogs)
        forScreen.add(kind, text, answer);
    }, options.groupedMs ?? GROUPED_MS);
  }

  return {
    /** Une boîte vient de s'ouvrir. Ce que cela rend se dit une fois sa réponse donnée. */
    opened(kind: DialogKind, message: string): (answer: DialogAnswer) => void {
      const during = current();
      if (during === undefined) return () => undefined;
      const gesture = forGesture.add(kind, message);
      return (answer) => {
        if (gesture && answer === "failed") gesture.answer = answer;
        if (current() !== during) return;
        forScreen.add(kind, message, answer);
        soon();
      };
    },

    /** Cet écran vient d'agir, main en main : c'est celui de la personne qui l'a. */
    acted(by: Screen): void {
      if (current() === undefined || screen === by) return;
      screen = by;
      soon();
    },

    /** Un geste de `/human/*` commence : ce qui s'est ouvert avant n'est pas de lui. */
    gestureStarts(): void {
      current();
      forGesture.take();
    },
    /** Les boîtes ouvertes pendant ce geste. */
    gestureReport: () => {
      current();
      return forGesture.take();
    },
  };
}
