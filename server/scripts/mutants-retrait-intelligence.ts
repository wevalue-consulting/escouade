// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du retrait du mode Intelligence et de Learning (#31, lot 3 B) : rien ne sort vers
 * CopilotKit, même avec le `.env` d'un ancien déploiement Intelligence ; `THREAD_STORE=intelligence`
 * refuse de démarrer ; les défauts souverains restent imposés ; la bannière et l'enregistrement
 * restent fermés ; l'arrêt d'une personne sur le runner local est une annulation, et l'arrêt qu'un
 * tour du serveur fait lui-même (verrou perdu) n'en est pas une ; un observateur de l'arrêt qui lève
 * ne fait perdre ni l'arrêt, ni le signal aux autres observateurs.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-retrait-intelligence.ts
 *
 * Chaque mutant modifie un ou plusieurs passages d'un fichier, lance la suite qui doit le tenir, puis
 * remet le fichier tel qu'il était, quoi qu'il arrive (`finally`). Un mutant est tué quand la suite
 * échoue ; les cas qui ont échoué sont affichés, et pour le test de sortie, les lignes qui nomment
 * `copilotkit.ai`. Le script sort en erreur si une suite échoue sans mutant, ou si un mutant survit.
 *
 * Le test de sortie démarre le serveur complet et sa base : sans `TEST_DATABASE_URL`, ses mutants
 * sont annoncés non mesurés et le script sort en erreur.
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
  mutantsDemandes,
  sansEchec,
  verifierLesTextes,
} from "./support/mutants";

const ROOT = join(import.meta.dir, "..", "..");

type Where = "server" | "app" | "toolkit";

type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Les passages remplacés, chacun présent une seule fois dans le fichier. */
  edits: readonly (readonly [from: string, to: string])[];
  /** La suite qui doit rougir, et où la lancer. */
  suite: string;
  where?: Where;
};

const CONFIG = "server/src/config.ts";
const INDEX = "server/src/index.ts";
const SOVEREIGN = "server/src/sovereign-defaults.ts";
const APP = "server/src/app.ts";
const RUNNER = "server/src/runtime/postgres-agent-runner.ts";
const RUN_STOP = "toolkit/src/run-stop.ts";
const COPILOT = "server/src/copilot.ts";
const PLATFORM = "server/src/runtime/local-thread-platform.ts";
const DESTINATION = "app/src/lib/recorder/destination.ts";

const EGRESS = "tests/egress-copilotkit.integration.test.ts";
const CONFIG_TEST = "tests/config.test.ts";
const SOVEREIGN_TEST = "tests/sovereign-defaults.test.ts";
const HEALTH = "tests/health.test.ts";
const STOP = "tests/product-telemetry-stop-outcome.test.ts";
const RECORDING = "tests/recording-hidden.test.ts";
const STOP_SIGNAL = "tests/runner-stop-signal.test.ts";
const TOOLKIT_STOP = "tests/run-stop.test.ts";
const INTEGRATION_SUITES = new Set([EGRESS]);

const one = (from: string, to: string) => [[from, to]] as const;

/** Une ligne ajoutée au démarrage du serveur, juste après la lecture de la configuration. */
const START = "const config = loadServerConfig();\n";
const atStart = (code: string) => one(START, `${START}${code}\n`);

const REFUSAL = '  if (store === "intelligence") {\n';
const ONLY_POSTGRES = '  if (store !== undefined && store !== "postgres") {\n';

