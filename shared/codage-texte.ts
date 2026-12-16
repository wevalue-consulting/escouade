// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1618) : le codage d'un fichier texte joint, décidé comme au serveur.
 *
 * Le serveur accepte un texte joint en UTF-8, ou en Windows-1252 (« ANSI ») s'il n'en est pas
 * (#742), et le tour le décode par la règle des connecteurs de fichiers (`decodeTextFile` de
 * `server/src/plugins/text-lines.ts`, #654) : de l'UTF-8 si le premier caractère hors ASCII en est,
 * du Windows-1252 sinon. Un export de Transcripts passé par Word ou un ancien Bloc-notes arrive ainsi
 * en Windows-1252. Le navigateur, qui relit la pièce (**Relire**), et la route, qui dit au navigateur
 * si une pièce est un export de Transcripts (`debutEstExportTranscripts`), décodaient en UTF-8
 * strict : l'export était lu par le collègue IA, mais ni proposé ni relu. Ils suivent maintenant
 * cette règle-ci, la même que celle du serveur.
 *
 * Le décodage UTF-8 reste strict : un octet invalide plus loin lève une erreur, que chaque appelant
 * traite comme « pas lisible ». Le serveur ne range pas un tel fichier (`sniffMimeType`). La marque
 * d'ordre des octets UTF-8 est retirée, comme au serveur.
 */

/** Le premier octet hors ASCII, ou -1. */
function premierHorsAscii(octets: Uint8Array): number {
  for (let i = 0; i < octets.length; i++)
    if ((octets[i] ?? 0) >= 0x80) return i;
  return -1;
}

/** La longueur d'un caractère UTF-8 d'après son premier octet ; 1 s'il n'en commence aucun. */
function longueurUtf8(premier: number): number {
  if (premier >= 0xc2 && premier <= 0xdf) return 2;
  if (premier >= 0xe0 && premier <= 0xef) return 3;
  if (premier >= 0xf0 && premier <= 0xf4) return 4;
  return 1;
}

function estUtf8(octets: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(octets);
    return true;
  } catch {
    return false;
  }
}

/**
 * Escouade (#1685) : un texte en UTF-16 qui commence par sa marque d'ordre des octets (`FF FE` en
 * petit-boutiste, `FE FF` en gros-boutiste), comme l'enregistrent le « Unicode » du Bloc-notes de
 * Windows ou le « Texte Unicode » d'Excel. La marque rend le codage certain : rien n'est deviné.
 * Sans elle, un fichier n'est jamais lu en UTF-16. Le serveur suit la même règle
 * (`TextFileDecoder` de `server/src/plugins/text-lines.ts`).
 */
export function codageUtf16(
  octets: Uint8Array,
): "utf-16le" | "utf-16be" | null {
  if (octets[0] === 0xff && octets[1] === 0xfe) return "utf-16le";
  if (octets[0] === 0xfe && octets[1] === 0xff) return "utf-16be";
  return null;
}

/** Les codages dans lesquels un texte joint se lit. */
export type CodageDuTexte = "utf-8" | "windows-1252" | "utf-16le" | "utf-16be";

/**
 * Le codage d'un texte : l'UTF-16 de sa marque d'ordre ({@link codageUtf16}), sinon `windows-1252`
 * si son premier caractère hors ASCII n'est pas de l'UTF-8, `utf-8` sinon. `entier` dit si `octets`
 * est le fichier entier : un caractère coupé à la fin d'un début de fichier ne décide de rien, et le
 * texte se lit alors en UTF-8.
 */
export function codageDuTexte(
  octets: Uint8Array,
  entier = true,
): CodageDuTexte {
  const utf16 = codageUtf16(octets);
  if (utf16) return utf16;
  const debut = premierHorsAscii(octets);
  if (debut === -1) return "utf-8";
  const fin = debut + longueurUtf8(octets[debut] ?? 0);
  if (fin > octets.length && !entier) return "utf-8";
  return estUtf8(octets.subarray(debut, fin)) ? "utf-8" : "windows-1252";
}

/**
 * Le texte d'un fichier joint, décodé par {@link codageDuTexte}, marque d'ordre retirée. Lève une
 * erreur pour un fichier qui commence en UTF-8 et ne l'est plus plus loin, ou un UTF-16 invalide. `entier` à `false` pour un début de fichier : un
 * caractère UTF-8 coupé à la fin est mis de côté.
 */
export function decoderTexte(octets: Uint8Array, entier = true): string {
  const codage = codageDuTexte(octets, entier);
  // Seul le Windows-1252 donne un caractère à chaque octet : l'UTF-8 et l'UTF-16 invalides lèvent.
  return new TextDecoder(codage, { fatal: codage !== "windows-1252" }).decode(
    octets,
    {
      stream: !entier,
    },
  );
}
