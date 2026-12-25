// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  DESSIN_SANS_TITRE,
  TOUR_ARRETE,
  TOUR_EN_ECHEC,
} from "@openbot/shared/apercu-du-tour";
import { runReply } from "@openbot/shared/run-reply";
import { and, eq, isNull } from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import { channels, channelThreads, components } from "../db/schema";
import { decodeEntities } from "../responsibilities/email";
import type { TourDuNavigateur } from "../runtime/postgres-agent-runner";
import { ChannelNotFoundError, type ChannelStore } from "./routes";

const RUN_ID_MAX = 64;

/**
 * Escouade (#2202) : L'APERÇU ET LE « NON LU » D'UN TOUR LANCÉ PAR UNE PAGE, ÉCRITS PAR LE SERVEUR.
 *
 * La page les envoyait. Fermée avant la fin d'un long travail, elle n'envoyait rien : la réponse
 * était dans la conversation, et la barre montrait encore la demande, sans « Non lu ». Le serveur les
 * écrit maintenant quand il range le tour (`auxToursDuNavigateur`), page ouverte ou non.
 *
 * Par `recordActivity`, comme tous les autres tours : dans une conversation à plusieurs, la règle de
 * partage de l'aperçu (#1859) s'applique donc ici aussi.
 *
 * Un tour qui attend la personne (une question, une carte) sans avoir rien dit n'écrit rien : c'est
 * « Vous attendent » qui le montre.
 */
export function createApercuDuTour(deps: {
  database: Database;
  channels: Pick<ChannelStore, "recordActivity">;
  /** La personne, ou un rejet si elle n'a plus accès : rien n'est alors écrit en son nom. */
  actorFor: (userId: string) => Promise<AgentActor>;
}): (tour: TourDuNavigateur) => Promise<void> {
  return async (tour) => {
    const text = await texteDuTour(deps.database, tour);
    if (text === null) return;
    // La conversation de cette personne. Un fil sans conversation (groupe, essai) a sa propre écriture.
    const [conversation] = await deps.database
      .select({ id: channels.id })
      .from(channelThreads)
      .innerJoin(
        channels,
        and(
          eq(channels.id, channelThreads.channelId),
          isNull(channels.deletedAt),
        ),
      )
      .where(
        and(
          eq(channelThreads.threadId, tour.threadId),
          eq(channelThreads.userId, tour.ownerId),
        ),
      )
      .limit(1);
    if (!conversation) return;
    try {
      await deps.channels.recordActivity(
        await deps.actorFor(tour.ownerId),
        conversation.id,
        { text, agentId: tour.agentId, at: tour.fini },
        {
          id: `tour:${tour.runId}`,
          // Choisi par la page, et porté par une annonce que Postgres borne : au-delà, sans lui.
          ...(tour.runId.length <= RUN_ID_MAX ? { tour: tour.runId } : {}),
        },
      );
    } catch (error) {
      // Quittée ou supprimée pendant le tour : plus personne à prévenir.
      if (!(error instanceof ChannelNotFoundError)) throw error;
    }
  };
}

/** Ce que la barre dit de ce tour, ou `null` s'il n'a rien dit. */
async function texteDuTour(
  database: Database,
  tour: TourDuNavigateur,
): Promise<string | null> {
  // Avant ses mots : un début de réponse passerait pour la réponse.
  if (tour.arrete) return TOUR_ARRETE;
  if (tour.enEchec) return TOUR_EN_ECHEC;
  const noms = new Map(
    (
      await database
        .select({
          name: components.name,
          title: components.title,
          kind: components.kind,
        })
        .from(components)
    ).map(({ name, title, kind }) => [
      name,
      kind === "decision" ? null : title,
    ]),
  );
  return (
    runReply(tour.messages, tour.recus, {
      titreDe: (name) => noms.get(name),
      titreDuHtml,
      sansTitre: DESSIN_SANS_TITRE,
    })?.text ?? null
  );
}

/**
 * Le premier titre d'une interface écrite par le collègue IA, ou celui de sa page : le même que la
 * page lirait. Lu dans le texte, sans rien exécuter ni charger.
 */
export function titreDuHtml(html: string): string | null {
  const titres: string[] = [];
  let page = "";
  new HTMLRewriter()
    .on("h1, h2, h3", {
      element() {
        titres.push("");
      },
      text({ text }) {
        titres[titres.length - 1] += text;
      },
    })
    .on("title", {
      text({ text }) {
        page += text;
      },
    })
    .transform(html);
  const enLigne = (texte: string) =>
    decodeEntities(texte).replace(/\s+/g, " ").trim();
  return enLigne(titres[0] ?? "") || enLigne(page) || null;
}
