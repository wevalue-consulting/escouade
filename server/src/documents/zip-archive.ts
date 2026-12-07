// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : lire une archive ZIP venue de l'extérieur, celle d'un document Word ou
 * OpenDocument, sans jamais décompresser plus que ce qu'on a décidé.
 *
 * Ne tourne que dans le processus enfant de lecture (`office-text-child.ts`) : c'est lui qui analyse
 * l'entrée hostile, sous les limites tenues par le parent (`office-text.ts`).
 *
 * AUCUNE BIBLIOTHÈQUE ZIP, à dessein. La décompression est celle de zlib, livrée avec Bun
 * (`node:zlib`), et elle est bornée par zlib lui-même : `inflateRawSync` reçoit `maxOutputLength`,
 * et s'arrête dès que la sortie dépasserait la borne, quoi que dise l'en-tête de l'archive. Ce
 * fichier ne fait que lire le répertoire central (des champs à des positions fixes) et vérifier ce
 * qu'il annonce. Écartées :
 *  - `fflate` 0.8.3 (MIT), déjà épinglée dans le dépôt (`extension/`) : son `unzipSync` décompresse
 *    dans un tampon de la taille ANNONCÉE par l'en-tête, et continue de décoder tout le flux quand
 *    l'annonce ment (les octets en trop tombent hors du tampon). Une bombe qui annonce 1 Ko occupe
 *    donc le processeur jusqu'au délai, au lieu d'être refusée tout de suite. Sa version précédente
 *    bouclait sans fin sur un ZIP64 mal formé (CVE-2026-45820, corrigée en 0.8.3) ;
 *  - `yauzl` 2.10.0, présent par `@copilotkit/runtime` : asynchrone, par flux et par rappels, pour
 *    ne lire que quelques entrées d'une archive déjà en mémoire.
 *
 * CE QUI EST REFUSÉ, et pourquoi :
 *  - une archive sur plusieurs disques, un répertoire central hors du fichier, une entrée dont les
 *    données débordent sur le répertoire, un nom en double (deux `word/document.xml` : lequel lit
 *    Word ?), un nom local qui n'est pas celui du répertoire : « malformed » ;
 *  - plus de `maxEntries` entrées : « too-large », avant toute lecture ;
 *  - une entrée chiffrée (bits 0 et 6 des drapeaux), une méthode autre que « stockée » (0) ou
 *    « deflate » (8) : « encrypted » ou « malformed », à la lecture de cette entrée seulement ;
 *  - une entrée qui, décompressée, dépasse `maxEntryBytes`, ou qui ferait passer le total lu de
 *    l'archive au-delà de `maxTotalBytes` : « too-large ». C'est la bombe ZIP, refusée par zlib à la
 *    borne, même quand l'en-tête annonce une petite taille ;
 *  - une entrée dont la taille ou la somme de contrôle (CRC-32) n'est pas celle annoncée :
 *    « malformed ».
 *
 * Seules les entrées demandées par leur nom sont lues : le reste de l'archive (images, macros
 * `vbaProject.bin`, objets OLE, polices) n'est jamais décompressé.
 */

import { crc32, inflateRawSync } from "node:zlib";

/** Les bornes d'une archive. */
export type ZipLimits = {
  /** Entrées du répertoire central au plus. */
  maxEntries: number;
  /** Octets décompressés d'une entrée au plus. */
  maxEntryBytes: number;
  /** Octets décompressés au plus, toutes entrées lues de cette archive. */
  maxTotalBytes: number;
};

export type ZipRefusalReason = "malformed" | "encrypted" | "too-large";

/** Le refus d'une archive, ou d'une de ses entrées, avec sa raison. */
export class ZipRefusal extends Error {
  constructor(readonly reason: ZipRefusalReason) {
    super(`Archive refusée : ${reason}.`);
    this.name = "ZipRefusal";
  }
}

type Entry = {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  nameBytes: Uint8Array;
};

export type ZipArchive = {
  /** Les noms des entrées, dans l'ordre du répertoire central. */
  readonly names: readonly string[];
  has(name: string): boolean;
  /**
   * Le contenu décompressé d'une entrée, ou `null` si l'archive n'en a pas de ce nom. Lève
   * {@link ZipRefusal} si l'entrée est chiffrée, mal formée ou trop grosse.
   */
  read(name: string): Uint8Array | null;
};

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;

/** Les quatre premiers octets d'une archive ZIP qui commence par une entrée : `PK\x03\x04`. */
export function hasZipSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

