// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2200) : l'unité que le format d'une cellule ajoute à son nombre, et l'en-tête d'une
 * feuille. Les attendus viennent de ce que LibreOffice 24.2 affiche et imprime pour les mêmes formats.
 */
import { describe, expect, test } from "bun:test";
import { extractOfficeText } from "../src/documents/office-text";
import {
  excelNumberFormat,
  excelPageParts,
  numberCondition,
  pageMention,
  unitFor,
  unitText,
  withUnit,
} from "../src/documents/unites-classeur";
import { ods, xlsx, xrow } from "./fixtures/office";

async function textOf(bytes: Uint8Array): Promise<string> {
  const read = await extractOfficeText(bytes);
  if (!read.ok) throw new Error(`refusé : ${read.reason}`);
  return read.value.text;
}

const shown = (code: string, value: number) =>
  withUnit(String(value), unitFor(excelNumberFormat(code), value));

describe("un format de nombre d'Excel", () => {
  test("une unité, un mot ou un symbole se dit autour du nombre enregistré", () => {
    for (const [code, value, expected] of [
      ['#,##0.00" k€"', 1234.5, "1234.5 k€"],
      ['0" agents"', 12, "12 agents"],
      ['"Lot "0', 5, "Lot 5"],
      ['0.0"°C"', 21.5, "21.5 °C"],
      ['0" kWh/m²"', 7, "7 kWh/m²"],
      ['General" j"', 3.5, "3.5 j"],
      ["$#,##0", 1000, "$ 1000"],
      ['0"%"', 15, "15 %"],
      ["0\\%", 15, "15 %"],
      ['"< "0" ans"', 5, "< 5 ans"],
      ['0" / 20"', 12, "12 / 20"],
      ['0" 000 €"', 5, "5 (affiché « … 000 € »)"],
      ['# ?/8" po"', 0.5, "0.5 po"],
      ["#,##0.00\\ [$€-40C]", 3, "3 €"],
      [
        '_-* #,##0.00\\ "€"_-;\\-* #,##0.00\\ "€"_-;_-* "-"??\\ "€"_-;_-@_-',
        1234.5,
        "1234.5 €",
      ],
    ] as const)
      expect(shown(code, value)).toBe(expected);
  });

  test("ce qui n'est pas une unité ne se dit pas : chiffres groupés, signes, parenthèses, zéro en toutes lettres", () => {
    for (const [code, value] of [
      ["#,##0.00", 1234.5],
      ["#,##0.00;(#,##0.00)", -3],
      ['00" "00" "00', 123456],
      ["# ?/?", 0.5],
      ["# ?/8", 0.5],
      ['0" h "00', 130],
      ["0.00E+00", 1500],
      ['0;-0;"néant"', 0],
      ["@", 4],
      [`0"${"x".repeat(1_000)}"`, 1],
    ] as const)
      expect(shown(code, value)).toBe(String(value));
    expect(unitText("(")).toBe("");
    // Une borne avant les remplacements : sans elle, ce texte occuperait la lecture des secondes.
    expect(unitText(`k${"(".repeat(300_000)}k`)).toBe("k");
    expect(unitText("·")).toBe("");
    expect(unitText(" k€)")).toBe("k€");
    expect(unitText(" €\n(HT) ")).toBe("€ (HT)");
    expect(unitText("m".repeat(100))).toBe(`${"m".repeat(40)}…`);
  });

  test("un format qui divise le dit, sans coller l'unité au nombre enregistré", () => {
    expect(shown('#,##0," k€"', 1234500)).toBe(
      "1234500 (affiché en milliers : « k€ »)",
    );
    expect(shown('#,##0.0,,"M€"', 5e6)).toBe(
      "5000000 (affiché en millions : « M€ »)",
    );
    expect(shown('"env. "0,,,"Md€"', 2e9)).toBe(
      "2000000000 (affiché en milliards : « env. … Md€ »)",
    );
    expect(shown("#,##0,", 1500)).toBe("1500 (affiché en milliers)");
    expect(shown("0,.0", 1500)).toBe("1500 (affiché en milliers)");
  });

  test("la partie du format suit le signe du nombre, ou sa condition écrite", () => {
    const signed = '0" crédit";0" débit";0" rien"';
    expect([5, -5, 0].map((value) => shown(signed, value))).toEqual([
      "5 crédit",
      "-5 débit",
      "0 rien",
    ]);
    expect(shown('0" crédit";0" débit"', 0)).toBe("0 crédit");
    const scaled = '[>=1000000]0.0,,"M€";[>=1000]0,"k€";0"€"';
    expect([2_500_000, 2_500, 25].map((value) => shown(scaled, value))).toEqual(
      [
        "2500000 (affiché en millions : « M€ »)",
        "2500 (affiché en milliers : « k€ »)",
        "25 €",
      ],
    );
    for (const [condition, holds] of [
      [">=2", [false, true, true]],
      ["<=2", [true, true, false]],
      ["<>2", [true, false, true]],
      ["value()!=2", [true, false, true]],
      [">2", [false, false, true]],
      ["value()<2", [true, false, false]],
      ["=2", [false, true, false]],
    ] as const)
      expect(
        [1, 2, 3].map((value) => numberCondition(condition)?.(value)),
      ).toEqual([...holds]);
    expect(numberCondition("Red")).toBeNull();
  });
});

