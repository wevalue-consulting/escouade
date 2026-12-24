// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1414) : les phrases fixes que Docs écrit pour le collègue IA, en anglais, et que la
 * conversation dit à la personne dans sa langue. Le serveur les écrit mot pour mot
 * (`server/src/plugins/lasuite-docs.ts`) ; l'app ne reconnaît que ces textes exacts. Aucun texte
 * fourni par Docs ne passe d'un côté à l'autre : la partie variable d'une phrase n'est jamais montrée.
 */

/** Avant la carte : le parent n'est ni un identifiant de document, ni son lien dans ce Docs (#1749). */
export const PARENT_INVALIDE =
  "parentId must be the documentId of an existing document, from a search or a list, or its link in this deployment's Docs. Nothing was asked or created.";

/** Avant la carte : la personne lit le parent, mais Docs ne lui permet pas d'y créer un document. */
export const SOUS_PARENT_INTERDIT =
  "The person can read the parent document but cannot create documents under it, so nothing was asked or created. Ask the person before changing the destination.";

/** Avant la carte : le parent est à la corbeille de Docs, lui ou un document au-dessus (#2183). */
export const PARENT_A_LA_CORBEILLE =
  "The parent document is in the Docs trash, itself or with a document above it, so nothing was asked or created. Tell the person: they can restore the deleted document from the trash in Docs, or choose another place. Ask the person before changing the destination.";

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
 * #1439 : vrai pour une phrase qui commence et finit comme `forme` avec, entre les deux, un nombre
 * seul : une limite du produit, jamais un texte venu d'un tiers.
 */
export function encadreeNombre(
  texte: string,
  forme: { readonly debut: string; readonly fin: string },
): boolean {
  return (
    encadree(texte, forme) &&
    /^[0-9]+$/.test(
      texte.slice(forme.debut.length, texte.length - forme.fin.length),
    )
  );
}

/**
 * #1439 : avant la carte, sous un parent, la carte ne montrerait pas tout le contenu
 * (`notShownWholeRefusal`, `server/src/approvals/always-ask.ts`). Entre les deux, la longueur
 * maximale d'un texte (`MAX_STRING_LENGTH`).
 */
export const CONTENU_NON_MONTRE = {
  debut:
    "Refused before asking the person: under a parent document the approval card must show everything, including the entire content (at most ",
  fin: " UTF-16 code units), without cutting or masking any field. Long documents also require every field to be readable unchanged, with no hidden characters or direction overrides that would be filtered on readback. Nothing was created. Ask the person before changing the destination, editing or splitting the text.",
} as const;

/** #1439 : l'instance de Docs refuse un contenu à la création (`CONVERSION_UPLOAD_ENABLED` coupé). */
export const CREATION_SANS_CONTENU =
  "This Docs instance does not accept content when a document is created (CONVERSION_UPLOAD_ENABLED is off). Do not create an empty document. Ask the person how to proceed.";

/** #1439 : Docs a répondu à la création sans l'identifiant du document : il existe peut-être. */
export const CREATION_SANS_IDENTIFIANT =
  "Docs answered without the new document's id.";

/**
 * #1417, #1666 : une écriture partie vers Docs dont la réponse n'est pas arrivée. Le serveur écrit
 * l'une des ouvertures, puis où chercher : les documents récents à la racine, les enfants du parent
 * sous un parent (son identifiant entre `debut` et `fin`). Le document a peut-être été créé.
 */
export const REPONSE_PERDUE = {
  delai: "Docs did not answer in time.",
  finDeReponse: "Docs did not finish its answer in time.",
  coupee: "The connection to Docs was lost while reading its answer.",
  /** Suivie du message du réseau (`reseauDit`), qui n'est montré qu'au collègue IA. */
  injoignable: "Docs could not be reached",
} as const;
/**
 * #1046 : Docs a répondu à une écriture par une erreur de son serveur (5xx), au lieu de la confirmer.
 * Derrière un mandataire, la création a pu aboutir. Entre les deux, le statut seul, jamais le détail
 * de Docs ; suivie de l'endroit où chercher, comme une réponse perdue (`CREATION_PEUT_ETRE_FAITE`).
 */
