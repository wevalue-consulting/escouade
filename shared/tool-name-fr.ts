// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#24) : les étapes propres d'un collègue IA (`OWN_TOOLS` de `tool-name.ts`), en français.
 *
 * Le fil et l'activité de l'ordinateur montraient « Opened page », « Read page », « Save a file » à
 * une personne qui lit l'interface en français. `tool-name.ts` garde ses mots anglais, mot pour mot,
 * pour le serveur (notifications, registre) et pour l'interface en anglais ; ses fonctions prennent
 * une langue, comme `outcomeForPerson` (`approval-outcomes.ts`), et l'interface la leur passe par
 * `app/src/lib/i18n/tool-words.ts`.
 *
 * Indexées par la phrase anglaise et non par l'outil : plusieurs outils disent la même chose (« Listing
 * files » sur l'ordinateur du collègue IA comme dans un dossier de la personne), et le même mot doit
 * se traduire de la même façon partout. Ce qui a été tenté (`attempted`) a sa propre table, parce
 * que « Read a file » y est un infinitif (« Lire un fichier ») et ailleurs un passé (« A lu un
 * fichier »).
 *
 * Mêmes formes que les lignes que l'interface écrit elle-même (`computer-tools.tsx`) : « A ouvert »,
 * « A lu la page », « Enregistrer un fichier ». `shared/tool-name-fr.test.ts` vérifie que chaque mot
 * de `OWN_TOOLS` a sa traduction.
 */
export type ToolLanguage = "en" | "fr";