/**
 * La signature d'un fichier composite d'OLE : l'ancien format binaire de Word et d'Excel (`.doc`,
 * `.xls`), et l'enveloppe d'un document Office protégé par un mot de passe. Reconnue pour être
 * refusée avec une phrase qui le dit, jamais pour être lue.
 */
const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function hasCompoundFileSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= CFB_SIGNATURE.length &&
    CFB_SIGNATURE.every((byte, i) => bytes[i] === byte)
  );
}

const malformed = (): never => {
  throw new ZipRefusal("malformed");
};

/** Un entier de 64 bits, refusé s'il ne tient pas exactement dans un nombre JavaScript. */
function uint64(view: DataView, at: number): number {
  const value = view.getBigUint64(at, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) malformed();
  return Number(value);
}

/**
 * La fin du répertoire central : la DERNIÈRE signature dont le commentaire finit exactement le
 * fichier. Une signature plus haut, dans le commentaire d'une autre, ne compte pas.
 */
function findEnd(view: DataView): number {
  const last = view.byteLength - 22;
  const first = Math.max(0, last - MAX16);
  for (let at = last; at >= first; at--) {
    if (
      view.getUint32(at, true) === EOCD &&
      at + 22 + view.getUint16(at + 20, true) === view.byteLength
    ) {
      return at;
    }
  }
  return malformed();
}

type Directory = { count: number; offset: number; size: number; end: number };

function readDirectory(view: DataView): Directory {
  const end = findEnd(view);
  const disk = view.getUint16(end + 4, true);
  const directoryDisk = view.getUint16(end + 6, true);
  let onDisk = view.getUint16(end + 8, true);
  let count = view.getUint16(end + 10, true);
  let size = view.getUint32(end + 12, true);
  let offset = view.getUint32(end + 16, true);
  let directoryEnd = end;
  if (
    count === MAX16 ||
    onDisk === MAX16 ||
    size === MAX32 ||
    offset === MAX32
  ) {
    // ZIP64 : le localisateur juste avant la fin, puis la fin ZIP64 qu'il désigne.
    const locator = end - 20;
    if (locator < 0 || view.getUint32(locator, true) !== EOCD64_LOCATOR)
      malformed();
    const end64 = uint64(view, locator + 8);
    if (end64 + 56 > locator || view.getUint32(end64, true) !== EOCD64)
      malformed();
    if (
      view.getUint32(end64 + 16, true) !== 0 ||
      view.getUint32(end64 + 20, true) !== 0
    )
      malformed();
    onDisk = uint64(view, end64 + 24);
    count = uint64(view, end64 + 32);
    size = uint64(view, end64 + 40);
    offset = uint64(view, end64 + 48);
    directoryEnd = end64;
  } else if (disk !== 0 || directoryDisk !== 0) {
    malformed();
  }
  if (onDisk !== count) malformed();
  if (offset + size > directoryEnd) malformed();
  return { count, offset, size, end: offset + size };
}

/** Les champs ZIP64 d'une entrée (extra 0x0001), dans l'ordre où la norme les range. */
function zip64Fields(
  view: DataView,
  extraStart: number,
  extraEnd: number,
  wanted: { uncompressed: boolean; compressed: boolean; offset: boolean },
): { uncompressed?: number; compressed?: number; offset?: number } {
  for (let at = extraStart; at + 4 <= extraEnd; ) {
    const id = view.getUint16(at, true);
    const length = view.getUint16(at + 2, true);
    const body = at + 4;
    if (body + length > extraEnd) malformed();
    if (id === 0x0001) {
      const fields: {
        uncompressed?: number;
        compressed?: number;
        offset?: number;
      } = {};
      let cursor = body;
      const take = (): number => {
        if (cursor + 8 > body + length) malformed();
        const value = uint64(view, cursor);
        cursor += 8;
        return value;
      };
      if (wanted.uncompressed) fields.uncompressed = take();
      if (wanted.compressed) fields.compressed = take();
      if (wanted.offset) fields.offset = take();
      return fields;
    }
    at = body + length;
  }
  return malformed();
}

const utf8 = new TextDecoder("utf-8");

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Ouvre une archive : lit et vérifie son répertoire central, sans rien décompresser. Lève
 * {@link ZipRefusal}.
 */
