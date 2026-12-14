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
 * - Hors de l'en-tête de la conversation ouverte, toute animation s'arrête au bout de 5 s au plus
 *   (WCAG 2.2.2).
 * - Chaque état a son mouvement propre.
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

/** Une durée CSS, en millisecondes. */
function ms(value: string): number {
  const match = value.match(/^(\d*\.?\d+)(ms|s)$/);
  if (!match) throw new Error(`pas une durée : ${value}`);
  return Number(match[1]) * (match[2] === "s" ? 1000 : 1);
}

/** Les têtes d'un sélecteur, sans les espaces autour. */
const heads = (selector: string) =>
  selector.split(/,(?![^(]*\))/).map((head) => head.trim());

/** Les propriétés personnalisées de la règle dont le sélecteur est exactement celui-ci. */
function custom(selector: string): Map<string, string> {
  const rule = faceRules.find(
    (candidate) =>
      heads(candidate.selector).join(", ") === heads(selector).join(", "),
  );
  if (!rule) throw new Error(`pas de règle ${selector}`);
  return new Map(
    [...rule.body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((match) => [
      match[1] ?? "",
      (match[2] ?? "").trim(),
    ]),
  );
}

const BOUNDED = ".colleague-face, .colleague-marker";
const LIVE = "[data-colleague-live] :is(.colleague-face, .colleague-marker)";

test("hors de l'en-tête de la conversation ouverte, toute animation de tête s'arrête au bout de 5 s au plus (WCAG 2.2.2)", () => {
  const bounded = custom(BOUNDED);
  const live = custom(LIVE);
  const delays = faceRules.filter((rule) =>
    /\banimation-delay\s*:/.test(rule.body),
  );
  const measured: { selector: string; name: string; total: number }[] = [];
  for (const rule of animated) {
    for (const [, value = ""] of rule.body.matchAll(
      /\banimation\s*:\s*([^;]+);/g,
    )) {
      const tokens = value.trim().split(/\s+/);
      const [duration = "0s", delay = "0s"] = tokens.filter((token) =>
        /^\d*\.?\d+m?s$/.test(token),
      );
      // Le retard posé à part, comme celui du deuxième et du troisième point du marqueur.
      const later = Math.max(
        ms(delay),
        ...delays
          .filter((other) =>
            heads(other.selector).some((head) =>
              heads(rule.selector).some((own) => head.startsWith(`${own}:`)),
            ),
          )
          .map((other) =>
            ms(
              other.body.match(/animation-delay\s*:\s*([^;]+);/)?.[1]?.trim() ??
                "0s",
            ),
          ),
      );
      const counted = tokens.find(
        (token) => /^\d*\.?\d+$/.test(token) || /^var\(/.test(token),
      );
      let loops = 1;
      if (counted?.startsWith("var(")) {
        const name = counted.match(/^var\((--[\w-]+)\)$/)?.[1] ?? "";
        // Ailleurs, un nombre fini ; dans l'en-tête de la conversation ouverte, sans fin.
        expect({ name, live: live.get(name) }).toEqual({
          name,
          live: "infinite",
        });
        loops = Number(bounded.get(name));
      } else if (counted !== undefined) {
        loops = Number(counted);
      }
      expect(tokens).not.toContain("infinite");
      measured.push({
        selector: rule.selector,
        name: tokens[0] ?? "",
        total: later + ms(duration) * loops,
      });
    }
  }
  // Les neuf animations des têtes et des marqueurs, sans quoi la mesure ne prouverait rien.
  expect(new Set(measured.map((animation) => animation.name)).size).toBe(9);
  for (const animation of measured) {
    expect({ ...animation, ok: animation.total <= 5000 }).toEqual({
      ...animation,
      ok: true,
    });
  }
  // L'en-tête ne fait que lever la limite : il ne donne aucun autre nombre.
  expect([...live.values()].every((value) => value === "infinite")).toBe(true);
  expect([...live.keys()].sort()).toEqual([...bounded.keys()].sort());
});

test("les allers-retours s'arrêtent sur la pose : un nombre pair de cycles", () => {
  const bounded = custom(BOUNDED);
  const alternating = animated.flatMap((rule) =>
    [...rule.body.matchAll(/\banimation\s*:\s*([^;]+);/g)]
      .map((match) => match[1] ?? "")
      .filter((value) => /\balternate\b/.test(value))
      .map((value) => value.match(/var\((--[\w-]+)\)/)?.[1] ?? value),
  );
  expect(alternating.length).toBe(2);
  for (const name of alternating) {
    expect({ name, even: Number(bounded.get(name)) % 2 === 0 }).toEqual({
      name,
      even: true,
    });
  }
});

/** Les animations d'un état, sous `no-preference`, sur ces parties de la tête ou du marqueur. */
function moves(state: string, part: string): string[] {
  return animated
    .filter(
      (rule) =>
        rule.at.join("|") === MOTION &&
        heads(rule.selector).some((head) =>
          new RegExp(`^\\.colleague-(face|marker)\\.${state} ${part}$`).test(
            head,
          ),
        ),
    )
    .flatMap((rule) =>
      [...rule.body.matchAll(/\banimation\s*:\s*([\w-]+)/g)].map(
        (match) => match[1] ?? "",
      ),
    )
    .sort();
}

test("chaque état a son mouvement propre, sur la tête elle-même", () => {
  const head = "\\.cf-(figure|eyes)";
  // Réfléchit : son corps respire, ses yeux se promènent.
  expect(moves("thinking", head)).toEqual([
    "colleague-breathe",
    "colleague-ponder",
  ]);
  // Travaille : son corps bat la mesure, ses yeux balaient.
  expect(moves("working", head)).toEqual(["colleague-bob", "colleague-scan"]);
  // Attend : il sautille.
  expect(moves("waiting", head)).toEqual(["colleague-hop"]);
  // A fini : il rebondit une fois.
  expect(moves("done", head)).toEqual(["colleague-boing"]);
  // Le « ! » du marqueur « attend » bat.
  expect(moves("waiting", "\\.badge")).toEqual(["colleague-pulse"]);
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

/*
 * Escouade (#851) : les lunettes de Dr Éclosion suivent son regard, comme une tête qui tourne. Elles
 * prennent la pose et le mouvement de ses yeux, sous les mêmes conditions, mais ne clignent pas et ne
 * disparaissent pas quand ses yeux sourient. Sa mèche est dans le corps : aucune règle à elle.
 */
test("les lunettes de Dr Éclosion prennent la pose et le mouvement de ses yeux, sans cligner", () => {
  const poses = (part: string) =>
    faceRules
      .filter((rule) => /^\s*translate\s*:/m.test(rule.body))
      .flatMap((rule) =>
        heads(rule.selector)
          .filter((head) => head.endsWith(` ${part}`))
          .map((head) => ({
            on: head.slice(0, -part.length).trim(),
            translate: rule.body.match(/translate\s*:\s*([^;]+);/)?.[1],
            at: rule.at,
          })),
      );
  // Au repos, réfléchit, au travail : trois poses, les mêmes pour les yeux et les lunettes.
  expect(poses(".cf-glasses").length).toBe(3);
  expect(poses(".cf-glasses")).toEqual(poses(".cf-eyes"));
  for (const state of ["thinking", "working", "waiting", "done"]) {
    expect(moves(state, "\\.cf-glasses")).toEqual(moves(state, "\\.cf-eyes"));
  }
  expect(moves("thinking", "\\.cf-glasses")).toEqual(["colleague-ponder"]);
  expect(moves("working", "\\.cf-glasses")).toEqual(["colleague-scan"]);
  // Ni clin d'œil, ni effacement : aucune règle des lunettes ne touche l'échelle ni l'opacité.
  const glasses = faceRules.filter((rule) =>
    rule.selector.includes(".cf-glasses"),
  );
  expect(glasses.length).toBeGreaterThan(3);
  for (const rule of glasses) {
    expect({ selector: rule.selector, body: rule.body }).not.toEqual({
      selector: rule.selector,
      body: expect.stringMatching(/\b(scale|opacity)\b|colleague-blink/),
    });
  }
  expect(css).not.toMatch(/\.cf-hair/);
});
