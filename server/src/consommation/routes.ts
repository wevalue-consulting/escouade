// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type MiddlewareHandler, Hono } from "hono";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { consommationInstallee, FENETRE_MS } from "./budget";
import { totauxDepuis, totauxParPersonne } from "./store";

/**
 * `/api/admin/consommation` : les jetons consommés sur ce déploiement, et le plafond en vigueur
 * (#69). Réservé aux administrateurs. Lu par Administration, Fournisseurs.
 *
 * Rien par personne, comme la consommation de l'apprentissage : des totaux, la plus forte
 * consommation d'une personne sur 24 heures et le nombre de personnes au plafond, de quoi régler le
 * plafond sans montrer qui consomme quoi. Le détail reste dans la table `consommation_jetons`.
 *
 * Le plafond ne se règle pas ici : il vient de l'environnement du déploiement
 * (`BOT_DAILY_TOKEN_BUDGET`, `BOT_UNMETERED_TURNS`), comme les plafonds de délégation.
 */
const MOIS_MS = 30 * 24 * 60 * 60 * 1000;

export function routesConsommation(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);

  routes.get("/", async (context) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    const installe = consommationInstallee();
    if (!installe)
      return context.json(
        {
          error:
            "La consommation de jetons n'est pas disponible sur ce serveur.",
        },
        503,
      );
    const maintenant = installe.maintenant().getTime();
    const jour = new Date(maintenant - FENETRE_MS);
    const plafond = installe.regles.plafondJournalier;
    // L'une après l'autre : une seule connexion ne mène pas deux requêtes à la fois.
    const totauxJour = await totauxDepuis(installe.database, jour);
    const personnes = await totauxParPersonne(installe.database, jour);
    const totauxMois = await totauxDepuis(
      installe.database,
      new Date(maintenant - MOIS_MS),
    );
    return context.json({
      plafondJournalier: plafond,
      usageInconnu: installe.regles.usageInconnu,
      jour: {
        ...totauxJour,
        personnes: personnes.length,
        plusForte: personnes[0] ?? 0,
        auPlafond:
          plafond === null
            ? 0
            : personnes.filter((total) => total >= plafond).length,
      },
      mois: totauxMois,
    });
  });

  return routes;
}
