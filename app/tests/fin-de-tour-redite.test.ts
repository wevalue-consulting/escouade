// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { beforeEach, expect, test } from "bun:test";
import { TAB_TURN_WINDOW_MS } from "@openbot/shared/file-d-attente";
import {
  REDIRE_MS,
  redireLaFin,
} from "../src/components/channels/composer/fin-de-tour";
import { forgetOfflineOutbox } from "../src/components/channels/composer/offline-outbox";

/*
 * Escouade (#2122) : le réseau coupe pendant une réponse, et « a fini » se perd. L'onglet le redit
 * jusqu'à ce que le serveur l'ait reçu. Joués : le réseau, l'heure, le minuteur.
 */
let envois: string[];
let reseau: "coupé" | "502" | "revenu";
let heure: number;
let minuteurs: { run: () => void; ms: number }[];
let ecoutes: (() => void)[];
let signaler: ReturnType<typeof redireLaFin>;

const souffler = () => new Promise((resolve) => setTimeout(resolve, 0));
const retirer = <T>(liste: T[], element: T) => {
  const place = liste.indexOf(element);
  if (place !== -1) liste.splice(place, 1);
};
const minuteur = async () => {
  minuteurs.shift()?.run();
  await souffler();
};
const enLigne = async () => {
  for (const run of [...ecoutes]) run();
  await souffler();
};

beforeEach(() => {
  envois = [];
  reseau = "coupé";
  heure = 0;
  minuteurs = [];
  ecoutes = [];
  signaler = redireLaFin(
    async ({ channelId, busy, turn }) => {
      envois.push(`${channelId} ${busy ? "travaille" : "a fini"} ${turn}`);
      if (reseau === "coupé") throw new TypeError("Failed to fetch");
      return reseau === "revenu";
    },
    {
      maintenant: () => heure,
      dans: (run, ms) => {
        const pose = { run, ms };
        minuteurs.push(pose);
        return () => retirer(minuteurs, pose);
      },
      auRetour: (run) => {
        ecoutes.push(run);
        return () => retirer(ecoutes, run);
      },
    },
  );
});

test("« a fini » perdu dans une coupure est redit au retour du réseau, une fois reçu plus jamais", async () => {
  await signaler("c1", false, "t1");
  expect(envois).toEqual(["c1 a fini t1"]);
  reseau = "revenu";
  await enLigne();
  expect(envois).toEqual(["c1 a fini t1", "c1 a fini t1"]);
  // Reçu : plus de minuteur, plus d'écoute.
  expect(minuteurs).toEqual([]);
  expect(ecoutes).toEqual([]);
});

test("le navigateur ne dit pas « en ligne » : redit à intervalles, tant que le proxy répond 502", async () => {
  reseau = "502";
  await signaler("c1", false, "t1");
  expect(minuteurs.map(({ ms }) => ms)).toEqual([REDIRE_MS]);
  await minuteur();
  expect(envois).toHaveLength(2);
  reseau = "revenu";
  await minuteur();
  expect(envois).toHaveLength(3);
  expect(minuteurs).toEqual([]);
});

test("reçu du premier coup, il n'est pas redit", async () => {
  reseau = "revenu";
  await signaler("c1", false, "t1");
  expect(minuteurs).toEqual([]);
  expect(ecoutes).toEqual([]);
});

test("la fin perdue passe avant le « travaille » du tour suivant de la même conversation", async () => {
  await signaler("c1", false, "t1");
  reseau = "revenu";
  await signaler("c2", true, "t2");
  expect(envois.at(-1)).toBe("c2 travaille t2");
  await signaler("c1", true, "t3");
  expect(envois.slice(-2)).toEqual(["c1 a fini t1", "c1 travaille t3"]);
});

test("après la fenêtre de l'onglet, le serveur a oublié ce tour : plus rien ne part", async () => {
  await signaler("c1", false, "t1");
  heure = TAB_TURN_WINDOW_MS;
  reseau = "revenu";
  await enLigne();
  expect(envois).toHaveLength(1);
  expect(minuteurs).toEqual([]);
});

test("après une déconnexion, rien ne part pour la personne d'avant", async () => {
  await signaler("c1", false, "t1");
  forgetOfflineOutbox();
  reseau = "revenu";
  await enLigne();
  expect(envois).toHaveLength(1);
  expect(ecoutes).toEqual([]);
});

test("le réseau et le minuteur ensemble : un seul passage à la fois", async () => {
  await signaler("c1", false, "t1");
  reseau = "revenu";
  const [pose] = minuteurs;
  for (const run of [...ecoutes]) run();
  pose?.run();
  await souffler();
  expect(envois).toHaveLength(2);
});

test("une déconnexion pendant que la fin perdue repart : le « travaille » ne part pas", async () => {
  await signaler("c1", false, "t1");
  reseau = "revenu";
  const depart = signaler("c1", true, "t2");
  forgetOfflineOutbox();
  await depart;
  expect(envois).toEqual(["c1 a fini t1", "c1 a fini t1"]);
});
