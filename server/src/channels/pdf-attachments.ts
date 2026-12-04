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

export function rememberPdfText(attachmentId: string, text: PdfText): void {
  const previous = cache.get(attachmentId);
  if (previous) {
    cache.delete(attachmentId);
    cachedCharacters -= previous.text.length;
  }
  cache.set(attachmentId, text);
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
  const known = cache.get(attachmentId);
  if (known) rememberPdfText(attachmentId, known);
  return known;
}

/**
 * Le texte d'un PDF déjà chargé (donc déjà autorisé), du cache ou relu. `reader` : la voie de la
 * personne dont le tour relit le PDF (voir `PDF_LIMITS` dans `documents/pdf-text.ts`).
 */
export async function pdfTextFor(
  attachmentId: string,
  bytes: Uint8Array,
  extract: PdfExtractor = extractPdfText,
  reader?: string,
): Promise<PdfExtraction> {
  const known = cachedPdfText(attachmentId);
  if (known) return { ok: true, value: known };
  const read = await extract(bytes, reader === undefined ? {} : { reader });
  if (read.ok) rememberPdfText(attachmentId, read.value);
  return read;
}

/** Pour les tests : vide le cache. */
export function forgetPdfTexts(): void {
  cache.clear();
  cachedCharacters = 0;
}
