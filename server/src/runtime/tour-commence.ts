// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2012) : la trace d'un tour commencé, écrite avant sa fin.
 *
 * Un tour ne s'écrit en base qu'une fois fini. Le serveur arrêté pendant qu'il tourne, par une mise à
 * jour ou une panne, la demande de la personne disparaissait avec lui. Dès qu'un tour du navigateur
 * commence, sa demande entre donc dans la conversation enregistrée, et sa ligne de
 * `local_thread_runs` porte cette marque à la place de ses événements. La fin du tour la remplace.
 * Une marque encore là au démarrage suivant est celle d'un tour que l'arrêt a coupé.
 */
import { type BaseEvent, EventType } from "@ag-ui/client";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

const TOUR_COMMENCE = "escouade.tour-commence";

/** Ce que le collègue IA dit au retour. Une seule phrase : un aperçu ne garde que la dernière. */
export const TOUR_COUPE_LINE =
  "Ma réponse a été interrompue par un arrêt du serveur, et ce que j'avais commencé est peut-être déjà fait : vérifiez avant de me le redemander.";

/** L'identifiant de l'avis d'un tour coupé : le même tour ne le dit qu'une fois. */
export const avisDuTourCoupe = (runId: string) => `tour-coupe:${runId}`;

type Tour = { threadId: string; runId: string };

/** Les événements d'un tour commencé. Un écran qui les rejoue y lit un tour, sans rien de plus. */
export const tourCommence = ({ threadId, runId }: Tour): BaseEvent[] =>
  [
    { type: EventType.RUN_STARTED, threadId, runId },
    { type: EventType.CUSTOM, name: TOUR_COMMENCE, value: {} },
  ] as BaseEvent[];

/** Les mêmes, une fois l'arrêt constaté : le tour est clos, et n'est plus relu au démarrage. */
export const tourCoupe = (tour: Tour): BaseEvent[] =>
  [
    ...tourCommence(tour),
    { type: EventType.RUN_FINISHED, ...tour },
  ] as BaseEvent[];

/** Vrai pour une ligne qui ne porte que la marque : le tour n'a rien enregistré, coupé ou non. */
export const sansSuite = (events: SQLWrapper): SQL =>
  sql`${events} @> ${JSON.stringify([{ name: TOUR_COMMENCE }])}::text::jsonb`;

/**
 * Vrai pour un tour resté commencé. Les événements d'un tour fini peuvent peser des mégaoctets : leur
 * taille, lue sans les déplier, écarte presque toutes les lignes avant de regarder dedans. Le `case`
 * impose cet ordre à Postgres.
 */
export const resteCommence = (events: SQLWrapper): SQL =>
  sql`case when pg_column_size(${events}) < 2000 then ${sansSuite(events)} and not ${events} @> ${JSON.stringify([{ type: EventType.RUN_FINISHED }])}::text::jsonb else false end`;
