// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { APPROVAL_CARD_ENTRIES } from "./approval-card-limits";
import { RESEARCH_ROLE_LABELS } from "./research";
import {
  approvalDetails,
  approvalPhrase,
  approvalWords,
  ownToolAttempt,
  ownToolLabel,
  ownToolPhrases,
  readToolName,
  ruleTitle,
} from "./tool-name";
import { OWN_TOOL_ATTEMPTS_FR, OWN_TOOL_WORDS_FR } from "./tool-name-fr";

/**
 * Escouade (#24) : chaque étape propre d'un collègue IA se lit en français dans l'interface. Une
 * étape ajoutée à `OWN_TOOLS` sans sa traduction resterait en anglais dans le fil, comme « Opened
 * page » le faisait : ce test le refuse.
 */
describe("les étapes d'un collègue IA en français", () => {
  test("chaque mot de la table a sa traduction", () => {
    const { words, attempts } = ownToolPhrases();
    expect(words.filter((word) => !OWN_TOOL_WORDS_FR.has(word))).toEqual([]);
    expect(
      attempts.filter((attempt) => !OWN_TOOL_ATTEMPTS_FR.has(attempt)),
    ).toEqual([]);
    for (const label of Object.values(RESEARCH_ROLE_LABELS))
      expect(OWN_TOOL_WORDS_FR.has(label)).toBe(true);
  });

  test("les étapes relevées dans l'issue sont en français, et l'anglais ne change pas", () => {
    expect(ownToolLabel("computer_navigate", false, "fr")).toBe(
      "A ouvert la page",
    );
    expect(ownToolLabel("computer_navigate", true, "fr")).toBe(
      "Ouverture de la page",
    );
    expect(ownToolAttempt("computer_write_file", "fr")).toBe(
      "Enregistrer un fichier",
    );
    expect(ownToolLabel("computer_read_file", false, "fr")).toBe(
      "A lu un fichier",
    );
    expect(ownToolAttempt("computer_read_file", "fr")).toBe("Lire un fichier");
    // L'anglais reste mot pour mot, pour le serveur et l'interface en anglais.
    expect(ownToolLabel("computer_navigate")).toBe("Opened page");
    expect(ownToolAttempt("computer_write_file")).toBe("Save a file");
  });

  test("readToolName traduit les étapes propres, et laisse les outils d'application à leur nom", () => {
    expect(readToolName("computer_click", false, "fr")).toEqual({
      label: "A cliqué sur la page",
    });
    expect(readToolName("mcp__routines__create_goal", false, "fr")).toEqual({
      label: "A créé un objectif",
    });
    expect(readToolName("", false, "fr")).toEqual({
      label: "A utilisé un outil",
    });
    expect(readToolName("mcp__notion__search_pages", false, "fr")).toEqual(
      readToolName("mcp__notion__search_pages"),
    );
  });
});

/**
 * Escouade (#196) : une carte de validation disait « Create routine sur Routines », dans « Vous
 * attendent » comme dans la conversation : le nom de l'outil de l'application du produit, mis en mots
 * en anglais. Le titre est écrit par l'interface (`approvalParts`), pas par le serveur.
 */
describe("les actions de l'application Tâches programmées", () => {
  const createRoutine = {
    toolRef: "routines/create_routine",
    scope: "routines",
  };

  test("la carte dit l'action en français, sans répéter l'application", () => {
    expect(approvalPhrase(createRoutine, "fr")).toBe(
      "créer une tâche programmée",
    );
    expect(approvalWords(createRoutine, "fr")).toEqual({
      action: "créer une tâche programmée",
      place: "Tâches programmées",
    });
    expect(
      approvalPhrase(
        { toolRef: "routines/complete_goal", scope: "routines" },
        "fr",
      ),
    ).toBe("clore un objectif");
  });

  test("une règle enregistrée depuis la carte se lit comme elle", () => {
    expect(ruleTitle(createRoutine, "fr")).toEqual({
      title: "Créer une tâche programmée",
      place: true,
    });
    expect(
      ruleTitle({ toolRef: "routines/*", scope: "routines" }, "fr").title,
    ).toBe("Toute action sur Tâches programmées");
  });

  test("le fil nomme l'étape avec les mêmes mots ; les objectifs gardent les leurs", () => {
    expect(readToolName("mcp__routines__create_routine", false, "fr")).toEqual({
      label: "Créer une tâche programmée",
    });
    expect(readToolName("mcp__routines__create_goal", false, "fr")).toEqual({
      label: "A créé un objectif",
    });
  });

  test("l'anglais ne change pas, ni le nom d'une action d'une autre application", () => {
    expect(approvalPhrase(createRoutine)).toBe("create routine on Routines");
    expect(approvalWords(createRoutine)).toEqual({
      action: "create routine",
      place: "Routines",
    });
    expect(ruleTitle(createRoutine)).toEqual({
      title: "Create routine on Routines",
      place: true,
    });
    expect(readToolName("mcp__routines__create_routine")).toEqual({
      label: "Create routine",
    });
    expect(
      approvalPhrase(
        { toolRef: "composio-gmail/GMAIL_SEND_EMAIL", scope: "composio-gmail" },
        "fr",
      ),
    ).toBe("send email sur Gmail");
    expect(
      ruleTitle(
        { toolRef: "composio-gmail/GMAIL_SEND_EMAIL", scope: "composio-gmail" },
        "fr",
      ),
    ).toEqual({ title: "Send email sur Gmail", place: true });
  });
});

