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
 * Ce qu'ils ne tiennent pas : ce que le modèle fait de la consigne. Il faudrait le vrai modèle.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XLSX_MIME } from "@openbot/shared/attachments";
import { MAX_RESULT_CHARS, type McpCallResult } from "../src/plugins/mcp";
import { callTool } from "../src/plugins/microsoft-graph";
import { WINDOWS_1252_NOTE } from "../src/plugins/text-lines";
import { vendorAnswer } from "../src/plugins/tools";
import { MAX_INSTRUCTION_CODE_POINTS } from "../src/routines/store";
import { isMarkedUntrusted, markUntrusted } from "../src/untrusted-content";
import { xlsx, xrow } from "./fixtures/office";
import { type FakeFile, startFakeMicrosoft } from "./support/fake-microsoft";

const GUIDE = join(import.meta.dir, "../../docs/guide");
const EXEMPLES = join(GUIDE, "exemples/execution-budget");
const DETAIL = "execution-detaillee-2026-11.csv";
const CHAPITRES = "execution-chapitres-2026-11.csv";
const VOTE = "budget-vote-2026.csv";

const guide = await Bun.file(join(GUIDE, "execution-budget.md")).text();
const fichier = (nom: string) => Bun.file(join(EXEMPLES, nom)).text();
const detail = await fichier(DETAIL);
const chapitres = await fichier(CHAPITRES);
const vote = await fichier(VOTE);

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

function calculer(copieVote: string, copieExecution: string) {
  writeFileSync(join(dossier, VOTE), copieVote);
  writeFileSync(join(dossier, CHAPITRES), copieExecution);
  const fin = Bun.spawnSync(
    [process.execPath, "ecarts-budget.mjs", VOTE, CHAPITRES],
    { cwd: dossier },
  );
  return { code: fin.exitCode, sortie: fin.stdout.toString() };
}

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
    expect(result.text).toMatch(
      /\[Classeur coupé : limite de 19000 caractères atteinte dans la feuille 1 sur 1, à la cellule [A-K]63\./,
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
    const deposer = async (itemId: string) => {
      const result = await callTool(
        {
          ...alice,
          saveFileToComputer: async (_name, bytes) => {
            const path = `import-${itemId}.csv`;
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
    };
    const chemins = await Promise.all([
      deposer("01VOTE"),
      deposer("01CHAPITRES"),
    ]);
    const commande = Bun.spawnSync(
      [process.execPath, "ecarts-budget.mjs", ...chemins],
      { cwd: dossier },
    );
    const code = commande.exitCode;
    const sortie = commande.stdout.toString();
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
  ];

  test("la page annonce chaque refus que le test essaie", () => {
    const annonce = section("Installer le calcul sur son ordinateur");
    for (const passage of [
      "la lecture d'un fichier a été coupée",
      "une colonne attendue manque, ou un montant n'a pas la forme `3180000,00`",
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
