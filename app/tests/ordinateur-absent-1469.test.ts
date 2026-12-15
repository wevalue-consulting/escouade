// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, expect, test } from "bun:test";
import { outputOf } from "@/lib/computers/activity";
import { setLocale } from "@/lib/i18n";

/*
 * Escouade (#1469) : deux issues d'un appel à l'ordinateur s'affichaient en anglais dans le fil, au
 * rejeu de la recette de Docs et Fichiers (#1419). Le collègue IA les lit toujours en anglais ; la
 * personne les lit dans la langue de l'interface.
 */

afterEach(() => setLocale("en"));

test.each([
  [
    "That computer tool is not available.",
    "Cet outil de l'ordinateur du collègue IA n'est pas disponible.",
  ],
  ["That did not work.", "Cela n'a pas fonctionné."],
])("en français, « %s » se lit « %s »", (raison, attendu) => {
  setLocale("fr");
  expect(outputOf({ ok: false, reason: raison })).toBe(attendu);
  expect(outputOf({ ok: false, refused: true, reason: raison })).toBe(attendu);
});

test("en anglais, les deux textes restent tels quels", () => {
  setLocale("en");
  for (const raison of [
    "That computer tool is not available.",
    "That did not work.",
  ])
    expect(outputOf({ ok: false, reason: raison })).toBe(raison);
});