/** En cours et fait. */
export const OWN_TOOL_WORDS_FR: ReadonlyMap<string, string> = new Map([
  // Les objectifs.
  ["Creating a goal", "Création d'un objectif"],
  ["Created a goal", "A créé un objectif"],
  ["Checking goals", "Consultation des objectifs"],
  ["Checked goals", "A consulté les objectifs"],
  ["Updating a goal", "Mise à jour d'un objectif"],
  ["Updated a goal", "A mis à jour un objectif"],
  ["Recording progress", "Enregistrement de l'avancement"],
  ["Recorded progress", "A enregistré l'avancement"],
  ["Starting a goal", "Lancement d'un objectif"],
  ["Started a goal", "A lancé un objectif"],
  ["Pausing a goal", "Mise en pause d'un objectif"],
  ["Paused a goal", "A mis en pause un objectif"],
  ["Resuming a goal", "Reprise d'un objectif"],
  ["Resumed a goal", "A repris un objectif"],
  ["Marking a goal complete", "Clôture d'un objectif"],
  ["Marked a goal complete", "A clos un objectif"],
  // Les applications et les outils.
  ["Checking app access", "Vérification de l'accès aux applications"],
  ["Checked app access", "A vérifié l'accès aux applications"],
  ["Looking for a tool", "Recherche d'un outil"],
  ["Looked for a tool", "A cherché un outil"],
  // Faire intervenir quelqu'un d'autre.
  ["Asking you", "Vous pose une question"],
  ["Asked you", "Vous a posé une question"],
  ["Reacting to your message", "Réagit à votre message"],
  ["Reacted to your message", "A réagi à votre message"],
  ["Asking another Bot", "Demande à un autre collègue IA"],
  ["Asked another Bot", "A demandé à un autre collègue IA"],
  ["Working on a subtask", "Travail sur une sous-tâche"],
  ["Ran a subtask", "A mené une sous-tâche"],
  ["Asking the Bot", "Demande au collègue IA"],
  ["Asked the Bot", "A demandé au collègue IA"],
  // Les compétences.
  ["Using a skill", "Utilisation d'une compétence"],
  ["Used a skill", "A utilisé une compétence"],
  ["Reading a file from a skill", "Lecture d'un fichier d'une compétence"],
  ["Read a file from a skill", "A lu un fichier d'une compétence"],
  ["Checking existing skills", "Consultation des compétences existantes"],
  ["Checked existing skills", "A consulté les compétences existantes"],
  ["Reading a skill", "Lecture d'une compétence"],
  ["Read a skill", "A lu une compétence"],
  ["Checking available tools", "Consultation des outils disponibles"],
  ["Checked available tools", "A consulté les outils disponibles"],
  // Escouade (#1316) : un classeur joint relu à partir d'une cellule.
  ["Reading an attached spreadsheet", "Lecture d'un classeur joint"],
  ["Read an attached spreadsheet", "A lu un classeur joint"],
  // Escouade (#1403) : un fichier texte joint relu à partir d'une ligne.
  ["Reading an attached file", "Lecture d'un fichier joint"],
  ["Read an attached file", "A lu un fichier joint"],
  ["Proposing a skill", "Proposition d'une compétence"],
  ["Proposed a skill", "A proposé une compétence"],
  ["Drawing an interface", "Création d'une interface"],
  ["Drew an interface", "A créé une interface"],
  // Créer un collègue IA depuis une conversation.
  ["Checking existing Bots", "Consultation des collègues IA existants"],
  ["Checked existing Bots", "A consulté les collègues IA existants"],
  ["Reading a Bot's instructions", "Lecture des consignes d'un collègue IA"],
  ["Read a Bot's instructions", "A lu les consignes d'un collègue IA"],
  ["Checking available skills", "Consultation des compétences disponibles"],
  ["Checked available skills", "A consulté les compétences disponibles"],
  ["Proposing a new Bot", "Proposition d'un nouveau collègue IA"],
  ["Proposed a new Bot", "A proposé un nouveau collègue IA"],
  // La mémoire.
  ["Checking its memory of you", "Consultation de sa mémoire à votre sujet"],
  ["Checked its memory of you", "A consulté sa mémoire à votre sujet"],
  ["Saving a memory", "Enregistrement d'un souvenir"],
  ["Saved a memory", "A enregistré un souvenir"],
  ["Noting something about you", "Note d'une information à votre sujet"],
  ["Noted something about you", "A noté une information à votre sujet"],
  ["Forgetting a memory", "Oubli d'un souvenir"],
  ["Forgot a memory", "A oublié un souvenir"],
  // Relances, points de suivi et prochaines étapes.
  ["Scheduling a follow-up", "Programmation d'une relance"],
  ["Scheduled a follow-up", "A programmé une relance"],
  ["Checking follow-ups", "Consultation des relances"],
  ["Checked follow-ups", "A consulté les relances"],
  ["Cancelling a follow-up", "Annulation d'une relance"],
  ["Cancelled a follow-up", "A annulé une relance"],
  ["Offering a check-in", "Proposition d'un point de suivi"],
  ["Offered a check-in", "A proposé un point de suivi"],
  ["Suggesting a next step", "Suggestion d'une prochaine étape"],
  ["Suggested a next step", "A suggéré une prochaine étape"],
  ["Clearing a next step", "Retrait d'une prochaine étape"],
  ["Cleared a next step", "A retiré une prochaine étape"],
  // Le navigateur.
  ["Opening page", "Ouverture de la page"],
  ["Opened page", "A ouvert la page"],
  ["Reading page", "Lecture de la page"],
  ["Read page", "A lu la page"],
  ["Inspecting page", "Examen de la page"],
  ["Inspected page", "A examiné la page"],
  ["Clicking on page", "Clic sur la page"],
  ["Clicked on page", "A cliqué sur la page"],
  ["Filling in field", "Saisie dans un champ"],
  ["Filled in field", "A rempli un champ"],
  ["Pressing key", "Appui sur une touche"],
  ["Pressed key", "A appuyé sur une touche"],
  ["Scrolling page", "Défilement de la page"],
  ["Scrolled page", "A fait défiler la page"],
  ["Taking a screenshot", "Capture d'écran"],
  ["Took a screenshot", "A fait une capture d'écran"],
  // L'ordinateur du collègue IA, et les dossiers de la personne.
  ["Listing files", "Listage des fichiers"],
  ["Listed files", "A listé les fichiers"],
  ["Reading a file", "Lecture d'un fichier"],
  ["Read a file", "A lu un fichier"],
  ["Saving a file", "Enregistrement d'un fichier"],
  ["Saved a file", "A enregistré un fichier"],
  ["Running a command", "Exécution d'une commande"],
  ["Ran a command", "A exécuté une commande"],
  ["Checking your folders", "Consultation de vos dossiers"],
  ["Checked your folders", "A consulté vos dossiers"],
  // Demander à la personne, depuis l'ordinateur.
  ["Asking you for help", "Vous demande de l'aide"],
  ["Asked you for help", "Vous a demandé de l'aide"],
  [
    "Waiting for you to fill in a field",
    "Attend que vous remplissiez un champ",
  ],
  ["Asked you to fill in a field", "Vous a demandé de remplir un champ"],
  ["Waiting for you to sign in", "Attend que vous vous connectiez"],
  ["Asked you to sign in", "Vous a demandé de vous connecter"],
  ["Noting a declined request", "Note d'une demande refusée"],
  ["Noted a declined request", "A noté une demande refusée"],
  // Un outil sans mots à lui (`readToolName`).
  ["Using a tool", "Utilisation d'un outil"],
  ["Used a tool", "A utilisé un outil"],
  // La recherche sur le web (`RESEARCH_ROLE_LABELS`).
  ["Search the web", "Rechercher sur le web"],
  ["Read web pages", "Lire des pages web"],
]);

