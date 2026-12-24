import {
  AGENDA_INVITATION,
  AGENDA_REMINDER,
  agendaEventDetailsFr,
  isAgendaEvent,
} from "./agenda-event";
import { APPROVAL_CARD_ENTRIES } from "./approval-card-limits";
import { OFFER_CHECK_IN_TOOL } from "./check-in-offer";
import { SHOW_APP_ACCESS_TOOL } from "./connect-prompt";
import { GRIST_ADD, GRIST_UPDATE } from "./grist-update";
import { LOAD_SKILL } from "./methodes";
import { eventDetailsFr, MICROSOFT_EVENT } from "./microsoft-event";
import { NOMS_DU_CATALOGUE } from "./noms-du-catalogue";
import { notionApprovalDetails, placesNotionPage } from "./notion-approval";
import { REACT_TO_MESSAGE_TOOL } from "./reactions";
import { RESEARCH_ROLE_LABELS, researchRoleOfTool } from "./research";
import { SUBAGENT_TOOL } from "./subagent";
import {
  MAIL_FIELDS_FR,
  MAIL_WRITES_FR,
  OUTLOOK_REPLY_FIELDS_FR,
  OWN_TOOL_ATTEMPTS_FR,
  ownToolWords,
  READ_STEPS_FR,
  ROUTINES_APP_FR,
  ROUTINES_TOOLS_FR,
  SUITE_WRITES_FR,
  type ToolLanguage,
} from "./tool-name-fr";
import { lowerFirst, nameInWords } from "./tool-name-words";
import { SEARCH_TOOLS } from "./tool-search";

/**
 * A tool call, named the way the person watching would name it.
 *
 * The model is offered `mcp__notes__search_notes`, because a tool name has to be unique across every
 * server a Bot holds and has to survive two vendors both calling something `search`. None of that is
 * the reader's problem, and putting it on screen tells them how the thing is built rather than what
 * their Bot just did.
 *
 * ANY OTHER NAME IS PUT IN WORDS TOO, never drawn as it came. A line is drawn the moment a call
 * starts, before its arguments and before the app's own renderer for it may have loaded, so its name
 * is all there is to say. FOUND LIVE: a Bot first called `web_search`, a name it was never offered,
 * and its line read "web_search" until the real search joined it. A component the app draws
 * (`showBarChart`) reads "Show bar chart" while its renderer is not there yet, and a name with no
 * words in it reads as a tool being used.
 */
export type ToolName = {
  /** What was done, for the line itself. */
  label: string;
  /** Which server it was done against, muted beside the label. Absent for anything not MCP. */
  detail?: string;
};

/**
 * Escouade (#24) : `language` dit les étapes propres d'un collègue IA en français pour l'interface
 * (`app/src/lib/i18n/tool-words.ts`). Les outils propres au produit peuvent aussi avoir un
 * libellé français. Anglais par défaut, mot pour mot : le serveur ne change pas.
 */
export function readToolName(
  name: string,
  running = false,
  language: ToolLanguage = "en",
): ToolName {
  const own = ownToolLabel(name, running, language);
  if (own) return { label: own };
  const parts = name.split("__");
  if (parts.length < 3 || parts[0] !== "mcp")
    return {
      label:
        wordsOf(name).length > 0
          ? humanise(name)
          : ownToolWords(running ? "Using a tool" : "Used a tool", language),
    };

  const [, rawServer, ...rest] = parts;
  // Les lectures du fil ont leur propre libellé, sans toucher aux cartes de validation.
  const read = language === "fr" && READ_STEPS_FR.get(name);
  if (read && rawServer)
    return { label: read, detail: connectorName(rawServer, language) };
  /*
   * OpenBot's own Routines app also carries a goal's tools for a conversation. They are the tools a
   * goal's run holds, so they read in its words, "Created a goal", and not "Create goal" beside
   * "routines".
   */
  if (rawServer === ROUTINES_APP) {
    const goal = ownToolLabel(rest.join("__"), running, language);
    if (goal) return { label: goal };
  }
  return appToolName(rawServer ?? "", rest.join("__"), language);
}

/** The key of OpenBot's own Routines app (`ALWAYS_ON_APP` on the server). */
const ROUTINES_APP = "routines";

/**
 * Escouade (#1390) : le nom d'une application du catalogue, ou undefined pour une autre clé.
 * Celui de l'administration ({@link NOMS_DU_CATALOGUE}), sauf l'application du produit, « Tâches
 * programmées » en français (#196).
 */
function nomDuCatalogue(
  server: string,
  language: ToolLanguage,
): string | undefined {
  if (server === ROUTINES_APP && language === "fr") return ROUTINES_APP_FR;
  return NOMS_DU_CATALOGUE.get(server);
}

/** Escouade (#196) : une action de l'application Tâches programmées, en français, ou undefined. */
function routinesActionFr(
  server: string,
  tool: string,
  language: ToolLanguage,
): string | undefined {
  return server === ROUTINES_APP && language === "fr"
    ? ROUTINES_TOOLS_FR.get(tool)
    : undefined;
}

/**
 * One app's tool, from its server key and the tool's own name: what `readToolName` reads out of an
 * `mcp__server__tool` name, and what an approval is asked about as `server/tool`.
 */
