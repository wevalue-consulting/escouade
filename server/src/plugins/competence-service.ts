// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#775, suite de #631) : LA COMPÉTENCE D'UNE PERSONNE N'EST DONNÉE QU'AUX TOURS DE SES
 * SERVICES, sur une instance à services.
 *
 * Une compétence écrite par une personne est à elle, et ses consignes peuvent porter une donnée de
 * son service : un dossier, un montant. #631 les retient de ce que lit le navigateur, et refuse à
 * l'administrateur de poser cette compétence sur un autre collègue IA. Il restait le tour : un
 * administrateur rend public le collègue IA privé de B, des ressources humaines, qui porte sa
 * compétence ; A, des finances, le joint, choisit la compétence, et son tour en reçoit les consignes.
 *
 * Sur le modèle de la mémoire (#629) : les services du tour, relus à chaque appel (ceux du groupe
 * dans un groupe, sinon ceux de la personne), et ceux de l'autrice, relus de même. La compétence est
 * donnée quand le tour est de CHACUN des services de son autrice, comme un fait observé n'est rendu
 * que tant que la personne est de chacun des services de son tour. Une autrice qui n'est d'aucun
 * service ne donne sa compétence qu'à elle-même. L'autrice reçoit toujours la sienne, et une
 * compétence de l'instance (sans propriétaire) va à tout le monde.
 *
 * Une lecture qui casse retient la compétence : un tour sans elle vaut mieux qu'une fuite. Sans
 * services déclarés, ou avec `OPENBOT_SERVICES=instance`, rien n'est lu et rien ne change.
 *
 * Escouade (#630) : UNE COMPÉTENCE PARTAGÉE À UN SERVICE. L'administrateur qui valide une demande de
 * partage choisit son service, ou « commune » (`skills.service_name`). Une compétence d'un service
 * n'est donnée qu'aux tours de ce service, relus de même, et son texte n'est rendu qu'aux personnes
 * de ce service (`listSkills`). Elle ne s'accorde qu'aux collègues IA qui servent ce service
 * (`colleguesQuiServent`). Une compétence commune va à tout le monde, comme avant.
 */
import { and, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../db/client";
import { users } from "../db/schema/core";
import { agentProfiles } from "../db/schema/coworker";
import { teamBotAccess } from "../team-bots/access";
import { turnServices } from "./group-source";

type Annuaire = Parameters<typeof turnServices>[0];

/**
 * Escouade (#630) : la règle d'une compétence partagée à un service. Elle est rendue à qui en est,
 * et à personne d'autre : ni à une personne d'aucun service, ni à un tour d'un autre service. Les
 * services lus sont ceux de la personne pour la page des applications, ceux du tour pour un tour.
 */
export function servicePartageCouvert(
  serviceDeLaCompetence: string,
  services: readonly string[],
): boolean {
  return services.includes(serviceDeLaCompetence);
}

/**
 * La règle seule : le tour est de chacun des services de l'autrice, et elle en a au moins un.
 */
export function servicesCouverts(
  servicesDeLAutrice: readonly string[],
  servicesDuTour: readonly string[],
): boolean {
  return (
    servicesDeLAutrice.length > 0 &&
    servicesDeLAutrice.every((service) => servicesDuTour.includes(service))
  );
}

/**
 * Les compétences, par leur commande, que le tour de `lecteur` ne reçoit pas. Vide hors d'une
 * instance à services, sans lecture.
 */
export async function competencesRetenuesAuTour(
  annuaire: Annuaire,
  lecteur: string,
  competences: readonly {
    slug: string;
    ownerUserId: string | null;
    /** Escouade (#630) : le service d'une compétence partagée. Absent ou null : commune. */
    serviceName?: string | null;
  }[],
): Promise<ReadonlySet<string>> {
  const retenues = new Set<string>();
  if (!annuaire.declaredSourceServices?.length) return retenues;
  const dAutrui = competences.filter(
    (competence) =>
      competence.ownerUserId !== null && competence.ownerUserId !== lecteur,
  );
  const dUnService = competences.filter((competence) =>
    Boolean(competence.serviceName),
  );
  if (dAutrui.length === 0 && dUnService.length === 0) return retenues;

  const duTour = await turnServices(annuaire, lecteur).catch(() => []);
  /*
   * Escouade (#630) : une compétence partagée à un service ne va qu'aux tours de ce service. Un
   * service retiré de `OPENBOT_SERVICES` n'est plus celui d'aucun tour : elle est retenue.
   */
  for (const competence of dUnService) {
    const service = competence.serviceName ?? "";
    if (
      !annuaire.declaredSourceServices.includes(service) ||
      !servicePartageCouvert(service, duTour ?? [])
    )
      retenues.add(competence.slug);
  }
  const parAutrice = new Map<string, Promise<readonly string[]>>();
  for (const competence of dAutrui) {
    const autrice = competence.ownerUserId ?? "";
    let services = parAutrice.get(autrice);
    if (!services) {
      services = (
        annuaire.sourceServicesOf?.(autrice) ?? Promise.resolve([])
      ).catch(() => []);
      parAutrice.set(autrice, services);
    }
    if (!servicesCouverts(await services, duTour ?? []))
      retenues.add(competence.slug);
  }
  return retenues;
}

type Lecteur = Pick<Database, "select">;

/**
 * Escouade (#630) : LES COLLÈGUES IA QUI SERVENT CE SERVICE, parmi `agentIds`, ou parmi tous ceux qui
 * existent quand la liste est absente.
 *
 * Un collègue IA sert un service quand une personne de ce service peut le joindre, comme toute
 * personne et sans le passe-droit de l'administrateur : il est public, il est à elle, ou il lui est
 * publié ou attribué (`accessFilter` de `agents/profile-store.ts`, `teamBotAccess`). Un collègue IA
 * public, ou publié à toute l'équipe, sert ainsi chaque service qui compte au moins une personne ; un
 * collègue IA privé, les services de son propriétaire. Lu à chaque appel : une publication qui
 * change vaut dès l'appel suivant.
 *
 * C'est le garde de l'accord, pas celui du texte : un collègue IA public qui tient une compétence des
 * finances ne la donne qu'aux tours des finances (`competencesRetenuesAuTour`).
 */
export async function colleguesQuiServent(
  lecteur: Lecteur,
  service: string,
  agentIds?: readonly string[],
): Promise<Set<string>> {
  if (agentIds?.length === 0) return new Set();
  const membre = alias(users, "membre_du_service");
  const rows = await lecteur
    .select({ id: agentProfiles.agentId })
    .from(agentProfiles)
    .where(
      and(
        agentIds ? inArray(agentProfiles.agentId, [...agentIds]) : undefined,
        isNull(agentProfiles.deletedAt),
        exists(
          lecteur
            .select({ un: sql`1` })
            .from(membre)
            .where(
              and(
                sql`${service} = any(${membre.groups})`,
                or(
                  eq(agentProfiles.visibility, "public"),
                  eq(agentProfiles.ownerUserId, membre.id),
                  teamBotAccess(membre.id, agentProfiles.agentId),
                ),
              ),
            ),
        ),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
