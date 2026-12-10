// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#205) : Google Drive et Notion ne sont offerts que si l'exploitant les nomme dans
 * `OPENBOT_CATALOGUE_APPS`. Une suite qui s'en sert sans tester cette règle les ouvre pour elle
 * seule : la variable est posée avant ses tests et remise telle qu'elle était après, pour ne pas
 * ouvrir les applications d'une autre suite lancée dans le même processus.
 *
 * La règle elle-même est tenue par `applications-ouvertes-par-l-exploitant.test.ts`, qui ne
 * l'appelle pas.
 */
import { afterAll, beforeAll } from "bun:test";
import { CATALOGUE_APPS_VARIABLE } from "../../src/plugins/catalogue";

/** Ouvre Google Drive et Notion pendant les tests du fichier qui l'appelle, à son premier niveau. */
export function ouvrirGoogleDriveEtNotion(): void {
  let avant: string | undefined;
  beforeAll(() => {
    avant = process.env[CATALOGUE_APPS_VARIABLE];
    process.env[CATALOGUE_APPS_VARIABLE] = "google-drive,notion";
  });
  afterAll(() => {
    if (avant === undefined) delete process.env[CATALOGUE_APPS_VARIABLE];
    else process.env[CATALOGUE_APPS_VARIABLE] = avant;
  });
}
