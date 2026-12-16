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

/** Les étiquettes en tête d'un événement : écrites par le fil, jamais par un tiers. */
const AFFICHAGES: Record<AffichageAgenda, string> = {
  free: "Affiché comme libre",
  tentative: "Provisoire",
  busy: "Affiché comme occupé",
  oof: "Affiché comme absent",
  workingElsewhere: "Affiché comme travaillant ailleurs",
  unknown: "Affichage inconnu",
  unavailable: "Indisponible",
};

/** Une valeur sur une seule ligne : un saut de ligne n'ouvre pas d'élément à elle. */
const surUneLigne = (valeur: string) => valeur.replace(/\s*[\r\n]+\s*/g, " ");

/**
 * Un élément d'une liste du fil, en Markdown : sa tête, écrite par le fil, puis ses détails, un par
 * ligne, chacun sous son libellé en gras (revues de la PR 1630). Une valeur écrite par un tiers
 * reste dans son seul élément : elle n'y est jamais mise bout à bout avec un autre champ, ni avec
 * un texte du fil. Une liste de valeurs (des invités) donne un sous-élément par valeur, jamais une
 * jonction par virgules qu'une valeur pourrait imiter. Un lieu « Salle 3 · organisé par … · annulé »
 * se lit donc sous « Lieu », et un invité « bob@x.example, et 40 autres » reste un seul invité.
 *
 * #1665 : à réutiliser pour les créneaux libres. Une valeur absente ou une liste vide est sautée.
 */
export function elementDetaille(
  tete: string,
  details: readonly (readonly [
    libelle: string,
    valeur: string | readonly string[] | undefined,
  ])[],
): string {
  return [
    `- ${tete}`,
    ...details.flatMap(([libelle, valeur]) => {
      if (valeur === undefined || valeur.length === 0) return [];
      if (typeof valeur === "string")
        return [`  - **${libelle}** : ${surUneLigne(valeur)}`];
      return [
        `  - **${libelle}** :`,
        ...valeur.map((v) => `    - ${surUneLigne(v)}`),
      ];
    }),
  ].join("\n");
}

/**
 * Ce que le Markdown d'une valeur CalDAV mettrait en forme et que le connecteur n'échappe pas
 * (`markdown-link.ts` laisse `*`, `_` et `~`) : un objet `**Annulé**` ne prend pas le style des
 * étiquettes de tête. Les valeurs d'Outlook ne passent pas ici : un objet y est un lien du
 * connecteur, et une adresse un lien automatique, que l'échappement casserait.
 */
const sansMiseEnForme = (valeur: string) => valeur.replace(/[*_~]/g, "\\$&");

/** Un événement : son moment et ses étiquettes en tête, puis ses détails. */
function evenementDit(
  e: EvenementAgenda,
  echapper: (valeur: string) => string,
): string | undefined {
  const quand = e.heureIllisible
    ? "heure illisible (fuseau horaire non reconnu)"
    : momentDit(e);
  if (!quand) return;
  let serie: string | undefined;
  if (e.serie) {
    if (e.deplaceDe) {
      const origine = momentDit(e.deplaceDe);
      if (!origine) return;
      serie = `occurrence déplacée, prévue le ${origine}`;
    } else serie = "occurrence d'une série";
  }
  const etiquettes = [
    e.annule ? "Annulé" : undefined,
    e.prive ? "Privé, sans détail" : undefined,
    e.occupeSansDetail ? "Occupé, sans détail" : undefined,
    e.affichage ? AFFICHAGES[e.affichage] : undefined,
  ].filter((x): x is string => !!x);
  const valeur = (v: string | undefined) => (v ? echapper(v) : undefined);
  return elementDetaille(
    [...etiquettes.map((x) => `**${x}**`), quand].join(SEPARATEUR),
    [
      ["Objet", valeur(e.objet)],
      ["Agenda", valeur(e.agenda)],
      ["Série", serie],
      ["Lieu", valeur(e.lieu)],
      ["Organisateur", valeur(e.organisateur)],
      ["Invités", e.invites?.map(echapper)],
      // Écrit par le fil, dans son propre détail : jamais à la suite d'une valeur.
      ["Autres invités", e.invitesEnPlus ? String(e.invitesEnPlus) : undefined],
      ["Notes", valeur(e.notes)],
    ],
  );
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
  const echapper = outlook ? (v: string) => v : sansMiseEnForme;
  if (outlook)
    tete = `Événements de votre agenda Outlook. ${heuresDeLaPersonne()}`;
  else {
    const periode = lus.periode && momentDit(lus.periode);
    if (!periode || !lus.agendas) return;
    // Les agendas lus, un par élément.
    tete = [
      `Période lue : ${periode}. ${heuresDeLaPersonne()}`,
      "",
      "Agendas lus :",
      "",
      ...lus.agendas.map((a) => `- ${surUneLigne(sansMiseEnForme(a))}`),
      // Un paragraphe entre les deux listes, pour qu'elles ne se fondent pas en une seule.
      "",
      "Événements :",
    ].join("\n");
  }
  const dits = lus.liste.map((e) => evenementDit(e, echapper));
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
    ...(lus.manques ?? []).map((m) =>
      MANQUES[m.cause](sansMiseEnForme(m.agenda)),
    ),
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
  "lecture-ecriture": "Lecture et écriture",
  "lecture-seule": "Lecture seule : aucune entrée ne peut y être créée",
  lecture:
    "Lecture ; le serveur ne dit pas si des entrées peuvent y être créées",
  disponibilites:
    "Disponibilités seules : seules les heures occupées sont lues, sans détail",
  aucun: "Ne peut pas être lu",
};

function agendasDits(lus: AgendasLus): string {
  return [
    `Vos agendas. Leurs heures sont lues et écrites dans le fuseau horaire ${lus.zone}.`,
    "",
    ...lus.liste.map((a) =>
      elementDetaille(`**${DROITS[a.droits]}**`, [
        ["Nom", a.nom && sansMiseEnForme(a.nom)],
        ["Identifiant", sansMiseEnForme(a.id)],
      ]),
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