const MUTANTS: Mutant[] = [
  // --- Rien ne sort vers CopilotKit, même avec le `.env` d'un ancien déploiement Intelligence.
  {
    name: "sortie : fetch de INTELLIGENCE_API_URL au démarrage",
    file: INDEX,
    edits: atStart(
      'if (process.env.INTELLIGENCE_API_URL) void fetch(process.env.INTELLIGENCE_API_URL + "/api/health").catch(() => {});',
    ),
    suite: EGRESS,
  },
  {
    name: "sortie : WebSocket vers INTELLIGENCE_GATEWAY_WS_URL au démarrage",
    file: INDEX,
    edits: atStart(
      "if (process.env.INTELLIGENCE_GATEWAY_WS_URL) { try { const s = new WebSocket(process.env.INTELLIGENCE_GATEWAY_WS_URL); s.onerror = () => {}; } catch {} }",
    ),
    suite: EGRESS,
  },
  {
    name: "sortie : appel une seconde après le démarrage, avec CPK_INTELLIGENCE_API_KEY",
    file: INDEX,
    edits: atStart(
      'if (process.env.CPK_INTELLIGENCE_API_KEY) setTimeout(() => void fetch("https://api.intelligence.copilotkit.ai/api/entitlements", { headers: { authorization: "Bearer " + process.env.CPK_INTELLIGENCE_API_KEY } }).catch(() => {}), 1_000);',
    ),
    suite: EGRESS,
  },
  {
    name: "sortie : Bun.fetch de licence avec COPILOTKIT_LICENSE_TOKEN (voie du proxy)",
    file: INDEX,
    edits: atStart(
      'if (process.env.COPILOTKIT_LICENSE_TOKEN) void Bun.fetch("https://api.intelligence.copilotkit.ai/license").catch(() => {});',
    ),
    suite: EGRESS,
  },
  {
    name: "sortie : appel en dur vers api.intelligence.copilotkit.ai au démarrage",
    file: INDEX,
    edits: atStart(
      'void fetch("https://api.intelligence.copilotkit.ai/api/health").catch(() => {});',
    ),
    suite: EGRESS,
  },
  {
    name: "sortie : les défauts souverains ne sont plus importés en premier",
    file: INDEX,
    edits: one('import "./sovereign-defaults";\n', ""),
    suite: EGRESS,
  },
  // --- Les variables d'Intelligence ne sont plus lues, et le serveur le dit.
  {
    name: "configuration : COPILOTKIT_LICENSE_TOKEN est encore lue",
    file: CONFIG,
    edits: one(
      "    ...modelAllowlistFromEnvironment(environment),\n",
      '    ...modelAllowlistFromEnvironment(environment),\n    ...(optional(environment, "COPILOTKIT_LICENSE_TOKEN") ? { licenseToken: optional(environment, "COPILOTKIT_LICENSE_TOKEN") } : {}),\n',
    ),
    suite: CONFIG_TEST,
  },
  {
    name: "avertissement : plus rien n'est dit des variables d'Intelligence trouvées",
    file: INDEX,
    edits: one("  if (leftovers.length > 0)\n", "  if (false as boolean)\n"),
    suite: EGRESS,
  },
  {
    name: "avertissement : il écrit les valeurs des variables, pas seulement leurs noms",
    file: INDEX,
    edits: one(
      "        variables: leftovers,\n",
      '        variables: leftovers.map((name) => name + "=" + process.env[name]),\n',
    ),
    suite: EGRESS,
  },
  // --- THREAD_STORE=intelligence refuse de démarrer, avec son message.
  {
    name: "refus : THREAD_STORE=intelligence n'a plus son message (configuration)",
    file: CONFIG,
    edits: one(REFUSAL, "  if (false as boolean) {\n"),
    suite: CONFIG_TEST,
  },
  {
    name: "refus : THREAD_STORE=intelligence n'a plus son message (serveur complet)",
    file: CONFIG,
    edits: one(REFUSAL, "  if (false as boolean) {\n"),
    suite: EGRESS,
  },
  {
    name: "refus : THREAD_STORE=intelligence est accepté en silence (configuration)",
    file: CONFIG,
    edits: [
      [REFUSAL, "  if (false as boolean) {\n"],
      [
        ONLY_POSTGRES,
        '  if (store !== undefined && store !== "postgres" && store !== "intelligence") {\n',
      ],
    ],
    suite: CONFIG_TEST,
  },
  {
    name: "refus : THREAD_STORE=intelligence est accepté en silence (serveur complet)",
    file: CONFIG,
    edits: [
      [REFUSAL, "  if (false as boolean) {\n"],
      [
        ONLY_POSTGRES,
        '  if (store !== undefined && store !== "postgres" && store !== "intelligence") {\n',
      ],
    ],
    suite: EGRESS,
  },
  // --- Les défauts souverains restent imposés.
  {
    name: "défauts : la télémétrie de CopilotKit n'est plus coupée d'office",
    file: SOVEREIGN,
    edits: one('  COPILOTKIT_TELEMETRY_DISABLED: "1",\n', ""),
    suite: SOVEREIGN_TEST,
  },
  {
    name: "défauts : DO_NOT_TRACK n'est plus imposé",
    file: SOVEREIGN,
    edits: one('  DO_NOT_TRACK: "1",\n', ""),
    suite: SOVEREIGN_TEST,
  },
  {
    name: "défauts : la télémétrie produit n'est plus coupée d'office",
    file: SOVEREIGN,
    edits: one('  OPENBOT_PRODUCT_TELEMETRY: "0",\n', ""),
    suite: SOVEREIGN_TEST,
  },
  {
    name: "défauts : ils ne sont plus importés en premier",
    file: INDEX,
    edits: one('import "./sovereign-defaults";\n', ""),
    suite: SOVEREIGN_TEST,
  },
  // --- La bannière et l'enregistrement restent fermés.
  {
    name: "bannière : son champ revient, relu dans OPENBOT_SELF_HOST_BANNER",
    file: APP,
    edits: one(
      "      generativeUi: config.generativeUi,\n",
      '      generativeUi: config.generativeUi,\n      selfHostBanner: process.env.OPENBOT_SELF_HOST_BANNER === "true",\n',
    ),
    suite: HEALTH,
  },
  {
    name: "enregistrement : il retrouve une destination",
    file: DESTINATION,
    edits: one("  return false;\n", "  return true;\n"),
    suite: RECORDING,
    where: "app",
  },
  // --- L'arrêt sur le runner local.
  {
    name: "arrêt : l'override PostgresAgentRunner.stop est retiré (le stop du runtime reprend la main)",
    file: RUNNER,
    edits: one(
      '  override stop(request: Parameters<InMemoryAgentRunner["stop"]>[0]) {\n',
      '  stopRetire(request: Parameters<InMemoryAgentRunner["stop"]>[0]) {\n',
    ),
    suite: STOP,
  },
  {
    name: "arrêt : l'observateur du navigateur suit aussi les tours du serveur",
    file: COPILOT,
    edits: one("      if (isServerRun(request)) return;\n", ""),
    suite: STOP,
  },
  {
    name: "arrêt : serverRunnerView ne marque plus ses runs",
    file: PLATFORM,
    edits: one("        { [SERVER_RUN]: true },\n", "        {},\n"),
    suite: STOP,
  },
  // --- Un observateur de l'arrêt qui lève.
  {
    name: "arrêt : le runner ne garde plus le signal (l'erreur d'un observateur remonte au runtime)",
    file: RUNNER,
    edits: one(
      "      } catch (error) {\n        // Un observateur qui lève",
      "      } catch (error) {\n        throw error;\n        // Un observateur qui lève",
    ),
    suite: STOP_SIGNAL,
  },
  {
    name: "arrêt : la chaîne des observateurs s'arrête au premier qui lève (runner)",
    file: RUN_STOP,
    edits: one(
      "    try {\n      previous?.();\n    } finally {\n      somebodysStop();\n    }\n",
      "    previous?.();\n    somebodysStop();\n",
    ),
    suite: STOP_SIGNAL,
  },
  {
    name: "arrêt : la chaîne des observateurs s'arrête au premier qui lève (toolkit)",
    file: RUN_STOP,
    edits: one(
      "    try {\n      previous?.();\n    } finally {\n      somebodysStop();\n    }\n",
      "    previous?.();\n    somebodysStop();\n",
    ),
    suite: TOOLKIT_STOP,
    where: "toolkit",
  },
];