describe("les lectures du compte rendu et des échanges préparatoires (#1220)", () => {
  test.each([
    ["lasuite-docs", "search_documents", "Rechercher des documents", "Docs"],
    [
      "lasuite-docs",
      "list_recent_documents",
      "Voir les documents récents",
      "Docs",
    ],
    ["lasuite-docs", "read_document", "Lire un document", "Docs"],
    ["lasuite-docs", "list_child_documents", "Voir les sous-pages", "Docs"],
    // #1461 : les lectures de Fichiers.
    ["lasuite-drive", "search_files", "Rechercher des fichiers", "Fichiers"],
    ["lasuite-drive", "list_files", "Voir vos fichiers", "Fichiers"],
    [
      "lasuite-drive",
      "list_folder",
      "Voir le contenu d'un dossier",
      "Fichiers",
    ],
    ["lasuite-drive", "read_file", "Lire un fichier", "Fichiers"],
    // #1566 : les lectures de Microsoft 365.
    [
      "microsoft-365",
      "list_recent_mail",
      "Consulter les derniers courriels",
      "Microsoft 365",
    ],
    [
      "microsoft-365",
      "search_mail",
      "Rechercher des courriels",
      "Microsoft 365",
    ],
    ["microsoft-365", "read_mail", "Lire un courriel", "Microsoft 365"],
    [
      "microsoft-365",
      "find_free_slots",
      "Chercher des créneaux libres",
      "Microsoft 365",
    ],
    [
      "microsoft-365",
      "search_files",
      "Rechercher des fichiers",
      "Microsoft 365",
    ],
    ["microsoft-365", "read_file", "Lire un fichier", "Microsoft 365"],
    ["messagerie", "list_folders", "Voir les dossiers", "Messagerie"],
    ["messagerie", "search_mail", "Rechercher des courriels", "Messagerie"],
    ["messagerie", "read_mail", "Lire un courriel", "Messagerie"],
    ["messagerie", "read_attachment", "Lire une pièce jointe", "Messagerie"],
    [
      "messagerie",
      "summarize_mail",
      "Consulter les derniers courriels",
      "Messagerie",
    ],
    // #1537 : les lectures de Données ouvertes, l'application du produit.
    [
      "donnees-ouvertes",
      "search_datasets",
      "Rechercher des jeux de données",
      "Données ouvertes",
    ],
    [
      "donnees-ouvertes",
      "get_dataset",
      "Lire la fiche d'un jeu de données",
      "Données ouvertes",
    ],
    [
      "donnees-ouvertes",
      "search_organizations",
      "Rechercher des producteurs",
      "Données ouvertes",
    ],
    [
      "donnees-ouvertes",
      "search_apis",
      "Rechercher des API publiques",
      "Données ouvertes",
    ],
    [
      "donnees-ouvertes",
      "describe_table",
      "Décrire un tableau",
      "Données ouvertes",
    ],
    ["donnees-ouvertes", "query_table", "Lire un tableau", "Données ouvertes"],
    [
      "donnees-ouvertes",
      "count_table",
      "Compter dans un tableau",
      "Données ouvertes",
    ],
    [
      "donnees-ouvertes",
      "read_file",
      "Lire un fichier du jeu",
      "Données ouvertes",
    ],
    [
      "donnees-ouvertes",
      "get_api_doc",
      "Lire la documentation d'une API",
      "Données ouvertes",
    ],
    [
      "donnees-ouvertes",
      "call_open_api",
      "Appeler une API publique",
      "Données ouvertes",
    ],
  ])("%s/%s dans le fil", (app, tool, label, detail) => {
    const name = `mcp__${app}__${tool}`;
    for (const running of [true, false]) {
      expect(readToolName(name, running, "fr")).toEqual({ label, detail });
    }
  });

  test("l'anglais et les outils homonymes gardent leur libellé", () => {
    // #1390 : l'application garde en anglais le nom que lui donne le catalogue, pas sa clé.
    expect(readToolName("mcp__lasuite-docs__read_document")).toEqual({
      label: "Read document",
      detail: "Docs",
    });
    // #1461 : en anglais, Fichiers garde aussi son libellé.
    expect(readToolName("mcp__lasuite-drive__read_file")).toEqual({
      label: "Read file",
      detail: "Fichiers",
    });
    // #1566 : en anglais, Microsoft 365 garde aussi son libellé.
    expect(readToolName("mcp__microsoft-365__read_file")).toEqual({
      label: "Read file",
      detail: "Microsoft 365",
    });
    // #1537 : en anglais, Données ouvertes garde aussi son libellé.
    expect(readToolName("mcp__donnees-ouvertes__search_datasets")).toEqual({
      label: "Search datasets",
      detail: "Données ouvertes",
    });
    for (const name of [
      // #1537 : les outils homonymes de Données ouvertes, chez d'autres applications.
      "mcp__autre__search_datasets",
      "mcp__autre__query_table",
      "mcp__datagouv-mcp__search_datasets",
      "mcp__datagouv-mcp__get_dataset",
      "mcp__autre__read_document",
      "mcp__autre__read_attachment",
      // #1461 : les outils homonymes de Fichiers, chez d'autres applications.
      "mcp__google-drive__search_files",
      "mcp__google-drive__read_file",
      "mcp__autre__list_folder",
      "mcp__autre__list_files",
    ]) {
      expect(readToolName(name, false, "fr")).toEqual(readToolName(name));
    }
  });
});

