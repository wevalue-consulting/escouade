// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { lirePiecesEcartees, PIECES_ECARTEES } from "./pieces-ecartees";

const lire = (value: unknown, name = PIECES_ECARTEES) =>
  lirePiecesEcartees({ type: "CUSTOM", name, value });
const LIMITE = 32 * 1024 * 1024;

describe("l'évènement des pièces jointes écartées (#1838)", () => {
  test("se lit tel que le serveur l'écrit, champs inconnus retirés", () => {
    expect(
      lire({
        pieces: [
          { nom: "plan.png", nombre: 1, id: "interne" },
          { nom: "image.png", nombre: 2, precedent: true },
          { nombre: 1 },
        ],
        total: 9,
        limitBytes: LIMITE,
      }),
    ).toEqual({
      pieces: [
        { nom: "plan.png", nombre: 1 },
        { nom: "image.png", nombre: 2, precedent: true },
        { nombre: 1 },
      ],
      total: 9,
      limitBytes: LIMITE,
    });
  });

  test("un autre évènement, ou une valeur abîmée, ne donne rien", () => {
    const piece = { nom: "a.png", nombre: 1 };
    expect(
      lire({ pieces: [piece], total: 1, limitBytes: LIMITE }, "autre"),
    ).toBeNull();
    for (const value of [
      undefined,
      null,
      "texte",
      { pieces: [], total: 0, limitBytes: LIMITE },
      { pieces: [piece], total: "1", limitBytes: LIMITE },
      { pieces: [piece], total: 1 },
      { pieces: [{ nom: "a.png" }], total: 1, limitBytes: LIMITE },
      { pieces: ["a.png"], total: 1, limitBytes: LIMITE },
    ])
      expect(lire(value)).toBeNull();
    expect(lirePiecesEcartees(undefined)).toBeNull();
  });
});
