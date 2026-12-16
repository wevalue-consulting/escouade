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

/**
 * #1752 : une journée entière (`isAllDay`). Graph la rend de minuit à minuit, sans fuseau : ce ne
 * sont pas des instants UTC. Elle s'écrit par ses dates, le dernier jour compris, comme dans CalDAV.
 */
export const outlookJournee = caldavJournee;

/** #1752 : plusieurs journées entières, la première et la dernière comprises. */
export const outlookJournees = caldavJournees;

export const outlookLieu = (lieu: string) => `at ${lieu}`;

export const outlookOrganisateur = (qui: string) => `organizer ${qui}`;

/** `showAs` de Graph : free, tentative, busy, oof, workingElsewhere, unknown. */
export const outlookAffiche = (comme: string) => `shown as ${comme}`;

export const OUTLOOK_ANNULE = "cancelled";

export const outlookInvites = (qui: string) => `attendees: ${qui}`;

export const outlookId = (id: string) => `id: ${id}`;

export const OUTLOOK_PLUS_D_EVENEMENTS =
  "[more events exist in this window: ask for a shorter one]";

// ---------------------------------------------------------------------------------------------
// #1614 (revues de la PR 1630) : la partie structurée, pour l'écran.
// ---------------------------------------------------------------------------------------------

/**
 * Relire la ligne du modèle par motifs ne peut pas être sûr : un lieu, un organisateur ou un invité
 * écrit par un tiers peut y imiter un champ absent (« Salle 3 · attendees: … and 40 more »). Le
 * connecteur écrit donc, en dernière ligne de son résultat, ce que le fil affiche, en JSON : chaque
 * champ écrit par un tiers y reste une chaîne opaque, à sa place. Même mécanisme et même mention
 * que les données ouvertes (`sources-lues.ts`, #874) : la ligne est la dernière de l'enveloppe des
 * contenus extérieurs, collée à sa fermeture, qu'un contenu ne peut pas fermer, et l'écran ne la
 * lit que là. Sans elle (une conversation d'avant, une ligne qui ne tient pas sous la taille
 * maximale d'un résultat), le fil montre la réponse brute.
 *
 * Les valeurs sont celles du texte du modèle, avec les mêmes bornes et le même échappement pour le
 * Markdown (une fois). Les heures sont des instants ISO 8601 avec leur décalage ; une journée
 * entière est une date (`AAAA-MM-JJ`), qui se lit sans conversion de fuseau.
 */

/** La mention qui ouvre la ligne : celle des données ouvertes. */
export const MARQUE_PARTIE_AGENDA =
  "Partie structurée, pour l'écran (ne pas recopier) :";

/**
 * Comment l'événement s'affiche dans l'agenda. Le vocabulaire est celui de `showAs` dans Graph ;
 * CalDAV écrit `free` (TRANSP:TRANSPARENT), `tentative` et, pour une période occupée,
 * `unavailable`.
 */
export type AffichageAgenda =
  | "free"
  | "tentative"
  | "busy"
  | "oof"
  | "workingElsewhere"
  | "unknown"
  | "unavailable";

const AFFICHAGES: readonly string[] = [
  "free",
  "tentative",
  "busy",
  "oof",
  "workingElsewhere",
  "unknown",
  "unavailable",
];

/** Un moment : deux instants, ou une ou plusieurs journées entières. */
export type MomentAgenda = {
  debut?: string;
  fin?: string;
  /** Journée entière : le premier jour. */
  jour?: string;
  /** Journées entières : le dernier jour, s'il diffère du premier. */
  dernierJour?: string;
};

