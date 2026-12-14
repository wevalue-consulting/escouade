// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * Le ruleset de `main` exige deux checks par leur nom : `contrôles (format, lint, types,
 * migrations, chart, build)` et `tests`. Pour lui, un check sauté vaut un check réussi. Ce
 * fichier tient, dans `.github/workflows/ci.yml`, ce qui empêche ces deux checks de passer
 * sans avoir tourné :
 * - toute PR lance le workflow, quels que soient ses fichiers : pas de filtre de chemins ;
 * - ni `contrôles` ni les parts de la suite n'ont de condition `if` ;
 * - `tests` attend les parts, tourne même quand l'une a échoué (`always()`), et sa première
 *   étape échoue si elles n'ont pas toutes réussi ;
 * - aucun autre job ne porte l'un de ces deux noms.
 *
 * Escouade (#1371) : la file de fusion joue ce workflow (`merge_group`) et n'attend que ces deux
 * checks. `tests` attend donc tous les autres jobs, et une étape échoue si l'un d'eux n'a pas réussi ;
 * elle n'accepte un job sauté que sur une PR. Ces autres jobs ne sont sautés que sur une PR
 * (décision D13) : leur seule condition est `github.event_name != 'pull_request'`, pour qu'ils
 * tournent dans la file, sur main, la nuit et à la demande.
 */

const CONTROLES = "contrôles (format, lint, types, migrations, chart, build)";

type Step = { run?: string; env?: Record<string, string> };
type Job = {
  name?: string;
  if?: string;
  needs?: string | string[];
  steps?: Step[];
};
type Workflow = { on?: Record<string, unknown>; jobs: Record<string, Job> };

const ci = Bun.YAML.parse(
  readFileSync(join(import.meta.dir, "..", ".github/workflows/ci.yml"), "utf8"),
) as Workflow;

describe("ci.yml produit les checks qu'exige le ruleset de main", () => {
  test("toute PR lance le workflow, sans filtre de chemins ni de branches", () => {
    const pr = (ci.on?.pull_request ?? {}) as Record<string, unknown>;
    expect(ci.on).toHaveProperty("pull_request");
    expect(
      Object.keys(pr).filter(
        (cle) => cle.startsWith("paths") || cle.startsWith("branches"),
      ),
    ).toEqual([]);
    expect(pr.types).toEqual(
      expect.arrayContaining(["opened", "synchronize", "reopened"]),
    );
  });

  test("la file de fusion lance le workflow, sans filtre", () => {
    const file = (ci.on?.merge_group ?? {}) as Record<string, unknown>;
    expect(ci.on).toHaveProperty("merge_group");
    expect(
      Object.keys(file).filter(
        (cle) => cle.startsWith("paths") || cle.startsWith("branches"),
      ),
    ).toEqual([]);
    expect(file.types).toEqual(["checks_requested"]);
  });

  test("`tests` attend tous les autres jobs, et échoue si l'un n'a pas réussi", () => {
    const tests = ci.jobs.tests;
    const autres = Object.keys(ci.jobs).filter(
      (id) => id !== "tests" && id !== "checks",
    );
    expect([tests?.needs].flat().sort()).toEqual(autres.sort());
    const etape = tests?.steps?.find((e) => e.env?.JOBS !== undefined);
    expect(etape?.env?.JOBS?.replace(/\s/g, "")).toBe(
      "$" + "{{toJSON(needs)}}",
    );
    expect(etape?.env?.EVENEMENT?.replace(/\s/g, "")).toBe(
      "$" + "{{github.event_name}}",
    );
    // Un job sauté ne passe que sur une PR ; tout autre résultat que `success` fait échouer.
    expect(etape?.run).toContain('select(.value.result != "success")');
    expect(etape?.run).toContain(
      'select(.value.result != "skipped" or $evenement != "pull_request")',
    );
    expect(etape?.run).toContain("exit 1");
  });

  test("les autres jobs ne sont sautés que sur une PR, et tournent partout ailleurs", () => {
    const autres = Object.keys(ci.jobs).filter(
      (id) => !["checks", "suite", "tests"].includes(id),
    );
    expect(autres.length).toBeGreaterThan(0);
    for (const id of autres) {
      expect({
        id,
        si: String(ci.jobs[id]?.if).replace(/\s/g, ""),
      }).toEqual({ id, si: "github.event_name!='pull_request'" });
    }
  });

  test("chacun des deux noms exigés est porté par un seul job", () => {
    const noms = Object.values(ci.jobs).map((job) => job.name);
    expect(noms.filter((nom) => nom === CONTROLES)).toHaveLength(1);
    expect(noms.filter((nom) => nom === "tests")).toHaveLength(1);
    expect(ci.jobs.checks?.name).toBe(CONTROLES);
    expect(ci.jobs.tests?.name).toBe("tests");
  });

  test("ni `contrôles` ni les parts de la suite ne sont sautés par une condition", () => {
    expect(ci.jobs.checks).toBeDefined();
    expect(ci.jobs.suite).toBeDefined();
    expect(ci.jobs.checks?.if).toBeUndefined();
    expect(ci.jobs.suite?.if).toBeUndefined();
  });

  test("`tests` attend les parts, tourne toujours, et échoue si une part n'a pas réussi", () => {
    const tests = ci.jobs.tests;
    expect(tests?.if).toBe("always()");
    expect([tests?.needs].flat()).toContain("suite");
    const premiere = tests?.steps?.[0];
    expect(premiere?.env?.PARTS).toContain("needs.suite.result");
    expect(premiere?.run).toContain('[ "$PARTS" != success ]');
    expect(premiere?.run).toContain("exit 1");
  });
});
