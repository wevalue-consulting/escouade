// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  CALDAV_AUCUN_AGENDA,
  CALDAV_DUREE_INVALIDE,
  CALDAV_HEURE_ILLISIBLE,
  FENETRE_A_L_ENVERS,
  FENETRE_ILLISIBLE,
  fenetreTropLongue,
  type ManqueCreneaux,
  OUTLOOK_AGENDA_ILLISIBLE,
  OUTLOOK_DUREE_INVALIDE,
  OUTLOOK_DUREE_TROP_LONGUE,
  OUTLOOK_TROP_D_EVENEMENTS,
  outlookInconnus,
  outlookSansDisponibilites,
  type PartieCreneaux,
  partieCreneauxDuResultat,
} from "@openbot/shared/agenda-creneaux";
import {
  CALDAV_AGENDA_ATTENDU,
  CALDAV_AGENDAS_ATTENDUS,
} from "@openbot/shared/agenda-evenements";
import { intlLocale, locale } from "../i18n";
import { TROU, texteDuConnecteur } from "./agenda-ecriture";
import {
  type DetailVue,
  type ElementVue,
  sansEchappement,
  type ValeurVue,
} from "./agenda-evenements";

/**
 * #1613 : le résultat de `find_free_slots`, dit à la personne.
 *
 * Le connecteur l'écrit pour le collègue IA, en anglais, et le fil l'ouvrait tel quel : des heures
 * ISO, celles d'Outlook en UTC (une ou deux heures de moins qu'à Paris), et, quand les
 * disponibilités sont incertaines, la consigne donnée au modèle (« Do not propose a time. »).
 *
 * #1665 : le fil ne relit plus ce texte. Un identifiant d'agenda ou une adresse, écrits par un tiers,
 * pourraient y imiter une autre phrase (revues de la PR 1630). Il lit la partie structurée que le
 * connecteur écrit en dernière ligne (`shared/agenda-creneaux.ts`), et la dit en français, aux heures
 * du fuseau de la personne, par un composant (`creneaux-libres.tsx`) : chaque valeur d'un tiers y
 * est un nœud de texte, sous un libellé écrit ici, jamais du Markdown ni mise bout à bout avec un
 * autre champ. Sans cette ligne (une conversation d'avant, une ligne absente ou d'une autre forme),
 * le fil montre la réponse brute.
 *
 * Seuls les refus de texte fixe, sans valeur d'un tiers, sont encore reconnus à leur texte, et
 * montrés en texte brut.
 */

const CALDAV = "mcp__agenda__find_free_slots";
const OUTLOOK = "mcp__microsoft-365__find_free_slots";

/** Les recherches de créneaux, dont le résultat porte une partie structurée que l'écran retire du brut. */
export function estUneRechercheDeCreneaux(name: string): boolean {
  return name === CALDAV || name === OUTLOOK;
}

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

export function heuresDeLaPersonne(): string {
  const zone = fuseau();
  return zone
    ? `Heures de votre fuseau horaire (${zone}).`
    : "Heures de votre fuseau horaire.";
}

// ---------------------------------------------------------------------------------------------
// La partie structurée, en vue pour l'écran (`CreneauxLibres`, `creneaux-libres.tsx`).
// ---------------------------------------------------------------------------------------------

/**
 * Ce que le fil montre d'une recherche de créneaux : une phrase écrite par le fil, les créneaux
 * (écrits par le fil depuis leurs instants), puis les agendas ou les invités, chacun en nœud de
 * texte sous son libellé (`ElementDetaille`, comme une lecture d'agenda). Aucune valeur d'un tiers
 * ne passe par le Markdown.
 */
export type CreneauxVue = {
  entete: string;
  creneaux: readonly string[];
  elements: readonly ElementVue[];
};

/** Une valeur d'un tiers, sans l'échappement Markdown du connecteur, une seule fois chacune. */
const valeurs = (liste: readonly string[]): ValeurVue[] =>
  [...new Set(liste.map(sansEchappement))].map((texte) => ({ texte }));

/** Les créneaux, tous lisibles, ou undefined. */
function creneauxDits(
  liste: readonly { debut: string; fin: string }[],
): string[] | undefined {
  const dits: string[] = [];
  for (const c of liste) {
    const debut = instant(c.debut);
    const fin = instant(c.fin);
    if (!debut || !fin) return;
    dits.push(plage(debut, fin));
  }
  return dits;
}

/** Les libellés de ce qui manque, selon que des créneaux sont comptés ou non. */
const NON_COMPTES: Record<ManqueCreneaux["cause"], string> = {
  muet: "Non comptés, sans disponibilités données",
  illisible: "Ne peuvent pas être lus",
  objet: "Un événement illisible",
  serie: "Une série trop longue pour être lue",
  ecarte: "Non lus, disponibilités inconnues",
};