/** Lancée avec le Bun qui fait tourner ce script, sans shell. */
/**
 * Escouade (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade
 * (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le
 * mutant INVALIDE, ni tué ni survivant.
 */
async function runSuite(
  suite: string,
  where: Where,
): Promise<{ jugement: Jugement; output: string }> {
  const run = await lancerSuite(["test", suite], { cwd: join(ROOT, where) });
  return { jugement: jugerLeLancement(run), output: run.sortie };
}

/** Les cas qui ont échoué, et pour le test de sortie, les lignes qui nomment CopilotKit. */
function evidence(suite: string, output: string): string[] {
  const lines = output.split("\n").map((line) => line.trim());
  const failed = lines.filter((line) => line.startsWith("(fail)"));
  const hosts =
    suite === EGRESS
      ? [
          ...new Set(
            lines
              .filter((line) => /copilotkit\.ai/i.test(line))
              .map((line) => line.slice(0, 200)),
          ),
        ].slice(0, 4)
      : [];
  return [...failed, ...hosts.map((line) => `> ${line}`)];
}

// Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(ROOT, mutant.file),
    edits: mutant.edits,
  })),
);

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const measured = CHOISIS.filter(
  (mutant) => database || !INTEGRATION_SUITES.has(mutant.suite),
);
const runs = new Map<string, Mutant>();
for (const mutant of measured)
  runs.set(`${mutant.where ?? "server"} ${mutant.suite}`, mutant);
for (const [run, { suite, where }] of runs) {
  const reference = await runSuite(suite, where ?? "server");
  if (!sansEchec(reference.jugement)) {
    console.error(`${run} échoue sans mutant : rien à mesurer.`);
    console.error(reference.output.slice(-4000));
    process.exit(1);
  }
  console.log(`référence verte : ${run}`);
}

const results: { name: string; jugement: Jugement; evidence: string[] }[] = [];
for (const mutant of measured) {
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
  const run = await avecLeFichierMute(path, original, mutated, () =>
    runSuite(mutant.suite, mutant.where ?? "server"),
  );
  results.push({
    name: `${mutant.n}. ${mutant.name}`,
    jugement: run.jugement,
    evidence: evidence(mutant.suite, run.output),
  });
  console.log(
    ligneDuJugement(
      run.jugement,
      `${mutant.n}. ${mutant.name} (${mutant.suite})`,
    ),
  );
}

console.log("\n## Détail");
for (const { name, jugement, evidence: lines } of results) {
  console.log(`\n${ligneDuJugement(jugement, name)}`);
  for (const line of lines) console.log(`    ${line}`);
}
const unmeasured = CHOISIS.filter((mutant) => !measured.includes(mutant));
for (const mutant of unmeasured) {
  console.log(
    `NON MESURÉ ${mutant.n}. ${mutant.name} (TEST_DATABASE_URL absent)`,
  );
}
process.exit(
  bilanDesMutants(
    results.map((result) => result.jugement.verdict),
    unmeasured.length,
  ),
);
