// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : un document Word ou OpenDocument de OneDrive ou SharePoint lu par `read_file`,
 * contre le faux Graph de #27. Le pendant de `microsoft-graph-pdf.test.ts`.
 *
 * Ce que ces tests tiennent : le texte arrive en Markdown, sous son nom et son format ; un document
 * qu'on ne lit pas devient une phrase en français pour le modèle, marquée définitive (jamais
 * relancée) ; l'ancien format est refusé sans téléchargement ; les plafonds valent ici (taille
 * annoncée par Graph, puis octets reçus) ; le texte tient dans un résultat d'outil ; la lecture se
 * fait pour une personne, dans sa voie ; et le téléchargement garde ses portes (SharePoint seulement).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DOCX_MIME,
  MAX_OFFICE_BYTES,
  ODP_MIME,
  ODS_MIME,
  ODT_MIME,
  PPTX_MIME,
  XLSX_MIME,
} from "@openbot/shared/attachments";
import { MAX_RESULT_CHARS } from "../src/plugins/mcp";
import { callTool } from "../src/plugins/microsoft-graph";
import { vendorAnswer } from "../src/plugins/tools";
import { withReadRetries } from "../src/plugins/transient";
import { isMarkedUntrusted, markUntrusted } from "../src/untrusted-content";
import {
  ap,
  docx,
  odp,
  odpFrame,
  ods,
  odt,
  pptx,
  psp,
  wp,
  xlsx,
  xrow,
} from "./fixtures/office";
import { type FakeFile, startFakeMicrosoft } from "./support/fake-microsoft";
import { fillOfficeLane } from "./support/office-lane";

const DRIVE = "b!driveAlice";
const file = (
  itemId: string,
  name: string,
  content: Uint8Array | string,
  extra: Partial<FakeFile> = {},
): FakeFile => ({
  driveId: DRIVE,
  itemId,
  name,
  mimeType: DOCX_MIME,
  content,
  ...extra,
});

const LONG = docx(
  Array.from({ length: 2_000 }, (_, i) =>
    wp(`Paragraphe ${i} d'un long rapport annuel.`),
  ).join(""),
);
// Escouade (#571, tableur) : un long classeur, coupé dans sa première feuille.
const LONG_BOOK = xlsx([
  {
    name: "Grand livre",
    rows: Array.from({ length: 2_000 }, (_, i) =>
      xrow(
        i + 1,
        `<c r="A${i + 1}"><v>${i}</v></c><c r="B${i + 1}" t="inlineStr"><is><t>Écriture ${i}</t></is></c>`,
      ),
    ).join(""),
  },
  { name: "Annexe", rows: xrow(1, '<c r="A1"><v>1</v></c>') },
]);
// Escouade (#658) : un classeur budgétaire fictif qui dépasse le plafond, comme celui de l'essai de
// #579 : deux feuilles, une ligne d'en-têtes, puis 1 200 lignes de six champs. Chaque montant dit sa
// feuille, sa ligne et sa colonne (2 007 003 : feuille 2, ligne 700, colonne C).
const BUDGET_FIELDS = ["A", "B", "C", "D", "E", "F"];
const budgetAmount = (sheet: number, row: number, column: number) =>
  sheet * 1_000_000 + row * 10 + column;
const budgetSheet = (name: string, sheet: number) => ({
  name,
  rows: [
    xrow(
      1,
      ["Libellé", "Chapitre", "BP 2025", "BP 2026", "Écart", "Taux"]
        .map(
          (title, k) =>
            `<c r="${BUDGET_FIELDS[k]}1" t="inlineStr"><is><t>${title}</t></is></c>`,
        )
        .join(""),
    ),
    ...Array.from({ length: 1_200 }, (_, at) => {
      const row = at + 2;
      return xrow(
        row,
        [
          `<c r="A${row}" t="inlineStr"><is><t>Ligne ${row}</t></is></c>`,
          ...BUDGET_FIELDS.slice(1).map(
            (field, k) =>
              `<c r="${field}${row}"><v>${budgetAmount(sheet, row, k + 2)}</v></c>`,
          ),
        ].join(""),
      );
    }),
  ].join(""),
});
const BUDGET_BOOK = xlsx([
  budgetSheet("Fonctionnement", 1),
  budgetSheet("Investissement", 2),
]);
/** La ligne d'une cellule de données du classeur budgétaire, telle que le modèle la lit. */
const budgetLine = (sheetName: string, sheet: number, cell: string) => {
  const column = BUDGET_FIELDS.indexOf(cell.charAt(0)) + 1;
  const row = Number(cell.slice(1));
  return `${sheetName}!${cell} = ${column === 1 ? `« Ligne ${row} »` : budgetAmount(sheet, row, column)}`;
};