export function appToolName(
  server: string,
  tool: string,
  language: ToolLanguage = "en",
): ToolName {
  /*
   * Escouade (#196) : les actions de l'application du produit, Tâches programmées, dans la langue de
   * l'interface (`ROUTINES_TOOLS_FR`). De même pour les écritures de Docs et Fichiers (#1049).
   */
  const routines = routinesActionFr(server, tool, language);
  if (routines) return { label: routines };
  if (`${server}/${tool}` === GRIST_ADD)
    return {
      label: language === "fr" ? "Ajouter des lignes" : "Add rows",
      detail: connectorName(server),
    };
  if (`${server}/${tool}` === GRIST_UPDATE)
    return {
      label: language === "fr" ? "Modifier une ligne" : "Update a row",
      detail: connectorName(server),
    };
  if (language === "fr" && `${server}/${tool}` === MICROSOFT_EVENT)
    return { label: "Créer un événement", detail: connectorName(server) };
  // #1051 : le rappel personnel et l'invitation de l'agenda CalDAV, nommés pour ce qu'ils font.
  if (language === "fr" && `${server}/${tool}` === AGENDA_REMINDER)
    return {
      label: "Inscrire un rappel dans votre agenda",
      detail: connectorName(server),
    };
  if (language === "fr" && `${server}/${tool}` === AGENDA_INVITATION)
    return { label: "Créer une invitation", detail: connectorName(server) };
  const mail = language === "fr" && MAIL_WRITES_FR.get(`${server}/${tool}`);
  if (mail) return { label: mail, detail: connectorName(server) };
  // #1542 : le déplacement d'un courriel de la messagerie, nommé comme ses autres écritures.
  if (language === "fr" && `${server}/${tool}` === "messagerie/move_mail")
    return { label: "Déplacer un courriel", detail: connectorName(server) };
  const suite = language === "fr" && SUITE_WRITES_FR.get(`${server}/${tool}`);
  if (suite)
    return {
      label: suite.action.charAt(0).toUpperCase() + suite.action.slice(1),
      detail: suite.place,
    };
  const broker = brokeredApp(server);
  /*
   * Research is named for what it did, not for who did it. `web_search_exa` would read "Web search
   * exa", which tells the person which vendor this deployment buys search from and nothing about
   * their answer. Which provider is granted is an administrator's fact, on the Bot's access page.
   */
  const role = researchRoleOfTool(server, tool);
  if (role)
    return { label: ownToolWords(RESEARCH_ROLE_LABELS[role], language) };
  /*
   * A BROKERED APP IS NAMED ONCE, AS THE APP, BESIDE THE ACTION. Composio publishes
   * `<APP>_<VERB>_<NOUN>`, so its app leads every action and reads as a vendor's prefix
   * ("Airtable list bases"); Arcade has already dropped its toolkit from the name. Either way the
   * action starts at the verb and the app is said once, in its own name.
   */
  if (broker) {
    const appWords = wordsOf(broker);
    const toolWords = wordsOf(tool);
    const leads = appWords.every((word, index) => toolWords[index] === word);
    const action = leads ? toolWords.slice(appWords.length) : toolWords;
    return {
      label: nameInWords(
        action.length > 0 ? humanise(action.join(" ")) : humanise(tool),
      ),
      detail: connectorName(server),
    };
  }
  /*
   * A vendor that leads its own tool names with its name (`notion-fetch`) is named once, as the
   * app, beside the action, the way a brokered app is: "Fetch" on Notion, not "Notion fetch notion".
   */
  const serverLead = wordsOf(server);
  const toolLead = wordsOf(tool);
  if (
    toolLead.length > serverLead.length &&
    serverLead.every((word, index) => toolLead[index] === word)
  )
    return {
      label: nameInWords(humanise(toolLead.slice(serverLead.length).join(" "))),
      detail: connectorName(server),
    };
  const label = humanise(tool);

  /*
   * The server is dropped when the action already names it as the thing acted upon. Vendors name a
   * tool after the thing it acts on, so `mcp__notes__search_notes` would otherwise read "Search
   * notes notes" and `mcp__routines__create_routine` "Create routine routines", both of which look
   * like a bug rather than a label. A server key can itself be more than one word — `google-drive`,
   * `google_drive` — so it is split into words the same way `humanise` splits the tool name, each
   * singularised, and looked for as a contiguous run inside the label's words. Whole words in an
   * unbroken sequence, never a substring test: that is what let "Create routine routines" through in
   * the first place.
   *
   * `humanise` always puts the verb first, and that leading word is excluded from the search:
   * `mcp__posts__post_message` singularises its server to "post", which is also the tool's own verb,
   * so without this exclusion "Post message" would lose its "posts" attribution over a coincidence
   * with the verb rather than a naming of the server. Same shape for `mcp__lists__list_files`
   * against "List". Only the words after the verb describe what the action was taken on, so only
   * those are eligible to match the server.
   *
   * This does not, and cannot, catch every collision: `mcp__news__get_new_items` singularises "news"
   * to "new", which genuinely is the second word of "Get new items", so the server is still dropped
   * there. English plural heuristics cannot tell that "new" apart from the "new" in "news" — that is
   * a known limit of this rule, not a bug to chase with a word list.
   */
  const labelWords = label.toLowerCase().split(" ").map(singular);
  const wordsActedOn = labelWords.slice(1);
  const serverWords = wordsOf(server).map(singular);
  const named = containsPhrase(wordsActedOn, serverWords);
  const said = nameInWords(label);
  // #1390 : une application du catalogue par son nom, jamais par sa clé ; une autre, par sa clé.
  return named
    ? { label: said }
    : { label: said, detail: nomDuCatalogue(server, language) ?? server };
}

/**
 * The connector a server key names, the way a person would say it: "google-drive" as "Google
 * Drive", and a broker's "composio-airtable" or "arcade-Gmail" as the app alone.
 *
 * Escouade (#1390) : une application du catalogue porte le nom que lui donne l'administration
 * (« Données ouvertes », « data.gouv.fr (serveur MCP) », « Fichiers »), et non sa clé mise en mots.
 */
export function connectorName(
  server: string,
  language: ToolLanguage = "en",
): string {
  const nom = nomDuCatalogue(server, language);
  if (nom) return nom;
  return wordsOf(brokeredApp(server) ?? server)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * What an approval asks to do and where, as its card says it: "Waiting for your approval: {action}
 * on {place}", and "{Bot} wants to {action}" over the place on a list.
 *
 * An app's tool is asked about as `<app>/<tool>` on the app itself (`toolRef` and `scope` in
 * server/src/plugins/plugin-store/calls.ts), so it read "requests/get request on requests": the app's
 * key twice and the tool's raw name. It is named the way the conversation names the same call, the
 * action in words and the app by its name, so the card reads "get request on Requests". Every other
 * action keeps the words it had: a computer's on the site or folder it acts on, a command on the
 * computer it runs on.
 */
export function approvalWords(
  action: {
    toolRef: string;
    scope: string;
    /** What the action is aimed at, as the server resolved it. A folder's carries its name. */
    target?: unknown;
    /** Which of the person's accounts at the app, where they hold several: "from dana@work.example". */
    account?: string;
  },
  language: ToolLanguage = "en",
): {
  action: string;
  place: string;
} {
  const { action: words, place } = approvalParts(action, language);
  return { action: words, place };
}

/**
 * What an approval waits on as one phrase, for a card's title and a task's waiting line: "send
 * email on Gmail", "click on example.com", and a file as its step and its Activity row name it,
 * "save a file todo.txt in share". A step on a whole folder is "in" it.
 */
export function approvalPhrase(
  action: {
    toolRef: string;
    scope: string;
    target?: unknown;
    /** Which of the person's accounts at the app, where they hold several: "from dana@work.example". */
    account?: string;
  },
  language: ToolLanguage = "en",
): string {
  const {
    action: words,
    place,
    joiner,
    placeSaid,
  } = approvalParts(action, language);
  if (placeSaid) return words;
  return joiner
    ? `${words} ${JOINERS[language][joiner]} ${place}`
    : `${words} ${place}`;
}

/**
 * Escouade (#255) : les mots qui relient une action à là où elle se fait, dans la langue de
 * l'interface : « Send email sur Gmail », « enregistrer un fichier todo.txt dans share ». Le nom de
 * l'action d'une application reste le sien (spec 11, non-objectifs).
 */
const JOINERS: Record<ToolLanguage, Record<"on" | "in" | "from", string>> = {
  en: { on: "on", in: "in", from: "from" },
  fr: { on: "sur", in: "dans", from: "depuis" },
};

