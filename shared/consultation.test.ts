// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  collegueDesigne,
  ligneDeLaPersonne,
  texteDeLaPersonne,
} from "./consultation";

/*
 * Escouade (#82) : le texte qu'un refus de consultation porte pour la personne, sur sa dernière
 * ligne. Le serveur l'écrit, la carte le lit : les deux par ce fichier.
 */

test("le texte de la personne se relit de la ligne que le serveur écrit", () => {
  const refus = `Consultation refusée : Veille est en pause. Réponds sans lui et dis-le.${ligneDeLaPersonne("Veille est en pause : il n'a pas été consulté.")}`;
  expect(texteDeLaPersonne(refus)).toBe(
    "Veille est en pause : il n'a pas été consulté.",
  );
});

test("un refus sans ligne, ou une ligne mal formée, n'en porte pas", () => {
  expect(
    texteDeLaPersonne(
      "No subagent was started: this conversation has been deleted. Stop here.",
    ),
  ).toBeNull();
  expect(
    texteDeLaPersonne("Refusé.\n[pour-la-personne]{pas du json"),
  ).toBeNull();
  expect(
    texteDeLaPersonne('Refusé.\n[pour-la-personne]{"personne":7}'),
  ).toBeNull();
  expect(
    texteDeLaPersonne('Refusé.\n[pour-la-personne]{"personne":"  "}'),
  ).toBeNull();
  expect(texteDeLaPersonne(undefined)).toBeNull();
});

test("seule la dernière ligne compte : un texte du modèle qui imite la ligne ne la remplace pas", () => {
  const refus = `Le modèle a écrit ${ligneDeLaPersonne("faux")} au milieu.${ligneDeLaPersonne("vrai")}`;
  expect(texteDeLaPersonne(refus)).toBe("vrai");
});

/*
 * Escouade (#1452, #1459) : le collègue que désigne un nom écrit par le modèle, par la même règle au
 * serveur (le verdict) et à l'écran (la tête et le nom de la carte).
 */
const REDACTION = { id: "redaction", name: "Rédaction" };
const VEILLE = { id: "veille", name: "Veille" };

test("un collègue se désigne par son identifiant, sans casse ni espaces autour", () => {
  for (const nomme of ["redaction", " REDACTION ", "Redaction"])
    expect(collegueDesigne([VEILLE, REDACTION], nomme)).toBe(REDACTION);
});

test("ou par son nom affiché, sans casse, quelle que soit la forme de ses accents", () => {
  for (const nomme of [
    "Rédaction",
    " rédaction ",
    "RÉDACTION",
    "Re\u0301daction",
  ])
    expect(collegueDesigne([VEILLE, REDACTION], nomme)).toBe(REDACTION);
});

test("l'identifiant passe avant le nom d'un autre", () => {
  // « veille » est l'identifiant de l'un et le nom affiché de l'autre : l'identifiant gagne.
  const homonyme = { id: "veille-2", name: "veille" };
  expect(collegueDesigne([homonyme, VEILLE], "veille")).toBe(VEILLE);
});

test("un nom que portent deux collègues, ou personne, n'en désigne aucun", () => {
  const autre = { id: "redaction-2", name: "Rédaction" };
  expect(collegueDesigne([REDACTION, autre], "Rédaction")).toBeUndefined();
  expect(collegueDesigne([REDACTION, autre], "redaction-2")).toBe(autre);
  expect(collegueDesigne([REDACTION], "Rédac")).toBeUndefined();
  expect(collegueDesigne([], "redaction")).toBeUndefined();
});
