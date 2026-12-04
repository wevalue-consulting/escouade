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
  describeFilters,
} from "../src/audit-ask";
import { domainRefusalMessage } from "../src/auth/email-domain";
import { personBrowserLabel } from "../src/browser/person";
import {
  readerPrompt as policyReaderPrompt,
  writerPrompt as policyWriterPrompt,
} from "../src/computer/policy-translate";
import { CATALOGUE, catalogueOffered } from "../src/plugins/catalogue";
import { writerPrompt as grantWriterPrompt } from "../src/plugins/grant-translate";
import { fieldsForPerson } from "../src/plugins/key-guides";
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
    namesBrigade(networkReaderPrompt("allowlist_only", []));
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

  test("filtres du registre : « lancé par le déploiement » nomme le produit", () => {
    // `STARTERS.deployment`, l'autre constante de module lue à l'appel.
    const lines = describeFilters(
      { initiatorKind: ["deployment"] },
      { bots: {}, people: {}, apps: {}, rules: {} },
      "Europe/Paris",
    );
    expect(lines).toContain("Started by any of: Brigade itself");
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

  test.each(["Exa", "Parallel", "Firecrawl", "SearXNG"])(
    "un produit nommé %s ne ferme pas les Routines, qui ne sont pas un fournisseur de recherche",
    (name) => {
      setProductName(name);
      const routines = CATALOGUE.find((entry) => entry.key === "routines");
      if (!routines) throw new Error("le catalogue n'a plus les Routines");
      expect(routines.vendor).toBe(name);
      expect(catalogueOffered(routines, {})).toBe(true);
    },
  );

  test("l'aide d'une clé dit le nom du produit tel quel, même avec un « $ »", () => {
    setProductName("Brigade $& $1");
    const [field] = fieldsForPerson("instantly", [
      {
        name: "generic_api_key",
        label: "Instantly API Key",
        help: "Your Instantly API key — lets Composio access your campaigns.",
        required: true,
        secret: true,
      },
    ]);
    expect(field?.help).toBe(
      "Your Instantly API key — lets Brigade $& $1 access your campaigns.",
    );
  });
});

/**
 * Garde-fou : dans les fichiers de #118, aucune ligne de code (hors commentaires) ne dit OpenBot, ni
 * Escouade. Un « Escouade » écrit en dur passerait tous les tests lancés sous le nom par défaut : il
 * serait faux pour un paquet renommé. Les identifiants (`OpenBotRole`) ne comptent pas, ni l'adresse
 * de la documentation d'origine.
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

test.each(FILES)("%s ne dit ni OpenBot ni Escouade en dur", (file) => {
  const said = readFileSync(join(REPO, file), "utf8")
    .split("\n")
    .map((line, index) => ({ line, at: index + 1 }))
    .filter(({ line }) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .filter(({ line }) => /\b(OpenBot|Escouade)\b/.test(line))
    .filter(({ line }) => !line.includes("github.com/CopilotKit/OpenBot"))
    .map(({ line, at }) => `${file}:${at}: ${line.trim()}`);
  expect(said).toEqual([]);
});