function approvalParts(
  action: {
    toolRef: string;
    scope: string;
    target?: unknown;
    account?: string;
  },
  language: ToolLanguage,
): {
  action: string;
  place: string;
  joiner: "on" | "in" | "";
  /** Escouade (#196) : l'action dit déjà où elle se fait ; la phrase s'en tient à elle. */
  placeSaid?: true;
} {
  const entre = language === "fr" ? relaisOuPartageFr(action) : undefined;
  if (entre) return entre;
  const slash = action.toolRef.indexOf("/");
  const app = action.toolRef.slice(0, slash);
  if (slash > 0 && app === action.scope) {
    const tool = action.toolRef.slice(slash + 1);
    const suite =
      language === "fr" ? SUITE_WRITES_FR.get(action.toolRef) : undefined;
    const words =
      suite?.action ?? lowerFirst(appToolName(app, tool, language).label);
    /*
     * Escouade (#196) : « créer une tâche programmée », et non « Create routine sur Routines ».
     * L'action nomme déjà l'application du produit : la phrase ne la répète pas, et la ligne qui
     * montre l'endroit à part la nomme comme la navigation, « Tâches programmées ». L'anglais ne
     * change pas.
     */
    if (routinesActionFr(app, tool, language))
      return {
        action: words,
        place: connectorName(app, language),
        joiner: "on",
        placeSaid: true,
      };
    return {
      action: action.account
        ? `${words} ${JOINERS[language].from} ${action.account}`
        : words,
      place: suite?.place ?? connectorName(app, language),
      joiner:
        suite || action.toolRef === GRIST_ADD || action.toolRef === GRIST_UPDATE
          ? "in"
          : "on",
    };
  }
  /*
   * A browser action on the site it acts on, with the control it presses when the page named one:
   * "click the link “Python” on en.wikipedia.org". Activity said "Approve computer_click".
   */
  const browser = browserAction(action.toolRef, action.target, language);
  if (browser) return { action: browser, place: action.scope, joiner: "on" };
  /*
   * A computer's or a folder's own action in the words its step and its Activity row use. The card
   * said "write file on todo.txt in share" above a step that read "Save a file todo.txt in share".
   */
  const own = ownToolAttempt(
    action.toolRef.replace(/^host\//, "host_"),
    language,
  );
  const words = own
    ? lowerFirst(own)
    : action.toolRef.replace(/^computer_|^host\//, "").replaceAll("_", " ");
  /*
   * A folder on the person's computer by the name Settings > Computer shows. Its scope is the id
   * OpenBot gave the grant, which kept a rule saved from the card on that grant, and read on the
   * card as "write file on host-grant-15407-1794112361547002000".
   */
  if (action.toolRef.startsWith("host/")) {
    const file = folderFile(action.target);
    const folder = folderName(action.target);
    // "save a file todo.txt in share"; a command or a listing is in the folder itself.
    if (file)
      return {
        action: words,
        place: inFolder(file, folder, language) ?? file,
        joiner: "",
      };
    if (folder) return { action: words, place: folder, joiner: "in" };
  }
  // A file on the Bot's own computer by its path, as its step names it, not the folder it is in.
  const path = computerFile(action.target);
  if (path) return { action: words, place: path, joiner: "" };
  return { action: words, place: action.scope, joiner: "on" };
}

const RELAIS = "bot/message_bot";
const PARTAGE_PRIVE = "openbot/share_private_information";

/**
 * #2036 : un relais et un partage privé, que le produit demande lui-même, dits en mots. La carte
 * s'intitulait « Bot/message bot sur Courrier » et « Openbot/share private information sur
 * group:channel_… ». L'anglais, celui des messageries, ne change pas.
 */
function relaisOuPartageFr(action: {
  toolRef: string;
  scope: string;
  target?: unknown;
}) {
  if (action.toolRef === RELAIS)
    return {
      action: `passer le relais à ${action.scope}`,
      place: action.scope,
      joiner: "" as const,
      placeSaid: true as const,
    };
  if (action.toolRef !== PARTAGE_PRIVE) return undefined;
  const sorte = (action.target as { kind?: unknown } | null | undefined)?.kind;
  const place =
    sorte === "group"
      ? "la conversation de groupe"
      : sorte === "handoff"
        ? "un autre collègue IA"
        : "d'autres personnes";
  return {
    action: `partager une information privée avec ${place}`,
    place,
    joiner: "" as const,
    placeSaid: true as const,
  };
}

/** #2036 : les lignes de ces deux cartes. Le texte qui partira d'abord, et tout le reste gardé. */
const LIGNES_RELAIS_PARTAGE_FR = new Map<string, Map<string, string>>([
  [
    RELAIS,
    new Map([
      ["bot", "Collègue IA"],
      ["task", "Demande"],
      ["constraints", "Contraintes"],
      ["expecting", "Attendu en retour"],
    ]),
  ],
  [
    PARTAGE_PRIVE,
    new Map([
      ["preview", "Texte à partager"],
      ["audience", "Destinataire"],
      ["recipients", "Nombre de personnes qui pourront le lire"],
      ["contentDigest", "Empreinte du texte"],
    ]),
  ],
]);

/**
 * #1093 : une ligne par colonne, avec le texte entre guillemets (y compris
 * la chaîne vide). Une ancienne carte ou une forme incohérente garde tous
 * ses arguments dans la présentation habituelle.
 */
function gristUpdateDetails(args: Record<string, unknown>, fr: boolean) {
  const { docId, tableId, columns, updates, verification } = args;
  const cells = (verification as { cellules?: unknown } | null)?.cellules;
  if (
    typeof docId !== "string" ||
    typeof tableId !== "string" ||
    !Array.isArray(updates) ||
    updates.length !== 1 ||
    !Number.isSafeInteger(updates[0]?.id) ||
    !Array.isArray(columns) ||
    !columns.length ||
    !Array.isArray(cells) ||
    cells.length !== columns.length ||
    !Array.isArray(updates[0].values) ||
    updates[0].values.length !== columns.length ||
    Object.keys(args).length !== 5 ||
    Object.keys(updates[0]).length !== 2
  )
    return;
  const details = [
    { label: "Document", value: docId },
    { label: "Table", value: tableId },
    { label: fr ? "Ligne" : "Row", value: String(updates[0].id) },
  ];
  const formatCell = (value: string | number) =>
    fr && typeof value === "number"
      ? String(value).replace(".", ",")
      : JSON.stringify(value);
  for (const [index, cell] of cells.entries()) {
    if (
      typeof cell?.colonne !== "string" ||
      cell.colonne !== columns[index] ||
      typeof cell.type !== "string" ||
      cell.apres !== updates[0].values[index] ||
      !["string", "number"].includes(typeof cell.avant) ||
      typeof cell.avant !== typeof cell.apres
    )
      return;
    const before = formatCell(cell.avant);
    const after = formatCell(cell.apres);
    details.push({
      label: `${cell.colonne} (${cell.type})`,
      value: fr
        ? `Avant  ${before}\nAprès  ${after}`
        : `Before  ${before}\nAfter  ${after}`,
    });
  }
  return details;
}

/** Un brouillon à vérifier avant l’envoi depuis la boîte de la personne. */
export function isMailDraft(toolRef: string) {
  return (
    toolRef === "messagerie/create_draft" ||
    toolRef === "microsoft-365/create_draft"
  );
}

/** Handles the model cites and the run carries, which name nothing a person could check. */
const INTERNAL_ARGS = new Set(["ref", "snapshotId", "toolCallId", "signal"]);

/**
 * Escouade (#823, suite de la PR 821) : ce que l'appel d'un dossier partagé de l'ordinateur de
 * l'agent (`host/*`) porte pour Escouade, et non pour la personne. La porte reçoit l'appel entier
 * que le serveur envoie au bureau (`callHost`, `server/src/host-access/broker.ts`) : la sorte
 * d'opération (que le titre dit déjà : « Enregistrer un fichier »), l'identifiant du collègue IA,
 * celui de la personne, et celui du dossier (« host-grant-… »), que le titre nomme déjà par le nom
 * que montrent les Paramètres. La carte les montrait sous « Kind », « Bot ID », « Actor ID » et
 * « Dossier partagé », dans la conversation comme dans la liste d'attente, et sur Slack et Teams.
 * Ils restent dans l'appel, que la porte compare et rejoue : seule la carte les tait.
 */
const FOLDER_INTERNAL_ARGS = new Set(["kind", "botId", "actorId", "grantId"]);

/**
 * What an approval would send, as labelled lines for its card: "Text: hello", "To: sam@example.test".
 * The card showed the arguments as JSON, and a click read `{ "ref": "f3e43", "snapshotId": 4 }`, two
 * handles to a page snapshot nobody can see. Those are left out, so a click has nothing to add to its
 * title and shows no lines at all. Everything else stays whole: nobody allows what they were not shown.
 *
 * Escouade (#470) : dans la langue de l'interface, « Oui » et « Non », et l'intitulé des arguments
 * des outils du produit (`DETAIL_LABELS_FR`), reconnus par `toolRef` et non par le seul nom de
 * l'argument : le `key` d'une application n'est pas une touche. Le serveur l'appelle sans langue,
 * en anglais, pour les cartes Slack et Teams (`server/src/delivery/opentag.ts`), qui ne changent pas.
 *
 * Escouade (#819) : un lien suivi montre en première ligne l'adresse qu'il ouvrira, tirée de sa
 * cible (`target`, voir {@link followedAddress}), sous l'intitulé d'une navigation demandée par le
 * modèle, « URL ».
 */
export function approvalDetails(
  args: unknown,
  language: ToolLanguage = "en",
  /** L'outil dont viennent les arguments : seuls ceux du produit ont un intitulé français. */
  toolRef?: string,
  destination?: unknown,
  /** Ce que vise l'action, tel que la carte le reçoit (`target`) : l'adresse d'un lien suivi. */
  target?: unknown,
): { label: string; value: string }[] {
  if (language === "fr" && toolRef === MICROSOFT_EVENT)
    return eventDetailsFr(args);
  if (language === "fr" && isAgendaEvent(toolRef))
    return agendaEventDetailsFr(args);
  // #569, #650 : créer, déplacer ou copier une page Notion dit d'abord où elle sera rangée.
  if (placesNotionPage(toolRef))
    return notionApprovalDetails(args, destination, language === "fr");
  const address = followedAddress(args, toolRef, target);
  const opens = address === undefined ? [] : [{ label: "URL", value: address }];
  if (!args || typeof args !== "object" || Array.isArray(args)) return opens;
  if (toolRef === GRIST_UPDATE) {
    const changes = gristUpdateDetails(
      args as Record<string, unknown>,
      language === "fr",
    );
    if (changes) return changes;
  }
  const ownLabels =
    language === "fr" && toolRef !== undefined && ownApprovalTool(toolRef);
  const suite =
    language === "fr" && toolRef ? SUITE_WRITES_FR.get(toolRef) : undefined;
  const mail =
    language === "fr" && toolRef !== undefined && MAIL_WRITES_FR.has(toolRef);
  let entries = Object.entries(args);
  let labels = suite?.labels;
  const entre =
    language === "fr" && toolRef
      ? LIGNES_RELAIS_PARTAGE_FR.get(toolRef)
      : undefined;
  if (entre) {
    labels = entre;
    const fields = new Map(entries);
    // Le nom que le serveur donne à un groupe, écrit pour le collègue IA.
    if (fields.get("audience") === "this group conversation")
      fields.set("audience", "Cette conversation de groupe");
    const keys = new Set([...entre.keys(), ...fields.keys()]);
    entries = Array.from(keys, (key) => [key, fields.get(key)]);
  }
  if (mail) {
    const fields = new Map(entries);
    // Dans une réponse Outlook, les destinataires viennent du message d'origine.
    // Ne jamais les déduire de son identifiant ou des champs absents.
    const reply =
      toolRef === "microsoft-365/create_draft" &&
      fields.get("replyToMessageId") != null;
    labels = reply ? OUTLOOK_REPLY_FIELDS_FR : MAIL_FIELDS_FR;
    const cc = fields.get("cc");
    // Au plafond de l'aperçu, une ligne absente peut avoir été coupée.
    if (
      isMailDraft(toolRef) &&
      (fields.size >= APPROVAL_CARD_ENTRIES ||
        [fields.get("to"), cc].some(
          (v) => Array.isArray(v) && v.length >= APPROVAL_CARD_ENTRIES,
        ))
    )
      opens.push({
        label: "Aperçu",
        value:
          "Des adresses ou des champs peuvent manquer. Vérifiez le brouillon dans votre messagerie avant l'envoi.",
      });
    else if (
      !reply &&
      Array.isArray(fields.get("to")) &&
      (cc === undefined || (Array.isArray(cc) && cc.length === 0))
    )
      fields.set("cc", "Aucune adresse indiquée");
    const keys = new Set([...MAIL_FIELDS_FR.keys(), ...fields.keys()]);
    entries = Array.from(keys, (key) => [key, fields.get(key)]);
  }
  if (suite) {
    const fields = new Map(entries);
    // Comme les deux connecteurs, seul un identifiant absent, nul ou vide désigne la racine.
    // Ne rien déduire des accès, ni annoncer la racine sur une carte incomplète ou contradictoire.
    const id = `${suite.container}Id`;
    const name = fields.get(suite.nameKey);
    if (
      typeof name === "string" &&
      name.trim() &&
      (fields.get(id) ?? "") === "" &&
      !fields.has(`${suite.container}Title`) &&
      !fields.has(`${suite.container}Access`)
    ) {
      opens.push({
        label: "Destination",
        value: `À la racine de ${suite.place}`,
      });
      fields.delete(id);
    }
    // Les éventuels champs supplémentaires restent visibles après les champs connus.
    const keys = new Set([...suite.labels.keys(), ...fields.keys()]);
    entries = Array.from(keys, (key) => [key, fields.get(key)]);
  }
  const folder = toolRef?.startsWith("host/") === true;
  const lines = entries.flatMap(([key, value]) => {
    if (
      INTERNAL_ARGS.has(key) ||
      (folder && FOLDER_INTERNAL_ARGS.has(key)) ||
      value === undefined ||
      value === null
    )
      return [];
    const text =
      typeof value === "string"
        ? value
        : typeof value === "boolean"
          ? YES_NO[language][value ? 0 : 1]
          : typeof value === "number"
            ? String(value)
            : Array.isArray(value) &&
                value.every((entry) => typeof entry === "string")
              ? value.join(", ")
              : JSON.stringify(value, null, 2);
    // Un champ ajouté par le modèle, par exemple « destinataires », ne doit
    // pas emprunter le libellé d'une adresse effectivement prise en compte.
    if (
      mail &&
      (!labels?.has(key) ||
        (key === "replyToMessageId" &&
          toolRef !== "microsoft-365/create_draft"))
    )
      return [{ label: `Autre champ « ${key} »`, value: text }];
    const fieldLabel = labels?.get(key);
    if (fieldLabel) return [{ label: fieldLabel, value: text }];
    // Escouade (#823) : le chemin d'une commande est le dossier où elle se lance.
    if (ownLabels && toolRef === "host/run_command" && key === "relativePath")
      return [{ label: "Dossier de travail", value: text }];
    if (ownLabels && Object.hasOwn(DETAIL_LABELS_FR, key))
      return [{ label: DETAIL_LABELS_FR[key] ?? key, value: text }];
    // Escouade (#493) : la table lue sans ses propriétés héritées, sinon `constructor` prenait pour
    // intitulé le texte d'une fonction (« Function Object() { [native code] } »).
    const words = wordsOf(key)
      .map((word) => (Object.hasOwn(ACRONYMS, word) ? ACRONYMS[word] : word))
      .join(" ");
    const label = words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
    return [{ label, value: text }];
  });
  return [...opens, ...lines];
}

/**
 * Escouade (#819) : l'adresse qu'ouvrira une navigation dont l'appel ne la porte pas, ou undefined.
 *
 * Un lien suivi (`computer_click` sur un lien vers une autre page) s'ouvre comme une navigation
 * (`click`, `server/src/computer/gateway.ts`) : la porte des validations le juge comme
 * `computer_navigate`, mais l'appel du modèle ne porte que `ref` et `snapshotId`, deux poignées que
 * la carte cache (`INTERNAL_ARGS`). L'adresse, que la page a écrite, n'est que dans la cible
 * (`target.pageUrl`). La carte disait « Ouvrir une page sur <site> » sans montrer l'adresse
 * qu'« Autoriser une fois » ouvrirait, celle dont la carte d'un contenu tiers avertit qu'elle « peut
 * emporter vers ce site ce qu'il a lu » (`outsideContentAsks`).
 *
 * L'adresse arrive telle que la carte reçoit sa cible : entière pour une action d'un ordinateur
 * (`cardLimitsOf`, #804), secret masqué comme toute adresse montrée sur une carte
 * (`approvalPreview` puis `maskSecretsInText`, `server/src/approvals/types.ts`). Une navigation dont
 * l'adresse cache un secret est d'ailleurs refusée avant la carte (#794, `govern` dans `gateway.ts`).
 *
 * Rien quand un argument montre déjà cette adresse : l'`url` d'une navigation demandée par le modèle,
 * ou le `targetUrl` d'une action sans conversation. Rien pour une autre action : un clic qui reste
 * un clic agit sur la page déjà ouverte, que la carte nomme par son site.
 */
export function followedAddress(
  args: unknown,
  toolRef: string | undefined,
  target: unknown,
): string | undefined {
  if (toolRef !== "computer_navigate") return undefined;
  const page =
    target && typeof target === "object"
      ? (target as { pageUrl?: unknown }).pageUrl
      : undefined;
  if (typeof page !== "string" || !page.trim()) return undefined;
  if (args && typeof args === "object" && Object.values(args).includes(page))
    return undefined;
  return page;
}

/** Argument words a person reads in capitals. */
const ACRONYMS: Record<string, string> = { url: "URL", id: "ID" };

/** Escouade (#470) : une valeur vraie ou fausse, sur une ligne de détail. */
const YES_NO: Record<ToolLanguage, readonly [string, string]> = {
  en: ["Yes", "No"],
  fr: ["Oui", "Non"],
};

/**
 * Escouade (#470) : l'intitulé, en français, des arguments des outils du produit qui demandent une
 * validation : l'ordinateur d'un collègue IA (`server/src/computer/headless-tools.ts`) et les dossiers
 * partagés (`server/src/host-access/tools.ts`). L'argument d'une application garde le nom qu'elle lui
 * donne, comme ses actions (spec 11, non-objectifs) : « Subject », « To », et « Key » même si
 * l'ordinateur a lui aussi un `key`.
 */
const DETAIL_LABELS_FR: Record<string, string> = {
  url: "URL",
  text: "Texte",
  submit: "Appuyer sur Entrée",
  key: "Touche",
  deltaY: "Défilement",
  path: "Chemin",
  content: "Contenu",
  contents: "Contenu",
  append: "Ajouter à la fin",
  command: "Commande",
  writable: "Peut modifier le dossier",
  // Escouade (#823) : le fichier, dans le dossier partagé que le titre nomme.
  relativePath: "Chemin",
};

/**
 * Escouade (#470) : un outil du produit qui demande une validation, tel que la porte le nomme :
 * l'ordinateur d'un collègue IA (`computer_type`, `server/src/computer/gateway.ts`) ou un dossier
 * partagé (`host/write_file`, `server/src/host-access/broker.ts`).
 *
 * Escouade (#804) : le même prédicat dit quelle carte montre ses textes en entier
 * (`cardLimitsOf`, `server/src/approvals/types.ts`) et quelle carte de la conversation montre ce
 * qui partira même quand elle offre une réponse permanente (`InlineApproval`,
 * `app/src/components/approvals/inline-approval.tsx`) : les deux ne divergent pas.
 */
export function ownApprovalTool(toolRef: string): boolean {
  return toolRef.startsWith("computer_") || toolRef.startsWith("host/");
}

/** Escouade (#470) : le titre d'une règle qui couvre plusieurs actions, dans la langue de l'interface. */
const ANY_ACTION: Record<
  ToolLanguage,
  { all: string; folders: string; app: (app: string) => string }
> = {
  en: {
    all: "Any action",
    folders: "Any action in your folders",
    app: (app) => `Any action on ${app}`,
  },
  fr: {
    all: "Toute action",
    folders: "Toute action dans vos dossiers",
    app: (app) => `Toute action sur ${app}`,
  },
};

/**
 * A saved approval rule's title, in the words its approval card used for the action it covers:
 * "Click", "Send email on Gmail", "Any action on Gmail". The list titled each rule by its tool id
 * ("computer_click", "mcp/gmail/*"). `place` is true when the title already names where the rule
 * applies, so the line under it need not say "on composio-gmail" again. A pattern a person typed
 * that matches several actions some other way is kept as they wrote it.
 *
 * Escouade (#470) : dans la langue de l'interface, avec les mots de la carte de la PR 466 :
 * « Cliquer », « Send email sur Gmail », « Toute action sur Gmail ».
 */
export function ruleTitle(
  rule: { toolRef: string; scope: string },
  language: ToolLanguage = "en",
): {
  title: string;
  place: boolean;
} {
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const any = ANY_ACTION[language];
  if (rule.toolRef === "*") return { title: any.all, place: false };
  if (rule.toolRef === "host/*") return { title: any.folders, place: false };
  const ref = rule.toolRef.replace(/^mcp\//, "");
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.startsWith("host/")) {
    const app = ref.slice(0, slash);
    const tool = ref.slice(slash + 1);
    if (app.includes("*")) return { title: rule.toolRef, place: false };
    const named = rule.scope === "*" || rule.scope === app;
    if (tool === "*")
      return { title: any.app(connectorName(app, language)), place: named };
    if (tool.includes("*")) return { title: rule.toolRef, place: false };
    // Escouade (#196) : la phrase de la carte, « Créer une tâche programmée » comme « Send email sur Gmail ».
    return {
      title: upper(approvalPhrase({ toolRef: ref, scope: app }, language)),
      place: named,
    };
  }
  if (ref.includes("*")) return { title: rule.toolRef, place: false };
  return {
    title: upper(
      approvalWords({ toolRef: ref, scope: rule.scope }, language).action,
    ),
    place: false,
  };
}

/** What a browser action asks to do, said as its step says it. */
const BROWSER_ACTIONS: Record<string, string> = {
  computer_navigate: "open a page",
  computer_click: "click",
  computer_type: "fill in a field",
  computer_key: "press a key",
  computer_scroll: "scroll the page",
};

/**
 * Escouade (#255) : les mêmes, en français, à l'infinitif comme ce qu'une étape a tenté
 * (« Cliquer », « Remplir », `computer-tools.tsx`).
 */
const BROWSER_ACTIONS_FR: Record<string, string> = {
  computer_navigate: "ouvrir une page",
  computer_click: "cliquer",
  computer_type: "remplir un champ",
  computer_key: "appuyer sur une touche",
  computer_scroll: "faire défiler la page",
};

/** A page control's role in the words a person uses for it. */
const CONTROL_WORDS: Record<string, string> = {
  link: "link",
  button: "button",
  checkbox: "checkbox",
  radio: "option",
  option: "option",
  tab: "tab",
  menuitem: "menu item",
  switch: "switch",
  textbox: "field",
  searchbox: "search field",
  combobox: "list",
};

/**
 * Escouade (#255) : le rôle d'un contrôle, en français, avec son genre pour l'article : « le lien »,
 * « la case à cocher », « l'onglet ».
 */
const CONTROL_WORDS_FR: Record<string, { word: string; feminine?: true }> = {
  link: { word: "lien" },
  button: { word: "bouton" },
  checkbox: { word: "case à cocher", feminine: true },
  radio: { word: "option", feminine: true },
  option: { word: "option", feminine: true },
  tab: { word: "onglet" },
  menuitem: { word: "élément de menu" },
  switch: { word: "interrupteur" },
  textbox: { word: "champ" },
  searchbox: { word: "champ de recherche" },
  combobox: { word: "liste", feminine: true },
};

/**
 * A browser action in words, naming the control it presses from the label the server resolved
 * (`target.element`), never the ref and snapshot the model cited. Undefined for any other action.
 */
function browserAction(
  toolRef: string,
  target: unknown,
  language: ToolLanguage = "en",
): string | undefined {
  if (language === "fr") return browserActionFr(toolRef, target);
  const base = BROWSER_ACTIONS[toolRef];
  if (!base) return undefined;
  const element =
    target && typeof target === "object"
      ? (target as { element?: { role?: unknown; name?: unknown } }).element
      : undefined;
  const name =
    typeof element?.name === "string"
      ? element.name.replace(/\s+/g, " ").trim()
      : "";
  const role =
    typeof element?.role === "string" ? CONTROL_WORDS[element.role] : undefined;
  // Escouade (#816) : le dialogue ou le menu où est l'élément, « in “Schedule send” ».
  const within = withinOf(target);
  const where = within ? ` in “${clipName(within)}”` : "";
  const named = name
    ? `${role ? `the ${role} ` : ""}“${clipName(name)}”${where}`
    : "";
  if (toolRef === "computer_click") {
    if (named) return `click ${named}`;
    return role
      ? `click ${/^[aeiou]/.test(role) ? "an" : "a"} ${role}${where}`
      : base;
  }
  // Escouade (#816, revue de la PR 1509) : une touche sur un élément nommé, qu'Entrée ou Espace
  // presse comme un clic (#815), le nomme comme un clic : « press a key on the menu item “In 1 hour”
  // in “Schedule send” ».
  if (toolRef === "computer_key" && named) return `press a key on ${named}`;
  if (toolRef === "computer_type" && name) return `fill in “${clipName(name)}”`;
  return base;
}

/**
 * Escouade (#255) : une action du navigateur en français, nommée comme `browserAction` la nomme :
 * « cliquer sur le lien « Python » », « cliquer sur une case à cocher », « remplir « Courriel » ».
 */
function browserActionFr(toolRef: string, target: unknown): string | undefined {
  const base = Object.hasOwn(BROWSER_ACTIONS_FR, toolRef)
    ? BROWSER_ACTIONS_FR[toolRef]
    : undefined;
  if (!base) return undefined;
  const { name, role } = controlOf(target);
  const control =
    role && Object.hasOwn(CONTROL_WORDS_FR, role)
      ? CONTROL_WORDS_FR[role]
      : undefined;
  // Escouade (#816) : le dialogue ou le menu où est l'élément, « dans « Programmer l'envoi » ».
  const within = withinOf(target);
  const where = within ? ` dans « ${clipName(within)} »` : "";
  const article = !control
    ? ""
    : /^[aeéiou]/.test(control.word)
      ? "l'"
      : control.feminine
        ? "la "
        : "le ";
  const named = name
    ? `${control ? `${article}${control.word} ` : ""}« ${clipName(name)} »${where}`
    : "";
  if (toolRef === "computer_click") {
    if (named) return `cliquer sur ${named}`;
    return control
      ? `cliquer sur ${control.feminine ? "une" : "un"} ${control.word}${where}`
      : base;
  }
  // Escouade (#816, revue de la PR 1509) : une touche sur un élément nommé le nomme, comme un clic.
  if (toolRef === "computer_key" && named)
    return `appuyer sur une touche sur ${named}`;
  if (toolRef === "computer_type" && name)
    return `remplir « ${clipName(name)} »`;
  return base;
}

/** Le contrôle qu'une action du navigateur vise : son nom lisible et son rôle, tels que le serveur les a lus. */
function controlOf(target: unknown): { name: string; role?: string } {
  const element =
    target && typeof target === "object"
      ? (target as { element?: { role?: unknown; name?: unknown } }).element
      : undefined;
  return {
    name:
      typeof element?.name === "string"
        ? element.name.replace(/\s+/g, " ").trim()
        : "",
    ...(typeof element?.role === "string" ? { role: element.role } : {}),
  };
}

/**
 * Escouade (#816, revue de la PR 814) : le nom du dialogue ou du menu nommé le plus proche qui
 * contient l'élément cliqué (`target.element.within`, relevé par l'ordinateur dans l'instantané de la
 * page), en espaces simples, ou undefined. La carte du choix de l'heure d'un envoi programmé disait
 * « cliquer sur l'élément de menu « Demain matin 08:00 » » sans dire qu'il était dans « Programmer
 * l'envoi » : la personne ne savait pas qu'elle autorisait un envoi. Il arrive à la carte masqué
 * comme le reste de la cible (`approvalPreview`). Le collègue IA, lui, ne le lit pas.
 */
function withinOf(target: unknown): string | undefined {
  const element =
    target && typeof target === "object"
      ? (target as { element?: { within?: unknown } }).element
      : undefined;
  const within =
    typeof element?.within === "string"
      ? element.within.replace(/\s+/g, " ").trim()
      : "";
  return within || undefined;
}

/** A control's label, short enough for a title. */
function clipName(name: string): string {
  const chars = Array.from(name);
  return chars.length > 60 ? `${chars.slice(0, 59).join("")}…` : name;
}

/** The path a file action on the Bot's own computer names (`target.filePath`), or undefined. */
function computerFile(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { filePath } = target as { filePath?: unknown };
  return typeof filePath === "string" && filePath.trim() ? filePath : undefined;
}

/**
 * A file and the folder on the person's computer it is in, said the same way on the approval card,
 * on the step and in Activity: "todo.txt in share". A step on the whole folder (a listing, a
 * command) is "in share". Undefined when neither is known.
 */
export function inFolder(
  file: string | undefined,
  folder: string | undefined,
  language: ToolLanguage = "en",
): string | undefined {
  const into = JOINERS[language].in;
  if (file && folder) return `${file} ${into} ${folder}`;
  if (folder) return `${into} ${folder}`;
  return file || undefined;
}

/** The file a folder action's target names, or undefined for the folder itself. */
function folderFile(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { relativePath } = target as { relativePath?: unknown };
  return typeof relativePath === "string" &&
    relativePath.trim() &&
    relativePath !== "."
    ? relativePath
    : undefined;
}

/** The name of the folder a folder action's target names, or undefined. */
function folderName(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { displayName } = target as { displayName?: unknown };
  return typeof displayName === "string" && displayName.trim()
    ? displayName
    : undefined;
}

type OwnTool = {
  running: string;
  done: string;
  /**
   * What was asked for, for a step that was blocked: "Save a file", not "Saved a file". A blocked
   * step did not happen, so its line says what was tried. Without it the line keeps `done`.
   */
  attempted?: string;
  /** The argument naming what the step acted on, said beside its words: a file's path. */
  subject?: "path";
  /**
   * What it was given and what it answered were both written for the model (a tool search's query
   * and limit), so its step in a folded group says what it did and does not open.
   */
  answersTheModel?: true;
};

/** A goal's tools, under the names they are offered as. */
function goalTools(names: {
  create: string;
  list: string;
  update: string;
  report: string;
  run: string;
  pause: string;
  resume: string;
  complete: string;
}): Record<string, OwnTool> {
  return {
    [names.create]: { running: "Creating a goal", done: "Created a goal" },
    [names.list]: { running: "Checking goals", done: "Checked goals" },
    [names.update]: { running: "Updating a goal", done: "Updated a goal" },
    [names.report]: {
      running: "Recording progress",
      done: "Recorded progress",
    },
    [names.run]: { running: "Starting a goal", done: "Started a goal" },
    [names.pause]: { running: "Pausing a goal", done: "Paused a goal" },
    [names.resume]: { running: "Resuming a goal", done: "Resumed a goal" },
    [names.complete]: {
      running: "Marking a goal complete",
      done: "Marked a goal complete",
    },
  };
}

/**
 * The tools OpenBot itself offers a Bot, named in words somebody chose.
 *
 * These are not MCP names, so nothing above rewrites them, and the bare identifier is what a line
 * would otherwise say: "show_app_access", shimmering, while the Bot works out what an app is for the
 * person. Named twice, for the moment and for afterwards, because a line is drawn while it runs AND
 * left on screen once done.
 *
 * EVERY ONE OF THEM, including those the app draws a card for. A card is the usual picture, but the
 * same call is also a step inside a subtask, a line in a conversation opened where its card is not
 * registered, and a line in a run with no browser at all. `server/tests/built-in-tool-labels.test.ts`
 * reads every tool OpenBot registers and fails on one missing here.
 */
const OWN_TOOLS: Record<string, OwnTool> = {
  [SHOW_APP_ACCESS_TOOL]: {
    running: "Checking app access",
    done: "Checked app access",
    answersTheModel: true,
  },
  [SEARCH_TOOLS]: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true,
  },
  // Escouade (#1347) : la méthode d'une compétence, que le collègue lit lui-même (`agents/methodes.ts`).
  [LOAD_SKILL]: {
    running: "Reading a skill",
    done: "Read a skill",
    answersTheModel: true,
  },
  // Claude Code's own search over the tools a Claude Agent SDK Bot holds, the same step as the one
  // above (`TOOL_SEARCH` in agent-claude-sdk/src/adapter.py).
  ToolSearch: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true,
  },

  // Bringing someone else in.
  ask_person: { running: "Asking you", done: "Asked you" },
  // Escouade (#429) : une réaction sur le message de la personne (`reactions.ts`).
  [REACT_TO_MESSAGE_TOOL]: {
    running: "Reacting to your message",
    done: "Reacted to your message",
  },
  message_bot: { running: "Asking another Bot", done: "Asked another Bot" },
  [SUBAGENT_TOOL]: { running: "Working on a subtask", done: "Ran a subtask" },
  // A voice conversation handing what was said to the Bot behind it.
  ask_agent: { running: "Asking the Bot", done: "Asked the Bot" },

  // Skills: the ones it learned, and the ones a person writes with it.
  copilotkit_load_skill: { running: "Using a skill", done: "Used a skill" },
  copilotkit_read_skill_file: {
    running: "Reading a file from a skill",
    done: "Read a file from a skill",
  },
  list_skills: {
    running: "Checking existing skills",
    done: "Checked existing skills",
  },
  read_skill: { running: "Reading a skill", done: "Read a skill" },
  list_skill_tools: {
    running: "Checking available tools",
    done: "Checked available tools",
  },
  save_skill: { running: "Proposing a skill", done: "Proposed a skill" },

  /*
   * Drawing a generated interface in the conversation. The runtime offers it, not an OpenBot
   * registration, so `built-in-tool-labels.test.ts` cannot find it; its words go here by hand.
   */
  render_ui: { running: "Drawing an interface", done: "Drew an interface" },

  // Making a Bot from a conversation.
  list_bots: {
    running: "Checking existing Bots",
    done: "Checked existing Bots",
  },
  read_bot: {
    running: "Reading a Bot's instructions",
    done: "Read a Bot's instructions",
  },
  list_bot_skills: {
    running: "Checking available skills",
    done: "Checked available skills",
  },
  save_bot: { running: "Proposing a new Bot", done: "Proposed a new Bot" },

  // Escouade (#1316) : relire un classeur joint à la conversation (`server/src/channels/classeur-joint.ts`).
  read_attached_spreadsheet: {
    running: "Reading an attached spreadsheet",
    done: "Read an attached spreadsheet",
    attempted: "Read an attached spreadsheet",
  },
  // Escouade (#1403) : relire un fichier texte joint, une transcription par exemple (`server/src/channels/texte-joint.ts`).
  read_attached_text: {
    running: "Reading an attached file",
    done: "Read an attached file",
    attempted: "Read an attached file",
  },

  // Its memory of you.
  recall_personal_memory: {
    running: "Checking its memory of you",
    done: "Checked its memory of you",
  },
  remember_personal_fact: {
    running: "Saving a memory",
    done: "Saved a memory",
  },
  save_observed_memory: {
    running: "Noting something about you",
    done: "Noted something about you",
  },
  form_memory: {
    running: "Noting something about you",
    done: "Noted something about you",
  },
  forget_personal_memory: {
    running: "Forgetting a memory",
    done: "Forgot a memory",
  },

  // Follow-ups, check-ins and next steps.
  schedule_follow_up: {
    running: "Scheduling a follow-up",
    done: "Scheduled a follow-up",
  },
  list_follow_ups: {
    running: "Checking follow-ups",
    done: "Checked follow-ups",
  },
  cancel_follow_up: {
    running: "Cancelling a follow-up",
    done: "Cancelled a follow-up",
  },
  [OFFER_CHECK_IN_TOOL]: {
    running: "Offering a check-in",
    done: "Offered a check-in",
  },
  suggest_next_step: {
    running: "Suggesting a next step",
    done: "Suggested a next step",
  },
  clear_next_step: {
    running: "Clearing a next step",
    done: "Cleared a next step",
  },

  // Goals. The `*_responsibility` names are what a goal's tools were called before they said goal,
  // kept so the steps in a conversation recorded then still read as words.
  ...goalTools({
    create: "create_goal",
    list: "list_goals",
    update: "update_goal",
    report: "report_goal_progress",
    run: "run_goal",
    pause: "pause_goal",
    resume: "resume_goal",
    complete: "complete_goal",
  }),
  ...goalTools({
    create: "create_responsibility",
    list: "list_responsibilities",
    update: "update_responsibility",
    report: "report_responsibility_progress",
    run: "run_responsibility",
    pause: "pause_responsibility",
    resume: "resume_responsibility",
    complete: "complete_responsibility",
  }),

  // The browser. A folded group names these steps in the same words (`browser-activity.ts`).
  computer_navigate: { running: "Opening page", done: "Opened page" },
  computer_read: { running: "Reading page", done: "Read page" },
  computer_snapshot: { running: "Inspecting page", done: "Inspected page" },
  computer_click: { running: "Clicking on page", done: "Clicked on page" },
  computer_type: { running: "Filling in field", done: "Filled in field" },
  computer_key: { running: "Pressing key", done: "Pressed key" },
  computer_scroll: { running: "Scrolling page", done: "Scrolled page" },
  computer_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot",
  },

  // The Bot's computer, and folders on yours. The same action reads the same on either.
  computer_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files",
  },
  computer_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path",
  },
  computer_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path",
  },
  computer_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command",
  },
  host_list_folders: {
    running: "Checking your folders",
    done: "Checked your folders",
    attempted: "Check your folders",
  },
  host_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files",
  },
  host_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path",
  },
  host_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path",
  },
  host_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command",
  },

  // Asking the person, from the computer.
  computer_request_help: {
    running: "Asking you for help",
    done: "Asked you for help",
  },
  computer_request_secret: {
    running: "Waiting for you to fill in a field",
    done: "Asked you to fill in a field",
  },
  computer_request_sign_in: {
    running: "Waiting for you to sign in",
    done: "Asked you to sign in",
  },
  report_refusal: {
    running: "Noting a declined request",
    done: "Noted a declined request",
  },
};

