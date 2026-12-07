// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

/*
 * #528 (revue de la PR 543) : l'extension dessine l'anneau de focus de l'app, sur les mêmes jetons
 * (`--ring` sur `--card`). À 50 % d'opacité, il tombait à 2,26:1 en clair, sous les 3:1 de WCAG 1.4.11
 * et du RGAA 10.7. Chaque règle `:focus-visible` des feuilles de l'extension pose donc l'anneau à
 * pleine opacité : ni `color-mix(…)`, ni pourcentage sur `--ring`, ni couleur relative avec une
 * opacité (`rgb(from var(--ring) r g b / 50%)`).
 */
const ROOT = join(import.meta.dir, "../src");

test("chaque anneau de focus de l'extension est à pleine opacité", () => {
  const rules = [...new Glob("**/*.{ts,tsx,css}").scanSync(ROOT)].flatMap(
    (file) =>
      [
        ...readFileSync(join(ROOT, file), "utf8").matchAll(
          /([^{}]*:focus-visible[^{}]*)\{([^}]*)\}/g,
        ),
      ].map((match) => ({
        where: `${file} ${(match[1] ?? "").trim()}`,
        body: match[2] ?? "",
      })),
  );
  // La notice et la marque d'enregistrement en ont une chacune : le balayage les voit.
  expect(
    rules.filter((rule) => rule.body.includes("--ring")).length,
  ).toBeGreaterThanOrEqual(2);
  expect(
    rules
      .filter((rule) =>
        // `color-mix(…)`, une opacité après `var(--ring)`, ou la syntaxe de couleur relative
        // (`rgb(from var(--ring) r g b / 50%)`).
        /color-mix\([^)]*var\(--ring\)|var\(--ring\)\s*\/|--ring\)\s*\d+%|from\s+var\(--ring\)[^;)]*\//.test(
          rule.body,
        ),
      )
      .map((rule) => rule.where),
  ).toEqual([]);
});
