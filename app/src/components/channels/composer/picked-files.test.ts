import { describe, expect, test } from "bun:test";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_OFFICE_BYTES,
  MAX_PDF_BYTES,
} from "@/lib/channels/attachments";
import { FILE_PICKER_ACCEPT } from "./attachments";
import { screenPickedFiles } from "./picked-files";

function file(name: string, type: string, size = 3): File {
  return new File(["x".repeat(size)], name, { type });
}

describe("screenPickedFiles", () => {
  test("accepts a PNG under the ceiling", () => {
    const png = file("photo.png", "image/png");
    const result = screenPickedFiles([png], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([png]);
    expect(result.rejected).toEqual([]);
  });

  test("rejects an SVG with a reason naming the script risk", () => {
    const svg = file("logo.svg", "image/svg+xml");
    const result = screenPickedFiles([svg], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/SVG/);
    expect(result.rejected[0].name).toBe("logo.svg");
  });

  /**
   * The wording used to compare `file.type` raw while `classifyAttachment` — and the server, and
   * the SDK's accept check — all normalise first. An SVG off a clipboard arrives as
   * `image/svg+xml;charset=utf-8`, so it was still refused, but with the generic "an image format
   * that is not supported" instead of the one sentence that says WHY this one in particular:
   * an SVG can carry script. The person is left thinking their editor exported the wrong format.
   */
  test("keeps the script-risk wording for an SVG whose type carries a charset", () => {
    const svg = file("logo.svg", "image/svg+xml;charset=utf-8");
    const result = screenPickedFiles([svg], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).toMatch(/SVG/);
  });

  test("keeps the script-risk wording for an SVG whose type differs only in case", () => {
    const svg = file("logo.svg", "image/png");
    Object.defineProperty(svg, "type", { value: "IMAGE/SVG+XML" });
    const result = screenPickedFiles([svg], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).toMatch(/SVG/);
  });

  test("rejects an oversized text file with a reason naming the size problem", () => {
    const big = file("notes.md", "text/plain", MAX_FILE_BYTES + 1);
    const result = screenPickedFiles([big], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).toMatch(/too large/);
  });

  test("rejects an oversized image", () => {
    const big = file("huge.png", "image/png", MAX_IMAGE_BYTES + 1);
    const result = screenPickedFiles([big], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).toMatch(/too large/);
  });

  /**
   * THE CLIENT MUST NOT REFUSE WHAT THE SERVER ACCEPTS, AND IT DID.
   *
   * A browser reports `""` or `application/octet-stream` for a file it has no mapping for — a
   * `.txt` dragged out of an editor, anything with an unfamiliar extension. `sniffMimeType`
   * discards exactly those claims and reads the bytes instead, so the server takes such a file and
   * stores it as `text/plain`. Screening on the claim alone refused it here first, and the person
   * was told their plain text file "is not a file type this chat accepts" by the half of the
   * system that had not looked at it.
   */
  test("lets a file the browser could not name through for the server to sniff", () => {
    const unnamed = file("notes.txt", "");
    const generic = file("notes.txt", "application/octet-stream");

    const result = screenPickedFiles([unnamed, generic], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([unnamed, generic]);
    expect(result.rejected).toEqual([]);
  });

  /**
   * The loose ceiling, not the tight one, for the same reason: the client does not yet know which
   * of the two limits applies, and guessing the tight one would put back a refusal the server would
   * not have made. The server has the bytes and applies the right limit on arrival.
   */
  test("still holds a file the browser could not name to the larger ceiling", () => {
    const huge = file("notes.txt", "", MAX_IMAGE_BYTES + 1);
    const result = screenPickedFiles([huge], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).toMatch(/too large|larger than/);
  });

  test("a claim that names a format it does not accept is still refused here", () => {
    // The fall-through is only for claims that name NOTHING. `application/zip` names a format, and
    // `sniffMimeType` hands that name straight back for the server to refuse by name, so refusing
    // it at pick time is the two halves agreeing rather than disagreeing.
    const zip = file("archive.zip", "application/zip");
    const result = screenPickedFiles([zip], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
  });

  test("rejects an unsupported file type with a reason distinct from the SVG one", () => {
    const zip = file("archive.zip", "application/zip");
    const result = screenPickedFiles([zip], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].reason).not.toMatch(/SVG/);
  });

  test("reports one rejection per bad file, each naming its own file", () => {
    const svg = file("a.svg", "image/svg+xml");
    const zip = file("b.zip", "application/zip");
    const result = screenPickedFiles([svg, zip], { alreadyStaged: 0 });

    expect(result.rejected).toHaveLength(2);
    expect(result.rejected[0].name).toBe("a.svg");
    expect(result.rejected[1].name).toBe("b.zip");
  });

  test("counts the cap after kind and size, against already-staged files", () => {
    const first = file("one.png", "image/png");
    const second = file("two.png", "image/png");
    const result = screenPickedFiles([first, second], {
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE - 1,
    });

    expect(result.accepted).toEqual([first]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].name).toBe("two.png");
    expect(result.rejected[0].reason).toMatch(
      new RegExp(String(MAX_ATTACHMENTS_PER_MESSAGE)),
    );
  });

  /**
   * THE ORDERING THE DOCSTRING NAMES, WHICH THE TEST ABOVE CANNOT SEE.
   *
   * "Counts the cap after kind and size" was pinned with two acceptable PNGs, so no file in it ever
   * failed kind or size AND the cap — the two orderings produce identical output for that input, and
   * hoisting the cap check to the top of the loop left the whole suite green.
   *
   * The observable difference is WHICH SENTENCE the person is given, and it only appears for a file
   * that would fail both. A full composer and one SVG: judged in the documented order it is refused
   * for being an SVG, which tells somebody what to do about it. Judged cap-first it is refused for a
   * limit that had nothing to do with why it was never going to be accepted — and re-sending with
   * fewer files would not help, because the SVG is still an SVG.
   *
   * The other half of the docstring — that a refused file must never eat a slot — is true under
   * either ordering, because the cap counts `accepted.length`. That is exactly why the reason half
   * is the one that needs a test.
   */
  test("a file that fails kind is refused for its kind, not for the cap", () => {
    const svg = file("logo.svg", "image/svg+xml");
    const result = screenPickedFiles([svg], {
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE,
    });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/SVG/);
    expect(result.rejected[0].reason).not.toMatch(/at most/);
  });

  /** The same, for the size ceiling: an oversized image is too large, not one file too many. */
  test("a file that fails size is refused for its size, not for the cap", () => {
    const huge = file("huge.png", "image/png", MAX_IMAGE_BYTES + 1);
    const result = screenPickedFiles([huge], {
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE,
    });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/too large for an image/);
    expect(result.rejected[0].reason).not.toMatch(/at most/);
  });

  test("keeps accepted files in input order when good and bad are interleaved", () => {
    const good1 = file("good1.png", "image/png");
    const bad = file("bad.svg", "image/svg+xml");
    const good2 = file("good2.md", "text/plain");

    const result = screenPickedFiles([good1, bad, good2], {
      alreadyStaged: 0,
    });

    expect(result.accepted).toEqual([good1, good2]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].name).toBe("bad.svg");
  });
});

