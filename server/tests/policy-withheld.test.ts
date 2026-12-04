// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { createEnterpriseAdminRoutes } from "../src/admin/routes";
import { botSeat } from "../src/computer/computer-key";
import type { ComputerGateway } from "../src/computer/gateway";
import { intentOf } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import type { ActionPolicy } from "../src/computer/policy";
import {
  computerToolsRefusedOutright,
  intentsRefusedBy,
  setActionPolicySource,
  TOOLS_BY_INTENT,
  toolsRefusedOutright,
} from "../src/computer/policy-withheld";

/*
 * #23 : un outil que la politique refuse sans condition n'est pas proposé au modèle. Seule la forme
 * `intent == "…"` (reliée par ||) compte ; toute autre règle peut dépendre du contexte et laisse
 * l'outil proposé, puisque le refus à l'exécution reste la garantie.
 */
const enforce = (...deny: string[]): ActionPolicy => ({
  mode: "enforce",
  deny,
  allow: ["true"],
});

afterEach(() => setActionPolicySource(null));

describe("les règles qui refusent une intention sans condition", () => {
  test('intent == "x", dans un sens ou dans l\'autre, reliées par ||', () => {
    expect(intentsRefusedBy('intent == "run_command"')).toEqual([
      "run_command",
    ]);
    expect(intentsRefusedBy("'run_command' == intent")).toEqual([
      "run_command",
    ]);
    expect(
      intentsRefusedBy('(intent == "run_command") || intent == "write_file"'),
    ).toEqual(["run_command", "write_file"]);
  });

  test("une condition de plus, une négation ou une autre forme : rien", () => {
    for (const rule of [
      'initiator.kind == "routine" && intent == "run_command"',
      'intent == "run_command" && page.host == "example.org"',
      'intent == "run_command" || page.host == "example.org"',
      'intent != "run_command"',
      '!(intent == "run_command")',
      'intent == "run_command" ||',
      "true",
      'contains(intent, "run")',
      'intent == "run_command" == false',
      // Jamais vraie : rien ne doit être retiré à tort. Tue le mutant qui oublierait le séparateur.
      'intent == "run_command" && intent == "read"',
      'intent == "run_command" ? true : false',
      "",
    ])
      expect([rule, intentsRefusedBy(rule)]).toEqual([rule, []]);
  });
});

describe("les outils retirés", () => {
  test("une commande refusée retire computer_run_command, et lui seul", () => {
    expect([
      ...toolsRefusedOutright(enforce('intent == "run_command"')),
    ]).toEqual(["computer_run_command"]);
  });

  test("en essai (dry-run), rien n'est refusé, donc rien n'est retiré", () => {
    expect(
      toolsRefusedOutright({
        ...enforce('intent == "run_command"'),
        mode: "dry-run",
      }).size,
    ).toBe(0);
  });

  test("une règle conditionnelle laisse l'outil proposé", () => {
    expect(
      toolsRefusedOutright(
        enforce('initiator.kind == "routine" && intent == "run_command"'),
      ).size,
    ).toBe(0);
  });

  test("taper et presser une touche ne sont jamais retirés : leur intention dépend de la touche", () => {
    const refused = toolsRefusedOutright(
      enforce('intent == "type" || intent == "activate"'),
    );
    expect(refused.has("computer_type")).toBe(false);
    expect(refused.has("computer_key")).toBe(false);
    expect([...refused]).toEqual(["computer_click"]);
  });

  test("chaque outil retiré ne produit que l'intention qui le retire", () => {
    for (const [intent, tools] of Object.entries(TOOLS_BY_INTENT))
      for (const tool of tools ?? []) {
        expect([tool, intentOf(tool, undefined)]).toEqual([tool, intent]);
        expect([tool, intentOf(tool, "Enter")]).toEqual([tool, intent]);
      }
  });

  test("sans politique connue, rien n'est retiré", () => {
    expect(computerToolsRefusedOutright().size).toBe(0);
  });
});

describe("les outils des tours sans écran", () => {
  const gateway = {} as ComputerGateway;
  const names = () =>
    createHeadlessComputerTools({
      gateway,
      seat: botSeat("bot-1"),
      actor: { id: "p", userId: "p", initiator: { kind: "person" } },
    }).map((tool) => tool.definition.name);

  test("une commande refusée sans condition n'est pas proposée", () => {
    expect(names()).toContain("computer_run_command");
    setActionPolicySource(() => enforce('intent == "run_command"'));
    expect(names()).not.toContain("computer_run_command");
    expect(names()).toContain("computer_write_file");
  });

  test("une règle conditionnelle la laisse proposée", () => {
    setActionPolicySource(() =>
      enforce('initiator.kind == "routine" && intent == "run_command"'),
    );
    expect(names()).toContain("computer_run_command");
  });

  test("la politique est relue à chaque tour : un changement d'administrateur compte", () => {
    let policy = enforce('intent == "run_command"');
    setActionPolicySource(() => policy);
    expect(names()).not.toContain("computer_run_command");
    policy = enforce();
    expect(names()).toContain("computer_run_command");
  });
});

describe("ce que l'app apprend pour ne pas les proposer", () => {
  const routes = createEnterpriseAdminRoutes(async (context, next) => {
    context.set("actor", {
      id: "p",
      email: "p@example.test",
      role: "user",
    } as never);
    await next();
  });
  const me = async () =>
    (await (await routes.request("/me")).json()) as { refusedTools: string[] };

  test("/me liste les outils refusés sans condition, et rien d'autre", async () => {
    expect((await me()).refusedTools).toEqual([]);
    setActionPolicySource(() => enforce('intent == "run_command"'));
    expect((await me()).refusedTools).toEqual(["computer_run_command"]);
  });
});
