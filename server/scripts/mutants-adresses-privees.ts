// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de #112 : les adresses privées refusées à un collègue IA sous « tout autoriser », et le
 * SearXNG du déploiement refusé par le filtre de son poste sous toute politique.
 *
 * - le filtre du poste (`agent-computer/src/egress.ts`) : le refus d'un service du déploiement
 *   (`refusedServices`), par son nom et par ses adresses ; la résolution du nom visé et du service,
 *   derrière un proxy amont compris ; une adresse NAT64 jugée par l'IPv4 qu'elle porte ; la lecture
 *   d'une politique poussée ;
 * - la politique d'un collègue IA (`botEgressPolicy`, `withRecorderOrigins`,
 *   `server/src/browser/egress.ts`) et sa poussée (`pushEgressPolicy`) ;
 * - son branchement dans les contrôles d'entreprise (`policyForBot`, `server/src/admin/controls.ts`),
 *   tenu par une suite d'intégration : il faut `TEST_DATABASE_URL`, comme sur le banc de la VM.
 *
 *   bun server/scripts/mutants-adresses-privees.ts        # depuis la racine du dépôt
 *   bun server/scripts/mutants-adresses-privees.ts 3 7    # seulement ces numéros
 *
 * Chaque mutant modifie un ou plusieurs passages d'un fichier, lance les suites qui doivent le tenir,
 * puis remet le fichier tel qu'il était, quoi qu'il arrive (`finally`). Un mutant est tué quand une
 * suite échoue. Le script sort en erreur si une suite échoue sans mutant, si un texte à muter
 * n'apparaît pas exactement une fois, si un mutant ne change rien, ou si un mutant survit.
 *
 * Non couvert ici : la ligne de `index.ts` qui passe `allowPrivateHosts` aux contrôles (la racine de
 * composition). La retirer ferme (sans elle, « tout autoriser » est l'internet public) : un poste de
 * développement perdrait ses adresses privées, rien ne s'ouvrirait. Et le navigateur réel
 * (`agent-computer/tests/egress-private-browser.test.ts`), qui tourne dans la CI.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  avecLeFichierMute,
  bilanDesMutants,
  type Jugement,
  jugerLeLancement,
  lancerSuite,
  ligneDuJugement,
  verifierLesTextes,
} from "./support/mutants";

const ROOT = join(import.meta.dir, "..", "..");

type Suite = { cwd: string; files: readonly string[] };
type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Les passages remplacés, chacun présent une seule fois dans le fichier. */
  edits: readonly (readonly [from: string, to: string])[];
  suites: readonly Suite[];
};

const EGRESS = "agent-computer/src/egress.ts";
const BROWSER = "server/src/browser/egress.ts";
const NETWORK = "server/src/computer/policy-network.ts";
const CONTROLS = "server/src/admin/controls.ts";

/** Le filtre seul, et ses tests d'avant (rien ne doit s'y casser). */
const FILTER: Suite = {
  cwd: "agent-computer",
  files: ["tests/egress-own-services.test.ts", "tests/egress-policy.test.ts"],
};
/** La politique d'un collègue IA, et le filtre bout à bout. */
const POLICY: Suite = {
  cwd: "server",
  files: [
    "tests/egress-adresses-privees.test.ts",
    "tests/browser-egress.test.ts",
  ],
};
/** `policyForBot`, avec une base. */
const WIRING: Suite = {
  cwd: "server",
  files: ["tests/enterprise-controls.integration.test.ts"],
};

const one = (from: string, to: string) => [[from, to]] as const;

