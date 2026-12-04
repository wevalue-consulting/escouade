// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createHash } from "node:crypto";

/**
 * Comparer des titres et fabriquer des commandes, sans dépendre du modèle.
 *
 * L'empreinte sert au filtre des refus et des doublons, côté serveur : dire au modèle « ne
 * propose pas ce qui a été refusé » ne suffit pas, il peut reproposer la même chose sous un autre
 * tour. Deux titres qui ne diffèrent que par la casse, les accents, la ponctuation, l'ordre des mots
 * ou des mots vides ont la même empreinte.
 */

/** La forme d'une commande : celle que `plugins/route-groups/skills.ts` impose à un slug. */
export const FORME_COMMANDE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

const MOTS_VIDES = new Set([
  "a",
  "au",
  "aux",
  "avec",
  "ce",
  "ces",
  "d",
  "dans",
  "de",
  "des",
  "du",
  "en",
  "et",
  "l",
  "la",
  "le",
  "les",
  "pour",
  "par",
  "sur",
  "un",
  "une",
  "the",
  "of",
  "and",
  "to",
  "for",
]);

/** Minuscules, sans accents ni ponctuation, espaces réduits. */
export function normaliser(texte: string): string {
  return texte
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function motsSignificatifs(texte: string): string[] {
  return normaliser(texte)
    .split(" ")
    .filter((mot) => mot && !MOTS_VIDES.has(mot));
}

/** L'empreinte d'un titre : les mots significatifs, sans doublon, triés, puis hachés. */
export function empreinte(titre: string): string {
  const mots = [...new Set(motsSignificatifs(titre))].sort();
  return createHash("sha256").update(mots.join(" ")).digest("hex").slice(0, 32);
}

/** Une commande valide tirée d'un texte, ou null si le texte n'en donne aucune. */
export function commandeDepuis(texte: string): string | null {
  const mots = motsSignificatifs(texte);
  let commande = "";
  for (const mot of mots) {
    const suivante = commande ? `${commande}-${mot}` : mot;
    if (suivante.length > 40) break;
    commande = suivante;
  }
  if (!commande && mots[0]) commande = mots[0].slice(0, 40);
  commande = commande.replace(/^-+|-+$/g, "");
  return FORME_COMMANDE.test(commande) ? commande : null;
}

/**
 * La première commande libre : `base`, puis `base-2`, `base-3`… La commande est unique dans toute
 * l'instance (`skills_slug_key`), et une compétence apprise ne prend jamais celle d'une autre.
 */
export function commandesCandidates(base: string, combien = 20): string[] {
  const candidates = [base];
  for (let rang = 2; candidates.length < combien; rang++) {
    const suffixe = `-${rang}`;
    candidates.push(
      `${base.slice(0, 40 - suffixe.length).replace(/-+$/, "")}${suffixe}`,
    );
  }
  return candidates.filter((candidate) => FORME_COMMANDE.test(candidate));
}
