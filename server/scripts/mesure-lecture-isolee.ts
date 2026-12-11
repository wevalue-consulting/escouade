// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : ce que coûte l'isolement par le noyau du lecteur de documents. Le temps d'une
 * lecture, de la création du processus à sa fin, et son pic de mémoire résidente, avant et après,
 * pour un PDF de 20 pages et un document Word.
 *
 *   cd server && bun scripts/mesure-lecture-isolee.ts
 *
 * « Avant » : les mêmes enfants, copiés dans un dossier temporaire avec une fermeture réduite à ce
 * qu'elle était avant #609 (les API réseau de JavaScript, sans `confineTheReader`). Rien dans le code
 * livré ne permet de lancer un lecteur sans son isolement : la copie est faite ici, pour la mesure.
 * « Après » : les vrais enfants, `server/src/documents`. Les deux sont lancés comme leur lanceur les
 * lance (`runChild` de `pdf-text.ts` et `office-text.ts`), à tour de rôle, `PASSAGES` fois chacun (10
 * par défaut) ; la table donne la médiane et le plus lent.
 *
 * Le pic de mémoire est `ru_maxrss` du processus, relancement compris : le noyau garde le plus haut
 * des deux programmes. Hors de Linux, rien n'est isolé, et « avant » et « après » ne diffèrent que du
 * bruit : la mesure le dit. La CI la lance dans l'image tout-en-un et en écrit la table dans le
 * résumé du job.
 */
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { docx, wp } from "../tests/fixtures/office";
import { buildPdf } from "../tests/fixtures/pdf";

const SERVER = join(import.meta.dir, "..");
const DOCUMENTS = join(SERVER, "src", "documents");
const PASSAGES = Number(process.env.PASSAGES ?? "10");

/**
 * La fermeture d'avant #609 : `pdf-child-sandbox.ts` sans l'appel à l'isolement, ni son paramètre,
 * ni l'import de `confineTheReader`. Si le fichier change au point que l'un de ces passages n'y est
 * plus, la mesure s'arrête plutôt que de comparer deux lecteurs isolés.
 */
function fermetureDAvant(): string {
  let source = readFileSync(join(DOCUMENTS, "pdf-child-sandbox.ts"), "utf8");
  for (const passage of [
    'import { confineTheReader } from "./kernel-sandbox";\n',
    "  confine: () => unknown = confineTheReader,\n",
    "  try {\n    confine();\n  } catch {\n    refuseUnconfined();\n  }\n",
  ]) {
    if (!source.includes(passage)) {
      throw new Error(
        `pdf-child-sandbox.ts ne contient plus ${JSON.stringify(passage)} : la copie d'avant #609 serait isolée.`,
      );
    }
    source = source.replace(passage, "");
  }
  return source;
}

/** Une copie de `src/documents` dont la fermeture n'appelle pas `confineTheReader`. */
function copieSansIsolement(): string {
  const dossier = mkdtempSync(join(tmpdir(), "escouade-avant-609-"));
  for (const fichier of readdirSync(DOCUMENTS)) {
    if (fichier.endsWith(".ts")) {
      copyFileSync(join(DOCUMENTS, fichier), join(dossier, fichier));
    }
  }
  writeFileSync(join(dossier, "pdf-child-sandbox.ts"), fermetureDAvant());
  symlinkSync(join(SERVER, "node_modules"), join(dossier, "node_modules"));
  return dossier;
}

type Lecture = { ms: number; maxRssMo: number; sortie: string };

/** `ru_maxrss` : des kilo-octets sous Linux, des octets sous macOS. Un Bun en occupe plus de 10 Mo. */
function enMo(maxRss: number): number {
  const octets = maxRss < 10 * 1024 * 1024 ? maxRss * 1024 : maxRss;
  return octets / (1024 * 1024);
}

