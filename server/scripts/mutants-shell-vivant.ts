// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'abandon d'une commande inachevée dans le shell vivant des Bots (#135) : le Ctrl-C que
 * bash peut laisser à moitié fait, le réveil qui le lui fait finir, la limite au-delà de laquelle
 * le shell est arrêté plutôt que de tenir le Bot jusqu'à l'échéance de la commande, et le nonce de la
 * marque de l'invite `> `, qui sépare la vraie invite d'une marque qu'une commande imprime. Depuis
 * #149, le Bot est prévenu quand son shell se termine sous une commande (remplacé ou planté, pas
 * après un `exit`) : le dossier, les variables et les fonctions d'avant sont perdus. Depuis #302, la
 * sortie d'une commande s'arrête à sa marque de fin, même quand l'invite arrive dans la même lecture
 * du pty. Depuis #316, une marque de départ lue derrière, dans la même lecture, ne la rouvre pas.
 * Depuis #331, quand le shell se termine sous une commande, la fin de sa sortie que le scanner des
 * marques retenait lui revient, et seulement si sa sortie est ouverte.
 *
 *   cd server && bun scripts/mutants-shell-vivant.ts
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier tel qu'il était, quoi qu'il arrive (`finally`). Un mutant est tué quand la suite échoue. Le
 * script sort en erreur si la suite échoue sans mutant, ou si un mutant survit. Il faut bash 4.4 ou
 * plus, comme le shell vivant lui-même.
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

type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Le passage remplacé, présent une seule fois dans le fichier. */
  from: string;
  to: string;
};

const LIVE_SHELL = "agent-computer/src/live-shell.ts";
const SHELL = "agent-computer/src/shell.ts";
const SUITE = "tests/live-shell.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "abandon : bash n'est plus réveillé, un Ctrl-C à moitié fait tient jusqu'à la limite",
    file: LIVE_SHELL,
    from: 'shell.process.kill("SIGWINCH");',
    to: "",
  },
  {
    name: "abandon : plus de limite, un shell qui ne lâche pas la commande tient le Bot jusqu'à l'échéance",
    file: LIVE_SHELL,
    from: "stopShell(INCOMPLETE_WOULD_NOT_DROP);\n          return;",
    to: "return;",
  },
  {
    name: "abandon : le Ctrl-C n'est plus envoyé, la commande inachevée attend la limite",
    file: LIVE_SHELL,
    from: '    const abandon = () => {\n      shell.terminal.write("\\x03");',
    to: "    const abandon = () => {",
  },
  {
    name: "abandon : les réveils suivants échappent à la fin de la commande, et arrêtent le shell à la limite",
    file: LIVE_SHELL,
    from: "        timers.push(setTimeout(nudge, ABANDON_NUDGE_MS));\n      };",
    to: "        setTimeout(nudge, ABANDON_NUDGE_MS);\n      };",
  },
  {
    name: "marque de l'invite > : son nonce n'est plus vérifié, une commande qui l'imprime est interrompue",
    file: LIVE_SHELL,
    from: "if (run && mark.nonce === run.nonce && !run.incomplete) {",
    to: "if (run && !run.incomplete) {",
  },
  {
    name: "marque de l'invite > : seulement avant la marque de départ, une commande de plusieurs lignes attend l'échéance",
    file: LIVE_SHELL,
    from: "if (run && mark.nonce === run.nonce && !run.incomplete) {",
    to: 'if (run && run.phase === "echo" && !run.incomplete) {',
  },
  {
    name: "marque de l'invite > : PS2 ne porte plus le nonce, aucune commande inachevée n'est abandonnée",
    file: LIVE_SHELL,
    from: "}$(__openbot_turn)",
    to: "}",
  },
  {
    name: "marque de l'invite > : promptvars n'est plus rétabli, le Bot qui l'éteint perd l'abandon",
    file: LIVE_SHELL,
    from: "  shopt -s promptvars\n",
    to: "",
  },
  {
    name: "fin du shell (#149) : le Bot n'est jamais prévenu que son shell est parti",
    file: LIVE_SHELL,
    from: "    if (run) run.ended = which.process.signalCode != null;\n",
    to: "",
  },
  {
    name: "fin du shell (#149) : un `exit` demandé par la commande passe pour un plantage",
    file: LIVE_SHELL,
    from: "    if (run) run.ended = which.process.signalCode != null;\n",
    to: "    if (run) run.ended = true;\n",
  },
  {
    name: "fin du shell (#149) : le résultat de la commande ne le rapporte pas",
    file: LIVE_SHELL,
    from: "      ended: current.ended,\n",
    to: "      ended: false,\n",
  },
  {
    name: "fin du shell (#149) : la phrase pour le Bot n'est pas ajoutée",
    file: SHELL,
    from: '(outcome.ended ? SHELL_REPLACED : "")',
    to: '""',
  },
  {
    name: "marque de fin (#302) : l'invite lue avec elle entre encore dans la sortie de la commande",
    file: LIVE_SHELL,
    from: '      run.phase = "ended";\n',
    to: "",
  },
  {
    name: "marque de fin (#316) : elle remet la commande à l'écho, une marque de départ lue derrière rouvre sa sortie",
    file: LIVE_SHELL,
    from: '      run.phase = "ended";\n',
    to: '      run.phase = "echo";\n',
  },
  {
    name: "fin du shell (#331) : le scanner n'est plus vidé, la fin retenue de la sortie se perd",
    file: LIVE_SHELL,
    from: "    onText(scanner.flush());\n",
    to: "",
  },
  {
    name: "fin du shell (#331) : le vidage contourne la garde de phase, l'invite retenue va à la commande suivante",
    file: LIVE_SHELL,
    from: "    onText(scanner.flush());\n",
    to: "    if (run) run.out += scanner.flush();\n",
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
async function runSuite(): Promise<Jugement> {
  const run = await lancerSuite(["test", SUITE], {
    cwd: join(ROOT, "agent-computer"),
  });
  return jugerLeLancement(run);
}

// Escouade (#354) : chaque texte de chaque mutant avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(ROOT, mutant.file),
    edits: [[mutant.from, mutant.to]],
  })),
);

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

if (!sansEchec(await runSuite())) {
  console.error(`agent-computer ${SUITE} échoue sans mutant : rien à mesurer.`);
  process.exit(1);
}

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of CHOISIS) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, "utf8");
  const count = original.split(mutant.from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
    );
    process.exit(1);
  }
  const jugement = await avecLeFichierMute(
    path,
    original,
    original.replace(mutant.from, () => mutant.to),
    runSuite,
  );
  results.push({ name: `${mutant.n}. ${mutant.name}`, jugement });
}

for (const { name, jugement } of results) {
  console.log(ligneDuJugement(jugement, name));
}
process.exit(bilanDesMutants(results.map((result) => result.jugement.verdict)));
