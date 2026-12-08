// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { de, elide } from "./elision";

test("« de » suit la prononciation du nom et préserve son écriture", () => {
  for (const [nom, attendu] of [
    // Une voyelle, en minuscule ou en majuscule.
    ["Anne", "d'Anne"],
    ["alice", "d'alice"],
    ["Outlook", "d'Outlook"],
    // Une voyelle accentuée, composée ou décomposée, et les ligatures.
    ["Élodie", "d'Élodie"],
    ["Élodie", "d'Élodie"],
    ["Œdipe", "d'Œdipe"],
    ["Óscar", "d'Óscar"],
    // Une consonne, et le h, muet ou aspiré : pas d'élision.
    ["Marc", "de Marc"],
    ["Hugo", "de Hugo"],
    ["hôtel de ville", "de hôtel de ville"],
    // Le y : voyelle devant une consonne, consonne devant une voyelle.
    ["Yves", "d'Yves"],
    ["Yahoo", "de Yahoo"],
    // Un nom entre guillemets se lit comme le nom seul.
    ["« Anne »", "d'« Anne »"],
    ["“Outlook”", "d'“Outlook”"],
    ['"Hugo"', 'de "Hugo"'],
    // Un nom vide laisse « de » seul.
    ["", "de"],
    ["  ", "de"],
  ]) {
    expect(de(nom)).toBe(attendu);
  }
});

test("« que » suit la même règle", () => {
  expect(elide("que", "Anne")).toBe("qu'Anne");
  expect(elide("que", "Escouade")).toBe("qu'Escouade");
  expect(elide("que", "Marc")).toBe("que Marc");
  expect(elide("que", "Hugo")).toBe("que Hugo");
  expect(elide("que", "")).toBe("que");
});