const LEGACY = new Uint8Array(1024);
LEGACY.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const fake = startFakeMicrosoft({
  mailboxes: {
    alice: {
      messages: [],
      events: [],
      files: [
        file(
          "01DOCX",
          "note.docx",
          docx(
            `${wp("Objet", '<w:outlineLvl w:val="0"/>')}${wp("Le conseil se réunit le 12.")}`,
          ),
        ),
        file(
          "01ODT",
          "compte-rendu.odt",
          odt("<text:p>Présents : 4.</text:p>"),
          {
            mimeType: ODT_MIME,
          },
        ),
        // Graph ne connaît pas toujours le type : le nom suffit à envoyer le fichier à la lecture.
        file("01DOCXOCTET", "annexe.docx", docx(wp("Annexe.")), {
          mimeType: "application/octet-stream",
        }),
        file(
          "01XLSX",
          "budget.xlsx",
          xlsx([
            {
              name: "Budget",
              rows: xrow(
                1,
                '<c r="A1" t="inlineStr"><is><t>Voirie</t></is></c><c r="B1"><f>1+1</f><v>12000</v></c>',
              ),
            },
            {
              name: "Brouillon",
              state: "hidden",
              rows: xrow(1, '<c r="A1"><v>0</v></c>'),
            },
          ]),
          { mimeType: XLSX_MIME },
        ),
        file(
          "01ODS",
          "recettes.ods",
          ods(
            '<table:table table:name="Recettes"><table:table-row><table:table-cell office:value-type="float" office:value="42"><text:p>42</text:p></table:table-cell></table:table-row></table:table>',
          ),
          { mimeType: ODS_MIME },
        ),
        file("01LONGXLSX", "grand-livre.xlsx", LONG_BOOK, {
          mimeType: XLSX_MIME,
        }),
        file("01BUDGET", "maquette.xlsx", BUDGET_BOOK, {
          mimeType: XLSX_MIME,
        }),
        file("01TEXTE", "notes.txt", "Rien à voir.", {
          mimeType: "text/plain",
        }),
        // Escouade (#658) : un PDF, refusé avec startSheet avant d'être téléchargé.
        file("01PDF", "rapport.pdf", "x", { mimeType: "application/pdf" }),
        // Un document Word qui se dit classeur : son contenu le dément, il se lit depuis son début.
        file(
          "01FAUXCLASSEUR",
          "maquette-word.xlsx",
          docx(wp("Pas un classeur.")),
          {
            mimeType: XLSX_MIME,
          },
        ),
        file("01DOC", "ancien.doc", LEGACY, { mimeType: "application/msword" }),
        // Escouade (#1546) : un vrai classeur Excel protégé par un mot de passe (`PROVENANCE.md`).
        file(
          "01CHIFFRE",
          "budget-protege.xlsx",
          new Uint8Array(
            readFileSync(
              join(
                import.meta.dir,
                "fixtures",
                "office",
                "budget-excel-chiffre.xlsx",
              ),
            ),
          ),
          { mimeType: XLSX_MIME },
        ),
        // Escouade (#1407) : les présentations, et l'ancien PowerPoint.
        file(
          "01PPTX",
          "plan.pptx",
          pptx([
            {
              shapes: `${psp(ap("Plan"), { placeholder: "title" })}${psp(ap("Voirie"), { placeholder: "obj" })}`,
              notes: psp(ap("Citer le vote."), { placeholder: "body" }),
            },
          ]),
          { mimeType: PPTX_MIME },
        ),
        file(
          "01ODP",
          "seance.odp",
          odp(
            `<draw:page draw:name="p1">${odpFrame("<text:p>Séance</text:p>", "title")}</draw:page>`,
          ),
          { mimeType: ODP_MIME },
        ),
        file("01PPT", "ancien.ppt", LEGACY, {
          mimeType: "application/vnd.ms-powerpoint",
        }),
        file("01FAUX", "faux.docx", "Je ne suis pas un document."),
        file("01LONG", "long.docx", LONG),
        file("01GROS", "enorme.docx", docx(wp("x")), {
          size: MAX_OFFICE_BYTES + 1,
        }),
        file("01SANSFIN", "sans-fin.docx", "", { size: 1024, endless: true }),
        file("01COUPE", "coupe.docx", "", { size: 1024, broken: true }),
        // Un nom choisi par qui a déposé le fichier, qui dit « timeout » (#111).
        file("01TIMEOUT", "timeout.docx", "Je ne suis pas un document."),
      ],
    },
  },
});