describe("les validations Docs et Fichiers (#1049)", () => {
  const docs = {
    toolRef: "lasuite-docs/create_document",
    scope: "lasuite-docs",
  };
  const drive = {
    toolRef: "lasuite-drive/upload_file",
    scope: "lasuite-drive",
  };

  test("le fil, la carte et la liste des validations nomment la même action", () => {
    expect(approvalPhrase(docs, "fr")).toBe("créer un document dans Docs");
    expect(approvalWords(drive, "fr")).toEqual({
      action: "déposer un fichier",
      place: "Fichiers",
    });
    expect(
      readToolName("mcp__lasuite-drive__upload_file", false, "fr"),
    ).toEqual({
      label: "Déposer un fichier",
      detail: "Fichiers",
    });
    expect(approvalPhrase({ ...docs, account: "Équipe" }, "fr")).toContain(
      "Équipe",
    );
  });

  test("la racine ne promet aucun accès et le contenu vient après le nom", () => {
    expect(
      approvalDetails(
        { content: "Texte", filename: "note.txt" },
        "fr",
        drive.toolRef,
      ),
    ).toEqual([
      { label: "Destination", value: "À la racine de Fichiers" },
      { label: "Nom du fichier", value: "note.txt" },
      { label: "Contenu", value: "Texte" },
    ]);
    for (const parentId of [null, "", undefined])
      expect(
        approvalDetails({ title: "Budget", parentId }, "fr", docs.toolRef),
      ).toEqual([
        { label: "Destination", value: "À la racine de Docs" },
        { label: "Titre du document", value: "Budget" },
      ]);
  });

  test("un parent sans titre garde son identifiant et les champs inconnus restent lisibles", () => {
    expect(
      approvalDetails(
        { title: "Bilan", parentId: "p1", option: true },
        "fr",
        docs.toolRef,
      ),
    ).toEqual([
      { label: "Identifiant du document parent", value: "p1" },
      { label: "Titre du document", value: "Bilan" },
      { label: "Option", value: "Oui" },
    ]);
    expect(approvalDetails({}, "fr", drive.toolRef)).toEqual([]);
    expect(
      approvalDetails(
        { folderTitle: "Suivi", filename: "note.txt" },
        "fr",
        drive.toolRef,
      ),
    ).toEqual([
      { label: "Dossier de destination", value: "Suivi" },
      { label: "Nom du fichier", value: "note.txt" },
    ]);
  });

  test("les autres applications et les cartes en anglais gardent leurs mots", () => {
    // L'action garde ses mots anglais ; l'application, le nom du catalogue (#1390), et non sa clé.
    expect(approvalPhrase(drive)).toBe("upload file on Fichiers");
    const args = { filename: "note.txt", content: "Texte" };
    const original = [
      { label: "Filename", value: "note.txt" },
      { label: "Content", value: "Texte" },
    ];
    expect(approvalDetails(args, "en", drive.toolRef)).toEqual(original);
    expect(approvalDetails(args, "fr", "autre/upload_file")).toEqual(original);
  });
});

