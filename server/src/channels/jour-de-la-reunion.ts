// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1973) : le jour de la réunion, dit au collègue IA avec sa transcription.
 *
 * POURQUOI. « Demain », dit dans une réunion, se compte depuis ce jour-là. Les consignes, elles,
 * donnent la date du jour pour tout ce qui est relatif (`todayGuidance`). Mesuré le 25/12/2026 sur un
 * petit modèle (`scripts/mesure-jour-de-la-reunion.ts`, chiffres sur l'issue) : sans jour connu, il
 * suppose que la réunion est d'aujourd'hui et inscrit l'échéance. Le résultat est à venir, donc la
 * garde des entrées passées (#1658) ne l'arrête pas.
 *
 * LE SERVEUR LIT LE JOUR, IL NE LE DEVINE PAS. Une date complète, écrite dans le nom du fichier, dans le
 * titre d'un export ou dans celui du document Docs. La création du document, elle, ne date pas la
 * réunion : Transcripts le crée au clic sur « Ouvrir dans Docs », parfois des jours après. Ce n'est qu'un
 * indice, à confirmer par la personne. Une seule date : deux dates différentes, une date à venir ou sans année ne
 * disent rien. Les jours autour sont comptés ici (`weekGuidance`, #1044). Sans jour, la note le dit, et
 * demande de le demander à la personne.
 *
 * LA NOTE EST DE NOUS. Du nom et du titre, écrits par un tiers, n'y entre qu'une date recalculée :
 * dix caractères, chiffres et tirets.
 */
import { weekGuidance } from "@openbot/shared/bot-prompt";

/** Les mois, sans accent, entiers ou abrégés (« déc. »), dans l'ordre. */
const MOIS = [
  "janv(?:ier)?",
  "fevr?(?:ier)?",
  "mars",
  "avr(?:il)?",
  "mai",
  "juin",
  "juil(?:let)?",
  "aout",
  "sept(?:embre)?",
  "oct(?:obre)?",
  "nov(?:embre)?",
  "dec(?:embre)?",
];
const UN_MOIS = `(?:${MOIS.join("|")})`;
const JOUR = "\\d{1,2}(?:er)?";

/** `2026-12-18`, `2026_12_18`, `20261218` ; `18/12/2026`, l'ordre français ; `18 décembre 2026`. */
const ANNEE_DEVANT = /(?<!\d)(20\d{2})([-_.]?)(\d{2})\2(\d{2})(?!\d)/g;
const JOUR_DEVANT = /(?<!\d)(\d{1,2})([-_. /])(\d{1,2})\2(20\d{2})(?!\d)/g;
const EN_LETTRES = new RegExp(
  `(?<!\\d)(\\d{1,2})(?:er)?[-_ ](${UN_MOIS})\\.?[-_ ](20\\d{2})(?!\\d)`,
  "g",
);

/**
 * Un second jour à côté de la date : une réunion sur plusieurs jours, ou deux dates dont une seule est
 * complète. Lequel est celui de la réunion ne se devine pas. Devant (« 17-18 décembre 2026 », « du
 * mercredi 17 au jeudi 18 ») ; derrière (« 2026-12-17-18 », mais pas l'heure de « 2026-12-18-10-30 »
 * ni de « 20261218-103000 ») ; ou ailleurs avec son mois (« du 30 novembre au 1er décembre 2026 »).
 */
const JOUR_DE_LA_SEMAINE = "(?:lun|mar|mercre|jeu|vendre|same)di|dimanche";
const DEUX_JOURS = [
  new RegExp(
    `(?<!\\d)${JOUR}(?:[-_ ,/&.]|\\b(?:au|et|a|ou|puis|${JOUR_DE_LA_SEMAINE})\\b)+#(?!iso)`,
  ),
  /#(?:iso)?(?:[-_](?=\d{1,2}(?!\d|[-_.:h]\d))|[ ,]*\b(?:au|et|ou|puis)\b)/,
  new RegExp(`(?<!\\d)${JOUR}[-_ ]*${UN_MOIS}(?![a-z])`),
];
const MAX_LU = 500;
/** Le fuseau de la personne n'est pas connu ici : à UTC+14, le jour a commencé 14 h plus tôt. */
const AVANCE_MAX_MS = 14 * 3_600_000;

/** Le seul jour complet que ces textes écrivent, `AAAA-MM-JJ`, ou `undefined`. */
export function jourEcrit(
  textes: readonly (string | undefined)[],
  maintenant = new Date(),
): string | undefined {
  const vus = new Set<string>();
  const lire = (annee: string, mois: string, jour: string) => {
    const iso = `${annee}-${mois.padStart(2, "0")}-${jour.padStart(2, "0")}`;
    const date = new Date(`${iso}T00:00:00Z`);
    // Un 31 février n'est pas une date.
    const existe =
      !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso);
    if (existe) vus.add(iso);
    return existe;
  };
  for (const brut of textes) {
    // Chaque date lue laisse un `#`, pour regarder ce qui l'entoure.
    const reste = (brut ?? "")
      .slice(0, MAX_LU)
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/#/g, " ")
      .replace(EN_LETTRES, (tout, j: string, m: string, a: string) =>
        lire(
          a,
          String(MOIS.findIndex((un) => new RegExp(`^${un}$`).test(m)) + 1),
          j,
        )
          ? "#"
          : tout,
      )
      .replace(ANNEE_DEVANT, (tout, a: string, _s, m: string, j: string) =>
        lire(a, m, j) ? "#iso" : tout,
      )
      .replace(JOUR_DEVANT, (tout, j: string, _s, m: string, a: string) =>
        lire(a, m, j) ? "#" : tout,
      );
    if (DEUX_JOURS.some((forme) => forme.test(reste))) return undefined;
  }
  const [jour, autre] = vus;
  if (!jour || autre) return undefined;
  // Une réunion transcrite a eu lieu.
  return Date.parse(jour) <= maintenant.getTime() + AVANCE_MAX_MS
    ? jour
    : undefined;
}

const DITS =
  'words such as "tomorrow", "next Thursday" or "in two weeks" said in the transcription';

/** La note quand rien ne donne le jour de la réunion. */
export const NOTE_JOUR_INCONNU = `[meeting day: not known. ${DITS[0]?.toUpperCase()}${DITS.slice(1)} count from the day of the meeting, which may not be today: never assume that it is. Unless the person has told you that day, keep those words as they were said, work out no date from them, and ask the person which day the meeting took place before you create any entry or reminder from them. A complete date said in the meeting stands as it is.]`;

/** La même, avec la création du document dans Docs : une question à poser, pas une réponse. */
export const noteJourSelonDocs = (creation: string): string =>
  `${NOTE_JOUR_INCONNU}\n[document created in Docs on ${creation}. It may not be the day of the meeting, which may have taken place days before: use it only to ask, for example whether the meeting took place that day.]`;

/** Un WebVTT lu sans son en-tête, le plus souvent la suite d'un long fichier : l'en-tête a pu donner le jour. */
export const NOTE_JOUR_SANS_EN_TETE = `${NOTE_JOUR_INCONNU}\n[If an earlier part of this same file gave the meeting day, that day stands.]`;

/** La note quand le jour est connu. `source` est une phrase fixe, de nous. */
export const noteJourConnu = (jour: string, source: string): string =>
  `[meeting day: ${jour}, given by ${source}. ${DITS[0]?.toUpperCase()}${DITS.slice(1)} count from that day, unless the person gives another day for the meeting. For someone speaking on ${jour}: ${weekGuidance(jour)} Tell the person which day you counted from, and quote the words said in the description of any entry you create from them.]`;

/**
 * La note d'une transcription lue dans un fichier : son nom, et sa première ligne quand c'est le titre
 * d'un export (`# …`) ou l'en-tête d'un WebVTT. Une parole n'est jamais lue pour y trouver un jour.
 */
export function noteDuJour(
  nom: string,
  texte: string,
  maintenant?: Date,
): string {
  const premiere = texte
    .slice(0, MAX_LU)
    .trimStart()
    .split(/\r\n?|\n/, 1)[0];
  const jour = jourEcrit(
    [nom, /^(?:# |WEBVTT)/.test(premiere ?? "") ? premiere : undefined],
    maintenant,
  );
  return jour
    ? noteJourConnu(jour, "the name or the title of the file")
    : NOTE_JOUR_INCONNU;
}
