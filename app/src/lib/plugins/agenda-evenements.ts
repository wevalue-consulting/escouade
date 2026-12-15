// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  CALDAV_AUCUN_AGENDA,
  CALDAV_NON_LISIBLE,
  caldavAucunLisible,
  caldavNommeIllisible,
  OUTLOOK_AGENDA_ILLISIBLE,
} from "@openbot/shared/agenda-creneaux";
import {
  CALDAV_ANNULE,
  CALDAV_AUCUN_EVENEMENT,
  CALDAV_AUCUN_EVENEMENT_LU,
  CALDAV_DISPONIBILITES_SEULES,
  CALDAV_ECRITURE_INCONNUE,
  CALDAV_HEURE_INCONNUE,
  CALDAV_INDISPONIBLE,
  CALDAV_LECTURE_ECRITURE,
  CALDAV_LECTURE_SEULE,
  CALDAV_LIBRE,
  CALDAV_OCCUPE_SANS_DETAIL,
  CALDAV_PRIVE,
  CALDAV_PROVISOIRE,
  CALDAV_SANS_TITRE,
  CALDAV_SERIE,
  CALDAV_UNIQUE,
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
  OUTLOOK_ANNULE,
  OUTLOOK_PLUS_D_EVENEMENTS,
  outlookAffiche,
  outlookId,
  outlookInvites,
  outlookLieu,
  outlookOrganisateur,
  outlookPlage,
  SEPARATEUR,
} from "@openbot/shared/agenda-evenements";
import { intlLocale, locale } from "../i18n";
import {
  arguments_,
  cause,
  heuresDeLaPersonne,
  instant,
  moment,
  note,
  plage,
} from "./agenda-creneaux";
import { forme, TROU, texteDuConnecteur } from "./agenda-ecriture";

/**
 * #1614 : le résultat de `list_events` (agenda CalDAV et Outlook) et de `list_calendars` (agenda
 * CalDAV), dit à la personne.
 *
 * Le connecteur l'écrit pour le collègue IA, en anglais, et le fil l'ouvrait tel quel : des heures
 * ISO, celles d'Outlook en UTC, et, pour un agenda en lecture seule, la consigne donnée au modèle
 * (« offer an .ics file to import instead »). Les phrases sont écrites une seule fois
 * (`shared/agenda-evenements.ts`) et relues ici, forme exacte par forme exacte, comme celles des
 * créneaux libres (`agenda-creneaux.ts`, #1613). Les heures sont dites dans le fuseau du
 * navigateur, celui de la personne. Un autre texte n'est pas reconnu, et reste montré tel quel.
 */

const CALDAV_EVENEMENTS = "mcp__agenda__list_events";
const CALDAV_AGENDAS = "mcp__agenda__list_calendars";
const OUTLOOK_EVENEMENTS = "mcp__microsoft-365__list_events";

/** Une phrase du connecteur dans une expression, ses valeurs en groupes nommés, dans l'ordre. */
function motif(phrase: string, ...noms: string[]): string {
  const morceaux = forme(phrase).source.slice(1, -1).split("(.+?)");
  return morceaux.reduce(
    (tout, morceau, i) =>
      i === 0 ? morceau : `${tout}(?<${noms[i - 1]}>.+?)${morceau}`,
    "",
  );
}

/**
 * Ce que `markdownLine` du serveur ajoute à une ligne d'événement CalDAV, déjà faite de champs
 * échappés : la barre devant le tiret, et une seconde barre devant chaque caractère échappé. Le
 * texte rendu garde un seul échappement, que le rendu Markdown retire à l'écran.
 */