/** One of OpenBot's own tools in words, or null for any other name. */
export function ownToolLabel(
  name: string,
  running = false,
  language: ToolLanguage = "en",
): string | null {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own) return null;
  return ownToolWords(running ? own.running : own.done, language);
}

/**
 * Escouade (#24) : chaque mot de la table, pour vérifier qu'il a sa traduction
 * (`shared/tool-name-fr.test.ts`).
 */
export function ownToolPhrases(): {
  words: string[];
  attempts: string[];
} {
  const tools = Object.values(OWN_TOOLS);
  return {
    words: tools.flatMap((tool) => [tool.running, tool.done]),
    attempts: tools.flatMap((tool) => (tool.attempted ? [tool.attempted] : [])),
  };
}

/**
 * What one of OpenBot's own steps asked for, for a step that was blocked and so did not happen, or
 * null when it has no words of its own for that.
 */
export function ownToolAttempt(
  name: string,
  language: ToolLanguage = "en",
): string | null {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  return own?.attempted
    ? ownToolWords(own.attempted, language, OWN_TOOL_ATTEMPTS_FR)
    : null;
}

/**
 * What one of OpenBot's own steps acted on, read from its arguments (a JSON string while it streams,
 * or already parsed): the file a file step read or saved. Undefined for any other step, and for
 * arguments not yet complete.
 */
