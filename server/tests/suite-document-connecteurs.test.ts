// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1547) : un long document Word, ou une longue présentation, lu depuis Fichiers,
 * Microsoft 365 ou Google Drive, se lit en entier en plusieurs appels, par `startCharacter`, sur le
 * modèle de la suite d'un classeur (#658).
 *
 * Par le chemin réel : `read_file` de Microsoft 365 contre le faux Graph, `read_file` de Fichiers
 * contre le faux Fichiers, `read_file_content` de Google Drive contre un `fetch` remplacé, chacun
 * jusqu'au lecteur isolé. Ce que ces tests tiennent :
 *  - les parts lues bout à bout redonnent le texte d'une pièce jointe, sans trou ni doublon ;
 *  - chaque part tient dans la limite d'un appel, et la note dit d'où reprendre, hors de l'enveloppe ;
 *  - la note du dernier appel dit que tout a été lu ;
 *  - la relecture s'arrête au plafond d'une pièce jointe, et la note le dit ;
 *  - un départ pour un classeur, un texte ou un PDF est refusé sans téléchargement, et un départ
 *    mal formé avant toute requête.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
  DOCX_MIME,
  MAX_EXTRACTED_CHARACTERS,
  PPTX_MIME,
  XLSX_MIME,
} from "@openbot/shared/attachments";
import {
  documentPartNote,
  OFFICE_RESULT_CHARACTERS,
  textPart,
  textStartArgument,
} from "../src/documents/office-result";
import { extractOfficeText } from "../src/documents/office-text";
import { callTool as callGoogle } from "../src/plugins/google-drive-rest";
import { callTool as callFichiers } from "../src/plugins/lasuite-drive";
import type { McpCallResult } from "../src/plugins/mcp";
import { callTool as callGraph } from "../src/plugins/microsoft-graph";
import { vendorAnswer } from "../src/plugins/tools";
import { isMarkedUntrusted, markUntrusted } from "../src/untrusted-content";
import { ap, docx, pptx, psp, wp, xlsx, xrow } from "./fixtures/office";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";
import { startFakeMicrosoft } from "./support/fake-microsoft";

/**
 * Un rapport fictif de 1 500 paragraphes numérotés, environ 80 000 caractères : cinq appels. Un
 * tableau au milieu, pour une ligne qu'une coupe ne doit pas laisser en deux morceaux mal recollés.
 */
const REPORT = docx(
  [
    ...Array.from({ length: 750 }, (_, i) =>
      wp(`Paragraphe ${i} du rapport annuel, lu une fois et une seule.`),
    ),
    `<w:tbl>${Array.from(
      { length: 40 },
      (_, row) =>
        `<w:tr><w:tc>${wp(`Ligne ${row}`)}</w:tc><w:tc>${wp(`${row * 1000} €`)}</w:tc></w:tr>`,
    ).join("")}</w:tbl>`,
    ...Array.from({ length: 750 }, (_, i) =>
      wp(`Paragraphe ${750 + i} du rapport annuel, lu une fois et une seule.`),
    ),
  ].join(""),
);

/** Un rapport plus long que le plafond d'une pièce jointe : 3 000 paragraphes, 150 000 caractères. */
const HUGE = docx(
  Array.from({ length: 3_000 }, (_, i) =>
    wp(
      `Paragraphe ${i} d'un rapport bien plus long que le plafond d'une pièce.`,
    ),
  ).join(""),
);

/** Une présentation de 400 diapositives, avec leurs notes : plus d'un appel. */
const DECK = pptx(
  Array.from({ length: 400 }, (_, i) => ({
    shapes: `${psp(ap(`Diapositive ${i}`), { placeholder: "title" })}${psp(ap(`Point ${i} de la séance, présenté au conseil.`), { placeholder: "obj" })}`,
    notes: psp(ap(`Note ${i} : citer le vote.`), { placeholder: "body" }),
  })),
);

const BOOK = xlsx([{ name: "Un", rows: xrow(1, '<c r="A1"><v>1</v></c>') }]);

/** Le texte d'un document tel qu'une pièce jointe le lit, jusqu'à 120 000 caractères. */
async function attachmentText(bytes: Uint8Array): Promise<string> {
  const read = await extractOfficeText(bytes, { reader: "reference" });
  if (!read.ok) throw new Error(read.reason);
  return read.value.text;
}

/** Le texte rendu d'un résultat, après son en-tête et son format. */
function bodyOf(result: McpCallResult, label: string): string {
  const marker = `(${label})\n\n`;
  const at = result.text.indexOf(marker);
  if (at < 0) return "";
  return result.text.slice(at + marker.length);
}

