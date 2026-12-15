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
import { decoderTexte } from "./codage-texte";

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

/**
 * Escouade (#1514) : l'en-tête que la route d'une pièce jointe pose, au `HEAD` comme au `GET`, sur une
 * pièce `text/markdown` ou `text/plain` dont le texte est un export de Transcripts. Le navigateur s'en
 * sert pour proposer **Relire** et **Préparer le compte rendu** sans télécharger le fichier. Sa seule
 * valeur est `1` ; absent, la pièce n'est pas un export.
 */
export const EXPORT_TRANSCRIPTS_HEADER = "X-Escouade-Transcripts-Export";

/**
 * Les premiers octets que la route lit pour poser {@link EXPORT_TRANSCRIPTS_HEADER}. Un export de
 * Transcripts commence par son titre et ses premiers tours : deux tours horodatés tiennent bien avant
 * 32 Kio. Le `HEAD` reste léger : il ne lit jamais le fichier entier.
 */
export const DEBUT_EXPORT_TRANSCRIPTS_OCTETS = 32 * 1024;

/**
 * Le début d'un fichier dit-il un export de Transcripts ? `entier` dit si `debut` est le fichier
 * entier : la règle est alors exactement {@link estExportTranscripts}. Sinon, le dernier bloc, peut-être
 * coupé, est écarté, et la règle porte sur les blocs complets. Les blocs complets du début sont ceux du
 * fichier entier, et la suite ne fait qu'ajouter des blocs : un « oui » sur le début vaut pour le
 * fichier entier. Un export dont les premiers tours seraient au-delà de
 * {@link DEBUT_EXPORT_TRANSCRIPTS_OCTETS} n'est pas signalé.
 *
 * Le décodage est celui du tour et de la relecture dans le navigateur (`decoderTexte`, #1618) : de
 * l'UTF-8, marque d'ordre retirée, ou du Windows-1252 si le premier caractère hors ASCII n'est pas de
 * l'UTF-8. Un fichier qui commence en UTF-8 et ne l'est plus plus loin donne « non », un caractère
 * coupé à la fin du début est mis de côté.
 */
export function debutEstExportTranscripts(
  debut: Uint8Array,
  entier: boolean,
): boolean {
  let texte: string;
  try {
    texte = decoderTexte(debut, entier);
  } catch {
    return false;
  }
  if (entier) return estExportTranscripts(texte);
  return passagesTranscripts(blocsMarkdown(texte).slice(0, -1)) !== null;
}