export function ownToolSubject(
  name: string,
  args: unknown,
): string | undefined {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own?.subject) return undefined;
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object") return undefined;
  const subject = (value as Record<string, unknown>)[own.subject];
  return typeof subject === "string" && subject.trim()
    ? subject.trim()
    : undefined;
}

/** Whether a step's arguments and answer were written for the model and are not shown to the person. */
export function answersTheModel(name: string): boolean {
  return (
    Object.hasOwn(OWN_TOOLS, name) && OWN_TOOLS[name]?.answersTheModel === true
  );
}

/**
 * The app behind a brokered server key, or null for a server this deployment dials itself.
 *
 * A brokered server is keyed `<broker>-<app>` — `composio-gmail`, `arcade-Gmail` — because the broker is how the
 * credential is held and two brokers could both offer Gmail. Neither of those is the reader's
 * business: they asked their Bot about their email, not about which company holds the grant. This
 * is the same argument the research relabelling above makes, and the answer is the same — which
 * broker a deployment buys through is an administrator's fact, on the Bot's access page.
 *
 * Only the prefix is removed, never the app. "Gmail" is what was acted upon and stays legible.
 */
function brokeredApp(server: string): string | null {
  for (const prefix of BROKER_PREFIXES) {
    if (!server.startsWith(prefix)) continue;
    const app = server.slice(prefix.length);
    return app.length > 0 ? app : null;
  }
  return null;
}