/**
 * Lit un document jusqu'au bout, appel après appel, en reprenant au caractère que donne la note, et
 * vérifie chaque part au passage : la limite d'un appel, la reprise juste après la dernière lue.
 */
async function readToTheEnd(
  call: (startCharacter?: number) => Promise<McpCallResult>,
  label: string,
): Promise<{ parts: string[]; results: McpCallResult[] }> {
  const parts: string[] = [];
  const results: McpCallResult[] = [];
  let start: number | undefined;
  for (let calls = 0; calls < 20; calls++) {
    const result = await call(start);
    expect(result.isError).toBe(false);
    const body = bodyOf(result, label);
    expect(body.length).toBeLessThanOrEqual(OFFICE_RESULT_CHARACTERS);
    // La note est hors du texte, donc hors de l'enveloppe.
    expect(result.text).not.toContain("startCharacter");
    parts.push(body);
    results.push(result);
    const next = /Pour lire la suite : startCharacter (\d+)\.\]$/.exec(
      result.note ?? "",
    );
    if (next === null) return { parts, results };
    expect(result.truncated).toBe(true);
    // Une part coupée finit sur une fin de ligne : ni un mot ni une ligne de tableau en deux.
    expect(body).toEndWith("\n");
    expect(Number(next[1])).toBe((start ?? 1) + body.length);
    start = Number(next[1]);
  }
  throw new Error("Plus de 20 appels pour lire un document.");
}

