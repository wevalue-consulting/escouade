// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#654) : ce qui se lit comme un texte, et dans quel codage (`plugins/text-lines.ts`).
 *
 * Ce que ces tests tiennent :
 * - un fichier dont le premier caractère hors ASCII n'est pas de l'UTF-8 valide est lu en entier en
 *   Windows-1252, et la note le dit, après la note de coupe ; un fichier en UTF-8 reste en UTF-8,
 *   même son premier caractère coupé entre deux morceaux ;
 * - un fichier qui commence par la signature d'un fichier composite (un `.xls` renommé) n'est pas
 *   lu, même sa signature coupée entre deux morceaux ;
 * - Google Drive et Fichiers lisent un `.csv` typé `application/vnd.ms-excel`, et refusent un `.xls`
 *   renommé en `.csv`, comme Microsoft 365 ; un `.csv` d'un autre type qui n'est pas du texte reste
 *   refusé, sans téléchargement ;
 * - Escouade (#1582) : un document Office protégé par un mot de passe, renommé en `.csv`, est dit
 *   protégé par Fichiers, Microsoft 365 et Google Drive, et non « ancien format » ; un vrai ancien
 *   format le reste.
 *
 * Contre le faux Graph, sur les fichiers d'exemple du guide : `execution-budget.test.ts`.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { callTool as callGoogleDrive } from "../src/plugins/google-drive-rest";
import { callTool as callFichiers } from "../src/plugins/lasuite-drive";
import { callTool as callMicrosoft } from "../src/plugins/microsoft-graph";
import {
  readLines,
  textFileUnderExcelType,
  textLinesNote,
  WINDOWS_1252_NOTE,
} from "../src/plugins/text-lines";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";
import { startFakeMicrosoft } from "./support/fake-microsoft";

/** Une réponse dont le corps arrive en ces morceaux d'octets, et qui compte ce qui en a été tiré. */
function enMorceaux(morceaux: (string | number[] | Uint8Array)[]) {
  let tires = 0;
  const corps = new ReadableStream<Uint8Array>({
    pull(controleur) {
      const suivant = morceaux[tires];
      if (suivant === undefined) return controleur.close();
      tires += 1;
      controleur.enqueue(
        typeof suivant === "string"
          ? new TextEncoder().encode(suivant)
          : Uint8Array.from(suivant),
      );
    },
  });
  return { response: new Response(corps), tires: () => tires };
}

const lire = (
  morceaux: (string | number[] | Uint8Array)[],
  startLine = 1,
  maxCharacters = 1_000,
) => readLines(enMorceaux(morceaux).response, { startLine, maxCharacters });

/** Les octets d'un texte ASCII. */
const ascii = (texte: string) => Array.from(new TextEncoder().encode(texte));

/** Un texte en Windows-1252 : un octet par caractère, pour ceux de Latin-1 et ces trois-là. */
function enWindows1252(texte: string): Uint8Array {
  const AU_DELA: Record<string, number> = { œ: 0x9c, Œ: 0x8c, "€": 0x80 };
  return Uint8Array.from(Array.from(texte), (c) => {
    const point = c.codePointAt(0) ?? 0x3f;
    if (point < 0x80 || (point >= 0xa0 && point <= 0xff)) return point;
    return AU_DELA[c] ?? 0x3f;
  });
}

/** Un fichier d'exemple de `fixtures/office/` (`PROVENANCE.md`). */
const fixtureOffice = (nom: string) =>
  new Uint8Array(
    readFileSync(join(import.meta.dir, "fixtures", "office", nom)),
  );
/** Le refus d'un ancien format, que le document chiffré ne doit jamais recevoir. */
const ANCIEN_FORMAT = "il est dans un ancien format";
const PROTEGE = "ce document est protégé par un mot de passe.";

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
/** Un classeur `.xls` : la signature d'un fichier composite, puis un texte qu'aucun refus ne montre. */
const DANS_LE_XLS = "Libelle;Montant;secret-du-classeur";
const CLASSEUR_BINAIRE = new Uint8Array(1024);
CLASSEUR_BINAIRE.set(SIGNATURE);
CLASSEUR_BINAIRE.set(new TextEncoder().encode(DANS_LE_XLS), 512);

const EXPORT = "Libellé;Crédits ouverts\nŒuvres;12,00\n€ et œ;3,50\n";

describe("readLines : le codage d'un fichier texte (#654)", () => {
  test("un export en Windows-1252 est lu dans ce codage, en entier, et le résultat le dit", async () => {
    const octets = enWindows1252(EXPORT);
    expect(await lire([octets.subarray(0, 5), octets.subarray(5)])).toEqual({
      kind: "lines",
      text: EXPORT.slice(0, -1),
      firstLine: 1,
      lastLine: 3,
      endCharacter: EXPORT.length - 1,
      more: false,
      lineCut: false,
      encoding: "windows-1252",
    });
  });

  test("le premier caractère hors ASCII décide, même loin : l'ASCII d'avant se lit de même", async () => {
    const debut = "a;1\n".repeat(50);
    const lu = await lire([debut, debut, enWindows1252("é;2\nfin\n")], 101);
    expect(lu).toMatchObject({
      kind: "lines",
      text: "é;2\nfin",
      firstLine: 101,
      encoding: "windows-1252",
    });
  });

  test("un caractère UTF-8 coupé entre deux morceaux reste de l'UTF-8, sans rien dire", async () => {
    // Après les huit premiers octets, que la lecture de la signature garde ensemble.
    const e = new TextEncoder().encode("é");
    const emoji = new TextEncoder().encode("🙂");
    const lu = await lire([
      [...ascii("Libelle;a"), e[0] ?? 0],
      [e[1] ?? 0, 0x0a, emoji[0] ?? 0],
      [emoji[1] ?? 0, emoji[2] ?? 0],
      [emoji[3] ?? 0, 0x0a],
    ]);
    expect(lu).toEqual({
      kind: "lines",
      text: "Libelle;aé\n🙂",
      firstLine: 1,
      lastLine: 2,
      endCharacter: 13,
      more: false,
      lineCut: false,
    });
  });

  test("un octet Windows-1252 en fin de morceau, ou en fin de fichier : Windows-1252", async () => {
    const cafe = [...ascii("Libelle;Caf"), 0xe9];
    expect(await lire([cafe, "\nsuite\n"])).toMatchObject({
      text: "Libelle;Café\nsuite",
      encoding: "windows-1252",
    });
    expect(await lire([cafe])).toMatchObject({
      text: "Libelle;Café",
      encoding: "windows-1252",
    });
  });

  test("un « € » (0x80), seul hors ASCII de son morceau, est hors ASCII : il décide du codage", async () => {
    expect(
      await lire([
        [...ascii("Total;"), 0x80, ...ascii(";12\n")],
        enWindows1252("é\n"),
      ]),
    ).toMatchObject({ text: "Total;€;12\né", encoding: "windows-1252" });
  });

  test("un fichier en UTF-8 qui finit sur un caractère tronqué garde son U+FFFD final, comme avant", async () => {
    const lu = await lire(["été\n", [0x41, 0xc3]]);
    expect(lu).toMatchObject({ kind: "lines", text: "été\nA\uFFFD" });
    expect(lu).not.toHaveProperty("encoding");
  });

  test("un fichier en UTF-8 reste en UTF-8 : un octet mal formé plus loin est remplacé, comme avant", async () => {
    const lu = await lire(["été\n", [0x41, 0xe9, 0x0a]]);
    expect(lu).toMatchObject({ kind: "lines", text: "été\nA\uFFFD" });
    expect(lu).not.toHaveProperty("encoding");
  });

  test("un .xls renommé n'est pas lu, même sa signature coupée en deux morceaux, et la suite n'est pas tirée", async () => {
    for (const startLine of [1, 5]) {
      const corps = enMorceaux([
        CLASSEUR_BINAIRE.subarray(0, 3),
        CLASSEUR_BINAIRE.subarray(3, 600),
        CLASSEUR_BINAIRE.subarray(600),
      ]);
      expect(
        await readLines(corps.response, { startLine, maxCharacters: 1_000 }),
      ).toEqual({ kind: "legacy-office", reason: "legacy" });
      // Escouade (#1582) : le reste est tiré, pour lire le répertoire du fichier composite, mais
      // rien n'en est décodé ni montré.
      expect(corps.tires()).toBe(3);
    }
  });

  test("un document chiffré renommé (#1582) : protégé, même coupé en morceaux ; un vrai .doc reste ancien", async () => {
    const chiffre = fixtureOffice("budget-excel-chiffre.xlsx");
    for (const startLine of [1, 5])
      expect(
        await lire(
          [
            chiffre.subarray(0, 3),
            chiffre.subarray(3, 700),
            chiffre.subarray(700),
          ],
          startLine,
        ),
      ).toEqual({ kind: "legacy-office", reason: "encrypted" });
    const doc = fixtureOffice("ancien-textutil.doc");
    expect(await lire([doc.subarray(0, 5), doc.subarray(5)])).toEqual({
      kind: "legacy-office",
      reason: "legacy",
    });
  });

  test("un fichier composite au-delà de 8 Mo (#1582) : la lecture s'arrête au plafond, ancien format", async () => {
    const chiffre = fixtureOffice("budget-excel-chiffre.xlsx");
    const mega = new Uint8Array(1024 * 1024);
    // Le plafond d'un document (8 Mo) passé au huitième méga : la lecture s'arrête là. Le flux en
    // tire un d'avance (dix morceaux sur treize) ; le reste ne l'est pas.
    const corps = enMorceaux([
      chiffre,
      ...Array.from({ length: 12 }, () => mega),
    ]);
    expect(
      await readLines(corps.response, { startLine: 1, maxCharacters: 1_000 }),
    ).toEqual({ kind: "legacy-office", reason: "legacy" });
    expect(corps.tires()).toBe(10);
  });

  test("un fichier de moins de huit octets se lit", async () => {
    expect(await lire(["a\n", "b"])).toMatchObject({
      kind: "lines",
      text: "a\nb",
      lastLine: 2,
    });
  });
});

describe("textLinesNote : la conversion, dite après la coupe (#654)", () => {
  const suite = (n: number) => `read_file with {"startLine":${n}}`;

  test("lu en entier : la note ne dit que la conversion", async () => {
    const lu = await lire([enWindows1252(EXPORT)]);
    if (lu.kind !== "lines") throw new Error("lignes attendues");
    expect(textLinesNote(lu, suite)).toBe(WINDOWS_1252_NOTE);
  });

  test("coupé : la note de coupe d'abord, qui commence par [truncated, puis la conversion", async () => {
    const lu = await lire([enWindows1252(EXPORT)], 1, 40);
    if (lu.kind !== "lines") throw new Error("lignes attendues");
    const note = textLinesNote(lu, suite);
    expect(note).toStartWith("[truncated: lines 1 to 2 were read");
    expect(note).toEndWith(`call ${suite(3)}.]\n${WINDOWS_1252_NOTE}`);
  });

  test("en UTF-8, lu en entier : aucune note, comme avant", async () => {
    const lu = await lire([EXPORT]);
    if (lu.kind !== "lines") throw new Error("lignes attendues");
    expect(textLinesNote(lu, suite)).toBe("");
  });
});

describe("textFileUnderExcelType : le nom l'emporte sur un type d'Excel ancien (#654)", () => {
  test("un .csv ou un .txt typé classeur Excel ancien ; ni un .xls, ni un autre type", () => {
    expect(textFileUnderExcelType("application/vnd.ms-excel", "a.csv")).toBe(
      true,
    );
    expect(
      textFileUnderExcelType("Application/X-MSExcel; charset=x", "A.TXT"),
    ).toBe(true);
    expect(textFileUnderExcelType("application/vnd.ms-excel", "a.xls")).toBe(
      false,
    );
    expect(textFileUnderExcelType("application/msword", "a.csv")).toBe(false);
    expect(textFileUnderExcelType(undefined, "a.csv")).toBe(false);
  });
});

describe("Google Drive : un .csv typé classeur Excel ancien (#654)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Les métadonnées au premier appel, les octets du fichier au second. */
  function stubDrive(metadata: Record<string, unknown>, bytes: Uint8Array) {
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL) => {
      calls.push(String(input));
      if (calls.length === 1)
        return new Response(JSON.stringify(metadata), {
          headers: { "content-type": "application/json" },
        });
      return new Response(new Uint8Array(bytes));
    }) as typeof fetch;
    return calls;
  }
  const connection = {
    url: "https://www.googleapis.com/drive/v3",
    token: "test-token",
    actorId: "alice",
  };

  test("lu comme un texte, en Windows-1252, avec ses accents et la note", async () => {
    const calls = stubDrive(
      { id: "c1", name: "export.csv", mimeType: "application/vnd.ms-excel" },
      enWindows1252(EXPORT),
    );
    const result = await callGoogleDrive(connection, "read_file_content", {
      fileId: "c1",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toBe(`export.csv\n\n${EXPORT.trim()}`);
    expect(result.note).toBe(WINDOWS_1252_NOTE);
    expect(calls).toHaveLength(2);
  });

  test("un .xls renommé en .csv est refusé, définitivement, sans rien en montrer", async () => {
    const calls = stubDrive(
      { id: "c2", name: "export.csv", mimeType: "application/vnd.ms-excel" },
      CLASSEUR_BINAIRE,
    );
    const result = await callGoogleDrive(connection, "read_file_content", {
      fileId: "c2",
    });
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "« export.csv » : il est dans un ancien format de Word ou d'Excel",
    );
    expect(result.text).not.toContain(DANS_LE_XLS);
    expect(calls).toHaveLength(2);
  });

  test("un .csv d'un autre type, qui n'est pas du texte, reste refusé sans être téléchargé", async () => {
    const calls = stubDrive(
      { id: "c3", name: "export.csv", mimeType: "application/octet-stream" },
      enWindows1252(EXPORT),
    );
    const result = await callGoogleDrive(connection, "read_file_content", {
      fileId: "c3",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "is a application/octet-stream file, which this connector cannot read as text",
    );
    expect(calls).toHaveLength(1);
  });
});

