// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_NAME,
  setProductName,
} from "@openbot/shared/product-name";
import { writerPrompt as capabilityWriterPrompt } from "../src/admin/capability-translate";
import {
  readerPrompt as networkReaderPrompt,
  writerPrompt as networkWriterPrompt,
} from "../src/admin/network-translate";
import { readingPrompt as guidanceReadingPrompt } from "../src/approvals/reviewer-guidance";
import { writerPrompt as ruleWriterPrompt } from "../src/approvals/rule-translate";
import {
  askPrompt,
  readingPrompt as auditReadingPrompt,
} from "../src/audit-ask";
import { domainRefusalMessage } from "../src/auth/email-domain";
import { personBrowserLabel } from "../src/browser/person";
import {
  readerPrompt as policyReaderPrompt,
  writerPrompt as policyWriterPrompt,
} from "../src/computer/policy-translate";
import { CATALOGUE } from "../src/plugins/catalogue";
import { writerPrompt as grantWriterPrompt } from "../src/plugins/grant-translate";
import {
  crossSiteRefusal,
  singleUserHostRefusal,
  singleUserMachineRefusal,
} from "../src/request-trust";
import { parsePrompt } from "../src/what-if";

/**
 * Escouade (#118) : les restes de #115. Les consignes des assistants d'administration, les refus de
 * l'authentification et de `request-trust.ts`, les refus Entra, l'édition personnelle, le libellé du
 * navigateur d'une personne et le fournisseur des Routines nomment le produit du paquet
 * (`tenant.product_name`), et plus jamais OpenBot.
 *
 * Même méthode que `identite-produit.test.ts` : le produit s'appelle ici « Brigade », ni Escouade ni
 * OpenBot. Un texte qui dirait encore l'un des deux montre une phrase oubliée, ou un texte figé à
 * l'import (voir `shared/product-name.ts`).
 */

beforeEach(() => setProductName("Brigade"));
afterEach(() => setProductName(DEFAULT_PRODUCT_NAME));

/** Le texte nomme Brigade, et ni OpenBot ni Escouade. */
function namesBrigade(text: string) {
  expect(text).toContain("Brigade");
  expect(text).not.toContain("OpenBot");
  expect(text).not.toContain("Escouade");
}

/** Le texte ne nomme aucun produit : ni Brigade, ni OpenBot, ni Escouade. */
function namesNoProduct(text: string) {
  expect(text).not.toMatch(/Brigade|OpenBot|Escouade/);
}

describe("les consignes des assistants d'administration nomment le produit du paquet", () => {
  test("droits", () => {
    namesBrigade(
      capabilityWriterPrompt("Les stagiaires n'ont pas de collègue IA.", {
        rows: [],
        groups: [],
        ungrouped: 0,
      }),
    );
  });

  test("liste d'adresses du réseau", () => {
    namesBrigade(networkWriterPrompt("Seulement service-public.fr."));
    namesBrigade(networkReaderPrompt("allowlist", []));
  });

  test("consigne de la revue automatique", () => {
    namesBrigade(guidanceReadingPrompt("Refuser tout envoi de courriel."));
  });

  test("règles d'approbation", () => {
    namesBrigade(
      ruleWriterPrompt("Demander avant tout envoi.", { apps: [], bots: [] }),
    );
  });

  test("règle de limite", () => {
    namesBrigade(policyWriterPrompt("Pas de téléchargement."));
    namesBrigade(policyReaderPrompt("action.kind == 'download'", "deny"));
  });

  test("actions d'une application", () => {
    namesBrigade(
      grantWriterPrompt("Lire seulement.", {
        id: "docs",
        title: "Docs",
        tools: [],
      }),
    );
  });

  test("question au journal d'audit, déclencheur « déploiement » compris", () => {
    const prompt = askPrompt(
      "Qu'a fait le déploiement au démarrage ?",
      { bots: [], people: [], apps: [], tools: [], rules: [] },
      { now: new Date("2026-12-04T10:00:00Z"), timeZone: "Europe/Paris" },
    );
    namesBrigade(prompt);
    // `INITIATORS.deployment`, une constante de module lue à l'appel.
    expect(prompt).toContain("Brigade itself, at start-up");
    namesBrigade(auditReadingPrompt(["Started by any of: x"], "Europe/Paris"));
  });

  test("« et si » : la question d'un admin", () => {
    namesBrigade(
      parsePrompt("Ada peut-elle envoyer un courriel ?", {
        bots: [],
        people: [],
        groups: [],
        apps: [],
      }),
    );
  });
});

describe("les refus nomment le produit du paquet, ou aucun", () => {
  test("domaine de courriel refusé", () => {
    namesBrigade(domainRefusalMessage());
  });

  test("requête d'un autre site, ou à une adresse inconnue", () => {
    namesBrigade(crossSiteRefusal());
    expect(crossSiteRefusal()).toBe(
      "Brigade only takes this from its own pages. Open Brigade and try again there.",
    );
    namesBrigade(singleUserHostRefusal());
    namesNoProduct(singleUserMachineRefusal());
  });
});

describe("noms montrés à une personne", () => {
  test("le navigateur d'une personne porte le nom du produit", () => {
    expect(personBrowserLabel()).toBe("Brigade browser");
  });

  test("les Routines viennent du produit, lu à l'appel malgré le catalogue figé", () => {
    const routines = CATALOGUE.find((entry) => entry.key === "routines");
    expect(routines?.vendor).toBe("Brigade");
    expect(JSON.parse(JSON.stringify(routines)).vendor).toBe("Brigade");
    setProductName("Escadron");
    expect(routines?.vendor).toBe("Escadron");
  });
});

/**
 * Garde-fou : dans les fichiers de #118, aucune ligne de code (hors commentaires) ne dit OpenBot.
 * Une phrase ajoutée plus tard avec l'ancien nom échoue ici. Les identifiants (`OpenBotRole`) ne
 * comptent pas, ni l'adresse de la documentation d'origine.
 */
const REPO = join(import.meta.dir, "..", "..");
const FILES = [
  "server/src/admin/capabilities.ts",
  "server/src/admin/capability-changes.ts",
  "server/src/admin/capability-translate.ts",
  "server/src/admin/network-routes.ts",
  "server/src/admin/network-translate.ts",
  "server/src/approvals/reviewer-guidance.ts",
  "server/src/approvals/rule-check.ts",
  "server/src/approvals/rule-translate.ts",
  "server/src/audit-ask.ts",
  "server/src/auth/email-domain.ts",
  "server/src/auth/entra.ts",
  "server/src/auth/index.ts",
  "server/src/auth/organization.ts",
  "server/src/browser/person.ts",
  "server/src/computer/policy-translate.ts",
  "server/src/plugins/catalogue.ts",
  "server/src/plugins/grant-translate.ts",
  "server/src/plugins/key-guides.ts",
  "server/src/plugins/personal-defaults.ts",
  "server/src/plugins/plugin-store/context.ts",
  "server/src/request-trust.ts",
  "server/src/what-if-check.ts",
  "server/src/what-if.ts",
];

test.each(FILES)("%s ne dit plus OpenBot", (file) => {
  const said = readFileSync(join(REPO, file), "utf8")
    .split("\n")
    .map((line, index) => ({ line, at: index + 1 }))
    .filter(({ line }) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .filter(({ line }) => /\bOpenBot\b/.test(line))
    .filter(({ line }) => !line.includes("github.com/CopilotKit/OpenBot"))
    .map(({ line, at }) => `${file}:${at}: ${line.trim()}`);
  expect(said).toEqual([]);
});