/** Ce qui tient pour tout connecteur, une fois le document lu jusqu'au bout. */
async function expectWholeDocument(
  read: { parts: string[]; results: McpCallResult[] },
  bytes: Uint8Array,
) {
  const reference = await attachmentText(bytes);
  expect(reference.length).toBeGreaterThan(OFFICE_RESULT_CHARACTERS * 3);
  expect(read.parts.length).toBeGreaterThanOrEqual(4);
  // Bout à bout : le texte d'une pièce jointe, sans trou ni doublon.
  expect(read.parts.join("")).toBe(reference);
  const last = read.results.at(-1);
  const from = reference.length - (read.parts.at(-1)?.length ?? 0) + 1;
  expect(last?.truncated).toBe(false);
  expect(last?.note).toBe(
    `[Document lu à partir du caractère ${from} de son texte : les caractères 1 à ${from - 1} n'ont pas été lus dans cet appel. Lu dans cet appel : les caractères ${from} à ${reference.length}, le dernier de son texte. Tout ce qui suit le caractère ${from - 1} a été lu.]`,
  );
  // La première note : la limite, les caractères lus, et d'où reprendre.
  const first = read.results[0];
  expect(first?.note).toMatch(
    /^\[Document coupé : limite de 19000 caractères atteinte vers \d+ % du document\. Lu dans cet appel : les caractères 1 à \d+ de son texte\. La suite n'a pas été lue, ni les commentaires, modifications suivies et notes qui suivent le texte\. Pour lire la suite : startCharacter \d+\.\]$/,
  );
  // Après l'enveloppe des contenus non fiables, jamais dedans.
  const second = read.results[1];
  if (second === undefined) throw new Error("un seul appel");
  const envelope = markUntrusted(second.text, "connector result");
  expect(isMarkedUntrusted(envelope, "connector result")).toBe(true);
  expect(vendorAnswer(second)).toBe(`${envelope}\n\n${second.note}`);
}

// ---------------------------------------------------------------------------------------------
// Microsoft 365
// ---------------------------------------------------------------------------------------------

const DRIVE = "b!driveAlice";
const graphFile = (
  itemId: string,
  name: string,
  content: Uint8Array | string,
  mimeType: string,
) => ({ driveId: DRIVE, itemId, name, mimeType, content });

const microsoft = startFakeMicrosoft({
  mailboxes: {
    alice: {
      messages: [],
      events: [],
      files: [
        graphFile("01RAPPORT", "rapport.docx", REPORT, DOCX_MIME),
        graphFile("01ENORME", "enorme.docx", HUGE, DOCX_MIME),
        graphFile("01SEANCE", "seance.pptx", DECK, PPTX_MIME),
        graphFile("01CLASSEUR", "budget.xlsx", BOOK, XLSX_MIME),
        // Un classeur qui se dit document : son contenu le dément, et le départ est refusé.
        graphFile("01FAUXDOC", "budget.docx", BOOK, DOCX_MIME),
        graphFile("01TEXTE", "notes.txt", "Rien à voir.", "text/plain"),
        graphFile("01PDF", "rapport.pdf", "x", "application/pdf"),
      ],
    },
  },
});
const graphAlice = {
  url: microsoft.graphUrl,
  token: microsoft.issueAccessToken("alice"),
  actorId: "alice-personne",
};
const graphRead = (itemId: string, startCharacter?: number) =>
  callGraph(graphAlice, "read_file", {
    driveId: DRIVE,
    itemId,
    ...(startCharacter === undefined ? {} : { startCharacter }),
  });

// ---------------------------------------------------------------------------------------------
// Fichiers
// ---------------------------------------------------------------------------------------------

const RAPPORT_ID = "aaaaaaaa-1547-4547-8547-aaaaaaaaaaa1";
const CLASSEUR_ID = "aaaaaaaa-1547-4547-8547-aaaaaaaaaaa2";
const fichiers = startFakeLaSuiteDrive({
  items: [
    {
      id: RAPPORT_ID,
      title: "rapport.docx",
      type: "file",
      content: REPORT,
      mimetype: DOCX_MIME,
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: CLASSEUR_ID,
      title: "budget.xlsx",
      type: "file",
      content: BOOK,
      mimetype: XLSX_MIME,
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const ENVIRONMENT = fichiers.environment();
const fichiersAlice = () => ({
  url: fichiers.driveApiUrl,
  token: fichiers.issueAccessToken("alice"),
  actorId: "alice",
});
const fichiersRead = (fileId: string, startCharacter?: number) =>
  callFichiers(
    fichiersAlice(),
    "read_file",
    { fileId, ...(startCharacter === undefined ? {} : { startCharacter }) },
    ENVIRONMENT,
  );
const mediaRequests = (before: number) =>
  fichiers.requests
    .slice(before)
    .filter((sent) => sent.path.startsWith("/media/"));

// ---------------------------------------------------------------------------------------------
// Google Drive
// ---------------------------------------------------------------------------------------------

const google = {
  url: "https://www.googleapis.com/drive/v3",
  token: "test-token",
  actorId: "alice",
};
const realFetch = globalThis.fetch;

/** Les métadonnées au premier appel, les octets du fichier au second. */
function stubDrive(metadata: Record<string, unknown>, bytes: Uint8Array) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    calls.push(String(input));
    if (calls.length === 1)
      return new Response(JSON.stringify(metadata), {
        headers: { "content-type": "application/json" },
      });
    return new Response(new Uint8Array(bytes), {
      headers: { "content-type": "application/octet-stream" },
    });
  }) as typeof fetch;
  return calls;
}

const googleRead = (
  metadata: Record<string, unknown>,
  bytes: Uint8Array,
  startCharacter?: number,
) => {
  const calls = stubDrive(metadata, bytes);
  return {
    calls,
    result: callGoogle(google, "read_file_content", {
      fileId: String(metadata.id),
      ...(startCharacter === undefined ? {} : { startCharacter }),
    }),
  };
};

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(() => {
  expect(microsoft.sendingRequests()).toEqual([]);
  microsoft.stop();
  fichiers.stop();
  expect(fichiers.forbiddenRequests).toEqual([]);
});

describe("Escouade (#1547) : la suite d'un long document, par startCharacter", () => {
  test("Fichiers : un rapport de 80 000 caractères se lit en entier, sans trou ni doublon, et la dernière note dit que tout a été lu", async () => {
    const read = await readToTheEnd(
      (start) => fichiersRead(RAPPORT_ID, start),
      "document Word",
    );
    await expectWholeDocument(read, REPORT);
  });

  test("Microsoft 365 : le même rapport, de la même façon", async () => {
    const read = await readToTheEnd(
      (start) => graphRead("01RAPPORT", start),
      "document Word",
    );
    await expectWholeDocument(read, REPORT);
  });

  test("Google Drive : le même rapport, de la même façon", async () => {
    const metadata = { id: "g1", name: "rapport.docx", mimeType: DOCX_MIME };
    const read = await readToTheEnd(
      (start) => googleRead(metadata, REPORT, start).result,
      "document Word",
    );
    await expectWholeDocument(read, REPORT);
  });

  test("une présentation se lit aussi jusqu'au bout, et ses notes avec", async () => {
    const read = await readToTheEnd(
      (start) => graphRead("01SEANCE", start),
      "présentation PowerPoint",
    );
    const reference = await attachmentText(DECK);
    expect(read.parts.length).toBeGreaterThanOrEqual(2);
    expect(read.parts.join("")).toBe(reference);
    expect(reference).toContain("Note 399 : citer le vote.");
    expect(read.results[0]?.note).toMatch(
      /^\[Présentation coupée : limite de 19000 caractères atteinte vers \d+ % des diapositives\. Lu dans cet appel : les caractères 1 à \d+ de son texte\. La suite n'a pas été lue, ni les notes de l'orateur et les commentaires des diapositives qui suivent\. Pour lire la suite : startCharacter \d+\.\]$/,
    );
    expect(read.results.at(-1)?.note).toMatch(
      /^\[Présentation lue à partir du caractère \d+ de son texte : .* Tout ce qui suit le caractère \d+ a été lu\.\]$/,
    );
  });

  test("au-delà du plafond d'une pièce jointe, rien ne se lit, et la note le dit", async () => {
    const reference = await attachmentText(HUGE);
    expect(reference.length).toBe(MAX_EXTRACTED_CHARACTERS);
    const start = MAX_EXTRACTED_CHARACTERS - 5_000;
    const result = await graphRead("01ENORME", start);
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(true);
    const body = bodyOf(result, "document Word");
    // La dernière part avant le plafond, entière : rien n'est retenu pour une reprise impossible.
    expect(body).toBe(reference.slice(start - 1));
    expect(result.note).toMatch(
      new RegExp(
        `^\\[Document lu à partir du caractère ${start} de son texte : les caractères 1 à ${start - 1} n'ont pas été lus dans cet appel\\. Document coupé : la lecture s'arrête à 120000 caractères, la limite d'une pièce jointe, atteinte vers \\d+ % du document\\. Lu dans cet appel : les caractères ${start} à 120000 de son texte\\. La suite ne peut pas être lue par cet outil, ni les commentaires, modifications suivies et notes qui suivent le texte\\.\\]$`,
      ),
    );
    expect(result.note).not.toContain("Pour lire la suite");
  });

  test("un départ après la fin du texte : rien n'est lu, et la note dit la longueur du texte", async () => {
    const reference = await attachmentText(REPORT);
    const start = reference.length + 10;
    const result = await fichiersRead(RAPPORT_ID, start);
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toEndWith("(document Word)");
    expect(result.note).toBe(
      `[Ce document n'a que ${reference.length} caractères de texte : rien n'a été lu à partir du caractère ${start}.]`,
    );
  });

  test("un départ pour un classeur, un texte ou un PDF est refusé sans téléchargement", async () => {
    const before = microsoft.downloads.length;
    for (const itemId of ["01CLASSEUR", "01TEXTE", "01PDF"]) {
      const refused = await graphRead(itemId, 2);
      expect(refused.isError).toBe(true);
      expect(refused.definitive).toBe(true);
      expect(refused.text).toContain(
        "startCharacter ne vaut que pour un document ou une présentation Word, PowerPoint ou OpenDocument",
      );
    }
    expect(microsoft.downloads.length).toBe(before);

    const sent = fichiers.requests.length;
    const book = await fichiersRead(CLASSEUR_ID, 2);
    expect(book.isError).toBe(true);
    expect(book.definitive).toBe(true);
    expect(book.text).toContain("startSheet et startCell");
    expect(mediaRequests(sent)).toEqual([]);

    const { calls, result } = googleRead(
      { id: "g2", name: "budget.xlsx", mimeType: XLSX_MIME },
      BOOK,
      2,
    );
    const refused = await result;
    expect(refused.isError).toBe(true);
    expect(refused.definitive).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("un classeur qui se dit document : son contenu le dément, et le départ est refusé", async () => {
    const result = await graphRead("01FAUXDOC", 2);
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "startCharacter ne vaut que pour un document ou une présentation",
    );
    expect(result.text).not.toContain("Un!A1");
  });

  test("startSheet sur un document reste refusé, avec ou sans startCharacter", async () => {
    const before = microsoft.downloads.length;
    const result = await callGraph(graphAlice, "read_file", {
      driveId: DRIVE,
      itemId: "01RAPPORT",
      startSheet: 2,
      startCharacter: 3,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "startSheet et startCell ne valent que pour un classeur Excel ou OpenDocument",
    );
    expect(microsoft.downloads.length).toBe(before);
  });

  test("un départ mal formé est refusé avant toute requête", async () => {
    for (const startCharacter of [
      0,
      -1,
      1.5,
      "douze",
      MAX_EXTRACTED_CHARACTERS + 1,
    ]) {
      const before = microsoft.downloads.length;
      const sent = fichiers.requests.length;
      const graph = await callGraph(graphAlice, "read_file", {
        driveId: DRIVE,
        itemId: "01RAPPORT",
        startCharacter,
      });
      expect(graph.isError).toBe(true);
      expect(graph.text).toContain(
        `startCharacter doit être un entier de 1 à ${MAX_EXTRACTED_CHARACTERS}`,
      );
      expect(microsoft.downloads.length).toBe(before);
      const fromFichiers = await callFichiers(
        fichiersAlice(),
        "read_file",
        { fileId: RAPPORT_ID, startCharacter },
        ENVIRONMENT,
      );
      expect(fromFichiers.isError).toBe(true);
      expect(fichiers.requests.length).toBe(sent);
      const { calls, result } = googleRead(
        { id: "g3", name: "rapport.docx", mimeType: DOCX_MIME },
        REPORT,
        startCharacter as number,
      );
      expect((await result).isError).toBe(true);
      expect(calls).toHaveLength(0);
    }
  });
});

describe("Escouade (#1547) : la part et sa note, sans lecteur", () => {
  test("textStartArgument : un entier de 1 au plafond, ou le même en chiffres", () => {
    expect(textStartArgument({})).toEqual({ ok: true, start: undefined });
    expect(textStartArgument({ startCharacter: null })).toEqual({
      ok: true,
      start: undefined,
    });
    expect(textStartArgument({ startCharacter: 1 })).toEqual({
      ok: true,
      start: 1,
    });
    expect(textStartArgument({ startCharacter: " 19001 " })).toEqual({
      ok: true,
      start: 19_001,
    });
    expect(
      textStartArgument({ startCharacter: MAX_EXTRACTED_CHARACTERS }),
    ).toEqual({ ok: true, start: MAX_EXTRACTED_CHARACTERS });
    for (const bad of [0, 1.5, "1e3", "", true, MAX_EXTRACTED_CHARACTERS + 1])
      expect(textStartArgument({ startCharacter: bad }).ok).toBe(false);
  });

  test("textPart : une part à reprendre finit à la dernière fin de ligne de sa seconde moitié, pas avant", () => {
    const text = "aaaa\nbbbb\ncccc";
    expect(textPart(text, 1, true, false)).toEqual({
      text: "aaaa\nbbbb\n",
      part: { from: 1, to: 10, ceiling: false },
    });
    // Une fin de ligne dans la première moitié seulement : la part reste entière.
    expect(textPart("ab\ncdefghij", 1, true, false).text).toBe("ab\ncdefghij");
    // Au plafond, rien n'est retenu : il n'y aura pas de reprise.
    expect(textPart(text, 6, true, true)).toEqual({
      text: "bbbb\ncccc",
      part: { from: 6, to: 14, ceiling: true },
    });
    // Lu jusqu'à la fin : la longueur du texte.
    expect(textPart(text, 6, false, false)).toEqual({
      text: "bbbb\ncccc",
      part: { from: 6, to: 14, length: 14, ceiling: false },
    });
  });

  test("documentPartNote : un document lu en entier depuis son début n'a pas de note", () => {
    expect(
      documentPartNote(
        { format: "docx", truncated: false },
        { from: 1, to: 40, length: 40, ceiling: false },
      ),
    ).toBe("");
  });

  test("documentPartNote : le texte lu en entier, ses annexes coupées", () => {
    expect(
      documentPartNote(
        { format: "odt", truncated: { readPercent: 100 } },
        { from: 1, to: 18_990, ceiling: false },
      ),
    ).toBe(
      "[Document coupé : limite de 19000 caractères atteinte. Le texte a été lu en entier, mais la fin de ses commentaires, modifications suivies ou notes manque. Lu dans cet appel : les caractères 1 à 18990 de son texte. Pour lire la suite : startCharacter 18991.]",
    );
    expect(
      documentPartNote(
        { format: "pptx", truncated: { readPercent: 100 } },
        { from: 101_001, to: 120_000, ceiling: true },
      ),
    ).toBe(
      "[Présentation lue à partir du caractère 101001 de son texte : les caractères 1 à 101000 n'ont pas été lus dans cet appel. Présentation coupée : la lecture s'arrête à 120000 caractères, la limite d'une pièce jointe, atteinte. Toutes les diapositives ont été lues, avec leurs notes et leurs commentaires ; seule la note de fin sur ce qui est masqué peut manquer. Lu dans cet appel : les caractères 101001 à 120000 de son texte. La suite ne peut pas être lue par cet outil.]",
    );
  });
});
