// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { AccueilService } from "./propositions";

/**
 * Escouade (#84) : `GET /api/accueil`, ce que l'accueil montre à la personne qui le demande (voir
 * `propositions.ts`). Pour elle seule, calculé à chaque lecture : un droit accordé ou une application
 * connectée à l'instant comptent tout de suite.
 */
export function accueilRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  accueil: AccueilService,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.get("/", async (context) => {
    const { id, role } = context.var.actor;
    return context.json({ accueil: await accueil.pour({ id, role }) });
  });
  return routes;
}