export type EvenementAgenda = MomentAgenda & {
  /** L'heure ne se lit pas (fuseau inconnu). */
  heureIllisible?: true;
  /** Un événement privé d'un tiers : rien d'autre que ses heures. */
  prive?: true;
  /** Une période d'un agenda en disponibilités seules : rien d'autre que ses heures. */
  occupeSansDetail?: true;
  objet?: string;
  /** Outlook : le lien de l'événement (`webLink` de Graph), à part de l'objet. */
  lien?: string;
  agenda?: string;
  serie?: true;
  /** Une occurrence déplacée : son moment d'origine dans la série, jour seul si la série l'est. */
  deplaceDe?: MomentAgenda;
  annule?: true;
  affichage?: AffichageAgenda;
  lieu?: string;
  /** CalDAV : le texte du connecteur ; Outlook : le nom et l'adresse validée, à part. */
  organisateur?: string | PersonneAgenda;
  invites?: (string | PersonneAgenda)[];
  /** Les invités que le connecteur ne nomme pas. */
  invitesEnPlus?: number;
  notes?: string;
};

/**
 * Une personne d'Outlook : son nom (échappé comme le texte), son adresse validée par le connecteur,
 * ou l'adresse dite illisible.
 */
export type PersonneAgenda = {
  nom?: string;
  adresse?: string;
  illisible?: true;
};

/** Ce qui n'a pas pu être lu dans un agenda CalDAV. */
export type ManqueAgenda = {
  cause: "muet" | "illisible" | "objet" | "serie" | "ecarte";
  agenda: string;
};

export type EvenementsLus = {
  /** CalDAV : la période demandée et les agendas lus. */
  periode?: { debut: string; fin: string };
  agendas?: string[];
  liste: EvenementAgenda[];
  /** CalDAV : la liste coupée. */
  coupe?: { montres: number; total: number };
  /** Outlook : d'autres événements existent dans la période. */
  plus?: true;
  manques?: ManqueAgenda[];
};

export type DroitsAgenda =
  | "lecture-ecriture"
  | "lecture-seule"
  | "lecture"
  | "disponibilites"
  | "aucun";

const DROITS: readonly string[] = [
  "lecture-ecriture",
  "lecture-seule",
  "lecture",
  "disponibilites",
  "aucun",
];

export type AgendasLus = {
  zone: string;
  liste: { id: string; nom?: string; droits: DroitsAgenda }[];
};

export type PartieAgenda =
  | { evenements: EvenementsLus }
  | { agendas: AgendasLus };

/** La ligne à écrire en fin de résultat. */
export function lignePartieAgenda(partie: PartieAgenda): string {
  return `${MARQUE_PARTIE_AGENDA} ${JSON.stringify(partie)}`;
}

/**
 * Le texte du modèle suivi de la ligne, si l'ensemble tient sous `max` caractères ; sinon le texte
 * seul : la ligne n'est jamais coupée, elle est entière ou absente.
 */
export function avecPartieAgenda(
  texte: string,
  partie: PartieAgenda,
  max: number,
): string {
  const tout = `${texte}\n${lignePartieAgenda(partie)}`;
  return tout.length <= max ? tout : texte;
}

// La lecture, côté écran : la forme est vérifiée champ par champ, et toute autre forme ne donne rien.

const FERMETURE = "\n</untrusted_data>";

/**
 * Le JSON de la dernière ligne d'un résultat, s'il commence par la mention et que la ligne est
 * collée à la fermeture de l'enveloppe qui termine le texte ; undefined sinon. Commun aux lectures
 * d'agenda et aux créneaux libres (`agenda-creneaux.ts`, #1665), qui en vérifient chacun la forme.
 */
export function corpsDeLaPartie(
  resultat: unknown,
): Record<string, unknown> | undefined {
  if (typeof resultat !== "string") return;
  const fin = resultat.trimEnd();
  if (!fin.endsWith(FERMETURE)) return;
  const contenu = fin.slice(0, -FERMETURE.length);
  const derniere = contenu.slice(contenu.lastIndexOf("\n") + 1);
  if (!derniere.startsWith(`${MARQUE_PARTIE_AGENDA} `)) return;
  let corps: unknown;
  try {
    // L'enveloppe neutralise une balise fermante recopiée (`<\/untrusted_data`) : en JSON, `\/` se
    // lit `/`, et la valeur reste celle que le connecteur a écrite.
    corps = JSON.parse(derniere.slice(MARQUE_PARTIE_AGENDA.length + 1));
  } catch {
    return;
  }
  return objet(corps) ? corps : undefined;
}

