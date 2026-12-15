// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le texte des PDF joints, lu une fois et gardé en mémoire.
 *
 * Un PDF est lu à son arrivée (`POST /api/channels/:id/attachments`), parce que c'est le seul moment
 * où la personne peut entendre pourquoi il est refusé. Ensuite, chaque tour qui rejoue la
 * conversation en a besoin à nouveau. Le relire à chaque tour lancerait un processus par PDF et par
 * tour ; garder son texte ici l'évite.
 *
 * PAS DE COLONNE EN BASE, à dessein : une colonne demanderait une migration, et le texte se
 * retrouve en quelques dizaines de millisecondes à partir des octets, qui eux sont en base. Après un
 * redémarrage, ou sur une autre instance, le premier tour relit le PDF et remplit ce cache.
 *
 * LA CLÉ EST L'IDENTIFIANT DE LA PIÈCE JOINTE, ET ELLE NE DISPENSE D'AUCUN CONTRÔLE. Le cache ne
 * sert qu'APRÈS que `load` a rendu les octets, c'est-à-dire après le contrôle d'accès de
 * `loadAttachmentForTurn` : il évite la lecture du PDF, jamais la vérification de qui le demande.
 * Une pièce jointe ne change pas d'octets sous le même identifiant, donc son texte non plus.
 *
 * BORNÉ EN CARACTÈRES, ET ASSEZ GRAND POUR UN TOUR. Les plus anciennement servis sortent les
 * premiers. Une borne en nombre de PDF (il y en avait une, 64) se vide entière à chaque tour d'une
 * conversation qui en compte un de plus : un tour qui relit ses PDF dans l'ordre chasse à chaque
 * lecture celui qu'il lira juste après, et chaque tour relance alors un processus par PDF. Or un
 * tour ne sert jamais plus de texte de PDF que son budget (`MAX_INLINED_BYTES_PER_RUN`, 32 Mio),
 * puisque chaque partie PDF en coûte au moins le plafond de caractères (`inlineCharge`) : avec la
 * même borne en caractères, tous les PDF d'un tour tiennent ici. En mémoire, 32 millions de
 * caractères font 32 Mo pour un texte en Latin-1 (le français), 64 Mo au pire.
 *
 * Et 1 024 PDF au plus, pour que des milliers de textes minuscules ne fassent pas grossir la table
 * elle-même ; un tour en sert au plus 32 Mio / 120 000 caractères, soit 279.
 */
import type { PdfOcr } from "../documents/pdf-ocr";
import {
  extractPdfText,
  type PdfExtraction,
  type PdfExtractor,
  type PdfText,
} from "../documents/pdf-text";

/** Caractères gardés au plus : le budget d'un tour, `MAX_INLINED_BYTES_PER_RUN`. */
export const MAX_CACHED_CHARACTERS = 32 * 1024 * 1024;

/** PDF gardés au plus. */
export const MAX_CACHED_PDFS = 1024;

const cache = new Map<string, PdfText>();
let cachedCharacters = 0;

/**
 * La clé d'une pièce jointe dans le cache : son identifiant sous sa forme canonique. La colonne est
 * un `uuid`, et Postgres lit la même ligne pour `A0EEBC99-…`, `a0eebc99…` sans tirets ou entre
 * accolades ; l'identifiant vient de l'adresse écrite dans le message, donc de n'importe laquelle
 * de ces graphies. Sans forme canonique, chacune manquerait le cache et forcerait une relecture, de
 * quoi en chasser les textes des autres. Ce qui n'est pas un uuid reste tel quel : il ne se charge pas.
 * Escouade (#571) : exportée pour le cache des documents de bureau (`office-attachments.ts`).
 */
export function cacheKey(attachmentId: string): string {
  const hex = attachmentId.toLowerCase().replace(/[{}-]/g, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) return attachmentId;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function rememberPdfText(attachmentId: string, text: PdfText): void {
  const key = cacheKey(attachmentId);
  const previous = cache.get(key);
  if (previous) {
    cache.delete(key);
    cachedCharacters -= previous.text.length;
  }
  cache.set(key, text);
  cachedCharacters += text.text.length;
  while (
    cache.size > MAX_CACHED_PDFS ||
    cachedCharacters > MAX_CACHED_CHARACTERS
  ) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cachedCharacters -= cache.get(oldest)?.text.length ?? 0;
    cache.delete(oldest);
  }
}

