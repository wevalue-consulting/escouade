// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#742) : un fichier texte joint à la conversation, dans un codage ou sous un type que le
 * poste lui donne. Sans base : la route, elle, est essayée dans `piece-jointe-texte-route.test.ts`.
 *
 * Ce que ces tests tiennent :
 * - un `.csv` ou un `.txt` qu'un poste Windows a typé classeur Excel ancien est jugé comme un texte
 *   annoncé (`uploadClaim`) : ses octets décident, et un vrai `.xls` renommé n'est pas du texte ;
 * - un texte annoncé en Windows-1252 est accepté, par la règle des connecteurs de fichiers (#654),
 *   s'il ne porte aucun caractère de contrôle ; un fichier sans annonce de texte, un fichier en
 *   UTF-16 et un fichier en UTF-8 abîmé plus loin restent refusés, comme avant ;
 * - le tour décode le fichier rangé par la même règle : ses accents arrivent au modèle, et la note
 *   le dit, hors de l'enveloppe, après la note de coupe.
 */
import { describe, expect, test } from "bun:test";
import {
  MAX_EXTRACTED_CHARACTERS,
  MAX_FILE_BYTES,
} from "@openbot/shared/attachments";
import { sniffMimeType, uploadClaim } from "../src/channels/attachment-mime";
import {
  resolveAttachmentParts,
  type StoredAttachment,
} from "../src/channels/attachment-parts";
import { WINDOWS_1252_NOTE } from "../src/plugins/text-lines";

/** Un texte en Windows-1252 : un octet par caractère, pour ceux de Latin-1 et ces trois-là. */
function enWindows1252(texte: string): Uint8Array {
  const AU_DELA: Record<string, number> = { œ: 0x9c, Œ: 0x8c, "€": 0x80 };
  return Uint8Array.from(Array.from(texte), (c) => {
    const point = c.codePointAt(0) ?? 0x3f;
    if (point < 0x80 || (point >= 0xa0 && point <= 0xff)) return point;
    return AU_DELA[c] ?? 0x3f;
  });
}

const utf8 = (texte: string) => new TextEncoder().encode(texte);

/** Un export d'Excel en « CSV (séparateur : point-virgule) », tel qu'Excel l'écrit sous Windows. */
const EXPORT =
  "Section;Chapitre;Libellé;Crédits ouverts\r\nFonctionnement;011;Charges à caractère général;1200,00\r\nŒuvres;65;Dépenses € et œ;3,50\r\n";

/** Un classeur `.xls` : la signature d'un fichier composite, puis des octets quelconques. */
const CLASSEUR_BINAIRE = new Uint8Array(1024);
CLASSEUR_BINAIRE.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const EXCEL = "application/vnd.ms-excel";

describe("uploadClaim : un .md annoncé sous l'ancien nom du Markdown s'annonce text/markdown (#1518)", () => {
  test("text/x-markdown devient text/markdown, quels que soient la casse, les paramètres et le nom", () => {
    expect(uploadClaim("text/x-markdown", "comité.md")).toBe("text/markdown");
    expect(uploadClaim("Text/X-Markdown; charset=utf-8", "comité")).toBe(
      "text/markdown",
    );
  });

  test("ses octets décident ensuite : du texte est accepté, des octets binaires ne le sont pas", () => {
    const juge = (octets: Uint8Array) =>
      sniffMimeType(octets, uploadClaim("text/x-markdown", "comité.md"));
    expect(juge(utf8("# Comité\n\n**Léa** _00:00_ Bonjour."))).toBe(
      "text/markdown",
    );
    expect(juge(enWindows1252("# Comité, décidé"))).toBe("text/markdown");
    expect(juge(Uint8Array.from([0xc3, 0x28, 0x00, 0xff, 0x81, 0x00]))).toBe(
      "application/octet-stream",
    );
  });

  test("sans traduction, sniffMimeType rendrait ce nom, que la route refuse", () => {
    expect(sniffMimeType(utf8("# Comité"), "text/x-markdown")).toBe(
      "text/x-markdown",
    );
  });
});

describe("uploadClaim : un .csv typé classeur Excel ancien s'annonce comme un texte (#742)", () => {
  test("un .csv devient text/csv, un .txt text/plain, quel que soit le type d'Excel ancien et la casse", () => {
    expect(uploadClaim(EXCEL, "export.csv")).toBe("text/csv");
    expect(uploadClaim("application/x-msexcel", "EXPORT.CSV")).toBe("text/csv");
    expect(uploadClaim(`${EXCEL}; charset=windows-1252`, "notes.txt")).toBe(
      "text/plain",
    );
  });

  test("toute autre annonce est rendue telle quelle : un .xls, ou un .csv d'un autre type", () => {
    expect(uploadClaim(EXCEL, "budget.xls")).toBe(EXCEL);
    expect(uploadClaim(EXCEL, "budget.csv.xls")).toBe(EXCEL);
    expect(uploadClaim("text/csv", "export.csv")).toBe("text/csv");
    expect(uploadClaim("application/msword", "export.csv")).toBe(
      "application/msword",
    );
    expect(uploadClaim("", "export.csv")).toBe("");
  });

  test("ses octets décident : un texte est accepté, un .xls renommé en .csv ne l'est pas", () => {
    const juge = (octets: Uint8Array) =>
      sniffMimeType(octets, uploadClaim(EXCEL, "export.csv"));
    expect(juge(utf8(EXPORT))).toBe("text/csv");
    expect(juge(enWindows1252(EXPORT))).toBe("text/csv");
    expect(juge(CLASSEUR_BINAIRE)).toBe("application/octet-stream");
  });
});

describe("sniffMimeType : un texte annoncé en Windows-1252 (#742)", () => {
  test("un export en Windows-1252 annoncé .csv, .txt ou .md est accepté sous son annonce", () => {
    for (const annonce of ["text/csv", "text/plain", "text/markdown"])
      expect(sniffMimeType(enWindows1252(EXPORT), annonce)).toBe(annonce);
  });

  test("la tabulation et le saut de page sont des espaces d'un texte", () => {
    const etat = enWindows1252("Édition\tpage 1\r\n\fÉdition\tpage 2\r\n");
    expect(sniffMimeType(etat, "text/plain")).toBe("text/plain");
  });

  test("un caractère de contrôle le fait refuser : l'octet nul, la tabulation verticale, un autre de C0, DEL", () => {
    for (const controle of [0x00, 0x01, 0x0b, 0x1b, 0x7f]) {
      const octets = Uint8Array.from([
        ...enWindows1252("Libellé;"),
        controle,
        ...enWindows1252("Montant\r\n"),
      ]);
      expect(sniffMimeType(octets, "text/csv")).toBe(
        "application/octet-stream",
      );
    }
  });

  test("la fin de fichier 0x1A d'un ancien logiciel passe en dernier caractère, et là seulement (#957)", () => {
    const juge = (...fin: number[]) =>
      sniffMimeType(
        Uint8Array.from([...enWindows1252(EXPORT), ...fin]),
        "text/csv",
      );
    expect(juge(0x1a)).toBe("text/csv");
    for (const fin of [
      [0x1a, 0x1a],
      [0x1a, 0x0a],
      [0x1a, 0xe9],
      [0x01, 0x1a],
    ])
      expect(juge(...fin)).toBe("application/octet-stream");
  });

  test("un des cinq octets que Windows-1252 ne définit pas le fait refuser", () => {
    for (const indefini of [0x81, 0x8d, 0x8f, 0x90, 0x9d]) {
      const octets = Uint8Array.from([
        ...enWindows1252("Libellé;"),
        indefini,
        ...enWindows1252("Montant\r\n"),
      ]);
      expect(sniffMimeType(octets, "text/csv")).toBe(
        "application/octet-stream",
      );
    }
  });

  test("un fichier en UTF-16, avec sa marque, reste refusé", () => {
    const utf16 = Uint8Array.from([
      0xff,
      0xfe,
      ...Array.from("Libellé;Montant").flatMap((c) => [
        (c.codePointAt(0) ?? 0) & 0xff,
        (c.codePointAt(0) ?? 0) >> 8,
      ]),
    ]);
    expect(sniffMimeType(utf16, "text/csv")).toBe("application/octet-stream");
  });

  test("un fichier dont le premier caractère hors ASCII est de l'UTF-8, abîmé plus loin, reste refusé", () => {
    const melange = Uint8Array.from([
      ...utf8("Libellé;Montant\r\n"),
      ...enWindows1252("Crédits;1200,00\r\n"),
    ]);
    expect(sniffMimeType(melange, "text/csv")).toBe("application/octet-stream");
  });

  test("sans annonce de texte, un export en Windows-1252 n'est pas deviné : seul l'UTF-8 l'est", () => {
    for (const annonce of ["", "application/octet-stream"])
      expect(sniffMimeType(enWindows1252(EXPORT), annonce)).toBe(
        "application/octet-stream",
      );
    expect(sniffMimeType(utf8(EXPORT), "")).toBe("text/plain");
  });

  test("un .xls renommé, annoncé comme un texte, n'est pas du texte", () => {
    expect(sniffMimeType(CLASSEUR_BINAIRE, "text/csv")).toBe(
      "application/octet-stream",
    );
  });
});

describe("sniffMimeType : un binaire en UTF-8 valide n'est pas du texte (#957)", () => {
  const REFUS = "application/octet-stream";
  const jugements = (octets: Uint8Array) =>
    ["text/csv", "text/plain", "", "application/octet-stream"].map((annonce) =>
      sniffMimeType(octets, annonce),
    );
  const REFUSE = [REFUS, REFUS, REFUS, REFUS];
  const ACCEPTE = ["text/csv", "text/plain", "text/plain", "text/plain"];

  test("l'en-tête d'un exécutable ELF est refusé, annoncé comme un texte ou non", () => {
    expect(
      jugements(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01])),
    ).toEqual(REFUSE);
  });

  test("chaque caractère de C0 qu'un texte ne porte pas, et DEL, le font refuser, accents compris", () => {
    for (let controle = 0; controle <= 0x7f; controle++) {
      if (controle >= 0x20 && controle < 0x7f) continue;
      const octets = utf8(
        `Libellé;${String.fromCharCode(controle)}Montant\r\n`,
      );
      expect([controle, ...jugements(octets)]).toEqual([
        controle,
        // Tabulation, saut de ligne, saut de page, retour chariot, échappement : un vrai texte.
        ...([0x09, 0x0a, 0x0c, 0x0d, 0x1b].includes(controle)
          ? ACCEPTE
          : REFUSE),
      ]);
    }
  });

  test("un texte réencodé deux fois, un journal en couleurs, une fin de fichier 0x1A, U+0085 et une marque d'ordre restent du texte", () => {
    for (const texte of [
      "\u001b[32mRéussi\u001b[0m 12 fichiers\r\n",
      `${EXPORT}\u001a`,
      "dâ\u0080\u0099accord;1200,00\r\n",
      "Libellé\u0085Montant",
      `\ufeff${EXPORT}`,
      "Équipe 👩‍💻 ; 東京\r\n",
    ])
      expect(jugements(utf8(texte))).toEqual(ACCEPTE);
  });

  test("au-delà de la limite d'un fichier texte, seul le début est décodé, même coupé dans un caractère", () => {
    const suite = Uint8Array.from([0xc3, 0x28, 0x00, 0xff]);
    // « é » fait deux octets : la limite tombe au milieu d'un caractère quand le début est impair.
    for (const debut of ["", "a"]) {
      const octets = Uint8Array.from([
        ...utf8(debut + "é".repeat(MAX_FILE_BYTES / 2)),
        ...suite,
      ]);
      expect(jugements(octets)).toEqual(ACCEPTE);
    }
    // En UTF-16, chaque emoji fait quatre octets, et la marque d'ordre deux : la limite en coupe un.
    const utf16 = new Uint8Array(MAX_FILE_BYTES + 6);
    utf16.set([0xff, 0xfe, 0x20, 0x00, 0x20, 0x00]);
    for (let at = 6; at + 4 <= utf16.length; at += 4)
      utf16.set([0x3d, 0xd8, 0x00, 0xde], at);
    expect(sniffMimeType(utf16, "text/csv")).toBe("text/csv");
    // Un binaire reste refusé pour ce qu'il est, pas pour sa taille.
    expect(jugements(new Uint8Array(MAX_FILE_BYTES + 1))).toEqual(REFUSE);
    // Un fichier à la limite exacte est décodé en entier.
    const exact = new Uint8Array(MAX_FILE_BYTES).fill(0x61);
    expect(jugements(exact)).toEqual(ACCEPTE);
    exact[MAX_FILE_BYTES - 1] = 0xc3;
    expect(sniffMimeType(exact, "")).toBe(REFUS);
  });
});