export const ERREUR_DE_DOCS = {
  debut: "Docs answered with an error of its own (",
  fin: ") instead of confirming this request.",
} as const;

/**
 * #1046 : une création déjà répondue, rejouée, dont le parent n'a pas pu être relu. Sa réponse
 * enregistrée n'est pas rendue, et la création a pu aboutir : suivie de l'endroit où chercher, sous
 * ce parent, comme le « vérifiez le dépôt précédent » d'un dépôt dans Fichiers (#1057).
 */
export const PARENT_NON_RELU =
  "The parent document could not be read again for this request, so its earlier answer could not be given back.";

export const CREATION_PEUT_ETRE_FAITE = {
  racine:
    "If this was a creation, list the recent documents before trying again: it may have been created.",
  parent: {
    debut:
      "If this was a creation, list the documents under its parent (list_child_documents with documentId ",
    fin: ") before trying again: it may have been created.",
  },
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * #1666 : où chercher une création à vérifier, si `texte` est exactement l'une des phrases du
 * serveur ; undefined sinon. Depuis #1046, elle couvre aussi la réponse en 5xx et le parent non
 * relu : c'est `creationAVerifier`, sans la cause. La partie variable (message du réseau,
 * identifiant du parent) n'est que vérifiée, jamais rendue.
 */
export function creationSansReponse(
  texte: string,
): "racine" | "parent" | undefined {
  return creationAVerifier(texte)?.ou;
}

/**
 * #1666, #1046 : une création qui a peut-être abouti, si `texte` est exactement l'une des phrases du
 * serveur : où la chercher (`ou`), et pourquoi elle reste à vérifier (`cause`) : sa réponse n'est pas
 * arrivée (`perdue`), Docs a répondu par une erreur de son serveur (`erreur`, un statut 5xx seul), ou
 * le parent n'a pas pu être relu au rejeu d'une création déjà répondue (`relue`, sous un parent
 * seulement). Undefined sinon.
 */
export function creationAVerifier(
  texte: string,
):
  | { ou: "racine" | "parent"; cause: "perdue" | "erreur" | "relue" }
  | undefined {
  const coupe = texte.lastIndexOf(" If this was a creation, ");
  if (coupe <= 0) return;
  const ouverture = texte.slice(0, coupe);
  const suite = texte.slice(coupe + 1);
  const cause =
    ouverture === REPONSE_PERDUE.delai ||
    ouverture === REPONSE_PERDUE.finDeReponse ||
    ouverture === REPONSE_PERDUE.coupee ||
    ouverture === `${REPONSE_PERDUE.injoignable}.` ||
    (ouverture.startsWith(`${REPONSE_PERDUE.injoignable}: `) &&
      /[.!?]$/.test(ouverture) &&
      !/[\r\n]/.test(ouverture))
      ? "perdue"
      : encadree(ouverture, ERREUR_DE_DOCS) &&
          /^5[0-9]{2}$/.test(
            ouverture.slice(
              ERREUR_DE_DOCS.debut.length,
              ouverture.length - ERREUR_DE_DOCS.fin.length,
            ),
          )
        ? "erreur"
        : ouverture === PARENT_NON_RELU
          ? "relue"
          : undefined;
  if (!cause) return;
  if (suite === CREATION_PEUT_ETRE_FAITE.racine)
    return cause === "relue" ? undefined : { ou: "racine", cause };
  const { debut, fin } = CREATION_PEUT_ETRE_FAITE.parent;
  if (
    encadree(suite, CREATION_PEUT_ETRE_FAITE.parent) &&
    UUID.test(suite.slice(debut.length, suite.length - fin.length))
  )
    return { ou: "parent", cause };
}

/**
 * #1416 : à la reprise d'une création validée sous un parent, qui peut lire ce parent n'est plus ce
 * que la carte a montré. Rien n'est créé. En français pour le collègue IA comme pour la personne,
 * comme les motifs d'un dépôt dans Fichiers (`shared/lasuite-drive.ts`) ; le serveur l'envoie dans
 * `notDoneOnRecheck`.
 */
export const PARTAGE_PARENT_CHANGE =
  "Qui peut lire le document parent a changé depuis la carte. Aucun document créé. Relisez le partage du document parent dans Docs, puis redemandez la création si elle est toujours voulue.";
