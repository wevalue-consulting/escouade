// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : le texte des documents Word et OpenDocument joints, lu une fois et gardé en
 * mémoire. Le même principe que pour les PDF (`pdf-attachments.ts`), et les mêmes raisons :
 *  - le document est lu à son arrivée, seul moment où la personne peut entendre pourquoi il est
 *    refusé ; chaque tour qui rejoue la conversation en a besoin à nouveau, et le relire lancerait
 *    un processus par document et par tour ;
 *  - pas de colonne en base : après un redémarrage, le premier tour relit le document ;
 *  - la clé est l'identifiant de la pièce jointe, sous sa forme canonique (`cacheKey`), et le cache
 *    ne sert qu'APRÈS le contrôle d'accès de `load` : il évite une lecture, jamais une vérification ;
 *  - borné en caractères (32 Mi, le budget d'un tour) et en nombre (1 024), les plus anciennement
 *    servis sortant les premiers.
 * Un cache à part de celui des PDF, avec ses propres bornes : au pire, 64 Mi caractères pour les
 * deux, 128 Mo en mémoire.
 */
import {
  extractOfficeText,
  type OfficeExtraction,
  type OfficeExtractor,
  type OfficeText,
} from "../documents/office-text";
import { cacheKey } from "./pdf-attachments";

/** Caractères gardés au plus : le budget d'un tour, `MAX_INLINED_BYTES_PER_RUN`. */
export const MAX_CACHED_OFFICE_CHARACTERS = 32 * 1024 * 1024;

/** Documents gardés au plus. */
export const MAX_CACHED_OFFICE_DOCUMENTS = 1024;

const cache = new Map<string, OfficeText>();
let cachedCharacters = 0;

export function rememberOfficeText(
  attachmentId: string,
  text: OfficeText,
): void {
  const key = cacheKey(attachmentId);
  const previous = cache.get(key);
  if (previous) {
    cache.delete(key);
    cachedCharacters -= previous.text.length;
  }
  cache.set(key, text);
  cachedCharacters += text.text.length;
  while (
    cache.size > MAX_CACHED_OFFICE_DOCUMENTS ||
    cachedCharacters > MAX_CACHED_OFFICE_CHARACTERS
  ) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cachedCharacters -= cache.get(oldest)?.text.length ?? 0;
    cache.delete(oldest);
  }
}

/** Le texte gardé pour cette pièce jointe, s'il l'est. À n'appeler qu'une fois la pièce chargée. */
export function cachedOfficeText(attachmentId: string): OfficeText | undefined {
  const known = cache.get(cacheKey(attachmentId));
  if (known) rememberOfficeText(attachmentId, known);
  return known;
}

/**
 * Le texte d'un document joint, lu à l'envoi (`attachments.ts`) ou relu par un tour
 * ({@link officeTextFor}) : le même chemin, dans la voie de la personne (`reader`).
 */
export async function readAttachedOffice(
  bytes: Uint8Array,
  extract: OfficeExtractor = extractOfficeText,
  reader?: string,
): Promise<OfficeExtraction> {
  return extract(bytes, reader === undefined ? {} : { reader });
}

/** Le texte d'un document déjà chargé (donc autorisé), du cache ou relu. */
export async function officeTextFor(
  attachmentId: string,
  bytes: Uint8Array,
  extract: OfficeExtractor = extractOfficeText,
  reader?: string,
): Promise<OfficeExtraction> {
  const known = cachedOfficeText(attachmentId);
  if (known) return { ok: true, value: known };
  const read = await readAttachedOffice(bytes, extract, reader);
  if (read.ok) rememberOfficeText(attachmentId, read.value);
  return read;
}

/** Pour les tests : vide le cache. */
export function forgetOfficeTexts(): void {
  cache.clear();
  cachedCharacters = 0;
}
