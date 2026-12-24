// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createHash } from "node:crypto";
import {
  AGENDA_ENVOI_INCONNU,
  agendaAImporter,
  agendaDejaInscrite,
  agendaEcritureRefusee,
  agendaInscrite,
  agendaLectureSeule,
  agendaLigneEntree,
  agendaReference,
} from "@openbot/shared/agenda-event";
import {
  avecPartieCreneaux,
  CALDAV_AUCUN_AGENDA,
  CALDAV_AUCUN_CRENEAU,
  CALDAV_DUREE_INVALIDE,
  CALDAV_HEURE_ILLISIBLE,
  CALDAV_NON_LISIBLE,
  caldavAucunLisible,
  caldavCreneauxTete,
  caldavIllisible,
  caldavIncertain,
  caldavMuet,
  caldavNommeIllisible,
  caldavNoteEcartes,
  caldavNoteMuet,
  caldavObjetIllisible,
  caldavSerieTronquee,
  creneauLigne,
  type ManqueCreneaux,
  type PartieCreneaux,
} from "@openbot/shared/agenda-creneaux";
import {
  CALDAV_AGENDA_ATTENDU,
  CALDAV_AGENDAS_ATTENDUS,
  CALDAV_ANNULE,
  CALDAV_AUCUN_EVENEMENT,
  CALDAV_AUCUN_EVENEMENT_LU,
  CALDAV_DISPONIBILITES_SEULES,
  CALDAV_ECRITURE_INCONNUE,
  CALDAV_HEURE_INCONNUE,
  CALDAV_LECTURE_ECRITURE,
  CALDAV_LECTURE_SEULE,
  CALDAV_LIBRE,
  CALDAV_OCCUPE_SANS_DETAIL,
  CALDAV_PRIVE,
  CALDAV_PROVISOIRE,
  CALDAV_SANS_TITRE,
  CALDAV_SERIE,
  CALDAV_UNIQUE,
  caldavAgendaInconnu,
  caldavAgendaLigne,
  caldavAgendasTete,
  caldavDansAgenda,
  caldavEvenementsCoupes,
  caldavEvenementsTete,
  caldavInvites,
  caldavJournee,
  caldavJournees,
  caldavLieu,
  caldavNote,
  caldavNotes,
  caldavOrganisateur,
  caldavPlage,
  caldavSerieDeplacee,
  caldavUid,
  type DroitsAgenda,
  type EvenementAgenda,
  type ManqueAgenda,
  avecPartieAgenda,
  SEPARATEUR,
} from "@openbot/shared/agenda-evenements";
import { type AgendaName, APPROVAL_PREVIEW_CHARS } from "../approvals/types";
import { cleanText, surUneLigne } from "../documents/pdf-text";
import { type AccesAgenda, accesAgendaDe } from "./agenda-coffre";
import {
  agendaFermePourLeModele,
  type ConfigurationAgenda,
} from "./agenda-config";
import { entreeFinie, refusDatePassee } from "./agenda-date-passee";
import { appelArrete } from "./arret-des-appels";
import {
  type Agenda,
  agendas,
  autorisationBasic,
  type Connexion,
  type Decouverte,
  decouvrir,
  deposer,
  disponibilites,
  EchecCalDav,
  lireObjetDav,
  objets,
  objetsDeUid,
} from "./caldav-client";
import {
  decalage,
  evenementIcs,
  lireDisponibilites,
  lireObjet,
  MAX_ITERATIONS_PAR_LECTURE,
  murDe,
  type Occurrence,
  type PeriodeOccupee,
  relireEvenement,
} from "./caldav-ics";
import { agendaFor, agendaSetupCause } from "./catalogue";
import { markdownBlockStart, markdownText } from "./markdown-link";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import { estAdresseNue } from "./messagerie-coffre";
import { freeSlots, timeWindow } from "./microsoft-graph";
import { PluginRefusedError } from "./plugin-store/model";

/**
 * L'agenda de l'organisation par CalDAV (#1051) : le serveur d'outils de l'application `agenda`,
 * hébergé dans le processus, comme la messagerie.
 *
 * Un connecteur générique : OX App Suite (La Suite de l'État, mot de passe d'application `caldav`),
 * Calendars (Suite territoriale, SabreDAV, jeton de « channel »), et tout serveur CalDAV (RFC 4791).
 * L'adresse est relue dans la configuration à chaque appel (`agenda-config.ts`) ; l'accès de la
 * personne de la session dans le coffre (`agenda-coffre.ts`), jamais celui d'une autre.
 *
 * LIRE. `list_calendars`, `list_events` (les occurrences d'une période, séries dépliées ici,
 * `caldav-ics.ts`), `find_free_slots`. Un événement dont la classe n'est pas publique ne remonte
 * qu'en créneau occupé. Un agenda dont la personne ne voit que les disponibilités (`read-free-busy`
 * seul : celui d'un collègue, d'une salle) est lu par un `free-busy-query` (#1330) : ses périodes
 * occupées, sans rien d'autre, que le serveur calcule lui-même.
 *
 * ÉCRIRE, après la carte, à chaque fois (`alwaysAsk`) : `create_reminder` (sans invité, aucune
 * invitation) et `create_invitation` (avec invités : le serveur peut envoyer l'invitation dès la
 * création). Pour ne jamais créer deux fois :
 * - l'UID est tiré de la personne, de l'agenda, du genre, des instants, de l'objet et des invités :
 *   la même demande rejouée porte la même référence ;
 * - le dépôt se fait par `PUT` avec `If-None-Match: *` : un objet déjà là n'est jamais écrasé, et
 *   le serveur ne renvoie aucune invitation ;
 * - après le dépôt, l'objet est relu et comparé à ce qui a été validé.
 * Un agenda en lecture seule n'est pas écrit : le résultat donne un `.ics` à importer. Un
 * chevauchement est refusé avant la carte, puis de nouveau au moment d'écrire (un événement apparu
 * depuis la proposition), sauf si la personne l'a accepté (`overlapAccepted`, montré sur la carte).
 *
 * Les descriptions et les résultats sont écrits pour le modèle, en anglais comme ceux des autres
 * connecteurs ; les refus et les échecs, en français.
 */

const MAX_LISTED = 200;
const MAX_TITLE = 200;
const MAX_LOCATION = 200;
const MAX_ATTENDEES = 20;
const MAX_NOTES = 300;

const WINDOW = {
  start: {
    type: "string",
    description:
      "Start of the period, ISO 8601 with a UTC offset (e.g. 2026-12-14T08:00:00+01:00).",
  },
  end: {
    type: "string",
    description:
      "End of the period, ISO 8601 with a UTC offset, at most 62 days after start.",
  },
} as const;

const MAX_CHECKED = 20;

const WRITE_FIELDS = {
  calendar: {
    type: "string",
    description: "The calendar's id, as list_calendars gives it.",
  },
  title: { type: "string", description: "The entry's title, one line." },
  start: {
    type: "string",
    description:
      "Start, ISO 8601 with the calendar time zone's own UTC offset on that date (e.g. 2026-12-18T10:00:00+01:00 in Europe/Paris in winter, +02:00 in summer).",
  },
  end: {
    type: "string",
    description: "End, same form as start, after start.",
  },
  location: { type: "string", description: "Where, one line. Optional." },
  description: {
    type: "string",
    description: `Notes, at most ${APPROVAL_PREVIEW_CHARS} characters. Optional.`,
  },
  overlapAccepted: {
    type: "boolean",
    description:
      "Set to true only after the person accepted that this entry overlaps the busy times you showed them.",
  },
  checkCalendars: {
    type: "array",
    items: { type: "string" },
    description: `Free/busy-only calendars from list_calendars (a colleague's, a room's) whose busy times this entry must not overlap either, at most ${MAX_CHECKED}. Only the ones the person named. Optional: the person's readable calendars are always checked.`,
  },
} as const;

