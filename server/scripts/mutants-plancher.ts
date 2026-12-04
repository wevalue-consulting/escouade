// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du refus des noms du réseau interne dans la navigation d'un collègue IA (#63) : la
 * reconnaissance d'un nom interne (`isInternalName`, `computer/target.ts`), la garde du client qui
 * l'applique avant d'appeler le poste (`computer/client.ts`), et le gateway qui lui passe la
 * politique réseau du collègue IA (`computer/gateway.ts`).
 *
 *   cd server && bun scripts/mutants-plancher.ts
 *
 * Suites unitaires seulement, sans base. Chaque mutant modifie un ou plusieurs passages d'un fichier,
 * lance la suite qui doit le tenir, puis remet le fichier tel qu'il était, quoi qu'il arrive
 * (`finally`). Un mutant est tué quand la suite échoue. Le script sort en erreur si la suite échoue
 * sans mutant, si un texte à muter n'apparaît pas exactement une fois, ou si un mutant survit.
 *
 * Non couvert ici : le branchement de `index.ts` (la racine de composition, sans test unitaire). Le
 * retirer ne rouvre rien : sans politique connue, un nom interne est refusé.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Les passages remplacés, chacun présent une seule fois dans le fichier. */
  edits: readonly (readonly [from: string, to: string])[];
};

const TARGET = "server/src/computer/target.ts";
const CLIENT = "server/src/computer/client.ts";
const GATEWAY = "server/src/computer/gateway.ts";
const SUITE = "tests/computer-internal-name.test.ts";

const one = (from: string, to: string) => [[from, to]] as const;

const SUFFIXES =
  'const INTERNAL_NAME_SUFFIXES = [".local", ".internal", ".lan", ".home.arpa"];';
const withoutSuffix = (suffix: string) =>
  one(
    SUFFIXES,
    SUFFIXES.replace(`"${suffix}", `, "").replace(`, "${suffix}"`, ""),
  );

const POLICY_VERDICT =
  "return !(policy && RESTRICTING_MODES.has(policy.mode));";
const MODES = `const RESTRICTING_MODES: ReadonlySet<EgressPolicy["mode"]> = new Set([
  "allowlist_only",
  "defaults_plus_allowlist",
  "deny_all",
]);`;
const withoutMode = (mode: string) =>
  one(MODES, MODES.replace(`\n  "${mode}",`, ""));

const MUTANTS: Mutant[] = [
  {
    name: "nom : un nom à un seul mot (`searxng`) n'est plus interne",
    file: TARGET,
    edits: one(
      'if (name.split(".").filter(Boolean).length < 2) return true;',
      "",
    ),
  },
  {
    name: "nom : un point devant (`.searxng`) compte pour un mot",
    file: TARGET,
    edits: one(
      'if (name.split(".").filter(Boolean).length < 2) return true;',
      'if (name.split(".").length < 2) return true;',
    ),
  },
  {
    name: "nom : `.local` (dont `*.svc.cluster.local`) n'est plus interne",
    file: TARGET,
    edits: withoutSuffix(".local"),
  },
  {
    name: "nom : `.internal` n'est plus interne",
    file: TARGET,
    edits: withoutSuffix(".internal"),
  },
  {
    name: "nom : `.lan` n'est plus interne",
    file: TARGET,
    edits: withoutSuffix(".lan"),
  },
  {
    name: "nom : `.home.arpa` n'est plus interne",
    file: TARGET,
    edits: withoutSuffix(".home.arpa"),
  },
  {
    name: "nom : sans forme canonique, `erp.internal.` (point final) passe",
    file: TARGET,
    edits: one(
      "const name = canonicalHostname(hostname.toLowerCase());\n  if (name.includes",
      "const name = hostname;\n  if (name.includes",
    ),
  },
  {
    name: "nom : une adresse IPv6 est prise pour un nom interne",
    file: TARGET,
    edits: one('if (name.includes(":")) return false;', ""),
  },
  {
    name: "garde : la navigation n'applique plus le refus",
    file: CLIENT,
    edits: one(
      "    if (await internalNameRefused(botId, verdict.url)) {\n      throw new NavigationRefusedError(INTERNAL_NAME_REFUSAL);\n    }\n",
      "",
    ),
  },
  {
    name: "garde : « tout autoriser » laisse passer un nom interne",
    file: CLIENT,
    edits: one(POLICY_VERDICT, "return !policy;"),
  },
  {
    name: "garde : une liste d'autorisation ne laisse plus rien passer",
    file: CLIENT,
    edits: one(POLICY_VERDICT, "return true;"),
  },
  {
    name: "garde : `allowlist_only` n'est plus une politique restrictive",
    file: CLIENT,
    edits: withoutMode("allowlist_only"),
  },
  {
    name: "garde : `defaults_plus_allowlist` n'est plus une politique restrictive",
    file: CLIENT,
    edits: withoutMode("defaults_plus_allowlist"),
  },
  {
    name: "garde : `deny_all` n'est plus une politique restrictive",
    file: CLIENT,
    edits: withoutMode("deny_all"),
  },
  {
    name: "garde : une politique illisible ouvre le nom interne",
    file: CLIENT,
    edits: one(
      "    } catch {\n      policy = undefined;\n    }",
      "    } catch {\n      return false;\n    }",
    ),
  },
  {
    name: "garde : la politique lue est celle de la personne, pas du collègue IA",
    file: CLIENT,
    edits: one(
      'const id = typeof botId === "string" ? botId : botId.botId;',
      'const id = typeof botId === "string" ? botId : (botId.personId ?? botId.botId);',
    ),
  },
  {
    name: "garde : l'option des postes de développement n'ouvre plus un nom interne",
    file: CLIENT,
    edits: one("    if (options.allowPrivateHosts) return false;\n", ""),
  },
  {
    name: "gateway : la politique réseau n'arrive plus au client",
    file: GATEWAY,
    edits: one(
      "    ...(options.networkPolicyFor\n      ? { networkPolicyFor: options.networkPolicyFor }\n      : {}),\n",
      "",
    ),
  },
];

function runSuite(): boolean {
  const run = spawnSync(process.execPath, ["test", SUITE], {
    cwd: join(ROOT, "server"),
    encoding: "utf8",
  });
  return run.status === 0;
}

if (!runSuite()) {
  console.error(`${SUITE} échoue sans mutant : rien à mesurer.`);
  process.exit(1);
}

const results: { name: string; killed: boolean }[] = [];
for (const mutant of MUTANTS) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, "utf8");
  let mutated = original;
  for (const [from, to] of mutant.edits) {
    const count = mutated.split(from).length - 1;
    if (count !== 1) {
      console.error(
        `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
      );
      process.exit(1);
    }
    mutated = mutated.replace(from, () => to);
  }
  if (mutated === original) {
    console.error(`${mutant.name} : le mutant ne change rien.`);
    process.exit(1);
  }
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    writeFileSync(path, mutated);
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
