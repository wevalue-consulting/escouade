// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { parentAccessLine } from "../src/plugins/lasuite-docs";
import { folderAccessLine } from "../src/plugins/lasuite-drive";

/*
 * Escouade (#760) : la ligne « Visible de… » de la carte de validation, pour un document Docs créé
 * sous un parent et un fichier déposé dans un dossier. Quand La Suite ne donne pas le nombre des
 * accès nommés, la ligne disait « Visible de des accès nommés » : « de » suit maintenant la règle
 * commune (#557), « Visible d'accès nommés », et reste « de » devant un nombre.
 */
const OUTILS = [
  {
    outil: "Docs",
    ligne: (reach: string, count?: number) =>
      parentAccessLine({
        computed_link_reach: reach,
        nb_accesses_ancestors: count,
      }),
  },
  {
    outil: "Fichiers",
    ligne: (reach: string, count?: number) =>
      folderAccessLine({ computed_link_reach: reach, nb_accesses: count }),
  },
];

for (const { outil, ligne } of OUTILS)
  describe(`la visibilité d'un parent dans ${outil}`, () => {
    test("sans nombre d'accès, « de » s'élide devant « accès »", () => {
      const inconnu = `Visible d'accès nommés dont ${outil} n'a pas donné le nombre`;
      expect(ligne("restricted")).toBe(`${inconnu}, et d'eux seuls.`);
      expect(ligne("authenticated")).toBe(
        `${inconnu}, et de toute personne connectée qui a le lien.`,
      );
      expect(ligne("public")).toBe(
        `${inconnu}, et de toute personne qui a le lien, même sans compte.`,
      );
      expect(ligne("autre")).toBe(
        `${inconnu} ; ${outil} n'a pas dit qui d'autre a accès par le lien.`,
      );
      for (const reach of ["restricted", "authenticated", "public", "autre"])
        expect(ligne(reach)).not.toContain("de des");
    });

    test("avec un nombre, « de » reste devant le chiffre", () => {
      expect(ligne("restricted", 1)).toBe(
        "Visible de 1 accès nommé (une personne ou une équipe), et de lui seul.",
      );
      expect(ligne("authenticated", 3)).toBe(
        "Visible de 3 accès nommés (personnes ou équipes), et de toute personne connectée qui a le lien.",
      );
    });
  });