const unEchappement = (ligne: string) =>
  ligne.replace(/^\\-/, "-").replace(/\\([\\[\]`<&])/g, "$1");

const majuscule = (texte: string) =>
  `${texte[0]?.toUpperCase() ?? ""}${texte.slice(1)}`;

/** `2026-12-07T09:00:00.0000000` : Graph donne jusqu'à sept décimales, `Date` en lit trois. */
const auPlusTroisDecimales = (valeur: string) =>
  valeur.replace(/(\.\d{3})\d+(?=Z|[+-]\d{2}:\d{2}$)/, "$1");

function plageDite(debut: string, fin: string): string | undefined {
  const [d, f] = [instant(debut), instant(fin)];
  return d && f ? plage(d, f) : undefined;
}

/** Une date `2026-12-18` d'un événement d'une journée entière, sans fuseau. */
function journee(valeur: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valeur)) return;
  const date = new Date(`${valeur}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return;
  return new Intl.DateTimeFormat(intlLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

// ---------------------------------------------------------------------------------------------
// L'agenda CalDAV : `list_events`.
// ---------------------------------------------------------------------------------------------

const PLAGE = forme(caldavPlage(TROU, TROU));
const JOURNEE = forme(caldavJournee(TROU));
const JOURNEES = forme(caldavJournees(TROU, TROU));

/** Le moment d'un événement CalDAV, dans le fuseau de la personne. */
function quand(texte: string): string | undefined {
  if (texte === CALDAV_HEURE_INCONNUE)
    return "heure illisible (fuseau horaire non reconnu)";
  const plusieurs = JOURNEES.exec(texte);
  if (plusieurs?.[1] && plusieurs[2]) {
    const [premier, dernier] = [journee(plusieurs[1]), journee(plusieurs[2])];
    return premier && dernier
      ? `du ${premier} au ${dernier}, toute la journée`
      : undefined;
  }
  const une = JOURNEE.exec(texte);
  if (une?.[1]) {
    const jour = journee(une[1]);
    return jour ? `${jour}, toute la journée` : undefined;
  }
  const heures = PLAGE.exec(texte);
  return heures?.[1] && heures[2] ? plageDite(heures[1], heures[2]) : undefined;
}

const STATUTS: Record<string, string> = {
  [CALDAV_ANNULE]: "annulé, ne compte pas comme occupé",
  [CALDAV_LIBRE]: "affiché comme libre",
  [CALDAV_PROVISOIRE]: "provisoire",
};

const echappe = (texte: string) => texte.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UNE_DES = (valeurs: readonly string[]) =>
  `(?:${valeurs.map(echappe).join("|")})`;

/**
 * Une seule lecture possible (revue de la PR 1630). Une ligne d'événement est faite de champs
 * séparés par « · », dont certains viennent d'un tiers (objet, lieu, notes, invités). Un champ qui
 * contient lui-même un marqueur de la ligne pourrait déplacer la lecture : une fausse heure, un
 * faux identifiant qui cacherait l'annulation. Chaque marqueur doit donc y être une fois au plus,
 * sinon la ligne n'est pas traduite et le texte brut reste montré.
 */
function uneSeuleFois(ligne: string, marqueurs: readonly string[]): boolean {
  return marqueurs.every((m) => ligne.split(m).length <= 2);
}

/**
 * Les parties facultatives d'une ligne, une par jeton, dans l'ordre où le connecteur les écrit :
 * chaque jeton doit être reconnu à sa place, sinon undefined.
 */
function parties<K extends string>(
  jetons: readonly string[],
  ordre: readonly (readonly [K, RegExp])[],
): Partial<Record<K, RegExpExecArray>> | undefined {
  const lu: Partial<Record<K, RegExpExecArray>> = {};
  let i = 0;
  for (const jeton of jetons) {
    let trouve: RegExpExecArray | null = null;
    while (i < ordre.length && !trouve) {
      const [cle, motif_] = ordre[i] as readonly [K, RegExp];
      trouve = motif_.exec(jeton);
      if (trouve) lu[cle] = trouve;
      i++;
    }
    if (!trouve) return;
  }
  return lu;
}

const DANS_AGENDA = forme(caldavDansAgenda(TROU));
const DEPLACEE = forme(caldavSerieDeplacee(TROU));
const UID = forme(caldavUid(TROU));
const PARTIES_CALDAV = [
  ["statut", new RegExp(`^(${UNE_DES(Object.keys(STATUTS))})$`)],
  ["lieu", forme(caldavLieu(TROU))],
  ["organisateur", forme(caldavOrganisateur(TROU))],
  [
    "invites",
    new RegExp(
      `^${motif(caldavInvites(TROU, 0), "invites")}(?:${motif(
        caldavInvites("", 7),
      )
        .slice(motif(caldavInvites("", 0)).length)
        .replace("7", "(?<enPlus>\\d+)")})?$`,
    ),
  ],
  ["notes", forme(caldavNotes(TROU))],
] as const;

/** Les marqueurs qu'une ligne CalDAV porte une fois au plus, séparateur compris. */
const MARQUEURS_CALDAV = [
  caldavDansAgenda(""),
  caldavUid(""),
  caldavLieu(""),
  caldavOrganisateur(""),
  caldavInvites("", 0),
  caldavNotes(""),
  CALDAV_SERIE,
  CALDAV_UNIQUE,
  CALDAV_OCCUPE_SANS_DETAIL,
  ...Object.keys(STATUTS),
].map((m) => `${SEPARATEUR}${m}`);

/** Deux heures ou deux dates reliées par la flèche du connecteur. */
const FLECHES = /\d → \d/g;

const MINUIT_LOCAL = /^(\d{4}-\d{2}-\d{2})T00:00(?::00)?[+-]\d{2}:\d{2}$/;

/** L'heure d'origine d'une occurrence déplacée ; une date si la série est en journées entières. */
function prevue(valeur: string, journeeEntiere: boolean): string | undefined {
  const date = journeeEntiere ? MINUIT_LOCAL.exec(valeur)?.[1] : undefined;
  if (date) {
    const jour = journee(date);
    return jour ? `${jour}, toute la journée` : undefined;
  }
  const heure = instant(valeur);
  return heure ? moment(heure) : undefined;
}

const GENRES: Record<string, string> = {
  [CALDAV_PROVISOIRE]: "provisoire",
  [CALDAV_INDISPONIBLE]: "indisponible",
};

/** Une ligne d'événement, ou de période occupée, de l'agenda CalDAV. */
function evenementCaldav(brute: string): string | undefined {
  const ligne = unEchappement(brute);
  if (!ligne.startsWith("- ")) return;
  if (
    !uneSeuleFois(ligne, MARQUEURS_CALDAV) ||
    (ligne.match(FLECHES)?.length ?? 0) > 1
  )
    return;
  const [quandBrut = "", titreBrut = "", agendaBrut = "", ...reste] = ligne
    .slice(2)
    .split(SEPARATEUR);
  const agenda = DANS_AGENDA.exec(agendaBrut)?.[1];
  const moment_ = quand(quandBrut);
  if (!agenda || !moment_) return;
  if (titreBrut === CALDAV_OCCUPE_SANS_DETAIL) {
    // Une période d'un agenda en disponibilités seules : son genre, au plus.
    const [genre, ...trop] = reste;
    if (trop.length || (genre !== undefined && !GENRES[genre])) return;
    return [
      `- ${moment_}`,
      "occupé (disponibilités seules, sans détail)",
      `agenda ${agenda}`,
      ...(genre ? [GENRES[genre]] : []),
    ].join(SEPARATEUR);
  }
  const [serieBrute = "", ...suite] = reste;
  const uid = suite.at(-1);
  if (!uid || !UID.test(uid)) return;
  const lu = parties(suite.slice(0, -1), PARTIES_CALDAV);
  if (!lu) return;
  let serie: string | undefined;
  if (serieBrute === CALDAV_UNIQUE) serie = "événement unique";
  else if (serieBrute === CALDAV_SERIE) serie = "occurrence d'une série";
  else {
    const origine = DEPLACEE.exec(serieBrute)?.[1];
    const dite = origine
      ? prevue(origine, JOURNEE.test(quandBrut) || JOURNEES.test(quandBrut))
      : undefined;
    if (!dite) return;
    serie = `occurrence d'une série, déplacée (prévue le ${dite})`;
  }
  const titre =
    titreBrut === CALDAV_PRIVE
      ? "occupé (événement privé, sans détail)"
      : titreBrut === CALDAV_SANS_TITRE
        ? "(sans objet)"
        : titreBrut;
  const statut = lu.statut?.[1];
  const invites = lu.invites?.groups;
  return [
    `- ${moment_}`,
    titre,
    `agenda ${agenda}`,
    serie,
    statut ? STATUTS[statut] : undefined,
    lu.lieu ? `lieu : ${lu.lieu[1]}` : undefined,
    lu.organisateur ? `organisé par ${lu.organisateur[1]}` : undefined,
    invites?.invites
      ? `invités : ${invites.invites}${invites.enPlus ? ` et ${invites.enPlus} autres` : ""}`
      : undefined,
    lu.notes ? `notes : ${lu.notes[1]}` : undefined,
  ]
    .filter((partie): partie is string => !!partie)
    .join(SEPARATEUR);
}

const TETE = forme(caldavEvenementsTete(TROU, TROU, TROU, TROU));
const COUPES = forme(
  caldavEvenementsCoupes(Number.NaN, Number.NaN).replaceAll("NaN", TROU),
);
const NOTE = forme(caldavNote(TROU));

/** Une note sous la liste des événements, en français. */
function noteEvenements(ligne: string): string | undefined {
  const coupes = COUPES.exec(ligne);
  if (coupes?.[1] && coupes[2])
    return `Seuls les ${coupes[1]} premiers événements sur ${coupes[2]} sont montrés : la période demandée est trop longue.`;
  const ecartes = note(ligne);
  if (ecartes) return ecartes;
  const texte = NOTE.exec(ligne)?.[1];
  const dite = texte ? cause(texte) : undefined;
  return dite ? `${majuscule(dite)}.` : undefined;
}

function evenementsCaldav(texte: string): string | undefined {
  const [tete = "", ...reste] = texte.split("\n");
  const lu = TETE.exec(tete);
  if (!lu?.[1] || !lu[2] || !lu[4]) {
    // Un refus, avant toute lecture.
    return refusCaldav(texte, "aucun événement n'a été lu");
  }
  const periode = plageDite(lu[1], lu[2]);
  if (!periode) return;
  const fin = reste.findIndex(
    (l) => !l.startsWith("\\- ") && !l.startsWith("- "),
  );
  const lignes = fin === -1 ? reste : reste.slice(0, fin);
  let notes = reste.slice(lignes.length);
  const dites = lignes.map(evenementCaldav);
  if (!dites.every((d): d is string => d !== undefined)) return;
  let vide: string | undefined;
  if (!lignes.length) {
    const [premiere, ...suite] = notes;
    if (premiere === CALDAV_AUCUN_EVENEMENT)
      vide = "Aucun événement dans cette période.";
    else if (premiere === CALDAV_AUCUN_EVENEMENT_LU)
      vide =
        "Aucun événement dans ce qui a pu être lu : voir les notes ci-dessous.";
    else return;
    notes = suite;
  }
  const notesDites = notes.map(noteEvenements);
  if (!notesDites.every((n): n is string => n !== undefined)) return;
  return [
    `Période lue : ${periode}. Agendas lus : ${lu[4]}. ${heuresDeLaPersonne()}`,
    "",
    ...(vide ? [vide] : dites),
    ...(notesDites.length ? ["", ...notesDites] : []),
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// L'agenda CalDAV : `list_calendars`, et les refus avant toute lecture.
// ---------------------------------------------------------------------------------------------

const DROITS: Record<string, string> = {
  [CALDAV_LECTURE_ECRITURE]: "lecture et écriture",
  [CALDAV_LECTURE_SEULE]: "lecture seule : aucune entrée ne peut y être créée",
  [CALDAV_ECRITURE_INCONNUE]:
    "lecture ; le serveur ne dit pas si des entrées peuvent y être créées",
  [CALDAV_DISPONIBILITES_SEULES]:
    "disponibilités seules : seules les heures occupées sont lues, sans détail",
  [CALDAV_NON_LISIBLE]: "ne peut pas être lu",
};

const AGENDAS_TETE = forme(caldavAgendasTete(TROU));
const AGENDA = new RegExp(
  `^${motif(caldavAgendaLigne(TROU, TROU, TROU), "id", "nom", "droits")}$`,
);

function agendasCaldav(texte: string): string | undefined {
  if (texte === CALDAV_AUCUN_AGENDA)
    return "Vous n'avez aucun agenda sur le serveur d'agenda.";
  const [tete = "", ...lignes] = texte.split("\n");
  const zone = AGENDAS_TETE.exec(tete)?.[1];
  if (!zone || !lignes.length) return;
  const dites = lignes.map((ligne): string | undefined => {
    const lu = AGENDA.exec(ligne)?.groups;
    const droits = lu?.droits ? DROITS[lu.droits] : undefined;
    if (!lu || !droits) return undefined;
    const nom = lu.nom === lu.id ? lu.id : `${lu.nom} (${lu.id})`;
    return `- ${nom} : ${droits}`;
  });
  if (!dites.every((d): d is string => d !== undefined)) return;
  return [
    `Vos agendas. Leurs heures sont lues et écrites dans le fuseau horaire ${zone}.`,
    "",
    ...dites,
  ].join("\n");
}

const NOMME_ILLISIBLE = forme(caldavNommeIllisible(TROU, TROU));
const AUCUN_LISIBLE = forme(caldavAucunLisible(TROU));

/** Un refus de l'agenda CalDAV avant toute lecture ; `suite` dit ce qui n'a pas été fait. */
function refusCaldav(texte: string, suite: string): string | undefined {
  const demande = arguments_(texte);
  if (demande) return demande;
  if (texte === CALDAV_AUCUN_AGENDA)
    return "Vous n'avez aucun agenda sur le serveur d'agenda.";
  if (AUCUN_LISIBLE.test(texte))
    return `Aucun de vos agendas ne peut être lu : ${suite}.`;
  const nomme = NOMME_ILLISIBLE.exec(texte);
  if (nomme?.[1]) return `L'agenda ${nomme[1]} ne peut pas être lu : ${suite}.`;
}

// ---------------------------------------------------------------------------------------------
// Outlook : `list_events`, heures en UTC.
// ---------------------------------------------------------------------------------------------

const AFFICHAGES: Record<string, string> = {
  free: "affiché comme libre",
  tentative: "affiché comme provisoire",
  busy: "affiché comme occupé",
  oof: "affiché comme absent",
  workingElsewhere: "affiché comme travaillant ailleurs",
  unknown: "affichage inconnu",
};

/**
 * Les parties facultatives d'une ligne d'Outlook, une par jeton, dans l'ordre où le connecteur
 * les écrit.
 */
const PARTIES_OUTLOOK = [
  ["lieu", forme(outlookLieu(TROU))],
  ["organisateur", forme(outlookOrganisateur(TROU))],
  ["affiche", forme(outlookAffiche(TROU))],
  ["annule", forme(OUTLOOK_ANNULE)],
  ["invites", forme(outlookInvites(TROU))],
  ["id", forme(outlookId(TROU))],
] as const;
const PLAGE_OUTLOOK = forme(outlookPlage(TROU, TROU));

/** Les marqueurs qu'une ligne d'Outlook porte une fois au plus, séparateur compris. */
const MARQUEURS_OUTLOOK = [
  outlookLieu(""),
  outlookOrganisateur(""),
  outlookAffiche(""),
  OUTLOOK_ANNULE,
  outlookInvites(""),
  outlookId(""),
].map((m) => `${SEPARATEUR}${m}`);
/** La flèche entre deux heures d'Outlook : `…Z → …`. */
const FLECHE_OUTLOOK = outlookPlage("", "").slice(0, -1);

const MINUIT = /^(\d{4}-\d{2}-\d{2})T00:00(?::00(?:\.0+)?)?$/;
const JOUR_MS = 86_400_000;

/**
 * Un événement d'une journée entière, qu'Outlook rend de minuit à minuit dans le fuseau demandé
 * (UTC) sans le dire dans la ligne du modèle : ses dates, lues sans conversion de fuseau, ou
 * undefined. Converti, il se lirait « de 01:00 à 01:00 » à Paris, et la veille aux Antilles.
 */
function journeesOutlook(debut: string, fin: string): string | undefined {
  const [premier, apres] = [MINUIT.exec(debut)?.[1], MINUIT.exec(fin)?.[1]];
  if (!premier || !apres) return;
  const duree =
    new Date(`${apres}T00:00:00Z`).getTime() -
    new Date(`${premier}T00:00:00Z`).getTime();
  if (!(duree > 0) || duree % JOUR_MS !== 0) return;
  const dernier = new Date(new Date(`${apres}T00:00:00Z`).getTime() - JOUR_MS)
    .toISOString()
    .slice(0, 10);
  const [du, au] = [journee(premier), journee(dernier)];
  if (!du || !au) return;
  return premier === dernier
    ? `${du}, toute la journée`
    : `du ${du} au ${au}, toute la journée`;
}

function evenementOutlook(ligne: string): string | undefined {
  if (!ligne.startsWith("- ")) return;
  // Une seule lecture possible, sinon le texte brut (voir `uneSeuleFois`).
  if (!uneSeuleFois(ligne, [...MARQUEURS_OUTLOOK, FLECHE_OUTLOOK])) return;
  const [sujet, plageBrute = "", ...reste] = ligne.slice(2).split(SEPARATEUR);
  const heures = PLAGE_OUTLOOK.exec(plageBrute);
  if (!sujet || !heures?.[1] || !heures[2]) return;
  const lu = parties(reste, PARTIES_OUTLOOK);
  if (!lu) return;
  const moment_ =
    journeesOutlook(heures[1], heures[2]) ??
    plageDite(
      auPlusTroisDecimales(`${heures[1]}Z`),
      auPlusTroisDecimales(`${heures[2]}Z`),
    );
  if (!moment_) return;
  const comme = lu.affiche?.[1];
  const affiche = comme ? AFFICHAGES[comme] : undefined;
  if (comme && !affiche) return;
  return [
    `- ${moment_}`,
    sujet,
    lu.lieu ? `lieu : ${lu.lieu[1]}` : undefined,
    lu.organisateur ? `organisé par ${lu.organisateur[1]}` : undefined,
    affiche,
    lu.annule ? "annulé" : undefined,
    lu.invites ? `invités : ${lu.invites[1]}` : undefined,
  ]
    .filter((partie): partie is string => !!partie)
    .join(SEPARATEUR);
}

function evenementsOutlook(texte: string): string | undefined {
  const demande = arguments_(texte);
  if (demande) return demande;
  if (texte === OUTLOOK_AGENDA_ILLISIBLE)
    return "Microsoft 365 a rendu un agenda illisible : aucun événement n'a pu être lu.";
  const lignes = texte.split("\n");
  const plus = lignes.at(-1) === OUTLOOK_PLUS_D_EVENEMENTS;
  const evenements = plus ? lignes.slice(0, -1) : lignes;
  if (!evenements.length) return;
  const dits = evenements.map(evenementOutlook);
  if (!dits.every((d): d is string => d !== undefined)) return;
  return [
    `Événements de votre agenda Outlook. ${heuresDeLaPersonne()}`,
    "",
    ...dits,
    ...(plus
      ? [
          "",
          "D'autres événements existent dans cette période : seuls les premiers sont montrés.",
        ]
      : []),
  ].join("\n");
}

/** En français, une lecture de l'agenda ou de la liste des agendas ; undefined pour tout autre texte. */
export function evenementsPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr") return;
  if (name === CALDAV_EVENEMENTS)
    return evenementsCaldav(texteDuConnecteur(answer));
  if (name === CALDAV_AGENDAS) return agendasCaldav(texteDuConnecteur(answer));
  if (name === OUTLOOK_EVENEMENTS)
    return evenementsOutlook(texteDuConnecteur(answer));
}
