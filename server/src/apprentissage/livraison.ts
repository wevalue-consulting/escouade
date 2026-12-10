// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { eq } from "drizzle-orm";
import type { AuditInitiator } from "../audit";
import type { Database } from "../db/client";
import { agents } from "../db/schema/core";
import type { ApprentissageConfig } from "./config";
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

/**
 * Les compétences apprises qu'une personne reçoit, dans ses runs comme dans son menu `/` (et donc au
 * routage de l'accueil) : aucune quand l'apprentissage est coupé pour l'instance
 * (`APPRENTISSAGE=coupe`) ou par son interrupteur. L'interrupteur coupe tout : la relecture, l'analyse
 * et la livraison. Ses compétences restent dans sa liste, et resservent quand elle le rallume.
 *
 * LE SEUL CHEMIN vers `competencesApprisesDe` hors des tests du magasin : le câblage en tire ce que
 * `index.ts` donne au résolveur des collègues IA et au menu (`pourLesRuns`, `menu`, `cablage.ts`).
 */
export function competencesLivrables(
  magasin: Pick<ApprentissageStore, "competencesApprisesDe" | "reglage">,
  config: Pick<ApprentissageConfig, "actif">,
) {
  return async (personneId: string): Promise<CompetenceApprise[]> => {
    if (!config.actif) return [];
    if (!(await magasin.reglage(personneId)).actif) return [];
    return await magasin.competencesApprisesDe(personneId);
  };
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
  /** {@link competencesLivrables} : rien quand l'apprentissage est coupé. */
  livrables: (personneId: string) => Promise<CompetenceApprise[]>,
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
    return (await livrables(personneId)).map(({ slug, title, summary }) => ({
      slug,
      title,
      summary,
    }));
  };
}

/**
 * Les commandes qu'un collègue IA accepte pour la personne qui écrit, quand l'accueil route un
 * message sans `@` (`/api/route`, `skillSlugs`) : celles qu'il tient, puis les compétences apprises
 * de cette personne que son menu `/` lui propose sur ce collègue (`menu`, collègue IA intégré
 * seulement). Sans elles, une compétence apprise choisie sur l'accueil ne trouverait aucun collègue.
 * Le routage n'inscrit que le collègue choisi au registre, jamais la commande.
 *
 * Escouade (#922, suite de #775) : celles qu'il tient sont lues pour `personneId`, comme son tour
 * les lirait. Sur une instance à services, la compétence d'une personne d'un autre service n'y est
 * pas : `/<sa commande>` ne fait pas choisir son collègue IA public.
 */
export function commandesPourLeRoutage(
  tenues: (agentId: string, personneId: string) => Promise<readonly string[]>,
  menu?: (
    personneId: string,
    agentId: string,
  ) => Promise<readonly CompetenceDuMenu[]>,
) {
  return async (agentId: string, personneId: string): Promise<string[]> => [
    ...(await tenues(agentId, personneId)),
    // Une lecture qui échoue coûte les compétences apprises, jamais le routage.
    ...(menu
      ? (await menu(personneId, agentId).catch(() => [])).map(
          (competence) => competence.slug,
        )
      : []),
  ];
}

export type { CompetenceApprise };