const INCERTAINS: Record<ManqueCreneaux["cause"], string> = {
  ...NON_COMPTES,
  muet: "Disponibilités non données par le serveur",
};

/** Les agendas, sous un libellé par cause, dans l'ordre où le connecteur les donne. */
function agendasVus(
  comptes: readonly string[] | undefined,
  manques: readonly ManqueCreneaux[],
  libelles: Record<ManqueCreneaux["cause"], string>,
): ElementVue[] {
  const causes = [...new Set(manques.map((m) => m.cause))];
  const details: DetailVue[] = [
    ...(comptes ? [["Comptés", valeurs(comptes)] as const] : []),
    ...causes.map(
      (cause) =>
        [
          libelles[cause],
          valeurs(
            manques.filter((m) => m.cause === cause).map((m) => m.agenda),
          ),
        ] as const,
    ),
  ];
  return details.length ? [{ etiquettes: [], tete: "Agendas", details }] : [];
}

function caldavVu(partie: PartieCreneaux): CreneauxVue | undefined {
  if ("creneaux" in partie) {
    const { duree, agendas, liste, manques = [] } = partie.creneaux;
    if (!liste.length)
      return {
        entete: "Aucun créneau libre de cette durée dans cette période.",
        creneaux: [],
        elements: agendasVus(undefined, manques, NON_COMPTES),
      };
    const creneaux = creneauxDits(liste);
    if (!creneaux || duree === undefined || !agendas) return;
    return {
      entete: `Créneaux libres de ${duree} minutes. ${heuresDeLaPersonne()}`,
      creneaux,
      elements: agendasVus(agendas, manques, NON_COMPTES),
    };
  }
  if ("incertain" in partie)
    return {
      entete: `Vos disponibilités ne sont pas certaines. ${AUCUN}`,
      creneaux: [],
      elements: agendasVus(undefined, partie.incertain.manques, INCERTAINS),
    };
  if ("refus" in partie) {
    const { cause, agendas } = partie.refus;
    const [entete, libelle] =
      cause === "inconnu"
        ? [
            "Vous n'avez aucun agenda avec l'identifiant demandé par le collègue IA. Aucun agenda n'a été lu.",
            "Identifiant demandé",
          ]
        : cause === "illisible"
          ? [
              `Cet agenda ne peut pas être lu : ses disponibilités sont inconnues. ${AUCUN}`,
              "Demandé",
            ]
          : [
              `Aucun de vos agendas ne peut être lu : vos disponibilités sont inconnues. ${AUCUN}`,
              "Non lus",
            ];
    return {
      entete,
      creneaux: [],
      elements: [
        {
          etiquettes: [],
          tete: "Agendas",
          details: [[libelle, valeurs(agendas)]],
        },
      ],
    };
  }
}

function outlookVu(partie: PartieCreneaux): CreneauxVue | undefined {
  if ("creneaux" in partie) {
    const { liste } = partie.creneaux;
    if (!liste.length)
      return {
        entete: "Aucun créneau de cette période ne convient à tout le monde.",
        creneaux: [],
        elements: [],
      };
    const creneaux = creneauxDits(liste);
    if (!creneaux) return;
    return {
      entete: `Créneaux libres trouvés dans Outlook. ${heuresDeLaPersonne()}`,
      creneaux,
      elements: [],
    };
  }
  if ("inconnus" in partie) {
    const { invites, sansAdresse } = partie.inconnus;
    return {
      entete: `Les disponibilités n'ont pas pu être vérifiées pour tout le monde. ${AUCUN}`,
      creneaux: [],
      elements: [
        {
          etiquettes: [],
          tete: "Disponibilités inconnues",
          details: [
            ["Invités", valeurs(invites)],
            [
              "Sans adresse",
              sansAdresse
                ? {
                    texte: `${sansAdresse} ${sansAdresse > 1 ? "personnes" : "personne"}`,
                  }
                : undefined,
            ],
          ],
        },
      ],
    };
  }
}

/**
 * La vue d'une recherche de créneaux, depuis sa partie structurée ; undefined sans elle, et le fil
 * montre alors un refus de texte fixe (`creneauxPourPersonne`) ou la réponse brute.
 */
export function creneauxVusPourPersonne(
  name: string,
  answer: string | undefined,
): CreneauxVue | undefined {
  if (!answer || locale() !== "fr" || !estUneRechercheDeCreneaux(name)) return;
  const partie = partieCreneauxDuResultat(answer.trim());
  if (!partie) return;
  return name === CALDAV ? caldavVu(partie) : outlookVu(partie);
}

