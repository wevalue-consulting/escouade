// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Glob } from "bun";
import { productSubtitle, shownSubtitle } from "@/lib/agents/subtitle";
import { appConfig } from "@/lib/generated/application-config";
import { setLocale } from "@/lib/i18n";
import { deProduit, PRODUCT, queProduit } from "@/lib/product-name";

/*
 * Escouade (#121) : le texte de l'interface cite le nom du produit que donne le paquet
 * (`appConfig.brand.productName`), dans les deux langues, et jamais « OpenBot » ni « Escouade » en
 * dur : un paquet renommé se lirait sous un autre nom que le sien.
 */

afterEach(() => setLocale("en"));

test("le nom cité est celui du paquet", () => {
  expect(PRODUCT).toBe(appConfig.brand.productName);
});

describe("« de » et « que » devant le nom du produit", () => {
  test("s'élident devant une voyelle, accentuée ou non", () => {
    expect(deProduit("Escouade")).toBe("d'Escouade");
    expect(queProduit("Escouade")).toBe("qu'Escouade");
    expect(deProduit("Équipage")).toBe("d'Équipage");
    expect(queProduit("Ulysse")).toBe("qu'Ulysse");
  });

  test("restent entiers devant une consonne, et devant un « h »", () => {
    expect(deProduit("Brigade")).toBe("de Brigade");
    expect(queProduit("Brigade")).toBe("que Brigade");
    expect(deProduit("Hermès")).toBe("de Hermès");
    expect(queProduit("Hermès")).toBe("que Hermès");
  });

  test("portent par défaut sur le nom du paquet", () => {
    expect(deProduit()).toBe(deProduit(PRODUCT));
    expect(queProduit()).toBe(queProduit(PRODUCT));
  });
});

/*
 * La fiche « Nouveau collègue IA » écrit le sous-titre d'un collègue IA qui tourne ici dans la
 * langue de qui le crée, et le serveur garde chaque forme dans la sienne. Chacun le lit dans la
 * langue de son interface.
 */
describe("le sous-titre d'un collègue IA qui tourne ici", () => {
  test("se lit dans la langue de l'interface, quelle que soit celle où il a été écrit", () => {
    const written = [`Powered by ${PRODUCT}`, `Fonctionne avec ${PRODUCT}`];
    setLocale("fr");
    expect(productSubtitle()).toBe(`Fonctionne avec ${PRODUCT}`);
    for (const title of written)
      expect(shownSubtitle(title)).toBe(`Fonctionne avec ${PRODUCT}`);
    setLocale("en");
    expect(productSubtitle()).toBe(`Powered by ${PRODUCT}`);
    for (const title of written)
      expect(shownSubtitle(title)).toBe(`Powered by ${PRODUCT}`);
  });

  test("garde les mots de la personne, et le nom d'un framework", () => {
    setLocale("fr");
    expect(shownSubtitle(`Powered by ${PRODUCT}, relu par Camille`)).toBe(
      `Powered by ${PRODUCT}, relu par Camille`,
    );
    expect(shownSubtitle("Powered by LangChain")).toBe("Powered by LangChain");
  });
});

/*
 * Les fichiers de `app/src` qui citent encore un nom de produit en dur, hors commentaires et
 * imports, et combien de lignes : chacun pour une raison écrite ici. Une ligne de plus dans l'un
 * d'eux, ou un fichier de plus, fait échouer ce test ; une de moins aussi, pour que la liste reste
 * vraie.
 */
const NAMED_IN_SOURCE: Record<string, [lines: number, reason: string]> = {
  // L'application de bureau s'appelle OpenBot (décision de #118) : ses pages, ses fenêtres et ses
  // autorisations système la nomment.
  "components/approvals/settings.tsx": [2, "l'application de bureau"],
  "components/desktop/desktop-return.tsx": [4, "l'application de bureau"],
  "components/layout/update-banner.tsx": [1, "ses mises à jour"],
  "components/manage/computers-page.tsx": [8, "l'application de bureau"],
  "components/settings/ai-connection.tsx": [3, "sa fenêtre de configuration"],
  "components/settings/browsers/connected-browsers.tsx": [1, "OpenBot Desktop"],
  "components/settings/usage-data.tsx": [6, "ses données d'utilisation"],
  "lib/desktop/mutations.ts": [2, "ses services"],
  "lib/desktop/part-names.ts": [1, "ses services"],
  "lib/desktop/queries.ts": [3, "sa version et ses erreurs"],
  "lib/dictation/live.ts": [6, "ses autorisations système"],
  "lib/folders/folder-steps.ts": [2, "l'application de bureau"],
  "routes/_authed/settings/this-computer.tsx": [
    17,
    "sa page « Cet ordinateur »",
  ],
  // L'extension Recorder (l'Enregistreur) garde son nom (#118).
  "components/browser/browser-nav-item.tsx": [2, "l'Enregistreur"],
  "components/settings/browsers/this-browser.tsx": [9, "l'Enregistreur"],
  "lib/browser/mutations.ts": [2, "l'Enregistreur"],
  "lib/recorder/mutations.ts": [2, "l'Enregistreur"],
  "routes/_authed/settings/browsers.tsx": [2, "l'Enregistreur"],
  // L'application mobile, retirée par #21.
  "components/settings/devices.tsx": [2, "l'application mobile"],
  // L'offre d'hébergement de l'amont, et sa marque.
  "components/layout/self-host-banner.tsx": [3, "l'offre de l'amont"],
  "components/edition/brand-name.tsx": [1, "la marque de l'amont"],
  // Pour qui lit la console, pas pour la personne.
  "lib/copilot/stopped-turn.ts": [1, "un message de console"],
  "main.tsx": [1, "une erreur de développement"],
};

const SOURCE = new URL("../src/", import.meta.url);
const MENTION = /\b(?:OpenBot|Escouade)\b/;
const COMMENT = /^(?:\/\/|\*|\/\*|\{\/\*)/;
const IMPORT = /^import\b|^\} from /;

test("aucun texte de l'interface ne cite un nom de produit en dur, hors les exceptions écrites", () => {
  const found: Record<string, number> = {};
  for (const file of new Glob("**/*.{ts,tsx}").scanSync(
    fileURLToPath(SOURCE),
  )) {
    const path = file.replaceAll("\\", "/");
    if (path.startsWith("lib/generated/") || path.endsWith(".gen.ts")) continue;
    const lines = readFileSync(new URL(path, SOURCE), "utf8")
      .split("\n")
      .filter((line) => {
        const code = line.trim();
        return !COMMENT.test(code) && !IMPORT.test(code) && MENTION.test(line);
      });
    if (lines.length > 0) found[path] = lines.length;
  }
  expect(found).toEqual(
    Object.fromEntries(
      Object.entries(NAMED_IN_SOURCE).map(([path, [lines]]) => [path, lines]),
    ),
  );
}, 30_000);
