// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1546) : reconnaître, parmi les fichiers composites d'OLE, le document Office protégé
 * par un mot de passe.
 *
 * Un `.docx`, un `.xlsx` ou un `.pptx` chiffré par Office n'est plus une archive ZIP : Office range
 * le paquet chiffré dans un fichier composite (MS-CFB), sous deux flux de sa racine, `EncryptionInfo`
 * et `EncryptedPackage` (MS-OFFCRYPTO, 2.3.4). Il commence donc par la même signature qu'un ancien
 * `.doc`, `.xls` ou `.ppt` binaire (`hasCompoundFileSignature`). Sans ce qui suit, il était refusé
 * comme un ancien format, et la personne lisait « enregistrez-le en .docx » pour un `.docx`.
 *
 * CE QUI EST LU : l'en-tête (512 octets, des champs à des positions fixes), la table d'allocation
 * des secteurs (FAT, et les secteurs DIFAT qui la prolongent) et le répertoire, une entrée de 128
 * octets par flux ou stockage, dont on ne lit que le nom et le type. Rien n'est décompressé, rien
 * n'est déchiffré, aucun flux n'est ouvert : le contenu du document n'est jamais lu.
 *
 * POURQUOI DANS LE SERVEUR ET NON DANS L'ENFANT. Le refus d'un fichier composite se décide avant tout
 * processus (`createOfficeExtractor`, `attachments.ts`), comme sa signature. Ce qui suit ne fait que
 * des lectures d'entiers à des positions calculées, chacune vérifiée contre la taille du fichier, et
 * ses boucles sont bornées par le nombre de secteurs du fichier (16 384 au plus pour 8 Mo en
 * secteurs de 512 octets) : un fichier hostile ne peut ni faire allouer plus d'un octet par secteur,
 * ni faire tourner plus longtemps qu'un passage sur ses secteurs, ni faire lever une erreur. Un
 * répertoire illisible (champ hors bornes, chaîne qui boucle ou sort du fichier) rend `false` : le
 * fichier reste refusé comme un ancien format, ce qu'il était avant.
 */

/** Les deux flux qu'Office écrit à la racine d'un document chiffré (MS-OFFCRYPTO, 2.3.4.1). */
const ENCRYPTED_PACKAGE = "EncryptedPackage";
const ENCRYPTION_INFO = "EncryptionInfo";

const HEADER_BYTES = 512;
/** Le nombre d'entrées DIFAT rangées dans l'en-tête lui-même. */
const HEADER_DIFAT = 109;
const DIRECTORY_ENTRY_BYTES = 128;
/** Les marques de fin de chaîne et de secteur libre (MS-CFB, 2.1) : au-delà, rien n'est un secteur. */
const MAX_REGULAR_SECTOR = 0xfffffffa;
const STREAM = 2;

/**
 * Le fichier composite d'un document Office chiffré : ses flux `EncryptionInfo` et
 * `EncryptedPackage` sont dans son répertoire. Ne lève jamais ; `false` pour tout autre fichier,
 * composite ou non, et pour un répertoire qu'on ne peut pas suivre jusqu'au bout.
 */
export function isEncryptedOfficeCompound(bytes: Uint8Array): boolean {
  if (bytes.byteLength < HEADER_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // L'ordre des octets (0xFFFE, petit-boutiste) et la taille des secteurs : 512 (version 3) ou
  // 4 096 (version 4), rien d'autre.
  if (view.getUint16(0x1c, true) !== 0xfffe) return false;
  const shift = view.getUint16(0x1e, true);
  if (shift !== 9 && shift !== 12) return false;
  const sectorBytes = 1 << shift;
  const perSector = sectorBytes / 4;
  // Les secteurs entiers du fichier, après l'en-tête (qui occupe le premier secteur).
  const sectors = Math.floor(bytes.byteLength / sectorBytes) - 1;
  if (sectors < 1) return false;
  const at = (sector: number): number => (sector + 1) * sectorBytes;
  const inFile = (sector: number): boolean =>
    sector >= 0 && sector < sectors && sector <= MAX_REGULAR_SECTOR;

  // Les secteurs de la FAT : les 109 de l'en-tête, puis la chaîne des secteurs DIFAT.
  const fatCount = view.getUint32(0x2c, true);
  if (fatCount < 1 || fatCount > sectors) return false;
  const fat: number[] = [];
  for (let i = 0; i < HEADER_DIFAT && fat.length < fatCount; i++) {
    const sector = view.getUint32(0x4c + i * 4, true);
    if (!inFile(sector)) return false;
    fat.push(sector);
  }
  let difat = view.getUint32(0x44, true);
  const seen = new Uint8Array(sectors);
  while (fat.length < fatCount) {
    if (!inFile(difat) || seen[difat]) return false;
    seen[difat] = 1;
    for (let i = 0; i < perSector - 1 && fat.length < fatCount; i++) {
      const sector = view.getUint32(at(difat) + i * 4, true);
      if (!inFile(sector)) return false;
      fat.push(sector);
    }
    difat = view.getUint32(at(difat) + (perSector - 1) * 4, true);
  }

  /** Le secteur qui suit `sector` dans sa chaîne, ou -1 en fin de chaîne ou hors du fichier. */
  const next = (sector: number): number => {
    const fatSector = fat[Math.floor(sector / perSector)];
    if (fatSector === undefined) return -1;
    const following = view.getUint32(
      at(fatSector) + (sector % perSector) * 4,
      true,
    );
    return inFile(following) ? following : -1;
  };

  // Le répertoire, secteur par secteur, chaque secteur une fois au plus.
  seen.fill(0);
  let found = 0;
  for (
    let sector = view.getUint32(0x30, true);
    sector !== -1;
    sector = next(sector)
  ) {
    if (!inFile(sector) || seen[sector]) return false;
    seen[sector] = 1;
    for (
      let entry = at(sector);
      entry < at(sector) + sectorBytes;
      entry += DIRECTORY_ENTRY_BYTES
    ) {
      if (view.getUint8(entry + 0x42) !== STREAM) continue;
      const name = entryName(view, entry);
      if (name === ENCRYPTED_PACKAGE) found |= 1;
      else if (name === ENCRYPTION_INFO) found |= 2;
    }
    if (found === 3) return true;
  }
  return false;
}

/**
 * La raison du refus d'un fichier composite, pour tous ceux qui le refusent sur sa signature : un
 * document Office chiffré est protégé par un mot de passe (`encrypted`), tout autre est un ancien
 * format binaire (`legacy`).
 */
export function compoundFileRefusal(bytes: Uint8Array): "encrypted" | "legacy" {
  return isEncryptedOfficeCompound(bytes) ? "encrypted" : "legacy";
}

/** Le nom d'une entrée du répertoire, en UTF-16 petit-boutiste, ou "" si sa longueur est fausse. */
function entryName(view: DataView, entry: number): string {
  // La longueur en octets, zéro final compris : 64 au plus, paire.
  const length = view.getUint16(entry + 0x40, true);
  if (length < 2 || length > 64 || length % 2 !== 0) return "";
  let name = "";
  for (let i = 0; i < length / 2 - 1; i++)
    name += String.fromCharCode(view.getUint16(entry + i * 2, true));
  return name;
}
