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
  type PersonneAgenda,
  partieAgendaDuResultat,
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
 * Le connecteur écrit ce résultat pour le collègue IA, en anglais. Le fil ne relit pas ce texte : il
 * lit la partie structurée que le connecteur écrit en dernière ligne (`shared/agenda-evenements.ts`),
 * où chaque champ écrit par un tiers est à sa place. Il n'en fait pas de Markdown (revues de la PR
 * 1630) : il en fait une vue, que le composant `LectureAgenda`
 * (`components/channels/lecture-agenda.tsx`) rend en éléments, chaque valeur d'un tiers en texte,
 * jamais interprété. Sans partie structurée (une conversation d'avant, une ligne absente ou d'une
 * autre forme), le fil montre la réponse brute.
 *
 * Seuls les refus avant toute lecture, écrits par le connecteur, sont encore reconnus à leur texte,
 * et montrés en texte brut (`evenementsPourPersonne`).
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

/** Ce que `markdownText` du serveur échappe, une fois : la valeur telle que le tiers l'a écrite. */
export const sansEchappement = (texte: string) =>
  texte.replace(/\\([\\[\]`<&])/g, "$1");

// ---------------------------------------------------------------------------------------------
// La vue : rien que du texte, et des liens dont l'adresse est vérifiée ici.
// ---------------------------------------------------------------------------------------------

/** Une valeur : du texte, et un lien si l'adresse est vérifiée (https, ou `mailto:` d'une adresse). */
export type ValeurVue = {
  texte: string;
  lien?: string;
  /**
   * Le texte autour du lien, hors du lien : le nom d'une personne avant son adresse. Le lien ne
   * couvre que `texte`, l'adresse elle-même, pour qu'un nom qui contient une adresse ne trompe pas.
   */
  avant?: string;
  apres?: string;
};

/** Un détail sous son libellé : une valeur, ou une liste de valeurs (des invités). */
export type DetailVue = readonly [
  libelle: string,
  valeur: ValeurVue | readonly ValeurVue[] | undefined,
];

/**
 * Un élément d'une liste du fil : en tête, des étiquettes et un titre écrits par le fil ; dessous,
 * des détails. #1665 : la même vue sert aux créneaux libres (`ElementDetaille`).
 */
export type ElementVue = {
  etiquettes: readonly string[];
  tete: string;
  details: readonly DetailVue[];
};

export type LectureVue =
  | {
      genre: "evenements";
      entete: string;
      agendasLus?: readonly string[];
      elements: readonly ElementVue[];
      vide?: string;
      notes: readonly string[];
    }
  | { genre: "agendas"; entete: string; elements: readonly ElementVue[] };

const texte = (v: string | undefined): ValeurVue | undefined =>
  v ? { texte: sansEchappement(v) } : undefined;

/** Un lien https, ou rien : jamais une autre adresse. */
function https(adresse: string | undefined): string | undefined {
  if (!adresse) return;
  try {
    const url = new URL(adresse);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Une adresse stricte, la seule dont le fil fait un lien `mailto:` (revue de la PR 1630). La RFC
 * 5322, que suit `adresseLue` côté serveur, admet `?`, `#`, `%` et `/` dans la partie locale : dans
 * un lien, ils ouvriraient une requête (`?body=`, `?cc=`), couperaient le domaine affiché ou
 * décoderaient un autre destinataire (`boss%40evil.example?#@gouv.example`). Ici, rien de tout
 * cela, ni espace ni caractère de contrôle. Une autre adresse est montrée en texte, sans lien.
 */
const ADRESSE_STRICTE =
  /^(?<locale>[A-Za-z0-9!$&'*+=^_`{|}~.-]+)@(?<domaine>[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+)$/;

/** Le lien `mailto:` d'une adresse stricte, sa partie locale encodée ; sinon rien. */
function mailto(adresse: string): string | undefined {
  const lu = ADRESSE_STRICTE.exec(adresse)?.groups;
  return lu?.locale && lu.domaine
    ? `mailto:${encodeURIComponent(lu.locale)}@${lu.domaine}`
    : undefined;
}

function personne(p: string | PersonneAgenda): ValeurVue {
  if (typeof p === "string") return { texte: sansEchappement(p) };
  const nom = p.nom ? sansEchappement(p.nom) : undefined;
  if (p.adresse) {
    const lien = mailto(p.adresse);
    if (!lien) return { texte: nom ? `${nom} (${p.adresse})` : p.adresse };
    return {
      texte: p.adresse,
      lien,
      ...(nom ? { avant: `${nom} (`, apres: ")" } : {}),
    };
  }
  return { texte: nom ? `${nom} (adresse illisible)` : "adresse illisible" };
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

function evenementVu(e: EvenementAgenda): ElementVue | undefined {
  const quand = e.heureIllisible
    ? "Heure illisible (fuseau horaire non reconnu)"
    : momentDit(e);
  if (!quand) return;
  let serie: string | undefined;
  if (e.serie) {
    if (e.deplaceDe) {
      const origine = momentDit(e.deplaceDe);
      if (!origine) return;
      serie = `Occurrence déplacée, prévue le ${origine}`;
    } else serie = "Occurrence d'une série";
  }
  const objet = texte(e.objet);
  const lien = https(e.lien);
  return {
    etiquettes: [
      e.annule ? "Annulé" : undefined,
      e.prive ? "Privé, sans détail" : undefined,
      e.occupeSansDetail ? "Occupé, sans détail" : undefined,
      e.affichage ? AFFICHAGES[e.affichage] : undefined,
    ].filter((x): x is string => !!x),
    tete: quand,
    details: [
      ["Objet", objet && lien ? { ...objet, lien } : objet],
      ["Agenda", texte(e.agenda)],
      ["Série", serie ? { texte: serie } : undefined],
      ["Lieu", texte(e.lieu)],
      [
        "Organisateur",
        e.organisateur === undefined ? undefined : personne(e.organisateur),
      ],
      ["Invités", e.invites?.map(personne)],
      // Écrit par le fil, dans son propre détail : jamais à la suite d'une valeur.
      [
        "Autres invités",
        e.invitesEnPlus ? { texte: String(e.invitesEnPlus) } : undefined,
      ],
      ["Notes", texte(e.notes)],
    ],
  };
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

function evenementsVus(
  lus: EvenementsLus,
  outlook: boolean,
): LectureVue | undefined {
  let entete: string;
  if (outlook)
    entete = `Événements de votre agenda Outlook. ${heuresDeLaPersonne()}`;
  else {
    const periode = lus.periode && momentDit(lus.periode);
    if (!periode || !lus.agendas) return;
    entete = `Période lue : ${periode}. ${heuresDeLaPersonne()}`;
  }
  const elements = lus.liste.map(evenementVu);
  if (!elements.every((e): e is ElementVue => e !== undefined)) return;
  return {
    genre: "evenements",
    entete,
    ...(outlook
      ? {}
      : { agendasLus: (lus.agendas ?? []).map(sansEchappement) }),
    elements,
    ...(elements.length
      ? {}
      : {
          vide: lus.manques?.length
            ? "Aucun événement dans ce qui a pu être lu : voir les notes ci-dessous."
            : "Aucun événement dans cette période.",
        }),
    notes: [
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
        MANQUES[m.cause](sansEchappement(m.agenda)),
      ),
    ],
  };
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

function agendasVus(lus: AgendasLus): LectureVue {
  return {
    genre: "agendas",
    entete: `Vos agendas. Leurs heures sont lues et écrites dans le fuseau horaire ${lus.zone}.`,
    elements: lus.liste.map((a) => ({
      etiquettes: [],
      tete: DROITS[a.droits],
      details: [
        ["Nom", texte(a.nom)],
        ["Identifiant", texte(a.id)],
      ],
    })),
  };
}

/**
 * La vue d'une lecture d'agenda réussie, depuis sa partie structurée ; undefined pour tout autre
 * résultat, que le fil montre comme avant.
 */
export function lectureAgendaPourPersonne(
  name: string,
  answer: string | undefined,
): LectureVue | undefined {
  if (!answer || locale() !== "fr" || !estUneLectureAgenda(name)) return;
  const partie = partieAgendaDuResultat(answer.trim());
  if (!partie) return;
  if (name === CALDAV_AGENDAS)
    return "agendas" in partie ? agendasVus(partie.agendas) : undefined;
  return "evenements" in partie
    ? evenementsVus(partie.evenements, name === OUTLOOK_EVENEMENTS)
    : undefined;
}

// ---------------------------------------------------------------------------------------------
// Les refus avant toute lecture : écrits par le connecteur, montrés en texte brut.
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

/**
 * En français, le refus d'une lecture d'agenda avant toute lecture ; undefined pour tout autre
 * texte. Le fil le montre en texte brut : l'identifiant d'agenda qu'il cite n'est pas du Markdown.
 */
export function evenementsPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr" || !estUneLectureAgenda(name)) return;
  if (partieAgendaDuResultat(answer.trim())) return;
  const texte = texteDuConnecteur(answer);
  const refus =
    name === CALDAV_AGENDAS
      ? texte === CALDAV_AUCUN_AGENDA
        ? "Vous n'avez aucun agenda sur le serveur d'agenda."
        : undefined
      : name === OUTLOOK_EVENEMENTS
        ? refusOutlook(texte)
        : refusCaldav(texte);
  return refus === undefined ? undefined : sansEchappement(refus);
}
