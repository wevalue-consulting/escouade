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
};

export type EcranCatalogue = {
  fiches: FicheDuCatalogue[];
  ecartees: FicheEcartee[];
  installations: CollegueInstalle[];
};

export const catalogueKeys = {
  all: ["catalogue"] as const,
  ecran: () => ["catalogue", "ecran"] as const,
};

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
