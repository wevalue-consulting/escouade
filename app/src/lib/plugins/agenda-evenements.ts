// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  CALDAV_AUCUN_AGENDA,
  caldavAucunLisible,
  caldavNommeIllisible,
  OUTLOOK_AGENDA_ILLISIBLE,
} from "@openbot/shared/agenda-creneaux";
import {
  type AffichageAgenda,
  type AgendasLus,
  caldavAgendaInconnu,
  type DroitsAgenda,
  type EvenementAgenda,
  type EvenementsLus,
  type ManqueAgenda,
  type MomentAgenda,
  partieAgendaDuResultat,
  SEPARATEUR,
} from "@openbot/shared/agenda-evenements";
import { intlLocale, locale } from "../i18n";
import {
  arguments_,
  heuresDeLaPersonne,
  instant,
  moment,
  plage,
} from "./agenda-creneaux";
import { forme, TROU, texteDuConnecteur } from "./agenda-ecriture";

/**
 * #1614 : le résultat de `list_events` (agenda CalDAV et Outlook) et de `list_calendars` (agenda
 * CalDAV), dit à la personne.
 *
 * Le connecteur écrit ce résultat pour le collègue IA, en anglais : des heures ISO, celles d'Outlook
 * en UTC, et, pour un agenda en lecture seule, une consigne au modèle. Le fil ne relit pas ce texte :
 * relire par motifs une ligne dont un tiers écrit des champs (objet, lieu, notes, invités) laisse ce
 * tiers imiter un autre champ (revues de la PR 1630). Il lit la partie structurée que le connecteur
 * écrit en dernière ligne (`shared/agenda-evenements.ts`), où chaque champ est à sa place, et la dit
 * en français, aux heures du fuseau de la personne. Sans elle (une conversation d'avant, une ligne
 * absente ou d'une autre forme), il montre la réponse brute.
 *
 * Seuls les refus avant toute lecture, écrits par le connecteur sans champ d'un tiers, sont encore
 * reconnus à leur texte (`shared/agenda-creneaux.ts`, `shared/agenda-evenements.ts`).
 */

const CALDAV_EVENEMENTS = "mcp__agenda__list_events";
const CALDAV_AGENDAS = "mcp__agenda__list_calendars";
const OUTLOOK_EVENEMENTS = "mcp__microsoft-365__list_events";

/** Les lectures d'agenda dont le résultat porte une partie structurée, que l'écran retire du brut. */
export function estUneLectureAgenda(name: string): boolean {
  return (
    name === CALDAV_EVENEMENTS ||
    name === CALDAV_AGENDAS ||
    name === OUTLOOK_EVENEMENTS
  );
}

/** `2026-12-07T09:00:00.0000000Z` : Graph donne jusqu'à sept décimales, `Date` en lit trois. */
const auPlusTroisDecimales = (valeur: string) =>
  valeur.replace(/(\.\d{3})\d+(?=Z|[+-]\d{2}:\d{2}$)/, "$1");

const instantLu = (valeur: string) => instant(auPlusTroisDecimales(valeur));

/** Une date `2026-12-18` d'une journée entière, dite sans conversion de fuseau. */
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

/** Un moment : une ou plusieurs journées entières, deux instants, ou un instant seul. */
function momentDit(m: MomentAgenda): string | undefined {
  if (m.jour !== undefined) {
    const premier = journee(m.jour);
    if (!premier) return;
    if (m.dernierJour === undefined) return `${premier}, toute la journée`;
    const dernier = journee(m.dernierJour);
    return dernier
      ? `du ${premier} au ${dernier}, toute la journée`
      : undefined;
  }
  const debut = m.debut === undefined ? undefined : instantLu(m.debut);
  if (!debut) return;
  if (m.fin === undefined) return moment(debut);
  const fin = instantLu(m.fin);
  return fin ? plage(debut, fin) : undefined;
}

const AFFICHAGES: Record<AffichageAgenda, string> = {
  free: "affiché comme libre",
  tentative: "provisoire",
  busy: "affiché comme occupé",
  oof: "affiché comme absent",
  workingElsewhere: "affiché comme travaillant ailleurs",
  unknown: "affichage inconnu",
  unavailable: "indisponible",
};

/** Un événement, ses champs chacun à sa place. */
function evenementDit(e: EvenementAgenda): string | undefined {
  const quand = e.heureIllisible
    ? "heure illisible (fuseau horaire non reconnu)"
    : momentDit(e);
  if (!quand) return;
  let serie: string | undefined;
  if (e.serie) {
    if (e.deplaceDe) {
      const origine = momentDit(e.deplaceDe);
      if (!origine) return;
      serie = `occurrence d'une série, déplacée (prévue le ${origine})`;
    } else serie = "occurrence d'une série";
  }
  const invites = e.invites
    ? `invités : ${e.invites.join(", ")}${e.invitesEnPlus ? ` et ${e.invitesEnPlus} autres` : ""}`
    : e.invitesEnPlus
      ? `${e.invitesEnPlus} invités`
      : undefined;
  return [
    `- ${quand}`,
    e.occupeSansDetail
      ? "occupé (disponibilités seules, sans détail)"
      : e.prive
        ? "occupé (événement privé, sans détail)"
        : (e.objet ?? "(sans objet)"),
    e.agenda ? `agenda ${e.agenda}` : undefined,
    serie,
    e.annule ? "annulé" : undefined,
    e.affichage ? AFFICHAGES[e.affichage] : undefined,
    e.lieu ? `lieu : ${e.lieu}` : undefined,
    e.organisateur ? `organisé par ${e.organisateur}` : undefined,
    invites,
    e.notes ? `notes : ${e.notes}` : undefined,
  ]
    .filter((partie): partie is string => !!partie)
    .join(SEPARATEUR);
}

