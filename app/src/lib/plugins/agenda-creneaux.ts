// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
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
  FENETRE_A_L_ENVERS,
  FENETRE_ILLISIBLE,
  fenetreTropLongue,
  OUTLOOK_AGENDA_ILLISIBLE,
  OUTLOOK_AUCUN_CRENEAU,
  OUTLOOK_DUREE_INVALIDE,
  OUTLOOK_DUREE_TROP_LONGUE,
  OUTLOOK_INCERTAIN,
  OUTLOOK_TROP_D_EVENEMENTS,
  outlookInconnus,
  outlookSansDisponibilites,
} from "@openbot/shared/agenda-creneaux";
import {
  CALDAV_AGENDA_ATTENDU,
  CALDAV_AGENDAS_ATTENDUS,
  caldavAgendaInconnu,
} from "@openbot/shared/agenda-evenements";
import { intlLocale, locale } from "../i18n";
import { forme, TROU, texteDuConnecteur } from "./agenda-ecriture";

/**
 * #1613 : le résultat de `find_free_slots`, dit à la personne.
 *
 * Le connecteur l'écrit pour le collègue IA, en anglais, et le fil l'ouvrait tel quel : des heures
 * ISO, celles d'Outlook en UTC (une ou deux heures de moins qu'à Paris), et, quand les
 * disponibilités sont incertaines, la consigne donnée au modèle (« Do not propose a time. »). Les
 * phrases sont écrites une seule fois (`shared/agenda-creneaux.ts`) et relues ici, forme exacte par
 * forme exacte. Les heures sont dites dans le fuseau du navigateur, celui de la personne. Un autre
 * texte n'est pas reconnu, et reste montré tel quel.
 */

const CALDAV = "mcp__agenda__find_free_slots";
const OUTLOOK = "mcp__microsoft-365__find_free_slots";

const AUCUN = "Aucun créneau n'est proposé.";

