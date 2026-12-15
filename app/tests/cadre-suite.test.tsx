// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ApprovalDetails } from "@/components/approvals/waiting";
import { stylesheet } from "./compile-app-styles";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#822) : le cadre de ce qu'une validation lancerait signale sa suite.
 *
 * `ApprovalDetails` montre en entier une commande, un texte tapé ou le contenu d'un fichier d'une
 * action d'un ordinateur (#804), dans un cadre qui défile au-delà de sa hauteur. Rien n'y disait qu'il
 * restait une suite, et des retours à la ligne pouvaient repousser la fin hors de la vue : la personne
 * autorisait une fin qu'elle n'avait pas vue. Le cadre porte maintenant `cadre-suite`, dont la règle
 * (`styles.css`) pose une ombre sur le bord derrière lequel le texte continue.
 *
 * happy-dom ne fait ni mise en page ni défilement, et n'applique pas la feuille : ce test ne peut pas
 * voir l'ombre. Il tient les deux moitiés qui la font : chaque cadre porte la classe, quelle que soit
 * la classe que lui ajoute l'appelant, et la feuille compilée de l'app en donne la règle, hors couche,
 * avec ses caches qui défilent (`local`), ses ombres fixes au bord (`scroll`) et le fond du cadre.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Une commande dont la fin, après des retours à la ligne, tombe hors du cadre. */
const COMMANDE = `echo debut-822\n${"echo ligne\n".repeat(60)}echo fin-822`;

test("le cadre d'une action d'un ordinateur porte la classe qui signale sa suite, avec la classe de l'appelant", () => {
  const view = render(
    <ApprovalDetails
      subject="carte"
      args={{ command: COMMANDE }}
      className="mt-1"
      toolRef="host/run_command"
    />,
  );
  const cadre = view.getByRole("region");
  expect(cadre.classList.contains("cadre-suite")).toBe(true);
  expect(cadre.classList.contains("mt-1")).toBe(true);
  // Le cadre défile, et se fait défiler au clavier (#804) : l'ombre dit qu'il le faut.
  expect(cadre.classList.contains("overflow-auto")).toBe(true);
  expect(cadre.tabIndex).toBe(0);
  // Le texte entier est là, fin comprise : l'ombre ne coupe rien.
  expect(cadre.textContent).toContain("fin-822");
});

test("tout cadre de validation porte la classe, pas seulement celui d'un ordinateur", () => {
  const view = render(
    <ApprovalDetails
      subject="carte"
      args={{ title: "Relevé", content: "Ligne\n".repeat(80) }}
      toolRef="lasuite-docs/create_document"
    />,
  );
  expect(view.getByRole("region").classList.contains("cadre-suite")).toBe(true);
});

/**
 * Le bloc d'un sélecteur dans la feuille compilée, avec ce qui l'enferme (`@layer`, `@media`…). Il
 * peut contenir un bloc imbriqué : Tailwind double une déclaration qui emploie `color-mix()` d'une
 * variante sous `@supports`.
 */
function bloc(css: string, selector: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const stack: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") {
      const prelude =
        text.slice(start, index).trim().split(/[;}]/).at(-1)?.trim() ?? "";
      if (prelude === selector) {
        let depth = 1;
        let end = index + 1;
        for (; end < text.length && depth > 0; end += 1) {
          if (text[end] === "{") depth += 1;
          if (text[end] === "}") depth -= 1;
        }
        return { enclosing: [...stack], text: text.slice(index + 1, end - 1) };
      }
      stack.push(prelude);
      start = index + 1;
    } else if (char === "}") {
      stack.pop();
      start = index + 1;
    } else if (char === ";") {
      start = index + 1;
    }
  }
  return undefined;
}

test("la feuille de l'app donne au cadre ses ombres, hors couche, sur son propre fond", async () => {
  const css = await stylesheet(["cadre-suite", "bg-muted"]);
  const regle = bloc(css, ".cadre-suite");
  expect(regle).toBeDefined();
  // Hors de toute couche et de toute condition : elle passe devant `bg-muted`, partout.
  expect(regle?.enclosing).toEqual([]);
  const fonds = [...(regle?.text ?? "").matchAll(/background:([^;{}]*);/g)].map(
    ([, valeur]) => valeur.replace(/\s+/g, " ").trim(),
  );
  expect(fonds.length).toBeGreaterThan(0);
  for (const fond of fonds) {
    // Deux caches qui défilent avec le texte, deux ombres qui restent au bord du cadre.
    expect(fond.match(/\blocal\b/g)).toHaveLength(2);
    expect(fond.match(/\bscroll\b/g)).toHaveLength(2);
    // Un cache et une ombre par bord.
    expect(fond.match(/\btop \/ /g)).toHaveLength(2);
    expect(fond.match(/\bbottom \/ /g)).toHaveLength(2);
    // Les caches ont la couleur du fond, et la règle finit par ce fond, qu'elle remplace.
    expect(fond).toContain(
      "linear-gradient(var(--muted) 30%, transparent) top",
    );
    expect(fond).toContain(
      "linear-gradient(transparent, var(--muted) 70%) bottom",
    );
    expect(fond.endsWith("var(--muted)")).toBe(true);
  }
  // Chaque ombre prend la couleur du texte, atténuée : elle se voit dans les deux thèmes. Tailwind
  // garde avant elle une variante sans `color-mix()`, pour un navigateur sous le plancher.
  const ombre = "color-mix(in oklab, var(--foreground) 22%, transparent)";
  expect(fonds.map((fond) => fond.split(ombre).length - 1)).toContain(2);
});