/*
 * Fork Escouade (EUPL-1.2, Copyright (c) 2026 WeValue Consulting) : les PDF.
 */
describe("screenPickedFiles et les PDF", () => {
  test("accepte un PDF sous la limite", () => {
    const pdf = file("cahier-des-charges.pdf", "application/pdf");
    const result = screenPickedFiles([pdf], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([pdf]);
    expect(result.rejected).toEqual([]);
  });

  test("refuse un PDF trop gros, en nommant le PDF et la limite", () => {
    const big = file("rapport.pdf", "application/pdf", MAX_PDF_BYTES + 1);
    const result = screenPickedFiles([big], { alreadyStaged: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/PDF/);
    expect(result.rejected[0].reason).toMatch(/8/);
  });

  test("le sélecteur de fichiers propose les PDF", () => {
    expect(FILE_PICKER_ACCEPT.split(",")).toContain("application/pdf");
    expect(FILE_PICKER_ACCEPT.split(",")).toContain(".pdf");
  });
});

/*
 * Escouade (#571) : les documents Word et OpenDocument texte.
 */
describe("screenPickedFiles et les documents Word ou OpenDocument", () => {
  const DOCX =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  test("accepte un document Word ou OpenDocument sous la limite", () => {
    const word = file("note.docx", DOCX);
    const open = file(
      "compte-rendu.odt",
      "application/vnd.oasis.opendocument.text",
    );
    const result = screenPickedFiles([word, open], { alreadyStaged: 0 });
    expect(result.accepted).toEqual([word, open]);
    expect(result.rejected).toEqual([]);
  });

  test("accepte un classeur Excel ou OpenDocument, typé ou non (#571, tableur)", () => {
    const sheets = [
      file(
        "budget.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
      file("recettes.ods", "application/vnd.oasis.opendocument.spreadsheet"),
      file("budget.xlsx", ""),
      file("recettes.ods", "application/zip"),
    ];
    const result = screenPickedFiles(sheets, { alreadyStaged: 0 });
    expect(result.accepted).toEqual(sheets);
    expect(result.rejected).toEqual([]);
  });

  test("accepte une présentation PowerPoint ou OpenDocument, typée ou non (#1407)", () => {
    const decks = [
      file(
        "plan.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ),
      file("seance.odp", "application/vnd.oasis.opendocument.presentation"),
      file("plan.pptx", ""),
      file("seance.odp", "application/zip"),
    ];
    const result = screenPickedFiles(decks, { alreadyStaged: 0 });
    expect(result.accepted).toEqual(decks);
    expect(result.rejected).toEqual([]);
  });

  test("accepte un document que le poste n'a pas typé : aucun type, octet-stream ou archive ZIP", () => {
    // Revue de la PR 595 : le serveur exige la signature ZIP, puis lit le document.
    const untyped = [
      file("note.docx", ""),
      file("note.docx", "application/octet-stream"),
      file("note.docx", "application/zip"),
      file("compte-rendu.odt", "application/x-zip-compressed"),
    ];
    const result = screenPickedFiles(untyped, { alreadyStaged: 0 });
    expect(result.accepted).toEqual(untyped);
    expect(result.rejected).toEqual([]);
    // Il garde la limite d'un document.
    const big = screenPickedFiles(
      [file("rapport.docx", "application/zip", MAX_OFFICE_BYTES + 1)],
      { alreadyStaged: 0 },
    );
    expect(big.rejected[0]?.reason).toMatch(/document/);
    // Une archive qui s'appelle .zip, ou un type qui nomme un autre format, reste refusée.
    const others = screenPickedFiles(
      [
        file("archive.zip", "application/zip"),
        file("note.docx", "application/x-msdownload"),
      ],
      { alreadyStaged: 0 },
    );
    expect(others.accepted).toEqual([]);
    expect(others.rejected).toHaveLength(2);
  });

  test("refuse un document trop gros, en nommant le document et la limite", () => {
    const big = file("rapport.docx", DOCX, MAX_OFFICE_BYTES + 1);
    const result = screenPickedFiles([big], { alreadyStaged: 0 });
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/document/);
    expect(result.rejected[0].reason).toMatch(/8/);
  });

  test("refuse l'ancien format de Word ou d'Excel en le disant, par son type ou par son nom", () => {
    for (const legacy of [
      file("ancien.doc", "application/msword"),
      file("budget.xls", "application/vnd.ms-excel"),
      file("ancien.doc", ""),
      // Escouade (#1407) : l'ancien PowerPoint, par son type ou par son nom.
      file("plan.ppt", "application/vnd.ms-powerpoint"),
      file("plan.ppt", ""),
    ]) {
      const result = screenPickedFiles([legacy], { alreadyStaged: 0 });
      expect(result.accepted).toEqual([]);
      expect(result.rejected[0].reason).toMatch(
        /ancien format de Word ou d'Excel|old Word or Excel format/,
      );
    }
  });

  test("le sélecteur de fichiers propose les documents et les classeurs Word, Excel et OpenDocument", () => {
    const accepted = FILE_PICKER_ACCEPT.split(",");
    for (const entry of [
      DOCX,
      "application/vnd.oasis.opendocument.text",
      ".docx",
      ".odt",
      ".xlsx",
      ".ods",
      ".pptx",
      ".odp",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.oasis.opendocument.presentation",
    ])
      expect(accepted).toContain(entry);
    expect(accepted).not.toContain(".doc");
    expect(accepted).not.toContain(".ppt");
  });
});

describe("screenPickedFiles et un .csv typé classeur Excel ancien (#742)", () => {
  /*
   * Firefox, jusqu'à sa version 152, donne `application/vnd.ms-excel` à un `.csv` sous Windows quand
   * Excel est installé (bug 2038901 de Mozilla). Cet écran ne lit pas les octets : il laisse partir
   * le fichier comme un texte, et le serveur refuse un vrai `.xls` renommé avec la phrase de l'ancien
   * format (`server/tests/piece-jointe-texte-route.test.ts`).
   */
  test("accepte un .csv ou un .txt typé classeur Excel ancien, quelle que soit la casse", () => {
    const exports = [
      file("export.csv", "application/vnd.ms-excel"),
      file("EXPORT.CSV", "application/vnd.ms-excel"),
      file("export.csv", "application/x-msexcel"),
      file("notes.txt", "application/vnd.ms-excel"),
    ];
    const result = screenPickedFiles(exports, { alreadyStaged: 0 });
    expect(result.accepted).toEqual(exports);
    expect(result.rejected).toEqual([]);
  });

  test("il garde la limite d'un fichier texte", () => {
    const result = screenPickedFiles(
      [file("export.csv", "application/vnd.ms-excel", MAX_FILE_BYTES + 1)],
      { alreadyStaged: 0 },
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0]?.reason).toMatch(
      /trop volumineux pour un fichier texte|too large for a text file/,
    );
  });

  test("un .xls typé classeur Excel ancien reste refusé comme l'ancien format", () => {
    const result = screenPickedFiles(
      [
        file("budget.xls", "application/vnd.ms-excel"),
        file("budget.csv.xls", "application/vnd.ms-excel"),
      ],
      { alreadyStaged: 0 },
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(2);
    for (const refused of result.rejected)
      expect(refused.reason).toMatch(
        /ancien format de Word ou d'Excel|old Word or Excel format/,
      );
  });
});

describe("transcriptions de réunion (#1048)", () => {
  test("le sélecteur propose les deux formats, même sur un poste sans type associé", () => {
    const accept = FILE_PICKER_ACCEPT.split(",");
    for (const entry of ["text/vtt", "application/x-subrip", ".vtt", ".srt"])
      expect(accept).toContain(entry);
  });

  test("la limite d'un texte s'applique dès la sélection, même sans type", () => {
    for (const [name, type] of [
      ["comité.vtt", "text/vtt;charset=utf-8"],
      ["comité.srt", "application/x-subrip"],
      ["comité.srt", "text/plain;charset=utf-8"],
      ["comité.srt", "text/srt"],
      ["comité.srt", "text/x-srt"],
      ["comité.VTT", ""],
      ["comité.SRT", "application/octet-stream"],
    ]) {
      const ok = file(name, type, MAX_FILE_BYTES);
      const big = file(name, type, MAX_FILE_BYTES + 1);
      const result = screenPickedFiles([big, ok], {
        alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE - 1,
      });
      expect(result.accepted).toEqual([ok]);
      expect(result.rejected).toHaveLength(1);
      expect(result.rejected[0].reason).toContain("1MB");
    }
  });

  test("un nom de transcription ne fait pas accepter un autre format", () => {
    const files = [
      file("comité.vtt", "image/svg+xml"),
      file("comité.srt", "text/html"),
      file("comité.srt", "application/zip"),
      file("comité.exe", "text/srt"),
    ];
    const result = screenPickedFiles(files, { alreadyStaged: 0 });
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected).toHaveLength(files.length);
  });
});

describe("un .md typé sous l'ancien nom du Markdown (#1518)", () => {
  test("il est accepté, et joint sous text/markdown avec son nom et son contenu", async () => {
    const md = new File(["# Comité\n\n**Léa** _00:00_ Bonjour."], "comité.md", {
      type: "text/x-markdown",
      lastModified: 1_700_000_000_000,
    });
    const result = screenPickedFiles([md], { alreadyStaged: 0 });
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(1);
    const [joint] = result.accepted;
    expect(joint.type).toBe("text/markdown");
    expect(joint.name).toBe("comité.md");
    expect(joint.lastModified).toBe(1_700_000_000_000);
    expect(await joint.text()).toBe(await md.text());
  });

  test("il garde la limite d'un fichier texte", () => {
    const ok = file("comité.md", "text/x-markdown", MAX_FILE_BYTES);
    const big = file(
      "comité.md",
      "Text/X-Markdown; charset=utf-8",
      MAX_FILE_BYTES + 1,
    );
    const result = screenPickedFiles([big, ok], { alreadyStaged: 0 });
    expect(result.accepted.map((f) => f.type)).toEqual(["text/markdown"]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toContain("1MB");
  });

  test("un fichier sous un autre type est joint tel quel, sans copie", () => {
    const txt = file("notes.txt", "text/plain");
    expect(screenPickedFiles([txt], { alreadyStaged: 0 }).accepted[0]).toBe(
      txt,
    );
  });
});

describe("un enregistrement audio ou vidéo de réunion (#1758)", () => {
  test("est refusé en disant de joindre sa transcription, à son type comme à son nom", () => {
    const files = [
      file("reunion.mp3", "audio/mpeg"),
      file("comite.m4a", "audio/x-m4a"),
      file("visio.mp4", "video/mp4"),
      file("dictaphone.WAV", ""),
      file("seance.ogg", "application/octet-stream"),
    ];
    const result = screenPickedFiles(files, { alreadyStaged: 0 });
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected.map((rejected) => rejected.name)).toEqual(
      files.map((recording) => recording.name),
    );
    for (const rejected of result.rejected) {
      expect(rejected.reason).toBe(
        `'${rejected.name}' is an audio or video recording, which can't be transcribed here. Attach its transcript instead: a text file, SRT or WebVTT subtitles, or the Transcripts export.`,
      );
    }
  });

  test("une transcription passe toujours, et un .ts de code n'est pas un enregistrement", () => {
    const files = [
      file("reunion.txt", "text/plain"),
      file("reunion.srt", "application/x-subrip"),
      file("reunion.vtt", "text/vtt"),
    ];
    expect(screenPickedFiles(files, { alreadyStaged: 0 }).accepted).toEqual(
      files,
    );
    const script = screenPickedFiles([file("outil.ts", "video/mp2t")], {
      alreadyStaged: 0,
    });
    expect(script.rejected).toHaveLength(1);
    expect(script.rejected[0].reason).not.toContain("recording");
  });
});

describe("un courriel enregistré (#2025)", () => {
  test("est refusé en disant quoi joindre à la place, à son type comme à son nom", () => {
    const files = [
      file("devis.eml", "message/rfc822"),
      file("devis.eml", ""),
      file("devis.msg", "application/vnd.ms-outlook"),
      file("devis.MSG", "application/octet-stream"),
    ];
    const result = screenPickedFiles(files, { alreadyStaged: 0 });
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected.map((rejected) => rejected.reason)).toEqual(
      files.map(
        ({ name }) =>
          `'${name}' is a saved email (.eml, .msg), which isn't read. Copy its text into your message, or save it as a text file or a PDF and attach that file. Attach the files it contains separately.`,
      ),
    );
  });

  test("le même texte enregistré en .txt ou en PDF passe", () => {
    const files = [
      file("devis.txt", "text/plain"),
      file("devis.pdf", "application/pdf"),
    ];
    expect(screenPickedFiles(files, { alreadyStaged: 0 }).accepted).toEqual(
      files,
    );
  });
});
