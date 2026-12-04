// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { eq } from "drizzle-orm";
import type { AuditInitiator } from "../audit";
import type { Database } from "../db/client";
import { agents } from "../db/schema/core";
import type { ApprentissageStore, CompetenceApprise } from "./store";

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

/**
 * Un run de la personne : celui qu'elle lance elle-même, depuis le navigateur (pas d'initiateur), une
 * tâche, une messagerie, la reprise après une validation ou le premier tour d'un groupe (initiateur
 * `person`). Jamais un relais (`handoff`), une tâche programmée, un rappel ou un point de suivi
 * (`routine`), un objectif (`responsibility`), la mémoire (`memory`) ni un run du serveur
 * (`deployment`). Jamais un sous-agent non plus : il porte l'initiateur du run qui l'a lancé, mais
 * c'est un run du serveur, que la personne ne voit pas.
 *
 * LE SEUL ENDROIT QUI EN DÉCIDE. `agents/agent-resolver.ts` le demande pour chaque construction de
 * collègues IA, quelle que soit la surface.
 */
export function estUnRunDeLaPersonne(contexte?: {
  initiator?: AuditInitiator | null;
  subagent?: boolean;
}): boolean {
  if (contexte?.subagent) return false;
  const initiator = contexte?.initiator;
  return !initiator || initiator.kind === "person";
}

/** Ce que le menu `/` montre d'une compétence apprise : sa commande, son nom et son résumé. */
export type CompetenceDuMenu = Pick<
  CompetenceApprise,
  "slug" | "title" | "summary"
>;

/**
 * Les compétences apprises de la personne qui demande, pour le menu `/` d'un collègue IA intégré
 * (`GET /api/plugins/for/:agentId`, champ `apprises`). Rien pour un collègue sur un agent externe :
 * son run ne les reçoit pas (`copilot.ts`, `buildAgents`), comme les consignes permanentes de la
 * personne, parce que leur texte partirait vers une adresse que l'instance ne fait pas tourner.
 *
 * Lues pour `personneId`, l'identité de la session, jamais pour le propriétaire du collègue IA.
 */
export function menuDesCompetencesApprises(
  database: Database,
  magasin: Pick<ApprentissageStore, "competencesApprisesDe">,
) {
  return async (
    personneId: string,
    agentId: string,
  ): Promise<CompetenceDuMenu[]> => {
    const [collegue] = await database
      .select({ type: agents.type })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);
    if (collegue?.type !== "built_in") return [];
    return (await magasin.competencesApprisesDe(personneId)).map(
      ({ slug, title, summary }) => ({ slug, title, summary }),
    );
  };
}

export type { CompetenceApprise };
