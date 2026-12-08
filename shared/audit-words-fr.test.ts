// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { AUDIT_EFFECT_WORDS, AUDIT_INTENT_WORDS } from "./audit-filters";
import {
  AUDIT_ACTION_WORDS,
  AUDIT_CHANGE_WORDS,
  AUDIT_EVENT_WORDS,
  AUDIT_TYPE_WORDS,
  appToolsWords,
  auditActionWords,
  auditChangeWords,
  auditEventWords,
  auditRoutingReasonWords,
  auditRowActionWords,
  auditTypeWords,
  DATA_FUNCTION_WORDS,
  dataWords,
  ROUTING_REASONS,
} from "./audit-words";
import {
  AUDIT_ACTION_WORDS_FR,
  AUDIT_CHANGE_WORDS_FR,
  AUDIT_EFFECT_WORDS_FR,
  AUDIT_EVENT_WORDS_FR,
  AUDIT_INTENT_WORDS_FR,
  AUDIT_TYPE_WORDS_FR,
  DATA_FUNCTION_WORDS_FR,
  ROUTING_REASON_WORDS_FR,
} from "./audit-words-fr";

/**
 * Escouade (#189) : chaque mot du registre d'audit se lit en français dans l'interface. Une clé
 * ajoutée à une table anglaise de `audit-words.ts` sans sa traduction resterait en anglais dans la
 * colonne Action, comme « Save a file » le faisait : ce test le refuse, comme une traduction vide
 * ou une clé française qui ne traduit plus rien.
 */

const TABLES: [string, Record<string, string>, Record<string, string>][] = [
  ["AUDIT_INTENT_WORDS", AUDIT_INTENT_WORDS, AUDIT_INTENT_WORDS_FR],
  ["AUDIT_EFFECT_WORDS", AUDIT_EFFECT_WORDS, AUDIT_EFFECT_WORDS_FR],
  ["AUDIT_ACTION_WORDS", AUDIT_ACTION_WORDS, AUDIT_ACTION_WORDS_FR],
  ["AUDIT_EVENT_WORDS", AUDIT_EVENT_WORDS, AUDIT_EVENT_WORDS_FR],
  ["AUDIT_CHANGE_WORDS", AUDIT_CHANGE_WORDS, AUDIT_CHANGE_WORDS_FR],
  ["DATA_FUNCTION_WORDS", DATA_FUNCTION_WORDS, DATA_FUNCTION_WORDS_FR],
  ["AUDIT_TYPE_WORDS", AUDIT_TYPE_WORDS, AUDIT_TYPE_WORDS_FR],
  [
    "ROUTING_REASONS",
    Object.fromEntries(ROUTING_REASONS.map((reason) => [reason, reason])),
    ROUTING_REASON_WORDS_FR,
  ],
];

/**
 * Ce que le glossaire écarte (`docs/souverainete/glossaire-interface.md`) : « Bot », « admin »,
 * « plugin », « connecteur », « e-mail », « approbation », « Réglages », « utilisateur », le nom de
 * l'amont, et l'apostrophe courbe.
 */
const ECARTES =
  /\bBots?\b|\badmin\b|plugin|connecteur|e-mail|approbation|Réglages|utilisateur|OpenBot|’/i;

