// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#2163) : en couleurs forcées, le système remplace tout fond par le sien. Le curseur d'un
 * interrupteur n'est qu'un fond : activé ou non, on voyait la même pastille vide. Seule une couleur du
 * système (`ButtonText`, `Highlight`…) y est gardée. L'essai lit la feuille compilée, pas les classes.
 */
test("activé et désactivé ont chacun leurs couleurs du système", async () => {
  const source = readFileSync(
    join(import.meta.dir, "../src/components/ui/switch.tsx"),
    "utf8",
  );
  const classes = [...new Set(source.match(/forced-colors:[^\s"]+/g) ?? [])];
  const css = await stylesheet(classes);
  const regle = (classe: string) => {
    expect(classes).toContain(classe);
    const debut = css.indexOf(`.${classe.replace(/[^\w-]/g, "\\$&")}`);
    expect(debut, classe).toBeGreaterThan(-1);
    const bloc = css.slice(debut, css.indexOf("}", debut));
    // La règle est dans le bloc des couleurs forcées, pas à côté.
    expect(css.slice(css.lastIndexOf("@media", debut))).toStartWith(
      "@media (forced-colors: active)",
    );
    return bloc.match(/(background-color|border-color): (\w+)/)?.[0];
  };
  // Le curseur se voit dans les deux états, et la piste change.
  expect(regle("forced-colors:data-checked:bg-[Highlight]")).toBe(
    "background-color: Highlight",
  );
  expect(regle("forced-colors:data-checked:bg-[HighlightText]!")).toBe(
    "background-color: HighlightText",
  );
  expect(regle("forced-colors:data-unchecked:bg-[ButtonText]!")).toBe(
    "background-color: ButtonText",
  );
  expect(regle("forced-colors:border-[ButtonText]")).toBe(
    "border-color: ButtonText",
  );
});
