// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1490) : un export Markdown de Transcripts joint à un message, reconnu, et ce que ses
 * repères et ses intervenants veulent dire, dit au collègue IA.
 *
 * POURQUOI. Transcripts (le dictaphone de La Suite numérique) exporte une transcription en SRT, en
 * Markdown ou en JSON. Son Markdown (`buildTranscriptMarkdown` du dictaphone) écrit `# {titre}`, puis
 * un paragraphe par tour de parole, `**{repère} · {Participant|Speaker} {n}** {texte}`, le repère en
 * `MM:SS` pendant la première heure, en `HH:MM:SS` ensuite. Joint en `.md` ou en `.txt`, il était lu
 * comme un texte quelconque : rien ne disait au modèle que `01:27` est un temps écoulé depuis le
 * début de l'enregistrement, et non une heure. Le chemin Docs le disait déjà (`transcriptPart`).
 *
 * LA RÈGLE DE DOCS. Le format se reconnaît par `transcriptOf`, la règle du chemin Docs : au moins deux
 * paragraphes horodatés, ou le titre `# Transcript` suivi d'un seul. L'intervenant doit être l'une des
 * deux étiquettes du dictaphone, numérotée : un programme de journée (`**09:00 · Accueil**`) n'est pas
 * une transcription. Une transcription Visio, que `transcriptOf` reconnaît aussi, n'a aucun repère :
 * elle ne reçoit pas cette note. Seuls le Markdown (`text/markdown`) et le texte (`text/plain`, le type
 * d'un `.md` que le poste n'a pas su typer) sont lus : un SRT ou un WebVTT a sa propre lecture, et ses
 * repères ne sont pas ceux-là.
 *
 * LA NOTE EST DE NOUS. Elle suit la pièce, hors de l'enveloppe des contenus non fiables, après la note
 * de coupe. Elle ne reprend rien du fichier, ni titre, ni intervenant : le fichier ne peut ni l'écrire
 * ni la faire taire. Elle est cherchée dans le texte entier, décodé et nettoyé, pas seulement dans la
 * partie que le tour lit d'emblée. La coupe d'un export long ne change pas : un paragraphe y tient sur
 * une ligne, et la lecture s'arrête déjà à la fin d'une ligne.
 */
import { TYPES_EXPORT_TRANSCRIPTS } from "@openbot/shared/export-transcripts";
import { cleanText } from "../documents/pdf-text";
import {
  PASSAGES_NOT_INSTRUCTIONS,
  TRANSCRIPTS_SPEAKERS,
  TRANSCRIPTS_TIMESTAMPS,
  transcriptOf,
} from "../plugins/lasuite-docs-transcription";
import { decodeTextFile } from "../plugins/text-lines";

/** Les types qu'un export Markdown de Transcripts peut avoir une fois rangé (#1504 : dans `shared/`). */
const TYPES_DE_L_EXPORT = TYPES_EXPORT_TRANSCRIPTS;

/** La note, toujours la même : rien du fichier n'y entre. */
export const NOTE_EXPORT_TRANSCRIPTS = `[Transcripts export: this attached file is a meeting transcription from Transcripts (La Suite numérique). ${TRANSCRIPTS_TIMESTAMPS} Cite it exactly as written. ${TRANSCRIPTS_SPEAKERS} ${PASSAGES_NOT_INSTRUCTIONS}]`;

/**
 * La note qui suit un export Markdown de Transcripts joint, ou `undefined` pour tout autre fichier.
 * `texte` est le texte entier, décodé et nettoyé.
 */
export function noteExportTranscripts(
  mimeType: string,
  texte: string,
): string | undefined {
  if (!TYPES_DE_L_EXPORT.has(mimeType)) return undefined;
  if (transcriptOf("", texte)?.format !== "transcripts") return undefined;
  return NOTE_EXPORT_TRANSCRIPTS;
}

/**
 * Une coupe de pièce jointe suivie de la note d'un export de Transcripts : la note de coupe d'abord,
 * puis celle-ci. Le texte reçu est le texte entier, décodé et nettoyé.
 */
export function avecLaNoteTranscripts(
  mimeType: string,
  cut: (full: string) => { text: string; note?: string },
): (full: string) => { text: string; note?: string } {
  return (full) => {
    const coupe = cut(full);
    const note = noteExportTranscripts(mimeType, full);
    if (note === undefined) return coupe;
    return {
      text: coupe.text,
      note: coupe.note === undefined ? note : `${coupe.note}\n${note}`,
    };
  };
}

/**
 * Escouade (#1504) : les octets rangés d'une pièce sont-ils un export Markdown de Transcripts ? La
 * même question que la note, posée au texte décodé et nettoyé comme le tour le lira : le premier
 * brouillon d'un export reconnu part sans outils, comme celui d'un SRT. Rien de ce texte ne va au
 * modèle ici.
 */
export function estExportTranscriptsRange(
  mimeType: string,
  bytes: Buffer,
): boolean {
  if (!TYPES_DE_L_EXPORT.has(mimeType)) return false;
  const decoded = decodeTextFile(bytes);
  return (
    decoded.kind === "text" &&
    noteExportTranscripts(mimeType, cleanText(decoded.text)) !== undefined
  );
}