test("un en-tête d'Excel : ses trois parties, sans ses codes ; un numéro de page seul ne se dit pas", () => {
  expect(
    excelPageParts(
      '&L&"Arial,Bold"&14Budget && annexes&C&KFF0000Montants en k€&R&D',
    ),
  ).toEqual(["Budget & annexes", "Montants en k€", ""]);
  expect(excelPageParts("Page &P+10 sur &N")).toEqual(["", "Page  sur ", ""]);
  expect(excelPageParts("Achats & ventes")).toEqual([
    "",
    "Achats & ventes",
    "",
  ]);
  expect(pageMention(["", " En  milliers ", "Page  sur ", "En milliers"])).toBe(
    "En milliers",
  );
  expect(pageMention(["Page  / "])).toBe("");
  expect(pageMention(["a", "b"])).toBe("a | b");
  expect(pageMention(["2024-2025"])).toBe("2024-2025");
});

describe("un classeur", () => {
  test("Excel : unités et en-tête, avant les valeurs ; une date, une formule et un pour cent gardent leur forme", async () => {
    const formats = [
      "#,##0.00&quot; k€&quot;",
      "dd/mm/yyyy",
      "0%&quot; du total&quot;",
      "#,##0,&quot; k€&quot;",
    ];
    const text = await textOf(
      xlsx(
        [
          {
            name: "Budget",
            rows: xrow(
              1,
              '<c r="A1" s="1"><v>1234.5</v></c><c r="B1" s="2"><v>46000</v></c><c r="C1" s="3"><v>0.2</v></c><c r="D1" s="4"><f>A1*1000</f><v>1234500</v></c><c r="E1" s="1" t="inlineStr"><is><t>texte</t></is></c><c r="F1"><v>7</v></c>',
            ),
            end: '<headerFooter differentFirst="1"><oddHeader>&amp;CMontants en milliers d\'euros</oddHeader><oddFooter>&amp;LService &amp;&amp; finances&amp;RPage &amp;P</oddFooter><evenHeader>&amp;CPaire, non imprimée</evenHeader><firstHeader>&amp;CPremière page</firstHeader></headerFooter>',
          },
          {
            name: "Sans",
            rows: xrow(1, '<c r="A1"><v>1</v></c>'),
            end: "<headerFooter/>",
          },
        ],
        {
          styles: `<numFmts count="4">${formats.map((code, at) => `<numFmt numFmtId="${170 + at}" formatCode="${code}"/>`).join("")}</numFmts><cellXfs count="5"><xf numFmtId="0"/>${formats.map((_, at) => `<xf numFmtId="${170 + at}"/>`).join("")}</cellXfs>`,
        },
      ),
    );
    expect(text).toBe(
      [
        "## Feuille 1 sur 2 : « Budget »",
        "En-tête de page de la feuille : Montants en milliers d'euros | Première page",
        "Pied de page de la feuille : Service & finances",
        "Budget!A1 = 1234.5 k€\nBudget!B1 = 2025-12-09\nBudget!C1 = 0.2 (20 %) du total\nBudget!D1 = 1234500 (affiché en milliers : « k€ ») (formule : =A1*1000)\nBudget!E1 = « texte »\nBudget!F1 = 7",
        "## Feuille 2 sur 2 : « Sans »",
        "Sans!A1 = 1",
      ].join("\n\n"),
    );
  });

  test("Excel : l'en-tête se lit quel que soit le préfixe du fichier, et une feuille coupée le garde", async () => {
    const text = await textOf(
      xlsx([
        {
          name: "F",
          rows: xrow(
            1,
            `<c r="A1" t="inlineStr"><is><t>${"a".repeat(2_000)}</t></is></c>`,
          ).repeat(80),
          end: '<z:headerFooter xmlns:z="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><z:oddHeader>En milliers</z:oddHeader></z:headerFooter>',
        },
      ]),
    );
    expect(text).toContain("En-tête de page de la feuille : En milliers");
    expect(text.length).toBeLessThan(121_000);
    expect(text.match(/F!A1 =/g)?.length).toBeLessThan(80);
  });

  test("Excel : l'en-tête d'une vue personnalisée n'est pas celui de la feuille ; un en-tête gardé sans être imprimé non plus", async () => {
    const view = (header: string) =>
      `<customSheetViews><customSheetView guid="{A}"><headerFooter><oddHeader>${header}</oddHeader></headerFooter></customSheetView></customSheetViews>`;
    const rows = xrow(1, '<c r="A1"><v>1</v></c>');
    const text = await textOf(
      xlsx([
        { name: "Vue", rows, end: view("En M€") },
        {
          name: "Deux",
          rows,
          end: `${view("En M€")}<headerFooter differentOddEven="1"><oddHeader>Impaire</oddHeader><evenHeader>Paire</evenHeader><firstHeader>Ancienne</firstHeader></headerFooter>`,
        },
      ]),
    );
    expect(text).toBe(
      "## Feuille 1 sur 2 : « Vue »\n\nVue!A1 = 1\n\n## Feuille 2 sur 2 : « Deux »\n\nEn-tête de page de la feuille : Impaire | Paire\n\nDeux!A1 = 1",
    );
  });

  test("OpenDocument : unité du style de la cellule, de sa ligne ou de sa colonne, condition, monnaie dite une fois ; en-tête de la page de la feuille", async () => {
    const number = (name: string, inner: string, kind = "number") =>
      `<number:${kind}-style style:name="${name}">${inner}</number:${kind}-style>`;
    const N = '<number:number number:min-integer-digits="1"/>';
    const cellStyle = (name: string, data: string) =>
      `<style:style style:name="${name}" style:family="table-cell" style:data-style-name="${data}"/>`;
    const cell = (value: number, attributes = "", type = "float") =>
      `<table:table-cell office:value-type="${type}" office:value="${value}" ${attributes}/>`;
    const text = await textOf(
      ods(
        [
          '<table:table table:name="B" table:style-name="ta1"><table:table-column table:default-cell-style-name="agents"/><table:table-column table:number-columns-repeated="5"/>',
          `<table:table-row>${cell(12)}${cell(3, 'table:style-name="ke" table:number-columns-repeated="2"')}${cell(9, 'table:style-name="signe"')}${cell(-9, 'table:style-name="signe"')}${cell(8)}</table:table-row>`,
          `<table:table-row table:default-cell-style-name="ke">${cell(4)}${cell(5e6, 'table:style-name="millions"')}${cell(6, 'table:style-name="euro" office:currency="EUR"', "currency")}${cell(7, 'table:style-name="keuro" office:currency="EUR"', "currency")}${cell(8, 'table:style-name="enfant"')}${cell(0.2, 'table:style-name="mixte"')}${cell(9, 'table:style-name="mixte"')}</table:table-row>`,
          "</table:table>",
        ].join(""),
        {
          automaticStyles: [
            '<style:style style:name="ta1" style:family="table" style:master-page-name="P"/>',
            number("N1", `${N}<number:text> agents</number:text>`),
            number("N2", `${N}<number:text> k€</number:text>`),
            number("N3P0", `${N}<number:text> crédit</number:text>`),
            number(
              "N3",
              `<number:text>-</number:text>${N}<number:text> débit</number:text><style:map style:condition="value()&gt;=0" style:apply-style-name="N3P0"/>`,
            ),
            number(
              "N4",
              '<number:number number:display-factor="1000000"/><number:text>M€</number:text>',
            ),
            number(
              "N5",
              `${N}<number:text> </number:text><number:currency-symbol>€</number:currency-symbol>`,
              "currency",
            ),
            number(
              "N6",
              `${N}<number:text> k</number:text><number:currency-symbol>€</number:currency-symbol>`,
              "currency",
            ),
            number("N7P0", `${N}<number:text>%</number:text>`, "percentage"),
            number(
              "N7",
              `${N}<number:text> k€</number:text><style:map style:condition="value()&lt;=1" style:apply-style-name="N7P0"/>`,
            ),
            cellStyle("mixte", "N7"),
            cellStyle("agents", "N1"),
            cellStyle("ke", "N2"),
            cellStyle("signe", "N3"),
            cellStyle("millions", "N4"),
            cellStyle("euro", "N5"),
            cellStyle("keuro", "N6"),
            '<style:style style:name="enfant" style:family="table-cell" style:parent-style-name="ke"/>',
          ].join(""),
          files: [
            {
              name: "styles.xml",
              data: `<?xml version="1.0"?><office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:master-styles><style:master-page style:name="P"><style:header><style:region-center><text:p>Montants<text:s/>en milliers</text:p></style:region-center><style:region-right><text:p><text:date>1/1/26</text:date></text:p></style:region-right></style:header><style:header-left style:display="false"><text:p>Caché</text:p></style:header-left><style:footer><text:p>Page <text:page-number>1</text:page-number></text:p></style:footer></style:master-page><style:master-page style:name="Q"><style:header><text:p>Autre page</text:p></style:header></style:master-page></office:master-styles></office:document-styles>`,
            },
          ],
        },
      ),
    );
    expect(text).toBe(
      [
        "## Feuille 1 sur 1 : « B »",
        "En-tête de page de la feuille : Montants en milliers",
        "B!A1 = 12 agents\nB!B1 = 3 k€\nB!C1 = 3 k€\nB!D1 = 9 crédit\nB!E1 = -9 débit\nB!F1 = 8\nB!A2 = 4 k€\nB!B2 = 5000000 (affiché en millions : « M€ »)\nB!C2 = 6 EUR\nB!D2 = 7 k€\nB!E2 = 8 k€\nB!F2 = 0.2\nB!G2 = 9 k€",
      ].join("\n\n"),
    );
  });
});
