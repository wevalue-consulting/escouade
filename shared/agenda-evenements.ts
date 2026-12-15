// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1614 : les phrases du résultat de `list_events` et de `list_calendars`, dans l'agenda CalDAV
 * (`server/src/plugins/caldav.ts`), et de `list_events` dans Outlook
 * (`server/src/plugins/microsoft-graph.ts`).
 *
 * Les connecteurs les écrivent pour le modèle, en anglais, et ce texte ne change pas. Le fil les
 * relit pour les dire à la personne, en français et aux heures de son fuseau
 * (`app/src/lib/plugins/agenda-evenements.ts`). Écrites une seule fois, ici, comme celles des
 * créneaux libres (`agenda-creneaux.ts`, #1613). Une valeur arrive telle que le connecteur l'écrit
 * (échappée pour le Markdown).
 */

/** Ce qui sépare les parties d'une ligne d'événement. */
export const SEPARATEUR = " · ";

// ---------------------------------------------------------------------------------------------
// L'agenda CalDAV : `list_events`.
// ---------------------------------------------------------------------------------------------

/** La tête de la liste : période, fuseau des heures, agendas lus. */
export const caldavEvenementsTete = (
  debut: string,
  fin: string,
  zone: string,
  agendas: string,
) =>
  `Events from ${debut} to ${fin}, times in ${zone}, in calendars ${agendas}.`;

/** Le début et la fin d'un événement, ou d'une période occupée. */
export const caldavPlage = (debut: string, fin: string) => `${debut} → ${fin}`;

export const CALDAV_HEURE_INCONNUE =
  "time unreadable (its time zone is not recognised)";

/** Un événement d'une journée entière : `2026-12-16 (all day)`. */
export const caldavJournee = (jour: string) => `${jour} (all day)`;

/** Un événement de plusieurs journées entières. */
export const caldavJournees = (premier: string, dernier: string) =>
  `${premier} → ${dernier} (all day)`;

export const CALDAV_PRIVE = "busy (private event: no details)";

export const CALDAV_SANS_TITRE = "(no title)";

export const caldavDansAgenda = (agenda: string) => `calendar ${agenda}`;

export const CALDAV_SERIE = "occurrence of a recurring series";

/** Une occurrence déplacée : `heure` est celle que la série lui donnait. */
export const caldavSerieDeplacee = (heure: string) =>
  `${CALDAV_SERIE}, moved from ${heure}`;

export const CALDAV_UNIQUE = "single event";

export const CALDAV_ANNULE = "cancelled (not busy)";

export const CALDAV_LIBRE = "shown as free";

export const CALDAV_PROVISOIRE = "tentative";

export const caldavLieu = (lieu: string) => `at ${lieu}`;

export const caldavOrganisateur = (qui: string) => `organiser ${qui}`;

/** Les invités montrés, joints par « , », et le nombre de ceux qui ne le sont pas. */
export const caldavInvites = (montres: string, reste: number) =>
  `attendees: ${montres}${reste > 0 ? ` and ${reste} more` : ""}`;

export const caldavNotes = (notes: string) => `notes: ${notes}`;

export const caldavUid = (uid: string) => `uid ${uid}`;

/** Une période occupée d'un agenda en disponibilités seules. */
export const CALDAV_OCCUPE_SANS_DETAIL = "busy (free/busy only: no details)";

/** Le genre d'une période occupée, quand ce n'est pas `busy`. */
export const CALDAV_INDISPONIBLE = "unavailable";

export const caldavEvenementsCoupes = (montres: number, total: number) =>
  `Only the first ${montres} of ${total} occurrences are shown: ask for a shorter period.`;

/** Une note sous la liste : ce qui n'a pas pu être lu (phrases de `agenda-creneaux.ts`). */
export const caldavNote = (texte: string) => `Note: ${texte}.`;

export const CALDAV_AUCUN_EVENEMENT_LU =
  "No event found where this period could be read: see the notes below.";

export const CALDAV_AUCUN_EVENEMENT = "No event in this period.";

// ---------------------------------------------------------------------------------------------
// L'agenda CalDAV : `list_calendars`, et les refus communs à `list_events` et `find_free_slots`.
// ---------------------------------------------------------------------------------------------

export const caldavAgendasTete = (zone: string) =>
  `The person's calendars. Times are shown and written in ${zone}.`;

export const caldavAgendaLigne = (id: string, nom: string, droits: string) =>
  `- ${id}${SEPARATEUR}${nom}${SEPARATEUR}${droits}`;

/** Les droits d'un agenda (le cas « not readable » est `CALDAV_NON_LISIBLE`, `agenda-creneaux.ts`). */
export const CALDAV_DISPONIBILITES_SEULES =
  "free/busy only: only its busy times are read, without any detail";

export const CALDAV_LECTURE_SEULE =
  "read only: no entry can be created here; offer an .ics file to import instead";

export const CALDAV_ECRITURE_INCONNUE =
  "readable; the server does not say whether entries can be created";

export const CALDAV_LECTURE_ECRITURE = "read and write";

export const CALDAV_AGENDA_ATTENDU =
  "calendar must be a calendar id from list_calendars.";

export const caldavAgendaInconnu = (id: string) =>
  `No calendar of the person has the id ${id}. Call list_calendars.`;

export const CALDAV_AGENDAS_ATTENDUS =
  "calendars must list 1 to 20 calendar ids from list_calendars.";

// ---------------------------------------------------------------------------------------------
// Outlook (Microsoft 365) : `list_events`. Les heures sont en UTC.
// ---------------------------------------------------------------------------------------------

/** Les heures d'un événement, telles que Graph les rend en UTC, sans le `Z`. */
export const outlookPlage = (debut: string, fin: string) =>
  `${debut}Z → ${fin}Z`;

export const outlookLieu = (lieu: string) => `at ${lieu}`;

export const outlookOrganisateur = (qui: string) => `organizer ${qui}`;

/** `showAs` de Graph : free, tentative, busy, oof, workingElsewhere, unknown. */
export const outlookAffiche = (comme: string) => `shown as ${comme}`;

export const OUTLOOK_ANNULE = "cancelled";

export const outlookInvites = (qui: string) => `attendees: ${qui}`;

export const outlookId = (id: string) => `id: ${id}`;

export const OUTLOOK_PLUS_D_EVENEMENTS =
  "[more events exist in this window: ask for a shorter one]";
