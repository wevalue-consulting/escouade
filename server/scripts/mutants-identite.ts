// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'identité (#24, #115) : le nom du produit que le paquet donne, partout où un collègue IA
 * ou une personne le lit, et le sous-titre « Powered by OpenBot » des anciens collègues IA.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-identite.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-identite.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie une ligne, lance les suites qui doivent la tenir, puis remet le fichier
 * octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur
 * d'import ou un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant,
 * si un texte à muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou
 * si un mutant survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit
 * sont annoncés non mesurés, et le script sort en erreur.
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH.
 *
 * Sur le modèle de `mutants-menage-v1.ts`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

const TENANT = "server/tests/tenant-package.test.ts";
const IDENTITY = "server/tests/identite-produit.test.ts";
const OAUTH = "server/tests/plugin-oauth.test.ts";
const HARNESSES = "shared/harnesses.test.ts";
const APP_FRENCH = "app/tests/chemin-francais-24.test.tsx";
const GUARD = "app/tests/interface-en-francais-imports.test.ts";
const ATTACHMENTS = "server/tests/attachment-routes.test.ts";
const VOCABULARY = "server/tests/store-vendor-vocabulary.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([TENANT, ATTACHMENTS, VOCABULARY]);

const PACKAGE = "server/src/tenant-package.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "#115" | "#24";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // #115 : le sous-titre des anciens collègues IA.
  {
    name: "l'ancien sous-titre « Powered by OpenBot » passe tel quel",
    group: "#115",
    file: PACKAGE,
    from: "  if (productName === OPENBOT_HARNESS_NAME) return [];",
    to: "  return [];",
    suites: [TENANT],
  },
  {
    name: "le paquet OpenBot a quand même des sous-titres à réécrire",
    group: "#115",
    file: PACKAGE,
    from: "  if (productName === OPENBOT_HARNESS_NAME) return [];\n",
    to: "",
    suites: [TENANT],
  },
  {
    name: "un sous-titre que la personne a réécrit change aussi",
    group: "#115",
    file: PACKAGE,
    from: "            eq(agentProfiles.title, former),",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "            sql`starts_with(${agentProfiles.title}, ${former})`,",
    suites: [TENANT],
  },
  {
    name: "un collègue IA qui tourne ailleurs change aussi",
    group: "#115",
    file: PACKAGE,
    from: '                    eq(agentTable.type, "built_in"),',
    to: "                    undefined,",
    suites: [TENANT],
  },
  {
    name: "un collègue IA que le paquet déclare change aussi",
    group: "#115",
    file: PACKAGE,
    from: "                      ? notInArray(agentTable.id, declaredAgentIds)",
    to: "                      ? undefined",
    suites: [TENANT],
  },
  {
    name: "le nouveau sous-titre dit un nom figé, pas celui du paquet",
    group: "#115",
    file: PACKAGE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "    [`Powered by ${OPENBOT_HARNESS_NAME}`, `Powered by ${productName}`],",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "    [`Powered by ${OPENBOT_HARNESS_NAME}`, `Powered by Escouade`],",
    suites: [TENANT],
  },
  {
    name: "la graine du collègue IA de départ reprend l'ancienne constante",
    group: "#115",
    file: PACKAGE,
    from: "      : tenantPackage.productName;",
    to: "      : OPENBOT_HARNESS_NAME;",
    suites: [TENANT],
  },
  // #115 : les refus et erreurs d'outils que lit le collègue IA.
  {
    name: "un refus de navigation dit OpenBot",
    group: "#115",
    file: "server/src/computer/target.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "      reason: `That address holds ${productName()}'s own cloud keys, so the Bot can never open it.`,",
    to: "      reason: `That address holds OpenBot's own cloud keys, so the Bot can never open it.`,",
    suites: [IDENTITY],
  },
  {
    name: "un nouvel essai dit OpenBot",
    group: "#115",
    file: "server/src/plugins/transient.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "${productName()} tried it ${tries} times",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "OpenBot tried it ${tries} times",
    suites: [IDENTITY],
  },
  {
    name: "les dossiers disent un nom lu à l'import",
    group: "#115",
    file: "server/src/host-access/tools.ts",
    from: "  const product = productName();",
    to: '  const product = "Escouade";',
    suites: [IDENTITY],
  },
  {
    name: "la mémoire injoignable dit OpenBot",
    group: "#115",
    file: "server/src/memory/types.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "      `This memory is kept in ${productName()}'s backend, which cannot be reached right now. Try again.`,",
    to: "      `This memory is kept in OpenBot's backend, which cannot be reached right now. Try again.`,",
    suites: [IDENTITY],
  },
  {
    name: "le fournisseur OAuth lit OpenBot",
    group: "#115",
    file: "server/src/plugins/oauth.ts",
    from: "        client_name: productName(),",
    to: '        client_name: "OpenBot",',
    suites: [OAUTH],
  },
  {
    name: "une pièce jointe illisible dit OpenBot",
    group: "#115",
    file: "server/src/channels/attachments.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "isn't a file type ${productName()} can read",
    to: "isn't a file type OpenBot can read",
    suites: [ATTACHMENTS],
  },
  {
    name: "le refus d'un nom réservé à une application connectée dit OpenBot",
    group: "#115",
    file: "server/src/plugins/plugin-store/context.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "is an app people connect through ${productName()}, and people",
    to: "is an app people connect through OpenBot, and people",
    suites: [VOCABULARY],
  },
  // #115 : un accesseur redevenu propriété lirait le nom à l'import.
  {
    name: "le navigateur de la personne fige le nom dans son refus",
    group: "#115",
    file: "server/src/browser/routes.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "  get notSetUp() {\n    return `Your browser can't open right now. Ask an admin to check ${productName()}'s setup.`;\n  },",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "  notSetUp: `Your browser can't open right now. Ask an admin to check ${productName()}'s setup.`,",
    suites: [IDENTITY],
  },
  {
    name: "le navigateur d'un collègue IA fige le nom dans son refus",
    group: "#115",
    file: "server/src/browser/bot-browser.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "  get clearedNotFinished() {\n    return `The Bot's browser was cleared, but ${productName()} couldn't finish. Clear it again.`;\n  },",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "  clearedNotFinished: `The Bot's browser was cleared, but ${productName()} couldn't finish. Clear it again.`,",
    suites: [IDENTITY],
  },
  // #115 : les petits points de la revue de #113.
  {
    name: "un sous-titre français ne suit plus le renommage d'un framework",
    group: "#115",
    file: "shared/harnesses.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: '        new RegExp(`(Powered by|Fonctionne avec) ${escaped}(?![\\\\w(])`, "g"),',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: '        new RegExp(`(Powered by) ${escaped}(?![\\\\w(])`, "g"),',
    suites: [HARNESSES],
  },
  {
    name: "les recherches restent en anglais dans l'interface",
    group: "#115",
    file: "app/src/lib/i18n/tool-words.ts",
    from: "  return appNameIn(server, tool, locale());",
    to: "  return appNameIn(server, tool);",
    suites: [APP_FRENCH],
  },
  {
    name: "le garde-fou laisse importer appToolName en anglais",
    group: "#115",
    file: GUARD,
    from: "ownToolAttempt|appToolName)",
    to: "ownToolAttempt)",
    suites: [GUARD],
  },
  // #24 : le chemin français, qui n'avait que des tests en anglais.
  {
    name: "le sous-titre d'un nouveau collègue IA reste en anglais",
    group: "#24",
    file: "app/src/components/agents/new-bot-sheet.tsx",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "    return t(`Fonctionne avec ${product}`, `Powered by ${product}`);",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "    return `Powered by ${product}`;",
    suites: [APP_FRENCH],
  },
  {
    name: "l'indicateur du fil reste en anglais",
    group: "#24",
    file: "app/src/components/channels/chat-transcript.tsx",
    from: '      {t("Réflexion…", "Thinking")}',
    to: '      {"Thinking"}',
    suites: [APP_FRENCH],
  },
];

