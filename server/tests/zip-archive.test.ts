// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : l'archive d'un document de bureau (`server/src/documents/zip-archive.ts`). Ce
 * qu'elle lit, et surtout ce qu'elle refuse : la bombe ZIP, l'en-tête qui ment, l'entrée chiffrée,
 * l'archive faite pour occuper la lecture de son répertoire.
 */
import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import {
  hasCompoundFileSignature,
  hasZipSignature,
  openZip,
  type ZipLimits,
  ZipRefusal,
} from "../src/documents/zip-archive";
import { zip } from "./fixtures/office";

const LIMITS: ZipLimits = {
  maxEntries: 100,
  maxEntryBytes: 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024,
};

function refusal(run: () => unknown): string {
  try {
    run();
    return "lu";
  } catch (error) {
    if (error instanceof ZipRefusal) return error.reason;
    throw error;
  }
}

const text = (bytes: Uint8Array | null) =>
  bytes === null ? null : new TextDecoder().decode(bytes);

describe("une archive bien formée", () => {
  test("se lit entrée par entrée, stockée ou compressée", () => {
    const archive = openZip(
      zip([
        { name: "a.txt", data: "stockée", method: 0 },
        { name: "dossier/b.xml", data: "<x>compressée</x>" },
      ]),
      LIMITS,
    );
    expect(archive.names).toEqual(["a.txt", "dossier/b.xml"]);
    expect(text(archive.read("a.txt"))).toBe("stockée");
    expect(text(archive.read("dossier/b.xml"))).toBe("<x>compressée</x>");
    expect(archive.read("absente")).toBeNull();
  });

  test("ses champs ZIP64 se lisent comme les autres", () => {
    const archive = openZip(
      zip([{ name: "a.txt", data: "large" }], { zip64: true }),
      LIMITS,
    );
    expect(text(archive.read("a.txt"))).toBe("large");
  });

  test("un commentaire d'archive qui contient une fausse fin de répertoire ne trompe pas", () => {
    // La fin du répertoire est la dernière signature dont le commentaire finit le fichier.
    const fake = "PK\u0005\u0006".padEnd(30, "\u0000");
    const archive = openZip(
      zip([{ name: "a.txt", data: "vrai" }], { comment: fake }),
      LIMITS,
    );
    expect(text(archive.read("a.txt"))).toBe("vrai");
  });

  test("les signatures : ZIP au premier octet, fichier composite d'OLE", () => {
    expect(hasZipSignature(zip([{ name: "a", data: "b" }]))).toBe(true);
    expect(hasZipSignature(new TextEncoder().encode("xxPK\u0003\u0004"))).toBe(
      false,
    );
    expect(
      hasCompoundFileSignature(
        new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]),
      ),
    ).toBe(true);
    expect(hasCompoundFileSignature(new Uint8Array([0xd0, 0xcf]))).toBe(false);
  });
});

