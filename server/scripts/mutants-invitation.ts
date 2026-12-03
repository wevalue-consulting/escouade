// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des deux règles de Microsoft 365 : l'invitation est soumise à la personne à chaque fois, et
 * un appel ne part jamais sur le compte d'une autre personne.
 *
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-invitation.ts
 *
 * Chaque mutant modifie une ligne de la règle (ou de son branchement, ou de l'entrée du catalogue),
 * lance la suite qui doit la tenir, puis remet le fichier tel qu'il était. Un mutant est tué quand la
 * suite échoue. Le script sort en erreur si une suite échoue sans mutant, ou si un mutant survit : une
 * règle qu'on peut casser sans qu'un test rougisse n'est pas tenue par ses tests. Sans
 * `TEST_DATABASE_URL`, les mutants du compte d'autrui, que seule la suite d'intégration voit, sont
 * annoncés non mesurés et le script sort en erreur.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SERVER = join(import.meta.dir, "..");
const SUITE = "tests/microsoft-365-invitation.test.ts";
const INTEGRATION = "tests/microsoft-365-connection.integration.test.ts";
const DIRECTORY = "tests/microsoft-365-directory.test.ts";

type Mutant = {
  name: string;
  file: string;
  from: string;
  to: string;
  /** La suite qui doit rougir ; par défaut celle de la règle d'invitation. */
  suite?: string;
};

const RULE = "src/approvals/always-ask.ts";
const POLICY = "src/approvals/policy.ts";
const CATALOGUE = "src/plugins/catalogue.ts";
const CALLS = "src/plugins/plugin-store/calls.ts";
const TEAM_BOTS = "src/team-bots/team-bots.ts";
const APP_ACCESS = "src/plugins/plugin-store/app-access.ts";

const MUTANTS: Mutant[] = [
  {
    name: "la règle ne s'applique jamais",
    file: RULE,
    from: "if (!entry?.alwaysAsk?.includes(tool)) return undefined;",
    to: "if (true) return undefined;",
  },
  {
    name: "la règle autorise au lieu de demander",
    file: RULE,
    from: 'behaviour: "ask",',
    to: 'behaviour: "allow",',
  },
  {
    name: "la règle n'est plus fermée aux réponses permanentes",
    file: RULE,
    from: "closed: true,",
    to: "",
  },
  {
    name: "la règle prend la source « default », que « Toujours autoriser » retire",
    file: RULE,
    from: 'source: "safety",',
    to: 'source: "default",',
  },
  {
    name: "la règle ne dit plus que c'est un envoi",
    file: RULE,
    from: 'kind: "sending",',
    to: "",
  },
  {
    name: "la règle ignore le connecteur et prend celui de Microsoft 365 pour tous",
    file: RULE,
    from: "catalogueEntry(candidate.toolRef.slice(0, slash))",
    to: 'catalogueEntry("microsoft-365")',
  },
  {
    name: "la règle s'applique à tous les outils du connecteur (brouillon compris)",
    file: RULE,
    from: "const tool = candidate.toolRef.slice(slash + 1);",
    to: 'const tool = "create_event";',
  },
  {
    name: "le catalogue ne nomme plus l'invitation",
    file: CATALOGUE,
    from: 'alwaysAsk: Object.freeze(["create_event"]),',
    to: "alwaysAsk: Object.freeze([]),",
  },
  {
    name: "decideAction ne consulte plus la règle",
    file: POLICY,
    from: "  if (always) return always;",
    to: "",
  },
  {
    name: "une règle qui autorise passe avant la règle",
    file: POLICY,
    from: "  if (always) return always;",
    to: "  if (always && !matched) return always;",
  },
  {
    name: "un outil déclaré en lecture échappe à la règle",
    file: POLICY,
    from: "const always = alwaysAsks(candidate);",
    to: 'const always = candidate.effect === "read" ? undefined : alwaysAsks(candidate);',
  },
  {
    name: "la règle ne vaut qu'avec des invités",
    file: RULE,
    from: "if (!entry?.alwaysAsk?.includes(tool)) return undefined;",
    to: 'if (!entry?.alwaysAsk?.includes(tool) || !JSON.stringify(candidate).includes("attendees")) return undefined;',
  },
  // Le compte d'autrui.
  {
    name: "callTool laisse passer un appel qui nomme le compte d'un autre",
    file: CALLS,
    from: "input.credentialActorId !== input.actorId",
    to: "false",
    suite: INTEGRATION,
  },
  {
    name: "le Bot d'équipe reprend le compte de son propriétaire",
    file: TEAM_BOTS,
    from: `          !catalogueEntry(serverId)?.askerAccountOnly &&
          (await connectedServers(owner)).has(serverId)
        )
          return owner;`,
    to: `          (await connectedServers(owner)).has(serverId)
        )
          return owner;`,
    suite: INTEGRATION,
  },
  {
    name: "un point de suivi du Bot d'équipe ne voit plus le compte de la personne",
    file: TEAM_BOTS,
    from: `          !catalogueEntry(serverId)?.askerAccountOnly &&
          (await connectedServers(owner)).has(serverId)
        )
          return false;`,
    to: `          (await connectedServers(owner)).has(serverId)
        )
          return false;`,
    suite: INTEGRATION,
  },
  {
    name: "la fiche du connecteur annonce le compte du propriétaire",
    file: APP_ACCESS,
    from: " && !app.entry?.askerAccountOnly",
    to: "",
    suite: INTEGRATION,
  },
  {
    name: "Microsoft 365 n'est plus réservé au compte de la personne",
    file: CATALOGUE,
    from: `alwaysAsk: Object.freeze(["create_event"]),
    askerAccountOnly: true,`,
    to: 'alwaysAsk: Object.freeze(["create_event"]),',
    suite: INTEGRATION,
  },
  {
    name: "Notion n'est plus réservé au compte de la personne",
    file: CATALOGUE,
    from: `    // Escouade : l'espace Notion de la personne qui demande, jamais celui d'un autre.
    askerAccountOnly: true,`,
    to: "",
    suite: DIRECTORY,
  },
];

function runSuite(suite: string): boolean {
  const run = spawnSync("bun", ["test", suite], {
    cwd: SERVER,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return run.status === 0;
}

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const measured = MUTANTS.filter(
  (mutant) => database || (mutant.suite ?? SUITE) !== INTEGRATION,
);
for (const suite of new Set(measured.map((mutant) => mutant.suite ?? SUITE))) {
  if (!runSuite(suite)) {
    console.error(`${suite} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { name: string; killed: boolean }[] = [];
for (const mutant of measured) {
  const path = join(SERVER, mutant.file);
  const original = readFileSync(path, "utf8");
  const count = original.split(mutant.from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
    );
    process.exit(1);
  }
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    writeFileSync(path, original.replace(mutant.from, mutant.to));
    results.push({
      name: mutant.name,
      killed: !runSuite(mutant.suite ?? SUITE),
    });
  } finally {
    restore();
    process.removeListener("SIGINT", restore);
  }
}

for (const { name, killed } of results) {
  console.log(`${killed ? "tué    " : "SURVIT "} ${name}`);
}
const unmeasured = MUTANTS.filter((mutant) => !measured.includes(mutant));
for (const mutant of unmeasured) {
  console.log(`NON MESURÉ ${mutant.name} (TEST_DATABASE_URL absent)`);
}
const survivors = results.filter((result) => !result.killed);
console.log(
  `\n${results.length - survivors.length}/${results.length} mutants tués${unmeasured.length ? `, ${unmeasured.length} non mesurés` : ""}.`,
);
process.exit(survivors.length === 0 && unmeasured.length === 0 ? 0 : 1);
