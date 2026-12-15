// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1504) : la règle qui reconnaît un export Markdown de Transcripts, en un seul endroit.
 *
 * Transcripts (le dictaphone de La Suite numérique) écrit `# {titre}`, puis un paragraphe par tour de
 * parole, `**{repère} · {Participant|Speaker} {n}** {texte}`, le repère en `MM:SS` pendant la
 * première heure, en `HH:MM:SS` ensuite (`buildTranscriptMarkdown`). Le serveur s'en sert pour le
 * chemin Docs et pour la pièce jointe (`transcriptOf`, #1490, #1504) ; le navigateur, pour proposer
 * **Préparer le compte rendu** et **Relire** sur une pièce `.md` ou `.txt`. Une seule copie : une
 * seconde expression dériverait de la première.
 *
 * Le nom du fichier ne compte jamais : seul le texte dit s'il s'agit d'un export. L'intervenant doit
 * être l'une des deux étiquettes du dictaphone, numérotée : un programme de journée
 * (`**09:00 · Accueil**`) n'est pas une transcription, et ses heures sont des heures.
 */

/** `**{repère} · {Participant|Speaker} {n}** {texte}` (revue de la PR 1321). */
export const TRANSCRIPTS_TURN =
  /^\*\*(\d{1,2}:\d{2}(?::\d{2})?)[ \t]*·[ \t]*((?:Participant|Speaker) \d+)\*\*(?:[ \t]+([\s\S]*))?$/;
export const TRANSCRIPTS_HEADING = /^#[ \t]+Transcript$/;

/** Un passage de l'export : l'intervenant et le repère, ou null pour un bloc qui n'est pas un tour. */
export type PassageTranscripts = {
  speaker: string | null;
  time: string | null;
  text: string;
};

/** Les blocs d'un Markdown : séparés par une ligne vide, sans blanc autour. */
export function blocsMarkdown(content: string): string[] {
  return content
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== "");
}

/**
 * Le texte d'un passage tel que Docs l'affiche : sans les barres obliques d'échappement du Markdown
 * (CommonMark : devant une ponctuation ASCII), une coupure forcée (`\` en fin de ligne) devenue un
 * saut de ligne.
 */
export function texteAffiche(markdown: string): string {
  return markdown
    .replace(/\\\n[ \t]*/g, "\n")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .trim();
}

/**
 * Les passages d'un export de Transcripts, ou null si les blocs n'en sont pas un : le titre
 * `# Transcript` suivi d'au moins un passage horodaté, ou deux passages horodatés si le titre a été
 * retiré. Un bloc qui n'a pas la forme d'un tour de parole (une note ajoutée) reste un passage, sans
 * intervenant : rien n'est perdu.
 */
export function passagesTranscripts(
  blocks: readonly string[],
): PassageTranscripts[] | null {
  const timed = blocks.filter((block) => TRANSCRIPTS_TURN.test(block)).length;
  const headed = TRANSCRIPTS_HEADING.test(blocks[0] ?? "");
  if (!((headed && timed >= 1) || timed >= 2)) return null;
  return (headed ? blocks.slice(1) : blocks).map((block) => {
    const turn = block.match(TRANSCRIPTS_TURN);
    return turn?.[1] && turn[2]
      ? {
          speaker: texteAffiche(turn[2]),
          time: turn[1],
          text: texteAffiche(turn[3] ?? ""),
        }
      : { speaker: null, time: null, text: block };
  });
}

/** Le texte entier d'un fichier est-il un export Markdown de Transcripts ? */
export function estExportTranscripts(texte: string): boolean {
  return passagesTranscripts(blocsMarkdown(texte)) !== null;
}

/**
 * Les types sous lesquels un export Markdown de Transcripts peut être rangé : `text/markdown`, ou
 * `text/plain` pour un `.txt` ou un `.md` que le poste n'a pas su typer.
 */
export const TYPES_EXPORT_TRANSCRIPTS: ReadonlySet<string> = new Set([
  "text/markdown",
  "text/plain",
]);
