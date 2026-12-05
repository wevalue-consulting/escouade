// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le tirage au sort de l'évaluation, rejouable : l'ordre des passages et l'échantillon de la note à
 * l'aveugle viennent d'une graine écrite dans `serie.json` (spec 06, « Les passages » et « La note
 * humaine, à l'aveugle »). Une même graine redonne le même ordre et le même échantillon.
 *
 * mulberry32 : 32 bits d'état, assez pour mélanger soixante passages, et le même résultat sous Bun,
 * Node ou un navigateur. Ce n'est pas un hasard cryptographique, et il n'a pas à l'être : la graine
 * est publique.
 */

/** Un tirage dans [0, 1). */
export type Tirage = () => number;

export function generateur(graine: number): Tirage {
  let etat = graine >>> 0;
  return () => {
    etat = (etat + 0x6d2b79f5) >>> 0;
    let t = etat;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * La graine de l'échantillon à l'aveugle, tirée de celle de la série : un flux à part, pour que
 * l'ordre des passages ne décide pas de l'échantillon.
 */
export function graineAveugle(graine: number): number {
  return (graine ^ 0x9e3779b9) >>> 0;
}

/** Une graine neuve, quand la personne n'en donne pas. */
export function graineNeuve(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
}

/** Un mélange de Fisher et Yates, sans toucher au tableau donné. */
export function melanger<T>(elements: readonly T[], tirage: Tirage): T[] {
  const copie = [...elements];
  for (let i = copie.length - 1; i > 0; i -= 1) {
    const j = Math.floor(tirage() * (i + 1));
    const a = copie[i] as T;
    copie[i] = copie[j] as T;
    copie[j] = a;
  }
  return copie;
}

/** Un élément tiré au sort, ou rien dans une liste vide. */
export function tirer<T>(
  elements: readonly T[],
  tirage: Tirage,
): T | undefined {
  if (elements.length === 0) return undefined;
  return elements[Math.floor(tirage() * elements.length)];
}
