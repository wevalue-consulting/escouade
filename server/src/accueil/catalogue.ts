// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { asc, desc, inArray } from "drizzle-orm";
import { luEnConsultation } from "../agents/consultation";
import { consultables, type Equipes } from "../agents/equipe";
import type { Catalogue, Fiche, MembreDeFiche } from "../catalogue/fiches";
import { ficheProposee, raisonDEcarter } from "../catalogue/installation";
import type { Database } from "../db/client";
import { catalogueInstalls } from "../db/schema";
import { catalogueEntry } from "../plugins/catalogue";
import type { StarterSuggestion } from "../tenant-package";

type Installation = Pick<
  typeof catalogueInstalls.$inferSelect,
  "agentId" | "installId" | "entryId" | "memberKey" | "version"
>;

export function installationsVisibles(database: Database) {
  return async (ids: string[]): Promise<Installation[]> =>
    database
      .select({
        agentId: catalogueInstalls.agentId,
        installId: catalogueInstalls.installId,
        entryId: catalogueInstalls.entryId,
        memberKey: catalogueInstalls.memberKey,
        version: catalogueInstalls.version,
      })
      .from(catalogueInstalls)
      .where(inArray(catalogueInstalls.agentId, ids))
      .orderBy(
        desc(catalogueInstalls.installedAt),
        asc(catalogueInstalls.installId),
      );
}

/**
 * #895. Identifier le lecteur sur la fiche AVANT de vérifier les droits actuels.
 * Si deux membres sont possibles, ni le retrait d'un droit ni le masquage d'un
 * des deux ne permettent de deviner celui que la proposition voulait consulter.
 */
function lecteurDeclare(fiche: Fiche, porteur: MembreDeFiche, ref: string) {
  const possibles = fiche.agents.filter(
    (membre) =>
      (porteur === membre || porteur.canAsk.includes(membre.key)) &&
      membre.applications.some((app) =>
        app.tools.some((tool) => `${app.type}/${tool}` === ref),
      ),
  );
  return possibles.length === 1 ? possibles[0] : undefined;
}

export type InstalleAccueil = {
  id: string;
  propositions: StarterSuggestion[];
  /** Identifiants réels de cette installation, jamais envoyés comme droits au navigateur. */
  lecteurs: Map<string, string>;
};

export function cataloguePourAccueil(deps: {
  catalogue: Catalogue;
  installations: (ids: string[]) => Promise<Installation[]>;
  equipes: Pick<Equipes, "equipe">;
  enPause: (actorId: string, agentId: string) => Promise<boolean>;
}) {
  const fiches = new Map(
    deps.catalogue.fiches
      .filter(
        (fiche) => ficheProposee(fiche.id) && raisonDEcarter(fiche) === null,
      )
      .map((fiche) => [fiche.id, fiche]),
  );
  return async (actorId: string, ids: string[]): Promise<InstalleAccueil[]> => {
    if (!ids.length) return [];
    const autorises = new Set(ids);
    const groupes = Map.groupBy(
      (await deps.installations(ids)).filter((ligne) =>
        autorises.has(ligne.agentId),
      ),
      (ligne) => ligne.installId,
    );
    const visibles = [...groupes.values()].flatMap((groupe) => {
      const fiche = fiches.get(groupe[0]?.entryId ?? "");
      if (!fiche) return [];
      // L'ordre des membres est celui de la fiche. Une version différente
      // n'autorise jamais les propositions de la nouvelle fiche.
      return fiche.agents.flatMap((membre) => {
        const lignes = groupe.filter(
          (ligne) =>
            ligne.entryId === fiche.id && ligne.memberKey === membre.key,
        );
        const ligne = lignes[0];
        return ligne && lignes.length === 1
          ? [{ fiche, membre, ligne, groupe }]
          : [];
      });
    });
    return Promise.all(
      visibles.map(async ({ fiche, membre, ligne, groupe }) => {
        const { agentId: id } = ligne;
        const lecteurs = new Map<string, string>();
        if (
          ligne.version !== fiche.version ||
          (await deps.enPause(actorId, id))
        )
          return { id, lecteurs, propositions: [] };
        const propositions = membre.starterSuggestions;
        const outils = new Set(propositions.flatMap((p) => p.tools));
        let permis: Set<string> | undefined;
        for (const ref of outils) {
          const lecteur = lecteurDeclare(fiche, membre, ref);
          if (!lecteur) continue;
          if (lecteur === membre) {
            lecteurs.set(ref, id);
            continue;
          }
          const cibles = groupe.filter(
            (c) => c.entryId === fiche.id && c.memberKey === lecteur.key,
          );
          const cible = cibles[0];
          if (!cible || cibles.length !== 1 || cible.version !== fiche.version)
            continue;
          const [serveur, outil] = ref.split("/");
          if (
            !serveur ||
            !outil ||
            !luEnConsultation(catalogueEntry(serveur), serveur, outil, {
              destructive: false,
            })
          )
            continue;
          // Même droit bot, visibilité, moteur intégré et pause qu'au moment de la consultation.
          permis ??= new Set(
            consultables(await deps.equipes.equipe(actorId, id)).map(
              (c) => c.id,
            ),
          );
          if (permis.has(cible.agentId)) lecteurs.set(ref, cible.agentId);
        }
        return { id, lecteurs, propositions };
      }),
    );
  };
}