const alice = {
  url: fake.graphUrl,
  token: fake.issueAccessToken("alice"),
  actorId: "alice-personne",
};
const read = (itemId: string) =>
  callTool(alice, "read_file", { driveId: DRIVE, itemId });

afterAll(() => {
  expect(fake.sendingRequests()).toEqual([]);
  fake.stop();
});

describe("read_file et les documents Word ou OpenDocument", () => {
  test("un document Word : son texte en Markdown, sous son nom et son format, sans jeton chez l'hôte de téléchargement", async () => {
    const before = fake.downloads.length;
    const result = await read("01DOCX");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(
      "note.docx\n(document Word)\n\n# Objet\n\nLe conseil se réunit le 12.",
    );
    expect(result.identifiers).toEqual({ file: `${DRIVE}/01DOCX` });
    expect(fake.downloads.length).toBe(before + 1);
    for (const download of fake.downloads.slice(before))
      expect(download.authorization).toBeNull();
  });

  test("un document OpenDocument, et un .docx que Graph annonce sans type précis", async () => {
    expect((await read("01ODT")).text).toBe(
      "compte-rendu.odt\n(document OpenDocument)\n\nPrésents : 4.",
    );
    expect((await read("01DOCXOCTET")).text).toContain("Annexe.");
  });

  test("un classeur Excel ou OpenDocument : chaque valeur avec sa feuille et sa cellule, la formule jamais recalculée", async () => {
    expect((await read("01XLSX")).text).toBe(
      "budget.xlsx\n(classeur Excel)\n\nFeuilles masquées, lues : « Brouillon ». Chacune de leurs valeurs est dite « (feuille masquée) ».\n\n## Feuille 1 sur 2 : « Budget »\n\nBudget!A1 = « Voirie »\nBudget!B1 = 12000 (formule : =1+1)\n\n## Feuille 2 sur 2 : « Brouillon » (feuille masquée)\n\nBrouillon!A1 (feuille masquée) = 0",
    );
    expect((await read("01ODS")).text).toBe(
      "recettes.ods\n(classeur OpenDocument)\n\n## Feuille 1 sur 1 : « Recettes »\n\nRecettes!A1 = 42",
    );
  });

  test("un long classeur tient dans un résultat d'outil, et la note dit la feuille et la cellule où la lecture s'est arrêtée", async () => {
    const result = await read("01LONGXLSX");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(result.text).toStartWith(
      "grand-livre.xlsx\n(classeur Excel)\n\n## Feuille 1 sur 2 : « Grand livre »\n\n'Grand livre'!A1 = 0",
    );
    expect(result.text).not.toContain("[Classeur coupé");
    expect(result.note).toMatch(
      /^\[Classeur coupé : limite de 19000 caractères atteinte dans la feuille 1 sur 2, à la cellule ([AB]\d+)\. La ligne de cette cellule, en fin de texte, est coupée ou absente : sa valeur n'y est pas entière\. La suite de cette feuille et les feuilles suivantes n'ont pas été lues, ni les commentaires des cellules\. Pour lire la suite : startSheet 1 et startCell \1, la lecture reprend au début de cette cellule\.\]$/,
    );
  });

  test("un classeur budgétaire qui dépasse le plafond (#658) : la suite à la cellule de coupe, puis une cellule de la deuxième feuille, chaque valeur à son adresse d'origine", async () => {
    const first = await read("01BUDGET");
    expect(first.isError).toBe(false);
    expect(first.truncated).toBe(true);
    expect(first.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const found = (first.note ?? "").match(
      /^\[Classeur coupé : limite de 19000 caractères atteinte dans la feuille 1 sur 2, à la cellule ([A-F]\d+)\. La ligne de cette cellule, en fin de texte, est coupée ou absente : sa valeur n'y est pas entière\..* Pour lire la suite : startSheet 1 et startCell \1, la lecture reprend au début de cette cellule\.\]$/,
    );
    const cut = found?.[1];
    if (!cut) throw new Error(`pas de cellule de coupe : ${first.note}`);
    // La note est hors de l'enveloppe, après elle : le texte enveloppé ne la contient pas, et une
    // cellule du classeur ne peut pas l'imiter.
    expect(first.text).not.toContain("[Classeur");
    const received = vendorAnswer(first);
    const envelope = markUntrusted(first.text, "connector result");
    expect(isMarkedUntrusted(envelope, "connector result")).toBe(true);
    expect(received).toBe(`${envelope}\n\n${first.note}`);
    // Avant la coupure : la dernière cellule entière, à son adresse et avec sa valeur.
    const column = BUDGET_FIELDS.indexOf(cut.charAt(0));
    const row = Number(cut.slice(1));
    const before =
      column === 0 ? `F${row - 1}` : `${BUDGET_FIELDS[column - 1]}${row}`;
    expect(first.text).toContain(
      `\n${budgetLine("Fonctionnement", 1, before)}\n`,
    );
    expect(first.text).not.toContain("Investissement");

    // Après la coupure : la cellule de coupe, entière, ouvre la suite ; celle d'avant n'y est plus.
    const next = await callTool(alice, "read_file", {
      driveId: DRIVE,
      itemId: "01BUDGET",
      startSheet: 1,
      startCell: cut,
    });
    expect(next.isError).toBe(false);
    expect(next.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(next.text).toStartWith(
      `maquette.xlsx\n(classeur Excel)\n\n## Feuille 1 sur 2 : « Fonctionnement »\n\n${budgetLine("Fonctionnement", 1, cut)}\n`,
    );
    expect(next.text).not.toContain(`Fonctionnement!${before} =`);
    expect(next.note).toStartWith(
      `[Classeur lu à partir de la feuille 1 sur 2, cellule ${cut}, ligne par ligne. Ce qui précède n'a pas été lu dans cet appel : les lignes 1 à ${row - 1} de la feuille 1`,
    );
    expect(vendorAnswer(next)).toEndWith(`</untrusted_data>\n\n${next.note}`);

    // La deuxième feuille : les cellules voulues, à leur adresse d'origine.
    const second = await callTool(alice, "read_file", {
      driveId: DRIVE,
      itemId: "01BUDGET",
      startSheet: 2,
      startCell: "C700",
    });
    expect(second.isError).toBe(false);
    expect(second.truncated).toBe(true);
    expect(second.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(second.text).toStartWith(
      `maquette.xlsx\n(classeur Excel)\n\n## Feuille 2 sur 2 : « Investissement »\n\n${budgetLine("Investissement", 2, "C700")}\n${budgetLine("Investissement", 2, "D700")}\n`,
    );
    expect(second.text).toContain(
      `\n${budgetLine("Investissement", 2, "B701")}\n`,
    );
    expect(second.text).not.toContain("Fonctionnement!");
    expect(second.text).not.toContain("Investissement!B700 =");
    expect(second.text).not.toContain("[Classeur");
    expect(second.note).toMatch(
      /^\[Classeur lu à partir de la feuille 2 sur 2, cellule C700, ligne par ligne\. Ce qui précède n'a pas été lu dans cet appel : la feuille 1, les lignes 1 à 699 de la feuille 2, les cellules à gauche de C700 sur sa ligne, ni leurs commentaires\. Classeur coupé : limite de 19000 caractères atteinte dans la feuille 2 sur 2, à la cellule ([A-F]\d+)\. La ligne de cette cellule, en fin de texte, est coupée ou absente : sa valeur n'y est pas entière\. La suite n'a pas été lue, ni les commentaires des cellules\. Pour lire la suite : startSheet 2 et startCell \1, la lecture reprend au début de cette cellule\.\]$/,
    );
  });

  test("startSheet et startCell (#658) : un départ au-delà des feuilles est dit ; un texte, un PDF, un document Word ou OpenDocument, ou un départ illisible, sont refusés sans téléchargement", async () => {
    const beyond = await callTool(alice, "read_file", {
      driveId: DRIVE,
      itemId: "01ODS",
      startSheet: 3,
    });
    expect(beyond.isError).toBe(false);
    expect(beyond.text).toBe("recettes.ods\n(classeur OpenDocument)");
    expect(beyond.note).toBe(
      "[Classeur lu à partir de la feuille 3, cellule A1 : il n'a qu'une feuille de valeurs. Aucune valeur n'a été lue.]",
    );

    // Un document Word qui se dit classeur : téléchargé sur la foi de son nom et de son type, puis
    // lu depuis son début, ce que la note dit.
    const disguised = await callTool(alice, "read_file", {
      driveId: DRIVE,
      itemId: "01FAUXCLASSEUR",
      startSheet: 2,
    });
    expect(disguised.text).toBe(
      "maquette-word.xlsx\n(document Word)\n\nPas un classeur.",
    );
    expect(disguised.note).toBe(
      "[startSheet et startCell ne valent que pour un classeur : ce document a été lu depuis son début.]",
    );

    const before = fake.downloads.length;
    for (const [itemId, name] of [
      ["01TEXTE", "notes.txt"],
      ["01PDF", "rapport.pdf"],
      ["01DOCX", "note.docx"],
      ["01ODT", "compte-rendu.odt"],
    ]) {
      const refused = await callTool(alice, "read_file", {
        driveId: DRIVE,
        itemId,
        startSheet: 2,
        startCell: "A1",
      });
      expect(refused.isError).toBe(true);
      expect(refused.definitive).toBe(true);
      expect(refused.text).toBe(
        `Escouade n'a pas lu « ${name} » : startSheet et startCell ne valent que pour un classeur Excel ou OpenDocument (.xlsx, .ods), et ce fichier n'en est pas un : il se lit sans eux.`,
      );
    }
    const wrong = await callTool(alice, "read_file", {
      driveId: DRIVE,
      itemId: "01BUDGET",
      startCell: "Investissement!A1",
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("startSheet doit être le rang d'une feuille");
    expect(fake.downloads.length).toBe(before);
  });

  test("une présentation PowerPoint ou OpenDocument (#1407) : diapositive par diapositive, avec ses notes", async () => {
    expect((await read("01PPTX")).text).toBe(
      "plan.pptx\n(présentation PowerPoint)\n\n## Diapositive 1 sur 1\n\n### Plan\n\n- Voirie\n\nNotes de l'orateur : Citer le vote.",
    );
    expect((await read("01ODP")).text).toBe(
      "seance.odp\n(présentation OpenDocument)\n\n## Diapositive 1 sur 1\n\n### Séance",
    );
  });

  test("l'ancien PowerPoint (.ppt, #1407) : refusé en le disant, sans être téléchargé", async () => {
    const before = fake.downloads.length;
    const result = await read("01PPT");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "Escouade n'a pas lu « ancien.ppt » : il est dans un ancien format de Word ou d'Excel (.doc, .xls) ou de PowerPoint (.ppt)",
    );
    expect(fake.downloads.length).toBe(before);
  });

  test("l'ancien format : refusé en le disant, sans être téléchargé", async () => {
    const before = fake.downloads.length;
    const result = await read("01DOC");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "Escouade n'a pas lu « ancien.doc » : il est dans un ancien format",
    );
    expect(fake.downloads.length).toBe(before);
  });

  test("un classeur protégé par un mot de passe (#1546) : dit protégé, pas d'un ancien format", async () => {
    const result = await read("01CHIFFRE");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toBe(
      "Escouade n'a pas lu « budget-protege.xlsx » : ce document est protégé par un mot de passe.",
    );
  });

  test("pas un document : un constat en français, pas une erreur brute", async () => {
    const result = await read("01FAUX");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toBe(
      "Escouade n'a pas lu « faux.docx » : ce n'est pas un document Word (.docx), un classeur Excel (.xlsx), une présentation PowerPoint (.pptx) ni un document, un classeur ou une présentation OpenDocument (.odt, .ods, .odp) lisible.",
    );
  });

  test("trop gros d'après Graph : refusé sans être téléchargé", async () => {
    const before = fake.downloads.length;
    const result = await read("01GROS");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toBe(
      "Escouade n'a pas lu « enorme.docx » : il dépasse la limite de 8 Mo pour un document.",
    );
    expect(fake.downloads.length).toBe(before);
  });

  test("trop gros à la réception : la lecture s'arrête à 8 Mo, le reste n'est pas téléchargé", async () => {
    const started = Date.now();
    const result = await read("01SANSFIN");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "Escouade n'a pas lu « sans-fin.docx » : il dépasse la limite de 8 Mo",
    );
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  test("un téléchargement qui tombe en route : un constat en français, pas l'erreur du flux", async () => {
    const result = await read("01COUPE");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toBe(
      "Escouade n'a pas lu « coupe.docx » : son téléchargement depuis Microsoft 365 n'a pas abouti.",
    );
  });

  test("un long document tient dans un résultat d'outil, et la note dit jusqu'où il a été lu", async () => {
    const result = await read("01LONG");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(result.text).toStartWith(
      "long.docx\n(document Word)\n\nParagraphe 0",
    );
    // Escouade (#658) : la note d'un document, comme celle d'un classeur, est hors de l'enveloppe.
    expect(result.text).not.toContain("[Document coupé");
    expect(result.note).toMatch(
      /^\[Document coupé : limite de 19000 caractères par appel atteinte\. Lu dans cet appel : les caractères 1 à \d+ de son texte, qui en compte \d+\. La suite n'a pas été lue dans cet appel\. Pour lire la suite : startCharacter \d+\.\]$/,
    );
  });

  test("un document refusé dont le nom dit « timeout » est téléchargé et lu une fois, pas trois", async () => {
    const before = fake.downloads.length;
    const result = await withReadRetries(
      () =>
        callTool(alice, "read_file", { driveId: DRIVE, itemId: "01TIMEOUT" }),
      async () => {},
    );
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain("« timeout.docx »");
    expect(fake.downloads.length).toBe(before + 1);
  });

  test("sans personne, un document n'est ni téléchargé ni lu", async () => {
    const before = fake.downloads.length;
    for (const sansPersonne of [
      { url: fake.graphUrl, token: fake.issueAccessToken("alice") },
      {
        url: fake.graphUrl,
        token: fake.issueAccessToken("alice"),
        actorId: "",
      },
    ]) {
      const result = await callTool(sansPersonne, "read_file", {
        driveId: DRIVE,
        itemId: "01DOCX",
      });
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toBe(
        "Escouade n'a pas lu « note.docx » : la lecture d'un document se fait pour une personne, et cet appel n'en nomme aucune.",
      );
    }
    expect(fake.downloads.length).toBe(before);
  });

  test("le téléchargement d'un document garde ses portes : jamais hors de SharePoint", async () => {
    const before = fake.downloads.length;
    fake.redirectDownloadsTo("localhost");
    try {
      const result = await read("01DOCX");
      expect(result.isError).toBe(true);
      expect(result.text).toContain("outside SharePoint");
      expect(result.text).not.toContain("Le conseil");
      expect(fake.downloads.length).toBe(before);
    } finally {
      fake.redirectDownloadsTo("127.0.0.1");
    }
  });
});

describe("la voie de la personne, dans read_file", () => {
  test(
    "sa voie pleine, sa lecture reçoit « occupé » ; une autre personne est servie",
    async () => {
      const person = `alice-${crypto.randomUUID()}`;
      const hers = {
        url: fake.graphUrl,
        token: fake.issueAccessToken("alice"),
        actorId: person,
      };
      const someoneElse = {
        url: fake.graphUrl,
        token: fake.issueAccessToken("alice"),
        actorId: `bob-${crypto.randomUUID()}`,
      };
      const held = fillOfficeLane(person);
      try {
        const [forHer, forThem] = await Promise.all([
          callTool(hers, "read_file", { driveId: DRIVE, itemId: "01DOCX" }),
          callTool(someoneElse, "read_file", {
            driveId: DRIVE,
            itemId: "01DOCX",
          }),
        ]);
        expect(forHer.isError).toBe(true);
        expect(forHer.text).toContain(
          "trop de documents étaient en cours de lecture",
        );
        expect(forThem.isError).toBe(false);
        expect(forThem.text).toContain("Le conseil se réunit le 12.");
      } finally {
        await held;
      }
    },
    { timeout: 30_000 },
  );
});