/*
 * #1051 : demander plutôt qu'inventer. Mesuré le 14 décembre 2026 avec le modèle du pilote (série
 * `agenda-caldav-1051`) : avec « et qui est responsable » pour tout appel, il demandait un
 * responsable pour le rappel personnel que la personne venait de dicter, et cherchait dans l'agenda
 * qui est responsable d'un marché. Le responsable n'est demandé que pour l'échéance d'un autre.
 */
const ASK_FIRST =
  "Only call it once the person has given the day, the time, the duration and the calendar; if one is missing or unclear, ask: never pick a date or a time yourself. When the person asks for their own reminder or their own deadline, they are the one responsible. When the deadline or the meeting is someone else's and that person is not named, ask who: never pick a person yourself, and do not look for one in the calendar, which does not say who is responsible for what.";

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "list_calendars",
    description:
      "List the person's calendars on the organisation's calendar server (CalDAV): each calendar's id and name, whether its events can be read or only its busy times (free/busy only, often a colleague's or a room's calendar), whether an entry can be created in it, and the time zone of the times shown. Reads only.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "list_events",
    description:
      "List the events of the person's calendars between two times (at most 62 days): each occurrence of a recurring series separately, with its time in the calendar's time zone and UTC offset, whether it is part of a series, moved or cancelled. Private events show only as busy, without any detail; so do the busy periods of free/busy-only calendars, the only thing the server gives for them. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        ...WINDOW,
        calendar: {
          type: "string",
          description:
            "One calendar's id from list_calendars. Default: every calendar the person can read, free/busy-only ones included.",
        },
      },
      required: ["start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "find_free_slots",
    description:
      "Propose time slots when the person is free in their calendars, within a window you choose (keep it inside working hours). Cancelled events and events shown as free do not count; private events and the busy periods of free/busy-only calendars count as busy. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        ...WINDOW,
        durationMinutes: {
          type: "integer",
          minimum: 5,
          maximum: 480,
          description: "Length in whole minutes, 5 to 480.",
        },
        calendars: {
          type: "array",
          items: { type: "string" },
          description:
            "Calendar ids from list_calendars. Default: every calendar the person can read, free/busy-only ones included.",
        },
      },
      required: ["start", "end", "durationMinutes"],
      additionalProperties: false,
    },
  },
  {
    name: "create_reminder",
    description: `Write an entry in one of the person's own calendars WITHOUT attendees: a personal reminder of a deadline, or a block of time. Nobody else is invited and no invitation is sent. The person approves each entry on a card first. ${ASK_FIRST} If the slot overlaps a busy time, the call is refused before the card: show the overlap to the person, and call again with overlapAccepted only if they accept it. Calling again with the same details never creates a second entry.`,
    inputSchema: {
      type: "object",
      properties: { ...WRITE_FIELDS },
      required: ["calendar", "title", "start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "create_invitation",
    description: `Create an event WITH attendees in one of the person's calendars, the person being the organiser. The calendar server may send the invitation to the attendees as soon as the event is created, so the person approves each one on a card first and must read all of it: at most ${MAX_ATTENDEES} attendees and ${APPROVAL_PREVIEW_CHARS} characters of notes. ${ASK_FIRST} Only invite the people the person asked to invite. If the slot overlaps a busy time, the call is refused before the card: show the overlap to the person, and call again with overlapAccepted only if they accept it. Calling again with the same details never sends a second invitation.`,
    inputSchema: {
      type: "object",
      properties: {
        ...WRITE_FIELDS,
        attendees: {
          type: "array",
          items: { type: "string" },
          description: `Attendees' bare email addresses (name@domain), 1 to ${MAX_ATTENDEES}.`,
        },
      },
      required: ["calendar", "title", "start", "end", "attendees"],
      additionalProperties: false,
    },
  },
]);

type Connection = {
  url: string;
  token?: string;
  actorId?: string;
  signal?: AbortSignal;
};
type Environment = Record<string, string | undefined>;

export const listNeedsCredential = false;
export const listIsThisCode = true;

export async function listTools(_connection?: Connection): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({ ...tool }));
}

const RIEN = "Rien n'a été lu ni inscrit.";

/** Un refus du déploiement : le magasin met `Refused.` devant, et la carte n'est pas montrée. */
const refuser = (message: string): never => {
  throw new PluginRefusedError(message, null);
};

const erreur = (text: string, definitive = true): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
  ...(definitive ? { definitive: true as const } : {}),
});

function configurationOuRefus(environment: Environment): ConfigurationAgenda {
  const configuration = agendaFor(environment);
  if (configuration) return configuration;
  return refuser(
    agendaFermePourLeModele(
      agendaSetupCause(environment) ?? "sa configuration manque.",
    ),
  );
}

async function accesPour(personne: string | undefined): Promise<AccesAgenda> {
  if (!personne?.trim())
    return refuser(
      `L'agenda s'ouvre au nom de la personne qui parle au collègue IA, et cet appel n'est attribué à personne. ${RIEN}`,
    );
  const acces = await accesAgendaDe(personne.trim()).catch(() =>
    refuser(
      `L'accès de cette personne à l'agenda ne se lit pas dans le coffre du déploiement : l'exploitant le pose de nouveau. ${RIEN}`,
    ),
  );
  if (acces === "coffre-absent")
    return refuser(
      `Le coffre de l'agenda n'est pas branché sur ce serveur. ${RIEN}`,
    );
  if (!acces)
    return refuser(
      `Aucun accès à l'agenda n'est enregistré pour cette personne dans le coffre du déploiement : l'exploitant le pose (guide des administrateurs, « Brancher l'agenda (CalDAV) »). ${RIEN}`,
    );
  return acces;
}

function connexionDe(
  configuration: ConfigurationAgenda,
  acces: AccesAgenda,
  signal: AbortSignal | undefined,
): Connexion {
  return {
    base: configuration.url,
    autorisation: autorisationBasic(acces.identifiant, acces.motDePasse),
    ...(signal ? { signal } : {}),
    ...(fetchDeTest ? { fetch: fetchDeTest } : {}),
  };
}

let fetchDeTest: typeof fetch | undefined;
/** Pour les tests : un `fetch` à la place de celui du processus. */
export function installerFetchAgenda(remplacant: typeof fetch | undefined) {
  fetchDeTest = remplacant;
}

/** Ce que dit un échec, sans rien recopier du serveur. */
function echecDe(error: EchecCalDav, ecriture: boolean): McpCallResult {
  switch (error.genre) {
    case "acces":
      return erreur(
        `${error.message} L'exploitant remplace l'accès dans le coffre. ${ecriture ? "Rien n'a été inscrit." : "Rien n'a été lu."}`,
      );
    case "annule":
      return appelArrete("L'agenda");
    case "reseau":
    case "delai":
      return erreur(
        `${error.message} ${ecriture ? "Rien n'a été inscrit." : "Rien n'a été lu."}`,
        false,
      );
    default:
      return erreur(
        `${error.message} ${ecriture ? "Rien n'a été inscrit." : "Rien n'a été lu."}`,
      );
  }
}

// ---------------------------------------------------------------------------------------------
// L'affichage, pour le modèle.
// ---------------------------------------------------------------------------------------------

