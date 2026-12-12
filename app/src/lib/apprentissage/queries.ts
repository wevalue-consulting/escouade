// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/**
 * L'apprentissage par personne, vu du navigateur. Conception : `docs/souverainete/apprentissage.md`.
 *
 * Tout passe par `/api/apprentissage`. Les lectures de la personne ne portent que sur elle-même : le
 * serveur lit l'identité de la session, jamais un identifiant envoyé d'ici. Celles de l'administrateur
 * (`/admin/…`) ne montrent d'une demande que son texte figé, ses alertes, qui la fait et quand.
 */

/** Le réglage de la personne, et ce que l'instance permet. */
export type ReglageApprentissage = {
  reglage: { actif: boolean; actifDepuis: string | null };
  instance: {
    /** Faux quand l'administrateur a coupé l'apprentissage pour tout le monde. */
    actif: boolean;
    /** Faux dans l'édition personnelle : il n'y a personne avec qui partager. */
    partage: boolean;
    analysesParPersonne: number;
    inactiviteMinutes: number;
  };
};

export type PropositionApprentissage = {
  id: string;
  titre: string;
  resume: string;
  consignes: string;
  commande: string | null;
  statut: "en_attente" | "acceptee" | "refusee" | "expiree";
  /** La conversation d'origine, pour la personne seule. Nulle si elle a été supprimée. */
  conversation: { channelId: string } | null;
  createdAt: string;
  decidedAt: string | null;
};

/** Ce que la relecture relève : un genre (« courriel », « montant »…) et l'extrait trouvé. */
export type AlertePartage = { genre: string; extrait: string };

export type StatutPartage = "demandee" | "validee" | "refusee" | "retiree";

export type DemandePartage = {
  id: string;
  skillSlug: string;
  titre: string;
  resume: string;
  consignes: string;
  alertes: AlertePartage[];
  statut: StatutPartage;
  /** Le motif d'un refus, écrit par l'administrateur pour la personne. */
  motif: string | null;
  createdAt: string;
  decidedAt: string | null;
};

export type DemandePartageAdmin = DemandePartage & {
  demandeur: { id: string; nom: string | null; email: string } | null;
};

/**
 * Escouade (#630) : un service que l'administrateur peut choisir à la validation, et les collègues IA
 * qui le servent : ceux qu'une personne de ce service peut utiliser. Une compétence d'un service ne
 * s'accorde qu'à eux.
 */
export type ServiceDuPartage = { nom: string; collegues: string[] };

type Totaux = {
  analyses: number;
  entree: number;
  caches: number;
  sortie: number;
};

export type ConsommationApprentissage = {
  jour: Totaux;
  mois: Totaux;
  plafonds: { parPersonne: number; parInstance: number };
  propositions: { faites: number; acceptees: number };
  demandesEnAttente: number;
};

export const apprentissageKeys = {
  all: ["apprentissage"] as const,
  reglage: () => ["apprentissage", "reglage"] as const,
  propositions: () => ["apprentissage", "propositions"] as const,
  partages: () => ["apprentissage", "partages"] as const,
  adminPartages: (statut?: StatutPartage) =>
    ["apprentissage", "admin", "partages", { statut }] as const,
  consommation: () => ["apprentissage", "admin", "consommation"] as const,
  services: () => ["apprentissage", "admin", "services"] as const,
};

export function reglageApprentissageQueryOptions() {
  return queryOptions({
    queryKey: apprentissageKeys.reglage(),
    queryFn: async (): Promise<ReglageApprentissage> =>
      (
        await client("/api/apprentissage/reglage", {
          fallback: t(
            "Impossible de charger l'apprentissage automatique.",
            "Couldn't load automatic learning.",
          ),
        })
      ).json(),
  });
}

export function propositionsApprentissageQueryOptions() {
  return queryOptions({
    queryKey: apprentissageKeys.propositions(),
    queryFn: (): Promise<PropositionApprentissage[]> =>
      client("/api/apprentissage/propositions", "propositions", {
        fallback: t(
          "Impossible de charger les propositions.",
          "Couldn't load suggestions.",
        ),
      }),
  });
}

export function mesPartagesQueryOptions() {
  return queryOptions({
    queryKey: apprentissageKeys.partages(),
    queryFn: (): Promise<DemandePartage[]> =>
      client("/api/apprentissage/partages", "demandes", {
        fallback: t(
          "Impossible de charger vos demandes de partage.",
          "Couldn't load your share requests.",
        ),
      }),
  });
}

export function demandesPartageAdminQueryOptions(statut?: StatutPartage) {
  return queryOptions({
    queryKey: apprentissageKeys.adminPartages(statut),
    queryFn: (): Promise<DemandePartageAdmin[]> =>
      client(
        `/api/apprentissage/admin/partages${statut ? `?statut=${statut}` : ""}`,
        "demandes",
        {
          fallback: t(
            "Impossible de charger les demandes de partage.",
            "Couldn't load share requests.",
          ),
        },
      ),
  });
}

/**
 * Escouade (#630) : les services déclarés, à choisir quand l'administrateur valide un partage. Vide
 * sur une instance sans services : la compétence se partage commune, sans rien à choisir.
 */
export function servicesPartageQueryOptions() {
  return queryOptions({
    queryKey: apprentissageKeys.services(),
    queryFn: async (): Promise<ServiceDuPartage[]> =>
      (await client<ServiceDuPartage[] | undefined>(
        "/api/apprentissage/admin/services",
        "services",
        {
          fallback: t(
            "Impossible de charger les services.",
            "Couldn't load services.",
          ),
        },
      )) ?? [],
  });
}

export function consommationApprentissageQueryOptions() {
  return queryOptions({
    queryKey: apprentissageKeys.consommation(),
    queryFn: (): Promise<ConsommationApprentissage> =>
      client("/api/apprentissage/admin/consommation", "consommation", {
        fallback: t(
          "Impossible de charger la consommation de l'apprentissage.",
          "Couldn't load learning usage.",
        ),
      }),
  });
}
