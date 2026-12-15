// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1546) : le document Office chiffré reconnu dans son fichier composite, sans le
 * confondre avec un ancien `.doc`, et sans jamais lever d'erreur sur un fichier abîmé.
 *
 * Les vrais fichiers viennent de `fixtures/office/` (voir `PROVENANCE.md`) ; les autres sont
 * construits ici, champ par champ, d'après MS-CFB.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compoundFileRefusal,
  isEncryptedOfficeCompound,
} from "../src/documents/fichier-composite";

const fixture = (name: string): Uint8Array =>
  new Uint8Array(
    readFileSync(join(import.meta.dir, "fixtures", "office", name)),
  );

const END_OF_CHAIN = 0xfffffffe;
const FREE = 0xffffffff;
const FAT_SECTOR = 0xfffffffd;
const DIFAT_SECTOR = 0xfffffffc;

type Entry = { name: string; type: number };

/**
 * Un fichier composite minimal : un secteur de FAT, le répertoire (sur autant de secteurs qu'il en
 * faut, chaînés), et, avec `difat`, une FAT annoncée sur 110 secteurs, dont le dernier est rangé
 * dans un secteur DIFAT.
 */
function compound(
  entries: Entry[],
  options: { shift?: 9 | 12; difat?: boolean } = {},
): Uint8Array {
  const shift = options.shift ?? 9;
  const sectorBytes = 1 << shift;
  const perDirSector = sectorBytes / 128;
  const all = [{ name: "Root Entry", type: 5 }, ...entries];
  const dirSectors = Math.ceil(all.length / perDirSector);
  // Secteur 0 : la FAT ; 1 à dirSectors : le répertoire ; puis, avec `difat`, le secteur DIFAT.
  const difatAt = 1 + dirSectors;
  const count = difatAt + (options.difat ? 1 : 0);
  // Une FAT de 110 secteurs n'est crue que d'un fichier qui en a au moins autant : des secteurs
  // libres complètent le fichier.
  const total = options.difat ? Math.max(count, 400) : count;
  const bytes = new Uint8Array((total + 1) * sectorBytes);
  const view = new DataView(bytes.buffer);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(0x18, 0x3e, true);
  view.setUint16(0x1a, shift === 9 ? 3 : 4, true);
  view.setUint16(0x1c, 0xfffe, true);
  view.setUint16(0x1e, shift, true);
  view.setUint16(0x20, 6, true);
  const fatCount = options.difat ? 110 : 1;
  view.setUint32(0x2c, fatCount, true);
  view.setUint32(0x30, 1, true);
  view.setUint32(0x3c, END_OF_CHAIN, true);
  view.setUint32(0x44, options.difat ? difatAt : END_OF_CHAIN, true);
  view.setUint32(0x48, options.difat ? 1 : 0, true);
  for (let i = 0; i < 109; i++)
    view.setUint32(0x4c + i * 4, i < fatCount ? 0 : FREE, true);
  const at = (sector: number) => (sector + 1) * sectorBytes;
  // La FAT.
  for (let i = 0; i < sectorBytes / 4; i++)
    view.setUint32(at(0) + i * 4, FREE, true);
  view.setUint32(at(0), FAT_SECTOR, true);
  for (let s = 1; s <= dirSectors; s++)
    view.setUint32(at(0) + s * 4, s < dirSectors ? s + 1 : END_OF_CHAIN, true);
  if (options.difat) {
    view.setUint32(at(0) + difatAt * 4, DIFAT_SECTOR, true);
    // Le 110e secteur de FAT est encore le secteur 0, puis la fin de la chaîne DIFAT.
    for (let i = 0; i < sectorBytes / 4; i++)
      view.setUint32(at(difatAt) + i * 4, FREE, true);
    view.setUint32(at(difatAt), 0, true);
    view.setUint32(at(difatAt) + sectorBytes - 4, END_OF_CHAIN, true);
  }
  // Le répertoire.
  all.forEach((entry, i) => {
    const sector = 1 + Math.floor(i / perDirSector);
    const offset = at(sector) + (i % perDirSector) * 128;
    for (let c = 0; c < entry.name.length; c++)
      view.setUint16(offset + c * 2, entry.name.charCodeAt(c), true);
    view.setUint16(offset + 0x40, (entry.name.length + 1) * 2, true);
    view.setUint8(offset + 0x42, entry.type);
  });
  return bytes;
}

