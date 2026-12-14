// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1414) : les phrases fixes que Docs écrit pour le collègue IA, en anglais, et que la
 * conversation dit à la personne dans sa langue. Le serveur les écrit mot pour mot
 * (`server/src/plugins/lasuite-docs.ts`) ; l'app ne reconnaît que ces textes exacts. Aucun texte
 * fourni par Docs ne passe d'un côté à l'autre : la partie variable d'une phrase n'est jamais montrée.
 */

/** Avant la carte : le parent donné n'est pas un identifiant de document. */
export const PARENT_INVALIDE =
  "parentId must be the documentId of an existing document, from a search or a list. Nothing was asked or created.";

/** Avant la carte : la personne lit le parent, mais Docs ne lui permet pas d'y créer un document. */
export const SOUS_PARENT_INTERDIT =
  "The person can read the parent document but cannot create documents under it, so nothing was asked or created. Ask the person before changing the destination.";

/**
 * Avant la carte : le parent n'a pas pu être lu avec le compte de la personne. Entre les deux, le
 * message de Docs (`docs()` du serveur), qui n'est montré qu'au collègue IA.
 */
export const PARENT_ILLISIBLE = {
  debut:
    "The parent document could not be read with the person's account, so nothing was asked or created: ",
  fin: " Check the parentId with a search or a list. Ask the person before changing the destination.",
} as const;

/**
 * #637 : la note d'un document créé que Docs n'a pas renommé, septième ligne du reçu. Entre les
 * deux, ce que Docs a répondu (statut, détail), qui n'est montré qu'au collègue IA.
 */
export const NOTE_RENOMMAGE = {
  debut: "Note: the document was created, but ",
  fin: ". Docs names a document created with content after its Markdown file. The person can rename it in Docs. Do not create it again: it already exists.",
} as const;

/** Vrai pour une phrase qui commence et finit comme `forme`, avec une partie variable entre les deux. */
export function encadree(
  texte: string,
  forme: { readonly debut: string; readonly fin: string },
): boolean {
  return (
    texte.length > forme.debut.length + forme.fin.length &&
    texte.startsWith(forme.debut) &&
    texte.endsWith(forme.fin)
  );
}

/**
 * #1416 : à la reprise d'une création validée sous un parent, qui peut lire ce parent n'est plus ce
 * que la carte a montré. Rien n'est créé. En français pour le collègue IA comme pour la personne,
 * comme les motifs d'un dépôt dans Fichiers (`shared/lasuite-drive.ts`) ; le serveur l'envoie dans
 * `notDoneOnRecheck`.
 */
export const PARTAGE_PARENT_CHANGE =
  "Qui peut lire le document parent a changé depuis la carte. Aucun document créé. Relisez le partage du document parent dans Docs, puis redemandez la création si elle est toujours voulue.";