describe("les mots du registre en français", () => {
  test("chaque clé anglaise a sa traduction, non vide, et aucune autre", () => {
    for (const [name, english, french] of TABLES) {
      const missing = Object.keys(english).filter(
        (key) => !Object.hasOwn(french, key),
      );
      expect({ name, missing }).toEqual({ name, missing: [] });
      const stale = Object.keys(french).filter(
        (key) => !Object.hasOwn(english, key),
      );
      expect({ name, stale }).toEqual({ name, stale: [] });
      const empty = Object.entries(french)
        .filter(([, words]) => words.trim() === "")
        .map(([key]) => key);
      expect({ name, empty }).toEqual({ name, empty: [] });
    }
  });

  test("un type ancien garde son code exact en français et ses mots historiques en anglais", () => {
    const code = "agent.Legacy_Action.v1";
    for (const nommer of [auditEventWords, auditTypeWords]) {
      expect(nommer(code, "fr")).toBe(
        "Autre action (type enregistré : agent.Legacy_Action.v1)",
      );
      expect(nommer(code, "en")).toBe("Bot legacy action v1");
      expect(nommer(code)).toBe("Bot legacy action v1");
    }
  });

  test("Activité dit « Autre action » d'un type ancien, sans son code interne", () => {
    const code = "agent.Legacy_Action.v1";
    expect(auditEventWords(code, "fr", false)).toBe("Autre action");
    expect(auditEventWords(code, "en", false)).toBe("Bot legacy action v1");
    // Un type connu se dit de même dans les deux éditions.
    expect(auditEventWords("channel.routed", "fr", false)).toBe(
      "Choisir un collègue IA pour un message",
    );
  });

  test("une action sans mots sur une ligne d'un type ancien se lit en français par ce type", () => {
    const code = "agent.Legacy_Action.v1";
    expect(auditRowActionWords("legacy_save_file", code, "fr")).toBe(undefined);
    // L'outil d'une application garde son nom, une action connue ses mots.
    expect(auditRowActionWords("gmail/send_email", code, "fr")).toBe(
      "Send email",
    );
    expect(auditRowActionWords("gmail/*", code, "fr")).toBe("Utiliser Gmail");
    expect(auditRowActionWords("computer_write_file", code, "fr")).toBe(
      "Enregistrer un fichier",
    );
    // L'anglais garde ses mots historiques.
    expect(auditRowActionWords("legacy_save_file", code, "en")).toBe(
      "Legacy save file",
    );
    expect(auditRowActionWords("legacy_save_file", code)).toBe(
      "Legacy save file",
    );
  });

  test("le français suit le glossaire", () => {
    for (const [name, , french] of TABLES)
      for (const [key, words] of Object.entries(french))
        expect({ name, key, ecarte: ECARTES.test(words) }).toEqual({
          name,
          key,
          ecarte: false,
        });
  });

  test("les libellés fixés par l'issue, à l'infinitif comme la colonne des maquettes", () => {
    expect(auditActionWords("computer_navigate", "fr")).toBe("Ouvrir une page");
    expect(auditActionWords("computer_write_file", "fr")).toBe(
      "Enregistrer un fichier",
    );
    expect(auditEventWords("bot.team_lead_marked", "fr")).toBe(
      "Faire d'un collègue IA un chef d'équipe",
    );
    // Les deux textes relevés dans le commentaire du 7 décembre.
    expect(auditEventWords("channel.routed", "fr")).toBe(
      "Choisir un collègue IA pour un message",
    );
    expect(auditRoutingReasonWords("named by the person asking", "fr")).toBe(
      "Nommé par la personne qui demande",
    );
    // Les filtres par type.
    expect(auditTypeWords("computer.action_allowed", "fr")).toBe(
      "Actions de l'ordinateur, autorisées",
    );
    expect(auditTypeWords("mcp.call_succeeded", "fr")).toBe(
      "Appels d'application, réussis",
    );
    expect(auditTypeWords("mcp.call_rejected", "fr")).toBe(
      "Appels d'application, bloqués",
    );
    expect(auditTypeWords("mcp.call_failed", "fr")).toBe(
      "Appels d'application, en échec",
    );
    // Un type sans mots de filtre à lui prend ceux de sa ligne.
    expect(auditTypeWords("bot.created", "fr")).toBe("Créer un collègue IA");
  });

  test("ce qu'une ligne a donné ou lu se dit en français, l'action d'une application garde son nom", () => {
    expect(
      auditChangeWords({ change: "plugin_granted", kind: "skill" }, "fr"),
    ).toBe("Donner une compétence à un collègue IA");
    expect(
      auditChangeWords(
        { change: "plugin_granted", refs: ["gmail/a", "gmail/b"] },
        "fr",
      ),
    ).toBe("Donner des outils à un collègue IA");
    expect(auditChangeWords({ change: "plugin_revoked" }, "fr")).toBe(
      "Retirer un outil à un collègue IA",
    );
    expect(auditChangeWords({ change: "mcp_server_added" }, "fr")).toBe(
      "Activer une application",
    );
    expect(auditChangeWords({ change: "something_else" }, "fr")).toBe(
      undefined,
    );
    expect(dataWords(["botActivity", "recentRefusals"], "fr")).toBe(
      "l'activité de vos collègues IA et ce qui a été refusé",
    );
    expect(auditActionWords("gmail/*", "fr")).toBe("Utiliser Gmail");
    expect(auditActionWords("parallel/web_search", "fr")).toBe(
      "Rechercher sur le web",
    );
    expect(appToolsWords(["gmail/send_email"], "fr")).toBe(
      "Send email sur Gmail",
    );
    expect(
      appToolsWords(
        ["gmail/send_email", "gmail/list_messages", "gmail/a", "gmail/b"],
        "fr",
      ),
    ).toBe("Send email, list messages et 2 autres sur Gmail");
    // Une raison qu'il ne connaît pas se lit telle qu'enregistrée.
    expect(auditRoutingReasonWords("something new", "fr")).toBe(
      "something new",
    );
  });

  test("l'anglais ne change pas, mot pour mot, et reste la langue par défaut", () => {
    expect(auditActionWords("computer_write_file")).toBe("Save a file");
    expect(auditEventWords("bot.team_lead_marked")).toBe(
      "Make a Bot a team lead",
    );
    expect(auditEventWords("channel.routed", "en")).toBe(
      "Choose a Bot for a message",
    );
    expect(auditTypeWords("computer.action_allowed")).toBe(
      "Computer actions, allowed",
    );
    expect(auditChangeWords({ change: "plugin_granted", kind: "bot" })).toBe(
      "Let a Bot ask another Bot",
    );
    expect(auditChangeWords({ change: "plugin_revoked", kind: "skill" })).toBe(
      "Take a skill from a Bot",
    );
    expect(dataWords(["botActivity", "recentRefusals"])).toBe(
      "your Bots' activity and what was refused",
    );
    expect(auditActionWords("gmail/*")).toBe("Use Gmail");
    expect(
      appToolsWords([
        "gmail/send_email",
        "gmail/list_messages",
        "gmail/a",
        "gmail/b",
      ]),
    ).toBe("Send email, list messages and 2 more on Gmail");
    for (const reason of ROUTING_REASONS)
      expect(auditRoutingReasonWords(reason)).toBe(reason);
  });
});
