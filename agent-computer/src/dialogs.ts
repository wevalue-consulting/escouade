// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1970) : les boîtes de dialogue que la page ouvre dans le navigateur d'un collègue IA
 * (`alert`, `confirm`, `prompt`, `beforeunload`).
 *
 * Quand personne ne les écoute, Playwright y répond seul : le clic sur « Envoyer » se disait réussi, la
 * page avait demandé « Envoyer ? » et reçu « Annuler », et rien ne le disait.
 *
 * LA RÉPONSE NE CHANGE PAS. Celle de Playwright 1.62.1 sans écouteur, lue dans sa source
 * (`Dialog._close`, `playwright-core/src/server/dialog.ts`) : `beforeunload` est accepté (la page se
 * quitte), toute autre boîte est annulée. Répondre « OK » enverrait, paierait ou supprimerait sans que
 * personne l'ait décidé. Seule nouveauté : le collègue IA l'apprend.
 *
 * TOUTE BOÎTE REÇOIT SA RÉPONSE. Dès qu'un écouteur existe, Playwright ne répond plus, et une boîte
 * sans réponse bloque la page. La réponse part donc d'abord, avant toute borne et tout compte, et quelle
 * que soit la personne aux commandes.
 *
 * Sans Playwright à l'import (un type seulement), comme `downloads.ts`.
 */
import type { BrowserContext, Dialog } from "playwright";

export type DialogKind = "alert" | "confirm" | "prompt" | "beforeunload";
/** `closed` : une `alert`, qui n'attend aucun choix. `failed` : la réponse n'a pas pu être donnée. */
export type DialogAnswer = "closed" | "cancelled" | "left" | "failed";

/** Ce que la réponse d'un geste dit d'une boîte. Le texte vient de la page. */
export type DialogReport = {
  kind: DialogKind;
  text: string;
  answer: DialogAnswer;
  /** La même boîte, plusieurs fois de suite. Absent pour une seule. */
  times?: number;
};

/** Boîtes différentes gardées entre deux réponses. Une page qui en ouvre en boucle n'en fait pas garder plus. */
export const MAX_DIALOGS = 5;
const MAX_TEXT = 500;

/** Le texte d'une boîte, sur une ligne, sans caractère invisible, borné. */
export function dialogText(message: string): string {
  // Coupé d'abord large : une page peut ouvrir une boîte de plusieurs mégaoctets.
  const clean = message
    .slice(0, MAX_TEXT * 4)
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
  const letters = Array.from(clean);
  return letters.length > MAX_TEXT
    ? `${letters.slice(0, MAX_TEXT).join("")}…`
    : clean;
}

function kindOf(type: string): DialogKind {
  return type === "alert" || type === "prompt" || type === "beforeunload"
    ? type
    : "confirm";
}

const ANSWERS: Record<DialogKind, DialogAnswer> = {
  alert: "closed",
  confirm: "cancelled",
  prompt: "cancelled",
  beforeunload: "left",
};

export type BotDialogs = ReturnType<typeof createDialogs>;

export function createDialogs(
  options: {
    /** Faux pendant qu'une personne tient le navigateur : ce qu'une page lui dit n'est pas répété au collègue IA. */
    botIsDriving?: () => boolean;
  } = {},
) {
  const watched = new WeakSet<object>();
  let kept: DialogReport[] = [];
  let more = false;

  function opened(dialog: Dialog): void {
    const kind = kindOf(dialog.type());
    const answered =
      kind === "beforeunload" ? dialog.accept() : dialog.dismiss();
    const report = note(kind, dialog.message());
    // Une page fermée entre-temps n'attend plus rien ; `dismiss` le sait, `accept` le dit par une erreur.
    answered.catch(() => {
      if (report) report.answer = "failed";
    });
  }

  function note(kind: DialogKind, message: string): DialogReport | undefined {
    if (options.botIsDriving && !options.botIsDriving()) return undefined;
    const text = dialogText(message);
    const same = kept.find((each) => each.kind === kind && each.text === text);
    if (same) {
      same.times = Math.min((same.times ?? 1) + 1, 1_000);
      return same;
    }
    if (kept.length >= MAX_DIALOGS) {
      more = true;
      return undefined;
    }
    const report: DialogReport = { kind, text, answer: ANSWERS[kind] };
    kept.push(report);
    return report;
  }

  return {
    /** Écoute ce navigateur, une fois. Le contexte couvre ses pages et celles qu'il ouvrira. */
    watch(context: Pick<BrowserContext, "on">): void {
      if (watched.has(context)) return;
      watched.add(context);
      context.on("dialog", opened);
    },

    /** Les boîtes ouvertes depuis la dernière réponse, une fois chacune. Vide presque toujours. */
    report(): { dialogs?: DialogReport[]; moreDialogs?: true } {
      if (kept.length === 0) return {};
      const news = {
        dialogs: kept.map((each) => ({ ...each })),
        ...(more ? { moreDialogs: true as const } : {}),
      };
      kept = [];
      more = false;
      return news;
    },
  };
}
