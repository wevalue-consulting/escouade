// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { RESEARCH_ROLE_LABELS } from "./research";
import {
  ownToolAttempt,
  ownToolLabel,
  ownToolPhrases,
  readToolName,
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
