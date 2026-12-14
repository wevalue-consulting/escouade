// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/** #1244. Le stockage a accepté le contenu, mais le dépôt reste à vérifier dans Fichiers. */
export const DEPOT_A_VERIFIER =
  "La confirmation du dépôt n'est pas arrivée. Vérifiez le dossier dans Fichiers avant de déposer une autre copie.";

/**
 * #1246. Fichiers confirme le dépôt, mais pour un autre identifiant que celui réservé. Le reçu garde
 * la référence réservée, sans lien vers l'autre élément.
 */
export const DEPOT_CONTREDIT =
  "Fichiers a confirmé le dépôt sous un autre identifiant que celui réservé. Vérifiez le dossier dans Fichiers avant de déposer une autre copie.";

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
