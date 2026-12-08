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
 *   refusé, sans téléchargement.
 *
 * Contre le faux Graph, sur les fichiers d'exemple du guide : `execution-budget.test.ts`.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { callTool as callGoogleDrive } from "../src/plugins/google-drive-rest";
import { callTool as callFichiers } from "../src/plugins/lasuite-drive";
import {
  readLines,
  textFileUnderExcelType,
  textLinesNote,
  WINDOWS_1252_NOTE,
} from "../src/plugins/text-lines";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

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
      ).toEqual({ kind: "legacy-office" });
      expect(corps.tires()).toBe(2);
    }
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
