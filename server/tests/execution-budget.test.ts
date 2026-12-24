// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#578) : suivre chaque mois l'exécution du budget. Les fichiers fictifs du guide
 * (`docs/guide/exemples/execution-budget/`), lus par `read_file` de Microsoft 365 contre le faux
 * Graph de #27, puis le calcul que le guide fait lancer sur l'ordinateur du collègue IA.
 *
 * Ce que ces tests tiennent :
 * - la lecture que le guide annonce, mesurée sur le vrai chemin de lecture d'un fichier de OneDrive :
 *   l'export détaillé en CSV lu entier en trois appels, en lignes entières, ni coupées ni lues deux
 *   fois (#651), la note de chaque appel, et ce que le modèle reçoit ; le même export en classeur
 *   Excel, coupé plus tôt ;
 * - les deux fichiers au chapitre passent entiers ;
 * - (#654) l'export en Windows-1252 garde ses accents, avec une note qui dit la conversion ; un
 *   `.csv` typé `application/vnd.ms-excel` est lu, un vrai `.xls` reste refusé, même nommé `.csv` ;
 * - le script du guide, lancé sur la copie de ce que le collègue IA a lu, écrit les valeurs du
 *   tableau « Relire la note », recalculées ici sans lui ;
 * - chaque refus que la page annonce arrête le calcul, sur une copie abîmée d'une seule façon ;
 * - la consigne tient dans « Ce qu'il faut faire » et nomme le script et son refus.
 *
 * (#653) Les mêmes fichiers en classeurs Excel, avec feuille et cellule :
 * - les classeurs d'exemple du guide sont les CSV, refaits octet pour octet par la fixture ;
 * - `read_file` rend chaque valeur à sa feuille et à sa cellule, une formule avec sa valeur
 *   enregistrée, jamais recalculée, même périmée ou absente ;
 * - le script, sur les classeurs déposés, écrit les lignes du CSV, et chaque montant suivi de la
 *   cellule qui le porte dans ce que `read_file` rend ; écrit autrement, le même classeur donne les
 *   mêmes lignes ;
 * - chaque refus propre aux classeurs arrête le calcul, et la page les annonce ;
 * - (revue de la PR 1022) un classeur piégé, bombe ZIP, balises jamais fermées ou adresses
 *   démesurées, arrête le script en moins de 2 secondes de calcul, sans mémoire démesurée ; une
 *   cellule que `read_file` placerait ailleurs fait refuser le classeur, et ce que `read_file` ne lit
 *   pas (feuille masquée, lecture phonétique, valeur remplacée), le script ne le lit pas non plus.
 *
 * Ce qu'ils ne tiennent pas : ce que le modèle fait de la consigne, ni l'ouverture des classeurs
 * d'exemple dans Excel. Il faudrait le vrai modèle et un vrai compte.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, deflateRawSync } from "node:zlib";
import { XLSX_MIME } from "@openbot/shared/attachments";
import { extractOfficeText } from "../src/documents/office-text";
import { MAX_RESULT_CHARS, type McpCallResult } from "../src/plugins/mcp";
import { callTool } from "../src/plugins/microsoft-graph";
import { WINDOWS_1252_NOTE } from "../src/plugins/text-lines";
import { vendorAnswer } from "../src/plugins/tools";
import { MAX_INSTRUCTION_CODE_POINTS } from "../src/routines/store";
import { isMarkedUntrusted, markUntrusted } from "../src/untrusted-content";
import {
  type Cellule,
  cellulesDuCsv,
  cellulesDuVote,
  classeur,
  classeurDeFeuilles,
  classeursDuGuide,
  type Ecriture,
  partiesDuClasseur,
} from "./fixtures/execution-budget";
import { type ZipFile, xlsx, xrow, zip } from "./fixtures/office";
import { type FakeFile, startFakeMicrosoft } from "./support/fake-microsoft";

const GUIDE = join(import.meta.dir, "../../docs/guide");
const EXEMPLES = join(GUIDE, "exemples/execution-budget");
const DETAIL = "execution-detaillee-2026-11.csv";
const CHAPITRES = "execution-chapitres-2026-11.csv";
const VOTE = "budget-vote-2026.csv";
const CHAPITRES_XLSX = "execution-chapitres-2026-11.xlsx";
const VOTE_XLSX = "budget-vote-2026.xlsx";

const guide = await Bun.file(join(GUIDE, "execution-budget.md")).text();
const fichier = (nom: string) => Bun.file(join(EXEMPLES, nom)).text();
const detail = await fichier(DETAIL);
const chapitres = await fichier(CHAPITRES);
const vote = await fichier(VOTE);
/** Les classeurs d'exemple, tels que le guide les donne à télécharger. */
const octets = async (nom: string) =>
  new Uint8Array(await Bun.file(join(EXEMPLES, nom)).arrayBuffer());
const classeurVote = await octets(VOTE_XLSX);
const classeurChapitres = await octets(CHAPITRES_XLSX);

/** Les cellules d'un classeur, une seule changée : `adresse` est comme `I3`. */
function change(
  cellules: Cellule[][],
  adresse: string,
  cellule: (avant: Cellule) => Cellule,
): Cellule[][] {
  const [, lettre = "", ligne = ""] = adresse.match(/^([A-Z])(\d+)$/) ?? [];
  const r = Number(ligne) - 1;
  const c = lettre.charCodeAt(0) - 65;
  const avant = cellules[r]?.[c];
  if (!avant) throw new Error(`Cellule absente : ${adresse}`);
  return cellules.map((rangee, i) =>
    i === r ? rangee.map((x, j) => (j === c ? cellule(avant) : x)) : rangee,
  );
}
const voteEnClasseur = (
  modifier: (cellules: Cellule[][]) => Cellule[][] = (c) => c,
  ecriture?: Ecriture,
  feuille = "Budget",
) => classeur(feuille, modifier(cellulesDuVote(vote)), ecriture);
const chapitresEnClasseur = (
  modifier: (cellules: Cellule[][]) => Cellule[][] = (c) => c,
  ecriture?: Ecriture,
) => classeur("Exécution", modifier(cellulesDuCsv(chapitres)), ecriture);

/**
 * Le total voté du chapitre 012 (`Budget!I3 = F3+G3+H3`), enregistré avant la DM 1 et jamais
 * recalculé ; puis sans valeur enregistrée, comme l'écrit un programme qui ne calcule pas.
 */
const votePerime = voteEnClasseur((c) =>
  change(c, "I3", (x) => ({ ...x, nombre: "6364960" })),
);
const voteSansValeur = voteEnClasseur((c) =>
  change(c, "I3", ({ nombre: _, ...x }) => x),
);

/** Le texte d'une section du guide, de son titre au titre suivant de même niveau. */
function section(titre: string): string {
  const debut = guide.indexOf(`\n## ${titre}\n`);
  if (debut === -1) throw new Error(`Section absente du guide : ${titre}`);
  const fin = guide.indexOf("\n## ", debut + 1);
  return guide.slice(debut, fin === -1 ? undefined : fin);
}

/** Les lignes d'un CSV, sans la dernière fin de ligne. */
const lignes = (csv: string) => csv.replace(/\n$/, "").split("\n");

/** L'export détaillé en classeur Excel : codes en texte, exercice et montants en nombres. */
function enClasseur(csv: string): Uint8Array {
  const colonne = (i: number) => String.fromCharCode(65 + i);
  const NOMBRES = new Set([0, 7, 8, 9, 10]);
  const rows = lignes(csv)
    .map((ligne, r) =>
      xrow(
        r + 1,
        ligne
          .split(";")
          .map((valeur, i) => {
            const ref = `${colonne(i)}${r + 1}`;
            return r > 0 && NOMBRES.has(i)
              ? `<c r="${ref}"><v>${valeur.replace(",", ".")}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t>${valeur.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</t></is></c>`;
          })
          .join(""),
      ),
    )
    .join("");
  return xlsx([{ name: "Exécution", rows }]);
}

/** Le même texte en Windows-1252, comme l'exportent beaucoup de logiciels de finances. */
function enWindows1252(texte: string): Uint8Array {
  const AU_DELA: Record<string, number> = { œ: 0x9c, "€": 0x80 };
  return Uint8Array.from(Array.from(texte), (c) => {
    const point = c.codePointAt(0) ?? 0x3f;
    if (point < 0x80 || (point >= 0xa0 && point <= 0xff)) return point;
    return AU_DELA[c] ?? 0x3f;
  });
}

/**
 * Escouade (#654) : un classeur Excel binaire (`.xls`), reconnu à la signature d'un fichier
 * composite (D0 CF 11 E0 A1 B1 1A E1). Un texte plus loin, qu'aucun refus ne doit montrer.
 */
const DANS_LE_XLS = "Libelle;Montant;secret-du-classeur";
const CLASSEUR_BINAIRE = new Uint8Array(1024);
CLASSEUR_BINAIRE.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
CLASSEUR_BINAIRE.set(new TextEncoder().encode(DANS_LE_XLS), 512);

const DRIVE = "b!driveFinances";
const csv = (
  itemId: string,
  name: string,
  content: string | Uint8Array,
  extra: Partial<FakeFile> = {},
): FakeFile => ({
  driveId: DRIVE,
  itemId,
  name,
  mimeType: "text/csv",
  content,
  ...extra,
});

const fake = startFakeMicrosoft({
  mailboxes: {
    alice: {
      messages: [],
      events: [],
      files: [
        csv("01DETAIL", DETAIL, detail),
        csv("01CHAPITRES", CHAPITRES, chapitres),
        csv("01VOTE", VOTE, vote),
        csv(
          "01CLASSEUR",
          "execution-detaillee-2026-11.xlsx",
          enClasseur(detail),
          {
            mimeType: XLSX_MIME,
          },
        ),
        csv("01ANSI", DETAIL, enWindows1252(detail)),
        csv("01ANSICHAP", CHAPITRES, enWindows1252(chapitres)),
        // Un type que Windows peut donner à un .csv quand Excel est installé.
        csv("01TYPEXLS", CHAPITRES, chapitres, {
          mimeType: "application/vnd.ms-excel",
        }),
        // Escouade (#654) : un vrai classeur binaire, sous son nom, puis renommé en .csv.
        csv("01VRAIXLS", "execution-chapitres-2026-11.xls", CLASSEUR_BINAIRE, {
          mimeType: "application/vnd.ms-excel",
        }),
        csv("01XLSRENOMME", CHAPITRES, CLASSEUR_BINAIRE, {
          mimeType: "application/vnd.ms-excel",
        }),
        // Escouade (#653) : les classeurs au chapitre du guide, et deux budgets votés dont une formule
        // n'a pas sa bonne valeur enregistrée.
        csv("01VOTEXLSX", VOTE_XLSX, classeurVote, { mimeType: XLSX_MIME }),
        csv("01CHAPXLSX", CHAPITRES_XLSX, classeurChapitres, {
          mimeType: XLSX_MIME,
        }),
        csv("01VOTEPERIME", VOTE_XLSX, votePerime, { mimeType: XLSX_MIME }),
        csv("01VOTESANSVALEUR", VOTE_XLSX, voteSansValeur, {
          mimeType: XLSX_MIME,
        }),
      ],
    },
  },
});

/** La personne pour qui la tâche programmée lit : elle seule ouvre la lecture d'un classeur. */
const alice = {
  url: fake.graphUrl,
  token: fake.issueAccessToken("alice"),
  actorId: "alice-finances",
};
const lire = (itemId: string, startLine?: number) =>
  callTool(alice, "read_file", {
    driveId: DRIVE,
    itemId,
    ...(startLine === undefined ? {} : { startLine }),
  });

const dossier = mkdtempSync(join(tmpdir(), "execution-budget-"));

afterAll(() => {
  expect(fake.sendingRequests()).toEqual([]);
  fake.stop();
  rmSync(dossier, { recursive: true, force: true });
});

/** Le script du guide, enregistré sur « l'ordinateur », puis lancé sur deux copies. */
const script = section("Installer le calcul sur son ordinateur").match(
  /```js\n([\s\S]*?)\n```/,
)?.[1];
if (!script) throw new Error("Script absent du guide");
writeFileSync(join(dossier, "ecarts-budget.mjs"), `${script}\n`);

function calculer(
  copieVote: string | Uint8Array,
  copieExecution: string | Uint8Array,
  noms: readonly [string, string] = [VOTE, CHAPITRES],
) {
  const { code, sortie } = calculerMesure(copieVote, copieExecution, noms);
  return { code, sortie };
}
function calculerMesure(
  copieVote: string | Uint8Array,
  copieExecution: string | Uint8Array,
  noms: readonly [string, string] = [VOTE, CHAPITRES],
) {
  writeFileSync(join(dossier, noms[0]), copieVote);
  writeFileSync(join(dossier, noms[1]), copieExecution);
  return lancerMesure(noms);
}

/**
 * Dépose l'original d'un fichier par `save_file_to_computer`, comme la passerelle le nomme
 * (`import-…`, avec l'extension du nom), et rend son chemin.
 */
async function deposer(itemId: string): Promise<string> {
  const result = await callTool(
    {
      ...alice,
      saveFileToComputer: async (name, bytes) => {
        const extension = /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase();
        const path = `import-${itemId}${extension ? `.${extension}` : ""}`;
        writeFileSync(join(dossier, path), bytes);
        return {
          path,
          size: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      },
    },
    "save_file_to_computer",
    { driveId: DRIVE, itemId },
  );
  expect(result.isError).toBe(false);
  return JSON.parse(result.text).path as string;
}

/**
 * Lance le script du guide sur deux fichiers déjà dans le dossier, et dit ce qu'il a coûté : son
 * temps de calcul en millisecondes, et sa mémoire résidente au plus haut, dans l'unité du système
 * (on ne la compare qu'à celle d'un lancement ordinaire). Arrêté au bout de 30 secondes.
 */
function lancerMesure(chemins: readonly string[]) {
  const fin = Bun.spawnSync(
    [process.execPath, "ecarts-budget.mjs", ...chemins],
    { cwd: dossier, timeout: 30_000 },
  );
  return {
    code: fin.exitCode,
    sortie: fin.stdout.toString(),
    calcul: Number(fin.resourceUsage.cpuTime.total) / 1000,
    memoire: fin.resourceUsage.maxRSS,
  };
}

/** Lance le script du guide sur deux fichiers déjà dans le dossier. */
function lancer(chemins: readonly string[]) {
  const { code, sortie } = lancerMesure(chemins);
  return { code, sortie };
}

/** Une sortie du script sans les cellules qu'il écrit après les montants lus dans un classeur. */
const sansCellules = (texte: string) =>
  texte.replaceAll(/ \([^()]*![^()]*\)/g, "");

/** Un montant du CSV en centimes, et un montant en centimes écrit comme le script l'écrit. */
const centimes = (texte: string) =>
  Math.round(Number(texte.replace(",", ".")) * 100);
const euros = (c: number) => {
  const a = Math.abs(c);
  const entier = String(Math.trunc(a / 100)).replace(/\B(?=(\d{3})+$)/g, " ");
  return `${c < 0 ? "-" : ""}${entier},${String(a % 100).padStart(2, "0")}`;
};

/** Les lignes d'un CSV au chapitre, par « Section;Chapitre », Total compris, colonnes en centimes. */
function parChapitre(texte: string): Map<string, Record<string, number>> {
  const [entete, ...corps] = lignes(texte);
  const noms = entete.split(";");
  const rangees = new Map<string, Record<string, number>>();
  for (const ligne of corps) {
    const champs = ligne.split(";");
    const valeur = (nom: string) => champs[noms.indexOf(nom)];
    rangees.set(
      `${valeur("Section")};${valeur("Chapitre")}`,
      Object.fromEntries(
        noms
          .map((nom, i) => [nom, champs[i]] as const)
          .filter(([, v]) => /^-?\d+,\d\d$/.test(v))
          .map(([nom, v]) => [nom, centimes(v)]),
      ),
    );
  }
  return rangees;
}

describe("la coupe, mesurée sur read_file de Microsoft 365", () => {
  test("l'export détaillé se lit entier en trois appels, en lignes entières, ni coupées ni lues deux fois (#651)", async () => {
    const source = lignes(detail);
    const lues: string[] = [];
    const appels: McpCallResult[] = [];
    let depart: number | undefined;
    // Chaque appel suit la note du précédent, comme le ferait le modèle ; cinq au plus.
    while (appels.length < 5) {
      const result = await lire("01DETAIL", depart);
      appels.push(result);
      expect(result.isError).toBe(false);
      // Le plafond d'un résultat, à chaque appel : la note est en dehors.
      expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
      const [nom, vide, ...corps] = result.text.split("\n");
      expect([nom, vide]).toEqual([DETAIL, ""]);
      lues.push(...corps);
      // La note ne dit ni le nom du fichier, ni rien de son texte.
      expect(result.note).not.toContain(DETAIL);
      const suite = result.note?.match(/call read_file with (\{[^}]*\})\.\]$/);
      if (!suite) break;
      const appel = JSON.parse(suite[1]);
      expect(appel).toEqual({
        driveId: DRIVE,
        itemId: "01DETAIL",
        startLine: lues.length + 1,
      });
      depart = appel.startLine;
    }
    expect(appels.length).toBe(3);
    // Rien de coupé, rien de lu deux fois, rien de perdu : les lignes du fichier, dans l'ordre.
    expect(lues).toEqual(source);

    // Chaque note dit la dernière ligne lue ; les deux premières, l'appel qui lit la suite.
    const fin1 = appels[0].text.split("\n").length - 2;
    const fin2 = fin1 + appels[1].text.split("\n").length - 2;
    const position = (ligne: number) =>
      source.slice(0, ligne).join("\n").length;
    expect(appels[0].note).toStartWith(
      `[truncated: lines 1 to ${fin1} were read, each one whole, up to character ${position(fin1)} of the file, which goes on. To read the rest, call read_file with `,
    );
    expect(appels[1].note).toStartWith(
      `[truncated: lines ${fin1 + 1} to ${fin2} were read, each one whole, up to character ${position(fin2)} of the file, which goes on.`,
    );
    expect(appels[2].note).toBe(
      `[Lines ${fin2 + 1} to ${source.length} were read, each one whole: the file ends there.]`,
    );
    expect(appels.map((a) => a.truncated)).toEqual([true, true, false]);

    // Le guide dit les mêmes nombres. Sans l'en-tête : les lignes de l'export.
    const total = source.length - 1;
    expect(total).toBe(407);
    expect(guide).toContain(`${total} lignes), se lit entier en trois appels`);
    expect(guide).toContain(
      `les lignes 1 à ${fin1}, puis ${fin1 + 1} à ${fin2}, puis ${fin2 + 1} à ${source.length}`,
    );

    // Ce que le modèle reçoit : le texte du fichier dans l'enveloppe des contenus extérieurs, la note
    // après elle, hors d'elle.
    for (const result of appels) {
      const recu = vendorAnswer(result);
      const enveloppe = markUntrusted(result.text, "connector result");
      expect(isMarkedUntrusted(enveloppe, "connector result")).toBe(true);
      expect(recu).toBe(`${enveloppe}\n\n${result.note}`);
    }
  });

  test("le même export en classeur Excel est coupé plus tôt : chaque valeur porte sa cellule", async () => {
    const result = await lire("01CLASSEUR");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(result.text).toContain("Exécution!H2 = 17660");
    // Une ligne est entière quand sa dernière colonne (K) est lue.
    const entieres = [...result.text.matchAll(/^Exécution!K(\d+) = /gm)].map(
      (m) => Number(m[1]),
    );
    const passent = Math.max(...entieres) - 1;
    expect(passent).toBe(61);
    // Escouade (#658) : la note, hors de l'enveloppe, comme celle d'un fichier texte.
    expect(result.note).toMatch(
      /^\[Classeur coupé : limite de 19000 caractères atteinte dans la feuille 1 sur 1, à la cellule [A-K]63\./,
    );
    expect(guide).toContain(`coupé plus tôt, après ${passent} lignes`);
  });

  test("l'export au chapitre et le budget voté passent entiers", async () => {
    for (const [itemId, nom, texte] of [
      ["01CHAPITRES", CHAPITRES, chapitres],
      ["01VOTE", VOTE, vote],
    ] as const) {
      const result = await lire(itemId);
      expect(result.isError).toBe(false);
      expect(result.truncated).toBe(false);
      expect(result.text).toBe(`${nom}\n\n${texte.trim()}`);
    }
  });

  test("un export en Windows-1252 garde ses montants et ses accents, avec une note qui dit la conversion (#654)", async () => {
    // Lu en entier en trois appels, comme en UTF-8 : les mêmes lignes, aux mêmes coupes.
    let depart: number | undefined;
    for (let appel = 0; appel < 3; appel++) {
      const ansi = await lire("01ANSI", depart);
      const utf8 = await lire("01DETAIL", depart);
      expect(ansi.isError).toBe(false);
      expect(ansi.text).toBe(utf8.text);
      expect(ansi.truncated).toBe(utf8.truncated);
      // La note de coupe d'abord, intacte (le guide reconnaît une coupe à `[truncated`), puis la
      // conversion ; toutes deux hors de l'enveloppe.
      expect(ansi.note).toBe(
        `${utf8.note?.replace('"01DETAIL"', '"01ANSI"')}\n${WINDOWS_1252_NOTE}`,
      );
      expect(vendorAnswer(ansi)).toBe(
        `${markUntrusted(ansi.text, "connector result")}\n\n${ansi.note}`,
      );
      depart = Number(utf8.note?.match(/"startLine":(\d+)/)?.[1]);
    }
    const premier = await lire("01ANSI");
    expect(premier.text).toContain(
      "2026;Budget principal;Fonctionnement;011;60611;020;Eau et assainissement;17660,00;",
    );
    expect(premier.text).toContain(
      "Libellé;Crédits ouverts;Engagé;Mandaté;Disponible",
    );
    expect(premier.text).not.toContain("\uFFFD");
    // Un export qui tient en un appel : la note ne dit que la conversion.
    const chapitresAnsi = await lire("01ANSICHAP");
    expect(chapitresAnsi.text).toBe(`${CHAPITRES}\n\n${chapitres.trim()}`);
    expect(chapitresAnsi.truncated).toBe(false);
    expect(chapitresAnsi.note).toBe(WINDOWS_1252_NOTE);
    expect(guide).toContain("Un export en Windows-1252 garde ses accents");
  });

  test("un .csv annoncé comme un classeur Excel ancien est lu comme un texte (#654)", async () => {
    const before = fake.downloads.length;
    const result = await lire("01TYPEXLS");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(`${CHAPITRES}\n\n${chapitres.trim()}`);
    expect(fake.downloads.length).toBe(before + 1);
    expect(guide).toContain("`application/vnd.ms-excel` est lu comme un texte");
  });

  test("un vrai .xls reste refusé : sous son nom sans être téléchargé, renommé en .csv sans être lu (#654)", async () => {
    const before = fake.downloads.length;
    const sousSonNom = await lire("01VRAIXLS");
    expect(sousSonNom.isError).toBe(true);
    expect(sousSonNom.definitive).toBe(true);
    expect(sousSonNom.text).toContain(
      "il est dans un ancien format de Word ou d'Excel",
    );
    expect(fake.downloads.length).toBe(before);

    for (const depart of [undefined, 2]) {
      const renomme = await lire("01XLSRENOMME", depart);
      expect(renomme.isError).toBe(true);
      expect(renomme.definitive).toBe(true);
      expect(renomme.text).toContain(
        `« ${CHAPITRES} » : il est dans un ancien format de Word ou d'Excel`,
      );
      expect(renomme.text).not.toContain(DANS_LE_XLS);
    }
    expect(fake.downloads.length).toBe(before + 2);
    expect(guide).toContain(
      "un vrai classeur `.xls` reste refusé, même renommé en `.csv`",
    );
  });
});

describe("le calcul du guide, sur l'ordinateur du collègue IA", () => {
  test("les fichiers d'exemple se tiennent : le détail somme au chapitre, chaque Total somme sa section", () => {
    const parLigne = parChapitre(chapitres);
    const [entete, ...corps] = lignes(detail);
    const noms = entete.split(";");
    const sommes = new Map<string, Record<string, number>>();
    for (const ligne of corps) {
      const champs = ligne.split(";");
      const cle = `${champs[noms.indexOf("Section")]};${champs[noms.indexOf("Chapitre")]}`;
      const somme = sommes.get(cle) ?? {};
      for (const colonne of [
        "Crédits ouverts",
        "Engagé",
        "Mandaté",
        "Disponible",
      ])
        somme[colonne] =
          (somme[colonne] ?? 0) + centimes(champs[noms.indexOf(colonne)]);
      sommes.set(cle, somme);
    }
    const sansTotaux = [...parLigne].filter(([cle]) => !cle.endsWith(";Total"));
    expect(new Map(sansTotaux)).toEqual(sommes);
    for (const fichierAuChapitre of [chapitres, vote]) {
      const rangees = parChapitre(fichierAuChapitre);
      for (const section of ["Fonctionnement", "Investissement"]) {
        const total = rangees.get(`${section};Total`);
        expect(total).toBeDefined();
        for (const [colonne, valeur] of Object.entries(total ?? {}))
          expect(
            [...rangees]
              .filter(
                ([cle]) =>
                  cle.startsWith(`${section};`) && !cle.endsWith(";Total"),
              )
              .reduce((s, [, r]) => s + (r[colonne] ?? 0), 0),
          ).toBe(valeur);
      }
    }
  });

  test("le script lit les deux chemins du dépôt et rend les valeurs du tableau « Relire la note »", async () => {
    const chemins = await Promise.all([
      deposer("01VOTE"),
      deposer("01CHAPITRES"),
    ]);
    expect(chemins).toEqual(["import-01VOTE.csv", "import-01CHAPITRES.csv"]);
    const { code, sortie } = lancer(chemins);
    expect(code).toBe(0);
    expect(sortie).not.toContain("CONTRÔLE ÉCHOUÉ");

    const votes = parChapitre(vote);
    const executions = parChapitre(chapitres);
    const ecarts: string[] = [];
    const attendu = (cle: string): string[] => {
      const v = votes.get(cle)?.["Total voté"] ?? Number.NaN;
      const e = executions.get(cle) ?? {};
      const ouverts = e["Crédits ouverts"];
      const mandate = e.Mandaté;
      if (ouverts !== v) ecarts.push(cle);
      return [
        `ouverts - voté ${euros(ouverts - v)}`,
        `reste à mandater ${euros(ouverts - mandate)}`,
        `taux de mandatement ${((mandate / ouverts) * 100).toFixed(1).replace(".", ",")} %`,
      ];
    };

    const tableau = section("Relire la note")
      .split("\n")
      .filter((ligne) =>
        /^\| (Fonctionnement|Investissement), chapitre/.test(ligne),
      )
      .map((ligne) => ligne.split("|").map((cellule) => cellule.trim()));
    expect(tableau.length).toBe(5);
    for (const [, chapitre, valeurs] of tableau) {
      const [sectionNom, code] = chapitre.split(", chapitre ");
      const ligne = sortie
        .split("\n")
        .find((l) => l.startsWith(`${chapitre} (`));
      expect(ligne).toBeDefined();
      const recalcule = attendu(`${sectionNom};${code}`);
      for (const fragment of valeurs.split(" ; ")) {
        expect(ligne).toContain(fragment);
        expect(recalcule).toContain(fragment);
      }
    }
    // Le tableau cite les chapitres que la consigne fait citer : les écarts au budget voté, puis le
    // taux de mandatement le plus bas et le plus haut de chaque section.
    ecarts.length = 0;
    const cles = [...executions.keys()].filter(
      (cle) => !cle.endsWith(";Total"),
    );
    for (const cle of cles) attendu(cle);
    expect(ecarts).toEqual(["Fonctionnement;011", "Fonctionnement;65"]);
    const taux = (cle: string) => {
      const e = executions.get(cle) ?? {};
      return e.Mandaté / e["Crédits ouverts"];
    };
    const choisis = new Set(ecarts);
    for (const sectionNom of ["Fonctionnement", "Investissement"]) {
      const parTaux = cles
        .filter((cle) => cle.startsWith(`${sectionNom};`))
        .sort((a, b) => taux(a) - taux(b));
      choisis.add(parTaux[0]);
      choisis.add(parTaux[parTaux.length - 1]);
    }
    expect(
      new Set(
        tableau.map(([, chapitre]) => chapitre.replace(", chapitre ", ";")),
      ),
    ).toEqual(choisis);
  });

  /**
   * Un cas par refus que la page annonce (« Il refuse de calculer… ») : la copie de ce que le
   * collègue IA a lu, abîmée d'une seule façon. Chaque contrôle retiré du script fait échouer le sien.
   */
  const ligneDe = (section: string, chapitre: string) =>
    `2026;Budget principal;${section};${chapitre};`;
  const sans = (texte: string, debut: string) => {
    const reste = texte
      .split("\n")
      .filter((ligne) => !ligne.startsWith(debut))
      .join("\n");
    expect(reste).not.toBe(texte);
    return reste;
  };
  const remplace = (texte: string, avant: string, apres: string) => {
    expect(texte.split(avant).length).toBe(2);
    return texte.replace(avant, apres);
  };
  const REFUS: {
    nom: string;
    vote?: (texte: string) => string;
    execution?: (texte: string) => string;
    message: string;
  }[] = [
    {
      nom: "la lecture d'un fichier a été coupée",
      // La copie d'une lecture coupée, note comprise (#651).
      execution: (t) =>
        `${t.split("\n").slice(0, 6).join("\n")}\n\n[truncated: lines 1 to 4 were read, each one whole, up to character 312 of the file, which goes on.]`,
      message: `${CHAPITRES} : la lecture du fichier a été coupée`,
    },
    {
      nom: "une colonne attendue manque",
      execution: (t) => remplace(t, ";Mandaté;", ";Mandaté (cumul);"),
      message: `${CHAPITRES} : colonne « Mandaté » absente`,
    },
    {
      nom: "un montant n'a pas la forme 3180000,00",
      execution: (t) => remplace(t, ";3180000,00;", ";3 180 000,00;"),
      message: `${CHAPITRES}, Fonctionnement, chapitre 011 : montant illisible « 3 180 000,00 »`,
    },
    {
      nom: "un fichier n'a aucune ligne Total",
      execution: (t) =>
        sans(
          sans(t, ligneDe("Fonctionnement", "Total")),
          ligneDe("Investissement", "Total"),
        ),
      message: `${CHAPITRES} : aucune ligne Total`,
    },
    {
      // La sonde de la revue de la PR 655 : sans ce refus, la commande rendait le code 0, et un
      // taux de 49,5 % pour le chapitre 23 au lieu de 25,8 %.
      nom: "une section n'a pas sa ligne Total, et un mandaté est mal recopié",
      execution: (t) =>
        remplace(
          sans(t, ligneDe("Investissement", "Total")),
          ";490427,26;",
          ";940427,26;",
        ),
      message: `${CHAPITRES}, Investissement : pas de ligne Total pour cette section`,
    },
    {
      nom: "la somme des chapitres diffère de la ligne Total",
      execution: (t) => remplace(t, ";2316758,05;", ";2316758,50;"),
      message: `${CHAPITRES}, Fonctionnement : la somme des chapitres (9 217 217,22) diffère de la ligne Total (9 217 216,77) pour « Mandaté »`,
    },
    {
      nom: "BP + DM 1 + DM 2 diffère du total voté",
      vote: (t) => remplace(t, ";6364960,00;", ";6364690,00;"),
      message: `${VOTE}, Fonctionnement, chapitre 012 : BP + DM 1 + DM 2 diffère du total voté`,
    },
    {
      nom: "crédits ouverts - engagé diffère du disponible",
      execution: (t) => remplace(t, ";861760,35", ";861760,53"),
      message: `${CHAPITRES}, Fonctionnement, chapitre 012 : crédits ouverts - engagé diffère du disponible`,
    },
    {
      nom: "un chapitre du budget voté manque dans l'export",
      execution: (t) => sans(t, ligneDe("Fonctionnement", "67")),
      message: `${CHAPITRES} : chapitre 67 (Fonctionnement) absent`,
    },
    {
      nom: "un chapitre de l'export manque dans le budget voté",
      vote: (t) => sans(t, ligneDe("Fonctionnement", "67")),
      message: `${VOTE} : chapitre 67 (Fonctionnement) absent`,
    },
    {
      // Escouade (#653) : un export détaillé n'est pas lu ligne par ligne, chacune avec ses refus.
      nom: "un fichier a plus de 10 000 lignes",
      execution: (t) =>
        `${t}\n${Array.from({ length: 10_000 }, (_, i) => ligneDe("Fonctionnement", `9${i}`)).join("\n")}\n`,
      message: `${CHAPITRES} : plus de 10 000 lignes`,
    },
  ];

  test("la page annonce chaque refus que le test essaie", () => {
    const annonce = section("Installer le calcul sur son ordinateur");
    for (const passage of [
      "la lecture d'un fichier a été coupée, ou un classeur ne se lit pas",
      "un fichier a plus de 10 000 lignes",
      "une colonne attendue manque, ou un montant n'a pas la forme `3180000,00` (dans un classeur : n'est\n  pas un nombre à deux décimales au plus, ou a le format d'une date)",
      "dans un classeur, une formule n'a pas de valeur enregistrée",
      "un fichier n'a aucune ligne `Total`, ou une section n'a pas la sienne",
      "la somme des chapitres diffère de la ligne `Total`",
      "`BP + DM 1 + DM 2` diffère du `Total voté`, ou `Crédits ouverts - Engagé` diffère\n  du `Disponible`",
      "un chapitre manque dans l'un des deux fichiers",
    ])
      expect(annonce).toContain(passage);
  });

  for (const refus of REFUS)
    test(`une copie abîmée arrête le calcul : ${refus.nom}`, async () => {
      const copieVote = (await lire("01VOTE")).text;
      const copieExecution = (await lire("01CHAPITRES")).text;
      const { code, sortie } = calculer(
        refus.vote ? refus.vote(copieVote) : copieVote,
        refus.execution ? refus.execution(copieExecution) : copieExecution,
      );
      expect(code).toBe(1);
      expect(sortie).toContain(`CONTRÔLE ÉCHOUÉ : ${refus.message}\n`);
      expect(sortie).not.toContain("taux de mandatement");
    });

  test("la consigne tient dans « Ce qu'il faut faire », et nomme le script et son refus", () => {
    // Telle qu'on la copie de la page rendue : les lignes d'un paragraphe jointes par une espace.
    const consigne = section("Créer la tâche programmée")
      .split("\n")
      .filter((ligne) => ligne.startsWith(">"))
      .map((ligne) => ligne.replace(/^> ?/, ""))
      .join("\n")
      .replace(/(?<!\n)\n(?!\n)/g, " ")
      .trim();
    expect(Array.from(consigne).length).toBeLessThanOrEqual(
      MAX_INSTRUCTION_CODE_POINTS,
    );
    expect(guide).toContain(
      `les ${MAX_INSTRUCTION_CODE_POINTS.toLocaleString("fr-FR").replace(/\s/g, " ")} caractères de **Ce qu'il`,
    );
    expect(script).toContain("CONTRÔLE ÉCHOUÉ : ");
    for (const passage of [
      "bun ecarts-budget.mjs",
      "« CONTRÔLE ÉCHOUÉ »",
      "save_file_to_computer",
      "avec le chemin du budget voté puis celui de l'export",
      VOTE,
      "execution-chapitres-AAAA-MM.csv",
      "Pour un écart au budget voté, cite les deux fichiers.",
      // Escouade (#653) : la cellule que la commande écrit pour un classeur.
      "et les cellules que la commande écrit, s'il y en a.",
      "Si tu ne peux pas lancer la commande, ne rédige pas de note : dis-le",
      "« à vérifier »",
      "« cause à vérifier »",
      "Garde la note dans cette conversation",
    ])
      expect(consigne).toContain(passage);
    expect(section("Installer le calcul sur son ordinateur")).toContain(
      "sous le nom ecarts-budget.mjs",
    );
  });
});

describe("les classeurs Excel au chapitre, avec feuille et cellule (#653)", () => {
  const NOMS = [VOTE_XLSX, CHAPITRES_XLSX] as const;

  test("les classeurs d'exemple du guide sont les CSV d'exemple, refaits octet pour octet par la fixture", async () => {
    const refaits = await classeursDuGuide();
    expect(Buffer.compare(classeurVote, refaits.vote)).toBe(0);
    expect(Buffer.compare(classeurChapitres, refaits.execution)).toBe(0);
    for (const nom of NOMS)
      expect(guide).toContain(`](exemples/execution-budget/${nom})`);
  });

  /**
   * Ce que `read_file` doit rendre d'un CSV du guide en classeur, refait ici sans la fixture :
   * chaque valeur à sa cellule, un texte entre guillemets, un nombre tel qu'Excel l'enregistre, une
   * formule après sa valeur.
   */
  function valeursAttendues(
    feuille: string,
    texte: string,
    formule: (lettre: string, ligne: number) => string | undefined,
  ): string[] {
    const rangees = lignes(texte);
    const chapitre = (rangees[0] ?? "").split(";").indexOf("Chapitre");
    return rangees.flatMap((rangee, i) =>
      rangee.split(";").map((valeur, rang) => {
        const lettre = String.fromCharCode(65 + rang);
        const nombre =
          i > 0 && rang !== chapitre && /^-?\d+(,\d\d)?$/.test(valeur);
        const f = formule(lettre, i + 1);
        return `${feuille}!${lettre}${i + 1} = ${nombre ? String(Number(valeur.replace(",", "."))) : `« ${valeur} »`}${f ? ` (formule : =${f})` : ""}`;
      }),
    );
  }
  /** Les lignes Total du budget voté d'exemple, et les lignes de chapitres qu'elles somment. */
  const TOTAUX: Record<number, [number, number] | undefined> = {
    9: [2, 8],
    15: [10, 14],
  };
  const formuleDuVote = (lettre: string, ligne: number): string | undefined => {
    const total = TOTAUX[ligne];
    if (total && "FGHI".includes(lettre))
      return `SUM(${lettre}${total[0]}:${lettre}${total[1]})`;
    if (lettre === "I" && ligne > 1 && !total)
      return `F${ligne}+G${ligne}+H${ligne}`;
    return undefined;
  };

  test("read_file rend chaque valeur des classeurs à sa feuille et à sa cellule, une formule avec sa valeur enregistrée", async () => {
    expect(
      Object.keys(TOTAUX).map((ligne) => lignes(vote)[Number(ligne) - 1]),
    ).toEqual([
      expect.stringContaining(";Fonctionnement;Total;"),
      expect.stringContaining(";Investissement;Total;"),
    ]);
    for (const [itemId, feuille, texte, formule] of [
      ["01VOTEXLSX", "Budget", vote, formuleDuVote],
      ["01CHAPXLSX", "Exécution", chapitres, () => undefined],
    ] as const) {
      const result = await lire(itemId);
      expect(result.isError).toBe(false);
      expect(result.truncated).toBe(false);
      expect(
        result.text.split("\n").filter((l) => l.startsWith(`${feuille}!`)),
      ).toEqual(valeursAttendues(feuille, texte, formule));
    }
  });

  test("le script lit les deux classeurs déposés : les lignes du CSV, chaque montant suivi de la cellule qui le porte", async () => {
    const chemins = await Promise.all([
      deposer("01VOTEXLSX"),
      deposer("01CHAPXLSX"),
    ]);
    expect(chemins).toEqual([
      "import-01VOTEXLSX.xlsx",
      "import-01CHAPXLSX.xlsx",
    ]);
    const { code, sortie } = lancer(chemins);
    expect(code).toBe(0);
    expect(sortie).not.toContain("CONTRÔLE ÉCHOUÉ");
    const [sources, ...parChapitreXlsx] = sortie.trimEnd().split("\n");
    expect(sources).toBe(
      `Sources : budget voté ${chemins[0]}, exécution ${chemins[1]}, ligne de même section et de même chapitre. Entre parenthèses, les cellules : celle de « voté » dans le budget voté, les autres dans l'exécution.`,
    );

    // Sans ses cellules, chaque ligne est celle que le script écrit sur les CSV.
    const surLesCsv = calculer(vote, chapitres);
    expect(surLesCsv.code).toBe(0);
    const [, ...parChapitreCsv] = surLesCsv.sortie.trimEnd().split("\n");
    expect(parChapitreCsv.length).toBe(12);
    expect(parChapitreXlsx.map(sansCellules)).toEqual(parChapitreCsv);

    // Chaque cellule citée est sur la ligne du chapitre, dans la colonne du montant, et porte ce
    // montant dans ce que read_file rend des deux classeurs.
    const lues = new Map<string, string>();
    for (const itemId of ["01VOTEXLSX", "01CHAPXLSX"])
      for (const ligne of (await lire(itemId)).text.split("\n")) {
        const cellule = /^(\S+![A-Z]+\d+) = (\S+)/u.exec(ligne);
        if (cellule) lues.set(cellule[1] ?? "", cellule[2] ?? "");
      }
    const montant = (adresse: string) => {
      const lu = lues.get(adresse);
      if (lu === undefined)
        throw new Error(`Cellule absente de read_file : ${adresse}`);
      return Math.round(Number(lu) * 100);
    };
    const rangDe = (texte: string, cle: string) =>
      lignes(texte).findIndex((l) => l.includes(`;${cle};`)) + 1;
    const colonneDe = (texte: string, nom: string) =>
      String.fromCharCode(
        65 + (lignes(texte)[0] ?? "").split(";").indexOf(nom),
      );
    expect([
      colonneDe(vote, "Total voté"),
      colonneDe(chapitres, "Crédits ouverts"),
      colonneDe(chapitres, "Mandaté"),
    ]).toEqual(["I", "F", "H"]);
    for (const ligne of parChapitreXlsx) {
      const [, sectionNom, chapitre] =
        /^(\S+), chapitre (\S+) \(/.exec(ligne) ?? [];
      const cle = `${sectionNom};${chapitre}`;
      expect(rangDe(vote, cle)).toBeGreaterThan(1);
      expect(rangDe(chapitres, cle)).toBeGreaterThan(1);
      const v = `Budget!I${rangDe(vote, cle)}`;
      const o = `Exécution!F${rangDe(chapitres, cle)}`;
      const m = `Exécution!H${rangDe(chapitres, cle)}`;
      const taux = (Math.round((montant(m) * 1000) / montant(o)) / 10)
        .toFixed(1)
        .replace(".", ",");
      expect(ligne.slice(ligne.indexOf(") : ") + 4).split(" ; ")).toEqual([
        `voté ${euros(montant(v))} (${v})`,
        `ouverts ${euros(montant(o))} (${o})`,
        `ouverts - voté ${euros(montant(o) - montant(v))} (${o} - ${v})`,
        `mandaté ${euros(montant(m))} (${m})`,
        `reste à mandater ${euros(montant(o) - montant(m))} (${o} - ${m})`,
        `taux de mandatement ${taux} % (${m} / ${o})`,
      ]);
    }

    // Le guide montre le chapitre 011 tel que la commande l'écrit, et la note telle qu'elle le cite.
    const ligne011 =
      parChapitreXlsx.find((l) =>
        l.startsWith("Fonctionnement, chapitre 011 ("),
      ) ?? "";
    const montres = [
      ...guide.matchAll(
        /`((?:ouverts - voté|taux de mandatement) [^`]*![^`]*)`/g,
      ),
    ].map((m) => m[1] ?? "");
    expect(montres.length).toBe(3);
    for (const fragment of montres) expect(ligne011).toContain(fragment);
    // La note reprend les cellules de la commande à la fin de la source que la consigne demande.
    const cellules011 = (debut: string) =>
      ligne011.match(new RegExp(`; ${debut} [^(]*\\(([^)]*)\\)`))?.[1];
    expect(cellules011("ouverts - voté")).toBe("Exécution!F2 - Budget!I2");
    expect(cellules011("taux de mandatement")).toBe(
      "Exécution!H2 / Exécution!F2",
    );
    expect(section("Relire la note")).toContain(
      `(${VOTE_XLSX} et ${CHAPITRES_XLSX}, Fonctionnement, chapitre 011, ${cellules011("ouverts - voté")})`,
    );
    expect(section("Relire la note")).toContain(
      `(${CHAPITRES_XLSX}, Fonctionnement, chapitre 011, ${cellules011("taux de mandatement")})`,
    );
  });

  test("le même classeur écrit autrement (préfixes, chemins absolus, textes dans les cellules, entités, compression) donne les mêmes lignes", () => {
    const attendu = calculer(classeurVote, classeurChapitres, NOMS);
    expect(attendu.code).toBe(0);
    const autrement: Ecriture = {
      prefixe: true,
      cheminsAbsolus: true,
      textesEnLigne: true,
      entites: true,
      compresse: true,
    };
    expect(
      calculer(
        voteEnClasseur(undefined, autrement),
        chapitresEnClasseur(undefined, autrement),
        NOMS,
      ),
    ).toEqual(attendu);
  });

  test("le script lit la première feuille qui a une colonne Chapitre, à partir de son en-tête, et cite ses cellules comme read_file", async () => {
    // Une feuille de notes d'abord, puis le tableau sous un titre et une ligne vide, dans une
    // feuille dont le nom s'écrit entre apostrophes, porte une entité dans le XML (`&amp;`) et deux
    // espaces que la lecture ramène à une.
    const octetsChapitres = classeurDeFeuilles([
      { nom: "Notes", lignes: [[{ texte: "Export du 30 novembre 2026" }]] },
      {
        nom: "Exécution  & DM",
        lignes: [
          [{ texte: "Exécution du budget principal" }],
          [],
          ...cellulesDuCsv(chapitres),
        ],
      },
    ]);
    const lu = await extractOfficeText(octetsChapitres);
    if (!lu.ok) throw new Error(`Lecture refusée : ${lu.reason}`);
    expect(lu.value.text).toContain("'Exécution & DM'!F4 = 3180000");

    const { code, sortie } = calculer(classeurVote, octetsChapitres, NOMS);
    expect(code).toBe(0);
    expect(sortie).toContain(
      "ouverts 3 180 000,00 ('Exécution & DM'!F4) ; ouverts - voté -15 000,00 ('Exécution & DM'!F4 - Budget!I2) ; ",
    );
    expect(sansCellules(sortie)).toBe(
      sansCellules(calculer(classeurVote, classeurChapitres, NOMS).sortie),
    );
  });

  test("un budget voté en CSV et une exécution en classeur : seules les cellules du classeur sont citées", () => {
    const { code, sortie } = calculer(vote, classeurChapitres, [
      VOTE,
      CHAPITRES_XLSX,
    ]);
    expect(code).toBe(0);
    expect(sortie).toContain(
      "Fonctionnement, chapitre 011 (Charges à caractère général) : voté 3 195 000,00 ; ouverts 3 180 000,00 (Exécution!F2) ; ouverts - voté -15 000,00 ; mandaté 2 316 758,05 (Exécution!H2) ; reste à mandater 863 241,95 (Exécution!F2 - Exécution!H2) ; taux de mandatement 72,9 % (Exécution!H2 / Exécution!F2)\n",
    );
  });

  test("une formule n'est jamais recalculée : read_file rend sa valeur enregistrée, périmée ou absente, et le script s'arrête", async () => {
    expect((await lire("01VOTEXLSX")).text.split("\n")).toContain(
      "Budget!I3 = 6449960 (formule : =F3+G3+H3)",
    );
    for (const [itemId, octetsVote, lue, message] of [
      [
        "01VOTEPERIME",
        votePerime,
        "Budget!I3 = 6364960 (formule : =F3+G3+H3)",
        `${VOTE_XLSX}, Fonctionnement, chapitre 012 : BP + DM 1 + DM 2 diffère du total voté`,
      ],
      [
        "01VOTESANSVALEUR",
        voteSansValeur,
        "Budget!I3 = valeur non enregistrée (formule : =F3+G3+H3)",
        `${VOTE_XLSX}, Fonctionnement, chapitre 012 : formule sans valeur enregistrée en Budget!I3`,
      ],
    ] as const) {
      const result = await lire(itemId);
      expect(result.isError).toBe(false);
      expect(result.text.split("\n")).toContain(lue);
      const { code, sortie } = calculer(octetsVote, classeurChapitres, NOMS);
      expect(code).toBe(1);
      expect(sortie).toContain(`CONTRÔLE ÉCHOUÉ : ${message}\n`);
      expect(sortie).not.toContain("taux de mandatement");
    }
  });

  const FEUILLE = "xl/worksheets/sheet1.xml";
  const CHAINES = "xl/sharedStrings.xml";
  /** `xml`, où `avant` est une seule fois, remplacé par `apres`. */
  function remplaceUneFois(xml: string, avant: string, apres: string): string {
    if (xml.split(avant).length !== 2)
      throw new Error(`Pas une seule fois dans le XML : ${avant}`);
    return xml.replace(avant, apres);
  }
  /** L'exécution d'exemple en classeur, le XML d'une de ses parties retouché. */
  const chapitresRetouches = (partie: string, avant: string, apres: string) =>
    chapitresEnClasseur(undefined, {
      compresse: true,
      retouche: (nom, xml) =>
        nom === partie ? remplaceUneFois(xml, avant, apres) : xml,
    });
  /** Les entrées de l'exécution d'exemple, pour en ajouter ou en remplacer. */
  const partiesChapitres = (): ZipFile[] =>
    partiesDuClasseur([{ nom: "Exécution", lignes: cellulesDuCsv(chapitres) }]);
  /**
   * Une bombe ZIP : `morceaux` fois 10 000 000 espaces, en un seul flux deflate brut d'environ
   * 10 Ko par morceau.
   */
  function bombe(morceaux: number): Uint8Array {
    const morceau = deflateRawSync(Buffer.alloc(10_000_000, 0x20), {
      level: 9,
      finishFlush: constants.Z_SYNC_FLUSH,
    });
    return new Uint8Array(
      Buffer.concat([
        ...Array.from({ length: morceaux }, () => morceau),
        deflateRawSync(Buffer.alloc(0)),
      ]),
    );
  }
  /** Le même classeur, chaque entrée annoncée dans le répertoire central avec la méthode `m`. */
  function avecMethode(octets: Uint8Array, m: number): Uint8Array {
    const copie = Buffer.from(octets);
    const central = Buffer.from("504b0102", "hex");
    for (
      let i = copie.indexOf(central);
      i !== -1;
      i = copie.indexOf(central, i + 4)
    )
      copie.writeUInt16LE(m, i + 10);
    return new Uint8Array(copie);
  }
  /**
   * Trois feuilles sans colonne Chapitre avant celle du mois, toutes vers la même partie : chaque
   * lecture la décompresse à nouveau, plus de 4 000 000 d'octets chaque fois.
   */
  function feuillesVersLaMemePartie(): Uint8Array {
    const parties = partiesChapitres().map((partie) => {
      const xml = String(partie.data);
      if (partie.name === "xl/workbook.xml")
        return {
          ...partie,
          data: remplaceUneFois(
            xml,
            "<sheets>",
            `<sheets>${[1, 2, 3].map((i) => `<sheet name="G${i}" sheetId="${10 + i}" r:id="rIdG"/>`).join("")}`,
          ),
        };
      if (partie.name === "xl/_rels/workbook.xml.rels")
        return {
          ...partie,
          data: remplaceUneFois(
            xml,
            "</Relationships>",
            '<Relationship Id="rIdG" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/grosse.xml"/></Relationships>',
          ),
        };
      return partie;
    });
    return zip([
      ...parties,
      {
        name: "xl/worksheets/grosse.xml",
        data: `<worksheet><sheetData>${"<row/>".repeat(700_000)}</sheetData></worksheet>`,
        method: 0,
      },
    ]);
  }
  /** La mémoire résidente au plus haut d'un lancement ordinaire, sur les classeurs d'exemple. */
  let repereMemoire = 0;
  const repere = () => {
    repereMemoire ||= calculerMesure(
      classeurVote,
      classeurChapitres,
      NOMS,
    ).memoire;
    return repereMemoire;
  };
  const ILLISIBLE = `${CHAPITRES_XLSX} : classeur illisible`;

  /**
   * Un cas par refus propre aux classeurs : un classeur abîmé d'une seule façon. Chacun s'arrête en
   * moins de 2 secondes de calcul ; ceux qui décompressent beaucoup, sans dépasser dix fois la
   * mémoire d'un lancement ordinaire, environ 300 Mo (revue de la PR 1022 : avec la lecture d'avant,
   * jusqu'à une minute de calcul, ou 3 Go).
   */
  const REFUS_CLASSEUR: {
    nom: string;
    vote?: Uint8Array;
    execution?: Uint8Array;
    message: string;
    memoire?: boolean;
  }[] = [
    {
      nom: "un montant a plus de deux décimales",
      execution: chapitresEnClasseur((c) =>
        change(c, "H2", (x) => ({ ...x, nombre: "2316758.055" })),
      ),
      message: `${CHAPITRES_XLSX}, Fonctionnement, chapitre 011 : montant illisible « 2316758.055 » en Exécution!H2`,
    },
    {
      nom: "un montant est un texte d'une autre forme que 3180000,00",
      execution: chapitresEnClasseur((c) =>
        change(c, "F2", () => ({ texte: "3 180 000,00" })),
      ),
      message: `${CHAPITRES_XLSX}, Fonctionnement, chapitre 011 : montant illisible « 3 180 000,00 » en Exécution!F2`,
    },
    {
      // Number("0x10") vaut 16 ; read_file montre « 0x10 ».
      nom: "un montant n'est pas écrit comme un nombre décimal",
      execution: chapitresEnClasseur((c) =>
        change(c, "H2", (x) => ({ ...x, nombre: "0x10" })),
      ),
      message: `${CHAPITRES_XLSX}, Fonctionnement, chapitre 011 : montant illisible « 0x10 » en Exécution!H2`,
    },
    {
      nom: "un montant a le format d'une date (format intégré d'Excel)",
      execution: chapitresEnClasseur((c) =>
        change(c, "H2", (x) => ({ ...x, style: "date" })),
      ),
      message: `${CHAPITRES_XLSX}, Fonctionnement, chapitre 011 : montant au format date en Exécution!H2`,
    },
    {
      nom: "un montant a le format d'une date écrit dans le classeur (dd/mm/yyyy)",
      execution: chapitresEnClasseur((c) =>
        change(c, "H2", (x) => ({ ...x, style: "dateEcrite" })),
      ),
      message: `${CHAPITRES_XLSX}, Fonctionnement, chapitre 011 : montant au format date en Exécution!H2`,
    },
    {
      nom: "un code de chapitre saisi comme un nombre a perdu son zéro",
      vote: voteEnClasseur((c) => change(c, "D2", () => ({ nombre: "11" }))),
      message: `${VOTE_XLSX} : chapitre 011 (Fonctionnement) absent`,
    },
    {
      nom: "l'archive est coupée",
      vote: classeurVote.subarray(0, classeurVote.length - 100),
      message: `${VOTE_XLSX} : classeur illisible`,
    },
    {
      nom: "une cellule n'a pas d'adresse",
      vote: voteEnClasseur(undefined, { sansAdresses: true }),
      message: `${VOTE_XLSX} : classeur illisible`,
    },
    {
      nom: "l'archive n'a pas de classeur (un document Word renommé)",
      vote: zip([{ name: "word/document.xml", data: "<w:document/>" }]),
      message: `${VOTE_XLSX} : classeur illisible`,
    },
    {
      nom: "la seule feuille est masquée",
      execution: classeurDeFeuilles([
        {
          nom: "Exécution",
          lignes: cellulesDuCsv(chapitres),
          etat: "veryHidden",
        },
      ]),
      message: ILLISIBLE,
    },
    {
      // Revue de la PR 1022 : un leurre `H2 = 1` avant la vraie, où read_file s'arrête (#1030).
      nom: "une cellule est en double",
      execution: chapitresRetouches(
        FEUILLE,
        '<c r="H2" s="1">',
        '<c r="H2" s="1"><v>1</v></c><c r="H2" s="1">',
      ),
      message: ILLISIBLE,
    },
    {
      nom: "une cellule est écrite avant la précédente",
      execution: chapitresRetouches(
        FEUILLE,
        '<c r="G2" s="1"><v>2442405.38</v></c><c r="H2" s="1"><v>2316758.05</v></c>',
        '<c r="H2" s="1"><v>2316758.05</v></c><c r="G2" s="1"><v>2442405.38</v></c>',
      ),
      message: ILLISIBLE,
    },
    {
      // read_file numérote cette ligne 3, comme si son numéro manquait, et y place ses valeurs.
      nom: "une ligne reprend le numéro de la précédente",
      execution: chapitresEnClasseur(undefined, {
        retouche: (nom, xml) =>
          nom === FEUILLE
            ? xml.replace(/<row r="3">.*?<\/row>/, (ligne) =>
                ligne.replaceAll(/ r="([A-Z]*)3"/g, (_, l) => ` r="${l}2"`),
              )
            : xml,
      }),
      message: ILLISIBLE,
    },
    {
      nom: "une cellule n'est pas dans sa ligne",
      execution: chapitresRetouches(
        FEUILLE,
        '<c r="H2" s="1">',
        '<c r="H3" s="1">',
      ),
      message: ILLISIBLE,
    },
    {
      nom: "une colonne est au-delà de XFD",
      execution: chapitresRetouches(
        FEUILLE,
        "<v>737594.62</v></c>",
        '<v>737594.62</v></c><c r="XFE2"><v>1</v></c>',
      ),
      message: ILLISIBLE,
    },
    {
      // Revue de la PR 1022 : 27 secondes de calcul avec la lecture d'avant.
      nom: "une adresse de colonne démesurée dans l'en-tête (FXSHRXW1)",
      execution: chapitresRetouches(
        FEUILLE,
        '</c></row><row r="2">',
        '</c><c r="FXSHRXW1"><v>1</v></c></row><row r="2">',
      ),
      message: ILLISIBLE,
    },
    {
      // Revue de la PR 1022 : 50 secondes de calcul avec la lecture d'avant.
      nom: "une adresse de ligne démesurée (A4294967294)",
      execution: chapitresRetouches(
        FEUILLE,
        "</sheetData>",
        '<row r="4294967294"><c r="A4294967294"><v>1</v></c></row></sheetData>',
      ),
      message: ILLISIBLE,
    },
    {
      // Des lignes vides jusqu'à la dernière d'Excel, puis une cellule dans la suivante.
      nom: "une ligne est au-delà de 1 048 576",
      execution: chapitresRetouches(
        FEUILLE,
        "</sheetData>",
        `${"<row/>".repeat(1_048_576 - lignes(chapitres).length)}<row><c r="A1048577"><v>1</v></c></row></sheetData>`,
      ),
      message: ILLISIBLE,
    },
    {
      nom: "une partie a un commentaire XML",
      execution: chapitresRetouches(
        FEUILLE,
        "<sheetData>",
        "<sheetData><!-- export du 30 novembre -->",
      ),
      message: ILLISIBLE,
    },
    {
      nom: "une feuille a plus de 100 000 valeurs",
      execution: chapitresRetouches(
        FEUILLE,
        "</sheetData>",
        `${Array.from({ length: 100_000 }, (_, i) => `<row r="${i + 100}"><c r="A${i + 100}"><v>1</v></c></row>`).join("")}</sheetData>`,
      ),
      message: ILLISIBLE,
    },
    {
      nom: "l'archive a plus de 1 000 fichiers",
      execution: zip([
        ...partiesChapitres(),
        ...Array.from({ length: 1_000 }, (_, i) => ({
          name: `xl/media/vide${i}.bin`,
          data: "",
          method: 0 as const,
        })),
      ]),
      message: ILLISIBLE,
    },
    {
      // #1030 : read_file refuse cette archive ; le script y lisait la dernière des deux feuilles.
      nom: "l'archive a deux fichiers du même nom",
      execution: zip([...partiesChapitres(), ...partiesChapitres().slice(-1)]),
      message: ILLISIBLE,
    },
    {
      nom: "une entrée a une compression que le script ne connaît pas",
      execution: avecMethode(classeurChapitres, 12),
      message: ILLISIBLE,
    },
    {
      // Revue de la PR 1022 : 3 Go de mémoire avec la lecture d'avant.
      nom: "la feuille dépasse 10 000 000 octets une fois décompressée (une bombe ZIP de 1 Go)",
      execution: zip(
        partiesChapitres().map((partie) =>
          partie.name === FEUILLE
            ? { name: FEUILLE, data: "", method: 8, raw: bombe(100) }
            : partie,
        ),
      ),
      message: ILLISIBLE,
      memoire: true,
    },
    {
      nom: "des feuilles qui renvoient à la même partie dépassent ensemble 10 000 000 octets",
      execution: feuillesVersLaMemePartie(),
      message: ILLISIBLE,
      memoire: true,
    },
  ];

  for (const refus of REFUS_CLASSEUR)
    test(`un classeur abîmé arrête le calcul : ${refus.nom}`, () => {
      const { code, sortie, calcul, memoire } = calculerMesure(
        refus.vote ?? classeurVote,
        refus.execution ?? classeurChapitres,
        NOMS,
      );
      expect(code).toBe(1);
      expect(sortie).toContain(`CONTRÔLE ÉCHOUÉ : ${refus.message}\n`);
      expect(sortie).not.toContain("taux de mandatement");
      expect(calcul).toBeLessThan(2_000);
      if (refus.memoire) expect(memoire).toBeLessThan(10 * repere());
    });

  test("le script ne décompresse que les parties qu'il lit : une bombe ZIP et une entrée abîmée à côté ne changent rien", () => {
    const avecBombe = zip([
      ...partiesChapitres(),
      { name: "xl/media/bombe.bin", data: "", method: 8, raw: bombe(100) },
      {
        name: "xl/media/abime.bin",
        data: "",
        method: 8,
        raw: new Uint8Array([0xff, 0xff, 0xff, 0xff]),
      },
    ]);
    const { code, sortie, calcul, memoire } = calculerMesure(
      classeurVote,
      avecBombe,
      NOMS,
    );
    expect({ code, sortie }).toEqual(
      calculer(classeurVote, classeurChapitres, NOMS),
    );
    expect(calcul).toBeLessThan(2_000);
    expect(memoire).toBeLessThan(10 * repere());
  });

  test("des balises jamais fermées ne coûtent pas un temps quadratique, et ne sont pas lues (revue de la PR 1022)", () => {
    const attendu = calculer(classeurVote, classeurChapitres, NOMS);
    for (const piege of [
      // 62 et 54 secondes de calcul avec la lecture d'avant.
      chapitresRetouches(
        FEUILLE,
        "</row></sheetData>",
        `${"<c>".repeat(300_000)}<c r="J15"><v>1</v></c></row></sheetData>`,
      ),
      chapitresRetouches(
        CHAINES,
        "</sst>",
        `${"<si>".repeat(240_000)}<si><t>fin</t></si></sst>`,
      ),
      chapitresRetouches(
        FEUILLE,
        "</sheetData>",
        `${"<row>".repeat(200_000)}<row r="100"></row></sheetData>`,
      ),
    ]) {
      const { code, sortie, calcul } = calculerMesure(
        classeurVote,
        piege,
        NOMS,
      );
      expect({ code, sortie }).toEqual(attendu);
      expect(calcul).toBeLessThan(2_000);
    }
  });

  test("des colonnes au-delà de Z : chaque montant est cité à sa cellule, comme read_file la nomme", async () => {
    // Les deux tableaux commencent en W : leurs colonnes vont de W à AE, de part et d'autre de Z.
    const decale: Ecriture = { decalage: 22 };
    const octetsVote = classeur("Budget", cellulesDuCsv(vote), decale);
    const octetsChapitres = chapitresEnClasseur(undefined, decale);
    for (const [octets, cellule] of [
      [octetsVote, "Budget!AE2 = 3195000"],
      [octetsChapitres, "Exécution!AB2 = 3180000"],
      [octetsChapitres, "Exécution!AD2 = 2316758.05"],
    ] as const) {
      const lu = await extractOfficeText(octets);
      if (!lu.ok) throw new Error(`Lecture refusée : ${lu.reason}`);
      expect(lu.value.text.split("\n")).toContain(cellule);
    }
    const { code, sortie } = calculer(octetsVote, octetsChapitres, NOMS);
    expect(code).toBe(0);
    expect(sansCellules(sortie)).toBe(
      sansCellules(calculer(classeurVote, classeurChapitres, NOMS).sortie),
    );
    expect(sortie).toContain(
      "ouverts - voté -15 000,00 (Exécution!AB2 - Budget!AE2) ; mandaté 2 316 758,05 (Exécution!AD2) ; ",
    );
  });

  test("une feuille dont le nom a une espace est citée entre apostrophes, comme read_file la nomme", async () => {
    const octetsVote = voteEnClasseur(undefined, undefined, "Budget voté");
    const lu = await extractOfficeText(octetsVote);
    if (!lu.ok) throw new Error(`Lecture refusée : ${lu.reason}`);
    expect(lu.value.text.split("\n")).toContain(
      "'Budget voté'!I2 = 3195000 (formule : =F2+G2+H2)",
    );
    const { code, sortie } = calculer(octetsVote, classeurChapitres, NOMS);
    expect(code).toBe(0);
    expect(sortie).toContain(
      "voté 3 195 000,00 ('Budget voté'!I2) ; ouverts 3 180 000,00 (Exécution!F2) ; ouverts - voté -15 000,00 (Exécution!F2 - 'Budget voté'!I2) ; ",
    );
  });

  test("une feuille masquée n'est pas lue : le script prend la première feuille visible qui a une colonne Chapitre", async () => {
    // Une ancienne version de l'export, masquée, avant la feuille du mois.
    const octets = classeurDeFeuilles([
      {
        nom: "Ancienne",
        lignes: change(cellulesDuCsv(chapitres), "H2", (x) => ({
          ...x,
          nombre: "1316758.05",
        })),
        etat: "hidden",
      },
      { nom: "Exécution", lignes: cellulesDuCsv(chapitres) },
    ]);
    const lu = await extractOfficeText(octets);
    if (!lu.ok) throw new Error(`Lecture refusée : ${lu.reason}`);
    expect(lu.value.text).toContain(
      "Ancienne!H2 (feuille masquée) = 1316758.05",
    );
    expect(lu.value.text).toContain("Exécution!H2 = 2316758.05");
    expect(calculer(classeurVote, octets, NOMS)).toEqual(
      calculer(classeurVote, classeurChapitres, NOMS),
    );
  });

  test("ce que read_file ne lit pas, le script ne le lit pas non plus", async () => {
    // Une lecture phonétique dans une chaîne, une valeur remplacée dans une cellule, des lignes sans
    // numéro, des balises fermées avec une espace.
    const octets = chapitresEnClasseur(undefined, {
      retouche: (nom, xml) => {
        if (nom === CHAINES)
          return remplaceUneFois(
            xml,
            "<t>Chapitre</t>",
            '<t>Chapitre</t><rPh sb="0" eb="1"><t>ショウ</t></rPh>',
          );
        if (nom !== FEUILLE) return xml;
        return remplaceUneFois(
          xml,
          '<c r="H2" s="1"><v>',
          '<c r="H2" s="1"><v>1</v><v>',
        )
          .replace(/<row r="\d+">/g, "<row>")
          .replaceAll("</c>", "</c >");
      },
    });
    const lu = await extractOfficeText(octets);
    if (!lu.ok) throw new Error(`Lecture refusée : ${lu.reason}`);
    expect(lu.value.text.split("\n")).toEqual(
      expect.arrayContaining([
        "Exécution!D1 = « Chapitre »",
        "Exécution!H2 = 2316758.05",
      ]),
    );
    expect(calculer(classeurVote, octets, NOMS)).toEqual(
      calculer(classeurVote, classeurChapitres, NOMS),
    );
  });

  test("un montant au format monétaire compte ; au format date, read_file le montre comme une date", async () => {
    const enEuros = chapitresEnClasseur((c) =>
      change(c, "H2", (x) => ({ ...x, style: "euros" })),
    );
    expect(calculer(classeurVote, enEuros, NOMS)).toEqual(
      calculer(classeurVote, classeurChapitres, NOMS),
    );
    const enDate = chapitresEnClasseur((c) =>
      change(c, "H2", (x) => ({ ...x, style: "date" })),
    );
    const lu = await extractOfficeText(enDate);
    if (!lu.ok) throw new Error(`Lecture refusée : ${lu.reason}`);
    expect(lu.value.text).toMatch(
      /^Exécution!H2 = \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/m,
    );
  });

  test("la page dit comment préparer un classeur, et pourquoi une formule d'écart ne remplace pas la commande", () => {
    const preparer = section("Préparer les deux fichiers").replace(/\s+/g, " ");
    for (const passage of [
      "dans la première feuille visible qui a une colonne `Chapitre`",
      "Une feuille masquée n'est pas lue.",
      "**Les montants sont des nombres**, à deux décimales au plus",
      "Un montant au format date ou heure arrête le calcul",
      "**Les codes de chapitre sont du texte** : `011`, pas `11`",
      "**Une formule compte pour la valeur que le classeur a enregistrée.**",
      "Une formule sans valeur enregistrée arrête le calcul.",
      "remplacez `.csv` par `.xlsx`",
      "**Une formule d'écart ne remplace pas la commande.**",
    ])
      expect(preparer).toContain(passage);
    expect(section("Faire l'essai")).toContain(
      `déposez \`${VOTE_XLSX}\` et\n\`${CHAPITRES_XLSX}\`, et remplacez \`.csv\` par \`.xlsx\``,
    );
  });

  test("la page dit quand un classeur ne se lit pas, et ce que le script ne voit pas", () => {
    const installer = section("Installer le calcul sur son ordinateur").replace(
      /\s+/g,
      " ",
    );
    for (const passage of [
      "plus de 1 000 fichiers",
      "plus de 10 000 000 octets une fois décompressés",
      "une feuille de plus de 100 000 valeurs",
      "une cellule n'a pas d'adresse, est en double, vient avant la précédente, n'est pas dans sa ligne ou dépasse la dernière cellule d'une feuille (XFD1048576)",
      "une feuille masquée ne l'est jamais",
      "Le script ne décompresse que ce qu'il lit.",
      "### Ce que le script ne voit pas",
      "**Une valeur périmée qui reste cohérente.**",
      "**Une ligne ou une colonne masquée** est lue comme les autres.",
    ])
      expect(installer).toContain(passage);
    // Les bornes que la page annonce sont celles du script.
    for (const borne of [
      "nombre > 1000",
      "let reste = 10_000_000;",
      "++valeurs > 100_000",
      "suivante > 16384",
      "numero > 1048576",
      "lignes.length > 10_000",
    ])
      expect(script).toContain(borne);
  });
});