/** Ce qui a été tenté, pour une étape bloquée : un infinitif. */
export const OWN_TOOL_ATTEMPTS_FR: ReadonlyMap<string, string> = new Map([
  ["List files", "Lister les fichiers"],
  ["Read a file", "Lire un fichier"],
  ["Read an attached spreadsheet", "Lire un classeur joint"],
  ["Read an attached file", "Lire un fichier joint"],
  ["Save a file", "Enregistrer un fichier"],
  ["Run a command", "Exécuter une commande"],
  ["Check your folders", "Consulter vos dossiers"],
]);

/**
 * Escouade (#196) : l'application Tâches programmées, celle du produit (`ALWAYS_ON_APP` du serveur,
 * `server/src/plugins/builtin-routines.ts`), par son nom dans l'interface en français, comme la
 * navigation la nomme.
 */
export const ROUTINES_APP_FR = "Tâches programmées";

/**
 * Escouade (#196) : les actions de l'application Tâches programmées, à l'infinitif, comme une
 * validation les demande. Une carte disait « Create routine sur Routines » : le nom de l'outil,
 * `create_routine`, mis en mots par `humanise`. Le nom d'une action reste celui que l'application lui
 * donne (spec 11, non-objectifs), mais cette application est celle du produit, et ses mots sont au
 * glossaire (« tâche programmée »). Indexées par le nom de l'outil ; `server/tests/` vérifie que
 * chaque outil que l'application sert y est.
 */
export const ROUTINES_TOOLS_FR: ReadonlyMap<string, string> = new Map([
  ["create_routine", "Créer une tâche programmée"],
  ["list_routines", "Lister les tâches programmées"],
  ["update_routine", "Modifier une tâche programmée"],
  ["delete_routine", "Supprimer une tâche programmée"],
  ["create_goal", "Créer un objectif"],
  ["list_goals", "Lister les objectifs"],
  ["update_goal", "Modifier un objectif"],
  ["run_goal", "Lancer un objectif"],
  ["pause_goal", "Mettre en pause un objectif"],
  ["resume_goal", "Reprendre un objectif"],
  ["complete_goal", "Clore un objectif"],
  ["create_trigger", "Ajouter un déclencheur"],
  ["list_triggers", "Lister les déclencheurs"],
  ["pause_trigger", "Mettre en pause un déclencheur"],
  ["resume_trigger", "Reprendre un déclencheur"],
  ["delete_trigger", "Supprimer un déclencheur"],
]);