/** Une heure écrite par un connecteur : date, heure, et `Z` ou un décalage. */
const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function instant(valeur: string): Date | undefined {
  if (!INSTANT.test(valeur)) return;
  const date = new Date(valeur);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

/** Le fuseau de la personne, tel que son navigateur le donne. */
function fuseau(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

const LIGNE = forme(creneauLigne(TROU, TROU));

const jour = () =>
  new Intl.DateTimeFormat(intlLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
const heure = () =>
  new Intl.DateTimeFormat(intlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
  });

/** « lundi 26 octobre 2026 à 10:00 », dans le fuseau de la personne. */
export function moment(date: Date): string {
  return `${jour().format(date)} à ${heure().format(date)}`;
}

/** « mercredi 16 décembre 2026, de 09:00 à 09:30 », dans le fuseau de la personne. */
export function plage(debut: Date, fin: Date): string {
  const [jourDebut, jourFin] = [jour().format(debut), jour().format(fin)];
  return jourDebut === jourFin
    ? `${jourDebut}, de ${heure().format(debut)} à ${heure().format(fin)}`
    : `du ${moment(debut)} au ${moment(fin)}`;
}

function creneau(ligne: string): string | undefined {
  const lu = LIGNE.exec(ligne);
  const debut = lu?.[1] ? instant(lu[1]) : undefined;
  const fin = lu?.[2] ? instant(lu[2]) : undefined;
  if (!debut || !fin) return;
  return `- ${plage(debut, fin)}`;
}

/** Les lignes de créneaux, toutes reconnues, ou undefined. */
function creneaux(lignes: readonly string[]): string[] | undefined {
  const dites = lignes.map(creneau);
  return dites.every((d): d is string => d !== undefined) ? dites : undefined;
}

export function heuresDeLaPersonne(): string {
  const zone = fuseau();
  return zone
    ? `Heures de votre fuseau horaire (${zone}).`
    : "Heures de votre fuseau horaire.";
}

// ---------------------------------------------------------------------------------------------
// Ce qui empêche de proposer un créneau, dans l'agenda CalDAV.
// ---------------------------------------------------------------------------------------------

const CAUSES: readonly [RegExp, (agenda: string) => string][] = [
  [
    forme(caldavMuet(TROU)),
    (a) => `le serveur n'a pas donné les disponibilités de l'agenda ${a}`,
  ],
  [forme(caldavIllisible(TROU)), (a) => `l'agenda ${a} ne peut pas être lu`],
  [
    forme(caldavObjetIllisible(TROU)),
    (a) => `un événement de l'agenda ${a} n'a pas pu être lu`,
  ],
  [
    forme(caldavSerieTronquee(TROU)),
    (a) =>
      `un événement répété de l'agenda ${a} a trop d'occurrences pour être lu en entier`,
  ],
];

/** Ce qui n'a pas pu être lu dans un agenda, en minuscule, sans point. */
export function cause(texte: string): string | undefined {
  for (const [motif, dire] of CAUSES) {
    const lu = motif.exec(texte);
    if (lu?.[1]) return dire(lu[1]);
  }
}

const INCERTAIN = forme(caldavIncertain(TROU));
const NOMME_ILLISIBLE = forme(caldavNommeIllisible(TROU, TROU));
const AUCUN_LISIBLE = forme(caldavAucunLisible(TROU));
const NOTE_MUET = forme(caldavNoteMuet(TROU));
const [ECARTES_AVANT, ECARTES_APRES] = (() => {
  const phrase = caldavNoteEcartes([TROU, TROU]);
  return [
    phrase.slice(0, phrase.indexOf(TROU)),
    phrase.slice(phrase.lastIndexOf(TROU) + 1),
  ];
})();
const NON_LISIBLE = ` (${CALDAV_NON_LISIBLE})`;
const ECARTE_SEUL = forme(caldavNoteEcartes([TROU]));

/** Une note de la liste des créneaux CalDAV, en français. */
export function note(ligne: string): string | undefined {
  const muet = NOTE_MUET.exec(ligne);
  if (muet?.[1])
    return `Le serveur n'a pas donné les disponibilités de l'agenda ${muet[1]} : il n'est pas compté dans ces créneaux.`;
  const seul = ECARTE_SEUL.exec(ligne);
  if (seul?.[1])
    return `L'agenda ${seul[1]} ne peut pas être lu : ses disponibilités sont inconnues.`;
  if (ligne.startsWith(ECARTES_AVANT) && ligne.endsWith(ECARTES_APRES)) {
    const liste = ligne
      .slice(ECARTES_AVANT.length, -ECARTES_APRES.length)
      .split(`${NON_LISIBLE}, `)
      .join(", ");
    return `Les agendas ${liste} ne peuvent pas être lus : leurs disponibilités sont inconnues.`;
  }
}

function caldav(texte: string): string | undefined {
  const [tete = "", ...reste] = texte.split("\n");
  const lu = forme(caldavCreneauxTete(TROU, TROU, TROU)).exec(tete);
  if (lu) {
    const [, minutes, agendas] = lu;
    // Les créneaux d'abord, puis les notes.
    const fin = reste.findIndex((l) => !l.startsWith("- "));
    const lignes = fin === -1 ? reste : reste.slice(0, fin);
    const notes = reste.slice(lignes.length).map(note);
    const dits = creneaux(lignes);
    if (!dits || !notes.every((n): n is string => n !== undefined)) return;
    return [
      `Créneaux libres de ${minutes} minutes dans vos agendas ${agendas}. ${heuresDeLaPersonne()}`,
      "",
      ...dits,
      ...(notes.length ? ["", ...notes] : []),
    ].join("\n");
  }
  if (tete === CALDAV_AUCUN_CRENEAU) {
    const notes = reste.map(note);
    if (!notes.every((n): n is string => n !== undefined)) return;
    return [
      "Aucun créneau libre de cette durée dans cette période.",
      ...notes,
    ].join("\n");
  }
  if (reste.length) return;
  const incertain = INCERTAIN.exec(texte);
  if (incertain?.[1]) {
    const causes = incertain[1].split("; ").map(cause);
    if (!causes.every((c): c is string => c !== undefined)) return;
    return [
      `Vos disponibilités ne sont pas certaines. ${AUCUN}`,
      ...causes.map((c) => `- ${c[0]?.toUpperCase()}${c.slice(1)}.`),
    ].join("\n");
  }
  if (texte === CALDAV_HEURE_ILLISIBLE)
    return `L'heure d'un événement n'a pas pu être lue : son fuseau horaire n'est pas reconnu. ${AUCUN}`;
  if (AUCUN_LISIBLE.test(texte))
    return `Aucun de vos agendas ne peut être lu : vos disponibilités sont inconnues. ${AUCUN}`;
  if (texte === CALDAV_AUCUN_AGENDA)
    return "Vous n'avez aucun agenda sur le serveur d'agenda.";
  const nomme = NOMME_ILLISIBLE.exec(texte);
  if (nomme?.[1])
    return `L'agenda ${nomme[1]} ne peut pas être lu : ses disponibilités sont inconnues. ${AUCUN}`;
}

// ---------------------------------------------------------------------------------------------
// Outlook.
// ---------------------------------------------------------------------------------------------

const INCONNUS = forme(outlookInconnus(TROU));
const SANS_DISPONIBILITES = outlookSansDisponibilites("");

/** « attendee #2 » : l'invité tel qu'Outlook l'a laissé sans réponse. */
const invite = (qui: string) =>
  qui.replace(/^attendee #(\d+)$/, "invité n° $1");

function outlook(texte: string): string | undefined {
  const lignes = texte.split("\n");
  if (lignes.every((l) => l.startsWith("- "))) {
    const dits = creneaux(lignes);
    if (!dits) return;
    return [
      `Créneaux libres trouvés dans Outlook. ${heuresDeLaPersonne()}`,
      "",
      ...dits,
    ].join("\n");
  }
  if (texte === OUTLOOK_AUCUN_CRENEAU)
    return "Aucun créneau de cette période ne convient à tout le monde.";
  if (texte === OUTLOOK_DUREE_TROP_LONGUE)
    return "La durée demandée ne tient pas dans cette période.";
  if (lignes.length === 2 && lignes[0] === OUTLOOK_INCERTAIN) {
    const qui = INCONNUS.exec(lignes[1] ?? "")?.[1];
    if (!qui) return;
    return `Les disponibilités n'ont pas pu être vérifiées pour tout le monde. ${AUCUN}\nDisponibilités inconnues : ${qui}.`;
  }
  if (texte === OUTLOOK_TROP_D_EVENEMENTS)
    return `Votre agenda compte plus d'événements que ceux lus. ${AUCUN}`;
  if (texte === OUTLOOK_AGENDA_ILLISIBLE)
    return `Microsoft 365 a rendu un agenda illisible : vos disponibilités ne sont pas vérifiées. ${AUCUN}`;
  if (texte.startsWith(SANS_DISPONIBILITES)) {
    const detail = texte.slice(SANS_DISPONIBILITES.length);
    const qui = detail ? INCONNUS.exec(detail.trimStart())?.[1] : undefined;
    if (detail && !qui) return;
    const tete = `Microsoft 365 n'a pas rendu les disponibilités de tous les agendas demandés. ${AUCUN}`;
    return qui
      ? `${tete}\nDisponibilités inconnues : ${qui.split(", ").map(invite).join(", ")}.`
      : tete;
  }
}

// ---------------------------------------------------------------------------------------------
// Les arguments, communs aux deux.
// ---------------------------------------------------------------------------------------------

const TROP_LONGUE = forme(fenetreTropLongue(TROU));
const RIEN_LU = "Aucun agenda n'a été lu.";
const INCONNU = forme(caldavAgendaInconnu(TROU));

/**
 * #1614 : une demande mal formée du collègue IA, refusée avant toute lecture : la période, la
 * durée, ou les agendas nommés (code commun à `find_free_slots` et à `list_events`).
 */
export function arguments_(texte: string): string | undefined {
  if (texte === CALDAV_AGENDA_ATTENDU)
    return `Le collègue IA n'a pas nommé d'agenda valide. ${RIEN_LU}`;
  if (texte === CALDAV_AGENDAS_ATTENDUS)
    return `Le collègue IA a demandé une liste d'agendas invalide : de 1 à 20 agendas. ${RIEN_LU}`;
  const inconnu = INCONNU.exec(texte);
  if (inconnu?.[1])
    return `Vous n'avez aucun agenda dont l'identifiant est ${inconnu[1]}. ${RIEN_LU}`;
  if (texte === FENETRE_ILLISIBLE)
    return `Le collègue IA a demandé une période illisible. ${RIEN_LU}`;
  if (texte === FENETRE_A_L_ENVERS)
    return `Le collègue IA a demandé une période qui finit avant de commencer. ${RIEN_LU}`;
  const longue = TROP_LONGUE.exec(texte);
  if (longue?.[1])
    return `Le collègue IA a demandé une période de plus de ${longue[1]} jours. ${RIEN_LU}`;
  if (texte === CALDAV_DUREE_INVALIDE || texte === OUTLOOK_DUREE_INVALIDE)
    return `Le collègue IA a demandé une durée invalide : un nombre entier de minutes, de 5 à 480. ${RIEN_LU}`;
}

/** En français, le résultat d'une recherche de créneaux libres ; undefined pour tout autre texte. */
export function creneauxPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr" || (name !== CALDAV && name !== OUTLOOK))
    return;
  const texte = texteDuConnecteur(answer);
  return (
    arguments_(texte) ?? (name === CALDAV ? caldav(texte) : outlook(texte))
  );
}
