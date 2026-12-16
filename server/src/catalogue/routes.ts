// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#97, #98, spec 02 §2 et §4) : les routes de l'écran Catalogue d'Administration.
 *
 *   GET  /api/admin/catalogue                 les fiches proposées, avec ce que leur installation
 *                                             accorderait, les fiches écartées et les collègues installés
 *   POST /api/admin/catalogue/:id/install     installe la fiche, sur la confirmation de l'administrateur
 *   GET  /api/admin/catalogue/installations/:installId/mise-a-jour
 *                                             le différentiel vers la nouvelle version de la fiche
 *   POST /api/admin/catalogue/installations/:installId/mise-a-jour
 *                                             applique la mise à jour, sur la confirmation de
 *                                             l'administrateur : ses choix et chaque droit montré
 *
 * SEUL UN ADMINISTRATEUR, pour toutes : lire le plan dit quelles applications sont branchées et ce
 * qu'elles accorderaient, installer et mettre à jour accordent des droits d'application et écrivent
 * des règles pour toutes les personnes. Supprimer un collègue installé passe par
 * `DELETE /api/agents/:id`, dont la suppression douce retire l'origine et révoque les règles
 * (`catalogue/retrait.ts`).
 */
import { invalidRequest, personError } from "@openbot/shared/person-messages";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { refusSansTrace } from "../trace-obligatoire";
import { CatalogueRefus } from "./installation";
import type { CatalogueAdmin } from "./mise-a-jour";

/** Ce que l'écran renvoie quand l'administrateur confirme : la version vue et les droits vus. */
const confirmation = z.strictObject({
  version: z.number().int().min(1),
  droits: z.array(z.string().min(1).max(400)).max(2_000),
});

/**
 * Escouade (#98) : la confirmation d'une mise à jour. La version et l'empreinte du différentiel vu,
 * les parties en conflit tranchées pour la fiche, et chaque droit montré que l'administrateur accorde.
 */
const confirmationDeMiseAJour = z.strictObject({
  version: z.number().int().min(1),
  empreinte: z.string().regex(/^[0-9a-f]{64}$/),
  choix: z.array(z.string().min(1).max(600)).max(2_000),
  droits: z.array(z.string().min(1).max(1_200)).max(2_000),
});

function refus(context: Context, error: unknown) {
  if (error instanceof CatalogueRefus)
    return context.json(personError(error.code), error.status);
  // Escouade (#909, septième lot) : installer ou mettre à jour, défait faute de trace : 503
  // `audit.write_failed`, au lieu de 500.
  const sansTrace = refusSansTrace(context, error);
  if (sansTrace) return sansTrace;
  throw error;
}

export function catalogueRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  service: CatalogueAdmin,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.use("*", async (context, next) => {
    const denied = requireAdmin(context);
    if (denied) return denied;
    await next();
  });

  routes.get("/", async (context) => context.json(await service.ecran()));

  routes.post("/:id/install", async (context) => {
    const parsed = confirmation.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success)
      return context.json(
        invalidRequest(
          "Send the version of the entry and every grant the screen showed.",
        ),
        400,
      );
    try {
      const faite = await service.installer(
        context.req.param("id"),
        { id: context.var.actor.id, email: context.var.actor.email },
        parsed.data,
      );
      return context.json({ installation: faite }, 201);
    } catch (error) {
      return refus(context, error);
    }
  });

  routes.get("/installations/:installId/mise-a-jour", async (context) => {
    const differentiel = await service.differentiel(
      context.req.param("installId"),
    );
    if (!differentiel)
      return context.json(personError("catalogue.update_unknown"), 404);
    return context.json({ differentiel });
  });

  routes.post("/installations/:installId/mise-a-jour", async (context) => {
    const parsed = confirmationDeMiseAJour.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success)
      return context.json(
        invalidRequest(
          "Send the version and fingerprint of the update, the conflicts you chose to take from the entry, and every grant the screen showed.",
        ),
        400,
      );
    try {
      const faite = await service.mettreAJour(
        context.req.param("installId"),
        { id: context.var.actor.id, email: context.var.actor.email },
        parsed.data,
      );
      return context.json({ miseAJour: faite });
    } catch (error) {
      return refus(context, error);
    }
  });

  return routes;
}
