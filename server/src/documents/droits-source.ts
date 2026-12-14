// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1381) : les droits de la personne sur le fichier source d'une copie modifiée, tels que
 * le service où il est rangé les donne. C'est le second contrôle de `copie-modifiee.ts`, après la
 * restriction que porte le fichier lui-même (#1077).
 *
 * TROIS ÉTATS, lus service par service, avec le jeton de la personne :
 *  - « modifiable » : le service dit que la personne peut modifier le contenu du fichier ;
 *  - « consultation-seule » : il dit qu'elle ne le peut pas. Une copie modifiée n'est pas préparée
 *    contre ce choix du propriétaire : la décision la suspend ;
 *  - « indetermine » : le service ne le dit pas, ou sa réponse ne se lit pas. Un doute ne vaut jamais
 *    droit de modifier : la décision suspend aussi.
 *
 * CE QUE CHAQUE SERVICE DIT, vérifié à la source :
 *  - Fichiers (La Suite) : `abilities.update` de l'élément (`GET /items/{id}/`), que Drive 1.2.0
 *    calcule pour la personne (propriétaire, administrateur ou éditeur, y compris par un lien de
 *    partage en édition qui l'atteint, élément non supprimé : `ItemAbilities.can_update` dans
 *    `core/permissions/backends/role.py`) ;
 *  - Google Drive : `capabilities.canModifyContent` (« whether the current user can modify the
 *    content of this file », référence de l'API v3), et une restriction de contenu en lecture seule
 *    (`contentRestrictions[].readOnly`), qui empêche toute modification du contenu ;
 *  - Microsoft 365 : aucun champ de Graph v1.0 ne dit ce qu'une personne peut faire d'un fichier.
 *    Sa liste `permissions` donne des partages et leurs rôles : tous pour le propriétaire, seulement
 *    ceux qui la concernent pour une autre personne. En reconstituer un droit, c'est risquer d'en
 *    donner un qu'elle n'a pas. L'état reste donc « indetermine », sans appel au service.
 *
 * Ce module ne fait aucun appel : il lit des réponses déjà reçues ({@link droitsFichiers},
 * {@link droitsGoogleDrive}). Les appels sont dans chaque connecteur (`lireSourceFichiers`,
 * `lireSourceGoogleDrive`), qui lisent aussi le contenu du même fichier (#1400). Rien de la réponse
 * du service ne passe dans l'état : des codes.
 */

/** Les services d'où peut venir une source. */
export const SERVICES_SOURCE = [
  "fichiers",
  "google-drive",
  "microsoft-365",
] as const;

export type ServiceSource = (typeof SERVICES_SOURCE)[number];

/** Le nom du service, dit à la personne. */
export const SERVICE_SOURCE_TEXTE: Readonly<Record<ServiceSource, string>> = {
  fichiers: "Fichiers",
  "google-drive": "Google Drive",
  "microsoft-365": "Microsoft 365",
};

/** Pourquoi le service ne dit pas qu'une modification est permise. */
export const RAISONS_CONSULTATION = [
  /** Le rôle de la personne ne lui permet pas de modifier le fichier. */
  "role",
  /** Une restriction de contenu en lecture seule, posée dans le service (Google Drive). */
  "restriction-de-contenu",
] as const;

export type RaisonConsultation = (typeof RAISONS_CONSULTATION)[number];

/** Pourquoi les droits n'ont pas pu être établis. */
export const CAUSES_DROITS_INDETERMINES = [
  /** Le service a répondu, sans le champ attendu ou avec une valeur inattendue. */
  "reponse-illisible",
  /** Le service n'a pas répondu, ou a refusé la lecture des métadonnées. */
  "lecture-impossible",
  /** Le service n'expose pas les droits d'une personne sur un fichier (Microsoft 365). */
  "service-non-verifie",
] as const;

export type CauseDroitsIndetermines =
  (typeof CAUSES_DROITS_INDETERMINES)[number];

export type DroitsSource =
  | { etat: "modifiable"; service: ServiceSource }
  | {
      etat: "consultation-seule";
      service: ServiceSource;
      raison: RaisonConsultation;
    }
  | {
      etat: "indetermine";
      service: ServiceSource;
      cause: CauseDroitsIndetermines;
    };

const indetermine = (
  service: ServiceSource,
  cause: CauseDroitsIndetermines,
): DroitsSource => ({ etat: "indetermine", service, cause });

/** Le service n'a pas répondu, ou a refusé : un doute. */
export function droitsIllisibles(service: ServiceSource): DroitsSource {
  return indetermine(service, "lecture-impossible");
}

/** Microsoft 365 : aucun champ de Graph ne dit ce qu'une personne peut faire d'un fichier. */
export const DROITS_MICROSOFT_365: DroitsSource = Object.freeze(
  indetermine("microsoft-365", "service-non-verifie"),
);

const objet = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Un élément de Fichiers, tel que `GET /items/{id}/` le rend : `abilities.update`, et rien d'autre.
 * Seul un booléen compte ; un fichier qui n'en est pas un, ou un champ absent, laisse un doute.
 */
export function droitsFichiers(element: unknown): DroitsSource {
  const item = objet(element);
  if (item === null || item.type !== "file")
    return indetermine("fichiers", "reponse-illisible");
  const update = objet(item.abilities)?.update;
  if (update === true) return { etat: "modifiable", service: "fichiers" };
  if (update === false)
    return { etat: "consultation-seule", service: "fichiers", raison: "role" };
  return indetermine("fichiers", "reponse-illisible");
}

/**
 * Un fichier de Google Drive, tel que `files.get` le rend avec
 * `fields=capabilities(canModifyContent),contentRestrictions(readOnly)`. Une restriction de contenu
 * en lecture seule l'emporte : elle se dit comme telle. Sinon, seul un booléen `canModifyContent`
 * compte.
 */
export function droitsGoogleDrive(fichier: unknown): DroitsSource {
  const file = objet(fichier);
  if (file === null) return indetermine("google-drive", "reponse-illisible");
  const restrictions = file.contentRestrictions;
  if (restrictions !== undefined) {
    if (!Array.isArray(restrictions))
      return indetermine("google-drive", "reponse-illisible");
    for (const restriction of restrictions) {
      const readOnly = objet(restriction)?.readOnly;
      if (readOnly === true)
        return {
          etat: "consultation-seule",
          service: "google-drive",
          raison: "restriction-de-contenu",
        };
      if (readOnly !== false && readOnly !== undefined)
        return indetermine("google-drive", "reponse-illisible");
    }
  }
  const canModifyContent = objet(file.capabilities)?.canModifyContent;
  if (canModifyContent === true)
    return { etat: "modifiable", service: "google-drive" };
  if (canModifyContent === false)
    return {
      etat: "consultation-seule",
      service: "google-drive",
      raison: "role",
    };
  return indetermine("google-drive", "reponse-illisible");
}

/** Ce que dit un état qui n'est pas « modifiable », pour le motif d'une copie suspendue. */
export function droitsSourceTexte(
  droits: Exclude<DroitsSource, { etat: "modifiable" }>,
): string {
  const service = SERVICE_SOURCE_TEXTE[droits.service];
  if (droits.etat === "consultation-seule")
    return droits.raison === "restriction-de-contenu"
      ? `dans ${service}, le contenu du fichier source est en lecture seule`
      : `dans ${service}, la personne peut consulter le fichier source, pas le modifier`;
  switch (droits.cause) {
    case "reponse-illisible":
      return `${service} n'a pas dit si la personne peut modifier le fichier source`;
    case "lecture-impossible":
      return `${service} n'a pas pu dire si la personne peut modifier le fichier source`;
    case "service-non-verifie":
      return `${service} ne dit pas si la personne peut modifier le fichier source`;
  }
}