const RUN_TIMEOUT_MS = 10 * 60 * 1000;

/** Lance les suites ; `failedTests` compte les tests en échec, `ok` dit si la commande a réussi. */
function runSuites(suites: string[]): { ok: boolean; failedTests: number } {
  const run = spawnSync(process.execPath, ["test", ...suites], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const failed = output.match(/^\s*(\d+) fail$/m);
  return {
    ok: run.status === 0,
    failedTests: failed ? Number(failed[1]) : 0,
  };
}

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const only = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0);
const chosen = MUTANTS.map((mutant, index) => ({
  ...mutant,
  n: index + 1,
})).filter((mutant) => only.length === 0 || only.includes(mutant.n));
const measured = chosen.filter(
  (mutant) =>
    database || !mutant.suites.some((suite) => NEEDS_DATABASE.has(suite)),
);

// Chaque texte à muter, une fois exactement, avant de lancer quoi que ce soit.
for (const mutant of measured) {
  const text = readFileSync(join(ROOT, mutant.file), "utf8");
  const count = text.split(mutant.from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.n}. ${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
    );
    process.exit(1);
  }
}

// Les suites passent sans mutant : un mutant « tué » par une suite déjà rouge ne prouve rien.
for (const suite of new Set(measured.flatMap((mutant) => mutant.suites))) {
  const run = runSuites([suite]);
  if (!run.ok) {
    console.error(`${suite} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { n: number; name: string; group: string; killed: boolean }[] =
  [];
for (const mutant of measured) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path);
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    writeFileSync(
      path,
      original.toString("utf8").replace(mutant.from, mutant.to),
    );
    const run = runSuites(mutant.suites);
    const killed = run.failedTests > 0;
    results.push({
      n: mutant.n,
      name: mutant.name,
      group: mutant.group,
      killed,
    });
    // Au fil de l'eau : une série interrompue garde ce qu'elle a déjà mesuré.
    console.log(
      `${killed ? "tué    " : "SURVIT "} ${String(mutant.n).padStart(2)}. [${mutant.group}] ${mutant.name}`,
    );
  } finally {
    restore();
    process.removeListener("SIGINT", restore);
  }
  if (!readFileSync(path).equals(original)) {
    console.error(`${mutant.file} n'a pas été rendu tel quel.`);
    process.exit(1);
  }
}

const unmeasured = chosen.filter((mutant) => !measured.includes(mutant));
for (const mutant of unmeasured) {
  console.log(
    `NON MESURÉ ${mutant.n}. ${mutant.name} (TEST_DATABASE_URL absent)`,
  );
}
const survivors = results.filter((result) => !result.killed);
console.log(
  `\n${results.length - survivors.length}/${results.length} mutants tués${unmeasured.length ? `, ${unmeasured.length} non mesurés` : ""}.`,
);
process.exit(survivors.length === 0 && unmeasured.length === 0 ? 0 : 1);