const MUTANTS: Mutant[] = [
  // Le filtre : un service refusé.
  {
    name: "filtre : un service du déploiement n'est plus refusé",
    file: EGRESS,
    edits: one(
      "if (reachesRefusedService(policy, host, resolved, serviceAddresses)) {",
      "if (false && reachesRefusedService(policy, host, resolved, serviceAddresses)) {",
    ),
    suites: [FILTER, POLICY],
  },
  {
    name: "filtre : le nom du service (et ses autres noms internes) n'est plus refusé",
    file: EGRESS,
    edits: one(
      "(service) => isIP(service) === 0 && isServiceName(name, service),",
      "(_service) => false,",
    ),
    suites: [FILTER, POLICY],
  },
  {
    name: "filtre : un nom qui se résout vers l'adresse résolue du service passe",
    file: EGRESS,
    edits: one("    ...serviceAddresses,\n  ]) {", "  ]) {"),
    suites: [FILTER, POLICY],
  },
  {
    name: "filtre : un service écrit par son adresse n'est plus refusé par elle",
    file: EGRESS,
    edits: one(
      "    ...services.filter((service) => isIP(service) !== 0),\n",
      "",
    ),
    suites: [FILTER, POLICY],
  },
  {
    name: "filtre : l'adresse du service écrite telle quelle (sans nom) passe",
    file: EGRESS,
    edits: one(
      "return [...(isIP(name) !== 0 ? [name] : []), ...resolved].some(",
      "return [...resolved].some(",
    ),
    suites: [FILTER, POLICY],
  },
  // Le filtre : la résolution.
  {
    name: "filtre : derrière un proxy amont, le nom visé n'est plus résolu pour être comparé au service",
    file: EGRESS,
    edits: one(
      "    needed || (named && services.length > 0)\n",
      "    needed\n",
    ),
    suites: [FILTER],
  },
  {
    name: "filtre : derrière un proxy amont, un nom que le poste ne résout pas est refusé",
    file: EGRESS,
    edits: one(
      "    if (needed)\n      return { allowed: false, reason: REFUSALS.unresolved[audience](host) };",
      "    if (needed || services.length > 0)\n      return { allowed: false, reason: REFUSALS.unresolved[audience](host) };",
    ),
    suites: [FILTER],
  },
  {
    name: "filtre : les adresses du service ne sont plus résolues",
    file: EGRESS,
    edits: one(
      "    addressesOf(services),\n",
      "    Promise.resolve([] as string[]),\n",
    ),
    suites: [FILTER, POLICY],
  },
  {
    name: "filtre : les services des politiques qui jugent la connexion ne sont plus lus",
    file: EGRESS,
    edits: one(
      "...new Set(judging.flatMap(([, policy]) => policy.refusedServices ?? [])),",
      "...new Set<string>([]),",
    ),
    suites: [FILTER, POLICY],
  },
  {
    name: "filtre : un service que le poste ne résout pas fait échouer la décision",
    file: EGRESS,
    edits: one(
      "named.map((service) => resolver(service).catch(() => [] as string[])),",
      "named.map((service) => resolver(service)),",
    ),
    suites: [FILTER],
  },
  // Le filtre : une adresse qui porte une IPv4.
  {
    name: "filtre : une règle de plage ne lit plus l'IPv4 qu'une adresse NAT64 porte",
    file: EGRESS,
    edits: one(
      "return [address, nat64Ipv4(address)].some((candidate) => {",
      "return [address].some((candidate) => {",
    ),
    suites: [FILTER, POLICY],
  },
  // Le filtre : la lecture d'une politique poussée.
  {
    name: "poste : les services refusés d'une poussée sont perdus",
    file: EGRESS,
    edits: one(
      "      ...(services.hosts.length > 0 ? { refusedServices: services.hosts } : {}),\n",
      "",
    ),
    suites: [FILTER, POLICY],
  },
  {
    name: "poste : les services refusés ne sont plus mis en forme canonique",
    file: EGRESS,
    edits: one(
      'const host = typeof entry === "string" ? canonicalName(entry) : "";',
      'const host = typeof entry === "string" ? entry : "";',
    ),
    suites: [FILTER],
  },
  // La politique d'un collègue IA.
  {
    name: "politique : « tout autoriser » reste tout autoriser",
    file: BROWSER,
    edits: one(
      '    policy.mode === "allow_all" && !input.allowPrivateHosts\n',
      "    false\n",
    ),
    suites: [POLICY],
  },
  {
    name: "politique : AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS n'ouvre plus rien",
    file: BROWSER,
    edits: one(
      '    policy.mode === "allow_all" && !input.allowPrivateHosts\n',
      '    policy.mode === "allow_all"\n',
    ),
    suites: [POLICY],
  },
  {
    name: "politique : SearXNG n'est plus un service refusé",
    file: BROWSER,
    edits: one(
      "return service ? { ...own, refusedServices: [service] } : own;",
      "return own;",
    ),
    suites: [POLICY],
  },
  {
    name: "politique : l'hôte de SEARXNG_URL garde son point final",
    file: BROWSER,
    edits: one(
      '      .replace(/^\\[|\\]$/g, "")\n      .replace(/\\.+$/, "");\n',
      '      .replace(/^\\[|\\]$/g, "");\n',
    ),
    suites: [POLICY],
  },
  {
    name: "politique : pendant un enregistrement, le refus de SearXNG tombe",
    file: BROWSER,
    edits: one(
      "  return { ...policy, rules: uniqueRules([...policy.rules, ...rules]) };",
      "  return { mode: policy.mode, rules: uniqueRules([...policy.rules, ...rules]) };",
    ),
    suites: [POLICY],
  },
  {
    name: "politique : un collègue IA au réseau coupé perd le refus de SearXNG pendant un enregistrement",
    file: BROWSER,
    edits: one(
      '    return { ...policy, mode: "allowlist_only", rules: [...rules] };',
      '    return { mode: "allowlist_only", rules: [...rules] };',
    ),
    suites: [POLICY],
  },
  {
    name: "poussée : les services refusés ne partent plus au poste",
    file: NETWORK,
    edits: one(
      "            ...(policy.refusedServices?.length\n              ? { refusedServices: policy.refusedServices }\n              : {}),\n",
      "",
    ),
    suites: [POLICY],
  },
  // Le branchement.
  {
    name: "branchement : la politique d'un collègue IA n'est plus traduite",
    file: CONTROLS,
    edits: one(
      "      allowPrivateHosts: deps.allowPrivateHosts === true,\n      searchService: searxngEndpoint(env),",
      "      allowPrivateHosts: true,\n      searchService: searxngEndpoint(env),",
    ),
    suites: [WIRING],
  },
  {
    name: "branchement : AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS n'arrive plus à la politique",
    file: CONTROLS,
    edits: one(
      "      allowPrivateHosts: deps.allowPrivateHosts === true,\n      searchService: searxngEndpoint(env),",
      "      allowPrivateHosts: false,\n      searchService: searxngEndpoint(env),",
    ),
    suites: [WIRING],
  },
  {
    name: "branchement : SEARXNG_URL n'est plus lue",
    file: CONTROLS,
    edits: one(
      "      searchService: searxngEndpoint(env),",
      "      searchService: null,",
    ),
    suites: [WIRING],
  },
];