/** Ce que le tour donne au modèle pour un fichier texte rangé sous ces octets. */
async function luParLeTour(octets: Uint8Array, name = "export.csv") {
  const store: Record<string, StoredAttachment> = {
    csv1: { mimeType: "text/csv", name, bytes: Buffer.from(octets) },
  };
  const [part] = (await resolveAttachmentParts(
    [
      {
        type: "document",
        source: { type: "url", value: "/api/attachments/csv1" },
        metadata: { attachmentId: "csv1", filename: name },
      },
    ],
    async (id) => store[id] ?? null,
  )) as Array<{ type: string; text: string }>;
  return part.text;
}

const FIN_DE_L_ENVELOPPE = "\n</untrusted_data>";

describe("le tour lit un fichier texte joint en Windows-1252 (#742)", () => {
  test("ses accents arrivent au modèle, et la note le dit, hors de l'enveloppe", async () => {
    const texte = await luParLeTour(enWindows1252(EXPORT));
    expect(texte).toContain("Libellé;Crédits ouverts");
    expect(texte).toContain("Charges à caractère général");
    expect(texte).toContain("Œuvres;65;Dépenses € et œ;3,50");
    expect(texte).not.toContain("�");
    expect(texte).toEndWith(`${FIN_DE_L_ENVELOPPE}\n\n${WINDOWS_1252_NOTE}`);
  });

  test("un fichier en UTF-8 se lit comme avant, sans note", async () => {
    const texte = await luParLeTour(utf8(EXPORT));
    expect(texte).toContain("Œuvres;65;Dépenses € et œ;3,50");
    expect(texte).toEndWith(FIN_DE_L_ENVELOPPE);
    // La marque d'ordre des octets ne passe pas, comme avant.
    const marque = await luParLeTour(
      Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8("Libellé")]),
    );
    expect(marque).toContain(
      '\n<untrusted_data source="text attachment">\nLibellé\n',
    );
  });

  test("coupé, il garde la note de coupe d'abord, puis celle du codage", async () => {
    const ligne = "Libellé;Crédit\r\n";
    const long = ligne.repeat(
      Math.ceil((MAX_EXTRACTED_CHARACTERS + 10) / ligne.length),
    );
    const texte = await luParLeTour(enWindows1252(long));
    expect(texte).toEndWith(
      `${FIN_DE_L_ENVELOPPE}\n\n[attachment truncated at ${MAX_EXTRACTED_CHARACTERS} characters]\n${WINDOWS_1252_NOTE}`,
    );
  });
});
