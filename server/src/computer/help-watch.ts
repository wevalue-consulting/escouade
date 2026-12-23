// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1868) : LA VEILLE D'UNE DEMANDE FAITE SUR L'ORDINATEUR.
 *
 * L'ordinateur est le seul à savoir ce que devient une demande : la main rendue, l'annulation,
 * l'expiration (dix minutes, sans aucun événement), un redémarrage. Le serveur le lui demande, au lieu
 * de croire la requête de la personne, dont la réponse peut se perdre. La fin trouvée met la reprise en
 * file dans la même transaction (`help-resume.ts`).
 *
 * L'ordinateur n'est jamais réveillé pour ça : arrêté, il a perdu la page, et la demande avec.
 */
import type { SecretProblem } from "@openbot/shared/computer-control";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { workItems } from "../db/schema";
import type { WorkItem, WorkQueue } from "../work/queue";
import { journalDeReprise } from "../work/reprise-d-une-attente";
import { type ComputerGateway, HandoffRequestError } from "./gateway";
import { HELP_RESUME_KIND, HELP_WATCH_KIND } from "./help-queue";

/**
 * Comment la demande s'est terminée. Seule `rendue` relance le tour. `mainPerdue` : l'ordinateur s'est
 * arrêté pendant qu'une personne avait la main, et refuse tout tant que personne ne l'a reprise puis
 * rendue. `autre` : la main a été rendue, ou le secret donné, par une autre personne que celle du
 * travail, qui n'agit pas en son nom.
 */
export const FINS = [
  "rendue",
  "annulee",
  "expiree",
  "interrompue",
  "mainPerdue",
  "champDisparu",
  "champRefuse",
  "saisieNonConfirmee",
  "autre",
] as const;
export type Fin = (typeof FINS)[number];
/** Escouade (#1872) : la valeur donnée n'est pas dans le champ, ou rien ne dit qu'elle y est. */
const SAISIE_ECHOUEE = {
  "field-gone": "champDisparu",
  "field-refused": "champRefuse",
  unknown: "saisieNonConfirmee",
} as const satisfies Record<SecretProblem, Fin>;

const veilleSchema = z.object({
  ownerUserId: z.string().min(1),
  botId: z.string().min(1),
  requestId: z.string().min(1),
  demande: z.enum(["aide", "secret"]),
  depuis: z.number(),
  /** La première des lectures manquées de suite. */
  injoignableDepuis: z.number().nullish(),
  threadId: z.string().optional(),
  toolCallId: z.string().optional(),
  /** Escouade (#1871) : le tour arrêté, quand la conversation est seule à l'attendre. */
  runId: z.string().optional(),
});
type Veille = z.infer<typeof veilleSchema>;

/** Une veille ne fait que lire : ce bail couvre un ordinateur lent à répondre. */
const VEILLE_LEASE_MS = 120_000;
const VEILLES_PAR_PASSAGE = 20;
/** Une première lecture vite, puis de moins en moins souvent. */
const attenteAvantRelire = (depuis: number) =>
  Math.min(15_000, Math.max(2_000, (Date.now() - depuis) / 40));
/** Au-delà, un ordinateur qui ne répond plus ne laisse pas le travail en attente. */
export const INJOIGNABLE_MAX_MS = 24 * 60 * 60 * 1000;

type Constat =
  | { fin: Fin }
  | { encore: "ouverte" | "injoignable" }
  /** La personne a pris la main au lieu de remplir le champ : la suite est cette main. */
  | { suite: string };