/** The brokers whose apps this deployment keys `<broker>-<app>`. See `server/src/plugins/access.ts`. */
const BROKER_PREFIXES = ["composio-", "arcade-"] as const;

/**
 * `routines` and `routine` are the same word for this purpose.
 *
 * A vendor names the server for the collection and the tool for the one item —
 * `mcp__routines__create_routine` — so the exact-substring test that stops "Search notes notes" lets
 * "Create routine routines" straight through, and it reads as a typo rather than as a label.
 *
 * Dropping one trailing `s` from each side before comparing is the whole of the difference between
 * those two cases. This is not a stemmer and must not grow into one: the only thing it has to catch
 * is one vendor writing the same noun twice, once plural and once not.
 */
function singular(word: string): string {
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/**
 * `search_notes` as "Search notes".
 *
 * Vendors write tool names in snake_case, camelCase or a mixture, and the only thing they agree on
 * is that the first word is a verb. Splitting on both and sentence-casing the result gets a phrase
 * that reads as an action without anybody maintaining a table of names.
 */
export function humanise(tool: string): string {
  const words = wordsOf(tool).join(" ");
  if (words.length === 0) return tool;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * `google-drive`, `google_drive` and `googleDrive` all split to the same `["google", "drive"]`.
 *
 * The same splitting `humanise` does for a tool name, pulled out so a server key can be broken into
 * words too rather than compared as one opaque token.
 */
function wordsOf(text: string): string[] {
  return text
    .replace(/[_-]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .split(" ")
    .filter((word) => word.length > 0);
}

/**
 * Whether `needle` occurs in `haystack` as a run of whole words, in order and unbroken.
 *
 * This is the whole-word alternative to a substring test: `["routine"]` must line up with a word
 * in `["create", "routine"]`, not merely appear inside one of its letters.
 */
function containsPhrase(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    if (needle.every((word, offset) => haystack[start + offset] === word))
      return true;
  }
  return false;
}
