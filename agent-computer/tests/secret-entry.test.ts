// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { enterSecret, SECRET_NOT_ENTERED } from "../src/secret-entry";

/**
 * Escouade (#1872) : la saisie d'un secret, quand le navigateur la refuse ou se tait. Rien de ce qu'il
 * écrit n'en sort : seulement la raison, et une phrase fixe par raison. Les vrais champs sont dans
 * `enter-text.test.ts`.
 */
const TEMOIN = `Temoin-${crypto.randomUUID()}`;

type Champ = Parameters<typeof enterSecret>[0];
type Gestes = Partial<
  Record<Exclude<keyof Champ, "page"> | "relire" | "page", () => unknown>
>;
const erreur = () => Promise.reject(new Error(`Message libre ${TEMOIN}`));
const silence = () => new Promise(() => {});
const PAGE = { parentFrame: () => null };
const CADRE = { parentFrame: () => PAGE };
/** Un champ qui note l'ordre des gestes, et ce que le navigateur en dit. */
function champ(gestes: Gestes) {
  const faits: string[] = [];
  const ecoutes = new Set<(requete: unknown) => void>();
  const geste =
    (nom: keyof Gestes, defaut?: unknown) =>
    async (_: unknown, arg: unknown) => {
      // Une relecture se note par sa question.
      faits.push(nom === "relire" ? (arg as string[])[0] : nom);
      return gestes[nom] ? gestes[nom]() : defaut;
    };
  const field = {
    click: geste("click"),
    evaluate: geste("evaluate"),
    evaluateHandle: geste("evaluateHandle", {
      evaluate: geste("relire", true),
      dispose: async () => {},
    }),
    fill: geste("fill"),
    count: geste("count", 1),
    elementHandle: async () => ({
      ownerFrame: async () => CADRE,
      dispose: async () => {},
    }),
    page: () => ({
      evaluate: geste("page", true),
      on: (_: string, f: (requete: unknown) => void) => ecoutes.add(f),
      off: (_: string, f: (requete: unknown) => void) => ecoutes.delete(f),
    }),
  } as unknown as Champ;
  const requete = (cadre: unknown, navigation = true) => {
    for (const f of ecoutes)
      f({ isNavigationRequest: () => navigation, frame: () => cadre });
  };
  return { field, faits, ecoutes, requete };
}

test("le champ est marqué avant de recevoir la valeur, et relu deux fois après", async () => {
  const { field, faits } = champ({});
  expect(await enterSecret(field, TEMOIN, 100)).toBeUndefined();
  expect(faits).toEqual([
    "click",
    "evaluate",
    "evaluateHandle",
    "fill",
    "gardee",
    "gardee",
  ]);
});

test("une page qui change en recevant la valeur l'a bien reçue, et répond aussitôt", async () => {
  const { field, faits } = champ({ relire: erreur });
  const debut = Date.now();
  expect(await enterSecret(field, TEMOIN, 60_000)).toBeUndefined();
  expect(Date.now() - debut).toBeLessThan(1_000);
  expect(faits.slice(-2)).toEqual(["gardee", "page"]);
});

test.each([
  ["la page du champ", CADRE],
  ["celle qui la contient", PAGE],
])(
  "%s part ailleurs et se tait : la valeur est prise, sans attendre",
  async (_cas, cadre) => {
    const { field, ecoutes, requete } = champ({ relire: silence });
    const debut = Date.now();
    const saisie = enterSecret(field, TEMOIN, 60_000);
    await Bun.sleep(20);
    requete(cadre);
    expect(await saisie).toBeUndefined();
    expect(Date.now() - debut).toBeLessThan(500);
    expect(ecoutes.size).toBe(0);
  },
);

test("une image, ou une autre page de l'onglet, ne dit pas que la valeur est prise", async () => {
  const { field, requete } = champ({ relire: silence });
  const saisie = enterSecret(field, TEMOIN, 60_000);
  await Bun.sleep(20);
  requete(CADRE, false);
  requete({ parentFrame: () => PAGE });
  expect(await saisie).toBe("unknown");
}, 10_000);

test("seul un oui compte : ce que la page répond d'autre n'est ni cru, ni rendu", async () => {
  const { field } = champ({ relire: () => TEMOIN });
  expect(await enterSecret(field, TEMOIN, 100)).toBe("unknown");
});

test.each([
  ["le champ a disparu", { click: erreur, count: () => 0 }, "field-gone"],
  ["le champ refuse la valeur", { fill: erreur }, "field-refused"],
  ["le champ ne se marque pas", { evaluate: erreur }, "field-refused"],
  ["le champ ne se lit pas", { evaluateHandle: erreur }, "field-refused"],
  ["le navigateur est fermé", { fill: erreur, count: erreur }, "unknown"],
  ["la page est figée", { fill: erreur, count: silence }, "unknown"],
  [
    "le navigateur se ferme après la saisie",
    { relire: erreur, page: erreur },
    "unknown",
  ],
  [
    "le navigateur se tait après la saisie",
    { relire: erreur, page: silence },
    "unknown",
  ],
  ["la page se fige après la saisie", { relire: silence }, "unknown"],
] as const)(
  "%s : la raison, et rien du navigateur",
  async (_cas, gestes, raison) => {
    const { field, faits } = champ(gestes);
    expect(await enterSecret(field, TEMOIN, 100)).toBe(raison);
    if (raison === "field-gone") expect(faits).not.toContain("fill");
    expect(JSON.stringify(SECRET_NOT_ENTERED[raison])).not.toContain(TEMOIN);
  },
  10_000,
);