const MANQUES: Record<ManqueAgenda["cause"], (agenda: string) => string> = {
  muet: (a) => `Le serveur n'a pas donné les disponibilités de l'agenda ${a}.`,
  illisible: (a) => `L'agenda ${a} ne peut pas être lu.`,
  objet: (a) => `Un événement de l'agenda ${a} n'a pas pu être lu.`,
  serie: (a) =>
    `Un événement répété de l'agenda ${a} a trop d'occurrences pour être lu en entier.`,
  ecarte: (a) =>
    `L'agenda ${a} ne peut pas être lu : ses disponibilités sont inconnues.`,
};

function evenementsDits(
  lus: EvenementsLus,
  outlook: boolean,
): string | undefined {
  let tete: string;
  if (outlook)
    tete = `Événements de votre agenda Outlook. ${heuresDeLaPersonne()}`;
  else {
    const periode = lus.periode && momentDit(lus.periode);
    if (!periode || !lus.agendas) return;
    tete = `Période lue : ${periode}. Agendas lus : ${lus.agendas.join(", ")}. ${heuresDeLaPersonne()}`;
  }
  const dits = lus.liste.map(evenementDit);
  if (!dits.every((d): d is string => d !== undefined)) return;
  const notes = [
    ...(lus.coupe
      ? [
          `Seuls les ${lus.coupe.montres} premiers événements sur ${lus.coupe.total} sont montrés : la période demandée est trop longue.`,
        ]
      : []),
    ...(lus.plus
      ? [
          "D'autres événements existent dans cette période : seuls les premiers sont montrés.",
        ]
      : []),
    ...(lus.manques ?? []).map((m) => MANQUES[m.cause](m.agenda)),
  ];
  return [
    tete,
    "",
    ...(dits.length
      ? dits
      : [
          lus.manques?.length
            ? "Aucun événement dans ce qui a pu être lu : voir les notes ci-dessous."
            : "Aucun événement dans cette période.",
        ]),
    ...(notes.length ? ["", ...notes] : []),
  ].join("\n");
}

const DROITS: Record<DroitsAgenda, string> = {
  "lecture-ecriture": "lecture et écriture",
  "lecture-seule": "lecture seule : aucune entrée ne peut y être créée",
  lecture:
    "lecture ; le serveur ne dit pas si des entrées peuvent y être créées",
  disponibilites:
    "disponibilités seules : seules les heures occupées sont lues, sans détail",
  aucun: "ne peut pas être lu",
};

function agendasDits(lus: AgendasLus): string {
  return [
    `Vos agendas. Leurs heures sont lues et écrites dans le fuseau horaire ${lus.zone}.`,
    "",
    ...lus.liste.map(
      (a) =>
        `- ${a.nom && a.nom !== a.id ? `${a.nom} (${a.id})` : a.id} : ${DROITS[a.droits]}`,
    ),
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Les refus avant toute lecture : écrits par le connecteur, sans champ d'un tiers.
// ---------------------------------------------------------------------------------------------

const NOMME_ILLISIBLE = forme(caldavNommeIllisible(TROU, TROU));
const AUCUN_LISIBLE = forme(caldavAucunLisible(TROU));
const INCONNU = forme(caldavAgendaInconnu(TROU));

function refusCaldav(texte: string): string | undefined {
  const demande = arguments_(texte);
  if (demande) return demande;
  // #1665 : sorti de `arguments_`, que `find_free_slots` ne lit plus qu'en textes fixes.
  const inconnu = INCONNU.exec(texte);
  if (inconnu?.[1])
    return `Vous n'avez aucun agenda dont l'identifiant est ${inconnu[1]}. Aucun agenda n'a été lu.`;
  if (texte === CALDAV_AUCUN_AGENDA)
    return "Vous n'avez aucun agenda sur le serveur d'agenda.";
  if (AUCUN_LISIBLE.test(texte))
    return "Aucun de vos agendas ne peut être lu : aucun événement n'a été lu.";
  const nomme = NOMME_ILLISIBLE.exec(texte);
  if (nomme?.[1])
    return `L'agenda ${nomme[1]} ne peut pas être lu : aucun événement n'a été lu.`;
}

function refusOutlook(texte: string): string | undefined {
  const demande = arguments_(texte);
  if (demande) return demande;
  if (texte === OUTLOOK_AGENDA_ILLISIBLE)
    return "Microsoft 365 a rendu un agenda illisible : aucun événement n'a pu être lu.";
}

/** En français, une lecture de l'agenda ou de la liste des agendas ; undefined pour tout autre texte. */
export function evenementsPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr" || !estUneLectureAgenda(name)) return;
  const partie = partieAgendaDuResultat(answer.trim());
  if (partie) {
    if (name === CALDAV_AGENDAS)
      return "agendas" in partie ? agendasDits(partie.agendas) : undefined;
    return "evenements" in partie
      ? evenementsDits(partie.evenements, name === OUTLOOK_EVENEMENTS)
      : undefined;
  }
  const texte = texteDuConnecteur(answer);
  if (name === CALDAV_AGENDAS)
    return texte === CALDAV_AUCUN_AGENDA
      ? "Vous n'avez aucun agenda sur le serveur d'agenda."
      : undefined;
  return name === OUTLOOK_EVENEMENTS ? refusOutlook(texte) : refusCaldav(texte);
}
