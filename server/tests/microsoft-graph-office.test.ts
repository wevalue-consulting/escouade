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
import {
  DOCX_MIME,
  MAX_OFFICE_BYTES,
  ODS_MIME,
  ODT_MIME,
  XLSX_MIME,
} from "@openbot/shared/attachments";
import { MAX_RESULT_CHARS } from "../src/plugins/mcp";
import { callTool } from "../src/plugins/microsoft-graph";
import { withReadRetries } from "../src/plugins/transient";
import { docx, ods, odt, wp, xlsx, xrow } from "./fixtures/office";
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
        file("01DOC", "ancien.doc", LEGACY, { mimeType: "application/msword" }),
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
      "budget.xlsx\n(classeur Excel)\n\nFeuilles masquées, lues : « Brouillon ». Chacune de leurs valeurs est dite « (feuille masquée) ».\n\n## Feuille 1 sur 2 : « Budget »\n\nBudget!A1 = « Voirie »\nBudget!B1 = 12000 (formule : =1+1)\n\n## Feuille 2 sur 2 : « Brouillon » (feuille masquée)\n\nBrouillon!A1 = 0 (feuille masquée)",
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
    expect(result.text).toMatch(
      /\n\n\[Classeur coupé : limite de 19000 caractères atteinte dans la feuille 1 sur 2, à la cellule [AB]\d+\. La suite de cette feuille et les feuilles suivantes n'ont pas été lues, ni les commentaires des cellules\.\]$/,
    );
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

  test("pas un document : un constat en français, pas une erreur brute", async () => {
    const result = await read("01FAUX");
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toBe(
      "Escouade n'a pas lu « faux.docx » : ce n'est pas un document Word (.docx), un classeur Excel (.xlsx) ni un document ou un classeur OpenDocument (.odt, .ods) lisible.",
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
    expect(result.text).toMatch(
      /\n\n\[Document coupé : limite de 19000 caractères atteinte vers \d+ % du document\. La suite n'a pas été lue, ni les commentaires, modifications suivies et notes qui suivent le texte\.\]$/,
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
