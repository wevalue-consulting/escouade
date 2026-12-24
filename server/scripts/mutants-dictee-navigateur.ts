// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la dictée du navigateur (#110) : le réglage du déploiement qui la coupe
 * (`OPENBOT_BROWSER_DICTATION`), fermé par défaut sous le profil souverain, annoncé au navigateur
 * par /api/capabilities et respecté par le composeur ; et, quand elle reste permise, la
 * reconnaissance sur l'appareil seulement (`processLocally`), sans micro ailleurs.
 *
 *   cd server && bun scripts/mutants-dictee-navigateur.ts
 *
 * Chaque mutant modifie un ou plusieurs passages d'un fichier, lance la suite qui doit le tenir, puis
 * remet le fichier tel qu'il était, quoi qu'il arrive (`finally`). Un mutant est tué quand la suite
 * échoue. Le script sort en erreur si une suite échoue sans mutant, ou si un mutant survit. Aucune
 * de ces suites n'a besoin de base de données.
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

type Where = "server" | "app";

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
const DEFAULTS = "server/src/sovereign-defaults.ts";
const APP = "server/src/app.ts";
const QUERIES = "app/src/lib/deployment/queries.ts";
const MODE = "app/src/lib/dictation/mode.ts";
const LIVE = "app/src/lib/dictation/live.ts";
const HOOK = "app/src/components/channels/composer/use-dictation.ts";

const SOVEREIGN = "tests/sovereign-defaults.test.ts";
const CAPABILITIES = "tests/health.test.ts";
const COMPOSER = "tests/dictee-navigateur.test.tsx";
const LIVE_COMPOSER = "tests/composer-live-dictation.test.tsx";

const one = (from: string, to: string) => [[from, to]] as const;

const SETTING_CHECK =
  "if (capabilities?.browserDictation !== true || !source) return null;";
const PROJECTION = "browserDictation: config.browserDictation,";
const READ = "browserDictation: body.browserDictation === true,";

