// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2198) : les numéros automatiques et les exposants d'un document, lus comme le logiciel les
 * affiche. Les attendus des listes viennent de l'export texte de LibreOffice 24.2, sauf les deux règles
 * de Word qu'il ignore (`w:lvlRestart` à 0, et `w:pStyle`), tirées de la norme (ECMA-376, 17.9).
 */
import { describe, expect, test } from "bun:test";
import {
  formatNumber,
  ListCounters,
  scripted,
  wordNumberParts,
} from "../src/documents/numerotation";
import { extractOfficeText } from "../src/documents/office-text";
import {
  ap,
  docx,
  ods,
  odp,
  odt,
  pptx,
  psp,
  wp,
  xlsx,
  xrow,
} from "./fixtures/office";

async function textOf(bytes: Uint8Array): Promise<string> {
  const read = await extractOfficeText(bytes);
  if (!read.ok) throw new Error(`refusé : ${read.reason}`);
  return read.value.text;
}

const lvl = (level: number, format: string, text: string, more = "") =>
  `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`;
const definition = (id: number, ...levels: string[]) =>
  `<w:abstractNum w:abstractNumId="${id}">${levels.join("")}</w:abstractNum>`;
const list = (id: number, abstract: number, more = "") =>
  `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstract}"/>${more}</w:num>`;
const np = (text: string, id: number, level = 0) =>
  wp(
    text,
    `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`,
  );
const ARTICLES = definition(
  1,
  lvl(0, "decimal", "Article %1"),
  lvl(1, "decimal", "%1.%2"),
  lvl(2, "lowerLetter", "%3)"),
);

describe("le compte", () => {
  test("les formats : chiffres romains, lettres doublées après z, zéro devant, puce ; hors borne, en chiffres", () => {
    const write = (format: string, ...values: number[]) =>
      values.map((value) => formatNumber(value, format));
    expect(write("upperRoman", 4, 9, 1994, 4000, 0)).toEqual([
      "IV",
      "IX",
      "MCMXCIV",
      "4000",
      "0",
    ]);
    expect(write("lowerRoman", 3, 8)).toEqual(["iii", "viii"]);
    expect(write("lowerLetter", 1, 26, 27, 28, 130, 131)).toEqual([
      "a",
      "z",
      "aa",
      "bb",
      "zzzzz",
      "131",
    ]);
    expect(write("upperLetter", 25, 27)).toEqual(["Y", "AA"]);
    expect(write("decimalZero", 8, 10)).toEqual(["08", "10"]);
    expect(write("bullet", 1)).toEqual([""]);
    expect(write("ordinalText", 2)).toEqual(["2"]);
  });

  test("un modèle ne cite que son niveau et ceux du dessus, tient sur une ligne et reste borné", () => {
    const level = (text: string) => ({
      format: "decimal",
      parts: wordNumberParts(text),
      start: 1,
    });
    const next = (text: string) =>
      new ListCounters().next(
        0,
        new Map([
          [0, level(text)],
          [1, level("%2")],
        ]),
      );
    expect(next("%1.%2")).toBe("1.");
    const counters = new ListCounters();
    const levels = new Map([
      [0, level("%1.")],
      [1, { ...level("Annexe"), format: "none" }],
      [2, level("%1.%2.%3")],
    ]);
    expect(counters.next(0, levels)).toBe("1.");
    expect(counters.next(1, levels)).toBe("Annexe");
    expect(counters.next(2, levels)).toBe("1.1");
    expect(next("Art.\n %1 ")).toBe("Art. 1");
    expect(next("x".repeat(500))).toHaveLength(80);
    expect(next(" ")).toBeNull();
    expect(new ListCounters().next(3, new Map())).toBeNull();
  });
});

