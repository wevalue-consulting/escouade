// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Glob } from "bun";

/*
 * #528 : l'anneau de focus se voit, à 3:1 au moins sur la surface où il est dessiné, en clair et en
 * sombre (WCAG 2.2, 1.4.11 contraste non textuel ; RGAA 10.7). À 50 % d'opacité, `--ring` tombait à
 * 2,2:1 sur blanc et à 2,7:1 sur une carte sombre : l'anneau est donc dessiné à pleine opacité.
 *
 * La lecture des jetons reprend celle de `design-tokens.test.ts`, qui n'exporte rien.
 */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

/** Les propriétés déclarées dans un bloc dont la liste de sélecteurs comprend `selector`. */
function declared(css: string, selector: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map<string, string>();
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const prelude = block[1].split(";").at(-1) ?? "";
    const heads = prelude.split(",").map((head) => head.trim());
    if (!heads.includes(selector)) continue;
    for (const token of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      tokens.set(token[1], token[2].trim());
    }
  }
  return tokens;
}

/** Une couleur `#rrggbb` d'un thème ; un jeton absent ou d'une autre forme fait échouer le test. */
function hex(tokens: Map<string, string>, token: string) {
  const value = tokens.get(token) ?? "";
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${token}: ${value}`);
  return value;
}

/** Luminance relative, WCAG 2.2. */
function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const c = Number.parseInt(color.slice(index, index + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function ratio(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

/*
 * Les sources de l'app (`.ts`, `.tsx`, `.css`), lues une fois. Un délai plus long que les 5 s par
 * défaut, comme dans `design-tokens.test.ts` : sous Windows et sous charge, la lecture les dépasse.
 */
let sourceCache: [file: string, text: string][] | undefined;
function sources() {
  const root = new URL("../src/", import.meta.url);
  sourceCache ??= [
    ...new Glob("**/*.{ts,tsx,css}").scanSync(fileURLToPath(root)),
  ].map((file) => {
    const path = file.replaceAll("\\", "/");
    return [path, readFileSync(new URL(path, root), "utf8")];
  });
  return sourceCache;
}
const SCAN_TIMEOUT = 30_000;

/** Les classes d'un texte : séparées par des blancs, des guillemets ou un point-virgule (`@apply`). */
const classes = (text: string) =>
  text.split(/[\s"'`;,()]+/).filter((name) => name.length > 0);

/*
 * Un anneau ou un contour de focus à opacité réduite : `ring-ring/50` ou `outline-ring/50`, avec ou
 * sans variante, et toute couleur d'anneau ou de contour à opacité réduite posée par un état de focus
 * (`focus-visible:ring-destructive/20`, `has-[>input:focus-visible]:ring-ring/50`…). Les anneaux d'un
 * autre état (`aria-invalid:ring-destructive/20`) et les filets (`ring-foreground/10`) n'en sont pas.
 */
function reducedFocusRing(name: string) {
  if (/^(?:.*:)?(?:ring|outline)-ring\/\d+$/.test(name)) return true;
  const match = name.match(/^(.*):(ring|outline)-([a-z0-9-]+)\/\d+$/);
  if (!match) return false;
  const [, variants = "", , color = ""] = match;
  return /focus/.test(variants) && !color.startsWith("offset");
}