/**
 * #1049 : les deux écritures de La Suite dont Escouade définit les arguments et prépare la carte
 * (`readBeforeApproval` dans lasuite-docs.ts et lasuite-drive.ts). La destination et les accès
 * précèdent le contenu, qui peut à lui seul remplir le cadre défilant.
 */
export const SUITE_WRITES_FR: ReadonlyMap<
  string,
  {
    action: string;
    place: string;
    nameKey: string;
    container: string;
    labels: ReadonlyMap<string, string>;
  }
> = new Map([
  [
    "lasuite-docs/create_document",
    {
      action: "créer un document",
      place: "Docs",
      nameKey: "title",
      container: "parent",
      labels: new Map([
        // #1413 : en tête, pour que la vérification partielle se lise avant le reste.
        ["titleCheck", "Vérification du titre"],
        ["parentTitle", "Document parent"],
        ["parentAccess", "Accès au document parent"],
        ["parentId", "Identifiant du document parent"],
        ["title", "Titre du document"],
        ["content", "Contenu"],
      ]),
    },
  ],
  [
    "lasuite-drive/upload_file",
    {
      action: "déposer un fichier",
      place: "Fichiers",
      nameKey: "filename",
      container: "folder",
      labels: new Map([
        // #1993 : en tête, comme celle de Docs (#1413).
        ["folderCheck", "Vérification du dossier"],
        ["folderTitle", "Dossier de destination"],
        ["folderAccess", "Accès au dossier"],
        ["folderId", "Identifiant du dossier"],
        ["filename", "Nom du fichier"],
        ["content", "Contenu"],
      ]),
    },
  ],
]);

/** Une phrase de `OWN_TOOLS` dans la langue demandée ; inconnue, elle reste en anglais. */
export function ownToolWords(
  english: string,
  language: ToolLanguage,
  table: ReadonlyMap<string, string> = OWN_TOOL_WORDS_FR,
): string {
  return language === "fr" ? (table.get(english) ?? english) : english;
}

