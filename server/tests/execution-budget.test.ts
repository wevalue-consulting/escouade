// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#578) : suivre chaque mois l'exécution du budget. Les fichiers fictifs du guide
 * (`docs/guide/exemples/execution-budget/`), lus par `read_file` de Microsoft 365 contre le faux
 * Graph de #27, puis le calcul que le guide fait lancer sur l'ordinateur du collègue IA.
 *
 * Ce que ces tests tiennent :
 * - la coupe que le guide annonce, mesurée sur le vrai chemin de lecture d'un fichier de OneDrive :
 *   combien de lignes de l'export détaillé arrivent entières, en CSV et en classeur Excel, et ce que
 *   le modèle reçoit ;
 * - les deux fichiers au chapitre passent entiers ;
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
import { MAX_RESULT_CHARS } from "../src/plugins/mcp";
import { callTool } from "../src/plugins/microsoft-graph";
import { vendorAnswer } from "../src/plugins/tools";
import { MAX_INSTRUCTION_CODE_POINTS } from "../src/routines/store";
import { isMarkedUntrusted } from "../src/untrusted-content";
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
        // Un type que Windows peut donner à un .csv quand Excel est installé.
        csv("01TYPEXLS", CHAPITRES, chapitres, {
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
const lire = (itemId: string) =>
  callTool(alice, "read_file", { driveId: DRIVE, itemId });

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
  test("l'export détaillé est coupé au milieu d'une ligne, et le guide dit combien de lignes passent", async () => {
    const result = await lire("01DETAIL");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(true);
    // La note ne dit ni combien il manque, ni comment lire la suite.
    const NOTE = "\n\n[truncated: the file is longer than this]";
    expect(result.text).toEndWith(NOTE);
    expect(result.text.length).toBe(MAX_RESULT_CHARS + NOTE.length);

    const source = lignes(detail);
    const lu = result.text.slice(0, -NOTE.length).split("\n");
    expect(lu.slice(0, 2)).toEqual([DETAIL, ""]);
    const corps = lu.slice(2);
    let entieres = 0;
    while (entieres < corps.length - 1 && corps[entieres] === source[entieres])
      entieres += 1;
    // Toutes les lignes lues sont entières, sauf la dernière, qui commence la suivante.
    expect(entieres).toBe(corps.length - 1);
    const coupee = corps[entieres];
    expect(source[entieres].startsWith(coupee)).toBe(true);
    expect(coupee.length).toBeLessThan(source[entieres].length);

    // Sans l'en-tête : les lignes de l'export.
    const total = source.length - 1;
    const passent = entieres - 1;
    expect({ total, passent }).toEqual({ total: 407, passent: 180 });
    expect(guide).toContain(`${total} lignes), est coupé`);
    expect(guide).toContain(`en lit les ${passent} premières lignes entières`);

    // Ce que le modèle reçoit : le même texte dans l'enveloppe des contenus extérieurs, note comprise.
    const recu = vendorAnswer(result);
    expect(isMarkedUntrusted(recu, "connector result")).toBe(true);
    expect(recu).toContain(`${coupee}${NOTE}\n</`);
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

  test("un export en Windows-1252 garde ses montants et perd ses accents", async () => {
    const result = await lire("01ANSI");
    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      "2026;Budget principal;Fonctionnement;011;60611;020;Eau et assainissement;17660,00;",
    );
    // U+FFFD, le caractère de remplacement, à la place de chaque lettre accentuée.
    expect(result.text).toContain(
      "Libell\uFFFD;Cr\uFFFDdits ouverts;Engag\uFFFD;Mandat\uFFFD;Disponible",
    );
    expect(result.text).not.toContain("é");
    expect(guide).toContain("chaque lettre accentuée devient `�`");
  });

  test("un .csv annoncé comme un classeur Excel ancien est refusé comme un .xls, sans être lu", async () => {
    const before = fake.downloads.length;
    const result = await lire("01TYPEXLS");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("ancien format");
    expect(fake.downloads.length).toBe(before);
    expect(guide).toContain("`application/vnd.ms-excel`");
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
      execution: (t) =>
        `${t.split("\n").slice(0, 6).join("\n")}\n\n[truncated: the file is longer than this]`,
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
