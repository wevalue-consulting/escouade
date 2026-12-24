// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

/*
 * Escouade (#1965) : la réponse d'une carte à son outil (`result`) est écrite pour le modèle. Posée
 * telle quelle dans une page, elle montre à la personne un paragraphe en anglais et des consignes qui
 * ne sont pas pour elle. Chaque carte la lit et dit ce qui s'est passé avec ses propres mots.
 */
const SRC = join(import.meta.dir, "..", "src");
const TELLE_QUELLE =
  />\s*\{\s*(?:String\()?(?:props\.)?result(?![\w.(])[^{}]*\}\s*</g;

test("aucun composant n'affiche telle quelle la réponse d'un outil", () => {
  // Le motif reconnaît bien le défaut d'origine.
  for (const defaut of [
    '<p className="text-sm">{result}</p>',
    '<p>{props.result ?? ""}</p>',
    "<p>{String(result)}</p>",
  ])
    expect({ defaut, vus: defaut.match(TELLE_QUELLE)?.length }).toEqual({
      defaut,
      vus: 1,
    });
  expect("<p>{result.title}</p>".match(TELLE_QUELLE)).toBeNull();
  const fautifs: string[] = [];
  let lus = 0;
  for (const fichier of new Glob("**/*.tsx").scanSync(SRC)) {
    lus += 1;
    if (readFileSync(join(SRC, fichier), "utf8").match(TELLE_QUELLE))
      fautifs.push(fichier);
  }
  expect(lus).toBeGreaterThan(100);
  expect(fautifs).toEqual([]);
});
