// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { RESEARCH_ROLE_LABELS } from "./research";
import {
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