/**
 * Escouade (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade
 * (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le
 * mutant INVALIDE, ni tué ni survivant.
 */
async function juger(suite: Suite): Promise<Jugement> {
  const run = await lancerSuite(["test", ...suite.files], {
    cwd: join(ROOT, suite.cwd),
  });
  return jugerLeLancement(run);
}

// Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(ROOT, mutant.file),
    edits: mutant.edits,
  })),
);

const suites = [FILTER, POLICY, WIRING];
for (const suite of suites) {
  if ((await juger(suite)).verdict !== "survit") {
    console.error(
      `${suite.cwd}/${suite.files.join(", ")} échoue sans mutant : rien à mesurer.`,
    );
    process.exit(1);
  }
}

const wanted = new Set(process.argv.slice(2).map(Number));
const results: { number: number; name: string; jugement: Jugement }[] = [];
for (const [index, mutant] of MUTANTS.entries()) {
  const number = index + 1;
  if (wanted.size > 0 && !wanted.has(number)) continue;
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, "utf8");
  let mutated = original;
  for (const [from, to] of mutant.edits) {
    const count = mutated.split(from).length - 1;
    if (count !== 1) {
      console.error(
        `${number}. ${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
      );
      process.exit(1);
    }
    mutated = mutated.replace(from, () => to);
  }
  if (mutated === original) {
    console.error(`${number}. ${mutant.name} : le mutant ne change rien.`);
    process.exit(1);
  }
  // Escouade (#517) : la première suite qui ne passe pas décide, comme avant ; les suivantes ne
  // sont pas lancées.
  const jugement = await avecLeFichierMute(
    path,
    original,
    mutated,
    async (): Promise<Jugement> => {
      for (const suite of mutant.suites) {
        const lu = await juger(suite);
        if (lu.verdict !== "survit") return lu;
      }
      return { verdict: "survit" };
    },
  );
  results.push({ number, name: mutant.name, jugement });
  if (readFileSync(path, "utf8") !== original) {
    console.error(`${mutant.file} n'a pas été rendu tel quel.`);
    process.exit(1);
  }
}

for (const { number, name, jugement } of results) {
  console.log(ligneDuJugement(jugement, `${number}. ${name}`));
}
process.exit(bilanDesMutants(results.map((result) => result.jugement.verdict)));
