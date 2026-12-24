// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  APPROVAL_CARD_DEPTH,
  APPROVAL_CARD_ENTRIES,
} from "./approval-card-limits";

/**
 * #1439 : avant la carte, un dépôt dans un dossier que la carte ne montrerait pas en entier
 * (`notShownWholeRefusal`, `server/src/approvals/always-ask.ts`). Entre les deux, la longueur d'un
 * texte sur la carte (`APPROVAL_PREVIEW_CHARS`). Écrite pour le collègue IA, en anglais.
 */
export const DOSSIER_NON_MONTRE = {
  debut:
    "Refused before asking the person: with folderId, what upload_file creates is visible to other people at once, so the person must read all of it on the approval card. The card shows each text up to ",
  fin: ` characters, at most ${APPROVAL_CARD_ENTRIES} fields, at most ${APPROVAL_CARD_ENTRIES} entries in a list and at most ${APPROVAL_CARD_DEPTH} levels of nesting (anything nested deeper is left out), and hides anything that looks like a password, a key or a token. Ask the person how to proceed before changing the destination or content.`,
} as const;

/**
 * #1606. Le plus gros fichier déposé dans Fichiers, en octets UTF-8 : un texte que le modèle écrit,
 * pas une archive. Bien au-dessous de ce que Fichiers accepte (`DATA_UPLOAD_MAX_MEMORY_SIZE`, 2 Go
 * par défaut). Ici pour que la phrase du refus et sa reconnaissance par l'app aient la même limite.
 */
export const MAX_DEPOT_OCTETS = 1_000_000;

/**
 * #1606. Les refus d'un dépôt avant la carte (`uploadRefusal`, `server/src/plugins/lasuite-drive.ts`),
 * écrits pour le collègue IA, en anglais. L'app ne reconnaît que ces textes exacts et les dit à la
 * personne dans sa langue (`outcomeForPerson`). `tropLong` porte entre ses deux parties la taille du
 * contenu, un nombre seul.
 */
export const REFUS_DEPOT_AVANT_CARTE = {
  ferme:
    "Putting files in Drive is closed on this deployment: its administrator has not named Drive's object storage (LASUITE_DRIVE_STORAGE_URL). Nothing was uploaded.",
  nom: "upload_file needs a file name of 1 to 255 characters ending in .md, .txt, .csv. Nothing was uploaded.",
  vide: "upload_file needs some content: Drive does not keep an empty file. Nothing was uploaded.",
  tropLong: {
    debut: "The content is too long for one file (",
    fin: ` bytes, at most ${MAX_DEPOT_OCTETS}). Nothing was uploaded.`,
  },
} as const;

/** #1244. Le stockage a accepté le contenu, mais le dépôt reste à vérifier dans Fichiers. */
export const DEPOT_A_VERIFIER =
  "La confirmation du dépôt n'est pas arrivée. Vérifiez le dossier dans Fichiers avant de déposer une autre copie.";

/**
 * #1246. Fichiers confirme le dépôt, mais pour un autre identifiant que celui réservé. Le reçu garde
 * la référence réservée, sans lien vers l'autre élément.
 */
export const DEPOT_CONTREDIT =
  "Fichiers a confirmé le dépôt sous un autre identifiant que celui réservé. Vérifiez le dossier dans Fichiers avant de déposer une autre copie.";

/**
 * #1993. Avant la carte d'un dépôt, le dossier (ou ce qu'il contient) n'a pas pu être lu : Fichiers en
 * panne, un délai, une connexion refusée. Le serveur ajoute après ce début le message de Fichiers, écrit
 * pour le collègue IA ; la personne lit une phrase fixe (`outcomeForPerson`), qui ne le recopie pas.
 */
export const DOSSIER_ILLISIBLE =
  "The folder could not be read with the person's account.";
/** #1993. Le même début, quand c'est la liste du dossier qui n'a pas pu être lue. */
export const CONTENU_DU_DOSSIER_ILLISIBLE =
  "The folder contents could not be verified. Nothing was asked or uploaded.";
/**
 * #1993. Suit l'un de ces deux débuts quand la cause passe d'elle-même (Fichiers en panne, un délai, une
 * limite de requêtes, une adresse injoignable). Sans elle, attendre n'y change rien : un droit ou un
 * réglage de l'instance. Elle n'invite pas le collègue IA à recommencer un dépôt (#1046).
 */
export const PANNE_PASSAGERE_DE_FICHIERS =
  "Drive is having a temporary problem.";
/** Le début du message de Fichiers quand il refuse la connexion de la personne (`refusalFor`). */
export const CONNEXION_FICHIERS_REFUSEE =
  "Drive did not accept this person's sign-in.";

/** #1057. Motifs fixes du contrôle avant réservation, sans texte fourni par Fichiers. */
export const REFUS_DEPOT = {
  dossierIndisponible:
    "Dossier introuvable ou inaccessible. Aucun fichier déposé. Vérifiez le dossier dans Fichiers et confirmez la destination avant toute nouvelle demande.",
  dossierInvalide:
    "La destination indiquée ne correspond pas à un dossier. Aucun fichier déposé. Indiquez le chemin d'un dossier existant dans Fichiers.",
  lectureSeule:
    "Vous pouvez ouvrir ce dossier, mais vous ne pouvez pas y déposer de fichier. Aucun fichier déposé. Attendez le rétablissement de vos droits ou indiquez un autre dossier.",
  cheminInverifiable:
    "Chemin du dossier non vérifiable. Aucun fichier déposé. Vérifiez le chemin dans Fichiers et confirmez la destination avant toute nouvelle demande.",
  doublon:
    "Un élément porte déjà ce nom dans le dossier. Aucun fichier déposé. Vérifiez la version existante et choisissez un autre nom si vous souhaitez une nouvelle copie.",
  recuInaccessible:
    "Impossible de vérifier à nouveau la destination de cette demande. Vérifiez le dépôt précédent dans Fichiers avant toute nouvelle demande.",
  /** #1080. Un dépôt réservé à des personnes précises, dans un dossier : qui le lira n'est pas vérifiable. */
  diffusionRestreinte:
    "Ce fichier est réservé à des personnes précises, mais qui pourra le lire dans ce dossier ne peut pas être vérifié. Aucun fichier déposé. Faites vérifier le partage du dossier dans Fichiers, puis dites au collègue IA qu'il est vérifié. Vous pouvez aussi demander un dépôt au premier niveau et partager le fichier vous-même.",
} as const;

/**
 * #1253. Le stockage objet de Fichiers refuse le contenu après la réservation : rien n'est déposé,
 * et l'entrée réservée reste en attente, hors des listes. Motifs fixes, sans code ni adresse.
 */
export const REFUS_STOCKAGE = {
  plein:
    "Le stockage de Fichiers manque de place. Aucun fichier déposé. Prévenez la personne responsable du stockage, puis vérifiez la destination dans Fichiers avant toute nouvelle demande.",
  refus:
    "Le stockage de Fichiers a refusé le fichier. Aucun fichier déposé. Prévenez la personne responsable du stockage, puis vérifiez la destination dans Fichiers avant toute nouvelle demande.",
} as const;
