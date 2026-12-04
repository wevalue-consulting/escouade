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
 * Borné : 64 PDF au plus, les plus anciennement servis sortent les premiers. Au pire 64 x 120 000
 * caractères, environ 15 Mo.
 */
import {
  extractPdfText,
  type PdfExtraction,
  type PdfExtractor,
  type PdfText,
} from "../documents/pdf-text";

const MAX_CACHED_PDFS = 64;

const cache = new Map<string, PdfText>();

export function rememberPdfText(attachmentId: string, text: PdfText): void {
  cache.delete(attachmentId);
  cache.set(attachmentId, text);
  while (cache.size > MAX_CACHED_PDFS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Le texte d'un PDF déjà chargé (donc déjà autorisé), du cache ou relu. */
export async function pdfTextFor(
  attachmentId: string,
  bytes: Uint8Array,
  extract: PdfExtractor = extractPdfText,
): Promise<PdfExtraction> {
  const known = cache.get(attachmentId);
  if (known) {
    rememberPdfText(attachmentId, known);
    return { ok: true, value: known };
  }
  const read = await extract(bytes);
  if (read.ok) rememberPdfText(attachmentId, read.value);
  return read;
}

/** Pour les tests : vide le cache. */
export function forgetPdfTexts(): void {
  cache.clear();
}
