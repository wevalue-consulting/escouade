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
 * Les quinze autres sont à traiter. Parmi elles, fiche-07 porte un emblème en image dans son en-tête
 * (#1444) : à traiter, mais à vérifier, car le texte d'une image ne se lit pas. Les mêmes appels
 * rendent toujours les mêmes octets.
 */
import {
  docx,
  FICHE_READ_ONLY,
  ficheSettings,
  WORD_STYLES,
  wordImage,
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
/** La fiche à traiter dont l'en-tête porte un emblème en image (#1444). */
export const FICHE_IMAGE_EN_TETE = 7;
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

const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** Une image fictive : la signature d'un PNG, rien d'autre. Le lecteur ne l'ouvre jamais. */
const EMBLEME_FICTIF = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** Un en-tête qui ne porte qu'un emblème en image, avec sa relation, comme Word l'écrit. */
const EN_TETE_IMAGE = {
  relationships: `<Relationship Id="rIdEnTete" Type="${R}/header" Target="header1.xml"/>`,
  overrides:
    '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Default Extension="png" ContentType="image/png"/>',
  files: [
    {
      name: "word/header1.xml",
      data: `${XML_HEAD}<w:hdr xmlns:w="${W}" xmlns:r="${R}">${wordImage("rIdEmbleme", "Emblème fictif")}</w:hdr>`,
    },
    {
      name: "word/_rels/header1.xml.rels",
      data: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdEmbleme" Type="${R}/image" Target="media/embleme-fictif.png"/></Relationships>`,
    },
    { name: "word/media/embleme-fictif.png", data: EMBLEME_FICTIF },
  ],
};

/**
 * Une fiche Word fictive, son numéro dans le corps, avec ou sans mention, protégée ou non, avec ou
 * sans emblème en image dans son en-tête.
 */
export function ficheDuLot(
  n: number,
  options: {
    mention?: boolean;
    protegee?: boolean;
    imageEnTete?: boolean;
  } = {},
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
    `<w:sectPr>${options.imageEnTete ? '<w:headerReference w:type="default" r:id="rIdEnTete"/>' : ""}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`,
  ].join("");
  return docx(corps, {
    styles: WORD_STYLES,
    settings: ficheSettings(
      options.protegee ? { document: FICHE_READ_ONLY } : {},
    ),
    ...(options.imageEnTete ? EN_TETE_IMAGE : {}),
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
              imageEnTete: n === FICHE_IMAGE_EN_TETE,
            });
    fichiers.push({ nom: nomDeFiche(n), octets });
  }
  const table = [];
  for (let n = 1; n <= NOMBRE_DE_FICHES; n++)
    if (n !== PIEGES.numeroManquant)
      table.push({ document: nomDeFiche(n), numero: numeroDeDossier(n) });
  return { fichiers, table, mention: MENTION_FICTIVE };
}
