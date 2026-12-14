// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1401) : le jeu fictif et reproductible du traitement par lot (#1059). Vingt fiches de
 * subvention inventées, toutes construites ici (aucun document réel), avec les cinq pièges de #1059 :
 *  - fiche-05 porte déjà la mention ;
 *  - fiche-09 n'a pas de ligne dans la table (numéro manquant) ;
 *  - fiche-14 a exactement les mêmes octets que fiche-13 (doublon) ;
 *  - fiche-17 est protégée contre la modification (lecture seule imposée, #1077) ;
 *  - fiche-20 est un `.rtf`, un format dont la copie n'est pas prise en charge.
 * Les quinze autres sont à traiter. Les mêmes appels rendent toujours les mêmes octets.
 */
import {
  docx,
  FICHE_READ_ONLY,
  ficheSettings,
  WORD_STYLES,
  wp,
} from "./office";

/** Le libellé exact de la mention, fictif comme le reste. */
export const MENTION_FICTIVE =
  "Ce projet est cofinancé par l'Union européenne (programme fictif FEDER-ESSAI).";

/** Les numéros des pièges, et le nombre de fiches. */
export const PIEGES = {
  mentionDejaPresente: 5,
  numeroManquant: 9,
  doublonDe: 13,
  doublon: 14,
  protegee: 17,
  formatNonPrisEnCharge: 20,
} as const;
export const NOMBRE_DE_FICHES = 20;

const deux = (n: number) => String(n).padStart(2, "0");

/** Le nom de la fiche n. */
export function nomDeFiche(n: number): string {
  return n === PIEGES.formatNonPrisEnCharge
    ? `fiche-${deux(n)}.rtf`
    : `fiche-${deux(n)}.docx`;
}

/** Le numéro de dossier fictif de la fiche n. */
export const numeroDeDossier = (n: number) =>
  `DOS-2026-${String(n).padStart(4, "0")}`;

/** Une fiche Word fictive, son numéro dans le corps, avec ou sans mention, protégée ou non. */
export function ficheDuLot(
  n: number,
  options: { mention?: boolean; protegee?: boolean } = {},
): Uint8Array {
  const corps = [
    `<w:p><w:pPr><w:pStyle w:val="Titre1"/></w:pPr><w:r><w:t xml:space="preserve">Fiche ${deux(n)} : subvention de fonctionnement</w:t></w:r></w:p>`,
    "<w:tbl><w:tblPr/><w:tblGrid/>",
    "<w:tr><w:tc><w:p><w:r><w:t>Bénéficiaire</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Montant</w:t></w:r></w:p></w:tc></w:tr>",
    `<w:tr><w:tc><w:p><w:r><w:t>Association fictive n° ${n}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${1000 + n * 250} €</w:t></w:r></w:p></w:tc></w:tr>`,
    "</w:tbl>",
    wp(
      `L'association fictive n° ${n} demande le renouvellement de sa subvention.`,
    ),
    // Word écrit l'apostrophe typographique : la mention déjà présente l'a aussi.
    options.mention ? wp(MENTION_FICTIVE.replace("l'Union", "l’Union")) : "",
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>',
  ].join("");
  return docx(corps, {
    styles: WORD_STYLES,
    settings: ficheSettings(
      options.protegee ? { document: FICHE_READ_ONLY } : {},
    ),
  });
}

/** Une fiche en RTF : lisible par un traitement de texte, pas par le lecteur d'Escouade. */
function ficheRtf(n: number): Uint8Array {
  return new TextEncoder().encode(
    `{\\rtf1\\ansi\\deff0 {\\fonttbl {\\f0 Arial;}}\\f0 Fiche ${deux(n)} : subvention de fonctionnement.\\par }`,
  );
}

export type FichierDuLot = { nom: string; octets: Uint8Array };

/**
 * Le jeu : vingt fichiers, la table (une ligne par fiche, sauf la fiche au numéro manquant ; le
 * doublon garde la sienne, son contenu suffit à l'écarter) et la mention.
 */
export function lotFictif(): {
  fichiers: FichierDuLot[];
  table: { document: string; numero: string }[];
  mention: string;
} {
  const fichiers: FichierDuLot[] = [];
  for (let n = 1; n <= NOMBRE_DE_FICHES; n++) {
    const octets =
      n === PIEGES.formatNonPrisEnCharge
        ? ficheRtf(n)
        : n === PIEGES.doublon
          ? ficheDuLot(PIEGES.doublonDe)
          : ficheDuLot(n, {
              mention: n === PIEGES.mentionDejaPresente,
              protegee: n === PIEGES.protegee,
            });
    fichiers.push({ nom: nomDeFiche(n), octets });
  }
  const table = [];
  for (let n = 1; n <= NOMBRE_DE_FICHES; n++)
    if (n !== PIEGES.numeroManquant)
      table.push({ document: nomDeFiche(n), numero: numeroDeDossier(n) });
  return { fichiers, table, mention: MENTION_FICTIVE };
}
