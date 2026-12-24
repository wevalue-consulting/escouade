// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1970) : ce que lit la personne qui a la main sur le navigateur d'un collègue IA quand la page
 * a ouvert une boîte de dialogue. Elle ne s'affiche pas dans l'image de l'écran et reçoit toujours
 * « Annuler » : sans cet avis, un clic sur « Envoyer » ne donnait rien, sans un mot.
 *
 * L'ordinateur l'envoie sur la connexion de l'écran (`agent-computer/src/person-dialogs.ts`). Le texte de
 * la boîte vient de la page : du texte, borné, sur sa propre ligne, jamais dans nos phrases.
 */
import { t } from "@/lib/i18n";

const KINDS = ["alert", "confirm", "prompt", "beforeunload"] as const;
const ANSWERS = ["closed", "cancelled", "left", "failed"] as const;
/** Avis affichés à la fois. Une page qui en ouvre en boucle ne remplit pas l'écran. */
const MAX_SHOWN = 5;
/** La borne de l'ordinateur, points de suspension compris. */
const MAX_TEXT = 501;

export type PageDialog = {
  kind: (typeof KINDS)[number];
  answer: (typeof ANSWERS)[number];
  text: string;
};

export type PageDialogsShown = { dialogs: PageDialog[]; more: boolean };

export const NO_PAGE_DIALOGS: PageDialogsShown = { dialogs: [], more: false };

/** Un message `page-dialogs`, relu : ce qui n'a pas la forme attendue est laissé. */
export function readPageDialogs(message: object): PageDialogsShown {
  const { dialogs, moreDialogs } = message as {
    dialogs?: unknown;
    moreDialogs?: unknown;
  };
  const listed = Array.isArray(dialogs) ? dialogs : [];
  return {
    dialogs: listed.slice(0, MAX_SHOWN).flatMap((each) => {
      const { kind, answer, text } = (each ?? {}) as Record<string, unknown>;
      const known = KINDS.find((one) => one === kind);
      const given = ANSWERS.find((one) => one === answer);
      if (!known || !given || typeof text !== "string") return [];
      return [
        {
          kind: known,
          answer: given,
          text: Array.from(text).slice(0, MAX_TEXT).join(""),
        },
      ];
    }),
    more: moreDialogs === true || listed.length > MAX_SHOWN,
  };
}

const sameDialog = (one: PageDialog, other: PageDialog) =>
  one.kind === other.kind &&
  one.answer === other.answer &&
  one.text === other.text;

/** Les avis à l'écran, et ceux qui arrivent. Le même avis ne se répète pas, à l'écran ni à voix haute. */
export function withPageDialogs(
  shown: PageDialogsShown,
  news: PageDialogsShown,
): PageDialogsShown {
  const added = news.dialogs.filter(
    (each) => !shown.dialogs.some((other) => sameDialog(each, other)),
  );
  const more = shown.more || news.more;
  if (added.length === 0 && more === shown.more) return shown;
  const all = [...shown.dialogs, ...added];
  return {
    dialogs: all.slice(-MAX_SHOWN),
    more: more || all.length > MAX_SHOWN,
  };
}

/** Ce qui s'est passé, puis quoi faire. Rien de la page n'y entre. */
function sentenceFor({ kind, answer }: PageDialog): string {
  if (answer === "failed")
    return t(
      "La page a ouvert une fenêtre, et l'ordinateur n'a pas pu y répondre. Rechargez la page, puis vérifiez si votre action est partie.",
      "The page opened a box, and the computer couldn't answer it. Reload the page, then check whether your action went through.",
    );
  if (kind === "alert")
    return t(
      "La page a affiché un message, qui a été fermé.",
      "The page showed a message, and it was closed.",
    );
  if (kind === "beforeunload")
    return t(
      "La page demandait une confirmation avant d'être quittée. Elle a été quittée : ce qui n'y était pas enregistré est perdu.",
      "The page asked for confirmation before being left. It was left: anything not saved there is lost.",
    );
  if (kind === "prompt")
    return t(
      "La page demandait une saisie. Elle a reçu « Annuler » : votre action n'est sans doute pas partie. Faites-la dans votre propre navigateur.",
      'The page asked you to type something. It was answered "Cancel", so your action most likely didn\'t go through. Do it in your own browser.',
    );
  return t(
    "La page demandait une confirmation. Elle a reçu « Annuler » : votre action n'est sans doute pas partie. Faites-la dans votre propre navigateur.",
    'The page asked for confirmation. It was answered "Cancel", so your action most likely didn\'t go through. Do it in your own browser.',
  );
}

export function PageDialogsNotice({
  shown,
  onClose,
}: {
  shown: PageDialogsShown;
  onClose: () => void;
}) {
  const some = shown.dialogs.length > 0;
  return (
    <div
      className={
        some
          ? "flex min-h-0 flex-col items-start gap-2 rounded-xl bg-black/80 px-3 py-2 text-sm text-white"
          : undefined
      }
    >
      {/* Toujours là, vide ou non : un lecteur d'écran n'annonce que ce qui change dans une zone qu'il connaît. */}
      <div
        role="status"
        className={some ? "min-h-0 space-y-2 overflow-y-auto" : undefined}
      >
        {shown.dialogs.map((each) => (
          <div key={`${each.kind} ${each.answer} ${each.text}`}>
            <p className="font-medium">{sentenceFor(each)}</p>
            {each.text ? (
              <p className="wrap-anywhere text-white/80">
                {t(
                  `Texte de la page : « ${each.text} »`,
                  `Text from the page: "${each.text}"`,
                )}
              </p>
            ) : null}
          </div>
        ))}
        {some && shown.more ? (
          <p>
            {t(
              "La page a ouvert d'autres fenêtres.",
              "The page opened more boxes.",
            )}
          </p>
        ) : null}
      </div>
      {some ? (
        <button type="button" className="shrink-0 underline" onClick={onClose}>
          {t("Fermer l'avis", "Close notice")}
        </button>
      ) : null}
    </div>
  );
}