describe("Word", () => {
  test("les articles, leurs alinéas et la reprise après un texte", async () => {
    expect(
      await textOf(
        docx(
          [
            np("Objet", 1),
            np("Durée", 1, 1),
            np("Prix", 1, 1),
            np("Pénalités", 1),
            np("Retard", 1, 1),
            np("par jour", 1, 2),
            np("par semaine", 1, 2),
            wp("Voir l'article 2.1 a)."),
            np("Fin", 1),
          ].join(""),
          { numbering: ARTICLES + list(1, 1) },
        ),
      ),
    ).toBe(
      "Article 1 Objet\n  1.1 Durée\n  1.2 Prix\nArticle 2 Pénalités\n  2.1 Retard\n    a) par jour\n    b) par semaine\n\nVoir l'article 2.1 a).\n\nArticle 3 Fin",
    );
  });

  test("deux listes d'une même définition partagent leur compte ; une liste repart une seule fois, là où elle l'écrit", async () => {
    const restart = (at: number) =>
      `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${at}"/></w:lvlOverride>`;
    expect(
      await textOf(
        docx([1, 1, 2, 3, 3, 1, 4, 4].map((id) => np("x", id)).join(""), {
          numbering:
            definition(1, lvl(0, "decimal", "%1.")) +
            list(1, 1) +
            list(2, 1) +
            list(3, 1, restart(1)) +
            list(4, 1, restart(7)),
        }),
      ),
    ).toBe("1. x\n2. x\n3. x\n1. x\n2. x\n3. x\n7. x\n8. x");
  });

  test("un article continue d'un titre à l'autre (`w:lvlRestart` à 0) ; un numéro d'alinéa en chiffres (`w:isLgl`)", async () => {
    expect(
      await textOf(
        docx(
          [
            np("Titre", 1),
            np("un", 1, 1),
            np("deux", 1, 1),
            np("Titre", 1),
            np("trois", 1, 1),
            np("alinéa", 1, 2),
          ].join(""),
          {
            numbering:
              definition(
                1,
                lvl(0, "upperRoman", "Titre %1"),
                lvl(1, "decimal", "Article %2", '<w:lvlRestart w:val="0"/>'),
                lvl(2, "decimal", "%1.%2.%3", "<w:isLgl/>"),
              ) + list(1, 1),
          },
        ),
      ),
    ).toBe(
      "Titre I Titre\n  Article 1 un\n  Article 2 deux\nTitre II Titre\n  Article 3 trois\n    2.3.1 alinéa",
    );
  });

  test("un titre numéroté par son style garde son numéro ; `numId` à 0 le retire", async () => {
    const heading = (level: number) =>
      `<w:style w:type="paragraph" w:styleId="T${level}"><w:name w:val="heading ${level}"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>`;
    const h = (text: string, level: number, more = "") =>
      wp(text, `<w:pStyle w:val="T${level}"/>${more}`);
    expect(
      await textOf(
        docx(
          [
            h("Objet", 1),
            h("Champ", 2),
            h("Durée", 2),
            h("Annexe", 1, '<w:numPr><w:numId w:val="0"/></w:numPr>'),
            h("Prix", 1),
          ].join(""),
          {
            styles: heading(1) + heading(2),
            numbering:
              definition(
                1,
                lvl(0, "decimal", "Article %1", '<w:pStyle w:val="T1"/>'),
                lvl(1, "decimal", "%1.%2", '<w:pStyle w:val="T2"/>'),
              ) + list(1, 1),
          },
        ),
      ),
    ).toBe(
      "# Article 1 Objet\n\n## 1.1 Champ\n\n## 1.2 Durée\n\n# Annexe\n\n# Article 2 Prix",
    );
  });

  test("un style qui ne redéfinit que son niveau tient sa liste de son parent", async () => {
    const style = (id: string, inner: string) =>
      `<w:style w:type="paragraph" w:styleId="${id}">${inner}</w:style>`;
    const p = (text: string, id: string) =>
      wp(text, `<w:pStyle w:val="${id}"/>`);
    expect(
      await textOf(
        docx(
          p("Objet", "A") + p("Champ", "B") + p("Durée", "C") + p("Prix", "A"),
          {
            styles:
              style(
                "A",
                '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>',
              ) +
              style(
                "B",
                '<w:basedOn w:val="A"/><w:pPr><w:numPr><w:ilvl w:val="1"/></w:numPr></w:pPr>',
              ) +
              style("C", '<w:basedOn w:val="B"/>'),
            numbering: ARTICLES + list(1, 1),
          },
        ),
      ),
    ).toBe("Article 1 Objet\n  1.1 Champ\n  1.2 Durée\nArticle 2 Prix");
  });

  test("un paragraphe numéroté vide compte ; un niveau redéfini par la liste, une définition par renvoi à un style", async () => {
    expect(
      await textOf(
        docx(
          np("un", 1) + np("", 1) + np("trois", 1) + np("a", 2) + np("b", 3),
          {
            numbering:
              definition(1, lvl(0, "decimal", "%1.")) +
              definition(2, '<w:numStyleLink w:val="S"/>') +
              definition(
                3,
                '<w:styleLink w:val="S"/>',
                lvl(0, "upperLetter", "%1/"),
              ) +
              list(1, 1) +
              list(2, 2) +
              list(
                3,
                1,
                `<w:lvlOverride w:ilvl="0">${lvl(0, "lowerRoman", "(%1)")}</w:lvlOverride>`,
              ),
          },
        ),
      ),
    ).toBe("1. un\n3. trois\nA/ a\n(iv) b");
  });

  test("un exposant et un indice, posés ou venus d'un style ; « 1er » et « Mme » se lisent sans marque", async () => {
    const run = (text: string, properties = "") =>
      `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const up = '<w:vertAlign w:val="superscript"/>';
    expect(
      await textOf(
        docx(
          `<w:p>${run("10")}${run("6", up)}${run(" euros, 100 m")}${run("2", '<w:rStyle w:val="E"/>')}${run(", CO")}${run("2", '<w:vertAlign w:val="subscript"/>')}${run(", 1")}${run("er", up)}${run(", x")}${run("1,5", up)}${run(", ")}${run("7", '<w:rStyle w:val="E"/><w:vertAlign w:val="baseline"/>')}</w:p>`,
          {
            styles: `<w:style w:type="character" w:styleId="B"><w:rPr>${up}</w:rPr></w:style><w:style w:type="character" w:styleId="E"><w:basedOn w:val="B"/></w:style>`,
          },
        ),
      ),
    ).toBe("10⁶ euros, 100 m², CO₂, 1er, x^(1,5), 7");
  });
});

describe("OpenDocument", () => {
  const level = (at: number, attributes: string) =>
    `<text:list-level-style-number text:level="${at}" ${attributes}/>`;
  const item = (inner: string, attributes = "") =>
    `<text:list-item ${attributes}>${inner}</text:list-item>`;
  const p = (text: string) => `<text:p>${text}</text:p>`;
  const styles = `<text:list-style style:name="L">${level(1, 'style:num-prefix="Article " style:num-format="1"')}${level(2, 'style:num-format="1" text:display-levels="2"')}${level(3, 'style:num-suffix=")" style:num-format="a"')}</text:list-style><text:list-style style:name="X">${level(1, 'xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" loext:num-list-format="Lot %1% /" style:num-format="I"')}</text:list-style>`;
  const sub = (inner: string) => `<text:list>${inner}</text:list>`;

  test("les articles et leurs alinéas ; une liste continue, repart ou suit son identifiant", async () => {
    expect(
      await textOf(
        odt(
          [
            `<text:list xml:id="l1" text:style-name="L">${item(p("Objet") + sub(item(p("Durée")) + item(p("Prix") + sub(item(p("HT"))))))}${item(p("Pénalités") + p("suite") + sub(item(p("Retard"))))}</text:list>`,
            p("Texte."),
            `<text:list text:style-name="L" text:continue-numbering="true">${item(p("Suite"))}</text:list>`,
            `<text:list text:style-name="L">${item(p("Neuve"))}${item(p("Sept"), 'text:start-value="7"')}${item(p("Huit"))}</text:list>`,
            `<text:list text:style-name="L" text:continue-list="l1">${item(p("Reprise"))}${item(p("Autre"), 'text:style-override="X"')}</text:list>`,
          ].join(""),
          { automaticStyles: styles },
        ),
      ),
    ).toBe(
      [
        "Article 1 Objet\n  1.1 Durée\n  1.2 Prix\n    a) HT\nArticle 2 Pénalités\n   suite\n  2.1 Retard",
        "Texte.",
        "Article 3 Suite\nArticle 1 Neuve\nArticle 7 Sept\nArticle 8 Huit\nArticle 4 Reprise\nLot V / Autre",
      ].join("\n\n"),
    );
  });

  test("les titres suivent la numérotation des chapitres, sauf si leur style la lève", async () => {
    const h = (text: string, at: number, attributes = "") =>
      `<text:h text:outline-level="${at}" ${attributes}>${text}</text:h>`;
    expect(
      await textOf(
        odt(
          h("Objet", 1) +
            h("Champ", 2) +
            h("Annexe", 1, 'text:style-name="Sans"') +
            h("Avis", 1, 'text:is-list-header="true"') +
            h("Prix", 1) +
            h("Dix", 1, 'text:restart-numbering="true" text:start-value="10"'),
          {
            styles: `<text:outline-style style:name="O"><text:outline-level-style text:level="1" style:num-format="I" style:num-suffix="."/><text:outline-level-style text:level="2" style:num-format="1"/></text:outline-style><style:style style:name="Sans" style:family="paragraph" style:list-style-name=""/>`,
          },
        ),
      ),
    ).toBe(
      "# I. Objet\n\n## 1 Champ\n\n# Annexe\n\n# Avis\n\n# II. Prix\n\n# X. Dix",
    );
  });

  test("une note, un commentaire ou un cadre ouvert dans un exposant n'en est pas un ; un niveau démesuré est ignoré", async () => {
    const text = await textOf(
      odt(
        '<text:p>Loi<text:span text:style-name="H">1<text:note text:id="n" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Article 12.</text:p><text:p>12500</text:p></text:note-body></text:note><office:annotation><dc:creator>A 2</dc:creator><dc:date>2026-12-01T00:00:00</dc:date><text:p>Vu 2026</text:p></office:annotation><draw:frame><draw:text-box><text:p>Lot 7</text:p></draw:text-box></draw:frame>2</text:span> 3</text:p><text:h text:outline-level="900000000">Fin</text:h>',
        {
          automaticStyles:
            '<style:style style:name="H" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style><text:list-style style:name="G"><text:list-level-style-number text:level="900000000" style:num-format="1" text:display-levels="900000000"/><text:list-level-style-number text:level="2" style:num-format="1" text:display-levels="900000000"/></text:list-style>',
        },
      ),
    );
    expect(text).toContain("Loi¹[note 1][commentaire 1]² 3");
    expect(text).toContain("Lot 7");
    expect(text).toContain("[commentaire 1] (A 2, 2026-12-01) : Vu 2026");
    expect(text).toContain("[note 1] Article 12. / 12500");
    expect(text).toContain("###### Fin");
  });

  test("un exposant et un indice, jusque dans une cellule de classeur", async () => {
    const position = (name: string, value: string) =>
      `<style:style style:name="${name}" style:family="text"><style:text-properties style:text-position="${value}"/></style:style>`;
    const automaticStyles =
      position("H", "super 58%") +
      position("P", "33% 58%") +
      position("B", "-33% 58%") +
      position("N", "0% 100%");
    const span = (name: string, text: string) =>
      `<text:span text:style-name="${name}">${text}</text:span>`;
    const inner = `10${span("H", "6")}, m${span("P", "2")}, CO${span("B", "2")}, ${span("N", "7")}, ${span("H", `4${span("Inconnu", "5")}`)}, 10${span("H", `6${span("N", `2027${span("B", "8")}`)}`)}, 8`;
    const expected = "10⁶, m², CO₂, 7, ⁴⁵, 10⁶2027₈, 8";
    expect(await textOf(odt(p(inner), { automaticStyles }))).toBe(expected);
    expect(
      await textOf(
        ods(
          `<table:table table:name="F"><table:table-row><table:table-cell office:value-type="string">${p(inner)}</table:table-cell></table:table-row></table:table>`,
          { automaticStyles },
        ),
      ),
    ).toContain(`F!A1 = « ${expected} »`);
  });
});

describe("Excel et PowerPoint", () => {
  test("un exposant dans un texte partagé ou écrit dans la cellule ; une suite `_xHHHH_` n'en est pas un", async () => {
    const rich = (up: string) =>
      `<r><t>10</t></r><r><rPr><vertAlign val="superscript"/></rPr><t>${up}</t></r><r><t> euros 7</t></r>`;
    const REL =
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const text = await textOf(
      xlsx(
        [
          {
            name: "F",
            rows: xrow(
              1,
              `<c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is>${rich("9")}</is></c><c r="C1" t="s"><v>1</v></c>`,
            ),
          },
        ],
        {
          relationships: `<Relationship Id="rIdSS" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>`,
          files: [
            {
              name: "xl/sharedStrings.xml",
              data: `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si>${rich("6")}</si><si>${rich("_x0041_")}</si></sst>`,
            },
          ],
        },
      ),
    );
    expect(text).toContain("F!A1 = « 10⁶ euros 7 »");
    expect(text).toContain("F!B1 = « 10⁹ euros 7 »");
    expect(text).toContain("F!C1 = « 10A euros 7 »");
  });

  test("PowerPoint : ses numéros, dans leur format, repartent à chaque liste ; un exposant et un indice", async () => {
    const auto = (text: string, type: string, level = 0, more = "") =>
      `<a:p><a:pPr lvl="${level}"><a:buAutoNum type="${type}"${more}/></a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`;
    const run = (text: string, baseline?: number) =>
      `<a:r><a:rPr${baseline === undefined ? "" : ` baseline="${baseline}"`}/><a:t>${text}</a:t></a:r>`;
    const text = await textOf(
      pptx([
        {
          shapes: [
            psp(
              [
                auto("un", "alphaLcParenR"),
                auto("dessous", "romanUcPeriod", 1),
                auto("dessous", "romanUcPeriod", 1),
                "<a:p/>",
                auto("deux", "alphaLcParenR"),
                auto("dessous", "romanUcPeriod", 1),
                ap("texte"),
                auto("reparti", "alphaLcParenR"),
                auto("cinq", "arabicParenBoth", 0, ' startAt="5"'),
              ].join(""),
            ),
            psp(auto("autre zone", "arabicPlain")),
            psp(auto("encore une", "arabicPlain")),
            psp(
              `<a:p>${run("10")}${run("6", 30000)}${run(" CO")}${run("2", -25000)}${run("7")}</a:p>`,
            ),
          ].join(""),
        },
      ]),
    );
    expect(text).toContain(
      "a) un\n  I. dessous\n  II. dessous\nb) deux\n  I. dessous\n\ntexte\n\na) reparti\n(5) cinq\n1. autre zone\n1. encore une\n\n10⁶ CO₂7",
    );
  });

  test("PowerPoint : l'exposant s'arrête au saut de ligne et au champ, qui ont leurs propres propriétés", async () => {
    const up = '<a:rPr baseline="30000"/>';
    expect(
      await textOf(
        pptx([
          {
            shapes: psp(
              `<a:p><a:r><a:t>100 m</a:t></a:r><a:r>${up}<a:t>2</a:t></a:r><a:br>${up}</a:br><a:r><a:t>2027, </a:t></a:r><a:fld>${up}<a:t>3</a:t></a:fld><a:r><a:rPr/><a:t>4</a:t></a:r></a:p>`,
            ),
          },
        ]),
      ),
    ).toContain("100 m²\n2027, ³4");
  });

  test("Impress : les numéros d'une liste", async () => {
    expect(
      await textOf(
        odp(
          '<draw:page draw:name="p1"><draw:frame><draw:text-box><text:list text:style-name="L"><text:list-item><text:p>un</text:p></text:list-item><text:list-item><text:p>deux</text:p></text:list-item></text:list></draw:text-box></draw:frame></draw:page>',
          {
            automaticStyles:
              '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="A" style:num-suffix="."/></text:list-style>',
          },
        ),
      ),
    ).toContain("A. un\nB. deux");
  });
});

test("ce qui s'écrit en exposant, et ce qui reste tel quel", () => {
  for (const [text, expected] of [
    ["6", "⁶"],
    ["-3", "⁻³"],
    ["−3", "⁻³"],
    ["n", "ⁿ"],
    ["n+1", "ⁿ⁺¹"],
    ["er", "er"],
    ["ème", "ème"],
    ["o", "o"],
    ["1,5", "^(1,5)"],
    [" 2 ", " ² "],
    ["", ""],
  ] as const)
    expect(scripted(text, "super")).toBe(expected);
  expect(scripted("2", "sub")).toBe("₂");
  expect(scripted("1/2", "sub")).toBe("_(1/2)");
  expect(scripted("6", undefined)).toBe("6");
});