describe("Fichiers : un .csv typé classeur Excel ancien (#654)", () => {
  const CSV = "aaaaaaaa-6540-4654-8654-aaaaaaaaaaaa";
  const XLS = "aaaaaaaa-6541-4654-8654-aaaaaaaaaaaa";
  const IMAGE = "aaaaaaaa-6542-4654-8654-aaaaaaaaaaaa";
  const fake = startFakeLaSuiteDrive({
    items: [
      {
        id: IMAGE,
        title: "photo.csv",
        type: "file",
        content: enWindows1252(EXPORT),
        mimetype: "image/png",
        readers: ["alice"],
        editors: ["alice"],
      },
      {
        id: CSV,
        title: "export.csv",
        type: "file",
        content: enWindows1252(EXPORT),
        mimetype: "application/vnd.ms-excel",
        readers: ["alice"],
        editors: ["alice"],
      },
      {
        id: XLS,
        title: "export-renomme.csv",
        type: "file",
        content: CLASSEUR_BINAIRE,
        mimetype: "application/vnd.ms-excel",
        readers: ["alice"],
        editors: ["alice"],
      },
    ],
  });
  const ENVIRONMENT = fake.environment();
  const alice = () => ({
    url: fake.driveApiUrl,
    token: fake.issueAccessToken("alice"),
    actorId: "alice",
  });
  afterAll(() => fake.stop());

  test("lu comme un texte, en Windows-1252, avec ses accents et la note", async () => {
    const result = await callFichiers(
      alice(),
      "read_file",
      { fileId: CSV },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toEndWith(`\n\n${EXPORT.trim()}`);
    expect(result.note).toBe(WINDOWS_1252_NOTE);
  });

  test("un .xls renommé en .csv est refusé, définitivement, sans rien en montrer", async () => {
    const result = await callFichiers(
      alice(),
      "read_file",
      { fileId: XLS },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "« export-renomme.csv » : il est dans un ancien format de Word ou d'Excel",
    );
    expect(result.text).not.toContain(DANS_LE_XLS);
  });

  test("un .csv d'un autre type, qui n'est pas du texte, reste refusé sans être téléchargé", async () => {
    const before = fake.requests.length;
    const result = await callFichiers(
      alice(),
      "read_file",
      { fileId: IMAGE },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "This is a image/png file, which this connector cannot read as text.",
    );
    expect(
      fake.requests
        .slice(before)
        .filter((sent) => sent.path.startsWith("/media/")),
    ).toEqual([]);
  });
});

describe("un document protégé par un mot de passe, renommé en .csv (#1582)", () => {
  const CHIFFRE = fixtureOffice("budget-excel-chiffre.xlsx");
  const DOC = fixtureOffice("ancien-textutil.doc");

  describe("Google Drive", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = realFetch;
    });
    const connection = {
      url: "https://www.googleapis.com/drive/v3",
      token: "test-token",
      actorId: "alice",
    };
    /** Les métadonnées d'un `.csv` typé classeur Excel ancien, puis les octets du fichier. */
    function stubDrive(name: string, bytes: Uint8Array) {
      let calls = 0;
      globalThis.fetch = (async (_input: string | URL) => {
        calls += 1;
        if (calls === 1)
          return new Response(
            JSON.stringify({
              id: "z1",
              name,
              mimeType: "application/vnd.ms-excel",
            }),
            { headers: { "content-type": "application/json" } },
          );
        return new Response(new Uint8Array(bytes));
      }) as typeof fetch;
    }

    test("dit protégé, pas ancien format", async () => {
      stubDrive("budget.csv", CHIFFRE);
      const result = await callGoogleDrive(connection, "read_file_content", {
        fileId: "z1",
      });
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toContain(`« budget.csv » : ${PROTEGE}`);
      expect(result.text).not.toContain(ANCIEN_FORMAT);
    });

    test("un vrai .doc renommé reste un ancien format", async () => {
      stubDrive("note.csv", DOC);
      const result = await callGoogleDrive(connection, "read_file_content", {
        fileId: "z1",
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain(`« note.csv » : ${ANCIEN_FORMAT}`);
      expect(result.text).not.toContain(PROTEGE);
    });
  });

  describe("Fichiers", () => {
    const CHIFFRE_ID = "aaaaaaaa-1582-4582-8582-aaaaaaaaaaaa";
    const DOC_ID = "aaaaaaaa-1583-4582-8582-aaaaaaaaaaaa";
    const fake = startFakeLaSuiteDrive({
      items: [
        {
          id: CHIFFRE_ID,
          title: "budget.csv",
          type: "file",
          content: CHIFFRE,
          mimetype: "application/vnd.ms-excel",
          readers: ["alice"],
          editors: ["alice"],
        },
        {
          id: DOC_ID,
          title: "note.csv",
          type: "file",
          content: DOC,
          mimetype: "application/vnd.ms-excel",
          readers: ["alice"],
          editors: ["alice"],
        },
      ],
    });
    const ENVIRONMENT = fake.environment();
    const alice = () => ({
      url: fake.driveApiUrl,
      token: fake.issueAccessToken("alice"),
      actorId: "alice",
    });
    afterAll(() => fake.stop());

    test("dit protégé, pas ancien format", async () => {
      const result = await callFichiers(
        alice(),
        "read_file",
        { fileId: CHIFFRE_ID },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toContain(`« budget.csv » : ${PROTEGE}`);
      expect(result.text).not.toContain(ANCIEN_FORMAT);
    });

    test("un vrai .doc renommé reste un ancien format", async () => {
      const result = await callFichiers(
        alice(),
        "read_file",
        { fileId: DOC_ID },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toContain(`« note.csv » : ${ANCIEN_FORMAT}`);
      expect(result.text).not.toContain(PROTEGE);
    });
  });

  describe("Microsoft 365", () => {
    const DRIVE = "b!driveChiffre";
    const fake = startFakeMicrosoft({
      mailboxes: {
        alice: {
          messages: [],
          events: [],
          files: [
            {
              driveId: DRIVE,
              itemId: "01CHIFFRECSV",
              name: "budget.csv",
              mimeType: "text/csv",
              content: CHIFFRE,
            },
            {
              driveId: DRIVE,
              itemId: "01DOCCSV",
              name: "note.csv",
              mimeType: "text/csv",
              content: DOC,
            },
          ],
        },
      },
    });
    const alice = {
      url: fake.graphUrl,
      token: fake.issueAccessToken("alice"),
      actorId: "alice-personne",
    };
    afterAll(() => fake.stop());
    const read = (itemId: string) =>
      callMicrosoft(alice, "read_file", { driveId: DRIVE, itemId });

    test("dit protégé, pas ancien format", async () => {
      const result = await read("01CHIFFRECSV");
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toContain(`« budget.csv » : ${PROTEGE}`);
      expect(result.text).not.toContain(ANCIEN_FORMAT);
    });

    test("un vrai .doc renommé reste un ancien format", async () => {
      const result = await read("01DOCCSV");
      expect(result.isError).toBe(true);
      expect(result.text).toContain(`« note.csv » : ${ANCIEN_FORMAT}`);
      expect(result.text).not.toContain(PROTEGE);
    });
  });
});

describe("un fichier en UTF-16 avec marque d'ordre, lu par morceaux (#1685)", () => {
  test("ses lignes se lisent avec leurs accents, même la marque et un caractère coupés entre deux morceaux", async () => {
    const texte = "Comité du 12 mars\r\nLe vote est reporté.\r\n";
    const octets = [0xff, 0xfe, ...Buffer.from(texte, "utf16le")];
    const lu = await lire([
      octets.slice(0, 1),
      octets.slice(1, 9),
      octets.slice(9, 20),
      octets.slice(20),
    ]);
    expect(lu).toMatchObject({
      kind: "lines",
      text: "Comité du 12 mars\r\nLe vote est reporté.\r",
      encoding: "utf-16le",
    });
    if (lu.kind !== "lines") throw new Error("pas des lignes");
    expect(textLinesNote(lu, () => "")).not.toContain(WINDOWS_1252_NOTE);
  });
});
