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
 */
import { turnServices } from "./group-source";

type Annuaire = Parameters<typeof turnServices>[0];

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
  competences: readonly { slug: string; ownerUserId: string | null }[],
): Promise<ReadonlySet<string>> {
  const retenues = new Set<string>();
  if (!annuaire.declaredSourceServices?.length) return retenues;
  const dAutrui = competences.filter(
    (competence) =>
      competence.ownerUserId !== null && competence.ownerUserId !== lecteur,
  );
  if (dAutrui.length === 0) return retenues;

  const duTour = await turnServices(annuaire, lecteur).catch(() => []);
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
