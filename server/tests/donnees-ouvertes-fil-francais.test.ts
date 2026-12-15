// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1537) : chaque outil de l'application « Données ouvertes » se dit en français dans le
 * fil. Dépliée, la ligne « Utilisé Données ouvertes » montrait « Search datasets », « Get dataset »,
 * « Query table » à une personne qui lit l'interface en français, au deuxième temps de la
 * démonstration (#1348).
 *
 * Tenu ici, à côté de la liste des outils que sert le serveur (`listTools`) : un outil ajouté à
 * l'application sans son libellé dans `READ_STEPS_FR` (`shared/tool-name-fr.ts`) fait échouer ce
 * test, au lieu de s'afficher en anglais.
 */
import { describe, expect, test } from "bun:test";
import { readToolName } from "@openbot/shared/tool-name";
import { READ_STEPS_FR } from "@openbot/shared/tool-name-fr";
import {
  listTools,
  OUTILS_DONNEES_OUVERTES,
} from "../src/plugins/donnees-ouvertes";

const APPLICATION = "donnees-ouvertes";

describe("#1537. Les appels de Données ouvertes dans le fil", () => {
  test("chaque outil servi a son libellé français, et rien d'autre de l'application n'en a", async () => {
    const servis = (await listTools()).map((tool) => tool.name).sort();
    expect(servis).toEqual(Object.values(OUTILS_DONNEES_OUVERTES).sort());
    const traduits = [...READ_STEPS_FR.keys()]
      .filter((name) => name.startsWith(`mcp__${APPLICATION}__`))
      .map((name) => name.slice(`mcp__${APPLICATION}__`.length))
      .sort();
    expect(traduits).toEqual(servis);
  });

  test("en français, l'étape dit ce qu'elle fait et nomme l'application ; en anglais, rien ne change", async () => {
    for (const { name } of await listTools()) {
      const appel = `mcp__${APPLICATION}__${name}`;
      const fr = readToolName(appel, false, "fr");
      expect(fr.detail).toBe("Données ouvertes");
      expect(fr.label).toBe(READ_STEPS_FR.get(appel) ?? "");
      // Pendant l'appel, le même libellé : la ligne ne change pas de mots à l'arrivée du résultat.
      expect(readToolName(appel, true, "fr")).toEqual(fr);
      // L'anglais garde le nom de l'outil mis en mots.
      expect(readToolName(appel).label).not.toBe(fr.label);
      expect(readToolName(appel).detail).toBe("Données ouvertes");
    }
  });
});
