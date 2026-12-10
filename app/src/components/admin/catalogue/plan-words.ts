// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { MembreDuPlan } from "@/lib/catalogue/queries";
import { t } from "@/lib/i18n";

/**
 * Escouade (#97, spec 02 §2) : ce que l'installation accorde et pose pour un collègue de la fiche,
 * une phrase par droit et par règle, dans la page de la fiche et dans la confirmation. Une page
 * d'administration : les outils et les motifs des règles sont nommés tels quels.
 */
export function droitsDuMembre(membre: MembreDuPlan): string[] {
  return [
    ...membre.applications.flatMap(({ title, accordes }) =>
      accordes.map((ref) =>
        t(
          `Utilise ${outil(ref)} (${title}).`,
          `Uses ${outil(ref)} (${title}).`,
        ),
      ),
    ),
    ...membre.peutSolliciter.map(({ name }) =>
      t(`Peut solliciter ${name}.`, `Can ask ${name}.`),
    ),
    ...membre.competences
      .filter(({ prise }) => !prise)
      .map(({ title }) =>
        t(`Reçoit la compétence « ${title} ».`, `Gets the skill "${title}".`),
      ),
  ];
}

/**
 * Les règles d'action, valables pour toutes les personnes. Une règle limitée à un effet ou à une
 * portée le dit : montrée sans sa limite, elle paraîtrait protéger plus qu'elle ne le fait.
 */
export function reglesDuMembre(membre: MembreDuPlan): string[] {
  return membre.regles.map(({ toolRef, effect, scope, behaviour }) => {
    const cible = `${toolRef}${limite(effect, scope)}`;
    return behaviour === "hand_off"
      ? t(
          `${cible} : la personne le fait elle-même.`,
          `${cible}: the person does it themselves.`,
        )
      : t(
          `${cible} : demande une validation, sur une carte fermée (Autoriser une fois ou Refuser).`,
          `${cible}: asks for approval, on a closed card (Allow once or Deny).`,
        );
  });
}

/** « (effet « write », portée « messagerie ») », ou rien pour une règle sur tout effet et toute portée. */
export function limite(effect: string, scope: string): string {
  const parties = [
    effect === "*" ? null : t(`effet « ${effect} »`, `effect "${effect}"`),
    scope === "*" ? null : t(`portée « ${scope} »`, `scope "${scope}"`),
  ].filter((partie): partie is string => partie !== null);
  return parties.length === 0
    ? ""
    : t(
        ` (seulement : ${parties.join(", ")})`,
        ` (only: ${parties.join(", ")})`,
      );
}

/** Ce que l'installation ne donnera pas, et pourquoi. */
export function manquesDuMembre(membre: MembreDuPlan): string[] {
  return [
    ...membre.applications
      .filter(({ manquants }) => manquants.length > 0)
      .map(({ title, branchee, manquants }) =>
        branchee
          ? t(
              `${title} n'annonce pas ${manquants.map(outil).join(", ")} : il ne les reçoit pas.`,
              `${title} doesn't list ${manquants.map(outil).join(", ")}: it won't get them.`,
            )
          : t(
              `${title} n'est pas branchée : il ne reçoit pas ${manquants.map(outil).join(", ")}.`,
              `${title} isn't set up: it won't get ${manquants.map(outil).join(", ")}.`,
            ),
      ),
    ...membre.competences
      .filter(({ prise }) => prise)
      .map(({ slug }) =>
        t(
          `Une compétence s'appelle déjà « ${slug} » : il ne reçoit pas celle de la fiche.`,
          `A skill named "${slug}" already exists: it won't get the entry's.`,
        ),
      ),
    ...membre.proches.map(({ name }) =>
      t(
        `${name}, du paquet de ce déploiement, a un rôle proche. L'installation crée un autre collègue IA à côté.`,
        `${name}, from this deployment's package, has a similar role. Installing adds another Bot beside it.`,
      ),
    ),
  ];
}

/** `searxng/web_search` se lit `web_search` : l'application est nommée à côté. */
export function outil(ref: string): string {
  return ref.slice(ref.indexOf("/") + 1);
}
