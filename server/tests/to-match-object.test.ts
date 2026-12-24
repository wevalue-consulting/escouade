// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";

/*
 * Escouade (#784) : bun ne compare pas une date dans `toMatchObject`, et l'assertion passe quelle
 * que soit la valeur. Le garde de `scripts/test-to-match-object.ts`, chargé avant les tests, refuse
 * ces valeurs. Chaque cas passe ici par le vrai `expect`, tel que tous les tests le reçoivent.
 */

const VALEURS: [string, unknown][] = [
  ["Date", new Date(2)],
  ["Map", new Map([[1, 2]])],
  ["Set", new Set([1])],
  ["RegExp", /b/],
  ["Error", new TypeError("b")],
  ["Function", () => 2],
  ["AsyncFunction", async () => 2],
  ["ArrayBuffer", new ArrayBuffer(1)],
  ["DataView", new DataView(new ArrayBuffer(1))],
  ["Headers", new Headers({ a: "2" })],
  ["URLSearchParams", new URLSearchParams("a=2")],
  ["FormData", new FormData()],
  ["Blob", new Blob(["b"])],
  ["Number", Object(2)],
  ["Boolean", Object(false)],
];

describe("toMatchObject refuse ce que bun ne compare pas", () => {
  test.each(VALEURS)("%s, même égale à la valeur reçue", (type, valeur) => {
    expect(() =>
      expect({ champ: valeur }).toMatchObject({ champ: valeur }),
    ).toThrow(`une valeur de type ${type} (champ)`);
  });

  test("une date au fond d'un tableau d'objets, avec son chemin", () => {
    const recu = [{ sujet: { fin: new Date(1) } }];
    expect(() =>
      expect(recu).toMatchObject([{ sujet: { fin: new Date(2) } }]),
    ).toThrow("de type Date (0.sujet.fin)");
  });

  test("une date attendue seule", () => {
    expect(() => expect(new Date(1)).toMatchObject(new Date(2))).toThrow(
      "de type Date (la valeur attendue elle-même)",
    );
  });

  test("une date derrière .not et derrière .resolves", async () => {
    expect(() =>
      expect({ d: new Date(1) }).not.toMatchObject({ d: new Date(2) }),
    ).toThrow("de type Date (d)");
    expect(() =>
      expect(Promise.resolve({ d: new Date(1) })).resolves.toMatchObject({
        d: new Date(2),
      }),
    ).toThrow("de type Date (d)");
  });
});

describe("toMatchObject garde le reste", () => {
  test("un objet partiel passe, un écart échoue", () => {
    const recu = { a: 1, b: { c: [1, 2] }, d: new Date(1) };
    expect(recu).toMatchObject({ a: 1, b: { c: [1, 2] } });
    expect(() => expect(recu).toMatchObject({ a: 2 })).toThrow();
  });

  test("un comparateur asymétrique porte une date, et bun la compare", () => {
    const recu = { d: new Date(1), dedans: { d: new Date(1) } };
    expect(recu).toMatchObject({
      d: expect.any(Date),
      dedans: expect.objectContaining({ d: new Date(1) }),
    });
    expect(() =>
      expect(recu).toMatchObject({
        dedans: expect.objectContaining({ d: new Date(2) }),
      }),
    ).toThrow();
  });

  test("un objet qui se contient lui-même ne boucle pas", () => {
    const boucle: Record<string, unknown> = { a: 1 };
    boucle.soi = boucle;
    expect(boucle).toMatchObject(boucle);
  });
});
