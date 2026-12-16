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

// ---------------------------------------------------------------------------------------------
// #1665 : la partie structurée, pour l'écran.
// ---------------------------------------------------------------------------------------------

/**
 * Relire par motifs le texte du modèle ne peut pas être sûr : un identifiant d'agenda ou une
 * adresse y peut imiter une autre phrase (revues de la PR 1630, #1614). Le connecteur écrit donc, en
 * dernière ligne du résultat de `find_free_slots`, ce que le fil affiche, en JSON, avec la mention et
 * le mécanisme des lectures d'agenda (`agenda-evenements.ts`) : la ligne est collée à la fermeture
 * de l'enveloppe des contenus extérieurs, entière ou absente (`avecPartieCreneaux`). Sans elle, le
 * fil montre la réponse brute.
 *
 * Elle ne porte rien de plus que le texte : les mêmes valeurs, avec les mêmes bornes et le même
 * échappement pour le Markdown. Les heures sont des instants ISO 8601 avec leur décalage.
 */

/** Ce qui manque dans un agenda CalDAV (`ManqueAgenda` de `agenda-evenements.ts`). */
export type ManqueCreneaux = {
  cause: "muet" | "illisible" | "objet" | "serie" | "ecarte";
  agenda: string;
};

export type PartieCreneaux =
  /**
   * Les créneaux trouvés, ou aucun. CalDAV : la durée et les agendas comptés quand il y a des
   * créneaux, et les agendas non comptés (muets pris par défaut, écartés).
   */
  | {
      creneaux: {
        duree?: number;
        agendas?: string[];
        liste: { debut: string; fin: string }[];
        manques?: ManqueCreneaux[];
      };
    }
  /** CalDAV : des disponibilités incertaines ; aucun créneau n'est proposé. */
  | { incertain: { manques: ManqueCreneaux[] } }
  /**
   * Outlook : les invités dont les disponibilités sont inconnues ; aucun créneau n'est proposé.
   * `sansAdresse` : ceux qu'Outlook n'a pas nommés.
   */
  | { inconnus: { invites: string[]; sansAdresse?: number } }
  /**
   * CalDAV : une demande refusée avant toute lecture : un agenda nommé inconnu, un agenda nommé que
   * ce connecteur ne lit pas, ou aucun agenda lisible.
   */
  | {
      refus: {
        cause: "inconnu" | "illisible" | "aucun-lisible";
        agendas: string[];
      };
    };

/** La mention qui ouvre la ligne : celle des lectures d'agenda et des données ouvertes. */
export const MARQUE_PARTIE_CRENEAUX =
  "Partie structurée, pour l'écran (ne pas recopier) :";

export function lignePartieCreneaux(partie: PartieCreneaux): string {
  return `${MARQUE_PARTIE_CRENEAUX} ${JSON.stringify(partie)}`;
}

/**
 * Le texte du modèle suivi de la ligne, si l'ensemble tient sous `max` caractères ; sinon le texte
 * seul : la ligne n'est jamais coupée.
 */
export function avecPartieCreneaux(
  texte: string,
  partie: PartieCreneaux,
  max: number,
): string {
  const tout = `${texte}\n${lignePartieCreneaux(partie)}`;
  return tout.length <= max ? tout : texte;
}

// La lecture, côté écran : la forme est vérifiée champ par champ, et toute autre forme ne donne rien.

const FERMETURE = "\n</untrusted_data>";

const objet = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const chaine = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";
const chaines = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every(chaine);
const entier = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;
const facultatif = (v: unknown, test: (v: unknown) => boolean) =>
  v === undefined || test(v);
/** Seules les clés attendues : une clé de plus est une autre forme. */
const cles = (v: Record<string, unknown>, permises: readonly string[]) =>
  Object.keys(v).every((c) => permises.includes(c));

const CAUSES: readonly string[] = [
  "muet",
  "illisible",
  "objet",
  "serie",
  "ecarte",
];

const manques = (v: unknown): v is ManqueCreneaux[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(
    (m) =>
      objet(m) &&
      cles(m, ["cause", "agenda"]) &&
      typeof m.cause === "string" &&
      CAUSES.includes(m.cause) &&
      chaine(m.agenda),
  );

function creneaux(v: unknown): boolean {
  return (
    objet(v) &&
    cles(v, ["duree", "agendas", "liste", "manques"]) &&
    Array.isArray(v.liste) &&
    v.liste.every(
      (c) =>
        objet(c) &&
        cles(c, ["debut", "fin"]) &&
        chaine(c.debut) &&
        chaine(c.fin),
    ) &&
    facultatif(v.duree, entier) &&
    facultatif(v.agendas, chaines) &&
    facultatif(v.manques, manques)
  );
}

function bonneForme(cle: string, v: unknown): boolean {
  if (cle === "creneaux") return creneaux(v);
  if (cle === "incertain")
    return objet(v) && cles(v, ["manques"]) && manques(v.manques);
  if (cle === "inconnus")
    return (
      objet(v) &&
      cles(v, ["invites", "sansAdresse"]) &&
      Array.isArray(v.invites) &&
      v.invites.every(chaine) &&
      facultatif(v.sansAdresse, entier) &&
      (v.invites.length > 0 || v.sansAdresse !== undefined)
    );
  if (cle === "refus")
    return (
      objet(v) &&
      cles(v, ["cause", "agendas"]) &&
      (v.cause === "inconnu" ||
        v.cause === "illisible" ||
        v.cause === "aucun-lisible") &&
      chaines(v.agendas)
    );
  return false;
}

/**
 * La partie structurée d'un résultat de `find_free_slots`, lue dans sa dernière ligne seulement, et
 * seulement si cette ligne est collée à la fermeture de l'enveloppe qui termine le texte. Toute
 * autre forme : undefined, et le fil montre la réponse brute.
 */
export function partieCreneauxDuResultat(
  resultat: unknown,
): PartieCreneaux | undefined {
  if (typeof resultat !== "string") return;
  const fin = resultat.trimEnd();
  if (!fin.endsWith(FERMETURE)) return;
  const contenu = fin.slice(0, -FERMETURE.length);
  const derniere = contenu.slice(contenu.lastIndexOf("\n") + 1);
  if (!derniere.startsWith(`${MARQUE_PARTIE_CRENEAUX} `)) return;
  let corps: unknown;
  try {
    // L'enveloppe neutralise une balise fermante recopiée (`<\/untrusted_data`) : en JSON, `\/` se
    // lit `/`, et la valeur reste celle que le connecteur a écrite.
    corps = JSON.parse(derniere.slice(MARQUE_PARTIE_CRENEAUX.length + 1));
  } catch {
    return;
  }
  if (!objet(corps)) return;
  const [cle, ...autres] = Object.keys(corps);
  if (cle === undefined || autres.length || !bonneForme(cle, corps[cle]))
    return;
  return corps as PartieCreneaux;
}
