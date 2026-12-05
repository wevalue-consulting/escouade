// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { ligneDeLaPersonne, texteDeLaPersonne } from "./consultation";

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
