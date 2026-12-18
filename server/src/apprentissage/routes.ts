// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type AppVariables, requireAdmin } from "../auth/guards";
import type { StatutPartage } from "../db/schema/apprentissage";
import type { ApprentissageConfig } from "./config";
import { type ApprentissageStore, RefusApprentissage } from "./store";

/**
 * Les routes de l'apprentissage, montées sous `/api/apprentissage`.
 *
 * Celles de la personne lisent et écrivent pour `context.var.actor.id`, jamais pour un identifiant
 * venu du chemin ou du corps : il n'y a pas de route pour lire les propositions de quelqu'un d'autre,
 * pas même pour un admin. Celles de l'admin (`/admin/…`) ne montrent d'une demande de partage que son
 * texte figé, ses alertes, qui la fait et quand : jamais la conversation d'origine.
 */

type Variables = { Variables: AppVariables };

const texte = {
  titre: z.string().max(200),
  resume: z.string().max(400),
  consignes: z.string().max(8_000),
};

const schemaReglage = z.strictObject({ actif: z.boolean() });
const schemaAccepter = z.strictObject({
  titre: texte.titre.optional(),
  resume: texte.resume.optional(),
  consignes: texte.consignes.optional(),
  commande: z.string().max(60).optional(),
});
/** La commande se relit avec le texte : elle part avec lui, et se lit avec la demande. */
const schemaRelecture = z.strictObject({
  ...texte,
  commande: z.string().max(60).optional(),
});
const schemaDemande = z.strictObject({
  slug: z.string().min(1).max(60),
  ...texte,
  /** La personne a coché « Ce texte ne contient aucune donnée de mission ». */
  confirmation: z.literal(true),
});
const schemaValider = z.strictObject({
  titre: texte.titre.optional(),
  resume: texte.resume.optional(),
  consignes: texte.consignes.optional(),
  collegues: z.array(z.string().min(1).max(200)).min(1).max(50),
  /**
   * Escouade (#630) : le service de la compétence, ou null pour « commune ». Exigé sur une instance
   * à services (`serviceChoisi` du magasin).
   */
  service: z.string().min(1).max(200).nullable().optional(),
});
const schemaRefuser = z.strictObject({ motif: z.string().max(1_000) });
/** Ce que l'admin peut filtrer. Une demande retirée n'est plus à lui (`magasin.demandes`). */
const STATUTS: readonly StatutPartage[] = ["demandee", "validee", "refusee"];

/** Les identifiants de propositions et de demandes sont des UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * L'identifiant du chemin, ou un 404 qui dit ce qui n'existe pas. Sans ce contrôle, un identifiant
 * qui n'a pas la forme d'un UUID arrive à Postgres, qui le refuse : une erreur 500.
 */
function identifiant(
  context: Context<Variables>,
  quoi: "proposition" | "demande",
): string {
  const id = context.req.param("id") ?? "";
  if (!UUID.test(id))
    throw new RefusApprentissage(
      404,
      quoi === "proposition"
        ? "Cette proposition n'existe pas."
        : "Cette demande n'existe pas.",
    );
  return id;
}

async function corps<T>(
  context: Context<Variables>,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const lu = schema.safeParse(await context.req.json().catch(() => undefined));
  return lu.success ? lu.data : null;
}

function acteur(context: Context<Variables>) {
  return { id: context.var.actor.id, email: context.var.actor.email };
}

export type ApprentissageRoutesOptions = {
  requireUser: MiddlewareHandler<Variables>;
  magasin: ApprentissageStore;
  config: ApprentissageConfig;
  /** Faux dans l'édition personnelle : une seule personne, rien à partager. */
  partage: boolean;
};

