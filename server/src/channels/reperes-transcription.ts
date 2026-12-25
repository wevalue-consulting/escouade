// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1737) : ce que veulent dire les repères d'une transcription SRT ou WebVTT jointe, dit au
 * collègue IA.
 *
 * POURQUOI. Le tour du bouton « Préparer le compte rendu » demande de citer chaque point « avec son
 * repère horaire », et les consignes finissent par la date du jour (`todayGuidance`). Une
 * transcription SRT ou WebVTT arrivait au modèle dans l'enveloppe des contenus non fiables, sans rien
 * d'autre : rien ne disait que `01:36:00,000` est un temps écoulé depuis le début de l'enregistrement,
 * et non une heure de la journée. L'export Markdown de Transcripts joint (#1490) et la transcription
 * lue dans Docs (`transcriptPart`) le disaient déjà : le SRT et le WebVTT, le format de la
 * démonstration et celui de l'export SRT de Transcripts, étaient les seuls à se taire. La grille de
 * relecture l'exige (`docs/guide/relecture-reunion.md`, critère « Repère »).
 *
 * LA NOTE EST DE NOUS. Elle suit la pièce, hors de l'enveloppe, après la note de coupe, celle des
 * passages manquants et celle de l'encodage. Elle est fixe, une par format : rien du fichier n'y
 * entre, ni nom, ni repère, ni texte. Elle ne dit rien de la date de la réunion ni de la forme du
 * repère à citer : la demande du bouton en décide, et ses mots sont mesurés (#1292, #1303).
 */
import { mediaTypeOf, SRT_MIME, VTT_MIME } from "@openbot/shared/attachments";
import { TIMING_LINE } from "./attachment-mime";
import {
  NOTE_JOUR_AU_DEBUT,
  NOTE_JOUR_INCONNU,
  noteDuJour,
} from "./jour-de-la-reunion";

const QUE_DIT_LE_REPERE =
  "Each passage starts with its timing line, start --> end: the time elapsed since the recording began, not a time of day.";

/** La note d'un SRT joint. */
export const NOTE_REPERES_SRT = `[transcript timestamps: this attached file is a SubRip (SRT) transcription. ${QUE_DIT_LE_REPERE}]`;

/** La note d'un WebVTT joint. */
export const NOTE_REPERES_VTT = `[transcript timestamps: this attached file is a WebVTT transcription. ${QUE_DIT_LE_REPERE}]`;

/** La note qui suit une transcription SRT ou WebVTT jointe, ou `undefined` pour tout autre fichier. */
export function noteDesReperes(mimeType: string): string | undefined {
  if (mimeType === SRT_MIME) return NOTE_REPERES_SRT;
  if (mimeType === VTT_MIME) return NOTE_REPERES_VTT;
  return undefined;
}

/** Les notes d'une pièce texte, suivies de celle de ses repères quand elle en a une. */
export function avecLaNoteDesReperes(
  mimeType: string,
  note: string | undefined,
): string | undefined {
  const reperes = noteDesReperes(mimeType);
  if (reperes === undefined) return note;
  return note === undefined ? reperes : `${note}\n${reperes}`;
}

/**
 * Escouade (#1748) : la même note pour une transcription lue dans un service de fichiers (Fichiers de
 * La Suite, `read_file`), qui n'est pas une pièce jointe. Fixe, une par format, rien du fichier.
 */
export const NOTE_REPERES_FICHIER_SRT = `[transcript timestamps: this file is a SubRip (SRT) transcription. ${QUE_DIT_LE_REPERE}]`;

/** La note d'un WebVTT lu dans un service de fichiers. */
export const NOTE_REPERES_FICHIER_VTT = `[transcript timestamps: this file is a WebVTT transcription. ${QUE_DIT_LE_REPERE}]`;

/**
 * Escouade (#1748) : la note des repères d'un fichier lu dans un service de fichiers, ou `undefined`.
 *
 * Le format vient du type que donne le service (`application/x-subrip`, `text/vtt`), ou de
 * l'extension sous `text/plain`, le type que la plupart des détecteurs donnent à un SRT ou un WebVTT.
 * Le texte lu décide ensuite : sans une ligne de repères (`TIMING_LINE`, la règle de l'envoi d'une
 * pièce jointe), aucune note. Rien ne fait passer pour une transcription un texte qui n'en a pas la
 * forme, et un `.txt` n'en reçoit jamais.
 */
export function noteDesReperesLus(
  mimeType: string,
  name: string,
  texte: string,
): string | undefined {
  const type = mediaTypeOf(mimeType);
  const enTexte = type === "text/plain";
  const note =
    type === SRT_MIME || (enTexte && /\.srt$/i.test(name))
      ? NOTE_REPERES_FICHIER_SRT
      : type === VTT_MIME || (enTexte && /\.vtt$/i.test(name))
        ? NOTE_REPERES_FICHIER_VTT
        : undefined;
  if (note === undefined) return undefined;
  // Escouade (#1973) : avec le jour de la réunion, comme la même transcription jointe. La suite d'un
  // WebVTT n'a plus l'en-tête qui a pu le donner : elle renvoie au début.
  const jour = noteDuJour(name, texte);
  const suite = note === NOTE_REPERES_FICHIER_VTT && !/^\s*WEBVTT/.test(texte);
  return texte.split(/\r\n?|\n/).some((ligne) => TIMING_LINE.test(ligne.trim()))
    ? `${note}\n${suite && jour === NOTE_JOUR_INCONNU ? NOTE_JOUR_AU_DEBUT : jour}`
    : undefined;
}