// ---------------------------------------------------------------------------------------------
// Les refus de texte fixe, sans valeur d'un tiers.
// ---------------------------------------------------------------------------------------------

const RIEN_LU = "Aucun agenda n'a été lu.";

/** Une phrase dont la seule valeur est un nombre que le connecteur écrit lui-même. */
function nombreDans(
  phrase: (trou: string) => string,
  texte: string,
): string | undefined {
  const [avant = "", apres = ""] = phrase(TROU).split(TROU);
  if (!texte.startsWith(avant) || !texte.endsWith(apres)) return;
  const nombre = texte.slice(avant.length, texte.length - apres.length);
  return /^\d{1,4}$/.test(nombre) ? nombre : undefined;
}

/**
 * #1614 : une demande mal formée du collègue IA, refusée avant toute lecture : la période ou la
 * durée (code commun à `find_free_slots` et à `list_events`). Des textes fixes seulement.
 */
export function arguments_(texte: string): string | undefined {
  if (texte === CALDAV_AGENDA_ATTENDU)
    return `Le collègue IA n'a pas nommé d'agenda valide. ${RIEN_LU}`;
  if (texte === CALDAV_AGENDAS_ATTENDUS)
    return `Le collègue IA a demandé une liste d'agendas invalide : de 1 à 20 agendas. ${RIEN_LU}`;
  if (texte === FENETRE_ILLISIBLE)
    return `Le collègue IA a demandé une période illisible. ${RIEN_LU}`;
  if (texte === FENETRE_A_L_ENVERS)
    return `Le collègue IA a demandé une période qui finit avant de commencer. ${RIEN_LU}`;
  const jours = nombreDans(fenetreTropLongue, texte);
  if (jours)
    return `Le collègue IA a demandé une période de plus de ${jours} jours. ${RIEN_LU}`;
  if (texte === CALDAV_DUREE_INVALIDE || texte === OUTLOOK_DUREE_INVALIDE)
    return `Le collègue IA a demandé une durée invalide : un nombre entier de minutes, de 5 à 480. ${RIEN_LU}`;
}

function refusCaldav(texte: string): string | undefined {
  if (texte === CALDAV_HEURE_ILLISIBLE)
    return `L'heure d'un événement n'a pas pu être lue : son fuseau horaire n'est pas reconnu. ${AUCUN}`;
  if (texte === CALDAV_AUCUN_AGENDA)
    return "Vous n'avez aucun agenda sur le serveur d'agenda.";
}

/** « attendee #1, attendee #3 » : les invités qu'Outlook a laissés sans réponse, par leur rang. */
const RANGS = /^attendee #\d{1,3}(?:, attendee #\d{1,3})*$/;

function refusOutlook(texte: string): string | undefined {
  if (texte === OUTLOOK_DUREE_TROP_LONGUE)
    return "La durée demandée ne tient pas dans cette période.";
  if (texte === OUTLOOK_TROP_D_EVENEMENTS)
    return `Votre agenda compte plus d'événements que ceux lus. ${AUCUN}`;
  if (texte === OUTLOOK_AGENDA_ILLISIBLE)
    return `Microsoft 365 a rendu un agenda illisible : vos disponibilités ne sont pas vérifiées. ${AUCUN}`;
  const tete = `Microsoft 365 n'a pas rendu les disponibilités de tous les agendas demandés. ${AUCUN}`;
  if (texte === outlookSansDisponibilites("")) return tete;
  const [avant = "", apres = ""] = outlookSansDisponibilites(
    ` ${outlookInconnus(TROU)}`,
  ).split(TROU);
  if (!texte.startsWith(avant) || !texte.endsWith(apres)) return;
  const rangs = texte.slice(avant.length, texte.length - apres.length);
  if (!RANGS.test(rangs)) return;
  return `${tete}\nDisponibilités inconnues : ${rangs.replace(/attendee #/g, "invité n° ")}.`;
}

/**
 * En français, un refus de texte fixe d'une recherche de créneaux libres, que le fil montre en texte
 * brut ; undefined pour tout autre texte, et pour un résultat qui porte une partie structurée
 * (`creneauxVusPourPersonne`).
 */
export function creneauxPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (!answer || locale() !== "fr" || !estUneRechercheDeCreneaux(name)) return;
  if (partieCreneauxDuResultat(answer.trim())) return;
  const texte = texteDuConnecteur(answer);
  return (
    arguments_(texte) ??
    (name === CALDAV ? refusCaldav(texte) : refusOutlook(texte))
  );
}
