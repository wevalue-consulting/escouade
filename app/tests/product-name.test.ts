// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Glob } from "bun";
import { productSubtitle, shownSubtitle } from "@/lib/agents/subtitle";
import { setLocale } from "@/lib/i18n";
import { managePaths } from "@/lib/manage-paths";
import { deProduit, PRODUCT, queProduit } from "@/lib/product-name";

/*
 * Escouade (#121) : le texte de l'interface cite le nom du produit que donne le paquet
 * (`appConfig.brand.productName`), dans les deux langues, et jamais « OpenBot » ni « Escouade » en
 * dur : un paquet renommé se lirait sous un autre nom que le sien.
 */

afterEach(() => setLocale("en"));

describe("« de » et « que » devant le nom du produit", () => {
  test("s'élident devant une voyelle, accentuée ou non", () => {
    expect(deProduit("Escouade")).toBe("d'Escouade");
    expect(queProduit("Escouade")).toBe("qu'Escouade");
    expect(deProduit("Équipage")).toBe("d'Équipage");
    expect(queProduit("Ulysse")).toBe("qu'Ulysse");
    expect(deProduit("Yvelines")).toBe("d'Yvelines");
  });

  test("restent entiers devant une consonne, et devant un « h »", () => {
    expect(deProduit("Brigade")).toBe("de Brigade");
    expect(queProduit("Brigade")).toBe("que Brigade");
    expect(deProduit("Hermès")).toBe("de Hermès");
    expect(queProduit("Hermès")).toBe("que Hermès");
    // Un « y » devant une voyelle se prononce comme une consonne.
    expect(deProduit("Yahoo")).toBe("de Yahoo");
    expect(queProduit("Yoda")).toBe("que Yoda");
  });

  test("portent par défaut sur le nom du paquet", () => {
    expect(deProduit()).toBe(deProduit(PRODUCT));
    expect(queProduit()).toBe(queProduit(PRODUCT));
  });

  /*
   * Les pages des applications nomment le produit dans l'édition personnelle, et « ce déploiement »
   * dans celle d'équipe : « les journaux d'Escouade », « les journaux de ce déploiement ».
   */
  test("suivent le nom des pages des applications, dans chaque édition", () => {
    expect(managePaths("personal").deDeploymentName).toBe(deProduit(PRODUCT));
    expect(managePaths("personal").queDeploymentName).toBe(queProduit(PRODUCT));
    expect(managePaths("team").deDeploymentName).toBe("de ce déploiement");
    expect(managePaths("team").queDeploymentName).toBe("que ce déploiement");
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
  "components/settings/ai-connection.tsx": [
    5,
    "sa section « Modèle d'IA » et sa fenêtre de configuration",
  ],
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

function sourceFiles(): [path: string, text: string][] {
  return [...new Glob("**/*.{ts,tsx}").scanSync(fileURLToPath(SOURCE))]
    .map((file) => file.replaceAll("\\", "/"))
    .filter(
      (path) => !path.startsWith("lib/generated/") && !path.endsWith(".gen.ts"),
    )
    .map((path) => [path, readFileSync(new URL(path, SOURCE), "utf8")]);
}

const MENTION = /\b(?:OpenBot|Escouade)\b/;
const COMMENT = /^(?:\/\/|\*|\/\*|\{\/\*)/;
const IMPORT = /^import\b|^\} from /;

test("aucun texte de l'interface ne cite un nom de produit en dur, hors les exceptions écrites", () => {
  const found: Record<string, number> = {};
  for (const [path, text] of sourceFiles()) {
    const lines = text.split("\n").filter((line) => {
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

/*
 * « de » ou « que » écrit en entier devant un nom de produit interpolé : « les journaux de
 * Escouade ». Le texte français passe par `deProduit()`, `queProduit()` ou leurs pendants de
 * `managePaths`.
 */
const UNELIDED =
  /\b(?:de|que) \$\{[^}]*\b(?:PRODUCT|deploymentName|productName)\b[^}]*\}/i;

test("le français n'écrit pas « de » ni « que » en entier devant le nom du produit", () => {
  const found = sourceFiles().flatMap(([path, text]) =>
    text
      .split("\n")
      .flatMap((line, index) =>
        UNELIDED.test(line) ? [`${path}:${index + 1}`] : [],
      ),
  );
  expect(found).toEqual([]);
}, 30_000);