describe("anneau de focus (#528)", () => {
  test("la règle reconnaît un anneau de focus à opacité réduite", () => {
    for (const name of [
      "focus-visible:ring-ring/50",
      "[button,a]:focus-visible:ring-ring/50",
      "has-[>input:focus-visible]:ring-ring/50",
      "focus-within:ring-ring/50",
      "outline-ring/50",
      "focus-visible:ring-destructive/20",
      "dark:focus-visible:ring-destructive/40",
      "focus-visible:ring-openduet-accent/40",
      "focus-visible:outline-ring/30",
    ])
      expect([name, reducedFocusRing(name)]).toEqual([name, true]);
    for (const name of [
      "focus-visible:ring-ring",
      "outline-ring",
      "ring-ring",
      "aria-invalid:ring-destructive/20",
      "dark:aria-invalid:ring-destructive/40",
      "ring-foreground/10",
      "ring-primary/40",
      "focus-visible:border-destructive/40",
      "focus-visible:ring-offset-background/50",
    ])
      expect([name, reducedFocusRing(name)]).toEqual([name, false]);
  });

  test(
    "aucune source de l'app ne dessine un anneau de focus à opacité réduite",
    () => {
      const found: string[] = [];
      const files = sources();
      for (const [file, text] of files) {
        for (const name of classes(text))
          if (reducedFocusRing(name)) found.push(`${file} ${name}`);
      }
      expect(files.length).toBeGreaterThan(100);
      expect(found).toEqual([]);
    },
    SCAN_TIMEOUT,
  );

  /*
   * Un champ invalide porte un anneau d'erreur (`aria-invalid:ring-destructive/20`). Tailwind écrit les
   * variantes d'attribut (`aria-*`) après `focus-visible:ring-ring`, à la même spécificité : l'anneau
   * d'erreur l'emporte, et le champ ne change pas quand il prend le focus. Chaque liste de classes qui
   * pose un anneau d'erreur `aria-invalid` pose donc aussi l'anneau de focus pour le champ invalide qui
   * a le focus, avec le même préfixe `dark:` : la règle sombre de l'erreur l'emporterait sinon en
   * sombre. `user-invalid:` est une pseudo-classe, que Tailwind écrit avant `focus-visible:` : le focus
   * l'emporte déjà sur elle.
   */
  test(
    "un champ invalide qui prend le focus montre l'anneau de focus",
    () => {
      const missing: string[] = [];
      let invalidRings = 0;
      for (const [file, text] of sources()) {
        if (!file.endsWith(".tsx")) continue;
        for (const literal of text.matchAll(/"([^"\n]*)"|`([^`]*)`/g)) {
          const names = classes(literal[1] ?? literal[2] ?? "");
          for (const name of names) {
            const variants = name.match(/^(.*):ring-[a-z-]+\/\d+$/)?.[1] ?? "";
            if (!/aria-invalid/.test(variants) || /focus/.test(variants))
              continue;
            invalidRings += 1;
            const dark = variants.startsWith("dark:");
            const focused = names.some(
              (other) =>
                other.startsWith("dark:") === dark &&
                other.endsWith(":ring-ring") &&
                /focus/.test(other) &&
                /aria-invalid/.test(other),
            );
            if (!focused) missing.push(`${file} ${name}`);
          }
        }
      }
      expect(invalidRings).toBeGreaterThanOrEqual(9);
      expect(missing).toEqual([]);
    },
    SCAN_TIMEOUT,
  );

  const theme = read("../src/theme.css");
  const THEMES = [
    ["clair", declared(theme, ":root")],
    ["sombre", declared(theme, ".dark")],
  ] as const;

  /*
   * Chaque surface où se pose un champ, un bouton ou une ligne qui prend le focus. Les fonds d'état
   * (`--warning-surface`, `--decision-surface`, `--success-surface`) portent des avis avec un bouton
   * ou un lien. La barre latérale dessine `ring-sidebar-ring`, sur la ligne au repos et choisie.
   */
  const RINGS: [ring: string, surfaces: string[]][] = [
    [
      "--ring",
      [
        "--background",
        "--card",
        "--popover",
        "--secondary",
        "--muted",
        "--accent",
        "--sidebar",
        "--sidebar-accent",
        "--warning-surface",
        "--decision-surface",
        "--success-surface",
      ],
    ],
    ["--sidebar-ring", ["--sidebar", "--sidebar-accent"]],
  ];

  test.each(THEMES)(
    "%s : l'anneau de focus à 3:1 sur chaque surface",
    (_, tokens) => {
      const failures: string[] = [];
      for (const [ring, surfaces] of RINGS) {
        for (const surface of surfaces) {
          const value = ratio(hex(tokens, ring), hex(tokens, surface));
          if (value < 3)
            failures.push(`${ring} sur ${surface} ${value.toFixed(2)} < 3`);
        }
      }
      expect(failures).toEqual([]);
    },
  );

  /*
   * Le bandeau bleu nuit garde le même fond en clair et en sombre ; --ring du thème clair n'y fait
   * que 2,5:1. Le bandeau prend donc son propre anneau, lu ici dans son bloc et résolu dans chaque
   * thème.
   */
  test.each(THEMES)(
    "%s : l'anneau de focus à 3:1 sur le bandeau",
    (_, tokens) => {
      const band = declared(theme, ".escouade-band").get("--ring") ?? "";
      const reference = band.match(/^var\((--[\w-]+)\)$/)?.[1];
      const ring = reference ? hex(tokens, reference) : band;
      expect(ring).toMatch(/^#[0-9a-f]{6}$/i);
      expect(ratio(ring, hex(tokens, "--band"))).toBeGreaterThanOrEqual(3);
    },
  );

  /*
   * Le contour natif est à pleine opacité de --ring : la règle de base de tous les éléments, et le
   * contour de 3 px des liens et des boutons qui n'ont pas `outline-none`. En couleurs forcées, le
   * navigateur retire l'ombre de l'anneau : un contour aux couleurs du système le remplace.
   */
  test("le contour de focus est à pleine opacité, et visible en couleurs forcées", () => {
    const text = theme.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(text).toMatch(/\*\s*\{\s*@apply border-border outline-ring;/);
    expect(text).toMatch(
      /\[role="button"\]:focus-visible\s*\{\s*outline: 3px solid var\(--ring\);/,
    );
    const forced = text.slice(text.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(
      /^@media \(forced-colors: active\) \{\s*:focus-visible\s*\{\s*outline: 2px solid CanvasText;/,
    );
  });
});
