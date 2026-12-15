// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1613 : les phrases du résultat de `find_free_slots`, dans l'agenda CalDAV
 * (`server/src/plugins/caldav.ts`) et dans Outlook (`server/src/plugins/microsoft-graph.ts`).
 *
 * Les connecteurs les écrivent pour le modèle, en anglais, et ce texte ne change pas. Le fil les
 * relit pour les dire à la personne, en français et aux heures de son fuseau
 * (`app/src/lib/plugins/agenda-creneaux.ts`). Écrites une seule fois, ici, pour que les deux bouts
 * ne divergent pas, comme celles des écritures de l'agenda (`agenda-event.ts`, #1524). Un
 * identifiant d'agenda arrive tel que le connecteur l'écrit (échappé pour le Markdown).
 */

/** Une ligne de créneau : début et fin, tels que le connecteur les écrit. */
export const creneauLigne = (debut: string, fin: string) =>
  `- ${debut} → ${fin}`;

// ---------------------------------------------------------------------------------------------
// L'agenda CalDAV.
// ---------------------------------------------------------------------------------------------

/** La tête de la liste des créneaux : durée, agendas comptés, fuseau des heures. */
export const caldavCreneauxTete = (
  minutes: string | number,
  agendas: string,
  zone: string,
) =>
  `Free slots of ${minutes} minutes in calendars ${agendas}, times in ${zone}:`;

export const CALDAV_AUCUN_CRENEAU =
  "No free slot of this length in this window.";

/** Ce qu'un agenda en disponibilités seules dont le serveur n'a rien rendu laisse inconnu. */
export const caldavMuet = (agenda: string) =>
  `the server did not give the busy times of calendar ${agenda} (free/busy only): its availability is unknown`;

export const caldavIllisible = (agenda: string) =>
  `calendar ${agenda} cannot be read by this connector: its availability is unknown`;

export const caldavObjetIllisible = (agenda: string) =>
  `an event of calendar ${agenda} could not be read`;

export const caldavSerieTronquee = (agenda: string) =>
  `a recurring series of calendar ${agenda} has too many occurrences to be unfolded`;

/** La note d'un agenda muet pris par défaut : nommé, non compté. */
export const caldavNoteMuet = (agenda: string) =>
  `Note: ${caldavMuet(agenda)}; it was not counted in these slots.`;

/** Les droits d'un agenda que le connecteur ne lit pas du tout. */
export const CALDAV_NON_LISIBLE = "not readable";

/** La note qui nomme les agendas écartés d'une lecture faite sur tous les agendas. */
export const caldavNoteEcartes = (agendas: readonly string[]) =>
  `Note: calendar${agendas.length > 1 ? "s" : ""} ${agendas.map((a) => `${a} (${CALDAV_NON_LISIBLE})`).join(", ")} ${agendas.length > 1 ? "were" : "was"} not read: availability there is unknown.`;

/** Des disponibilités incertaines : la liste de ce qui n'a pas pu être lu, jointe par « ; ». */
export const caldavIncertain = (causes: string) =>
  `Availability is not certain (${causes}). Do not propose a time.`;

export const CALDAV_HEURE_ILLISIBLE =
  "An event's time could not be read (its time zone is not recognised). Do not propose a time.";

/** Aucun agenda de la personne ne se lit ; `liste` : « id: droits », joints par « ; ». */
export const caldavAucunLisible = (liste: string) =>
  `None of the person's calendars can be read by this connector (${liste}). Availability is unknown: do not propose a time.`;

export const CALDAV_AUCUN_AGENDA =
  "The person has no event calendar on this server.";

/** Un agenda nommé que le connecteur ne lit pas. */
export const caldavNommeIllisible = (agenda: string, droits: string) =>
  `Calendar ${agenda} cannot be read by this connector (${droits}). Availability there is unknown: do not propose a time from it.`;

// ---------------------------------------------------------------------------------------------
// Outlook (Microsoft 365). Les heures sont en UTC : `2026-12-16T08:00:00.000Z`.
// ---------------------------------------------------------------------------------------------

export const OUTLOOK_AUCUN_CRENEAU = "No slot in this window suits everybody.";

export const OUTLOOK_DUREE_TROP_LONGUE =
  "The requested duration does not fit in this window.";

export const OUTLOOK_INCERTAIN =
  "Availability could not be verified for everyone. Do not propose a time.";

/** Ceux dont Outlook n'a pas rendu les disponibilités, joints par « , ». */
export const outlookInconnus = (qui: string) =>
  `Free/busy unknown for: ${qui}.`;

export const OUTLOOK_TROP_D_EVENEMENTS =
  "The calendar has more events than were read. Ask for a shorter window before checking free times.";

/** `detail` : vide, ou « Free/busy unknown for: attendee #1, … » précédé d'une espace. */
export const outlookSansDisponibilites = (detail: string) =>
  `Microsoft 365 did not return usable availability for all requested calendars. Do not propose a time.${detail}`;

export const OUTLOOK_AGENDA_ILLISIBLE =
  "Microsoft 365 returned an unreadable calendar. Availability is not verified. Do not infer free times.";

// ---------------------------------------------------------------------------------------------
// Les arguments, communs aux deux.
// ---------------------------------------------------------------------------------------------

export const FENETRE_ILLISIBLE =
  "start and end must be ISO 8601 date-times with a valid calendar date, Z or an explicit offset, and at most millisecond precision.";

export const FENETRE_A_L_ENVERS = "end must be after start.";

export const fenetreTropLongue = (jours: number | string) =>
  `The window is longer than ${jours} days. Ask for a shorter one.`;

export const CALDAV_DUREE_INVALIDE =
  "durationMinutes must be a whole number from 5 to 480.";

export const OUTLOOK_DUREE_INVALIDE =
  "durationMinutes must be a whole number of minutes between 5 and 480.";