export function createHelpWatchTick(deps: {
  queue: WorkQueue;
  owner: string;
  database: Database;
  gateway: Pick<ComputerGateway, "seatFor" | "status" | "control"> & {
    provider: Pick<ComputerGateway["provider"], "isolation">;
  };
}): () => Promise<void> {
  const { queue, database, gateway } = deps;

  const regarder = async (veille: Veille): Promise<Constat> => {
    const { ownerUserId, botId, requestId, demande } = veille;
    const seat = await gateway.seatFor(botId, ownerUserId);
    const { state } = await gateway.status(seat);
    if (state === "absent") return { fin: "interrompue" };
    if (state !== "ready") return { encore: "injoignable" };
    // Un ordinateur d'avant #1868 ne dit pas qui a répondu. Celui d'une personne n'est qu'à elle.
    const seule =
      seat.key.kind === "person" && gateway.provider.isolation === "per-person";
    const rendue = (par = seule ? ownerUserId : undefined): Constat => ({
      fin: par === ownerUserId ? "rendue" : "autre",
    });
    if (demande === "secret") {
      const { secretRequest: secret } = await gateway.control(seat);
      // Une autre demande l'a remplacée, ou l'ordinateur a redémarré.
      if (secret?.id !== requestId) return { fin: "interrompue" };
      if (secret.status === "waiting") return { encore: "ouverte" };
      if (secret.status === "supplied") return rendue(secret.by);
      if (secret.status === "taken" && secret.requestId)
        return { suite: secret.requestId };
      if (secret.status === "failed")
        return { fin: SAISIE_ECHOUEE[secret.problem ?? "unknown"] };
      return { fin: secret.status === "expired" ? "expiree" : "interrompue" };
    }
    const { request, recoveryRequired } = await gateway.control(
      seat,
      requestId,
    );
    switch (request?.status) {
      case "waiting":
      case "taken":
        return { encore: "ouverte" };
      case "completed":
        return rendue(request.finishedBy);
      case "cancelled":
        return { fin: "annulee" };
      case "expired":
        return { fin: "expiree" };
      default:
        return { fin: recoveryRequired ? "mainPerdue" : "interrompue" };
    }
  };

  const constater = async (
    item: WorkItem,
    veille: Veille,
  ): Promise<Constat> => {
    try {
      return await regarder(veille);
    } catch (error) {
      // L'ordinateur ne connaît plus cette demande : il a été remis à zéro.
      if (error instanceof HandoffRequestError && error.status === 404)
        return { fin: "interrompue" };
      journalDeReprise("computer-help-watch-error", item.key)(error);
      return { encore: "injoignable" };
    }
  };

  /** La veille finie et la reprise due, ensemble ou pas du tout. */
  const passerLaMain = (item: WorkItem, veille: Veille, fin: Fin) =>
    database.transaction(async (transaction) => {
      const [finie] = await transaction
        .update(workItems)
        .set({
          finishedAt: sql`now()`,
          claimedBy: null,
          leaseUntil: null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(workItems.kind, item.kind),
            eq(workItems.key, item.key),
            eq(workItems.claimedBy, deps.owner),
            isNull(workItems.finishedAt),
          ),
        )
        .returning({ key: workItems.key });
      if (!finie) return;
      const {
        depuis: _depuis,
        injoignableDepuis: _injoignable,
        ...demande
      } = veille;
      await transaction
        .insert(workItems)
        .values({
          kind: HELP_RESUME_KIND,
          key: item.key,
          payload: { ...demande, fin },
        })
        .onConflictDoNothing();
    });

  const veiller = async (item: WorkItem) => {
    const veille = veilleSchema.parse(item.payload);
    const constat = await constater(item, veille);
    if ("fin" in constat) return passerLaMain(item, veille, constat.fin);
    // Compté depuis la première lecture manquée : une main tenue longtemps n'use pas ce délai.
    const injoignableDepuis =
      "encore" in constat && constat.encore === "injoignable"
        ? (veille.injoignableDepuis ?? Date.now())
        : null;
    if (
      injoignableDepuis !== null &&
      Date.now() - injoignableDepuis > INJOIGNABLE_MAX_MS
    )
      return passerLaMain(item, veille, "interrompue");
    await queue.release({
      kind: item.kind,
      key: item.key,
      owner: deps.owner,
      delayMs: attenteAvantRelire(veille.depuis),
      uncounted: true,
      payload: {
        injoignableDepuis,
        ...("suite" in constat
          ? { demande: "aide", requestId: constat.suite }
          : {}),
      },
    });
  };

  return async () => {
    try {
      const items = await queue.claim({
        kind: HELP_WATCH_KIND,
        owner: deps.owner,
        leaseMs: VEILLE_LEASE_MS,
        limit: VEILLES_PAR_PASSAGE,
        // Une veille coupée se refait : elle n'a rien lancé.
        maxAttempts: Number.POSITIVE_INFINITY,
      });
      await Promise.all(
        items.map((item) =>
          veiller(item).catch(
            journalDeReprise("computer-help-watch-error", item.key),
          ),
        ),
      );
    } catch (error) {
      journalDeReprise("computer-help-watch-error", "")(error);
    }
  };
}
