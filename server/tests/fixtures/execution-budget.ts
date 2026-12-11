// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#653) : les classeurs Excel d'exemple du guide « Suivre chaque mois l'exécution du
 * budget » (`docs/guide/exemples/execution-budget/*.xlsx`), faits à partir des CSV d'exemple, et
 * leurs variantes pour les tests.
 *
 * Un paquet qu'Excel ouvre : chaque partie a son type (`[Content_Types].xml`), les chaînes sont
 * partagées, les montants ont le format `#,##0.00` et les codes de chapitre le format Texte. Le
 * budget voté a ses totaux en formules, avec leur valeur enregistrée, comme un classeur tenu à la
 * main ; l'exécution n'a que des valeurs, comme un export. Les entrées de l'archive sont stockées,
 * sans compression : la même construction donne les mêmes octets, que le test compare aux fichiers
 * du dépôt.
 *
 * Pour refaire les classeurs du guide après un changement des CSV, depuis `server/` :
 *
 *   bun -e 'await (await import("./tests/fixtures/execution-budget")).ecrireLesClasseursDuGuide()'
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ZipFile, zip } from "./office";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL =
  "http://schemas.openxmlformats.org/package/2006/relationships";
const TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const EXEMPLES = join(
  import.meta.dir,
  "../../../docs/guide/exemples/execution-budget",
);

/**
 * Le rang de chaque style dans `cellXfs` : montant (`#,##0.00`), en-tête (gras), code (Texte) ; puis,
 * seulement dans un classeur qui s'en sert, une date (format intégré 14), une date en format écrit
 * (`dd/mm/yyyy`) et un montant en euros, rouge s'il est négatif
 * (`#,##0.00\ "euros";[Red]\-#,##0.00\ "euros"`), dont le format a des lettres qui ne sont pas
 * celles d'une date.
 */
const STYLES = {
  montant: 1,
  entete: 2,
  code: 3,
  date: 4,
  dateEcrite: 5,
  euros: 6,
} as const;

