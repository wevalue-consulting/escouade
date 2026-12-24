// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de ce que tient une lecture de message pendant son analyse (#596) : la liste des pièces
 * (`read_mail`, `summarize_mail`) ne tient aucune pièce (#317), `read_attachment` ne tient que la
 * pièce lue, rassemblée, sans ses morceaux ni les autres pièces (#350, #389), et la source reçue en
 * flux n'est pas gardée à mesure (#404). Chaque mutant garde tout ou partie du corps du message :
 * les objets mêmes que rend l'analyse, ou, à côté, une vue, une copie ou une chaîne décodée
 * (revue de la PR 989).
 *
 *   cd server && bun scripts/mutants-memoire-messagerie.ts       # tous
 *   cd server && bun scripts/mutants-memoire-messagerie.ts 1 4   # seulement ces numéros
 *
 * La suite est lancée sur les seuls tests de ce que tient la lecture au milieu de son analyse (`-t`,
 * le `describe` de #596 dans `messagerie-lectures.test.ts`) : le suivi objet par objet, et la mesure
 * de la mémoire dans un processus à part, qui lit `messagerie.ts` tel que le mutant l'a laissé. Un
 * mutant tué l'est par eux, pas par un test du contenu lu. Sans base. Chaque mutant modifie un ou
 * plusieurs passages de `messagerie.ts`, lance ces tests, puis remet le fichier tel qu'il était, quoi
 * qu'il arrive. Un mutant est tué quand la suite échoue. Le banc sort en erreur si la suite échoue
 * sans mutant, si un texte à muter n'apparaît pas exactement une fois, ou si un mutant survit.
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
  numerosDemandes,
  verifierLesTextes,
} from "./support/mutants";

const ROOT = join(import.meta.dir, "..", "..");

type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Les passages remplacés, chacun présent une seule fois dans le fichier. */
  edits: readonly (readonly [from: string, to: string])[];
};

const MESSAGERIE = "server/src/plugins/messagerie.ts";
const SUITE = "tests/messagerie-lectures.test.ts";
/** Le nom du `describe` de #596, que `-t` cherche dans le nom de chaque test. */
const TESTS_DE_LA_MEMOIRE = "ce que tient la lecture au milieu de son analyse";

/** Chaque morceau de chaque pièce gardé, et plus seulement ceux de la pièce lue. */
const TOUS_LES_MORCEAUX = [
  "        if (celleCi) morceaux.push(morceau);",
  "        morceaux.push(morceau);",
] as const;

/** Une liste à côté de celle des pièces, tenue jusqu'à la fin de l'analyse (revue de la PR 989). */
const A_COTE = [
  "    const pieces: PieceListee[] = [];\n",
  "    const pieces: PieceListee[] = [];\n    const tenusAilleurs: unknown[] = [];\n",
] as const;

/** Ce que `expression` fait de chaque morceau de chaque pièce, gardé dans la liste d'à côté. */
function chaqueMorceauGardeEn(expression: string) {
  return [
    "        octets += morceau.length;\n",
    `        octets += morceau.length;\n        tenusAilleurs.push(${expression});\n`,
  ] as const;
}

const MUTANTS: Mutant[] = [
  {
    name: "toutes les pièces : les morceaux de chacune tenus jusqu'à la fin de l'analyse, en liste comme en lecture (le mutant de la PR 401)",
    file: MESSAGERIE,
    edits: [TOUS_LES_MORCEAUX],
  },
  {
    name: "la pièce lue tenue deux fois : ses morceaux restent une fois rassemblés",
    file: MESSAGERIE,
    edits: [["          morceaux = [];\n", ""]],
  },
  {
    name: "chaque pièce rassemblée et tenue jusqu'à la fin de l'analyse, comme `simpleParser` avant #317",
    file: MESSAGERIE,
    edits: [
      [
        "    const pieces: PieceListee[] = [];\n",
        "    const pieces: PieceListee[] = [];\n    const rassemblees: Buffer[] = [];\n",
      ],
      TOUS_LES_MORCEAUX,
      [
        "        pieces.push(listee);\n",
        "        pieces.push(listee);\n        rassemblees.push(Buffer.concat(morceaux, octets));\n        if (!celleCi) morceaux = [];\n",
      ],
    ],
  },
  {
    name: "la source reçue en flux tenue à mesure, jusqu'à la fin de l'analyse (le contraire de #404)",
    file: MESSAGERIE,
    edits: [
      [
        "    pipeline(source, analyseur, (erreur) => {",
        '    const recue: unknown[] = [];\n    source.on("data", (bloc: unknown) => recue.push(bloc));\n    pipeline(source, analyseur, (erreur) => {',
      ],
    ],
  },
  {
    name: "la source reçue en flux rassemblée avant d'être analysée (avant #404)",
    file: MESSAGERIE,
    edits: [
      [
        "    pipeline(source, analyseur, (erreur) => {\n      if (erreur) echoue(erreur);\n    });",
        '    const recue: Buffer[] = [];\n    source.on("data", (bloc: Buffer) => recue.push(bloc));\n    source.once("error", echoue);\n    source.once("end", () => analyseur.end(Buffer.concat(recue)));',
      ],
    ],
  },
  {
    name: "la pièce demandée n'est jamais gardée : read_attachment ne tient rien",
    file: MESSAGERIE,
    edits: [
      [
        "      const celleCi = pieces.length === garder;",
        "      const celleCi = false;",
      ],
    ],
  },
  {
    name: "une vue de chaque morceau de chaque pièce gardée à côté (`subarray`) : elle tient la mémoire du morceau, pas l'objet (revue de la PR 989)",
    file: MESSAGERIE,
    edits: [A_COTE, chaqueMorceauGardeEn("morceau.subarray(0)")],
  },
  {
    name: "une copie de chaque morceau de chaque pièce gardée à côté (`Uint8Array#slice`) : un autre objet, une autre mémoire (revue de la PR 989)",
    file: MESSAGERIE,
    edits: [
      A_COTE,
      chaqueMorceauGardeEn("Uint8Array.prototype.slice.call(morceau)"),
    ],
  },
  {
    name: "chaque morceau de chaque pièce décodé en chaîne et gardé à côté (revue de la PR 989)",
    file: MESSAGERIE,
    edits: [A_COTE, chaqueMorceauGardeEn('morceau.toString("latin1")')],
  },
  {
    name: "une vue de chaque bloc de la source reçue en flux gardée à mesure (revue de la PR 989)",
    file: MESSAGERIE,
    edits: [
      [
        "    pipeline(source, analyseur, (erreur) => {",
        '    const recue: unknown[] = [];\n    source.on("data", (bloc: Buffer) => recue.push(bloc.subarray(0)));\n    pipeline(source, analyseur, (erreur) => {',
      ],
    ],
  },
  {
    name: "une copie de chaque bloc de la source reçue en flux gardée à mesure (`Buffer.from`) (revue de la PR 989)",
    file: MESSAGERIE,
    edits: [
      [
        "    pipeline(source, analyseur, (erreur) => {",
        '    const recue: unknown[] = [];\n    source.on("data", (bloc: Buffer) => recue.push(Buffer.from(bloc)));\n    pipeline(source, analyseur, (erreur) => {',
      ],
    ],
  },
  {
    name: "chaque morceau de chaque pièce rassemblé seul et gardé à côté : des rassemblements de moins d'une demi-pièce (revue de la PR 989)",
    file: MESSAGERIE,
    edits: [A_COTE, chaqueMorceauGardeEn("Buffer.concat([morceau])")],
  },
  // Escouade (#1009) : ce que les mesures de #596 ne voyaient pas.
  {
    name: "le message reçu en flux rassemblé par `messageDe`, avant `lireSource` (avant #404)",
    file: MESSAGERIE,
    edits: [
      [
        "  return { trouve: true, lu: await lireSource(content, numero) };",
        "  const recue: Buffer[] = [];\n  for await (const bloc of content) recue.push(bloc as Buffer);\n  return { trouve: true, lu: await lireSource(Buffer.concat(recue), numero) };",
      ],
    ],
  },
  {
    name: "un cache du module garde la dernière pièce lue, d'une lecture à l'autre",
    file: MESSAGERIE,
    edits: [
      [
        "async function messageDe(\n",
        "const derniere: { lue?: unknown } = {};\nasync function messageDe(\n",
      ],
      [
        "  return { trouve: true, lu: await lireSource(content, numero) };",
        "  const lu = await lireSource(content, numero);\n  derniere.lue = lu.gardee ?? derniere.lue;\n  return { trouve: true, lu };",
      ],
    ],
  },
  {
    name: "chaque morceau de chaque pièce gardé en tableau de nombres (`Array.from`) : il ne vit que dans le tas JavaScript",
    file: MESSAGERIE,
    edits: [A_COTE, chaqueMorceauGardeEn("Array.from(morceau)")],
  },
];

/**
 * Par le lanceur commun, avec sa borne ; jugé par le juge commun (`jugerLeLancement`) : un fichier
 * qui ne se charge plus rend le mutant INVALIDE, ni tué ni survivant (#517).
 */
async function runSuite(): Promise<Jugement> {
  const run = await lancerSuite(["test", "-t", TESTS_DE_LA_MEMOIRE, SUITE], {
    cwd: join(ROOT, "server"),
  });
  return jugerLeLancement(run);
}

const only = numerosDemandes(process.argv.slice(2));
const chosen = MUTANTS.map((mutant, index) => ({
  ...mutant,
  name: `${index + 1}. ${mutant.name}`,
})).filter((_, index) => only.length === 0 || only.includes(index + 1));

// Chaque texte de chaque mutant choisi, avant la première suite (#354).
verifierLesTextes(
  chosen.map((mutant) => ({
    nom: mutant.name,
    chemin: join(ROOT, mutant.file),
    edits: mutant.edits,
  })),
);

if ((await runSuite()).verdict !== "survit") {
  console.error(
    `${SUITE} (-t « ${TESTS_DE_LA_MEMOIRE} ») échoue sans mutant : rien à mesurer.`,
  );
  process.exit(1);
}

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of chosen) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, "utf8");
  let mutated = original;
  for (const [from, to] of mutant.edits)
    mutated = mutated.replace(from, () => to);
  const jugement = await avecLeFichierMute(path, original, mutated, runSuite);
  console.log(ligneDuJugement(jugement, mutant.name));
  results.push({ name: mutant.name, jugement });
}

process.exit(bilanDesMutants(results.map((result) => result.jugement.verdict)));
