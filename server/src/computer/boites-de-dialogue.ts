// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1970) : ce que l'ordinateur dit des boîtes de dialogue que la page a ouvertes
 * (`agent-computer/src/dialogs.ts`), revérifié, et la phrase que le collègue IA en lit.
 *
 * Comme pour un fichier téléchargé (`telechargements.ts`) : le texte de la boîte vient de la page et
 * reste dans `dialogs`, un champ que l'enveloppe des contenus non fiables nomme. Il n'entre jamais dans
 * `dialogNote`, qui est de nous. Un ordinateur d'avant #1970 ne dit rien, et la réponse ne change pas.
 *
 * LA PHRASE N'ENVOIE PAS VERS LA PRISE EN MAIN. Quand la personne tient le navigateur du collègue IA et
 * clique elle-même, la boîte est annulée pour elle aussi, sans qu'elle la voie (vérifié en vrai
 * navigateur, `agent-computer/tests/boite-de-dialogue-computer.test.ts`).
 */
const KINDS = ["alert", "confirm", "prompt", "beforeunload"] as const;
const ANSWERS = ["closed", "cancelled", "left", "failed"] as const;

export type ComputerDialogReport = {
  kind: (typeof KINDS)[number];
  text: string;
  answer: (typeof ANSWERS)[number];
  times?: number;
};

export type WithDialogs = {
  dialogs?: ComputerDialogReport[];
  dialogNote?: string;
};

const MAX_REPORTED = 5;
const MAX_TEXT = 501;

function checked(value: unknown): ComputerDialogReport | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { kind, text, answer, times } = value as Record<string, unknown>;
  const known = KINDS.find((each) => each === kind);
  const given = ANSWERS.find((each) => each === answer);
  if (!known || !given || typeof text !== "string") return undefined;
  return {
    kind: known,
    text: Array.from(text.replace(/[\p{Cc}\p{Cf}]+/gu, " "))
      .slice(0, MAX_TEXT)
      .join(""),
    answer: given,
    ...(typeof times === "number" && Number.isSafeInteger(times) && times > 1
      ? { times }
      : {}),
  };
}

/** Ce que le collègue IA doit en conclure, une phrase par cas. Rien de la page n'y entre. */
function noteFor(
  reports: readonly ComputerDialogReport[],
  more: boolean,
): string {
  const answered = (answer: ComputerDialogReport["answer"]) =>
    reports.some((report) => report.answer === answer);
  const sentences: string[] = [];
  if (answered("cancelled"))
    sentences.push(
      "The page opened a dialog box that waits for a choice, and it was cancelled: OK is never answered for the person. So what you meant to do most likely did not happen. If it was sending a form, treat it as not sent. Do not repeat the action: the box would be cancelled again. Tell the person what the box asked, and that this step has to be done in their own browser. Asking them to take control of this one does not help: the box is cancelled for them too.",
    );
  if (answered("closed"))
    sentences.push("The page showed a message box, and it was closed.");
  if (answered("left"))
    sentences.push(
      "The page asked for confirmation before being left, and it was left. What was typed there and not saved is lost.",
    );
  if (answered("failed"))
    sentences.push(
      "A dialog box could not be answered, so the page may be stuck. Open the page again before going on, and do not say the action was done.",
    );
  if (more) sentences.push("The page opened more boxes than are listed here.");
  return sentences.join(" ");
}

/** La réponse de l'ordinateur, ses boîtes de dialogue revérifiées et dites. Sans boîte, elle ne change pas. */
export function withDialogs<T extends object>(result: T): T & WithDialogs {
  const {
    dialogs,
    moreDialogs,
    dialogNote: _ours,
    ...rest
  } = result as T & {
    dialogs?: unknown;
    moreDialogs?: unknown;
    dialogNote?: unknown;
  };
  const listed = Array.isArray(dialogs) ? dialogs : [];
  const reports = listed
    .slice(0, MAX_REPORTED)
    .map(checked)
    .filter((report) => report !== undefined);
  if (reports.length === 0) return rest as T;
  return {
    ...(rest as T),
    dialogs: reports,
    dialogNote: noteFor(
      reports,
      moreDialogs === true || listed.length > MAX_REPORTED,
    ),
  };
}
