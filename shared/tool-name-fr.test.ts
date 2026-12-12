// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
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
    expect(approvalPhrase(drive)).toBe("upload file on Lasuite Drive");
    const args = { filename: "note.txt", content: "Texte" };
    const original = [
      { label: "Filename", value: "note.txt" },
      { label: "Content", value: "Texte" },
    ];
    expect(approvalDetails(args, "en", drive.toolRef)).toEqual(original);
    expect(approvalDetails(args, "fr", "autre/upload_file")).toEqual(original);
  });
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
