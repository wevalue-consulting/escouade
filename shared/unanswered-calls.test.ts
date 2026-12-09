// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import {
  COMPUTER_LOOKS,
  computerActionMayHaveRun,
  MAY_STILL_RUN,
  mayHaveWritten,
  WRITES_OUTSIDE_APPS,
} from "./unanswered-calls";

/**
 * Escouade (#454) : la table des outils hors application qui écrivent, tenue nom par nom.
 *
 * La revue de la PR 467 a relevé qu'on pouvait retirer onze de ses vingt-deux entrées sans faire
 * échouer un seul test, et que trois outils d'objectif y manquaient (`pause_goal`, `resume_goal`,
 * `complete_goal`) : un `complete_goal` resté sans réponse, irréversible, était dit « non exécuté ».
 * La liste ci-dessous est écrite en toutes lettres, pas lue dans la table : une entrée retirée, ou
 * ajoutée sans être écrite ici, fait échouer le test.
 */
const WRITES = [
  // Le harnais de Claude Code.
  "Bash",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "Task",
  "Agent",
  "TaskCreate",
  // Les dossiers du poste.
  "host_write_file",
  "host_run_command",
  // Le relais, la consultation, la question.
  "message_bot",
  "run_subagent",
  "ask_person",
  // La réaction sur le message de la personne (#429).
  "react_to_message",
  // La mémoire.
  "remember_personal_fact",
  "save_observed_memory",
  "forget_personal_memory",
  // Les points de suivi.
  "schedule_follow_up",
  "cancel_follow_up",
  // Les objectifs.
  "create_goal",
  "update_goal",
  "report_goal_progress",
  "run_goal",
  "pause_goal",
  "resume_goal",
  "complete_goal",
  // Le registre, dans un tour sans navigateur.
  "report_refusal",
  // Le bilan proactif.
  "suggest_next_step",
  "clear_next_step",
  "form_memory",
];

/** Ce qui ne fait que lire, ou ne laisse rien derrière soi : « non exécuté ». */
const READS = [
  "host_list_folders",
  "host_list_files",
  "host_read_file",
  "recall_personal_memory",
  "list_follow_ups",
  "list_goals",
  "search_tools",
  "show_app_access",
  "offer_check_in",
  "Read",
  "Grep",
  "Glob",
  "LS",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  "TaskUpdate",
];

describe("Escouade (#454) : les outils hors application qui écrivent", () => {
  test("chaque écriture est « peut-être exécutée », une par une", () => {
    for (const name of WRITES)
      expect([name, mayHaveWritten(name)]).toEqual([name, true]);
  });

  test("la table tient ces écritures, et rien d'autre", () => {
    expect([...WRITES_OUTSIDE_APPS.keys()].sort()).toEqual([...WRITES].sort());
  });

  test("un objectif mis en pause, repris ou terminé est « peut-être exécuté »", () => {
    expect(mayHaveWritten("pause_goal")).toBe(true);
    expect(mayHaveWritten("resume_goal")).toBe(true);
    expect(mayHaveWritten("complete_goal")).toBe(true);
  });

  test("une lecture reste « non exécutée »", () => {
    for (const name of READS)
      expect([name, mayHaveWritten(name)]).toEqual([name, false]);
  });

  test("une action d'ordinateur relève de sa propre règle, pas de la table", () => {
    expect(mayHaveWritten("computer_click")).toBe(false);
    expect(mayHaveWritten("computer_run_command")).toBe(false);
  });
});

/**
 * Escouade (#454) : dans un tour sans navigateur, le serveur exécute les actions d'ordinateur.
 * Arrêté en route, le tour ne rend pas leur réponse : une action qui n'est pas un regard a pu
 * avoir lieu.
 */
describe("Escouade (#454) : une action d'ordinateur sans réponse", () => {
  const ACTIONS = [
    "computer_navigate",
    "computer_click",
    "computer_type",
    "computer_key",
    "computer_scroll",
    "computer_write_file",
    "computer_run_command",
    "computer_request_help",
    "computer_request_secret",
    "computer_request_sign_in",
    // Un outil d'ordinateur ajouté plus tard est une action, tant qu'il n'est pas un regard inscrit.
    "computer_drag",
  ];
  const LOOKS = [
    "computer_snapshot",
    "computer_screenshot",
    "computer_read",
    "computer_list_files",
    "computer_read_file",
  ];

  test("une action a pu avoir lieu", () => {
    for (const name of ACTIONS)
      expect([name, computerActionMayHaveRun(name)]).toEqual([name, true]);
  });

  test("un regard n'a rien changé, et les regards sont ceux-là", () => {
    for (const name of LOOKS)
      expect([name, computerActionMayHaveRun(name)]).toEqual([name, false]);
    expect([...COMPUTER_LOOKS].sort()).toEqual([...LOOKS].sort());
  });

  test("un outil qui n'est pas de l'ordinateur n'en relève pas", () => {
    expect(computerActionMayHaveRun("mcp__agenda__create_event")).toBe(false);
    expect(computerActionMayHaveRun("Bash")).toBe(false);
  });
});

/**
 * Escouade (#516) : les outils dont le travail peut continuer après l'arrêt du tour, écrits en toutes
 * lettres. Chacun y est par une mesure : le relais peut partir même si le tour s'arrête pendant
 * l'appel (`server/tests/agent-handoff-tool.test.ts`), et l'appel qu'un sous-agent avait en cours
 * peut aller à son terme après le tour (`server/tests/subagent.integration.test.ts`). `host_run_command` n'y est pas :
 * le courtier des dossiers du poste n'est pas branché (`server/tests/non-retenu.test.ts`).
 */
describe("Escouade (#516) : un travail qui peut continuer après l'arrêt du tour", () => {
  const STILL_RUNNING = ["message_bot", "run_subagent"];

  test("le relais et le sous-agent, et eux seuls", () => {
    for (const name of STILL_RUNNING)
      expect([name, MAY_STILL_RUN.has(name)]).toEqual([name, true]);
    expect([...MAY_STILL_RUN].sort()).toEqual([...STILL_RUNNING].sort());
  });

  test("ce sont des écritures : sans réponse, ils sont gardés", () => {
    for (const name of STILL_RUNNING)
      expect([name, mayHaveWritten(name)]).toEqual([name, true]);
  });

  test("une commande du poste, une écriture d'application ou une action d'ordinateur n'en sont pas", () => {
    for (const name of [
      "host_run_command",
      "host_write_file",
      "mcp__agenda__create_event",
      "computer_run_command",
      "Bash",
    ])
      expect([name, MAY_STILL_RUN.has(name)]).toEqual([name, false]);
  });
});