const MUTANTS: Mutant[] = [
  // --- Micro « live » proposé alors que le réglage le coupe (exigé par #110).
  {
    name: "réglage coupé : le calcul du mode propose quand même le micro « live »",
    file: MODE,
    edits: one(SETTING_CHECK, "if (!source) return null;"),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "réglage coupé : le composeur passe outre ce que le serveur annonce",
    file: HOOK,
    edits: one(
      "const mode: DictationMode = dictationMode(data, source, onDevice);",
      "const mode: DictationMode = dictationMode(data && { ...data, browserDictation: true }, source, onDevice);",
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "réglage coupé : le navigateur est quand même interrogé sur la reconnaissance",
    file: HOOK,
    edits: one(
      "data?.transcription !== true &&\n    data?.browserDictation === true;",
      "data?.transcription !== true;",
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "réglage coupé : le serveur lit false comme true",
    file: CONFIG,
    edits: one(
      'if (value === "false") return false;',
      'if (value === "false") return true;',
    ),
    suite: CAPABILITIES,
  },
  // --- Réglage ignoré sous le profil souverain (exigé par #110).
  {
    name: "profil souverain : la dictée du navigateur n'est plus fermée par défaut",
    file: DEFAULTS,
    edits: one('OPENBOT_BROWSER_DICTATION: "false",', ""),
    suite: SOVEREIGN,
  },
  {
    name: "profil souverain : une faute de frappe rouvre la dictée au lieu de refuser le démarrage",
    file: CONFIG,
    edits: one(
      'if (value === undefined || value === "true") return true;',
      'if (value === undefined || value !== "false") return true;',
    ),
    suite: SOVEREIGN,
  },
  // --- Capacité non annoncée (exigé par #110).
  {
    name: "capacité non annoncée : /api/capabilities ne la projette plus",
    file: APP,
    edits: one(PROJECTION, ""),
    suite: CAPABILITIES,
  },
  {
    name: "capacité non annoncée : le profil souverain ne la dit plus coupée au navigateur",
    file: APP,
    edits: one(PROJECTION, ""),
    suite: SOVEREIGN,
  },
  {
    name: "capacité non annoncée : le navigateur ne la lit plus",
    file: QUERIES,
    edits: one(READ, ""),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "capacité non annoncée : absente, elle se lit permise",
    file: QUERIES,
    edits: one(READ, "browserDictation: body.browserDictation !== false,"),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "capacité non annoncée : le calcul du mode la lit permise",
    file: MODE,
    edits: one(
      SETTING_CHECK,
      "if (capabilities?.browserDictation === false || !source) return null;",
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "capacités illisibles : le micro « live » revient, comme avant #110",
    file: HOOK,
    edits: one(
      "const mode: DictationMode = dictationMode(data, source, onDevice);",
      "const mode: DictationMode = dictationMode(data ?? { browserDictation: true }, source, onDevice);",
    ),
    suite: COMPOSER,
    where: "app",
  },
  // --- Sur l'appareil, ou pas de micro (exigé par #110).
  {
    name: "sur l'appareil : la reconnaissance ne pose plus processLocally",
    file: LIVE,
    edits: one("    keepOnDevice(recognition);\n", ""),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : la dictée de Chrome part sans processLocally (suite d'origine)",
    file: LIVE,
    edits: one("    keepOnDevice(recognition);\n", ""),
    suite: LIVE_COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : un navigateur qui ne sait pas la garder reçoit une source",
    file: LIVE,
    edits: one(
      "return Recognition && canRecogniseOnDevice(Recognition)",
      "return Recognition",
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : une langue absente de l'appareil garde le micro",
    file: MODE,
    edits: one(
      'if (source.platform !== "browser") return "live";',
      'return "live";',
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : la reconnaissance démarre sans attendre la langue",
    file: LIVE,
    edits: one(
      "const installed = await installing;",
      "const installed = true;",
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : le clic n'est plus celui qui demande la langue au navigateur",
    file: LIVE,
    edits: one(
      "    const installing = installOnDeviceSpeech(source.Recognition, language);\n",
      "    await Promise.resolve();\n    const installing = installOnDeviceSpeech(source.Recognition, language);\n",
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : avant la réponse du navigateur, Entrée envoie le brouillon",
    file: LIVE,
    edits: one(
      '    this.update({ phase: "preparing", waiting: "browser" });\n',
      "",
    ),
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : arrêtée pendant le téléchargement, la dictée écoute quand même",
    file: LIVE,
    edits: [
      [
        "    clearTimeout(slow);\n    if (generation !== this.generation) return false;\n",
        "    clearTimeout(slow);\n",
      ],
      [
        "if (!ready || generation !== this.generation) return;",
        "if (!ready) return;",
      ],
    ],
    suite: COMPOSER,
    where: "app",
  },
  {
    name: "sur l'appareil : un téléchargement refusé laisse quand même écouter",
    file: LIVE,
    edits: one("    if (installed) return true;\n", "    return true;\n"),
    suite: COMPOSER,
    where: "app",
  },
];

/**
 * Lancée avec le Bun qui fait tourner ce script, sans shell : sous Windows, `cmd.exe` lirait le `|` d'un filtre
 * `-t` comme un tube.
 */
/**
 * Escouade (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade
 * (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le
 * mutant INVALIDE, ni tué ni survivant.
 */
async function runSuite(suite: string, where: Where): Promise<Jugement> {
  const run = await lancerSuite(["test", suite], { cwd: join(ROOT, where) });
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

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

const runs = new Map<string, Mutant>();
for (const mutant of CHOISIS)
  runs.set(`${mutant.where ?? "server"} ${mutant.suite}`, mutant);
for (const [run, { suite, where }] of runs) {
  if (!sansEchec(await runSuite(suite, where ?? "server"))) {
    console.error(`${run} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of CHOISIS) {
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
  const jugement = await avecLeFichierMute(path, original, mutated, () =>
    runSuite(mutant.suite, mutant.where ?? "server"),
  );
  results.push({ name: `${mutant.n}. ${mutant.name}`, jugement });
}

for (const { name, jugement } of results) {
  console.log(ligneDuJugement(jugement, name));
}
process.exit(bilanDesMutants(results.map((result) => result.jugement.verdict)));
