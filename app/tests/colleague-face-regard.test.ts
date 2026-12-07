// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * Escouade (#539, direction « Regard ») : ce que les styles des têtes promettent, lu dans
 * `theme.css`.
 *
 * - Au repos, rien ne bouge.
 * - Tout mouvement attend `prefers-reduced-motion: no-preference`.
 * - Dans la barre latérale, une animation longue s'arrête d'elle-même (WCAG 2.2.2).
 * - Seules la transformation et l'opacité bougent, sur le compositeur.
 * - Les teintes sont des jetons.
 */

const css = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");

type Rule = { at: string[]; selector: string; body: string };

/** Les règles de la feuille, chacune avec les blocs `@` qui l'entourent. */
function rules(text: string): Rule[] {
  const source = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: Rule[] = [];
  const stack: string[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "{") {
      const prelude = (
        source.slice(start, index).split(";").at(-1) ?? ""
      ).trim();
      const close = source.indexOf("}", index);
      const next = source.indexOf("{", index + 1);
      if (!prelude.startsWith("@") && (next === -1 || close < next)) {
        found.push({
          at: [...stack],
          selector: prelude,
          body: source.slice(index + 1, close),
        });
        index = close;
      } else {
        stack.push(prelude);
      }
      start = index + 1;
    } else if (char === "}") {
      stack.pop();
      start = index + 1;
    }
  }
  return found;
}

const faceRules = rules(css).filter(
  (rule) =>
    /\.colleague-(face|marker)/.test(rule.selector) &&
    !rule.at.some((at) => at.startsWith("@keyframes")),
);
const animated = faceRules.filter((rule) => /\banimation\s*:/.test(rule.body));
const MOTION = "@media (prefers-reduced-motion: no-preference)";

test("les règles des têtes se lisent", () => {
  expect(faceRules.length).toBeGreaterThan(10);
  expect(animated.length).toBeGreaterThan(5);
});

test("tout mouvement des têtes attend prefers-reduced-motion: no-preference", () => {
  const moving = faceRules.filter((rule) =>
    /\b(animation|transition)\s*:/.test(rule.body),
  );
  // Des règles qui bougent, sans quoi la suite ne prouverait rien.
  expect(moving.length).toBeGreaterThan(5);
  expect(
    moving
      .filter((rule) => rule.at.join("|") !== MOTION)
      .map((rule) => ({ selector: rule.selector, at: rule.at })),
  ).toEqual([]);
});

test("les poses des yeux restent sous mouvement réduit : l'état se lit sans animation", () => {
  const poses = faceRules.filter((rule) =>
    /^\s*(translate|scale|opacity)\s*:/m.test(rule.body),
  );
  for (const state of ["thinking", "working", "waiting", "done"]) {
    const pose = poses.find((rule) =>
      rule.selector.includes(`.colleague-face.${state}`),
    );
    expect(pose?.at).toEqual([]);
  }
});

test("au repos, rien ne bouge : aucune animation hors d'un état, sauf le clin d'œil au survol", () => {
  for (const rule of animated) {
    const state = /\.(thinking|working|waiting|done)\b/.test(rule.selector);
    const hover = rule.selector.includes(":hover");
    const marker = /\.(badge|marker-working)\b/.test(rule.selector);
    expect({ selector: rule.selector, ok: state || hover || marker }).toEqual({
      selector: rule.selector,
      ok: true,
    });
  }
  expect(css).not.toMatch(/\.colleague-face\.idle/);
});

test("aucune animation de tête n'est infinie en dur : la barre latérale l'arrête après quatre cycles", () => {
  for (const rule of animated) {
    expect({
      selector: rule.selector,
      infinite: /\binfinite\b/.test(rule.body),
    }).toEqual({ selector: rule.selector, infinite: false });
  }
  const loops = (selector: string) =>
    faceRules
      .find((rule) =>
        rule.selector
          .split(",")
          .map((head) => head.trim())
          .includes(selector),
      )
      ?.body.match(/--colleague-loops\s*:\s*([^;]+);/)?.[1]
      ?.trim();
  expect(loops(".colleague-face")).toBe("infinite");
  expect(loops(".colleague-face.small")).toBe("4");
  expect(loops(".colleague-marker")).toBe("4");
});

test("les images clés des têtes ne bougent que la transformation et l'opacité", () => {
  const names = new Set(
    animated.flatMap((rule) =>
      [...rule.body.matchAll(/animation\s*:\s*([\w-]+)/g)].map(
        (match) => match[1],
      ),
    ),
  );
  expect(names.size).toBeGreaterThan(5);
  for (const name of names) {
    const frames = css.match(
      new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`),
    )?.[1];
    if (!frames) throw new Error(`pas d'images clés pour ${name}`);
    const properties = new Set(
      [...frames.matchAll(/([\w-]+)\s*:/g)].map((match) => match[1]),
    );
    for (const property of properties) {
      expect(["transform", "opacity"]).toContain(property);
    }
  }
});

test("les huit teintes et leurs accents sont des jetons de la tête", () => {
  const face = faceRules.find((rule) => rule.selector === ".colleague-face");
  for (let hue = 1; hue <= 8; hue++) {
    expect(face?.body).toMatch(
      new RegExp(`--colleague-${hue}:\\s*#[0-9a-f]{6};`, "i"),
    );
    expect(face?.body).toMatch(
      new RegExp(`--colleague-${hue}-accent:\\s*#[0-9a-f]{6};`, "i"),
    );
  }
});