const chaine = (v: unknown): v is string => typeof v === "string" && v !== "";
const entier = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;
const vrai = (v: unknown) => v === undefined || v === true;
const facultatif = (v: unknown, test: (v: unknown) => boolean) =>
  v === undefined || test(v);
const objet = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const chaines = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every(chaine);

function personne(v: unknown): boolean {
  if (chaine(v)) return true;
  return (
    objet(v) &&
    facultatif(v.nom, chaine) &&
    facultatif(v.adresse, chaine) &&
    vrai(v.illisible) &&
    (v.nom !== undefined || v.adresse !== undefined || v.illisible === true)
  );
}

function moment(v: Record<string, unknown>): boolean {
  return (
    facultatif(v.debut, chaine) &&
    facultatif(v.fin, chaine) &&
    facultatif(v.jour, chaine) &&
    facultatif(v.dernierJour, chaine)
  );
}

function evenement(v: unknown): v is EvenementAgenda {
  if (!objet(v) || !moment(v)) return false;
  return (
    vrai(v.heureIllisible) &&
    vrai(v.prive) &&
    vrai(v.occupeSansDetail) &&
    vrai(v.serie) &&
    vrai(v.annule) &&
    facultatif(v.objet, chaine) &&
    facultatif(v.agenda, chaine) &&
    facultatif(v.deplaceDe, (d) => objet(d) && moment(d)) &&
    facultatif(
      v.affichage,
      (a) => typeof a === "string" && AFFICHAGES.includes(a),
    ) &&
    facultatif(v.lieu, chaine) &&
    facultatif(v.lien, chaine) &&
    facultatif(v.organisateur, personne) &&
    facultatif(
      v.invites,
      (l) => Array.isArray(l) && l.length > 0 && l.every(personne),
    ) &&
    facultatif(v.invitesEnPlus, entier) &&
    facultatif(v.notes, chaine)
  );
}

const CAUSES: readonly string[] = [
  "muet",
  "illisible",
  "objet",
  "serie",
  "ecarte",
];

function evenementsLus(v: unknown): v is EvenementsLus {
  if (!objet(v) || !Array.isArray(v.liste) || !v.liste.every(evenement))
    return false;
  return (
    facultatif(
      v.periode,
      (p) => objet(p) && chaine(p.debut) && chaine(p.fin),
    ) &&
    facultatif(v.agendas, chaines) &&
    facultatif(
      v.coupe,
      (c) => objet(c) && entier(c.montres) && entier(c.total),
    ) &&
    vrai(v.plus) &&
    facultatif(
      v.manques,
      (m) =>
        Array.isArray(m) &&
        m.every(
          (x) =>
            objet(x) &&
            typeof x.cause === "string" &&
            CAUSES.includes(x.cause) &&
            chaine(x.agenda),
        ),
    )
  );
}

function agendasLus(v: unknown): v is AgendasLus {
  return (
    objet(v) &&
    chaine(v.zone) &&
    Array.isArray(v.liste) &&
    v.liste.length > 0 &&
    v.liste.every(
      (a) =>
        objet(a) &&
        chaine(a.id) &&
        facultatif(a.nom, chaine) &&
        typeof a.droits === "string" &&
        DROITS.includes(a.droits),
    )
  );
}

/**
 * La partie structurée d'un résultat d'agenda, lue dans sa dernière ligne seulement, et seulement si
 * cette ligne est collée à la fermeture de l'enveloppe qui termine le texte. Toute autre forme :
 * undefined, et le fil montre la réponse brute.
 */
export function partieAgendaDuResultat(
  resultat: unknown,
): PartieAgenda | undefined {
  const corps = corpsDeLaPartie(resultat);
  if (!corps) return;
  const cles = Object.keys(corps);
  if (cles.length !== 1) return;
  if (cles[0] === "evenements" && evenementsLus(corps.evenements))
    return { evenements: corps.evenements };
  if (cles[0] === "agendas" && agendasLus(corps.agendas))
    return { agendas: corps.agendas };
}
