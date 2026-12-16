// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le délai qu'un service annonce avec un refus pour cause de débit (429), dans l'en-tête
 * `Retry-After`. Écrit pour les données ouvertes, repris par Microsoft 365 (#1726).
 *
 * Deux formes valent (RFC 9110, section 10.2.3) : un nombre entier de secondes, ou une date HTTP
 * (`Wed, 16 Dec 2026 10:00:00 GMT`). Le délai rendu est un nombre de secondes, borné à une heure :
 * rien du texte de l'en-tête ne passe au modèle. Une autre valeur (`-5`, `1.5`, `abc`, une date sans
 * nom de jour ni de mois) ne se lit pas, et l'appelant dit d'attendre sans délai précis. Avant
 * #1726, `-5` se lisait comme l'an -5, donc « attendre 0 s ».
 */

/** Le plus long délai rendu, en secondes. */
export const DELAI_ANNONCE_MAX_S = 3_600;

/** Le délai annoncé par un 429, en secondes, s'il se lit. */
export function delaiAnnonce(response: Response): number | undefined {
  const valeur = response.headers.get("retry-after")?.trim();
  if (!valeur) return undefined;
  if (/^\d+$/.test(valeur))
    return Math.min(Number(valeur), DELAI_ANNONCE_MAX_S);
  // Une date HTTP nomme toujours son jour et son mois : sans lettre, ce n'en est pas une.
  if (!/[A-Za-z]/.test(valeur)) return undefined;
  const date = Date.parse(valeur);
  if (Number.isNaN(date)) return undefined;
  return Math.min(
    Math.max(Math.ceil((date - Date.now()) / 1_000), 0),
    DELAI_ANNONCE_MAX_S,
  );
}

/**
 * Ce qu'un refus pour cause de débit (429) dit au collègue IA après son statut : combien attendre
 * ({@link delaiAnnonce}), et que rien n'a été réessayé. Sans délai lisible, environ une minute, comme
 * pour les données ouvertes. Une seule phrase pour Microsoft 365 (#1726), Docs et Fichiers (#1731).
 * Elle ne contient aucun mot qui la ferait rejouer par les relances des lectures (`transientAnswer`).
 */
export function attendreAvantDeReessayer(response: Response): string {
  const secondes = delaiAnnonce(response);
  return secondes === undefined
    ? "Wait about a minute before trying again; nothing was retried."
    : `Wait ${secondes} s before trying again; nothing was retried.`;
}
