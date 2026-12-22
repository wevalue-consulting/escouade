// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import {
  CAPACITES,
  MODELES_VERIFIES,
  modeleVerifie,
  NOMS_DES_CAPACITES,
  NOMS_DES_ETATS,
} from "./modeles-verifies";

/*
 * Escouade (#1063) : le registre des essais ne dit que ce qui a été essayé, preuve à l'appui, pour un
 * identifiant exact.
 */

const PREUVE =
  /^https:\/\/github\.com\/wevalue-consulting\/escouade\/(issues|pull)\/\d+#issuecomment-\d+$/;

describe("le registre des essais (#1063)", () => {
  test("chaque modèle a ses identifiants exacts, jamais un alias qui bouge, et aucun n'est pris deux fois", () => {
    const ids = MODELES_VERIFIES.flatMap((modele) => modele.ids);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect([id, /latest$/i.test(id)]).toEqual([id, false]);
      // `mistral-large`, `mistral-small` : les alias sans version de Mistral.
      expect([id, /^mistral-(large|small|medium)$/.test(id)]).toEqual([
        id,
        false,
      ]);
      expect(id).toBe(id.trim());
    }
  });

  test("chaque modèle dit l'état de chaque capacité, une fois, dans l'ordre du guide", () => {
    for (const modele of MODELES_VERIFIES)
      expect([
        modele.nom,
        modele.verifications.map((verification) => verification.capacite),
      ]).toEqual([modele.nom, [...CAPACITES]]);
    expect(Object.keys(NOMS_DES_CAPACITES)).toEqual([...CAPACITES]);
  });

  test("un essai a sa date, sa version et sa preuve publique ; ce qui n'est pas essayé n'en a pas", () => {
    for (const modele of MODELES_VERIFIES)
      for (const verification of modele.verifications) {
        const essaye =
          verification.etat === "verifiee" ||
          verification.etat === "limite" ||
          verification.etat === "echouee";
        const quoi = `${modele.nom} · ${verification.capacite}`;
        if (essaye) {
          expect([
            quoi,
            /^\d{4}-\d{2}-\d{2}$/.test(verification.le ?? ""),
          ]).toEqual([quoi, true]);
          expect([quoi, Boolean(verification.version)]).toEqual([quoi, true]);
          expect([quoi, PREUVE.test(verification.preuve ?? "")]).toEqual([
            quoi,
            true,
          ]);
        } else {
          expect([quoi, verification.le, verification.preuve]).toEqual([
            quoi,
            undefined,
            undefined,
          ]);
        }
        expect([quoi, verification.detail.fr.length > 0]).toEqual([quoi, true]);
        expect([quoi, verification.detail.en.length > 0]).toEqual([quoi, true]);
      }
  });

  test("la ligne d'usage ne promet ni vitesse ni qualité", () => {
    for (const modele of MODELES_VERIFIES) {
      expect([
        modele.nom,
        /rapide|vite|meilleur|excellent|puissant|performant|fiable|parfait/i.test(
          modele.usage.fr,
        ),
      ]).toEqual([modele.nom, false]);
      expect([
        modele.nom,
        /fast|quick|best|excellent|powerful|reliable|perfect/i.test(
          modele.usage.en,
        ),
      ]).toEqual([modele.nom, false]);
    }
  });

  test("un modèle se trouve par son identifiant exact, pas par un alias ni un autre modèle", () => {
    expect(modeleVerifie("zai-glm-5-4")?.nom).toBe("GLM-5.4");
    expect(modeleVerifie(" mistral-small-2603 ")?.nom).toBe("Mistral Small 4");
    expect(modeleVerifie("mistral-large-4-0")?.nom).toBe("Mistral Large 4");
    for (const autre of [
      "mistral-small-latest",
      // Même version que `mistral-small-2603` selon Mistral, mais jamais essayé sous ce nom.
      "mistral-small-4-0-26-03",
      "mistral-large",
      "mistralai/mistral-large-4-0",
      "zai-glm-5-3",
      "",
    ])
      expect([autre, modeleVerifie(autre)]).toEqual([autre, undefined]);
  });
});

test("#1063 : la page du guide dit, pour chaque modèle, l'état de chaque capacité comme le registre", async () => {
  const page = await Bun.file(
    new URL("../docs/guide/modeles.md", import.meta.url),
  ).text();
  for (const modele of MODELES_VERIFIES) {
    const debut = page.indexOf(`### ${modele.nom}\n`);
    expect([modele.nom, debut >= 0]).toEqual([modele.nom, true]);
    const suite = page.indexOf("\n### ", debut + 1);
    const section = page.slice(debut, suite < 0 ? undefined : suite);
    expect(section).toContain(`« ${modele.usage.fr} »`);
    for (const id of modele.ids) expect(section).toContain(`\`${id}\``);
    for (const verification of modele.verifications) {
      const ligne = `| ${NOMS_DES_CAPACITES[verification.capacite].fr} | ${NOMS_DES_ETATS[verification.etat].fr} |`;
      expect([modele.nom, section.includes(ligne)]).toEqual([modele.nom, true]);
      if (verification.preuve)
        expect(section).toContain(`(${verification.preuve})`);
      expect(section).toContain(verification.detail.fr);
    }
  }
});

