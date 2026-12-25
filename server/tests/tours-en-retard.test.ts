// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { beforeEach, expect, spyOn, test } from "bun:test";
import { historyBeforeRunningTurn } from "../src/runtime/postgres-agent-runner";
import {
  baseEnPanne,
  ESSAI_MAX_MS,
  ESSAI_MS,
  ToursEnRetard,
} from "../src/runtime/tours-en-retard";

/*
 * Escouade (#2151) : quand et dans quel ordre les écritures ratées sont refaites. L'écriture elle-même,
 * avec Postgres : `tours-en-retard.integration.test.ts`.
 */
spyOn(console, "info").mockImplementation(() => {});
let minuteurs: { run: () => void; ms: number }[];
let changements: string[];
let panne: boolean;
let ecrits: string[];
let retards: ToursEnRetard;
const souffler = () => new Promise((resolve) => setTimeout(resolve, 0));
const sonner = async () => {
  minuteurs.shift()?.run();
  await souffler();
};

/** Comme le runner : une écriture ratée se note elle-même, une réussie se dit rattrapée. */
const ecriture = (fil: string, memoire: object, nom: string) => {
  const ecrire = async (): Promise<void> => {
    await retards.dAbord(fil, memoire);
    if (panne) {
      retards.noter(fil, memoire, ecrire);
      throw new Error("disque plein");
    }
    ecrits.push(nom);
    retards.rattrape(fil, memoire);
  };
  return ecrire;
};
const rater = (fil: string, memoire: object, nom: string) =>
  ecriture(fil, memoire, nom)().catch(() => undefined);

beforeEach(() => {
  minuteurs = [];
  changements = [];
  ecrits = [];
  panne = true;
  retards = new ToursEnRetard({
    enFile: (_fil, ecrire) => ecrire(),
    surChangement: (fil) => changements.push(fil),
    dans: (run, ms) => {
      const pose = { run, ms };
      minuteurs.push(pose);
      return () => {
        const place = minuteurs.indexOf(pose);
        if (place !== -1) minuteurs.splice(place, 1);
      };
    },
  });
});

test("retentée à intervalles qui s'allongent, puis écrite une fois ; la conversation l'apprend deux fois", async () => {
  await rater("f1", {}, "tour");
  expect(retards.enRetard("f1")).toBe(true);
  const attentes: (number | undefined)[] = [];
  for (let essai = 0; essai < 6; essai += 1) {
    attentes.push(minuteurs[0]?.ms);
    await sonner();
  }
  expect(attentes.slice(0, 3)).toEqual([ESSAI_MS, ESSAI_MS * 2, ESSAI_MS * 4]);
  expect(attentes.at(-1)).toBe(ESSAI_MAX_MS);
  panne = false;
  await sonner();
  expect(ecrits).toEqual(["tour"]);
  expect(retards.enRetard("f1")).toBe(false);
  expect(changements).toEqual(["f1", "f1"]);
  expect(minuteurs).toEqual([]);
});

test("une mémoire retirée puis relue : les deux tours, dans l'ordre", async () => {
  await rater("f1", {}, "avant");
  await rater("f1", {}, "après");
  await retards.retenter();
  panne = false;
  await retards.retenter();
  expect(ecrits).toEqual(["avant", "après"]);
  expect(retards.enRetard("f1")).toBe(false);
  expect(changements).toEqual(["f1", "f1"]);
});

test("à l'arrêt, un essai en route qui échoue est suivi d'un dernier", async () => {
  const essais: PromiseWithResolvers<void>[] = [];
  retards.noter("f1", {}, () => {
    const essai = Promise.withResolvers<void>();
    essais.push(essai);
    return essai.promise;
  });
  void retards.retenter();
  await souffler();
  const arret = retards.avantArret();
  essais[0]?.reject(new Error("disque plein"));
  await souffler();
  expect(essais).toHaveLength(2);
  essais[1]?.resolve();
  await arret;
  expect(retards.enRetard("f1")).toBe(false);
});

test("un tour neuf fait d'abord passer celui de la mémoire d'avant", async () => {
  await rater("f1", {}, "avant");
  panne = false;
  await retards.dAbord("f1", {});
  expect(ecrits).toEqual(["avant"]);
  expect(retards.enRetard("f1")).toBe(false);
});

test("une conversation supprimée n'est jamais réécrite", async () => {
  await rater("f1", {}, "tour");
  retards.oublier("f1");
  panne = false;
  await sonner();
  expect(ecrits).toEqual([]);
});

test("à l'arrêt, une base muette ne retient pas le serveur au-delà du délai", async () => {
  retards.noter("f1", {}, () => new Promise(() => {}));
  const arret = retards.avantArret(1_234);
  expect(minuteurs.map(({ ms }) => ms)).toEqual([1_234]);
  await sonner();
  await arret;
});

test.each([
  ["disque plein", { errno: "53100", code: "ERR_POSTGRES_SERVER_ERROR" }, true],
  ["base arrêtée", { errno: "57P01" }, true],
  ["connexion fermée", { code: "ERR_POSTGRES_CONNECTION_CLOSED" }, true],
  ["connexion refusée", { code: "ECONNREFUSED" }, true],
  ["caractère refusé", { errno: "22P05" }, false],
  ["règle d'un déclencheur", { errno: "P0001" }, false],
  ["valeur que JSON n'écrit pas", {}, false],
])(
  "%s : panne de la base ou refus de ce tour",
  (_nom, champs, panneAttendue) => {
    const cause = Object.assign(new Error("cause"), champs);
    const echec = Object.assign(new Error("Failed query", { cause }), {
      query: "insert",
      params: [],
    });
    expect(baseEnPanne(echec)).toBe(panneAttendue);
  },
);

test("une réponse en retard se range avant la demande du tour qui court déjà", () => {
  const [premier, reponse, suivant] = ["premier", "réponse", "suivant"].map(
    (id) => ({ id, role: id === "réponse" ? "assistant" : "user" }),
  );
  expect(
    historyBeforeRunningTurn([premier, suivant], [premier, reponse]),
  ).toEqual([premier, reponse, suivant]);
  // Rien en commun avec la base : elle garde sa place, et rien ne se perd.
  expect(historyBeforeRunningTurn([suivant], [premier, reponse])).toEqual([
    suivant,
    premier,
    reponse,
  ]);
});
