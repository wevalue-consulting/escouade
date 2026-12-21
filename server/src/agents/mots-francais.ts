// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1815) : ce qu'une demande dit en français, dans les mots où les applications nomment leurs
 * outils. Lu par la recherche d'outils (`tool-search.ts`), et par elle seule.
 *
 * CONSTATÉ. Un collègue IA qui travaille en français cherche ses outils en français. « rechercher un jeu
 * de données ouvert » ne trouvait rien parmi les dix outils de Données ouvertes, dont les noms et les
 * descriptions sont en anglais, et chaque recherche vide coûte une étape du tour.
 *
 * UNE LISTE, PAS UN MOTEUR. Une ligne par sens. À gauche, les formes qu'une demande emploie : l'infinitif,
 * l'impératif, le nom de l'action. À droite, le mot anglais, qui compte comme s'il avait été dit, puis ses
 * voisins, qui comptent pour moitié, comme ceux d'`EVERYDAY`. Les verbes et les noms courants d'une
 * demande, pas un dictionnaire : on ajoute un mot quand une demande réelle a manqué son outil. Un mot qui
 * s'écrit pareil dans les deux langues (« document », « article ») n'en a pas besoin, ni un pluriel en
 * « s », que la recherche retire.
 *
 * AVEC SES ACCENTS, ET JAMAIS UN MOT ANGLAIS DES OUTILS À GAUCHE. Une recherche en anglais doit rendre ce
 * qu'elle rendait : « résumé » veut dire résumer, « resume » veut dire reprendre. Un test confronte ces
 * mots au vocabulaire anglais des outils. Quelques-uns restent anglais hors de ce vocabulaire (« agenda »,
 * « dossier ») : une recherche en anglais qui les contient peut changer d'ordre.
 */
export const MOTS_FRANCAIS: readonly (readonly [
  francais: string,
  anglais: string,
])[] = [
  // Ce qu'on fait.
  [
    "chercher cherche cherchez rechercher recherche recherchez trouver trouve trouvez retrouver",
    "search find",
  ],
  ["lister liste listez énumérer", "list"],
  [
    "voir afficher affiche montrer montre consulter consulte",
    "show list get read",
  ],
  ["lire lis lisez relire lecture ouvrir ouvre ouvrez", "read get"],
  ["compter comptez comptage nombre combien", "count"],
  ["décrire décris", "describe"],
  ["interroger interroge", "query"],
  ["créer crée créez création rédiger rédige rédaction écrire écris", "create"],
  ["ajouter ajoute ajoutez ajout insérer saisir saisie", "add create insert"],
  ["modifier modifie modification corriger changer actualiser", "update edit"],
  ["supprimer supprime suppression effacer", "delete remove"],
  ["envoyer envoie envoyez envoi transmettre expédier", "send"],
  ["répondre réponds", "reply draft"],
  ["déplacer déplace déplacement classer ranger archiver", "move"],
  ["enregistrer télécharger téléchargement", "save download"],
  ["déposer dépose dépôt importer téléverser", "upload"],
  ["vérifier vérifie vérification contrôler contrôle", "check"],
  ["résumer résume résumé synthèse", "summarize"],
  ["inviter", "invitation attendee"],
  ["proposer", "propose"],
  ["planifier programmer", "schedule create"],
  ["appeler appelle appel", "call"],
  ["partager partage", "share"],
  // Ce sur quoi on le fait.
  ["courriel courrier", "email mail message"],
  ["réponse", "message reply draft"],
  ["brouillon", "draft"],
  ["jointe", "attachment"],
  ["réception", "inbox mail message"],
  ["lu lus", "unread"],
  ["dossier répertoire", "folder"],
  ["fichier", "file"],
  ["contenu", "content"],
  ["récent récente dernier dernière", "recent"],
  ["agenda calendrier", "calendar event"],
  ["réunion rendez événement évènement", "event meeting calendar"],
  ["créneau créneaux disponibilité disponible libre", "slot free"],
  ["rappel", "reminder"],
  ["donnée", "data dataset record"],
  ["jeu jeux", "dataset"],
  ["tableau tableaux onglet", "table spreadsheet"],
  ["classeur tableur", "spreadsheet document file"],
  ["ligne enregistrement", "record row"],
  ["colonne", "column"],
  ["producteur organisme", "organization producer"],
  ["texte arrêté décret", "text law"],
  ["loi", "law"],
];

/**
 * Les petits mots d'une demande en français, qui ne disent rien de l'outil. Retirés de la demande
 * seulement : quelques outils sont décrits en français, et « un » ou « dans » les ferait tous remonter.
 */
export const MOTS_VIDES =
  "le la les un une des du de au aux et ou en dans sur pour par avec sans ce cet cette ces mon ma mes " +
  "notre nos votre vos leur leurs qui que qu quel quelle il elle je tu nous vous";
