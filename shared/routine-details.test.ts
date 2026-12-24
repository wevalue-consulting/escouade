// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { approvalDetails } from "./tool-name";

/*
 * Escouade (#2001) : la carte d'une tâche programmée dit quand elle se lancera, avec des mots, au lieu
 * des arguments de l'outil (« Cron 0 9 * * 1 »).
 */
const CREER = "routines/create_routine";
const MODIFIER = "routines/update_routine";
const lignes = (args: unknown, toolRef = CREER, language: "fr" | "en" = "fr") =>
  approvalDetails(args, language, toolRef).map(
    ({ label, value }) => `${label} : ${value}`,
  );

describe("la carte d'une tâche programmée", () => {
  test("à la création : le nom, la consigne, l'horaire en mots et le fuseau", () => {
    const args = {
      instruction: "Résume mes courriels.",
      cron: "0 9 * * 1",
      timezone: "Europe/Paris",
      title: "Point du lundi",
    };
    expect(lignes(args)).toEqual([
      "Nom : Point du lundi",
      "Ce qu'il faut faire : Résume mes courriels.",
      "Quand : Tous les lundis à 09:00",
      "Fuseau horaire : Europe/Paris",
    ]);
    expect(lignes(args, CREER, "en")).toEqual([
      "Name : Point du lundi",
      "What to do : Résume mes courriels.",
      "When : Mondays at 09:00",
      "Time zone : Europe/Paris",
    ]);
  });

  test("à la suppression : la tâche visée, sous un intitulé lisible", () => {
    expect(lignes({ id: "r1" }, "routines/delete_routine")).toEqual([
      "Tâche programmée (identifiant) : r1",
    ]);
  });

  test("un fuseau absent est dit : l'heure en dépend", () => {
    expect(lignes({ instruction: "x", cron: "30 18 * * *" })).toEqual([
      "Ce qu'il faut faire : x",
      "Quand : Tous les jours à 18:30",
      "Fuseau horaire : Le vôtre s'il est connu, sinon UTC",
    ]);
    // Une modification qui ne le nomme pas le laisse tel quel.
    expect(lignes({ id: "r1", cron: "30 18 * * *" }, MODIFIER)).toEqual([
      "Tâche programmée (identifiant) : r1",
      "Quand : Tous les jours à 18:30",
      "Fuseau horaire : Inchangé",
    ]);
    expect(lignes({ id: "r1", enabled: false }, MODIFIER)).toEqual([
      "Tâche programmée (identifiant) : r1",
      "Activée : Non",
    ]);
  });

  test("un horaire que les mots ne savent pas dire reste entier, et dit ce qu'il est", () => {
    expect(lignes({ cron: "0 9 1-7 * 1", timezone: "UTC" })).toEqual([
      "Quand (expression cron) : 0 9 1-7 * 1",
      "Fuseau horaire : UTC",
    ]);
  });

  test("rien n'est tu : un champ inconnu, ou d'un type inattendu, garde sa ligne", () => {
    expect(
      lignes({
        cron: 9,
        timezone: "UTC",
        channelId: "c1",
        goalId: "g1",
        surprise: "x",
      }),
    ).toEqual([
      "Quand : 9",
      "Fuseau horaire : UTC",
      "Objectif (identifiant) : g1",
      "Publie dans (identifiant) : c1",
      "Surprise : x",
    ]);
  });

  test("les autres outils ne changent pas, même avec un argument du même nom", () => {
    expect(lignes({ cron: "0 9 * * 1" }, "autre/create_routine")).toEqual([
      "Cron : 0 9 * * 1",
    ]);
  });
});