/**
 * Le texte gardé pour cette pièce jointe, s'il l'est, sans rien relire. À n'appeler qu'une fois la
 * pièce jointe chargée, donc autorisée.
 */
export function cachedPdfText(attachmentId: string): PdfText | undefined {
  const known = cache.get(cacheKey(attachmentId));
  if (known) rememberPdfText(attachmentId, known);
  return known;
}

/**
 * Escouade (#108) : l'OCR des PDF scannés, posé au démarrage quand les variables `OCR_*` le sont
 * (`index.ts`). Absent, par défaut : un PDF scanné est refusé comme avant.
 */
let pdfOcr: PdfOcr | undefined;

/** Pose l'OCR des PDF scannés. Rend de quoi le retirer, pour un test. */
export function installPdfOcr(ocr: PdfOcr): () => void {
  const previous = pdfOcr;
  pdfOcr = ocr;
  return () => {
    if (pdfOcr === ocr) pdfOcr = previous;
  };
}

/**
 * Le texte d'un PDF joint, lu sur place (#40), ou par OCR (#108) s'il est scanné et que l'OCR est
 * posé. SEUL LE CAS « SCANNÉ » AVEC UN NOMBRE DE PAGES VA À L'OCR, et la lecture sur place ne le
 * donne que si elle a lu chaque page, sans erreur (300 au plus). Un PDF qui a du texte, même une
 * page, est lu sur place et ne sort jamais ; un PDF plus long, ou dont une page ne se lit pas, ne
 * part pas non plus ; un PDF chiffré, protégé, endommagé ou trop gros est refusé sans appel. La
 * lecture sur place passe d'abord, dans tous les cas : c'est elle, isolée, qui dit ce qu'est le PDF.
 *
 * L'OCR coupé, un PDF scanné garde le refus de #40 (`scanned`), mot pour mot. L'OCR posé, un PDF
 * scanné qui ne part pas reçoit `ocr-not-sent`, dont la phrase dit pourquoi : celle de #40 dirait à
 * tort que l'OCR n'existe pas ici.
 *
 * Le même chemin à l'envoi (`attachments.ts`) et à la relecture d'un tour ({@link pdfTextFor}).
 */
export async function readAttachedPdf(
  bytes: Uint8Array,
  extract: PdfExtractor = extractPdfText,
  reader?: string,
): Promise<PdfExtraction> {
  const read = await extract(bytes, reader === undefined ? {} : { reader });
  if (read.ok || read.reason !== "scanned" || pdfOcr === undefined) return read;
  if (read.pages === undefined) return { ok: false, reason: "ocr-not-sent" };
  return pdfOcr(bytes, read.pages, reader);
}

/**
 * Le texte d'un PDF déjà chargé (donc déjà autorisé), du cache ou relu. `reader` : la voie de la
 * personne dont le tour relit le PDF (voir `PDF_LIMITS` dans `documents/pdf-text.ts`).
 *
 * Escouade (#108) : un PDF scanné lu par OCR à son envoi est gardé ici comme les autres. Le cache est
 * en mémoire : après un redémarrage, le premier tour qui le relit le renvoie à l'OCR (une colonne en
 * base demanderait une migration, voir l'en-tête).
 */
export async function pdfTextFor(
  attachmentId: string,
  bytes: Uint8Array,
  extract: PdfExtractor = extractPdfText,
  reader?: string,
): Promise<PdfExtraction> {
  const known = cachedPdfText(attachmentId);
  if (known) return { ok: true, value: known };
  const read = await readAttachedPdf(bytes, extract, reader);
  if (read.ok) rememberPdfText(attachmentId, read.value);
  return read;
}

/** Pour les tests : vide le cache. */
export function forgetPdfTexts(): void {
  cache.clear();
  cachedCharacters = 0;
}
