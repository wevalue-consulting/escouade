// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#188, #1448) : ce que « Nouveau collègue IA » écrit dans « Ce qu'il fait » quand la
 * personne laisse les consignes vides, en français et en anglais, la langue de l'interface à la
 * création. L'application l'écrit (`defaultInstructions`, `new-bot-sheet.tsx`) ; la recherche de la
 * barre de gauche ne le lit pas (`roleText`, `server/src/channels/collegues.ts`) : ces phrases ne
 * disent pas ce que fait le collègue IA, et « sujet » ou « réponses » trouveraient tous ceux créés
 * sans consignes. Une seule source, pour que l'écriture et la recherche ne divergent pas.
 */

/**
 * Un collègue IA qui tourne ici : pour lui, c'est aussi sa consigne système, au vouvoiement comme
 * le paquet `service-public`.
 */
export function roleParDefautIntegre(name: string): {
  fr: string;
  en: string;
} {
  return {
    fr: `Vous êtes ${name}. Aidez les personnes avec qui vous travaillez, quel que soit le sujet, avec des réponses claires et brèves.`,
    en: `You are ${name}. Help the people you work with on whatever they bring you, clearly and briefly.`,
  };
}

/** Un collègue IA qu'un autre cadre fait tourner : une ligne qui dit d'où il vient. */
export function roleParDefautConnecte(framework: string): {
  fr: string;
  en: string;
} {
  return {
    fr: `Connecté depuis ${framework}.`,
    en: `Connected from ${framework}.`,
  };
}

/** Un repère que ni un nom ni un cadre ne contiennent. */
const TROU = "\u0000";

/**
 * Le motif d'une de ces phrases, quel que soit le nom ou le cadre : un collègue IA renommé après sa
 * création garde « Vous êtes <ancien nom>. ». Le texte fixe est lu tel quel, la place du nom
 * accepte tout sauf un saut de ligne.
 */
function motif(phrase: string): RegExp {
  const [avant = "", apres = ""] = phrase.split(TROU);
  const lu = (texte: string) => texte.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${lu(avant)}[^\\n]+?${lu(apres)}`, "gu");
}

/** Les phrases par défaut, dans les deux langues, telles que la recherche les écarte. */
export const ROLES_PAR_DEFAUT: readonly RegExp[] = [
  roleParDefautIntegre(TROU),
  roleParDefautConnecte(TROU),
].flatMap(({ fr, en }) => [motif(fr), motif(en)]);