export function apprentissageRoutes(options: ApprentissageRoutesOptions) {
  const { magasin, config } = options;
  const app = new Hono<Variables>();
  app.use("*", options.requireUser);

  app.onError((error, context) => {
    if (error instanceof RefusApprentissage)
      return context.json(
        error.codee ?? { error: error.message },
        error.status,
      );
    throw error;
  });

  const sansPartage = (context: Context<Variables>) =>
    options.partage
      ? undefined
      : context.json(
          { error: "Le partage n'existe pas dans l'édition personnelle." },
          404,
        );

  // --- La personne ------------------------------------------------------------------------------

  app.get("/reglage", async (context) =>
    context.json({
      reglage: await magasin.reglage(context.var.actor.id),
      instance: {
        actif: config.actif,
        partage: options.partage,
        analysesParPersonne: config.analysesParPersonne,
        inactiviteMinutes: config.inactiviteMs / 60_000,
      },
    }),
  );

  app.put("/reglage", async (context) => {
    const lu = await corps(context, schemaReglage);
    if (!lu)
      return context.json({ error: "Indiquez actif : true ou false." }, 400);
    if (lu.actif && !config.actif)
      return context.json(
        { error: "L'apprentissage est coupé sur cette instance." },
        409,
      );
    return context.json({
      reglage: await magasin.definirReglage(context.var.actor.id, lu.actif),
    });
  });

  app.get("/propositions", async (context) =>
    context.json({
      propositions: await magasin.propositions(context.var.actor.id),
    }),
  );

  app.post("/propositions/:id/accepter", async (context) => {
    const lu = await corps(context, schemaAccepter);
    if (!lu)
      return context.json(
        {
          error:
            "Seuls le titre, le résumé, les consignes et la commande se corrigent.",
        },
        400,
      );
    const { slug } = await magasin.accepter(
      acteur(context),
      identifiant(context, "proposition"),
      lu,
    );
    return context.json({ slug });
  });

  app.post("/propositions/:id/refuser", async (context) => {
    await magasin.refuser(
      context.var.actor.id,
      identifiant(context, "proposition"),
    );
    return context.json({ ok: true });
  });

  app.post("/partages/relecture", async (context) => {
    const refus = sansPartage(context);
    if (refus) return refus;
    const lu = await corps(context, schemaRelecture);
    if (!lu)
      return context.json(
        { error: "Envoyez le titre, le résumé et les consignes." },
        400,
      );
    const { commande, ...aRelire } = lu;
    return context.json({ alertes: await magasin.relire(aRelire, commande) });
  });

  app.get("/partages", async (context) => {
    const refus = sansPartage(context);
    if (refus) return refus;
    return context.json({
      demandes: await magasin.mesDemandes(context.var.actor.id),
    });
  });

  app.post("/partages", async (context) => {
    const refus = sansPartage(context);
    if (refus) return refus;
    const lu = await corps(context, schemaDemande);
    if (!lu)
      return context.json(
        {
          error:
            "Envoyez la commande, le titre, le résumé et les consignes, et confirmez que le texte ne contient aucune donnée de mission.",
        },
        400,
      );
    const { slug, confirmation: _confirmation, ...texteFige } = lu;
    return context.json(
      {
        demande: await magasin.demanderPartage(
          acteur(context),
          slug,
          texteFige,
        ),
      },
      201,
    );
  });

  app.delete("/partages/:id", async (context) => {
    const refus = sansPartage(context);
    if (refus) return refus;
    await magasin.retirerDemande(
      context.var.actor.id,
      identifiant(context, "demande"),
    );
    return context.json({ ok: true });
  });

  // --- L'admin ----------------------------------------------------------------------------------

  app.get("/admin/partages", async (context) => {
    const refus = requireAdmin(context) ?? sansPartage(context);
    if (refus) return refus;
    const statut = context.req.query("statut");
    if (statut !== undefined && !STATUTS.includes(statut as StatutPartage))
      return context.json(
        { error: `Statut inconnu : choisissez parmi ${STATUTS.join(", ")}.` },
        400,
      );
    return context.json({
      demandes: await magasin.demandes(statut as StatutPartage | undefined),
    });
  });

  /**
   * Escouade (#630) : les services à choisir à la validation, et les collègues IA qui servent
   * chacun. Vide sans services déclarés.
   */
  app.get("/admin/services", async (context) => {
    const refus = requireAdmin(context) ?? sansPartage(context);
    if (refus) return refus;
    return context.json({ services: await magasin.servicesDuPartage() });
  });

  app.post("/admin/partages/:id/valider", async (context) => {
    const refus = requireAdmin(context) ?? sansPartage(context);
    if (refus) return refus;
    const lu = await corps(context, schemaValider);
    if (!lu)
      return context.json(
        {
          error:
            "Choisissez au moins un collègue IA ; le titre, le résumé et les consignes se corrigent.",
        },
        400,
      );
    const { collegues, ...corrections } = lu;
    return context.json({
      demande: await magasin.validerPartage(
        acteur(context),
        identifiant(context, "demande"),
        {
          ...corrections,
          collegues,
        },
      ),
    });
  });

  app.post("/admin/partages/:id/refuser", async (context) => {
    const refus = requireAdmin(context) ?? sansPartage(context);
    if (refus) return refus;
    const lu = await corps(context, schemaRefuser);
    if (!lu)
      return context.json(
        { error: "Donnez un motif : la personne le lira." },
        400,
      );
    return context.json({
      demande: await magasin.refuserPartage(
        acteur(context),
        identifiant(context, "demande"),
        lu.motif,
      ),
    });
  });

  app.get("/admin/consommation", async (context) => {
    const refus = requireAdmin(context);
    if (refus) return refus;
    return context.json({ consommation: await magasin.consommation() });
  });

  return app;
}
