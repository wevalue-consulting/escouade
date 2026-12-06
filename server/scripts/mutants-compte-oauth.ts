// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { jouerLesMutants, type Mutant } from "./support/mutants";

/**
 * #74 : au retour d'un consentement, le compte rendu par le fournisseur doit être celui de la personne
 * d'Escouade. Chaque mutant enfreint une règle de cette vérification ; une suite au moins doit rougir.
 *
 * `TEST_DATABASE_URL=… bun server/scripts/mutants-compte-oauth.ts` depuis la racine (des numéros en
 * arguments pour n'en jouer que certains).
 */

const ROUTE_SUITE = "server/tests/oauth-callback-account.test.ts";
const STORE_SUITE = "server/tests/oauth-account-refused.integration.test.ts";
const APP_SUITE = "app/tests/connected-accounts-oneshot-params.test.tsx";
const OUTCOME_SUITE = "app/tests/audit-outcome.test.ts";

const NEEDS_DATABASE = new Set([STORE_SUITE]);

const CHECK = "server/src/plugins/account-check.ts";
const CALLBACK = "server/src/plugins/route-groups/oauth-callback.ts";
const OAUTH = "server/src/plugins/oauth.ts";
const DOCS = "server/src/plugins/lasuite-docs.ts";
const DRIVE = "server/src/plugins/google-drive-rest.ts";
const MCP = "server/src/plugins/mcp.ts";
const CATALOGUE = "server/src/plugins/catalogue.ts";
const STORE = "server/src/plugins/plugin-store/connections.ts";
const SCREEN = "app/src/routes/_authed/_app/connections.index.tsx";
const OUTCOME = "app/src/lib/audit/outcome.ts";

const MUTANTS: Mutant[] = [
  {
    name: "le compte d'une autre personne est rangé",
    group: "comparaison",
    file: CHECK,
    from: '    ? null\n    : "another_account";\n',
    to: "    ? null\n    : null;\n",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un fournisseur qui ne dit pas le compte laisse ranger le jeton",
    group: "comparaison",
    file: CHECK,
    from: 'if (!addresses || addresses.length === 0) return "account_unknown";',
    to: "if (!addresses || addresses.length === 0) return null;",
    suites: [ROUTE_SUITE],
  },
  {
    name: "sans jeton d'accès ou sans adresse de la personne, le jeton est rangé sans comparer",
    group: "comparaison",
    file: CHECK,
    from: 'if (person === "" || !input.accessToken) return "account_unknown";',
    to: 'if (person === "" || !input.accessToken) return null;',
    suites: [ROUTE_SUITE],
  },
  {
    name: "la casse et les espaces font refuser son propre compte",
    group: "comparaison",
    file: CHECK,
    from: "const comparable = (address: string) => address.trim().toLowerCase();",
    to: "const comparable = (address: string) => address;",
    suites: [ROUTE_SUITE],
  },
  {
    name: "le retour ne vérifie aucun compte",
    group: "retour",
    file: CALLBACK,
    from: "      if (accountChecked(entry)) {",
    to: "      if (false) {",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un refus n'est pas inscrit au registre",
    group: "retour",
    file: CALLBACK,
    from: "          await store.recordAccountRefused({",
    to: "          void ({",
    suites: [ROUTE_SUITE],
  },
  {
    name: "l'échange du code ne rend pas le jeton d'accès",
    group: "retour",
    file: OAUTH,
    from: "      ? { accessToken: body.access_token }",
    to: "      ? {}",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un fournisseur qui lève laisse ranger le jeton",
    group: "comparaison",
    file: CHECK,
    from: '  } catch {\n    return "account_unknown";\n  }',
    to: "  } catch {\n    return null;\n  }",
    suites: [ROUTE_SUITE],
  },
  {
    name: "Docs n'est plus vérifié",
    group: "fournisseurs",
    file: DOCS,
    from: "export async function accountOf(",
    to: "async function accountOfUnused(",
    suites: [ROUTE_SUITE],
  },
  {
    name: "Google Drive n'est plus vérifié",
    group: "fournisseurs",
    file: DRIVE,
    from: "export async function accountOf(",
    to: "async function accountOfUnused(",
    suites: [ROUTE_SUITE],
  },
  {
    name: "la lecture du compte Google suit les redirections",
    group: "fournisseurs",
    file: DRIVE,
    from: '{ fields: "user(emailAddress)" },\n    "manual",',
    to: '{ fields: "user(emailAddress)" },\n    "follow",',
    suites: [ROUTE_SUITE],
  },
  {
    name: "Notion n'est plus vérifié",
    group: "fournisseurs",
    file: CATALOGUE,
    from: '    accountTool: "notion-get-self",',
    to: "    accountTool: undefined,",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un robot Notion est pris pour la personne",
    group: "fournisseurs",
    file: MCP,
    from: '  if (user?.type !== "person") return null;',
    to: "",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un résultat Notion en erreur est cru",
    group: "fournisseurs",
    file: MCP,
    from: "  if (result.isError === true) return null;",
    to: "",
    suites: [ROUTE_SUITE],
  },
  {
    name: "l'adresse comparée n'est pas celle de la personne",
    group: "magasin",
    file: STORE,
    from: "      return row?.email?.trim() ? row.email : null;",
    to: '      return row?.email?.trim() ? row.email : "quelquun@ministere.example";',
    suites: [STORE_SUITE],
  },
  {
    name: "la page ne dit pas quoi faire quand le compte n'est pas le sien",
    group: "app",
    file: SCREEN,
    from: '      {arrival.outcome === "other-account" ? (',
    to: '      {arrival.outcome === "autre-compte" ? (',
    suites: [APP_SUITE],
  },
  {
    name: "la page du registre dit « Autorisé » pour un consentement refusé",
    group: "app",
    file: OUTCOME,
    from: '  "mcp.account_refused",\n] as const;',
    to: "] as const;",
    suites: [OUTCOME_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
