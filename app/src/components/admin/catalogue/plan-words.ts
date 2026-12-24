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

/**
 * Escouade (#2015) : ce que fait chaque outil que les fiches livrées demandent, dit à la personne qui
 * installe. Un outil sans mots ici laisse la phrase « utiliser <application> ».
 */
const CE_QUE_FAIT: Readonly<Record<string, () => string>> = {
  "searxng/web_search": () => t("chercher sur le web", "search the web"),
  "grist/list_documents": () =>
    t("lire les tableaux Grist", "read Grist tables"),
  "grist/list_tables": () => t("lire les tableaux Grist", "read Grist tables"),
  "grist/read_records": () => t("lire les tableaux Grist", "read Grist tables"),
  "grist/add_records": () =>
    t("ajouter des lignes dans Grist", "add rows in Grist"),
  "grist/update_records": () =>
    t("modifier des lignes dans Grist", "change rows in Grist"),
};

/** Vrai quand cet outil a ses mots : le test l'exige de chaque outil des fiches livrées. */
export const aSesMots = (ref: string) => Object.hasOwn(CE_QUE_FAIT, ref);

/** « lire les tableaux Grist et ajouter des lignes dans Grist » : chaque capacité une fois. */
function capacites(title: string, refs: readonly string[]): string {
  const dites = [
    ...new Set(
      refs.map((ref) =>
        aSesMots(ref)
          ? (CE_QUE_FAIT[ref]?.() ?? "")
          : t(`utiliser ${title} comme prévu`, `use ${title} as planned`),
      ),
    ),
  ];
  const derniere = dites.pop() ?? "";
  return dites.length
    ? `${dites.join(", ")} ${t("et", "and")} ${derniere}`
    : derniere;
}

/** Ce que l'installation ne donnera pas, pourquoi, et qui peut y remédier. */
export function manquesDuMembre(membre: MembreDuPlan): string[] {
  return [
    ...membre.applications
      .filter(({ manquants }) => manquants.length > 0)
      .map(({ title, branchee, manquants }) =>
        branchee
          ? t(
              `${membre.name} ne pourra pas ${capacites(title, manquants)} : l'application ${title} est branchée, mais n'annonce pas ce qu'il faut. Un administrateur peut actualiser ses outils dans Administration → Applications.`,
              `${membre.name} won't be able to ${capacites(title, manquants)}: the ${title} app is set up, but doesn't list what it needs. An admin can refresh its tools in Admin → Plugins.`,
            )
          : t(
              `${membre.name} ne pourra pas ${capacites(title, manquants)} : l'application ${title} n'est pas branchée. Un administrateur peut l'ajouter dans Administration → Applications. Si elle n'y est pas proposée, l'exploitant doit d'abord la configurer.`,
              `${membre.name} won't be able to ${capacites(title, manquants)}: the ${title} app isn't set up. An admin can add it in Admin → Plugins. If it isn't listed there, the operator has to configure it first.`,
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
        `Ce déploiement a déjà un collègue IA au rôle proche : ${name}. L'installation en ajoute un second, sans changer le premier.`,
        `This deployment already has a Bot with a similar role: ${name}. Installing adds a second one and leaves the first unchanged.`,
      ),
    ),
  ];
}

/** `searxng/web_search` se lit `web_search` : l'application est nommée à côté. */
export function outil(ref: string): string {
  return ref.slice(ref.indexOf("/") + 1);
}