test("#1816 : Mistral Large 4 est noté sur le premier compte rendu, avec le même compte dans le registre et le guide", async () => {
  const compteRendu = modeleVerifie("mistral-large-4-0")?.verifications.find(
    (verification) => verification.capacite === "compte-rendu",
  );
  expect(compteRendu).toMatchObject({
    etat: "limite",
    le: "2026-12-21",
    version: "5aedcea6",
  });
  expect(compteRendu?.preuve).toContain("/issues/1816#issuecomment-");
  // 9 brouillons justes sur 18, sous le seuil de 14 écrit avant les appels : pas conseillé.
  expect(compteRendu?.detail.fr).toStartWith("9 brouillons justes sur 18");
  expect(compteRendu?.detail.en).toStartWith("9 right drafts out of 18");
  // La ligne du sélecteur dit la limite, pas seulement l'essai.
  expect(modeleVerifie("mistral-large-4-0")?.usage.fr).toContain(
    "un brouillon sur deux était à corriger",
  );
  const page = await Bun.file(
    new URL("../docs/guide/modeles.md", import.meta.url),
  ).text();
  const choisir = page.slice(page.indexOf("## Choisir pour sa tâche"));
  expect(choisir.replace(/\s+/g, " ")).toContain(
    "Mistral Large 4 : 9 brouillons justes sur 18",
  );
});

test("#1831 : chaque modèle dit s'il lit une image, avec le même compte dans le registre et le guide", async () => {
  const page = (
    await Bun.file(new URL("../docs/guide/modeles.md", import.meta.url)).text()
  ).replace(/\s+/g, " ");
  const choisir = page.slice(page.indexOf("## Choisir pour sa tâche"));
  // La règle écrite avant les appels : vérifiée à partir de 14 sur 15, sans succès sous 8.
  for (const [id, nom, etat, justes] of [
    ["zai-glm-5-4", "GLM-5.4", "verifiee", "15 réponses justes sur 15"],
    ["mistral-large-4-0", "Mistral Large 4", "limite", "11 sur 15"],
    ["mistral-small-2603", "Mistral Small 4", "echouee", "6 sur 15"],
  ] as const) {
    const image = modeleVerifie(id)?.verifications.find(
      (verification) => verification.capacite === "images",
    );
    expect(image).toMatchObject({
      etat,
      le: "2026-12-22",
      version: "a2d4998e",
    });
    expect(image?.preuve).toContain("/issues/1831#issuecomment-");
    const compte = justes.split(" ")[0];
    expect(image?.detail.fr).toStartWith(`${compte} réponses justes sur 15`);
    expect(image?.detail.en).toStartWith(`${compte} right answers out of 15`);
    expect(choisir).toContain(`${nom} : ${justes}`);
  }
  // La ligne du sélecteur prévient avant qu'on confie un tableau en image à Small 4.
  expect(modeleVerifie("mistral-small-2603")?.usage.fr).toContain(
    "il s'est trompé en lisant un tableau en image",
  );
  // 4 réponses sur 15 à corriger : la ligne de Large 4 le dit, pas seulement l'essai.
  expect(modeleVerifie("mistral-large-4-0")?.usage.fr).toContain(
    "sur des images jointes : environ une réponse sur quatre était à corriger",
  );
});

test("#1825 : GLM-5.4 porte le compte de la demande actuelle, le même dans le registre, le guide et la démonstration", async () => {
  const glm = modeleVerifie("zai-glm-5-4");
  const compteRendu = glm?.verifications.find(
    (verification) => verification.capacite === "compte-rendu",
  );
  expect(compteRendu).toMatchObject({ etat: "limite", le: "2026-12-22" });
  expect(compteRendu?.preuve).toContain("/issues/1825#issuecomment-");
  // La demande actuelle en tête, toutes mesures réunies ensuite : l'ordre écrit avant les appels.
  expect(compteRendu?.detail.fr).toStartWith("13 brouillons justes sur 18");
  expect(compteRendu?.detail.fr).toContain("41 sur 53");
  expect(compteRendu?.detail.en).toStartWith("13 right drafts out of 18");
  expect(compteRendu?.detail.en).toContain("41 out of 53");
  // La ligne du sélecteur dit ce qu'il faut relire : qui peut recevoir le compte rendu.
  expect(glm?.usage.fr).toContain("un brouillon sur quatre était à corriger");
  expect(glm?.usage.fr).toContain("qui peut le recevoir");
  for (const nom of ["modeles", "demonstration"]) {
    const page = (
      await Bun.file(new URL(`../docs/guide/${nom}.md`, import.meta.url)).text()
    ).replace(/\s+/g, " ");
    // Le compte est celui de GLM-5.4, pas celui d'un autre modèle de la page.
    expect([
      nom,
      /GLM-5\.4[^#]{0,120}13 brouillons justes sur 18/.test(page),
    ]).toEqual([nom, true]);
    expect([nom, page.includes("41 sur 53")]).toEqual([nom, true]);
  }
});
