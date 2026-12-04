// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AlertePartage } from "../db/schema/apprentissage";

/**
 * La relecture d'un texte avant son partage : locale, sans appel au modèle.
 *
 * Elle relève ce qui ressemble à une donnée de mission. Elle ne bloque rien : ses alertes sont
 * montrées à la personne avant qu'elle envoie sa demande, puis à l'admin avant qu'il valide.
 * C'est la validation de l'admin qui garde le partage, pas cette liste.
 */

export type PersonneConnue = { nom?: string | null; email?: string | null };

const MOTIFS: { genre: string; motif: RegExp }[] = [
  { genre: "courriel", motif: /[\p{L}0-9._%+-]+@[\p{L}0-9.-]+\.[a-z]{2,}/giu },
  { genre: "adresse web", motif: /\b(?:https?:\/\/|www\.)[^\s)>\]]+/gi },
  {
    genre: "IBAN",
    motif: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g,
  },
  {
    genre: "téléphone",
    motif: /(?:\+33[ .-]?|\b0)[1-9](?:[ .-]?\d{2}){4}\b/g,
  },
  {
    genre: "SIREN ou SIRET",
    motif: /\b\d{3}[ ]?\d{3}[ ]?\d{3}(?:[ ]?\d{5})?\b/g,
  },
  {
    genre: "montant",
    motif:
      /(?:\b\d[\d   .,]*\s?(?:k€|M€|€|euros?|EUR|\$|k\$)|(?:€|\$)\s?\d[\d   .,]*)/gi,
  },
  {
    genre: "date",
    motif:
      /\b(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}(?:er)?\s+(?:janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre)(?:\s+\d{4})?)\b/gi,
  },
  { genre: "nombre", motif: /\b\d{5,}\b/g },
];

function echapper(texte: string): string {
  return texte.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function chercherTerme(texte: string, terme: string): string | null {
  const motif = new RegExp(
    `(?<![\\p{L}\\p{N}])${echapper(terme)}(?![\\p{L}\\p{N}])`,
    "iu",
  );
  return texte.match(motif)?.[0] ?? null;
}

/**
 * Les alertes d'un texte. Chacune dit son genre et l'extrait trouvé, une fois par extrait.
 * `personnes` : les personnes de l'instance (noms et courriels) ; `termes` : les termes sensibles
 * de l'instance (`APPRENTISSAGE_TERMES_SENSIBLES`).
 */
export function relire(
  texte: string,
  personnes: readonly PersonneConnue[] = [],
  termes: readonly string[] = [],
): AlertePartage[] {
  const alertes: AlertePartage[] = [];
  const vus = new Set<string>();
  const noter = (genre: string, extrait: string) => {
    const propre = extrait.trim();
    const cle = `${genre}\u0000${propre.toLowerCase()}`;
    if (!propre || vus.has(cle)) return;
    vus.add(cle);
    alertes.push({ genre, extrait: propre.slice(0, 80) });
  };

  for (const { genre, motif } of MOTIFS) {
    for (const trouve of texte.matchAll(motif)) noter(genre, trouve[0]);
  }
  for (const personne of personnes) {
    for (const valeur of [personne.nom, personne.email]) {
      if (!valeur || valeur.trim().length < 3) continue;
      const trouve = chercherTerme(texte, valeur.trim());
      if (trouve) noter("personne de l'instance", trouve);
    }
    // Le nom de famille seul, quand le nom complet a au moins deux mots.
    const morceaux = personne.nom?.trim().split(/\s+/) ?? [];
    const famille = morceaux.length >= 2 ? morceaux.at(-1) : undefined;
    if (famille && famille.length >= 3) {
      const trouve = chercherTerme(texte, famille);
      if (trouve) noter("personne de l'instance", trouve);
    }
  }
  for (const terme of termes) {
    const trouve = chercherTerme(texte, terme);
    if (trouve) noter("terme sensible", trouve);
  }
  return alertes;
}