function offsetText(ms: number, zone: string): string {
  const minutes = Math.round(decalage(ms, zone) / 60_000);
  const signe = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${signe}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

const deux = (n: number) => String(n).padStart(2, "0");

/** `2026-10-26T14:00+01:00` : l'heure murale de l'agenda et son décalage. */
export function heureLocale(ms: number, zone: string): string {
  const m = murDe(ms, zone);
  const secondes = m.second ? `:${deux(m.second)}` : "";
  return `${m.year}-${deux(m.month)}-${deux(m.day)}T${deux(m.hour)}:${deux(m.minute)}${secondes}${offsetText(ms, zone)}`;
}

function jourLocal(ms: number, zone: string): string {
  const m = murDe(ms, zone);
  return `${m.year}-${deux(m.month)}-${deux(m.day)}`;
}

/** Un texte écrit par un tiers, sur une ligne, borné, son Markdown échappé. */
function champ(valeur: string | undefined, max: number): string | undefined {
  const texte = champBrut(valeur, max);
  return texte === undefined ? undefined : markdownText(texte);
}

/**
 * Le même, sans échappement : la carte l'affiche en texte (#1904). `toWellFormed` : une coupe au
 * milieu d'un emoji laisserait une moitié de caractère, que `jsonb` refuse.
 */
function champBrut(
  valeur: string | undefined,
  max: number,
): string | undefined {
  if (!valeur) return undefined;
  const ligne = surUneLigne(cleanText(valeur)).trim();
  if (!ligne) return undefined;
  return ligne.length > max
    ? `${ligne.slice(0, max).toWellFormed().trimEnd()}…`
    : ligne;
}

function nomAgenda(agenda: Agenda): string {
  return champ(agenda.nom, 100) ?? markdownText(agenda.id);
}

/**
 * Une ligne de la liste, faite de champs déjà échappés chacun une fois (`champ`, `markdownText`) :
 * rien n'y est échappé une seconde fois, et le tiret de la liste reste un tiret (#1632). Seul un
 * début de bloc en tête du contenu reçoit sa barre oblique.
 */
function elementDeListe(parts: string[]): string {
  return `- ${markdownBlockStart(parts.join(SEPARATEUR))}`;
}

function ligneOccurrence(
  o: Occurrence & { agenda: Agenda },
  zone: string,
): string {
  const parts: string[] = [];
  if (o.start === null || o.end === null) parts.push(CALDAV_HEURE_INCONNUE);
  else if (o.allDay) {
    const dernier = jourLocal(Math.max(o.start, o.end - 1), zone);
    const premier = jourLocal(o.start, zone);
    parts.push(
      premier === dernier
        ? caldavJournee(premier)
        : caldavJournees(premier, dernier),
    );
  } else
    parts.push(
      caldavPlage(heureLocale(o.start, zone), heureLocale(o.end, zone)),
    );
  if (o.private) parts.push(CALDAV_PRIVE);
  else parts.push(champ(o.summary, MAX_TITLE) ?? CALDAV_SANS_TITRE);
  parts.push(caldavDansAgenda(markdownText(o.agenda.id)));
  if (o.series)
    parts.push(
      o.moved && typeof o.recurrenceId === "number"
        ? caldavSerieDeplacee(heureLocale(o.recurrenceId, zone))
        : CALDAV_SERIE,
    );
  else parts.push(CALDAV_UNIQUE);
  if (o.cancelled) parts.push(CALDAV_ANNULE);
  else if (o.transparent) parts.push(CALDAV_LIBRE);
  else if (o.tentative) parts.push(CALDAV_PROVISOIRE);
  if (!o.private) {
    const lieu = champ(o.location, MAX_LOCATION);
    if (lieu) parts.push(caldavLieu(lieu));
    const organisateur = champ(o.organizer, 120);
    if (organisateur) parts.push(caldavOrganisateur(organisateur));
    if (o.attendees?.length) {
      const montres = o.attendees
        .slice(0, 10)
        .map((a) => champ(a, 120))
        .filter((a): a is string => !!a);
      const reste = o.attendees.length - montres.length;
      parts.push(caldavInvites(montres.join(", "), reste));
    }
    const notes = champ(o.description, MAX_NOTES);
    if (notes) parts.push(caldavNotes(notes));
  }
  parts.push(caldavUid(champ(o.uid, 120) ?? "(none)"));
  return elementDeListe(parts);
}

/**
 * #1614 : le même événement, pour la partie structurée de l'écran (`shared/agenda-evenements.ts`).
 * Les mêmes valeurs que {@link ligneOccurrence}, avec les mêmes bornes, chacune à sa place : un lieu
 * qui imite un autre champ reste un lieu. L'uid n'y est pas : l'écran ne le montre pas.
 */
function evenementDe(
  o: Occurrence & { agenda: Agenda },
  zone: string,
): EvenementAgenda {
  const e: EvenementAgenda = {};
  if (o.start === null || o.end === null) e.heureIllisible = true;
  else if (o.allDay) {
    const premier = jourLocal(o.start, zone);
    const dernier = jourLocal(Math.max(o.start, o.end - 1), zone);
    e.jour = premier;
    if (dernier !== premier) e.dernierJour = dernier;
  } else {
    e.debut = heureLocale(o.start, zone);
    e.fin = heureLocale(o.end, zone);
  }
  if (o.private) e.prive = true;
  else {
    const objet = champ(o.summary, MAX_TITLE);
    if (objet) e.objet = objet;
  }
  e.agenda = markdownText(o.agenda.id);
  if (o.series) {
    e.serie = true;
    if (o.moved && typeof o.recurrenceId === "number")
      e.deplaceDe = o.recurrenceAllDay
        ? { jour: jourLocal(o.recurrenceId, zone) }
        : { debut: heureLocale(o.recurrenceId, zone) };
  }
  if (o.cancelled) e.annule = true;
  else if (o.transparent) e.affichage = "free";
  else if (o.tentative) e.affichage = "tentative";
  if (!o.private) {
    const lieu = champ(o.location, MAX_LOCATION);
    if (lieu) e.lieu = lieu;
    const organisateur = champ(o.organizer, 120);
    if (organisateur) e.organisateur = organisateur;
    if (o.attendees?.length) {
      const montres = o.attendees
        .slice(0, 10)
        .map((a) => champ(a, 120))
        .filter((a): a is string => !!a);
      const reste = o.attendees.length - montres.length;
      if (montres.length) e.invites = montres;
      if (reste > 0) e.invitesEnPlus = reste;
    }
    const notes = champ(o.description, MAX_NOTES);
    if (notes) e.notes = notes;
  }
  return e;
}

// ---------------------------------------------------------------------------------------------
// Les lectures.
// ---------------------------------------------------------------------------------------------

type Session = {
  configuration: ConfigurationAgenda;
  acces: AccesAgenda;
  cx: Connexion;
  decouverte: Decouverte;
  agendas: Agenda[];
};

async function ouvrir(
  environment: Environment,
  personne: string | undefined,
  signal: AbortSignal | undefined,
): Promise<Session> {
  const configuration = configurationOuRefus(environment);
  const acces = await accesPour(personne);
  const cx = connexionDe(configuration, acces, signal);
  const decouverte = await decouvrir(cx);
  return {
    configuration,
    acces,
    cx,
    decouverte,
    agendas: await agendas(cx, decouverte.dossier),
  };
}

function agendaNomme(session: Session, id: unknown): Agenda | string {
  if (typeof id !== "string" || !id.trim()) return CALDAV_AGENDA_ATTENDU;
  const trouve = session.agendas.find((a) => a.id === id.trim());
  return trouve ?? caldavAgendaInconnu(idInconnu(id));
}

/** L'identifiant demandé qu'aucun agenda ne porte, tel que le refus le redit. */
const idInconnu = (id: string) => markdownText(surUneLigne(id).slice(0, 100));

type Periode = PeriodeOccupee & { agenda: Agenda };

type Lues = {
  occurrences: (Occurrence & { agenda: Agenda })[];
  /** Les périodes occupées des agendas en disponibilités seules (#1330), sans aucun détail. */
  periodes: Periode[];
  /**
   * Ce qui empêche de dire les disponibilités : un dépliage borné, un objet illisible, un agenda
   * que ce connecteur ne lit pas.
   */
  incertitudes: string[];
  /** #1614 : les mêmes, pour la partie structurée de l'écran. */
  manques: ManqueAgenda[];
  /**
   * Les agendas en disponibilités seules dont le serveur n'a pas rendu les disponibilités (refus,
   * réponse illisible). Nommés par la personne, ils empêchent de dire un créneau libre ; pris par
   * défaut avec tous les autres, ils ne sont qu'une note (revue de la PR 1361).
   */
  muets: Agenda[];
};

/** Ce qu'un agenda muet laisse inconnu, pour le modèle. */
const texteMuet = (agenda: Agenda) => caldavMuet(markdownText(agenda.id));

async function lire(
  session: Session,
  choisis: Agenda[],
  debut: number,
  fin: number,
): Promise<Lues> {
  const lues: Lues = {
    occurrences: [],
    periodes: [],
    incertitudes: [],
    manques: [],
    muets: [],
  };
  // Un seul budget de dépliage pour toute la lecture, quel que soit le nombre d'objets.
  const budget = { restant: MAX_ITERATIONS_PAR_LECTURE };
  for (const agenda of choisis) {
    if (!agenda.lecture) {
      if (!agenda.disponibilitesSeules) {
        lues.incertitudes.push(caldavIllisible(markdownText(agenda.id)));
        lues.manques.push({
          cause: "illisible",
          agenda: markdownText(agenda.id),
        });
        continue;
      }
      const reponse = await disponibilites(session.cx, agenda.url, debut, fin);
      const periodes =
        reponse === null ? null : lireDisponibilites(reponse, debut, fin);
      if (!periodes) {
        lues.muets.push(agenda);
        continue;
      }
      for (const p of periodes) lues.periodes.push({ ...p, agenda });
      continue;
    }
    for (const objet of await objets(session.cx, agenda.url, debut, fin)) {
      const lu = lireObjet(
        objet.ics,
        debut,
        fin,
        session.configuration.fuseau,
        budget,
      );
      if (!lu) {
        lues.incertitudes.push(caldavObjetIllisible(markdownText(agenda.id)));
        lues.manques.push({ cause: "objet", agenda: markdownText(agenda.id) });
        continue;
      }
      if (lu.tronquee) {
        lues.incertitudes.push(caldavSerieTronquee(markdownText(agenda.id)));
        lues.manques.push({ cause: "serie", agenda: markdownText(agenda.id) });
      }
      for (const o of lu.occurrences) lues.occurrences.push({ ...o, agenda });
    }
  }
  lues.occurrences.sort(
    (a, b) =>
      (a.start ?? Number.NEGATIVE_INFINITY) -
      (b.start ?? Number.NEGATIVE_INFINITY),
  );
  lues.periodes.sort((a, b) => a.start - b.start);
  return lues;
}

/** Une période occupée d'un agenda en disponibilités seules : ses heures, son agenda, rien d'autre. */
function lignePeriode(p: Periode, zone: string): string {
  const parts = [
    caldavPlage(heureLocale(p.start, zone), heureLocale(p.end, zone)),
    CALDAV_OCCUPE_SANS_DETAIL,
    caldavDansAgenda(markdownText(p.agenda.id)),
  ];
  if (p.genre !== "busy") parts.push(p.genre);
  return elementDeListe(parts);
}

/** #1614 : la même période, pour la partie structurée de l'écran. */
function evenementDePeriode(p: Periode, zone: string): EvenementAgenda {
  return {
    debut: heureLocale(p.start, zone),
    fin: heureLocale(p.end, zone),
    occupeSansDetail: true,
    agenda: markdownText(p.agenda.id),
    ...(p.genre !== "busy" ? { affichage: p.genre } : {}),
  };
}

/** Lisible, ou du moins ses disponibilités. */
const consultable = (agenda: Agenda) =>
  agenda.lecture || agenda.disponibilitesSeules;

function droitsTexte(agenda: Agenda): string {
  if (!agenda.lecture)
    return agenda.disponibilitesSeules
      ? CALDAV_DISPONIBILITES_SEULES
      : CALDAV_NON_LISIBLE;
  if (agenda.ecriture === false) return CALDAV_LECTURE_SEULE;
  if (agenda.ecriture === null) return CALDAV_ECRITURE_INCONNUE;
  return CALDAV_LECTURE_ECRITURE;
}

/** #1614 : les mêmes droits, pour la partie structurée de l'écran. */
function droitsDe(agenda: Agenda): DroitsAgenda {
  if (!agenda.lecture)
    return agenda.disponibilitesSeules ? "disponibilites" : "aucun";
  if (agenda.ecriture === false) return "lecture-seule";
  if (agenda.ecriture === null) return "lecture";
  return "lecture-ecriture";
}

async function listCalendars(session: Session): Promise<McpCallResult> {
  const lignes = session.agendas.map((a) =>
    caldavAgendaLigne(markdownText(a.id), nomAgenda(a), droitsTexte(a)),
  );
  const zone = session.configuration.fuseau;
  return {
    text: lignes.length
      ? avecPartieAgenda(
          [caldavAgendasTete(zone), ...lignes].join("\n"),
          {
            agendas: {
              zone,
              liste: session.agendas.map((a) => {
                const nom = champ(a.nom, 100);
                return {
                  id: markdownText(a.id),
                  ...(nom ? { nom } : {}),
                  droits: droitsDe(a),
                };
              }),
            },
          },
          MAX_RESULT_CHARS,
        )
      : CALDAV_AUCUN_AGENDA,
    isError: false,
    truncated: false,
    identifiers: { calendars: session.agendas.map((a) => a.id).slice(0, 50) },
  };
}

/** Les agendas dont ce connecteur ne lit ni les événements ni les disponibilités. */
function ecartes(session: Session): Agenda[] {
  return session.agendas.filter((a) => !consultable(a));
}

/** La note qui nomme les agendas écartés d'une lecture faite sur « tous les agendas ». */
function noteEcartes(session: Session, ids: unknown): string[] {
  if (ids !== undefined) return [];
  const non = ecartes(session);
  return non.length
    ? [caldavNoteEcartes(non.map((a) => markdownText(a.id)))]
    : [];
}

/**
 * Un refus avant toute lecture : le texte du modèle et, quand il nomme des agendas, ce que le fil
 * des créneaux libres en affiche (#1665).
 */
type RefusLecture = { texte: string; partie?: PartieCreneaux };

function lisibles(session: Session, ids: unknown): Agenda[] | RefusLecture {
  if (ids === undefined) {
    const tous = session.agendas.filter(consultable);
    if (tous.length) return tous;
    // #1051 (revue de la PR 1325) : aucun agenda lu n'est pas « aucun événement ».
    if (!session.agendas.length) return { texte: CALDAV_AUCUN_AGENDA };
    const non = ecartes(session);
    return {
      texte: caldavAucunLisible(
        non.map((a) => `${markdownText(a.id)}: ${droitsTexte(a)}`).join("; "),
      ),
      partie: {
        refus: {
          cause: "aucun-lisible",
          agendas: non.map((a) => markdownText(a.id)),
        },
      },
    };
  }
  const liste = typeof ids === "string" ? [ids] : ids;
  if (!Array.isArray(liste) || liste.length === 0 || liste.length > 20)
    return { texte: CALDAV_AGENDAS_ATTENDUS };
  const choisis: Agenda[] = [];
  for (const id of liste) {
    const agenda = agendaNomme(session, id);
    if (typeof agenda === "string")
      return typeof id === "string" && agenda !== CALDAV_AGENDA_ATTENDU
        ? {
            texte: agenda,
            partie: { refus: { cause: "inconnu", agendas: [idInconnu(id)] } },
          }
        : { texte: agenda };
    if (!consultable(agenda))
      return {
        texte: caldavNommeIllisible(
          markdownText(agenda.id),
          droitsTexte(agenda),
        ),
        partie: {
          refus: { cause: "illisible", agendas: [markdownText(agenda.id)] },
        },
      };
    if (!choisis.includes(agenda)) choisis.push(agenda);
  }
  return choisis;
}

/** Le texte d'une erreur de `find_free_slots`, suivi de sa partie structurée s'il en a une. */
const texteCreneaux = (texte: string, partie: PartieCreneaux | undefined) =>
  partie ? avecPartieCreneaux(texte, partie, MAX_RESULT_CHARS) : texte;

async function listEvents(
  session: Session,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const span = timeWindow(args);
  if (!span.ok) return erreur(span.message);
  const choisis = lisibles(
    session,
    args.calendar === undefined ? undefined : [args.calendar],
  );
  if (!Array.isArray(choisis)) return erreur(choisis.texte);
  const debut = span.start.getTime();
  const fin = span.end.getTime();
  const lues = await lire(session, choisis, debut, fin);
  const zone = session.configuration.fuseau;
  // Les événements lus et les périodes des agendas en disponibilités seules, dans l'ordre des heures.
  const entrees = [
    ...lues.occurrences.map((o) => ({
      start: o.start ?? Number.NEGATIVE_INFINITY,
      ligne: () => ligneOccurrence(o, zone),
      donnee: () => evenementDe(o, zone),
    })),
    ...lues.periodes.map((p) => ({
      start: p.start,
      ligne: () => lignePeriode(p, zone),
      donnee: () => evenementDePeriode(p, zone),
    })),
  ].sort((a, b) => a.start - b.start);
  const montrees = entrees.slice(0, MAX_LISTED);
  const lignes = montrees.map((e) => e.ligne());
  const tete = caldavEvenementsTete(
    heureLocale(debut, zone),
    heureLocale(fin, zone),
    zone,
    choisis.map((a) => markdownText(a.id)).join(", "),
  );
  const notes: string[] = [];
  if (entrees.length > MAX_LISTED)
    notes.push(caldavEvenementsCoupes(MAX_LISTED, entrees.length));
  for (const i of lues.incertitudes) notes.push(caldavNote(i));
  for (const a of lues.muets) notes.push(caldavNote(texteMuet(a)));
  notes.push(
    ...noteEcartes(
      session,
      args.calendar === undefined ? undefined : [args.calendar],
    ),
  );
  // #1614 : ce que le fil affiche, en partie structurée (`shared/agenda-evenements.ts`).
  const manques: ManqueAgenda[] = [
    ...lues.manques,
    ...lues.muets.map((a) => ({
      cause: "muet" as const,
      agenda: markdownText(a.id),
    })),
    ...(args.calendar === undefined ? ecartes(session) : []).map((a) => ({
      cause: "ecarte" as const,
      agenda: markdownText(a.id),
    })),
  ];
  const texte = [
    tete,
    ...(lignes.length
      ? lignes
      : [
          lues.incertitudes.length || lues.muets.length
            ? CALDAV_AUCUN_EVENEMENT_LU
            : CALDAV_AUCUN_EVENEMENT,
        ]),
    ...notes,
  ].join("\n");
  return {
    text: avecPartieAgenda(
      texte,
      {
        evenements: {
          periode: {
            debut: heureLocale(debut, zone),
            fin: heureLocale(fin, zone),
          },
          agendas: choisis.map((a) => markdownText(a.id)),
          liste: montrees.map((e) => e.donnee()),
          ...(entrees.length > MAX_LISTED
            ? { coupe: { montres: MAX_LISTED, total: entrees.length } }
            : {}),
          ...(manques.length ? { manques } : {}),
        },
      },
      MAX_RESULT_CHARS,
    ),
    isError: false,
    truncated: entrees.length > MAX_LISTED,
    identifiers: { calendars: choisis.map((a) => a.id) },
  };
}

/**
 * Les créneaux occupés, ou la raison de ne rien proposer. `nommes` : la personne a choisi les
 * agendas ; un agenda muet parmi eux rend alors la disponibilité incertaine.
 */
function occupes(
  lues: Lues,
  nommes: boolean,
): [number, number][] | RefusLecture {
  const incertitudes = [
    ...lues.incertitudes,
    ...(nommes ? lues.muets.map(texteMuet) : []),
  ];
  if (incertitudes.length) {
    // #1665 : les mêmes causes, dans le même ordre, pour le fil.
    const manques: ManqueCreneaux[] = [
      ...lues.manques,
      ...(nommes
        ? lues.muets.map((a) => ({
            cause: "muet" as const,
            agenda: markdownText(a.id),
          }))
        : []),
    ];
    return {
      texte: caldavIncertain(incertitudes.join("; ")),
      partie: { incertain: { manques } },
    };
  }
  const occupe: [number, number][] = [];
  for (const o of lues.occurrences) {
    if (o.cancelled || o.transparent) continue;
    if (o.start === null || o.end === null)
      return { texte: CALDAV_HEURE_ILLISIBLE };
    occupe.push([o.start, Math.max(o.end, o.start + 1)]);
  }
  for (const p of lues.periodes) occupe.push([p.start, p.end]);
  return occupe;
}

async function findFreeSlots(
  session: Session,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const span = timeWindow(args);
  if (!span.ok) return erreur(span.message);
  const duree = args.durationMinutes;
  if (
    typeof duree !== "number" ||
    !Number.isInteger(duree) ||
    duree < 5 ||
    duree > 480
  )
    return erreur(CALDAV_DUREE_INVALIDE);
  const choisis = lisibles(session, args.calendars);
  if (!Array.isArray(choisis))
    return erreur(texteCreneaux(choisis.texte, choisis.partie));
  const lues = await lire(
    session,
    choisis,
    span.start.getTime(),
    span.end.getTime(),
  );
  // Les agendas vraiment lus. Pris par défaut, un agenda muet n'est qu'une note, à condition qu'un
  // autre ait été lu : sans aucun, la fenêtre entière passerait pour libre (revue de la PR 1325).
  const comptes = choisis.filter((a) => !lues.muets.includes(a));
  const nommes = args.calendars !== undefined || comptes.length === 0;
  const busy = occupes(lues, nommes);
  if (!Array.isArray(busy))
    return erreur(texteCreneaux(busy.texte, busy.partie), false);
  const zone = session.configuration.fuseau;
  const slots = freeSlots(span.start, span.end, duree * 60_000, busy);
  const notes = [
    // Pris par défaut, un agenda muet n'empêche pas de proposer : il est nommé, non compté.
    ...lues.muets.map((a) => caldavNoteMuet(markdownText(a.id))),
    ...noteEcartes(session, args.calendars),
  ];
  // #1665 : les mêmes agendas non comptés, pour le fil (les écartés seulement sans agenda nommé).
  const manques: ManqueCreneaux[] = [
    ...lues.muets.map((a) => ({
      cause: "muet" as const,
      agenda: markdownText(a.id),
    })),
    ...(args.calendars === undefined ? ecartes(session) : []).map((a) => ({
      cause: "ecarte" as const,
      agenda: markdownText(a.id),
    })),
  ];
  const liste = slots.map(([from, to]) => ({
    debut: heureLocale(from, zone),
    fin: heureLocale(to, zone),
  }));
  const agendas = comptes.map((a) => markdownText(a.id));
  const texte = [
    ...(slots.length
      ? [
          caldavCreneauxTete(duree, agendas.join(", "), zone),
          ...liste.map((c) => creneauLigne(c.debut, c.fin)),
        ]
      : [CALDAV_AUCUN_CRENEAU]),
    ...notes,
  ].join("\n");
  return {
    text: avecPartieCreneaux(
      texte,
      {
        creneaux: {
          ...(slots.length ? { duree, agendas } : {}),
          liste,
          ...(manques.length ? { manques } : {}),
        },
      },
      MAX_RESULT_CHARS,
    ),
    isError: false,
    truncated: false,
    identifiers: { calendars: comptes.map((a) => a.id) },
  };
}

// ---------------------------------------------------------------------------------------------
// Les écritures.
// ---------------------------------------------------------------------------------------------

type Ecriture = {
  genre: "reminder" | "invitation";
  calendar: string;
  title: string;
  start: number;
  end: number;
  location?: string;
  description?: string;
  attendees: string[];
  overlapAccepted: boolean;
  /** Les agendas en disponibilités seules que la personne a nommés pour le chevauchement (#1330). */
  checkCalendars: string[];
};

const CLES: Record<Ecriture["genre"], ReadonlySet<string>> = {
  reminder: new Set([
    "calendar",
    "title",
    "start",
    "end",
    "location",
    "description",
    "overlapAccepted",
    "checkCalendars",
  ]),
  invitation: new Set([
    "calendar",
    "title",
    "start",
    "end",
    "location",
    "description",
    "overlapAccepted",
    "checkCalendars",
    "attendees",
  ]),
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on refuse.
const CONTROLE = /[\u0000-\u0008\u000b-\u001f\u007f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: ce sont eux qu'on refuse.
const CONTROLE_OU_LIGNE = /[\u0000-\u001f\u007f\u2028\u2029]/;

/** Le décalage écrit (`Z`, `+01:00`), en millisecondes, ou null. */
function decalageEcrit(valeur: string): number | null {
  const lu = valeur.trim().match(/(?:([zZ])|([+-])(\d{2}):?(\d{2}))$/);
  if (!lu) return null;
  if (lu[1]) return 0;
  const minutes = Number(lu[3]) * 60 + Number(lu[4]);
  return (lu[2] === "-" ? -1 : 1) * minutes * 60_000;
}

/** Les arguments d'une écriture, vérifiés, ou ce qui ne va pas (en anglais, pour le modèle). */
export function ecritureDe(
  genre: Ecriture["genre"],
  args: Record<string, unknown>,
  zone: string,
): Ecriture | string {
  for (const cle of Object.keys(args))
    if (!CLES[genre].has(cle))
      return `${genre === "reminder" ? "create_reminder" : "create_invitation"} has no argument ${markdownText(cle.slice(0, 60))}.${cle === "attendees" ? " A reminder has no attendees: use create_invitation to invite people." : ""}`;
  const calendar =
    typeof args.calendar === "string" ? args.calendar.trim() : "";
  if (!calendar) return "calendar must be a calendar id from list_calendars.";
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (!title || title.length > MAX_TITLE || CONTROLE_OU_LIGNE.test(title))
    return `title must be one line of 1 to ${MAX_TITLE} characters.`;
  const span = timeWindow(args);
  if (!span.ok) return span.message;
  const start = span.start.getTime();
  const end = span.end.getTime();
  if (start % 1000 || end % 1000) return "start and end must be whole seconds.";
  if (end - start > 7 * 86_400_000) return "An entry lasts at most 7 days.";
  for (const [nom, valeur, instant] of [
    ["start", args.start, start],
    ["end", args.end, end],
  ] as const) {
    const ecrit = decalageEcrit(String(valeur));
    const attendu = decalage(instant, zone);
    if (ecrit !== attendu) {
      const local = heureLocale(instant, zone);
      return `${nom} is written with a UTC offset that is not ${zone}'s on that date (${offsetText(instant, zone)}): as written, it is ${local} there. Write the time with ${offsetText(instant, zone)}, as the person meant it, or ask them.`;
    }
  }
  const location =
    args.location === undefined
      ? undefined
      : typeof args.location === "string"
        ? args.location.trim()
        : null;
  if (
    location === null ||
    (location !== undefined &&
      (location.length > MAX_LOCATION || CONTROLE_OU_LIGNE.test(location)))
  )
    return `location must be one line of at most ${MAX_LOCATION} characters.`;
  const description =
    args.description === undefined
      ? undefined
      : typeof args.description === "string"
        ? args.description.trim()
        : null;
  if (
    description === null ||
    (description !== undefined &&
      (description.length > APPROVAL_PREVIEW_CHARS ||
        CONTROLE.test(description)))
  )
    return `description must be text of at most ${APPROVAL_PREVIEW_CHARS} characters.`;
  if (
    args.overlapAccepted !== undefined &&
    typeof args.overlapAccepted !== "boolean"
  )
    return "overlapAccepted must be true or false.";
  const checkCalendars: string[] = [];
  if (args.checkCalendars !== undefined) {
    const liste = args.checkCalendars;
    if (!Array.isArray(liste) || liste.length > MAX_CHECKED)
      return `checkCalendars must list at most ${MAX_CHECKED} calendar ids from list_calendars.`;
    for (const brut of liste) {
      const id = typeof brut === "string" ? brut.trim() : "";
      if (!id || CONTROLE_OU_LIGNE.test(id))
        return "checkCalendars must list calendar ids from list_calendars.";
      if (!checkCalendars.includes(id)) checkCalendars.push(id);
    }
  }
  const attendees: string[] = [];
  if (genre === "invitation") {
    const liste = args.attendees;
    if (
      !Array.isArray(liste) ||
      liste.length === 0 ||
      liste.length > MAX_ATTENDEES
    )
      return `attendees must list 1 to ${MAX_ATTENDEES} bare email addresses.`;
    for (const brute of liste) {
      if (typeof brute !== "string" || !estAdresseNue(brute.trim()))
        return "Each attendee must be a bare email address (name@domain), without a display name.";
      const adresse = brute.trim().toLowerCase();
      if (!attendees.includes(adresse)) attendees.push(adresse);
    }
  }
  return {
    genre,
    calendar,
    title,
    start,
    end,
    ...(location ? { location } : {}),
    ...(description ? { description } : {}),
    attendees,
    overlapAccepted: args.overlapAccepted === true,
    checkCalendars,
  };
}

/** La référence stable d'une demande : la même demande rejouée porte le même UID. */
export function uidStable(
  personne: string,
  agenda: Agenda,
  e: Ecriture,
): string {
  const empreinte = createHash("sha256")
    .update(
      JSON.stringify([
        "escouade-agenda-1",
        personne,
        agenda.url.pathname,
        e.genre,
        e.start,
        e.end,
        e.title,
        [...e.attendees].sort(),
      ]),
    )
    .digest("hex");
  return `escouade-${empreinte.slice(0, 40)}`;
}

function organisateur(session: Session): string {
  const propre = session.acces.adresse.toLowerCase();
  const serveur = session.decouverte.adresses;
  if (serveur.length === 0 || serveur.includes(propre)) return propre;
  return serveur.find((a) => estAdresseNue(a)) ?? propre;
}

function icsDe(
  session: Session,
  e: Ecriture,
  uid: string,
  now: number,
): string {
  return evenementIcs({
    uid,
    start: e.start,
    end: e.end,
    title: e.title,
    ...(e.location ? { location: e.location } : {}),
    ...(e.description ? { description: e.description } : {}),
    ...(e.genre === "invitation"
      ? { organizer: organisateur(session), attendees: e.attendees }
      : {}),
    now,
  });
}

function aImporter(
  session: Session,
  agenda: Agenda,
  e: Ecriture,
  uid: string,
  pourquoi: string,
): McpCallResult {
  const ics = icsDe(session, e, uid, Date.now());
  return {
    text: `${agendaAImporter(pourquoi, markdownText(agenda.id))}\n\n\`\`\`ics\n${ics.trim()}\n\`\`\``,
    isError: true,
    truncated: false,
    definitive: true,
    identifiers: { calendar: agenda.id, uid },
  };
}

/**
 * Les agendas où chercher un chevauchement : ceux dont la personne lit les événements, l'agenda de
 * l'entrée, et ceux qu'elle a nommés (`checkCalendars`, #1330). Un agenda en disponibilités seules ne
 * compte que nommé : un collègue occupé ne gêne pas un rappel que la personne se donne. Ou la raison
 * du refus, en anglais, pour le modèle.
 */
function agendasVerifies(session: Session, e: Ecriture): Agenda[] | string {
  const verifies = session.agendas.filter((a) => a.lecture);
  for (const id of [e.calendar, ...e.checkCalendars]) {
    const agenda = agendaNomme(session, id);
    if (typeof agenda === "string") return agenda;
    if (!verifies.includes(agenda)) verifies.push(agenda);
  }
  return verifies;
}

/**
 * #1904 : les noms des agendas de l'entrée, pour la carte : celui où elle s'inscrit et ceux de
 * `checkCalendars`. Un nom vient du serveur d'agenda, jamais du modèle. Un agenda sans nom n'y est
 * pas : la carte garde son identifiant. `ambiguous` : un autre agenda de la personne se lit pareil
 * (casse, espaces et formes de compatibilité mises à part), et la carte ajoute l'identifiant.
 */
function nomsPourLaCarte(session: Session, e: Ecriture): AgendaName[] {
  const lu = (a: Agenda) => champBrut(a.nom, 100) ?? a.id;
  const cle = (a: Agenda) =>
    lu(a).normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
  return session.agendas
    .filter((a) => a.id === e.calendar || e.checkCalendars.includes(a.id))
    .filter((a) => lu(a) !== a.id)
    .map((a) => ({
      id: a.id,
      name: lu(a),
      ...(session.agendas.some((autre) => autre !== a && cle(autre) === cle(a))
        ? { ambiguous: true as const }
        : {}),
    }));
}

/** Les créneaux occupés qui chevauchent l'entrée, sans elle-même (une reprise). */
async function chevauchements(
  session: Session,
  e: Ecriture,
  uid: string,
  verifies: Agenda[],
): Promise<{ lignes: string[]; dejaLa: boolean }> {
  const lues = await lire(session, verifies, e.start, e.end);
  const lignes: string[] = [];
  let dejaLa = false;
  const zone = session.configuration.fuseau;
  for (const o of lues.occurrences) {
    if (o.uid === uid) {
      dejaLa = true;
      continue;
    }
    if (o.cancelled || o.transparent) continue;
    if (
      o.start !== null &&
      o.end !== null &&
      !(o.start < e.end && o.end > e.start)
    )
      continue;
    lignes.push(ligneOccupee(o, zone));
  }
  // `lire` a déjà coupé les périodes à l'entrée : chacune la chevauche.
  for (const p of lues.periodes)
    lignes.push(
      `- ${heureLocale(p.start, zone)} → ${heureLocale(p.end, zone)} · busy · calendar ${markdownText(p.agenda.id)}`,
    );
  for (const i of lues.incertitudes) lignes.push(`- ${i}`);
  for (const a of lues.muets) lignes.push(`- ${texteMuet(a)}`);
  return { lignes, dejaLa };
}

/**
 * Un moment occupé, sans objet, lieu ni participants : ce texte peut être gardé au registre (une
 * levée en garde le début), qui ne garde jamais le détail d'un événement (revue de la PR 1325).
 */
function ligneOccupee(
  o: Occurrence & { agenda: Agenda },
  zone: string,
): string {
  const quand =
    o.start === null || o.end === null
      ? "time unreadable (its time zone is not recognised)"
      : `${heureLocale(o.start, zone)} → ${heureLocale(o.end, zone)}`;
  return `- ${quand} · busy · calendar ${markdownText(o.agenda.id)}`;
}

/** #1658 : le refus d'une entrée dont la fin est passée, à l'heure de l'agenda ; ou null. */
function datePassee(
  e: Ecriture,
  zone: string,
  apresAccord: boolean,
): string | null {
  const maintenant = Date.now();
  if (!entreeFinie(e.end, maintenant)) return null;
  return refusDatePassee(
    heureLocale(e.end, zone),
    heureLocale(Math.floor(maintenant / 1000) * 1000, zone),
    apresAccord,
  );
}

function refusChevauchement(lignes: string[], apresCarte: boolean): string {
  const tete = apresCarte
    ? "Ce créneau n'est plus libre, ou ne se vérifie plus : un événement est apparu depuis la proposition, ou un agenda ne rend plus ses disponibilités. Rien n'a été inscrit. Montrez-le à la personne et demandez-lui une nouvelle proposition, ou son accord pour le chevauchement (overlapAccepted)."
    : "Ce créneau chevauche des moments occupés de la personne, ou d'un agenda qu'elle a nommé. Rien n'a été inscrit ni soumis. Montrez-les-lui ; si elle accepte le chevauchement, rappelez l'outil avec overlapAccepted à true.";
  return `${tete} Pour dire à la personne de quoi il s'agit, lisez ce moment avec list_events.\n${lignes.slice(0, 20).join("\n")}`;
}

/**
 * #1771 : la relecture d'une entrée que l'agenda a acceptée, ou qu'il avait déjà, a échoué (réseau,
 * délai, réponse inattendue, accès refusé, arrêt du tour). L'entrée est là : jamais « rien n'a été
 * inscrit », que le collègue IA répéterait à la personne, qui la recréerait.
 */
function relectureEchouee(
  error: EchecCalDav,
  agenda: Agenda,
  e: Ecriture,
  uid: string,
  reprise: boolean,
): McpCallResult {
  const etat = reprise
    ? "Une entrée de même référence est déjà dans cet agenda, mais elle n'a pas pu être relue ; rien n'a été écrit de plus."
    : "L'agenda avait accepté l'entrée juste avant : elle est inscrite, mais n'a pas pu être relue.";
  const envoi =
    e.genre === "invitation"
      ? " Le serveur d'agenda a peut-être déjà envoyé l'invitation aux invités."
      : "";
  const acces =
    error.genre === "acces"
      ? " L'exploitant remplace l'accès dans le coffre."
      : "";
  return {
    text: `${error.message}${acces} ${etat}${envoi} Ne la recréez pas : vérifiez-la avec list_events (référence ${uid}), et dites à la personne de la vérifier dans son agenda.`,
    isError: true,
    truncated: false,
    definitive: true,
    identifiers: { calendar: agenda.id, uid },
  };
}

/** Le résultat d'une entrée relue : conforme à ce qui a été validé, ou l'écart. */
async function relue(
  session: Session,
  agenda: Agenda,
  e: Ecriture,
  uid: string,
  url: URL,
  reprise: boolean,
): Promise<McpCallResult> {
  let lu: Awaited<ReturnType<typeof lireObjetDav>>;
  let adresse = url;
  try {
    lu = await lireObjetDav(session.cx, url);
    if (!lu) {
      // Le serveur a pu ranger l'objet sous un autre nom : le chercher par son UID.
      const trouves = await objetsDeUid(session.cx, agenda.url, uid);
      const premier = trouves[0];
      if (premier) {
        lu = {
          ics: premier.ics,
          ...(premier.etag ? { etag: premier.etag } : {}),
        };
        adresse = premier.url;
      }
    }
  } catch (error) {
    if (error instanceof EchecCalDav)
      return relectureEchouee(error, agenda, e, uid, reprise);
    throw error;
  }
  const relu = lu ? relireEvenement(lu.ics, uid) : null;
  const identifiers = { calendar: agenda.id, uid };
  if (!relu)
    return {
      text: reprise
        ? "L'agenda dit que cette entrée existe déjà, mais elle ne se relit pas. Rien n'a été modifié. Que la personne vérifie son agenda."
        : "L'agenda a accepté l'entrée, mais elle ne se relit pas. Que la personne vérifie son agenda avant tout nouvel essai.",
      isError: true,
      truncated: false,
      definitive: true,
      identifiers,
    };
  const conforme =
    relu.start === e.start &&
    relu.end === e.end &&
    relu.title?.trim() === e.title &&
    e.attendees.every((a) => relu.attendees.includes(a));
  if (!conforme)
    return {
      text: reprise
        ? "Une entrée de même référence existe déjà dans cet agenda, mais elle diffère de ce qui a été validé. Rien n'a été modifié. Que la personne la vérifie."
        : "L'entrée relue ne correspond pas à ce qui a été validé. Que la personne la vérifie dans son agenda.",
      isError: true,
      truncated: false,
      definitive: true,
      identifiers,
    };
  // Une reprise qui corrige le lieu ou la description porte la même référence : l'entrée en place
  // garde les anciens, et ce connecteur ne modifie rien (revue de la PR 1325).
  const meme = (a: string | undefined, b: string | undefined) =>
    (a ?? "").trim() === (b ?? "").trim();
  if (
    reprise &&
    (!meme(relu.location, e.location) || !meme(relu.description, e.description))
  )
    return {
      text: "Une entrée de même agenda, mêmes heures, même objet et mêmes invités existe déjà, mais son lieu ou sa description diffère de cette demande. Rien n'a été écrit : ce connecteur ne modifie pas une entrée. Que la personne la corrige dans son agenda.",
      isError: true,
      truncated: false,
      definitive: true,
      identifiers,
    };
  const zone = session.configuration.fuseau;
  const tete = reprise
    ? agendaDejaInscrite(e.genre, markdownText(agenda.id))
    : agendaInscrite(e.genre, markdownText(agenda.id));
  return {
    text: [
      tete,
      agendaLigneEntree(
        markdownText(e.title),
        heureLocale(e.start, zone),
        heureLocale(e.end, zone),
        e.attendees.map(markdownText),
      ),
      agendaReference(uid, markdownText(decodeURIComponent(adresse.pathname))),
      ...(e.genre === "invitation" && !reprise ? [AGENDA_ENVOI_INCONNU] : []),
    ].join("\n"),
    isError: false,
    truncated: false,
    identifiers: { ...identifiers, resource: adresse.pathname },
  };
}

async function creer(
  session: Session,
  genre: Ecriture["genre"],
  args: Record<string, unknown>,
  personne: string,
): Promise<McpCallResult> {
  const e = ecritureDe(genre, args, session.configuration.fuseau);
  if (typeof e === "string") return erreur(e);
  const agenda = agendaNomme(session, e.calendar);
  if (typeof agenda === "string") return erreur(agenda);
  const uid = uidStable(personne, agenda, e);
  if (agenda.ecriture === false)
    return aImporter(
      session,
      agenda,
      e,
      uid,
      agendaLectureSeule(markdownText(agenda.id)),
    );
  const url = new URL(`${encodeURIComponent(uid)}.ics`, agenda.url);
  const verifies = agendasVerifies(session, e);
  if (typeof verifies === "string") return erreur(verifies);
  const { lignes, dejaLa } = await chevauchements(session, e, uid, verifies);
  if (dejaLa) return relue(session, agenda, e, uid, url, true);
  if (lignes.length && !e.overlapAccepted)
    return erreur(refusChevauchement(lignes, true));
  let depot: Awaited<ReturnType<typeof deposer>>;
  try {
    depot = await deposer(session.cx, url, icsDe(session, e, uid, Date.now()));
  } catch (error) {
    if (error instanceof EchecCalDav && error.genre !== "acces")
      return erreur(
        `${error.message} L'entrée a peut-être été inscrite : un nouvel essai avec les mêmes informations porte la même référence et ne crée pas de doublon.`,
        false,
      );
    throw error;
  }
  if (depot.cree) return relue(session, agenda, e, uid, url, false);
  if (depot.raison === "existe" || depot.raison === "uid")
    return relue(session, agenda, e, uid, url, true);
  if (depot.raison === "acces")
    return erreur(
      "L'agenda a refusé l'accès de cette personne (identifiant ou secret refusé, révoqué ou expiré). Rien n'a été inscrit. L'exploitant remplace l'accès dans le coffre.",
    );
  if (depot.raison === "condition")
    return erreur(
      `L'agenda a refusé cette entrée (${depot.statut}, condition CalDAV « ${depot.condition} »). Rien n'a été inscrit. Ce refus porte sur l'entrée, pas sur les droits de l'agenda : la revoir avec la personne (dates, invités, texte) avant de la proposer à nouveau.`,
    );
  if (depot.raison === "droits")
    return aImporter(
      session,
      agenda,
      e,
      uid,
      agendaEcritureRefusee(markdownText(agenda.id), depot.statut),
    );
  return erreur(
    `L'agenda a répondu ${depot.statut} au dépôt. L'entrée n'a sans doute pas été inscrite : un nouvel essai avec les mêmes informations porte la même référence et ne crée pas de doublon.`,
    false,
  );
}

// ---------------------------------------------------------------------------------------------
// Le contrat du transport.
// ---------------------------------------------------------------------------------------------

const ECRITURES: Record<string, Ecriture["genre"]> = {
  create_reminder: "reminder",
  create_invitation: "invitation",
};

/**
 * Avant la carte d'une écriture : les arguments, l'agenda (il existe, il s'écrit), et le créneau
 * (libre, ou chevauchement accepté). La personne ne valide jamais ce qui serait refusé ensuite. Un
 * agenda en lecture seule n'arrive pas à la carte : le refus porte le `.ics` à importer. Rejoué à la
 * reprise d'une écriture validée : un chevauchement apparu entre-temps la refuse là. #1904 : rend les
 * arguments tels quels, avec les noms des agendas à part, pour la carte.
 */
export async function readBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
  connection: () => Promise<{
    url: string;
    actorId?: string;
    signal?: AbortSignal;
    answeredCall?: true;
    approvedCall?: true;
  }>,
  environment: Environment = process.env,
): Promise<
  | {
      args: Record<string, unknown>;
      agendaNames: AgendaName[];
      refusal?: undefined;
    }
  | { refusal: string }
  | null
> {
  const genre = ECRITURES[toolName];
  if (!genre) return null;
  const configuration = configurationOuRefus(environment);
  const e = ecritureDe(genre, args, configuration.fuseau);
  if (typeof e === "string") return { refusal: e };
  const { actorId, signal, answeredCall, approvedCall } = await connection();
  if (!actorId) return null;
  try {
    const session = await ouvrir(environment, actorId, signal);
    const agenda = agendaNomme(session, e.calendar);
    if (typeof agenda === "string") return { refusal: agenda };
    const uid = uidStable(actorId, agenda, e);
    // #1658 : déjà répondu ou commencé, l'appel n'est pas refusé pour sa date.
    const passee = answeredCall
      ? null
      : datePassee(e, configuration.fuseau, approvedCall === true);
    if (agenda.ecriture === false)
      return {
        refusal:
          passee ??
          aImporter(
            session,
            agenda,
            e,
            uid,
            agendaLectureSeule(markdownText(agenda.id)),
          ).text,
      };
    const verifies = agendasVerifies(session, e);
    if (typeof verifies === "string") return { refusal: verifies };
    const { lignes, dejaLa } = await chevauchements(session, e, uid, verifies);
    // #1658 : une entrée déjà inscrite se relit, même passée ; une nouvelle ne s'inscrit pas dans le passé.
    if (!dejaLa && passee) return { refusal: passee };
    if (!dejaLa && lignes.length && !e.overlapAccepted)
      return { refusal: refusChevauchement(lignes, false) };
    const agendaNames = nomsPourLaCarte(session, e);
    return agendaNames.length ? { args, agendaNames } : null;
  } catch (error) {
    if (error instanceof EchecCalDav)
      return { refusal: echecDe(error, true).text };
    throw error;
  }
}

export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
): Promise<McpCallResult> {
  configurationOuRefus(environment);
  if (!TOOLS.some((tool) => tool.name === toolName))
    return erreur(`The calendar has no tool called ${toolName}.`);
  const personne = connection.actorId?.trim();
  if (connection.signal?.aborted) return appelArrete("L'agenda");
  const genre = ECRITURES[toolName];
  try {
    const session = await ouvrir(environment, personne, connection.signal);
    if (genre) return await creer(session, genre, args, personne as string);
    if (toolName === "list_calendars") return await listCalendars(session);
    if (toolName === "list_events") return await listEvents(session, args);
    return await findFreeSlots(session, args);
  } catch (error) {
    if (error instanceof EchecCalDav) return echecDe(error, !!genre);
    throw error;
  }
}
