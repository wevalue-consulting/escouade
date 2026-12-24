// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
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

afterEach(() => setSystemTime());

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

  test("un horaire que les mots ne savent pas dire le dit, et montre ses trois prochains passages", () => {
    setSystemTime(new Date("2026-12-24T10:00:00Z"));
    const args = { cron: "0 9,17 24-26 * *", timezone: "Europe/Paris" };
    expect(lignes(args)).toEqual([
      "Quand (expression cron, non traduite en mots) : 0 9,17 24-26 * *",
      "Prochains passages : jeudi 24 décembre 2026 à 17:00 ; vendredi 25 décembre 2026 à 09:00 ; vendredi 25 décembre 2026 à 17:00",
      "Fuseau horaire : Europe/Paris",
    ]);
    expect(lignes(args, CREER, "en")).toEqual([
      "When (cron expression, not put into words) : 0 9,17 24-26 * *",
      "Next runs : Thursday, December 24, 2026 at 17:00; Friday, December 25, 2026 at 09:00; Friday, December 25, 2026 at 17:00",
      "Time zone : Europe/Paris",
    ]);
  });

  test("un argument inventé ne prend pas la place des prochains passages", () => {
    setSystemTime(new Date("2026-12-24T10:00:00Z"));
    const vrais =
      "Prochains passages : jeudi 24 décembre 2026 à 17:00 ; vendredi 25 décembre 2026 à 09:00 ; vendredi 25 décembre 2026 à 17:00";
    for (const nom of ["passages", "prochains"])
      expect(
        lignes({
          cron: "0 9,17 24-26 * *",
          timezone: "Europe/Paris",
          [nom]: "jamais",
        }),
      ).toEqual([
        "Quand (expression cron, non traduite en mots) : 0 9,17 24-26 * *",
        vrais,
        "Fuseau horaire : Europe/Paris",
        `${nom === "passages" ? "Passages" : "Prochains"} : jamais`,
      ]);
  });

  test("un texte vide vaut un argument absent, comme pour le serveur", () => {
    setSystemTime(new Date("2026-12-24T10:00:00Z"));
    for (const timezone of ["", "  "]) {
      expect(lignes({ cron: "0 9 * * 1", timezone })).toEqual([
        "Quand : Tous les lundis à 09:00",
        "Fuseau horaire : Le vôtre s'il est connu, sinon UTC",
      ]);
      expect(lignes({ cron: "0 9,17 24-26 * *", timezone })).toHaveLength(3);
      expect(lignes({ id: "r1", cron: timezone, timezone }, MODIFIER)).toEqual([
        "Tâche programmée (identifiant) : r1",
        "Quand : Inchangé",
        "Fuseau horaire : Inchangé",
      ]);
    }
  });

  test("un horaire illisible, ou qui ne passe jamais, n'annonce aucun passage", () => {
    for (const cron of ["n'importe quoi", "0 9 31 2 *", "0 0 9 * * 1"])
      expect(lignes({ cron, timezone: "UTC" })).toEqual([
        `Quand (expression cron, non traduite en mots) : ${cron}`,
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