const ENCRYPTED: Entry[] = [
  { name: "EncryptionInfo", type: 2 },
  { name: "EncryptedPackage", type: 2 },
];

describe("les vrais fichiers", () => {
  test("un document Word, un classeur Excel et une présentation PowerPoint chiffrés sont reconnus", () => {
    for (const name of [
      "note-service-word-chiffree.docx",
      "budget-excel-chiffre.xlsx",
      "presentation-powerpoint-chiffree.pptx",
    ]) {
      expect(isEncryptedOfficeCompound(fixture(name))).toBe(true);
      expect(compoundFileRefusal(fixture(name))).toBe("encrypted");
    }
  });

  test("un ancien document Word (.doc) reste un ancien format", () => {
    const doc = fixture("ancien-textutil.doc");
    expect(isEncryptedOfficeCompound(doc)).toBe(false);
    expect(compoundFileRefusal(doc)).toBe("legacy");
  });

  test("une archive ZIP (un .docx en clair) n'est pas un fichier composite chiffré", () => {
    expect(isEncryptedOfficeCompound(fixture("note-service-word.docx"))).toBe(
      false,
    );
  });
});

describe("le répertoire, suivi d'après MS-CFB", () => {
  test("les deux flux sont trouvés, même sur deux secteurs de répertoire chaînés", () => {
    expect(isEncryptedOfficeCompound(compound(ENCRYPTED))).toBe(true);
    const far = compound([
      { name: "\u0006DataSpaces", type: 1 },
      { name: "Autre", type: 2 },
      { name: "Encore", type: 2 },
      ...ENCRYPTED,
    ]);
    expect(isEncryptedOfficeCompound(far)).toBe(true);
  });

  test("des secteurs de 4 096 octets (version 4)", () => {
    expect(isEncryptedOfficeCompound(compound(ENCRYPTED, { shift: 12 }))).toBe(
      true,
    );
  });

  test("une FAT prolongée par un secteur DIFAT", () => {
    expect(
      isEncryptedOfficeCompound(compound(ENCRYPTED, { difat: true })),
    ).toBe(true);
  });

  test("un seul des deux flux ne suffit pas", () => {
    expect(
      isEncryptedOfficeCompound(
        compound([{ name: "EncryptedPackage", type: 2 }]),
      ),
    ).toBe(false);
    expect(
      isEncryptedOfficeCompound(
        compound([{ name: "EncryptionInfo", type: 2 }]),
      ),
    ).toBe(false);
  });

  test("des stockages qui portent ces noms ne sont pas des flux", () => {
    expect(
      isEncryptedOfficeCompound(
        compound([
          { name: "EncryptionInfo", type: 1 },
          { name: "EncryptedPackage", type: 1 },
        ]),
      ),
    ).toBe(false);
  });

  test("un nom qui commence comme le flux sans l'être n'est pas reconnu", () => {
    expect(
      isEncryptedOfficeCompound(
        compound([
          { name: "EncryptionInfo", type: 2 },
          { name: "EncryptedPackageX", type: 2 },
        ]),
      ),
    ).toBe(false);
  });
});

