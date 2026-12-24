// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2083) : jusqu'où le collègue IA a lu une longue transcription avant son premier brouillon.
 *
 * POURQUOI L'APPLICATION LE DIT. Le serveur demande au modèle de dire ce qu'il n'a pas lu, mais rien
 * ne l'y oblige : un brouillon sans la fin de la réunion se présentait comme un brouillon entier. Ce
 * qui a été lu se voit dans le fil, sans croire le modèle : chaque lecture de la suite
 * (`read_attached_text`) finit par une note du serveur, qui dit s'il reste quelque chose.
 */

/** Le nom de l'outil, tel que `server/src/channels/texte-joint.ts` l'offre. */
const LIRE_LA_SUITE = "read_attached_text";

/** Le début de la note d'une lecture qui ne va pas au bout (`textLinesNote` du serveur). */
const RESTE_A_LIRE = "[truncated: ";
/** La fin de l'enveloppe des contenus non fiables : ce qui suit est du serveur, jamais du fichier. */
const FIN_DU_FICHIER = "</untrusted_data>";

/** Le début du dernier passage d'une lecture : SRT, WebVTT, ou export Markdown de Transcripts. */
const DEBUT_DE_PASSAGE =
  /^(?:((?:\d{2,}:)?\d{2}:\d{2})[.,]\d{3}[ \t]+-->|\*\*((?:\d{2,}:)?\d{2}:\d{2}) · )/gm;

type MessageDuFil = {
  id?: string;
  role?: string;
  content?: unknown;
  toolCallId?: string;
  toolCalls?: readonly { id: string; function?: { name?: string } }[];
};

/** Le texte d'un résultat d'outil : le fil le garde tel quel, ou comme une chaîne JSON. */
function texteDuResultat(contenu: unknown): string | undefined {
  if (typeof contenu !== "string") return undefined;
  if (!contenu.startsWith('"')) return contenu;
  try {
    const lu: unknown = JSON.parse(contenu);
    return typeof lu === "string" ? lu : undefined;
  } catch {
    return contenu;
  }
}

/**
 * Ce que la première réponse a lu de la suite de la transcription :
 *  - `undefined` : une lecture est allée au bout, ou rien ne permet de le savoir ;
 *  - `null` : aucune lecture de la suite ;
 *  - une chaîne : la dernière lecture laisse un reste, et c'est l'horaire de son dernier passage,
 *    vide quand elle n'en porte pas.
 */
export function lectureDeLaSuite(
  messages: readonly (MessageDuFil | undefined)[],
): string | null | undefined {
  const lectures = new Set<string>();
  let demandes = 0;
  let arret: string | null = null;
  for (const message of messages) {
    if (!message) continue;
    // La première réponse seulement : une lecture demandée ensuite ne change pas ce brouillon.
    if (message.role === "user" && ++demandes > 1) break;
    for (const appel of message.toolCalls ?? [])
      if (appel.function?.name === LIRE_LA_SUITE) lectures.add(appel.id);
    if (
      message.role !== "tool" ||
      !message.toolCallId ||
      !lectures.has(message.toolCallId)
    )
      continue;
    const texte = texteDuResultat(message.content);
    // Un refus n'a rien lu : il ne dit ni que la fin est atteinte, ni qu'il en reste.
    if (!texte || texte.startsWith("The attached file was not read:")) continue;
    const fin = texte.lastIndexOf(FIN_DU_FICHIER);
    if (fin === -1) return undefined;
    if (!texte.includes(RESTE_A_LIRE, fin)) return undefined;
    const dernier = [...texte.slice(0, fin).matchAll(DEBUT_DE_PASSAGE)].at(-1);
    arret = dernier?.[1] ?? dernier?.[2] ?? "";
  }
  return arret;
}
