// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { headingsOf } from "./support/guide-section";

/**
 * Les titres d'une page du guide, tels que les lit le test des aides (#185, #248). Une ligne `#` dans
 * un bloc de code est un commentaire de script, pas un titre : si elle comptait, une section renommée
 * passerait le test tant qu'un exemple de code garde l'ancien texte.
 */
const PAGE = [
  "# Guide",
  "",
  "## Brancher Albert",
  "",
  "```sh",
  "# Avec ProConnect",
  "export OIDC_ISSUER=https://exemple.test",
  "```",
  "",
  "1. Dans une liste :",
  "",
  "   ```sh",
  "   # Indenté dans la liste",
  "   ```",
  "",
  "~~~",
  "## Entre tildes",
  "~~~",
  "",
  "````md",
  "```",
  "# Dans un bloc de quatre",
  "```",
  "````",
  "",
  "### Postes et superviseur",
  "#Collé au dièse, pas un titre",
].join("\n");

test("une ligne # dans un bloc de code n'est pas un titre", () => {
  expect(headingsOf(PAGE)).toEqual([
    "Guide",
    "Brancher Albert",
    "Postes et superviseur",
  ]);
});

test("un bloc de code laissé ouvert garde ses lignes hors des titres", () => {
  expect(headingsOf(["## Avant", "```", "## Dedans"].join("\n"))).toEqual([
    "Avant",
  ]);
});