describe("les bombes et les bornes", () => {
  test("une entrée qui annonce sa vraie taille, au-delà de la borne, est refusée sans être décompressée", () => {
    const big = new Uint8Array(LIMITS.maxEntryBytes + 1);
    const archive = openZip(zip([{ name: "gros", data: big }]), LIMITS);
    expect(refusal(() => archive.read("gros"))).toBe("too-large");
  });

  test("une entrée qui annonce plus que la borne est refusée sur l'annonce, sans être décompressée", () => {
    // Dix octets réels, une annonce au-delà de la borne : c'est l'annonce qui fait refuser.
    const archive = openZip(
      zip([
        {
          name: "a",
          data: "0123456789",
          lie: { uncompressedSize: LIMITS.maxEntryBytes + 1 },
        },
      ]),
      LIMITS,
    );
    expect(refusal(() => archive.read("a"))).toBe("too-large");
  });

  test("une entrée stockée qui ment sur sa taille, au-delà de la borne, est refusée", () => {
    const archive = openZip(
      zip([
        {
          name: "a",
          data: new Uint8Array(LIMITS.maxEntryBytes + 1),
          method: 0,
          lie: { uncompressedSize: 10 },
        },
      ]),
      LIMITS,
    );
    expect(refusal(() => archive.read("a"))).toBe("too-large");
  });

  test("une bombe qui annonce 10 octets et en donne 50 Mo est arrêtée par zlib à la borne, vite", () => {
    // 50 Mo de zéros tiennent en 50 Ko compressés ; l'en-tête ment sur la taille.
    const raw = new Uint8Array(
      deflateRawSync(new Uint8Array(50 * 1024 * 1024)),
    );
    expect(raw.length).toBeLessThan(100 * 1024);
    const archive = openZip(
      zip([{ name: "bombe.xml", data: "0123456789", raw }]),
      LIMITS,
    );
    const started = performance.now();
    expect(refusal(() => archive.read("bombe.xml"))).toBe("too-large");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("le total décompressé de l'archive est borné, entrée après entrée", () => {
    const part = new Uint8Array(LIMITS.maxEntryBytes);
    const archive = openZip(
      zip([
        { name: "un", data: part },
        { name: "deux", data: part },
        { name: "trois", data: part },
      ]),
      LIMITS,
    );
    expect(archive.read("un")?.length).toBe(part.length);
    expect(archive.read("deux")?.length).toBe(part.length);
    expect(refusal(() => archive.read("trois"))).toBe("too-large");
  });

  test("la même entrée relue compte à chaque lecture : aucune entrée ne se relit gratuitement", () => {
    const part = new Uint8Array(LIMITS.maxEntryBytes);
    const archive = openZip(zip([{ name: "un", data: part }]), LIMITS);
    archive.read("un");
    archive.read("un");
    expect(refusal(() => archive.read("un"))).toBe("too-large");
  });

  test("trop d'entrées : refusée avant toute lecture", () => {
    const files = Array.from({ length: LIMITS.maxEntries + 1 }, (_, i) => ({
      name: `f${i}`,
      data: "x",
    }));
    expect(refusal(() => openZip(zip(files), LIMITS))).toBe("too-large");
  });
});

describe("les archives qui mentent", () => {
  test("une taille annoncée plus petite que la vraie, sous la borne : mal formée", () => {
    const archive = openZip(
      zip([
        { name: "a", data: "beaucoup plus long", lie: { uncompressedSize: 3 } },
      ]),
      LIMITS,
    );
    expect(refusal(() => archive.read("a"))).toBe("malformed");
  });

  test("une somme de contrôle fausse : mal formée", () => {
    const archive = openZip(
      zip([{ name: "a", data: "texte", lie: { crc: 1234 } }]),
      LIMITS,
    );
    expect(refusal(() => archive.read("a"))).toBe("malformed");
  });

  test("deux entrées du même nom : mal formée, dès l'ouverture", () => {
    expect(
      refusal(() =>
        openZip(
          zip([
            { name: "word/document.xml", data: "un" },
            { name: "word/document.xml", data: "deux" },
          ]),
          LIMITS,
        ),
      ),
    ).toBe("malformed");
  });

  test("une archive coupée, un fichier vide, des octets au hasard : mal formés", () => {
    const whole = zip([{ name: "a", data: "texte" }]);
    expect(
      refusal(() => openZip(whole.subarray(0, whole.length - 5), LIMITS)),
    ).toBe("malformed");
    expect(refusal(() => openZip(new Uint8Array(0), LIMITS))).toBe("malformed");
    expect(refusal(() => openZip(new Uint8Array(4096).fill(7), LIMITS))).toBe(
      "malformed",
    );
  });

  test("un nom local qui n'est pas celui du répertoire : mal formée", () => {
    const bytes = zip([{ name: "a.xml", data: "texte" }]);
    // Le nom de l'en-tête local commence au 30e octet.
    bytes[30] = "b".charCodeAt(0);
    const archive = openZip(bytes, LIMITS);
    expect(refusal(() => archive.read("a.xml"))).toBe("malformed");
  });

  test("une méthode de compression inconnue : mal formée", () => {
    const bytes = zip([{ name: "a", data: "texte" }]);
    const archive = openZip(patchMethod(bytes, 99), LIMITS);
    expect(refusal(() => archive.read("a"))).toBe("malformed");
  });

  test("une entrée chiffrée : chiffrée, sans être lue", () => {
    const archive = openZip(
      zip([{ name: "a", data: "secret", flags: 0x0001 }]),
      LIMITS,
    );
    expect(refusal(() => archive.read("a"))).toBe("encrypted");
  });
});

/** Change la méthode de la seule entrée, dans l'en-tête local et dans le répertoire. */
function patchMethod(bytes: Uint8Array, method: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  const view = new DataView(copy.buffer);
  view.setUint16(8, method, true);
  for (let at = 0; at + 4 <= copy.length; at++) {
    if (view.getUint32(at, true) === 0x02014b50)
      view.setUint16(at + 10, method, true);
  }
  return copy;
}