describe("un fichier abîmé ou hostile : jamais d'erreur, jamais « chiffré » à tort", () => {
  test("trop court, ou sans l'ordre des octets du format", () => {
    expect(isEncryptedOfficeCompound(new Uint8Array(0))).toBe(false);
    const short = compound(ENCRYPTED).subarray(0, 511);
    expect(isEncryptedOfficeCompound(short)).toBe(false);
    const order = compound(ENCRYPTED);
    order[0x1c] = 0;
    expect(isEncryptedOfficeCompound(order)).toBe(false);
  });

  test("une taille de secteur qui n'est ni 512 ni 4 096 octets", () => {
    const odd = compound(ENCRYPTED);
    new DataView(odd.buffer).setUint16(0x1e, 10, true);
    expect(isEncryptedOfficeCompound(odd)).toBe(false);
  });

  test("le répertoire coupé avant sa fin", () => {
    const whole = fixture("note-service-word-chiffree.docx");
    // Le paquet chiffré occupe la fin ; le répertoire, coupé ici, n'est plus suivi jusqu'au bout.
    for (const length of [512, 1024, 4096])
      expect(() =>
        isEncryptedOfficeCompound(whole.subarray(0, length)),
      ).not.toThrow();
    expect(isEncryptedOfficeCompound(whole.subarray(0, 1024))).toBe(false);
  });

  test("un répertoire qui boucle sur lui-même s'arrête", async () => {
    // Le secteur 1 (répertoire) se suit lui-même ; sans les deux flux, la boucle ne finit pas.
    const looping = compound([{ name: "Autre", type: 2 }]);
    new DataView(looping.buffer).setUint32(512 + 4, 1, true);
    // Dans un fil à part : une boucle sans fin ne rendrait jamais la main au délai du test.
    const worker = new Worker(
      join(import.meta.dir, "fixtures", "fichier-composite-worker.ts"),
    );
    try {
      const answer = await new Promise<unknown>((resolve) => {
        const timer = setTimeout(() => resolve("toujours en cours"), 3_000);
        worker.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data);
        };
        worker.postMessage(looping);
      });
      expect(answer).toBe(false);
    } finally {
      worker.terminate();
    }
  });

  test("une chaîne DIFAT qui boucle s'arrête", () => {
    const looping = compound(ENCRYPTED, { difat: true });
    const view = new DataView(looping.buffer);
    // Le secteur DIFAT (le 2) ne range que le secteur 0, et renvoie à lui-même au lieu de finir
    // la chaîne.
    for (let i = 0; i < 127; i++) view.setUint32(3 * 512 + i * 4, 0, true);
    view.setUint32(3 * 512 + 512 - 4, 2, true);
    // La FAT n'annonce que 109 secteurs dans l'en-tête : il en faut encore, et la chaîne boucle.
    view.setUint32(0x2c, 300, true);
    expect(isEncryptedOfficeCompound(looping)).toBe(false);
  });

  test("une FAT annoncée plus grande que le fichier", () => {
    const big = compound(ENCRYPTED);
    new DataView(big.buffer).setUint32(0x2c, 1_000_000, true);
    expect(isEncryptedOfficeCompound(big)).toBe(false);
  });

  test("le répertoire annoncé hors du fichier", () => {
    const outside = compound(ENCRYPTED);
    new DataView(outside.buffer).setUint32(0x30, 4_000_000, true);
    expect(isEncryptedOfficeCompound(outside)).toBe(false);
  });

  test("une longueur de nom impossible ne fait rien lire au-delà de l'entrée", () => {
    const named = compound(ENCRYPTED);
    // L'entrée 2 (EncryptedPackage) annonce un nom de 200 octets.
    new DataView(named.buffer).setUint16(2 * 512 + 2 * 128 + 0x40, 200, true);
    expect(isEncryptedOfficeCompound(named)).toBe(false);
  });

  test("des octets changés au hasard dans les vrais fichiers ne font jamais lever d'erreur", () => {
    const whole = fixture("note-service-word-chiffree.docx");
    let seed = 1546;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let round = 0; round < 2_000; round++) {
      const changed = whole.slice();
      for (let i = 0; i < 8; i++) {
        // Surtout l'en-tête et les premiers secteurs, où sont la FAT et le répertoire.
        const at = random() % Math.min(changed.length, 8 * 512);
        changed[at] = random() % 256;
      }
      expect(() => isEncryptedOfficeCompound(changed)).not.toThrow();
    }
  });
});
