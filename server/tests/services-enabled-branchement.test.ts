// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #772, suite de #631 : `index.ts` dit au bureau des relais, aux conversations de groupe et au lecteur
 * du registre si l'instance déclare des services.
 *
 * Sans ce branchement, chacun traite l'instance comme sans services, et le registre garde ou rend de
 * nouveau le texte des relais. `servicesEnabled` est facultatif : l'oublier ne se voit pas aux types.
 * `index.ts` ne se lance pas dans un test : il démarre tout le serveur. Le branchement est donc lu dans
 * sa source, comme `memoire-service-branchement.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { stripComments } from "./support/source-scan";

const source = stripComments(
  await Bun.file(resolve(import.meta.dir, "../src/index.ts")).text(),
);

/** Les propriétés données à `appel(…{ … })`, au premier niveau de son dernier objet, une par ligne. */
function proprietesDe(appel: string): string[] {
  const debut = source.indexOf(`${appel}({\n`);
  expect(debut).toBeGreaterThan(-1);
  // Une seule construction : une autre, sans services, échapperait à la lecture.
  expect(source.indexOf(`${appel}(`, debut + 1)).toBe(-1);
  // Le format du dépôt (biome) ferme l'appel en début de ligne, et met ses propriétés à deux espaces.
  const fin = source.indexOf("\n});", debut);
  return source
    .slice(debut, fin)
    .split("\n")
    .filter((ligne) => /^ {2}\S/.test(ligne))
    .map((ligne) => ligne.trim());
}

describe("#772 : le serveur dit s'il a des services à ce qui écrit et lit les relais", () => {
  test("il le lit de la configuration", () => {
    expect(source).toMatch(
      /^const servicesEnabled = Boolean\(config\.services\?\.length\);$/m,
    );
  });

  for (const appel of [
    "const handoffDesk = createHandoffDesk",
    "const groupConversations = createGroupConversations",
  ])
    test(appel.split(" ").at(-1) ?? appel, () => {
      expect(proprietesDe(appel)).toContain("servicesEnabled,");
    });

  test("createAuditReader, le seul lecteur du registre", () => {
    expect(source.match(/\bcreateAuditReader\(/g)).toHaveLength(1);
    expect(source).toMatch(
      /createAuditReader\(database, \{ servicesEnabled \}\)/,
    );
  });
});
