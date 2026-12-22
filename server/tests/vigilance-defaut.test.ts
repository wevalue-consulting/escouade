// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#132, spec 03 §1) : « Vigilance renforcée » par défaut, réglée par le déploiement.
 *
 * `true` ou `1` l'active, `false` ou `0` la désactive, absente la laisse désactivée comme avant ;
 * toute autre valeur refuse le démarrage, avec la phrase de la spec. Ce que la valeur change pour une
 * personne : `vigilance-defaut.integration.test.ts`.
 */
const defaut = (value: string | undefined) =>
  loadConfig(testEnvironment({ OPENBOT_ASK_BEFORE_CHANGES_DEFAULT: value }))
    .askBeforeChangesDefault;

describe("OPENBOT_ASK_BEFORE_CHANGES_DEFAULT", () => {
  test("true et 1 activent la vigilance par défaut", () => {
    expect(defaut("true")).toBe(true);
    expect(defaut("1")).toBe(true);
  });

  test("false et 0 la désactivent", () => {
    expect(defaut("false")).toBe(false);
    expect(defaut("0")).toBe(false);
  });

  test("absente ou vide, elle reste désactivée, la valeur d'avant la variable", () => {
    expect(defaut(undefined)).toBe(false);
    expect(defaut("")).toBe(false);
    expect(defaut("  ")).toBe(false);
  });

  test("une autre valeur refuse le démarrage, avec la phrase de la spec", () => {
    expect(() => defaut("oui")).toThrow(
      "La valeur “oui” de OPENBOT_ASK_BEFORE_CHANGES_DEFAULT n'est pas reconnue : les valeurs admises sont true, 1, false et 0.",
    );
    // Ni la casse ni un synonyme ne passent : seules les quatre valeurs écrites dans la spec.
    for (const value of ["TRUE", "False", "yes", "on", "2"])
      expect(() => defaut(value)).toThrow(
        `La valeur “${value}” de OPENBOT_ASK_BEFORE_CHANGES_DEFAULT n'est pas reconnue`,
      );
  });

  test("le profil d'une administration l'active", () => {
    const profile = readFileSync(
      new URL("../../.env.souverain.example", import.meta.url),
      "utf8",
    );
    expect(profile).toMatch(/^OPENBOT_ASK_BEFORE_CHANGES_DEFAULT=true$/m);
  });

  /*
   * #84 (reprise de #132) : la valeur lue au démarrage n'agit que si `index.ts` la passe au magasin
   * des validations, ce qu'aucun autre test ne voit : le serveur entier ne démarre pas en test.
   */
  test("index.ts la passe au magasin des validations avec le mode services", () => {
    const source = readFileSync(
      new URL("../src/index.ts", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(
      /createApprovalStore\(database, \{\s*servicesEnabled,\s*askBeforeChangesDefault: config\.askBeforeChangesDefault,\s*gristOrganizationsOf,\s*\}\)/,
    );
  });
});