/** #1220 : lectures dans le fil. Le nom complet distingue les outils homonymes. */
export const READ_STEPS_FR: ReadonlyMap<string, string> = new Map([
  ["mcp__lasuite-docs__search_documents", "Rechercher des documents"],
  ["mcp__lasuite-docs__list_recent_documents", "Voir les documents récents"],
  ["mcp__lasuite-docs__read_document", "Lire un document"],
  ["mcp__lasuite-docs__list_child_documents", "Voir les sous-pages"],
  // #1461 : les lectures de Fichiers (La Suite), comme celles de Docs.
  ["mcp__lasuite-drive__search_files", "Rechercher des fichiers"],
  ["mcp__lasuite-drive__list_files", "Voir vos fichiers"],
  ["mcp__lasuite-drive__list_folder", "Voir le contenu d'un dossier"],
  ["mcp__lasuite-drive__read_file", "Lire un fichier"],
  ["mcp__microsoft-365__list_events", "Lecture de votre agenda"],
  /*
   * #1566 : les autres lectures de Microsoft 365, avec les mots de la Messagerie, de l'Agenda et de
   * Fichiers. `server/tests/microsoft-365-fil-francais.test.ts` vérifie que chaque lecture servie
   * (`listTools` de `server/src/plugins/microsoft-graph.ts`) est ici.
   */
  ["mcp__microsoft-365__list_recent_mail", "Consulter les derniers courriels"],
  ["mcp__microsoft-365__search_mail", "Rechercher des courriels"],
  ["mcp__microsoft-365__read_mail", "Lire un courriel"],
  ["mcp__microsoft-365__find_free_slots", "Chercher des créneaux libres"],
  ["mcp__microsoft-365__search_files", "Rechercher des fichiers"],
  ["mcp__microsoft-365__read_file", "Lire un fichier"],
  ["mcp__messagerie__list_folders", "Voir les dossiers"],
  ["mcp__messagerie__search_mail", "Rechercher des courriels"],
  ["mcp__messagerie__read_mail", "Lire un courriel"],
  ["mcp__messagerie__read_attachment", "Lire une pièce jointe"],
  ["mcp__messagerie__summarize_mail", "Consulter les derniers courriels"],
  // #1051 : l'agenda CalDAV.
  ["mcp__agenda__list_calendars", "Voir vos agendas"],
  ["mcp__agenda__list_events", "Lecture de votre agenda"],
  ["mcp__agenda__find_free_slots", "Chercher des créneaux libres"],
  /*
   * #1537 : les lectures de Données ouvertes, l'application du produit (`OUTILS_DONNEES_OUVERTES`,
   * `server/src/plugins/donnees-ouvertes.ts`). Dépliée, la ligne « Utilisé Données ouvertes » disait
   * « Search datasets », « Get dataset », « Query table » au décideur de la démonstration.
   * `server/tests/donnees-ouvertes-fil-francais.test.ts` vérifie que chaque outil de l'application
   * est ici.
   */
  ["mcp__donnees-ouvertes__search_datasets", "Rechercher des jeux de données"],
  ["mcp__donnees-ouvertes__get_dataset", "Lire la fiche d'un jeu de données"],
  ["mcp__donnees-ouvertes__search_organizations", "Rechercher des producteurs"],
  ["mcp__donnees-ouvertes__search_apis", "Rechercher des API publiques"],
  ["mcp__donnees-ouvertes__describe_table", "Décrire un tableau"],
  ["mcp__donnees-ouvertes__query_table", "Lire un tableau"],
  ["mcp__donnees-ouvertes__count_table", "Compter dans un tableau"],
  ["mcp__donnees-ouvertes__read_file", "Lire un fichier du jeu"],
  ["mcp__donnees-ouvertes__get_api_doc", "Lire la documentation d'une API"],
  ["mcp__donnees-ouvertes__call_open_api", "Appeler une API publique"],
  // #1785 : les lectures de Légifrance (`OUTILS_LEGIFRANCE`, `server/src/plugins/legifrance.ts`).
  ["mcp__legifrance__get_article", "Lire un article"],
  ["mcp__legifrance__check_references", "Vérifier des références"],
  ["mcp__legifrance__search_texts", "Rechercher des textes"],
]);

/**
 * #1993 : la copie d'un fichier vers l'ordinateur du collègue IA, dans le fil comme sur sa carte. Ce sont
 * les trois applications dont le connecteur est celui du produit.
 */
export const COPIE_SUR_ORDINATEUR_FR =
  "Copier un fichier sur l'ordinateur du collègue IA";
export const COPIES_SUR_ORDINATEUR: ReadonlySet<string> = new Set([
  "lasuite-drive/save_file_to_computer",
  "microsoft-365/save_file_to_computer",
  "google-drive/save_file_to_computer",
]);

/** #1050 : les écritures de courrier dont le produit définit les arguments. */
export const MAIL_WRITES_FR: ReadonlyMap<string, string> = new Map([
  ["messagerie/create_draft", "Enregistrer un brouillon"],
  ["messagerie/send_mail", "Envoyer un courriel"],
  ["microsoft-365/create_draft", "Enregistrer un brouillon"],
]);

export const MAIL_FIELDS_FR: ReadonlyMap<string, string> = new Map([
  ["replyToMessageId", "Identifiant du message d'origine"],
  ["to", "Destinataires"],
  ["cc", "En copie"],
  ["subject", "Objet"],
  ["body", "Message"],
]);

/** La commande createReply ne transmet que le commentaire sur le message d'origine. */
export const OUTLOOK_REPLY_FIELDS_FR: ReadonlyMap<string, string> = new Map([
  ...MAIL_FIELDS_FR,
  ["to", "Destinataires proposés (ignorés par Outlook)"],
  ["cc", "Copie proposée (ignorée par Outlook)"],
  ["subject", "Objet proposé (ignoré par Outlook)"],
]);
