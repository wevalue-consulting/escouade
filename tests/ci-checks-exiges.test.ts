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
 * - ni les jobs des contrôles ni les parts de la suite n'ont de condition `if` ;
 * - `tests` attend les parts, tourne même quand l'une a échoué (`always()`), et sa première
 *   étape échoue si elles n'ont pas toutes réussi ;
 * - aucun autre job ne porte l'un de ces deux noms.
 *
 * Escouade (#1371, option (a)) : `contrôles` est découpé en trois jobs parallèles, et le job qui
 * porte le nom exigé les réunit. Il attend ces trois jobs, tourne même quand l'un a échoué
 * (`always()`), et sa première étape échoue sur tout résultat autre que `success`, sur tout
 * événement. Chaque étape des contrôles d'avant est dans un seul de ces jobs. Aucun autre nom de job
 * ne commence par « contrôles », le préfixe auquel `scripts/equipe.ts verifier` reconnaît le check.
 *
 * Escouade (#1371) : la file de fusion joue ce workflow (`merge_group`) et n'attend que ces deux
 * checks. `tests` attend donc tous les autres jobs, et une étape échoue si l'un d'eux n'a pas réussi ;
 * elle n'accepte un job sauté que sur une PR. Ces autres jobs ne sont sautés que sur une PR
 * (décision D13) : leur seule condition est `github.event_name != 'pull_request'`, pour qu'ils
 * tournent dans la file, sur main, la nuit et à la demande.
 */

const CONTROLES = "contrôles (format, lint, types, migrations, chart, build)";

type Step = {
  name?: string;
  run?: string;
  uses?: string;
  if?: string;
  "continue-on-error"?: unknown;
  env?: Record<string, string>;
  "working-directory"?: string;
};
type Job = {
  name?: string;
  if?: string;
  "continue-on-error"?: unknown;
  needs?: string | string[];
  steps?: Step[];
  strategy?: { matrix?: Record<string, unknown> };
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
    const controles = [ci.jobs.checks?.needs].flat();
    const autres = Object.keys(ci.jobs).filter(
      (id) =>
        !["checks", "suite", "tests"].includes(id) && !controles.includes(id),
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

  test("seul `contrôles` a un nom qui commence par « contrôles », le préfixe que lit `equipe.ts`", () => {
    const noms = Object.values(ci.jobs).map((job) => String(job.name));
    expect(noms.filter((nom) => nom.startsWith("contrôles"))).toEqual([
      CONTROLES,
    ]);
  });

  test("ni les jobs des contrôles ni les parts de la suite ne sont sautés par une condition", () => {
    const controles = [ci.jobs.checks?.needs].flat();
    expect(controles.length).toBeGreaterThan(0);
    for (const id of controles) {
      expect(ci.jobs[id as string]).toBeDefined();
      expect({ id, si: ci.jobs[id as string]?.if }).toEqual({
        id,
        si: undefined,
      });
    }
    expect(ci.jobs.suite).toBeDefined();
    expect(ci.jobs.suite?.if).toBeUndefined();
  });

  test("aucun job des contrôles, ni les parts, ni leurs agrégats ne passent un échec sous silence", () => {
    const controles = [ci.jobs.checks?.needs].flat() as string[];
    for (const id of [...controles, "checks", "suite", "tests"]) {
      // Un job qui continue sur erreur rendrait son échec invisible au job qui l'attend.
      expect({ id, continue: ci.jobs[id]?.["continue-on-error"] }).toEqual({
        id,
        continue: undefined,
      });
    }
    // Dans les jobs des contrôles, aucune étape n'est sautée ni n'échoue sans faire échouer le job.
    for (const id of controles)
      for (const etape of ci.jobs[id]?.steps ?? [])
        expect({
          id,
          etape: etape.name ?? etape.run ?? etape.uses,
          si: etape.if,
          continue: etape["continue-on-error"],
        }).toEqual({
          id,
          etape: etape.name ?? etape.run ?? etape.uses,
          si: undefined,
          continue: undefined,
        });
  });

  test("`contrôles` réunit ses jobs, tourne toujours, et échoue sur tout résultat autre que `success` (#1371)", () => {
    const checks = ci.jobs.checks;
    expect(checks?.if).toBe("always()");
    const controles = [checks?.needs].flat();
    // Il n'attend que ses jobs : ni la suite, ni `tests`, ni un job sauté sur une PR.
    expect(controles).not.toContain("suite");
    expect(controles).not.toContain("tests");
    const premiere = checks?.steps?.[0];
    expect(premiere?.env?.JOBS?.replace(/\s/g, "")).toBe(
      "$" + "{{toJSON(needs)}}",
    );
    expect(premiere?.run).toContain('select(.value.result != "success")');
    // Aucune exemption : un job sauté fait échouer, sur une PR comme ailleurs.
    expect(premiere?.run).not.toContain("skipped");
    expect(premiere?.run).not.toContain("event_name");
    expect(premiere?.run).toContain("exit 1");
    // Il ne fait rien d'autre : pas de checkout, pas d'installation, pas de commande à lui.
    expect(checks?.steps).toHaveLength(1);
  });

  test("chaque étape des contrôles d'avant #1371 est dans un seul de leurs jobs", () => {
    const controles = [ci.jobs.checks?.needs].flat() as string[];
    const etapes = controles.flatMap((id) =>
      (ci.jobs[id]?.steps ?? [])
        .filter((e) => e.run !== undefined && !/\bbun install\b/.test(e.run))
        .map((e) => ({
          id,
          commande: `${e["working-directory"] ?? "."} : ${(e.run ?? "").trim().split("\n")[0]}`,
          env: e.env,
        })),
    );
    const attendues = [
      ". : bun run format:check",
      ". : bun run lint",
      ". : bun run typecheck",
      ". : bun run typecheck:tests",
      "agent-computer : bun run typecheck",
      "supervisor : bun run typecheck",
      "docker/judilibre : bun run typecheck",
      "server : bunx drizzle-kit check --config=drizzle.config.ts",
      "server : set -euo pipefail",
      ". : bun run build",
    ];
    expect(etapes.map((e) => e.commande).sort()).toEqual(attendues.sort());
    // La sonde de dérive du schéma garde sa commande, et les types des tests leur tas.
    const sonde = controles.flatMap((id) => ci.jobs[id]?.steps ?? []);
    expect(
      sonde.some((e) =>
        e.run?.includes(
          "bunx drizzle-kit generate --config=drizzle.config.ts --name=ci_drift_probe",
        ),
      ),
    ).toBe(true);
    expect(
      etapes.find((e) => e.commande === ". : bun run typecheck:tests")?.env
        ?.NODE_OPTIONS,
    ).toBe("--max-old-space-size=4096");
    // Les trois déployables sont installés avant leurs types, dans le même job.
    for (const dossier of [
      "agent-computer",
      "supervisor",
      "docker/judilibre",
    ]) {
      const job = controles.find((id) =>
        ci.jobs[id]?.steps?.some(
          (e) =>
            e["working-directory"] === dossier && e.run === "bun run typecheck",
        ),
      );
      const steps = ci.jobs[job as string]?.steps ?? [];
      const installe = steps.findIndex(
        (e) =>
          e["working-directory"] === dossier &&
          e.run === "bun install --frozen-lockfile",
      );
      const types = steps.findIndex(
        (e) =>
          e["working-directory"] === dossier && e.run === "bun run typecheck",
      );
      expect({ dossier, avant: installe >= 0 && installe < types }).toEqual({
        dossier,
        avant: true,
      });
    }
  });

  test("plus de parts sur une PR qu'ailleurs, numérotées de 1 au compte (#1371)", () => {
    const part = String(ci.jobs.suite?.strategy?.matrix?.part);
    const listes = [...part.matchAll(/'(\[[\d,]+\])'/g)].map(
      (m) => JSON.parse(m[1] as string) as number[],
    );
    expect(part.replace(/\s/g, "")).toStartWith(
      "$" + "{{fromJSON(github.event_name=='pull_request'&&'[",
    );
    expect(listes).toHaveLength(2);
    const [pr, ailleurs] = listes as [number[], number[]];
    expect(pr.length).toBeGreaterThan(ailleurs.length);
    for (const liste of listes)
      expect(liste).toEqual(liste.map((_, i) => i + 1));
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
