// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { CompetenceApprise } from "./store";

/**
 * La livraison par personne : les compétences apprises d'une personne s'ajoutent, dans SES runs
 * seulement, à celles que le collègue IA tient de ses accords. Elles n'ajoutent aucune capacité :
 * une compétence ne peut demander que des outils déjà accordés au collègue, et une compétence apprise
 * n'en déclare aucun.
 *
 * Celles du collègue passent d'abord : à commande égale, c'est la sienne qui répond. Une compétence
 * partagée n'est plus apprise par la personne (elle appartient à l'instance) et arrive par les
 * accords, une seule fois.
 */
export function fusionnerCompetences<
  T extends { slug: string },
  P extends T = T,
>(duCollegue: readonly T[], apprises: readonly P[]): T[] {
  const commandes = new Set(duCollegue.map((competence) => competence.slug));
  return [
    ...duCollegue,
    ...apprises.filter((competence) => !commandes.has(competence.slug)),
  ];
}

export type { CompetenceApprise };
