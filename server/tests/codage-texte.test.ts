// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1618) : le décodage d'un texte joint, tel que le navigateur et la route le font
 * (`shared/codage-texte.ts`), suit celui du tour (`decodeTextFile`, #654, #742). Un écart ferait
 * lire au collègue IA un fichier que la relecture refuse, ou l'inverse.
 */
import { describe, expect, test } from "bun:test";
import { codageDuTexte, decoderTexte } from "@openbot/shared/codage-texte";
import { decodeTextFile } from "../src/plugins/text-lines";

const utf8 = (texte: string) => new TextEncoder().encode(texte);
const ansi = (texte: string) => Uint8Array.from(Buffer.from(texte, "latin1"));

const CAS: Array<[string, Uint8Array]> = [
  ["vide", new Uint8Array(0)],
  ["ASCII seul", utf8("**00:05 - Participant 1**")],
  ["UTF-8", utf8("# Comité\n\n**00:05 · Participant 1** Décidé.")],
  [
    "UTF-8 avec marque d'ordre",
    Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8("# Comité · séance")]),
  ],
  ["Windows-1252", ansi("# Comité\r\n\r\n**00:05 · Participant 1** Décidé.")],
  ["Windows-1252, œ et €", Uint8Array.from([0x9c, 0x80, 0x20, 0xe9])],
  ["UTF-8 coupé à la fin", utf8("Décidé").subarray(0, 2)],
];

describe("le décodage partagé suit celui du tour (#1618)", () => {
  test.each(CAS)("%s : même codage, même texte", (_, octets) => {
    const tour = decodeTextFile(octets);
    if (tour.kind !== "text") throw new Error("pas un texte");
    expect(codageDuTexte(octets)).toBe(tour.encoding ?? "utf-8");
    expect(decoderTexte(octets)).toBe(tour.text);
  });

  test("un début de fichier coupé au milieu d'un caractère UTF-8 reste de l'UTF-8, sans ce caractère", () => {
    const debut = utf8("Comité").subarray(0, -1);
    expect(codageDuTexte(debut, false)).toBe("utf-8");
    expect(decoderTexte(debut, false)).toBe("Comit");
  });

  test("un fichier qui commence en UTF-8 et ne l'est plus plus loin lève une erreur", () => {
    const abime = Uint8Array.from([...utf8("Comité "), 0xff]);
    expect(codageDuTexte(abime)).toBe("utf-8");
    expect(() => decoderTexte(abime)).toThrow();
  });
});
