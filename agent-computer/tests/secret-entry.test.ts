// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { enterSecret, SECRET_NOT_ENTERED } from "../src/secret-entry";

/**
 * Escouade (#1872) : la saisie d'un secret, quand le navigateur la refuse. Rien de ce qu'il écrit n'en
 * sort : seulement la raison, et une phrase fixe par raison. Les vrais champs sont dans
 * `enter-text.test.ts`.
 */
const TEMOIN = `Temoin-${crypto.randomUUID()}`;

type Champ = Parameters<typeof enterSecret>[0];
const erreur = () => Promise.reject(new Error(`Message libre ${TEMOIN}`));
/** Un champ qui note l'ordre des gestes, et ce que le navigateur en dit. */
function champ(gestes: Partial<Record<keyof Champ, () => Promise<unknown>>>) {
  const faits: string[] = [];
  const geste = (nom: keyof Champ) => () => {
    faits.push(nom);
    return gestes[nom]?.() ?? Promise.resolve(nom === "count" ? 1 : undefined);
  };
  const field = {
    click: geste("click"),
    evaluate: geste("evaluate"),
    fill: geste("fill"),
    count: geste("count"),
  } as unknown as Champ;
  return { field, faits };
}

test("le champ est marqué avant de recevoir la valeur, et encore après", async () => {
  const { field, faits } = champ({});
  expect(await enterSecret(field, TEMOIN, 100)).toBeUndefined();
  expect(faits).toEqual(["click", "evaluate", "fill", "evaluate"]);
});

test("une page qui se refait en recevant la valeur l'a bien reçue", async () => {
  let marques = 0;
  const { field } = champ({
    evaluate: () => (++marques === 2 ? erreur() : Promise.resolve()),
  });
  expect(await enterSecret(field, TEMOIN, 100)).toBeUndefined();
});

test.each([
  ["le champ a disparu", { click: erreur, count: async () => 0 }, "field-gone"],
  ["le champ refuse la valeur", { fill: erreur }, "field-refused"],
  ["le champ ne se marque pas", { evaluate: erreur }, "field-refused"],
  ["le navigateur est fermé", { fill: erreur, count: erreur }, "unknown"],
  [
    "la page est figée",
    { fill: erreur, count: () => new Promise(() => {}) },
    "unknown",
  ],
] as const)(
  "%s : la raison, et rien du navigateur",
  async (_cas, gestes, raison) => {
    const { field, faits } = champ(gestes);
    expect(await enterSecret(field, TEMOIN, 100)).toBe(raison);
    if (raison === "field-gone") expect(faits).not.toContain("fill");
    expect(JSON.stringify(SECRET_NOT_ENTERED[raison])).not.toContain(TEMOIN);
  },
);
