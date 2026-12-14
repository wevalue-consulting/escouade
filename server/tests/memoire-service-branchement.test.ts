// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #629 : le magasin de la mémoire que `index.ts` construit lit les services du tour par le magasin
 * des applications, comme celui de l'essai à deux comptes
 * (`cloisonnement-deux-services.integration.test.ts`).
 *
 * Sans ce branchement, le magasin traite l'instance comme sans services déclarés : un fait observé
 * ne porterait aucun service, et resterait rendu après un changement de service. L'essai construit
 * son propre magasin, et `index.ts` ne se lance pas dans un test : il démarre tout le serveur. Le
 * branchement est donc lu dans sa source, comme `isole-publie-branchement.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { stripComments } from "./support/source-scan";

const source = stripComments(
  await Bun.file(resolve(import.meta.dir, "../src/index.ts")).text(),
);

describe("#629 : la mémoire du serveur lit les services du tour", () => {
  test("index.ts donne au magasin de la mémoire les services du magasin des applications", () => {
    // #8 : le rappel par sens suit les services, dans le même objet.
    expect(source).toMatch(
      /const personalMemoryStore = createMemoryStore\(database, \{\s*servicesOfTurn: pluginStore\.servicesOfTurn,\s*rappelParSens,?\s*\}\);/,
    );
  });

  test("index.ts ne construit pas d'autre magasin de la mémoire", () => {
    expect(source.match(/\bcreateMemoryStore\s*\(/g)).toHaveLength(1);
  });
});
