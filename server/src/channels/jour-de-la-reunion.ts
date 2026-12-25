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

const MOIS = [
  "janvier",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "decembre",
];

/** `2026-12-18`, `2026_12_18`, `20261218` ; `18/12/2026`, l'ordre français ; `18 décembre 2026`. */
const ANNEE_DEVANT = /(?<!\d)(20\d{2})([-_. ]?)(\d{2})\2(\d{2})(?!\d)/g;
const JOUR_DEVANT = /(?<!\d)(\d{1,2})([-_. /])(\d{1,2})\2(20\d{2})(?!\d)/g;
const EN_LETTRES = new RegExp(
  `(?<!\\d)(?:(\\d{1,2})(?:er)?[-_ ](?:au|et)[-_ ])?(\\d{1,2})(?:er)?[-_ ](${MOIS.join("|")})[-_ ](20\\d{2})(?!\\d)`,
  "g",
);
const MAX_LU = 500;
/** Le fuseau de la personne n'est pas connu ici : à UTC+14, le jour a commencé 14 h plus tôt. */
const AVANCE_MAX_MS = 14 * 3_600_000;

/** Le seul jour complet que ces textes écrivent, `AAAA-MM-JJ`, ou `undefined`. */
export function jourEcrit(
  textes: readonly (string | undefined)[],
  maintenant = new Date(),
): string | undefined {
  const vus = new Set<string>();
  const ajouter = (annee?: string, mois?: string, jour?: string) => {
    const iso = `${annee}-${mois?.padStart(2, "0")}-${jour?.padStart(2, "0")}`;
    const date = new Date(`${iso}T00:00:00Z`);
    // Un 31 février n'est pas une date.
    if (!Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso))
      vus.add(iso);
  };
  for (const brut of textes) {
    const texte = (brut ?? "")
      .slice(0, MAX_LU)
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase();
    for (const [, a, , m, j] of texte.matchAll(ANNEE_DEVANT)) ajouter(a, m, j);
    for (const [, j, , m, a] of texte.matchAll(JOUR_DEVANT)) ajouter(a, m, j);
    for (const [, debut, j, m, a] of texte.matchAll(EN_LETTRES)) {
      const mois = String(MOIS.indexOf(m ?? "") + 1);
      ajouter(a, mois, j);
      // « Du 17 au 18 décembre » : deux jours, donc aucun.
      if (debut) ajouter(a, mois, debut);
    }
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
  `${NOTE_JOUR_INCONNU}\n[document created in Docs on ${creation}. That is not the day of the meeting, which may have taken place days before: use it only to ask, for example whether the meeting took place that day.]`;

/** Une partie lue sans le début du fichier : son en-tête a pu donner le jour. */
export const NOTE_JOUR_AU_DEBUT =
  "[meeting day: given, or said to be missing, with the first part of this file.]";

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
