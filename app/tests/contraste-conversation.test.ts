// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Escouade (#2162) : dans une conversation, ce qu'un bord ou une nuance de gris doit laisser voir. Les
 * couleurs sont lues dans `theme.css`, et les classes dans les composants : 3:1 pour le bord d'un
 * champ ou d'un choix, 4,5:1 pour un texte (RGAA 3.2 et 3.3).
 */
const SRC = join(import.meta.dir, "../src");
const lire = (chemin: string) => readFileSync(join(SRC, chemin), "utf8");

/** Les jetons d'un thème, `:root` pour le clair et `.dark` pour le sombre. */
function jetons(selecteur: string): (nom: string) => string {
  const css = lire("theme.css");
  const bloc = css.slice(css.indexOf(`\n${selecteur} {`));
  const corps = bloc.slice(0, bloc.indexOf("\n}"));
  return (nom) => {
    const valeur = corps.match(new RegExp(`--${nom}: (#[0-9a-f]{6});`))?.[1];
    if (!valeur) throw new Error(`--${nom} absent de ${selecteur}`);
    return valeur;
  };
}

function luminance(hex: string): number {
  const [r = 0, v = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * v + 0.0722 * b;
}

function contraste(a: string, b: string): number {
  const [clair = 0, sombre = 0] = [luminance(a), luminance(b)].sort(
    (x, y) => y - x,
  );
  return (clair + 0.05) / (sombre + 0.05);
}

for (const [theme, selecteur] of [
  ["clair", ":root"],
  ["sombre", ".dark"],
] as const)
  test(`${theme} : le bord d'un champ et le texte discret se voient sur chaque fond du fil`, () => {
    const jeton = jetons(selecteur);
    for (const fond of ["background", "card"]) {
      expect(
        contraste(jeton("input"), jeton(fond)),
        `bord sur ${fond}`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contraste(jeton("muted-foreground"), jeton(fond)),
        `texte sur ${fond}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

test("la zone de message et le rond d'un choix prennent ce bord ; le détail d'une étape n'est pas estompé", () => {
  const saisie = lire("components/channels/composer/composer.tsx");
  expect(saisie.match(/rounded-2xl border border-input bg-card/g)).toHaveLength(
    2,
  );
  expect(saisie).not.toContain("rounded-2xl border border-border");
  expect(lire("components/decisions/decision-card.tsx")).toContain(
    'on ? "border-[4.5px] border-primary" : "border-input"',
  );
  expect(lire("components/channels/tool-line.tsx")).not.toMatch(/opacity-\d/);
});

test("ce que la tabulation atteint dans le fil s'arrête au-dessus du fondu", () => {
  expect(lire("components/ui/message-scroller.tsx")).toMatch(
    /scroll-pb-12 scroll-fade-b/,
  );
});
