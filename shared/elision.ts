// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#557) : « de » et « que » devant un nom variable, élidés comme le français l'écrit :
 * « d'Anne », « d'Outlook », « d'Élodie », mais « de Marc ». Une seule règle pour les écrans, les
 * textes du serveur et le nom du produit (#193), qui en avaient chacun leur copie.
 *
 * - Une voyelle élide, accentuée ou non, en majuscule ou non, « æ » et « œ » compris.
 * - Un « y » élide devant une consonne (« d'Yves »), pas devant une voyelle, où il se prononce comme
 *   une consonne (« de Yahoo »).
 * - Jamais devant un « h » : muet ou aspiré, on ne le sait pas d'un nom propre, et « de Hugo » reste
 *   lisible.
 * - Un nom entre guillemets se lit comme le nom seul : « d'« Anne » ». Le texte garde ses guillemets
 *   et ses accents tels qu'ils ont été donnés.
 * - Un nom vide laisse le mot seul.
 *
 * Côté français seulement : le texte anglais ne passe pas par ici.
 */

/** Ce qui peut précéder le nom sans se prononcer : des espaces et des guillemets ouvrants. */
const OUVERTURE = /^[\s"'«‘“„]+/u;

/** Le début d'un nom devant lequel on élide, une fois ses accents retirés. */
const ELIDE = /^(?:[aeiouæœ]|y[^aeiouyæœ])/iu;

function prendElision(nom: string): boolean {
  const debut = nom
    .replace(OUVERTURE, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  return ELIDE.test(debut);
}

/** « de » ou « que » devant `nom` : « d'Anne », « qu'Anne », « de Marc », « que Marc ». */
export function elide(mot: "de" | "que", nom: string): string {
  const texte = nom.trim();
  if (!texte) return mot;
  return prendElision(texte)
    ? `${mot.slice(0, -1)}'${texte}`
    : `${mot} ${texte}`;
}

/** « d'Anne », « de Marc ». */
export function de(nom: string): string {
  return elide("de", nom);
}
