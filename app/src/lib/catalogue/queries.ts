// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/**
 * Escouade (#97, spec 02 §2) : l'écran Catalogue d'Administration, tel que le serveur le décide
 * (`server/src/catalogue/installation.ts`). Le navigateur ne recalcule rien : ni quelles fiches sont
 * proposées, ni ce que l'installation accorderait.
 */

/** Une application qu'un collègue de la fiche demande, et ce que l'installation en accordera. */
export type ApplicationDuPlan = {
  type: string;
  title: string;
  /** Ajoutée sur ce déploiement et ouverte par sa configuration. */
  branchee: boolean;
  /** Les outils accordés, `type/outil`. */
  accordes: string[];
  /** Les outils demandés et non accordés. */
  manquants: string[];
};

export type MembreDuPlan = {
  key: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  applications: ApplicationDuPlan[];
  peutSolliciter: { key: string; name: string }[];
  /** `prise` : une compétence de ce nom existe déjà ; il ne la reçoit pas. */
  competences: { slug: string; title: string; prise: boolean }[];
  regles: {
    toolRef: string;
    effect: string;
    scope: string;
    behaviour: string;
  }[];
  /** Les collègues du paquet de l'instance au rôle proche. */
  proches: { id: string; name: string }[];
};

export type PlanDInstallation = {
  entryId: string;
  version: number;
  membres: MembreDuPlan[];
  /** Chaque droit accordé, une chaîne par droit, que la confirmation renvoie. */
  droits: string[];
};

export type FicheDuCatalogue = {
  id: string;
  version: number;
  description: {
    name: string;
    avatarSeed: string;
    summary: string[];
    reads: string[];
    afterApproval: string[];
  };
  propositions: { agent: string; title: string; message: string }[];
  /** La raison est en français seulement (#96). */
  propositionsEcartees: { agent: string; title: string; raison: string }[];
  applications: { type: string; title: string; branchee: boolean }[];
  plan: PlanDInstallation;
};

export type FicheEcartee = {
  file: string;
  id: string | null;
  /** En français seulement (#96). */
  raison: string;
};

export type CollegueInstalle = {
  agentId: string;
  name: string;
  avatarSeed: string;
  entryId: string;
  entryName: string;
  memberKey: string;
  version: number;
  installId: string;
  installedAt: string;
  /** Les règles d'équipe de l'installation encore en vigueur. */
  regles: number;
  /**
   * Escouade (#98) : la version plus récente de sa fiche que le serveur propose, ou `null`. Jamais
   * une version égale ou plus ancienne, ni celle d'une fiche écartée ou que l'écran tait.
   */
  miseAJour: { version: number } | null;
};

/**
 * Escouade (#98, spec 02 §4) : une partie d'un collègue que la nouvelle version de sa fiche change,
 * telle que le serveur l'a comparée (`server/src/catalogue/mise-a-jour.ts`). `avant` : la version
 * installée ; `apres` : la nouvelle ; `local` : le collègue tel qu'il est. Pour le contenu d'une
 * compétence, `avant` est `null` quand l'installation ne l'a pas gardé (avant #901).
 */
export type PartieDuDifferentiel = {
  id: string;
  genre:
    | "name"
    | "title"
    | "roleDescription"
    | "avatarSeed"
    | "systemPrompt"
    | "tool"
    | "skill"
    | "canAsk"
    | "rule"
    | "member"
    // Escouade (#900) : un collègue déjà là qui pourra solliciter celui qu'on ajoute.
    | "askedBy"
    // Escouade (#901) : le contenu d'une compétence déjà écrite.
    | "skillTitle"
    | "skillSummary"
    | "skillInstructions"
    | "skillTools";
  cle: string | null;
  libelle: string | null;
  regle: { toolRef: string; effect: string; scope: string } | null;
  avant: string | null;
  apres: string | null;
  local: string | null;
  /**
   * `reportee` : appliquée ; `deja` : le collègue l'a déjà ; `conflit` : changée ici depuis
   * l'installation, l'administrateur choisit ; `manquante` : ce déploiement ne peut pas la donner ;
   * `ajout` (#900) : une partie d'un collègue à ajouter, appliquée si chaque choix de `avec` est fait.
   */
  etat: "reportee" | "deja" | "conflit" | "manquante" | "ajout";
  manque: "application" | "competence" | "collegue" | null;
  /** Prendre la version de la fiche accorde ou relâche quelque chose : à confirmer. */
  elargit: boolean;
  /** La chaîne que la confirmation renvoie pour une partie qui élargit. */
  droit: string | null;
  /** Les choix (`<place>:member`) dont dépend une partie en état `ajout`. */
  avec: string[];
};

export type MembreDuDifferentiel = {
  key: string;
  agentId: string | null;
  name: string;
  avatarSeed: string;
  /** Ce que fait un collègue à ajouter (`absent`) ; sinon `null`. */
  roleDescription: string | null;
  /** `absent` : une place à pourvoir, seulement si on le choisit ; `retire` : il quitte l'équipe. */
  statut: "mis_a_jour" | "absent" | "retire";
  parties: PartieDuDifferentiel[];
};

/** Escouade (#901) : une compétence déjà écrite, dont la nouvelle version change le contenu. */
export type CompetenceDuDifferentiel = {
  slug: string;
  /** Son titre ici. */
  title: string;
  parties: PartieDuDifferentiel[];
};

export type Differentiel = {
  installId: string;
  entryId: string;
  entryName: string;
  depuis: number;
  vers: number;
  membres: MembreDuDifferentiel[];
  competences: CompetenceDuDifferentiel[];
  /** Ce que la confirmation renvoie, pour que le serveur refuse un différentiel qui a changé. */
  empreinte: string;
};

export type EcranCatalogue = {
  fiches: FicheDuCatalogue[];
  ecartees: FicheEcartee[];
  installations: CollegueInstalle[];
};

export const catalogueKeys = {
  all: ["catalogue"] as const,
  ecran: () => ["catalogue", "ecran"] as const,
  miseAJour: (installId: string) =>
    ["catalogue", "mise-a-jour", installId] as const,
};

/** Escouade (#98) : le différentiel d'une installation vers la version que le serveur propose. */
export function miseAJourQueryOptions(installId: string) {
  return queryOptions({
    queryKey: catalogueKeys.miseAJour(installId),
    queryFn: (): Promise<Differentiel> =>
      client(
        `/api/admin/catalogue/installations/${encodeURIComponent(installId)}/mise-a-jour`,
        "differentiel",
        {
          fallback: t(
            "La mise à jour n'a pas pu être chargée.",
            "Couldn't load the update.",
          ),
        },
      ),
  });
}

export function catalogueQueryOptions() {
  return queryOptions({
    queryKey: catalogueKeys.ecran(),
    queryFn: async (): Promise<EcranCatalogue> =>
      (
        await client("/api/admin/catalogue", {
          fallback: t(
            "Le catalogue n'a pas pu être chargé.",
            "Couldn't load the catalogue.",
          ),
        })
      ).json(),
  });
}