async function lire(
  script: string,
  limites: object,
  octets: Uint8Array,
): Promise<Lecture> {
  const debut = performance.now();
  const child = Bun.spawn(
    [
      process.execPath,
      "--smol",
      "--no-env-file",
      "--no-install",
      script,
      JSON.stringify(limites),
    ],
    {
      cwd: dirname(script),
      env: { DO_NOT_TRACK: "1" },
      stdin: octets,
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  const sortie = await new Response(child.stdout).text();
  await child.exited;
  const ms = performance.now() - debut;
  const usage = child.resourceUsage();
  return { ms, maxRssMo: enMo(usage?.maxRSS ?? 0), sortie };
}

const mediane = (valeurs: number[]) => {
  const triees = [...valeurs].sort((a, b) => a - b);
  return triees[Math.floor(triees.length / 2)] ?? Number.NaN;
};

type Cas = {
  nom: string;
  enfant: string;
  limites: object;
  octets: Uint8Array;
  /** La lecture a-t-elle rendu le texte attendu ? Une mesure d'un enfant qui échoue ne vaut rien. */
  lu: (sortie: unknown) => boolean;
};

const pdf20 = buildPdf({
  pages: Array.from({ length: 20 }, (_, page) => ({
    kind: "text" as const,
    lines: Array.from(
      { length: 40 },
      (_, ligne) =>
        `Page ${page + 1}, ligne ${ligne + 1} : le compte rendu de la séance, sans rien de remarquable.`,
    ),
  })),
});

const word = docx(
  Array.from({ length: 400 }, (_, index) =>
    wp(`Paragraphe ${index + 1} du rapport, pour la mesure.`),
  ).join(""),
);

const CAS: Cas[] = [
  {
    nom: `PDF de 20 pages (${Math.round(pdf20.byteLength / 1024)} Ko)`,
    enfant: "pdf-text-child.ts",
    limites: { maxPages: 300, maxCharacters: 200_000 },
    octets: pdf20,
    lu: (sortie) =>
      (sortie as { ok?: unknown; pagesRead?: unknown }).ok === true &&
      (sortie as { pagesRead?: unknown }).pagesRead === 20,
  },
  {
    nom: `Word, 400 paragraphes (${Math.round(word.byteLength / 1024)} Ko)`,
    enfant: "office-text-child.ts",
    limites: {
      maxCharacters: 200_000,
      maxEntries: 10_000,
      maxEntryBytes: 64 * 1024 * 1024,
      maxTotalBytes: 64 * 1024 * 1024,
    },
    octets: word,
    lu: (sortie) => (sortie as { ok?: unknown }).ok === true,
  },
];

const avant = copieSansIsolement();
const lignes: string[] = [];
try {
  for (const cas of CAS) {
    const mesures = { avant: [] as Lecture[], après: [] as Lecture[] };
    // Une lecture de chaque, pour que le cache des fichiers soit chaud des deux côtés.
    await lire(join(avant, cas.enfant), cas.limites, cas.octets);
    await lire(join(DOCUMENTS, cas.enfant), cas.limites, cas.octets);
    for (let passage = 0; passage < PASSAGES; passage++) {
      mesures.avant.push(
        await lire(join(avant, cas.enfant), cas.limites, cas.octets),
      );
      mesures.après.push(
        await lire(join(DOCUMENTS, cas.enfant), cas.limites, cas.octets),
      );
    }
    for (const [quand, liste] of Object.entries(mesures)) {
      const ratees = liste.filter((mesure) => {
        try {
          return !cas.lu(JSON.parse(mesure.sortie));
        } catch {
          return true;
        }
      });
      if (ratees.length > 0) {
        throw new Error(
          `${cas.nom}, ${quand} : ${ratees.length} lecture(s) sans le texte attendu (${ratees[0]?.sortie.slice(0, 200) || "rien sur la sortie"}).`,
        );
      }
      const ms = liste.map((mesure) => mesure.ms);
      const mo = liste.map((mesure) => mesure.maxRssMo);
      lignes.push(
        `| ${cas.nom} | ${quand} | ${mediane(ms).toFixed(0)} ms | ${Math.max(...ms).toFixed(0)} ms | ${mediane(mo).toFixed(1)} Mo | ${Math.max(...mo).toFixed(1)} Mo |`,
      );
    }
  }
} finally {
  rmSync(avant, { recursive: true, force: true });
}

const isolement =
  process.platform === "linux"
    ? "Linux : « après » est isolé par Landlock et seccomp, avec la relance."
    : `${process.platform} : rien n'est isolé hors de Linux, « avant » et « après » ne diffèrent que du bruit.`;

console.log(`### Coût de l'isolement du lecteur de documents (#609)

${isolement} ${PASSAGES} lectures de chaque, à tour de rôle ; Bun ${Bun.version}, ${process.arch}.

| Document | Lecteur | Temps, médiane | Temps, le plus lent | Mémoire, médiane | Mémoire, la plus haute |
|---|---|---|---|---|---|
${lignes.join("\n")}
`);