test("la vérification partielle d'un dossier se lit en tête de la carte (#1993)", () => {
  expect(
    approvalDetails(
      {
        filename: "note.txt",
        folderTitle: "Conventions",
        folderCheck: "Vérification partielle.",
      },
      "fr",
      "lasuite-drive/upload_file",
    )[0],
  ).toEqual({
    label: "Vérification du dossier",
    value: "Vérification partielle.",
  });
});

test("la copie d'un fichier sur l'ordinateur se lit en français, dans le fil et sur sa carte (#1993)", () => {
  for (const [app, place] of [
    ["lasuite-drive", "Fichiers"],
    ["microsoft-365", "Microsoft 365"],
    ["google-drive", "Google Drive"],
  ] as const) {
    expect(
      readToolName(`mcp__${app}__save_file_to_computer`, false, "fr"),
    ).toEqual({
      label: "Copier un fichier sur l'ordinateur du collègue IA",
      detail: place,
    });
    expect(
      approvalPhrase(
        { toolRef: `${app}/save_file_to_computer`, scope: app },
        "fr",
      ),
    ).toBe(`copier un fichier sur l'ordinateur du collègue IA depuis ${place}`);
  }
  // Un outil du même nom, d'une autre application, garde le sien. L'anglais ne change pas.
  expect(
    readToolName("mcp__autre__save_file_to_computer", false, "fr").label,
  ).toBe("Save file to computer");
  expect(readToolName("mcp__lasuite-drive__save_file_to_computer").label).toBe(
    "Save file to computer",
  );
});

describe("l'événement Microsoft 365 (#1087)", () => {
  const tool = "microsoft-365/create_event";

  test("le jour, les secondes et le décalage sont ceux reçus, même à la limite du jour UTC", () => {
    for (const [value, expected] of [
      ["2026-12-14T09:25:00+01:00", "14 décembre 2026 à 09:25 (UTC+01:00)"],
      [
        "2028-02-29T00:05:01.230+0545",
        "29 février 2028 à 00:05:01.230 (UTC+05:45)",
      ],
      ["2026-12-31T23:59-03:30", "31 décembre 2026 à 23:59 (UTC-03:30)"],
      ["2027-01-01T00:01:10Z", "1 janvier 2027 à 00:01:10 (UTC)"],
    ]) {
      const args = Object.freeze({ start: value, end: value });
      expect(approvalDetails(args, "fr", tool).slice(-2)).toEqual([
        { label: "Début", value: expected },
        { label: "Fin", value: expected },
      ]);
    }
  });

  test("une date ambiguë ou invalide reste intacte, sans correction silencieuse", () => {
    for (const start of [
      "2026-12-14T09:25:00",
      "2026-02-29T10:00Z",
      "2026-01-01T24:00Z",
      "2026-12-14T09:25:00-00:00",
      "2026-12-14T09:25:00+25:00",
      "demain",
    ]) {
      expect(approvalDetails({ start }, "fr", tool)).toContainEqual({
        label: "Début",
        value: start,
      });
    }
  });

  test("les arguments supplémentaires et les valeurs inattendues ne disparaissent pas", () => {
    const args = Object.freeze({
      teams: false,
      attendees: "Ali+Test@exemple.test",
      ref: "dossier",
      constructor: null,
      options: { mode: "perso" },
      Objet: "autre",
    });
    expect(approvalDetails(args, "fr", tool)).toEqual([
      { label: "Invités", value: args.attendees },
      { label: "Lien Teams", value: "Non" },
      { label: "Autre champ « ref »", value: "dossier" },
      { label: "Autre champ « constructor »", value: "null" },
      {
        label: "Autre champ « options »",
        value: JSON.stringify(args.options, null, 2),
      },
      { label: "Autre champ « Objet »", value: "autre" },
    ]);
    const original = [{ label: "Subject", value: "Point" }];
    expect(approvalDetails({ subject: "Point" }, "en", tool)).toEqual(original);
    expect(
      approvalDetails({ subject: "Point" }, "fr", "autre/create_event"),
    ).toEqual(original);
  });
});