export function openZip(bytes: Uint8Array, limits: ZipLimits): ZipArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let directory: Directory;
  try {
    directory = readDirectory(view);
  } catch (error) {
    if (error instanceof ZipRefusal) throw error;
    // Une lecture hors du fichier (`RangeError`) : un en-tête qui ment sur une position.
    throw new ZipRefusal("malformed");
  }
  if (directory.count > limits.maxEntries) throw new ZipRefusal("too-large");

  const entries = new Map<string, Entry>();
  const names: string[] = [];
  try {
    let at = directory.offset;
    for (let index = 0; index < directory.count; index++) {
      if (at + 46 > directory.end || view.getUint32(at, true) !== CENTRAL)
        malformed();
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const crc = view.getUint32(at + 16, true);
      let compressedSize = view.getUint32(at + 20, true);
      let uncompressedSize = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const commentLength = view.getUint16(at + 32, true);
      const startDisk = view.getUint16(at + 34, true);
      let localOffset = view.getUint32(at + 42, true);
      const nameStart = at + 46;
      const extraStart = nameStart + nameLength;
      const next = extraStart + extraLength + commentLength;
      if (next > directory.end) malformed();
      if (
        uncompressedSize === MAX32 ||
        compressedSize === MAX32 ||
        localOffset === MAX32
      ) {
        const wide = zip64Fields(view, extraStart, extraStart + extraLength, {
          uncompressed: uncompressedSize === MAX32,
          compressed: compressedSize === MAX32,
          offset: localOffset === MAX32,
        });
        uncompressedSize = wide.uncompressed ?? uncompressedSize;
        compressedSize = wide.compressed ?? compressedSize;
        localOffset = wide.offset ?? localOffset;
      } else if (startDisk !== 0) {
        malformed();
      }
      const nameBytes = bytes.subarray(nameStart, extraStart);
      // Les noms des parties d'un document sont en ASCII ; UTF-8 (bit 11) ou non, ils se lisent pareil.
      const name = utf8.decode(nameBytes);
      if (entries.has(name)) malformed();
      entries.set(name, {
        name,
        flags,
        method,
        crc,
        compressedSize,
        uncompressedSize,
        localOffset,
        nameBytes,
      });
      names.push(name);
      at = next;
    }
  } catch (error) {
    if (error instanceof ZipRefusal) throw error;
    throw new ZipRefusal("malformed");
  }

  let used = 0;
  const read = (name: string): Uint8Array | null => {
    const entry = entries.get(name);
    if (!entry) return null;
    // Bit 0 : chiffrée ; bit 6 : chiffrement « fort ». Ni l'un ni l'autre ne se lit sans clé.
    if ((entry.flags & 0x41) !== 0) throw new ZipRefusal("encrypted");
    if (entry.method !== 0 && entry.method !== 8) malformed();
    const room = Math.min(limits.maxEntryBytes, limits.maxTotalBytes - used);
    // L'annonce suffit à refuser ; elle ne suffit jamais à accepter (zlib tient la borne plus bas).
    if (entry.uncompressedSize > room) throw new ZipRefusal("too-large");
    let data: Uint8Array;
    try {
      const local = entry.localOffset;
      if (
        local + 30 > directory.offset ||
        view.getUint32(local, true) !== LOCAL
      )
        malformed();
      const localNameLength = view.getUint16(local + 26, true);
      const localExtraLength = view.getUint16(local + 28, true);
      const localName = bytes.subarray(
        local + 30,
        local + 30 + localNameLength,
      );
      if (!sameBytes(localName, entry.nameBytes)) malformed();
      const start = local + 30 + localNameLength + localExtraLength;
      const end = start + entry.compressedSize;
      // Les données d'une entrée sont avant le répertoire central, jamais dedans ni au-delà.
      if (end > directory.offset) malformed();
      data = bytes.subarray(start, end);
    } catch (error) {
      if (error instanceof ZipRefusal) throw error;
      throw new ZipRefusal("malformed");
    }
    let content: Uint8Array;
    if (entry.method === 0) {
      if (data.length > room) throw new ZipRefusal("too-large");
      content = data;
    } else {
      try {
        content = inflateRawSync(data, { maxOutputLength: room });
      } catch (error) {
        if ((error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE")
          throw new ZipRefusal("too-large");
        throw new ZipRefusal("malformed");
      }
    }
    if (content.length !== entry.uncompressedSize) malformed();
    if (crc32(content) >>> 0 !== entry.crc >>> 0) malformed();
    used += content.length;
    return content;
  };

  return {
    names,
    has: (name) => entries.has(name),
    read,
  };
}
