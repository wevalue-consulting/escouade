// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la règle « l'invitation Microsoft 365 est soumise à chaque fois ».
 *
 *   cd server && bun scripts/mutants-invitation.ts
 *
 * Chaque mutant modifie une ligne de la règle (ou de son branchement dans `decideAction`, ou de
 * l'entrée du catalogue), lance `tests/microsoft-365-invitation.test.ts`, puis remet le fichier tel
 * qu'il était. Un mutant est tué quand la suite échoue. Le script sort en erreur si la suite échoue
 * sans mutant, ou si un mutant survit : une règle qu'on peut casser sans qu'un test rougisse n'est
 * pas tenue par ses tests.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SERVER = join(import.meta.dir, "..");
const SUITE = "tests/microsoft-365-invitation.test.ts";

type Mutant = { name: string; file: string; from: string; to: string };

const RULE = "src/approvals/always-ask.ts";
const POLICY = "src/approvals/policy.ts";
const CATALOGUE = "src/plugins/catalogue.ts";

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
];

function runSuite(): boolean {
  const run = spawnSync("bun", ["test", SUITE], {
    cwd: SERVER,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return run.status === 0;
}

if (!runSuite()) {
  console.error("La suite échoue sans mutant : rien à mesurer.");
  process.exit(1);
}

const results: { name: string; killed: boolean }[] = [];
for (const mutant of MUTANTS) {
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
    results.push({ name: mutant.name, killed: !runSuite() });
  } finally {
    restore();
    process.removeListener("SIGINT", restore);
  }
}

for (const { name, killed } of results) {
  console.log(`${killed ? "tué    " : "SURVIT "} ${name}`);
}
const survivors = results.filter((result) => !result.killed);
console.log(
  `\n${results.length - survivors.length}/${results.length} mutants tués.`,
);
process.exit(survivors.length === 0 ? 0 : 1);