test("seule la mise à jour Grist propose de modifier une ligne", () => {
  const update = { toolRef: "grist/update_records", scope: "grist" };
  expect(approvalPhrase(update, "fr")).toBe("modifier une ligne dans Grist");
  expect(approvalPhrase(update, "en")).toBe("update a row in Grist");
  expect(approvalWords(update, "fr")).toEqual({
    action: "modifier une ligne",
    place: "Grist",
  });
  expect(readToolName("mcp__autre__update_records", false, "fr").label).toBe(
    "Update records",
  );
});

test("l'ajout de lignes ne renomme que l'outil de Grist", () => {
  const add = { toolRef: "grist/add_records", scope: "grist" };
  expect(approvalPhrase(add, "fr")).toBe("ajouter des lignes dans Grist");
  expect(approvalPhrase(add, "en")).toBe("add rows in Grist");
  expect(readToolName("mcp__grist__add_records", false, "fr")).toEqual({
    label: "Ajouter des lignes",
    detail: "Grist",
  });
  expect(readToolName("mcp__autre__add_records", false, "fr").label).toBe(
    "Add records",
  );
});

test("Grist montre les valeurs contrôlées et proposées sur la ligne de chaque colonne", () => {
  const args = {
    docId: "Suivi1",
    tableId: "Dossiers",
    columns: ["Montant", "Nom"],
    updates: [{ id: 1, values: [35.25, "Martin"] }],
    verification: {
      perimetre: "interne",
      cellules: [
        { colonne: "Montant", type: "Numeric", avant: 30, apres: 35.25 },
        { colonne: "Nom", type: "Text", avant: "", apres: "Martin" },
      ],
    },
  };
  expect(approvalDetails(args, "fr", "grist/update_records")).toEqual([
    { label: "Document", value: "Suivi1" },
    { label: "Table", value: "Dossiers" },
    { label: "Ligne", value: "1" },
    { label: "Montant (Numeric)", value: "Avant  30\nAprès  35,25" },
    { label: "Nom (Text)", value: 'Avant  ""\nAprès  "Martin"' },
  ]);
  const changed = { ...args, updates: [{ id: 1, values: [762, "Martin"] }] };
  expect(
    JSON.stringify(approvalDetails(changed, "fr", "grist/update_records")),
  ).toContain("762");
});

