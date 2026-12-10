// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#97, spec 02 §2) : les routes de l'écran Catalogue d'Administration.
 *
 *   GET  /api/admin/catalogue                 les fiches proposées, avec ce que leur installation
 *                                             accorderait, les fiches écartées et les collègues installés
 *   POST /api/admin/catalogue/:id/install     installe la fiche, sur la confirmation de l'administrateur
 *
 * SEUL UN ADMINISTRATEUR, pour les deux : lire le plan dit quelles applications sont branchées et ce
 * qu'elles accorderaient, et installer accorde des droits d'application et écrit des règles pour
 * toutes les personnes. Supprimer un collègue installé passe par `DELETE /api/agents/:id`, dont la
 * suppression douce retire l'origine et révoque les règles (`catalogue/retrait.ts`).
 */
import { invalidRequest, personError } from "@openbot/shared/person-messages";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { CatalogueRefus, type CatalogueService } from "./installation";

/** Ce que l'écran renvoie quand l'administrateur confirme : la version vue et les droits vus. */
const confirmation = z.strictObject({
  version: z.number().int().min(1),
  droits: z.array(z.string().min(1).max(400)).max(2_000),
});

export function catalogueRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  service: CatalogueService,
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
      if (error instanceof CatalogueRefus)
        return context.json(personError(error.code), error.status);
      throw error;
    }
  });

  return routes;
}