/** La feuille de styles ; `formats` : avec les styles date, dateEcrite et euros. */
function feuilleDeStyles(formats: boolean): string {
  return (
    (formats
      ? '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00\\ &quot;euros&quot;;[Red]\\-#,##0.00\\ &quot;euros&quot;"/></numFmts>'
      : "") +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${formats ? 7 : 4}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    (formats
      ? '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
        '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
        '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      : "") +
    "</cellXfs>" +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  );
}

/** Une cellule : un texte, ou un nombre tel qu'Excel l'enregistre (`2316758.05`), et sa formule. */
export type Cellule = {
  texte?: string;
  nombre?: string;
  formule?: string;
  style?: keyof typeof STYLES;
};

/** Comment écrire le classeur. Par défaut, comme les exemples du guide. */
export type Ecriture = {
  /** Les éléments préfixés (`<x:c>`), comme certains programmes les écrivent. */
  prefixe?: boolean;
  /** Les cibles des relations en chemins absolus (`/xl/worksheets/sheet1.xml`). */
  cheminsAbsolus?: boolean;
  /** Les textes dans leur cellule (`t="inlineStr"`), sans table des chaînes partagées. */
  textesEnLigne?: boolean;
  /** Les entrées de l'archive compressées (deflate). */
  compresse?: boolean;
  /** Les cellules sans leur adresse (`r`). */
  sansAdresses?: boolean;
  /** Chaque colonne décalée d'autant de rangs vers la droite : 22 met la colonne A en W. */
  decalage?: number;
  /** Une retouche du XML de chaque partie, par son nom, pour un classeur mal formé. */
  retouche?: (partie: string, xml: string) => string;
  /**
   * Dans les textes et les noms de feuilles, l'apostrophe et le guillemet en entités nommées, et
   * chaque caractère hors ASCII en référence numérique (`&#233;`), comme certains programmes les
   * écrivent. Sinon, seuls `&`, `<` et `>` sont échappés, comme Excel le fait.
   */
  entites?: boolean;
};

/** Un texte dans du XML, échappé comme `ecriture` le dit. */
function echappe(texte: string, ecriture: Ecriture = {}): string {
  const xml = texte
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  if (!ecriture.entites) return xml;
  return xml
    .replaceAll("'", "&apos;")
    .replaceAll('"', "&quot;")
    .replace(/[\u0080-\u{10FFFF}]/gu, (c) => `&#${c.codePointAt(0)};`);
}

/** Le nom d'une colonne d'après son rang, à partir de 0 (0 : A, 26 : AA). */
export function lettre(rang: number): string {
  let nom = "";
  for (let reste = rang + 1; reste > 0; reste = Math.floor((reste - 1) / 26))
    nom = String.fromCharCode(65 + ((reste - 1) % 26)) + nom;
  return nom;
}

/** Une feuille : son nom, ses lignes à partir de la ligne 1, et son état si elle est masquée. */
export type Feuille = {
  nom: string;
  lignes: readonly (readonly Cellule[])[];
  etat?: "hidden" | "veryHidden";
};

/** Un classeur d'une feuille. */
export function classeur(
  feuille: string,
  lignes: readonly (readonly Cellule[])[],
  ecriture: Ecriture = {},
): Uint8Array {
  return classeurDeFeuilles([{ nom: feuille, lignes }], ecriture);
}

/** Un classeur, feuille par feuille, dans l'ordre des onglets. */
export function classeurDeFeuilles(
  feuilles: readonly Feuille[],
  ecriture: Ecriture = {},
): Uint8Array {
  return zip(partiesDuClasseur(feuilles, ecriture));
}

/** Les entrées de l'archive d'un classeur, pour en ajouter ou en remplacer. */
export function partiesDuClasseur(
  feuilles: readonly Feuille[],
  ecriture: Ecriture = {},
): ZipFile[] {
  const p = ecriture.prefixe ? "x:" : "";
  const ns = ecriture.prefixe ? `xmlns:x="${MAIN}"` : `xmlns="${MAIN}"`;
  const cible = (chemin: string) =>
    ecriture.cheminsAbsolus ? `/xl/${chemin}` : chemin;
  const chaines: string[] = [];
  let references = 0;
  const indexDe = (texte: string) => {
    references++;
    const deja = chaines.indexOf(texte);
    if (deja !== -1) return deja;
    chaines.push(texte);
    return chaines.length - 1;
  };
  const rangees = (lignes: Feuille["lignes"]) =>
    lignes
      .map((cellules, i) => {
        const r = i + 1;
        const xml = cellules
          .map((c, rang) => {
            const adresse = ecriture.sansAdresses
              ? ""
              : ` r="${lettre(rang + (ecriture.decalage ?? 0))}${r}"`;
            const style = c.style ? ` s="${STYLES[c.style]}"` : "";
            if (c.texte !== undefined) {
              return ecriture.textesEnLigne
                ? `<${p}c${adresse}${style} t="inlineStr"><${p}is><${p}t>${echappe(c.texte, ecriture)}</${p}t></${p}is></${p}c>`
                : `<${p}c${adresse}${style} t="s"><${p}v>${indexDe(c.texte)}</${p}v></${p}c>`;
            }
            const formule =
              c.formule === undefined
                ? ""
                : `<${p}f>${echappe(c.formule)}</${p}f>`;
            const valeur =
              c.nombre === undefined ? "" : `<${p}v>${c.nombre}</${p}v>`;
            return `<${p}c${adresse}${style}>${formule}${valeur}</${p}c>`;
          })
          .join("");
        return `<${p}row r="${r}">${xml}</${p}row>`;
      })
      .join("");
  const formats = feuilles.some((feuille) =>
    feuille.lignes.some((cellules) =>
      cellules.some((c) => c.style !== undefined && STYLES[c.style] > 3),
    ),
  );
  const colonnes = `<${p}cols><${p}col min="1" max="4" width="16" customWidth="1"/><${p}col min="5" max="5" width="60" customWidth="1"/><${p}col min="6" max="9" width="18" customWidth="1"/></${p}cols>`;
  const parties: ZipFile[] = [
    {
      name: "[Content_Types].xml",
      data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>${feuilles.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TYPE}.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>${ecriture.textesEnLigne ? "" : `<Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/>`}</Types>`,
    },
    {
      name: "_rels/.rels",
      data: `${XML}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `${XML}<${p}workbook ${ns} xmlns:r="${REL}"><${p}sheets>${feuilles.map((feuille, i) => `<${p}sheet name="${echappe(feuille.nom, ecriture)}" sheetId="${i + 1}"${feuille.etat ? ` state="${feuille.etat}"` : ""} r:id="rIdF${i + 1}"/>`).join("")}</${p}sheets></${p}workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `${XML}<Relationships xmlns="${PACKAGE_REL}">${feuilles.map((_, i) => `<Relationship Id="rIdF${i + 1}" Type="${REL}/worksheet" Target="${cible(`worksheets/sheet${i + 1}.xml`)}"/>`).join("")}<Relationship Id="rIdStyles" Type="${REL}/styles" Target="${cible("styles.xml")}"/>${ecriture.textesEnLigne ? "" : `<Relationship Id="rIdChaines" Type="${REL}/sharedStrings" Target="${cible("sharedStrings.xml")}"/>`}</Relationships>`,
    },
    ...feuilles.map((feuille, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: `${XML}<${p}worksheet ${ns}>${colonnes}<${p}sheetData>${rangees(feuille.lignes)}</${p}sheetData></${p}worksheet>`,
    })),
    {
      name: "xl/styles.xml",
      data: `${XML}<${p}styleSheet ${ns}>${feuilleDeStyles(formats).replaceAll("<", `<${p}`).replaceAll(`<${p}/`, `</${p}`)}</${p}styleSheet>`,
    },
  ];
  if (!ecriture.textesEnLigne) {
    parties.push({
      name: "xl/sharedStrings.xml",
      data: `${XML}<${p}sst ${ns} count="${references}" uniqueCount="${chaines.length}">${chaines.map((texte) => `<${p}si><${p}t>${echappe(texte, ecriture)}</${p}t></${p}si>`).join("")}</${p}sst>`,
    });
  }
  return parties.map((partie) => ({
    name: partie.name,
    data:
      ecriture.retouche && typeof partie.data === "string"
        ? ecriture.retouche(partie.name, partie.data)
        : partie.data,
    method: ecriture.compresse ? 8 : 0,
  }));
}

/**
 * Un CSV du guide en cellules : l'en-tête en gras, les codes de chapitre en texte, l'exercice et
 * les montants en nombres, tels qu'Excel les enregistre (`3180000`, `2316758.05`).
 */
export function cellulesDuCsv(csv: string): Cellule[][] {
  const [entete = [], ...corps] = csv
    .replace(/\n$/, "")
    .split("\n")
    .map((ligne) => ligne.split(";"));
  const chapitre = entete.indexOf("Chapitre");
  return [
    entete.map((texte): Cellule => ({ texte, style: "entete" })),
    ...corps.map((champs) =>
      champs.map((valeur, rang): Cellule => {
        if (rang === chapitre) return { texte: valeur, style: "code" };
        if (!/^-?\d+(,\d\d)?$/.test(valeur)) return { texte: valeur };
        const nombre = String(Number(valeur.replace(",", ".")));
        return valeur.includes(",") ? { nombre, style: "montant" } : { nombre };
      }),
    ),
  ];
}

/**
 * Le budget voté tenu à la main : le total voté de chaque chapitre (`=F2+G2+H2`) et chaque ligne
 * Total (`=SUM(F2:F8)`) en formules, chacune avec la valeur du CSV enregistrée.
 */
export function cellulesDuVote(csv: string): Cellule[][] {
  const lignes = cellulesDuCsv(csv);
  let premiere = 2;
  for (const [i, cellules] of lignes.entries()) {
    const r = i + 1;
    if (r === 1) continue;
    if (cellules[3]?.texte === "Total") {
      for (const rang of [5, 6, 7, 8]) {
        const l = lettre(rang);
        cellules[rang] = {
          ...cellules[rang],
          formule: `SUM(${l}${premiere}:${l}${r - 1})`,
        };
      }
      premiere = r + 1;
    } else {
      cellules[8] = { ...cellules[8], formule: `F${r}+G${r}+H${r}` };
    }
  }
  return lignes;
}

/** Les deux classeurs du guide, faits à partir des CSV d'exemple. */
export async function classeursDuGuide(): Promise<{
  vote: Uint8Array;
  execution: Uint8Array;
}> {
  const csv = (nom: string) => Bun.file(join(EXEMPLES, nom)).text();
  return {
    vote: classeur("Budget", cellulesDuVote(await csv("budget-vote-2026.csv"))),
    execution: classeur(
      "Exécution",
      cellulesDuCsv(await csv("execution-chapitres-2026-11.csv")),
    ),
  };
}

/** Écrit les deux classeurs du guide à côté des CSV. */
export async function ecrireLesClasseursDuGuide(): Promise<void> {
  const { vote, execution } = await classeursDuGuide();
  writeFileSync(join(EXEMPLES, "budget-vote-2026.xlsx"), vote);
  writeFileSync(join(EXEMPLES, "execution-chapitres-2026-11.xlsx"), execution);
}