describe("la validation d'un courriel (#1050)", () => {
  const args = {
    body: "Bonjour,\nVoici le compte rendu.",
    subject: "Décisions [Atlas]",
    cc: ["c@atlas.test"],
    to: ["a@atlas.test", "b@atlas.test"],
  };

  test.each([
    ["messagerie", "create_draft", "Enregistrer un brouillon"],
    ["microsoft-365", "create_draft", "Enregistrer un brouillon"],
    ["messagerie", "send_mail", "Envoyer un courriel"],
  ])("%s/%s : les adresses avant le texte", (scope, tool, title) => {
    const toolRef = `${scope}/${tool}`;
    const account = "d@atlas.test";
    expect(approvalPhrase({ toolRef, scope, account }, "fr")).toBe(
      title.toLowerCase() +
        " depuis " +
        account +
        " sur " +
        (scope === "messagerie" ? "Messagerie" : "Microsoft 365"),
    );
    expect(readToolName(`mcp__${scope}__${tool}`, false, "fr").label).toBe(
      title,
    );
    expect(approvalDetails(Object.freeze(args), "fr", toolRef)).toEqual([
      { label: "Destinataires", value: "a@atlas.test, b@atlas.test" },
      { label: "En copie", value: "c@atlas.test" },
      { label: "Objet", value: args.subject },
      { label: "Message", value: args.body },
    ]);
  });

  test("brouillon sans copie, champ inconnu et réponse Outlook", () => {
    expect(
      approvalDetails(
        { body: "Texte", cc: [], to: ["a@atlas.test"], custom: 42 },
        "fr",
        "messagerie/create_draft",
      ),
    ).toEqual([
      { label: "Destinataires", value: "a@atlas.test" },
      { label: "En copie", value: "Aucune adresse indiquée" },
      { label: "Message", value: "Texte" },
      { label: "Autre champ « custom »", value: "42" },
    ]);
    expect(
      approvalDetails(
        { body: "Texte", replyToMessageId: "AAB85" },
        "fr",
        "microsoft-365/create_draft",
      ),
    ).toEqual([
      { label: "Identifiant du message d'origine", value: "AAB85" },
      { label: "Message", value: "Texte" },
    ]);
    expect(
      approvalDetails(
        { to: ["a@atlas.test"], body: "Texte" },
        "fr",
        "messagerie/create_draft",
      )[1],
    ).toEqual({ label: "En copie", value: "Aucune adresse indiquée" });
  });

  test("Outlook choisit les adresses et l'objet de la réponse", () => {
    const ref = "microsoft-365/create_draft";
    expect(
      approvalDetails({ ...args, replyToMessageId: "AB12" }, "fr", ref),
    ).toEqual([
      { label: "Identifiant du message d'origine", value: "AB12" },
      {
        label: "Destinataires proposés (ignorés par Outlook)",
        value: "a@atlas.test, b@atlas.test",
      },
      { label: "Copie proposée (ignorée par Outlook)", value: "c@atlas.test" },
      { label: "Objet proposé (ignoré par Outlook)", value: args.subject },
      { label: "Message", value: args.body },
    ]);
    expect(
      approvalDetails({ ...args, replyToMessageId: null }, "fr", ref),
    ).toEqual(approvalDetails(args, "fr", ref));
    expect(
      approvalDetails(
        { ...args, replyToMessageId: "AB12" },
        "fr",
        "messagerie/create_draft",
      ).find((d) => d.label === "Destinataires"),
    ).toBeTruthy();
  });

  test("ne pas donner une liste de destinataires potentiellement coupée pour complète", () => {
    const details = approvalDetails(
      {
        to: Array.from(
          { length: APPROVAL_CARD_ENTRIES },
          (_, i) => `${i}@atlas.test`,
        ),
        body: "Bonjour",
      },
      "fr",
      "microsoft-365/create_draft",
    );
    expect(details[0]?.value).toContain(
      "Des adresses ou des champs peuvent manquer",
    );
    expect(details.some((d) => d.label === "En copie")).toBe(false);
  });

  test.each([
    "messagerie/create_draft",
    "messagerie/send_mail",
    "microsoft-365/create_draft",
  ])(
    "%s : les champs supplémentaires ne se confondent pas avec les données du courriel",
    (ref) => {
      const extra = {
        destinataires: "lea@atlas.test",
        en_copie: "adrien@atlas.test",
        objet: "autre",
        message: "reliquat",
      };
      const details = approvalDetails({ ...args, ...extra }, "fr", ref);
      expect(details.slice(0, 4)).toEqual(approvalDetails(args, "fr", ref));
      expect(details.slice(4)).toEqual(
        Object.entries(extra).map(([key, value]) => ({
          label: `Autre champ « ${key} »`,
          value,
        })),
      );
      const mixed = approvalDetails(
        { ...args, ...extra, replyToMessageId: "AB12" },
        "fr",
        ref,
      );
      expect(
        mixed.filter(({ label }) => label === "Destinataires"),
      ).toHaveLength(ref === "microsoft-365/create_draft" ? 0 : 1);
      expect(mixed.find((d) => d.value === "AB12")?.label).toBe(
        ref === "microsoft-365/create_draft"
          ? "Identifiant du message d'origine"
          : "Autre champ « replyToMessageId »",
      );
    },
  );

  test("pas de traduction pour le connecteur d'un tiers, un autre outil ou l'anglais", () => {
    for (const [language, ref] of [
      ["fr", "externe/send_mail"],
      ["fr", "messagerie/move_mail"],
      ["fr", "microsoft-365/send_mail"],
      ["en", "messagerie/send_mail"],
    ] as const) {
      expect(approvalDetails(args, language, ref).map((d) => d.label)).toEqual([
        "Body",
        "Subject",
        "Cc",
        "To",
      ]);
    }
  });
});
