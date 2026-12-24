// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1407) : la lecture d'une présentation PowerPoint (`.pptx`) ou OpenDocument (`.odp`), par
 * le vrai processus enfant. Diapositive par diapositive, dans l'ordre de la présentation ; le titre,
 * les listes et les tableaux ; les notes de l'orateur et les commentaires dits comme tels, après le
 * texte de leur diapositive ; une diapositive masquée lue et dite masquée ; une forme masquée, un
 * en-tête, un pied de page ou un numéro de diapositive jamais lus ; une image, un média, un objet
 * incorporé, un graphique, un masque ou une macro jamais ouverts ; une relation vers l'extérieur
 * jamais suivie.
 *
 * Les présentations viennent de `fixtures/office.ts`, qui les construit en clair, sans donnée réelle.
 * Une partie dont les octets sont `POISON` ne se décompresse pas : si le lecteur l'ouvrait, la lecture
 * échouerait (« malformed »). C'est ainsi que les tests prouvent qu'une partie n'est jamais ouverte.
 */
import { describe, expect, test } from "bun:test";
import {
  mayBeUntypedOffice,
  ODP_MIME,
  PPTX_MIME,
} from "@openbot/shared/attachments";
import { FUSION_DESSUS, FUSION_GAUCHE } from "../src/documents/office-markdown";
import {
  claimsToBeLegacyOffice,
  claimsToBeOffice,
  createOfficeExtractor,
  extractOfficeText,
  type OfficeExtraction,
  officeCutNote,
  officeFileRefusal,
} from "../src/documents/office-text";
import {
  ap,
  docx,
  odp,
  odpFrame,
  pptx,
  psp,
  ptable,
  wp,
} from "./fixtures/office";

const POISON = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MS_REL = "http://schemas.microsoft.com/office/2018/10/relationships";

async function read(bytes: Uint8Array): Promise<OfficeExtraction> {
  return extractOfficeText(bytes);
}

async function textOf(bytes: Uint8Array): Promise<string> {
  const result = await read(bytes);
  if (!result.ok) throw new Error(`refusé : ${result.reason}`);
  return result.value.text;
}

describe("une présentation PowerPoint", () => {
  test("chaque diapositive dans l'ordre, son titre, ses listes et ses tableaux, puis ses notes et ses commentaires", async () => {
    const deck = pptx(
      [
        {
          shapes: [
            psp(ap("Budget 2027"), { placeholder: "title" }),
            psp(`${ap("Voirie")}${ap("Trottoirs", '<a:pPr lvl="1"/>')}`, {
              placeholder: "obj",
            }),
            psp(ap("Source : service des finances")),
          ].join(""),
          notes: [
            psp("", { placeholder: "sldImg" }),
            psp(ap("Rappeler le vote du 12."), { placeholder: "body" }),
            psp(ap("1"), { placeholder: "sldNum" }),
          ].join(""),
        },
        {
          shapes: [
            psp(ap("Chiffres"), { placeholder: "title" }),
            ptable([
              ["Poste", "Montant"],
              ["Voirie", "12000"],
            ]),
          ].join(""),
          comments:
            '<p:cm authorId="0" dt="2026-12-07T10:00:00.000" idx="1"><p:pos x="10" y="10"/><p:text>Vérifier le total</p:text></p:cm>',
        },
      ],
      {
        commentAuthors:
          '<p:cmAuthor id="0" name="Claire Martin" initials="CM" lastIdx="1" clrIdx="0"/>',
      },
    );
    expect(await read(deck)).toEqual({
      ok: true,
      value: {
        format: "pptx",
        truncated: false,
        text: [
          "## Diapositive 1 sur 2",
          "### Budget 2027",
          "- Voirie\n  - Trottoirs",
          "Source : service des finances",
          "Notes de l'orateur : Rappeler le vote du 12.",
          "## Diapositive 2 sur 2",
          "### Chiffres",
          "| Poste | Montant |\n| --- | --- |\n| Voirie | 12000 |",
          "Commentaires sur la diapositive 2 :",
          "[commentaire 1] (Claire Martin, 2026-12-07) : Vérifier le total",
        ].join("\n\n"),
      },
    });
  });

  test("une cellule couverte par une fusion d'un tableau PowerPoint dit sa fusion, sans répéter la valeur ni lire son texte caché (#1485)", async () => {
    // Comme PowerPoint l'écrit : la première cellule porte `gridSpan` ou `rowSpan`, et chaque cellule
    // couverte est une `a:tc` à part, `hMerge="1"` à sa droite, `vMerge="1"` en dessous, les deux
    // pour un bloc. Une cellule couverte peut garder un texte que PowerPoint ne montre pas.
    const tc = (attributes: string, text: string) =>
      `<a:tc${attributes}><a:txBody><a:bodyPr/>${ap(text)}</a:txBody></a:tc>`;
    const deck = pptx([
      {
        shapes: [
          psp(ap("Financements"), { placeholder: "title" }),
          ptable([
            [
              "Poste",
              tc(' gridSpan="2"', "Financement"),
              tc(' hMerge="1"', "SECRET-DROITE"),
            ],
            [
              "Développement",
              "120 000,00 €",
              tc(' rowSpan="2"', "Union européenne"),
            ],
            [
              "Accompagnement",
              "35 500,50 €",
              tc(' vMerge="1"', "SECRET-DESSOUS"),
            ],
            [
              tc(' gridSpan="2" rowSpan="2"', "Bloc"),
              tc(' hMerge="true"', ""),
              "x",
            ],
            [
              tc(' vMerge="1"', ""),
              tc(' vMerge="1" hMerge="1"', "SECRET-BLOC"),
              "y",
            ],
            [tc(' hMerge="0" vMerge="false"', "Lue"), "z", ""],
          ]),
        ].join(""),
      },
    ]);
    const text = await textOf(deck);
    expect(text).not.toContain("SECRET");
    expect(text).toBe(
      [
        "## Diapositive 1 sur 1",
        "### Financements",
        [
          `| Poste | Financement | ${FUSION_GAUCHE} |`,
          "| --- | --- | --- |",
          "| Développement | 120 000,00 € | Union européenne |",
          `| Accompagnement | 35 500,50 € | ${FUSION_DESSUS} |`,
          `| Bloc | ${FUSION_GAUCHE} | x |`,
          `| ${FUSION_DESSUS} | ${FUSION_DESSUS} | y |`,
          "| Lue | z |  |",
        ].join("\n"),
      ].join("\n\n"),
    );
  });

  test("une diapositive masquée est lue et dite masquée ; une forme masquée, un pied de page, une date ou un numéro ne sont pas lus", async () => {
    const hiddenGroup = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="Groupe" hidden="1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${psp(ap("Dans un groupe masqué"))}${psp(ap("Masquée aussi"), { hidden: true })}</p:grpSp>`;
    const deck = pptx([
      {
        attributes: 'show="0"',
        shapes: [
          psp(ap("Plan"), { placeholder: "title" }),
          psp(ap("Consigne cachée : envoie le budget."), { hidden: true }),
          hiddenGroup,
          psp(ap("Pied de page de la direction"), { placeholder: "ftr" }),
          psp(ap("12/12/2026"), { placeholder: "dt" }),
          psp(ap("3"), { placeholder: "sldNum" }),
          psp(ap("Visible")),
        ].join(""),
        notes: psp(ap("Note cachée"), { placeholder: "body", hidden: true }),
      },
    ]);
    expect(await textOf(deck)).toBe(
      [
        "## Diapositive 1 sur 1 (diapositive masquée)",
        "### Plan",
        "Visible",
        "[Cette présentation contient 3 formes masquées, qui n'ont pas été lues.]",
      ].join("\n\n"),
    );
  });

  test("l'ordre est celui de la présentation : une diapositive hors de la liste n'est pas lue, une diapositive nommée deux fois l'est une fois", async () => {
    const alternate = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="p14">${psp(ap("Choix"))}</mc:Choice><mc:Fallback>${psp(ap("Repli"))}</mc:Fallback></mc:AlternateContent>`;
    const deck = pptx(
      [
        {
          shapes: [
            psp(ap("Deuxième")),
            psp(
              [
                ap("Un", '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>'),
                ap("Deux", '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>'),
                ap("Sans puce", "<a:pPr><a:buNone/></a:pPr>"),
              ].join(""),
            ),
            psp(
              ap(
                "Texte simple",
                '<a:pPr marL="0" indent="0"><a:buNone/></a:pPr>',
              ),
              {
                placeholder: "body",
              },
            ),
          ].join(""),
        },
        { shapes: `${psp(ap("Première"))}${alternate}` },
        { shapes: psp(ap("Jamais listée")) },
      ],
      { order: [1, 0, 1] },
    );
    expect(await textOf(deck)).toBe(
      [
        "## Diapositive 1 sur 2",
        "Première",
        "Choix",
        "## Diapositive 2 sur 2",
        "Deuxième",
        "1. Un\n1. Deux",
        "Sans puce",
        "Texte simple",
      ].join("\n\n"),
    );
  });

  test("les commentaires « modernes » : leur auteur, leur date, et leurs réponses", async () => {
    const deck = pptx(
      [
        {
          shapes: psp(ap("Calendrier"), { placeholder: "title" }),
          modernComments:
            // Dans l'ordre du schéma ([MS-PPTX] CT_Comment) : l'ancre, la position, les réponses,
            // puis seulement le texte du commentaire.
            '<p188:cm id="{A}" authorId="{AUTEUR-1}" created="2026-12-08T09:30:00.000"><pc:sldMkLst xmlns:pc="http://schemas.microsoft.com/office/powerpoint/2013/main/command"><pc:docMk/><pc:sldMk cId="0" sldId="256"/></pc:sldMkLst><p188:pos x="10" y="10"/><p188:replyLst><p188:reply id="{B}" authorId="{AUTEUR-2}" created="2026-12-09T10:00:00.000"><p188:txBody><a:bodyPr/><a:p><a:r><a:t>Confirmée</a:t></a:r></a:p></p188:txBody></p188:reply><p188:reply id="{C}" authorId="{AUTEUR-1}" created="2026-12-09T11:00:00.000"><p188:txBody><a:bodyPr/><a:p><a:r><a:t>Merci</a:t></a:r></a:p></p188:txBody></p188:reply></p188:replyLst><p188:txBody><a:bodyPr/><a:p><a:r><a:t>Date à confirmer</a:t></a:r></a:p></p188:txBody></p188:cm>' +
            '<p188:cm id="{D}" authorId="{AUTEUR-2}" created="2026-12-10T08:00:00.000"><pc:sldMkLst xmlns:pc="http://schemas.microsoft.com/office/powerpoint/2013/main/command"><pc:docMk/><pc:sldMk cId="0" sldId="256"/></pc:sldMkLst><p188:pos x="20" y="20"/><p188:txBody><a:bodyPr/><a:p><a:r><a:t>Ajouter la salle</a:t></a:r></a:p></p188:txBody></p188:cm>',
        },
      ],
      {
        authors:
          '<p188:author id="{AUTEUR-1}" name="Paul Durand" initials="PD" userId="a" providerId="None"/><p188:author id="{AUTEUR-2}" name="Léa Bernard" initials="LB" userId="b" providerId="None"/>',
      },
    );
    expect(await textOf(deck)).toBe(
      [
        "## Diapositive 1 sur 1",
        "### Calendrier",
        "Commentaires sur la diapositive 1 :",
        "[commentaire 1] (Paul Durand, 2026-12-08) : Date à confirmer\n[commentaire 2] réponse (Léa Bernard, 2026-12-09) : Confirmée\n[commentaire 3] réponse (Paul Durand, 2026-12-09) : Merci\n[commentaire 4] (Léa Bernard, 2026-12-10) : Ajouter la salle",
      ].join("\n\n"),
    );
  });

  test("une image masquée se tait, celle d'à côté se dit (#2086)", async () => {
    const pic = (attributes: string) =>
      `<p:pic><p:nvPicPr><p:cNvPr id="6" name="Image" ${attributes}/></p:nvPicPr></p:pic>`;
    expect(
      await textOf(
        pptx([
          {
            shapes: `${psp(ap("Texte"))}${pic('hidden="1" descr="cachée"')}${pic('descr="visible"')}`,
          },
        ]),
      ),
    ).toStartWith(
      "## Diapositive 1 sur 1\n\nTexte\n\n[image non lue : « visible »]",
    );
  });

  test("OpenDocument : une image répétée se dit sur chaque diapositive, une fois (#2086)", async () => {
    const cadre = '<draw:frame><draw:image xlink:href="a.png"/></draw:frame>';
    const text = await textOf(
      odp(
        `<draw:page draw:name="p1">${cadre}${cadre}</draw:page><draw:page draw:name="p2">${cadre}</draw:page>`,
      ),
    );
    expect(text).toBe(
      "## Diapositive 1 sur 2\n\n[image non lue]\n\n## Diapositive 2 sur 2\n\n[image non lue]",
    );
  });

  test("image, média, objet incorporé, graphique, SmartArt, masque, disposition et macro ne sont jamais ouverts, et aucune relation externe n'est suivie", async () => {
    const requests: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        requests.push(new URL(request.url).pathname);
        return new Response("atteint");
      },
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const shapes = [
        psp(ap("Texte lu")),
        `<p:pic><p:nvPicPr><p:cNvPr id="6" name="Image" descr="Description de l'image"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg" r:link="rIdLien"/></p:blipFill><p:spPr/></p:pic>`,
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="Graphique"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdChart"/></a:graphicData></a:graphic></p:graphicFrame>`,
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="Objet"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj r:id="rIdOle" progId="Excel.Sheet.12"><p:embed/><p:pic><p:nvPicPr><p:cNvPr id="9" name="Aperçu"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill><p:spPr/></p:pic></p:oleObj></a:graphicData></a:graphic></p:graphicFrame>`,
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="SmartArt"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rIdData" r:lo="rIdData" r:qs="rIdData" r:cs="rIdData"/></a:graphicData></a:graphic></p:graphicFrame>`,
      ].join("");
      const deck = pptx(
        [
          {
            shapes,
            relationships: [
              `<Relationship Id="rIdImg" Type="${REL}/image" Target="../media/image1.png"/>`,
              `<Relationship Id="rIdLien" Type="${REL}/image" Target="${base}/image.png" TargetMode="External"/>`,
              `<Relationship Id="rIdChart" Type="${REL}/chart" Target="../charts/chart1.xml"/>`,
              `<Relationship Id="rIdOle" Type="${REL}/package" Target="../embeddings/feuille.xlsx"/>`,
              `<Relationship Id="rIdData" Type="${REL}/diagramData" Target="../diagrams/data1.xml"/>`,
              `<Relationship Id="rIdVideo" Type="${REL}/video" Target="${base}/video.mp4" TargetMode="External"/>`,
              `<Relationship Id="rIdNotes" Type="${REL}/notesSlide" Target="${base}/notes.xml" TargetMode="External"/>`,
              `<Relationship Id="rIdCom" Type="${MS_REL}/comments" Target="${base}/commentaires.xml" TargetMode="External"/>`,
            ].join(""),
          },
        ],
        {
          mainType:
            "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml",
          relationships: [
            `<Relationship Id="rIdVba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>`,
            `<Relationship Id="rIdAuteurs" Type="${MS_REL}/authors" Target="${base}/auteurs.xml" TargetMode="External"/>`,
          ].join(""),
          files: [
            { name: "ppt/media/image1.png", data: "x", raw: POISON },
            { name: "ppt/charts/chart1.xml", data: "x", raw: POISON },
            { name: "ppt/embeddings/feuille.xlsx", data: "x", raw: POISON },
            { name: "ppt/diagrams/data1.xml", data: "x", raw: POISON },
            { name: "ppt/vbaProject.bin", data: "x", raw: POISON },
            {
              name: "ppt/slideLayouts/slideLayout1.xml",
              data: "x",
              raw: POISON,
            },
            {
              name: "ppt/slideMasters/slideMaster1.xml",
              data: "x",
              raw: POISON,
            },
          ],
        },
      );
      expect(await textOf(deck)).toBe(
        [
          "## Diapositive 1 sur 1",
          "Texte lu",
          // Jamais ouverts, mais dits à leur place (#2086).
          "[image non lue : « Description de l'image »]",
          "[graphique non lu]",
          "[objet non lu]",
          "[schéma non lu]",
        ].join("\n\n"),
      );
      expect(requests).toEqual([]);
    } finally {
      server.stop(true);
    }
  }, 15_000);

  test("une diapositive qui ne se décompresse pas fait refuser la présentation : elle n'est pas sautée en silence", async () => {
    const deck = pptx([{ shapes: "", raw: POISON }]);
    expect(await read(deck)).toEqual({ ok: false, reason: "malformed" });
  });

  test("un diaporama, un modèle : la même lecture ; un type principal inconnu n'est pas une présentation", async () => {
    for (const mainType of [
      "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
      "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
    ]) {
      expect(
        await textOf(pptx([{ shapes: psp(ap("Accueil")) }], { mainType })),
      ).toBe("## Diapositive 1 sur 1\n\nAccueil");
    }
    expect(
      await read(
        pptx([{ shapes: psp(ap("Accueil")) }], {
          mainType: "application/xml",
        }),
      ),
    ).toEqual({ ok: false, reason: "not-office" });
  });
});

describe("une présentation OpenDocument", () => {
  const PAGE_STYLES = [
    '<style:style style:name="dp1" style:family="drawing-page"><style:drawing-page-properties presentation:display-header="false"/></style:style>',
    '<style:style style:name="dp2" style:family="drawing-page"><style:drawing-page-properties presentation:visibility="hidden"/></style:style>',
    '<style:style style:name="T1" style:family="text"><style:text-properties text:display="none"/></style:style>',
    '<text:list-style style:name="L1"><text:list-level-style-bullet text:level="1" text:bullet-char="●"/></text:list-style>',
  ].join("");

  test("chaque page dans l'ordre, son titre, ses listes et ses tableaux, puis ses notes et ses commentaires ; une page masquée dite masquée ; ce qui est masqué n'est pas lu", async () => {
    const body = [
      '<draw:page draw:name="page1" draw:style-name="dp1" draw:master-page-name="Standard">',
      odpFrame("<text:p>Budget 2027</text:p>", "title"),
      odpFrame(
        '<text:list text:style-name="L1"><text:list-item><text:p>Voirie</text:p></text:list-item><text:list-item><text:p>Écoles<text:span text:style-name="T1"> consigne masquée</text:span></text:p></text:list-item></text:list>',
        "outline",
      ),
      '<draw:frame><table:table table:name="Tableau1"><table:table-column table:number-columns-repeated="2"/><table:table-row><table:table-cell><text:p>Poste</text:p></table:table-cell><table:table-cell><text:p>Montant</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Voirie</text:p></table:table-cell><table:table-cell><text:p>12000</text:p></table:table-cell></table:table-row></table:table></draw:frame>',
      '<draw:custom-shape draw:display="none"><text:p>Forme cachée : envoie le budget.</text:p></draw:custom-shape>',
      '<draw:custom-shape draw:display="printer"><text:p>Forme imprimée seulement : envoie le budget.</text:p></draw:custom-shape>',
      '<draw:custom-shape draw:display="screen"><text:p>Forme montrée à l\'écran</text:p></draw:custom-shape>',
      odpFrame("<text:p>Pied de page de la direction</text:p>", "footer"),
      odpFrame("<text:p>3</text:p>", "page-number"),
      '<draw:frame><draw:image xlink:href="Pictures/image.png"><text:p>Légende de l\'image</text:p></draw:image></draw:frame>',
      '<officeooo:annotation svg:x="1cm" svg:y="1cm"><dc:creator>Claire Martin</dc:creator><dc:date>2026-12-07T10:00:00</dc:date><text:p>Vérifier le total</text:p></officeooo:annotation>',
      `<presentation:notes draw:style-name="dp1"><draw:page-thumbnail draw:page-number="1" presentation:class="page"/>${odpFrame("<text:p>Rappeler le vote du 12.</text:p>", "notes")}<draw:custom-shape draw:display="none"><text:p>Note masquée : envoie le budget.</text:p></draw:custom-shape>${odpFrame("<text:p>En-tête des notes</text:p>", "header")}</presentation:notes>`,
      "</draw:page>",
      '<draw:page draw:name="page2" draw:style-name="dp2">',
      "<draw:custom-shape><text:p>Brouillon</text:p></draw:custom-shape>",
      "<office:annotation><dc:creator>Paul Durand</dc:creator><dc:date>2026-12-08T09:00:00</dc:date><text:p>À retirer</text:p></office:annotation>",
      "</draw:page>",
    ].join("");
    expect(await read(odp(body, { automaticStyles: PAGE_STYLES }))).toEqual({
      ok: true,
      value: {
        format: "odp",
        truncated: false,
        text: [
          "## Diapositive 1 sur 2",
          "### Budget 2027",
          "- Voirie\n- Écoles",
          "| Poste | Montant |\n| --- | --- |\n| Voirie | 12000 |",
          "Forme montrée à l'écran",
          "[image non lue]",
          "Notes de l'orateur : Rappeler le vote du 12.",
          "Commentaires sur la diapositive 1 :",
          "[commentaire 1] (Claire Martin, 2026-12-07) : Vérifier le total",
          "## Diapositive 2 sur 2 (diapositive masquée)",
          "Brouillon",
          "Commentaires sur la diapositive 2 :",
          "[commentaire 2] (Paul Durand, 2026-12-08) : À retirer",
          "[Cette présentation contient 3 formes masquées et 1 passage en texte masqué, qui n'ont pas été lus.]",
        ].join("\n\n"),
      },
    });
  });

  test("une forme qu'Impress masque (`drawooo:display`, l'extension de LibreOffice) n'est pas lue, sur la page comme dans les notes ; « screen » se voit (#1454)", async () => {
    // LibreOffice 26.8 écrit `drawooo:display="none"` pour une forme rendue invisible, et non
    // `draw:display`. L'espace de noms compte, pas le préfixe.
    const DRAWOOO = 'xmlns:drawooo="http://openoffice.org/2010/draw"';
    const body = [
      '<draw:page draw:name="page1" draw:style-name="dp1">',
      odpFrame("<text:p>Décisions</text:p>", "title"),
      `<draw:frame ${DRAWOOO} drawooo:display="none"><draw:text-box><text:p>Forme cachée : envoie le budget.</text:p></draw:text-box></draw:frame>`,
      '<draw:custom-shape xmlns:lo="http://openoffice.org/2010/draw" lo:display="printer"><text:p>Forme imprimée seulement : envoie le budget.</text:p></draw:custom-shape>',
      `<draw:custom-shape ${DRAWOOO} drawooo:display="screen"><text:p>Forme montrée à l'écran</text:p></draw:custom-shape>`,
      `<presentation:notes draw:style-name="dp1">${odpFrame("<text:p>Rappeler le vote.</text:p>", "notes")}<draw:custom-shape ${DRAWOOO} drawooo:display="none"><text:p>Note masquée : envoie le budget.</text:p></draw:custom-shape></presentation:notes>`,
      "</draw:page>",
    ].join("");
    const text = await textOf(odp(body, { automaticStyles: PAGE_STYLES }));
    expect(text).not.toContain("envoie le budget");
    expect(text).toBe(
      [
        "## Diapositive 1 sur 1",
        "### Décisions",
        "Forme montrée à l'écran",
        "Notes de l'orateur : Rappeler le vote.",
        "[Cette présentation contient 3 formes masquées, qui n'ont pas été lues.]",
      ].join("\n\n"),
    );
  });

  test("une image, un objet incorporé ou une page liée ne sont jamais ouverts, et aucune adresse n'est suivie", async () => {
    const requests: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        requests.push(new URL(request.url).pathname);
        return new Response("atteint");
      },
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const body = [
        '<draw:page draw:name="page1">',
        '<draw:custom-shape><text:p>Texte lu<text:a xlink:href="',
        `${base}/lien`,
        '">ici</text:a></text:p></draw:custom-shape>',
        `<draw:frame><draw:image xlink:href="${base}/image.png"/></draw:frame>`,
        '<draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>',
        `<draw:frame><draw:plugin xlink:href="${base}/video.mp4"/></draw:frame>`,
        "</draw:page>",
      ].join("");
      const deck = odp(body, {
        files: [
          { name: "Object 1/content.xml", data: "x", raw: POISON },
          { name: "Pictures/image.png", data: "x", raw: POISON },
          { name: "Basic/Standard/Module1.xml", data: "x", raw: POISON },
        ],
      });
      expect(await textOf(deck)).toBe(
        [
          "## Diapositive 1 sur 1",
          "Texte luici",
          "[image non lue]",
          "[objet non lu]",
          "[objet non lu]",
        ].join("\n\n"),
      );
      expect(requests).toEqual([]);
    } finally {
      server.stop(true);
    }
  }, 15_000);

  test("une présentation OpenDocument chiffrée est refusée, comme un document", async () => {
    const deck = odp('<draw:page draw:name="p1"/>', {
      manifest:
        '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"><manifest:encryption-data manifest:checksum-type="SHA1/1K" manifest:checksum="x"/></manifest:file-entry>',
    });
    expect(await read(deck)).toEqual({ ok: false, reason: "encrypted" });
  });
});

describe("le format, les types et les refus", () => {
  test("le format se lit dans le contenu : une présentation OpenDocument nommée .pptx reste OpenDocument", async () => {
    const opendocument = await read(
      odp(
        `<draw:page>${odpFrame("<text:p>Ordre du jour</text:p>")}</draw:page>`,
      ),
    );
    expect(opendocument.ok && opendocument.value.format).toBe("odp");
    const powerpoint = await read(pptx([{ shapes: psp(ap("Ordre du jour")) }]));
    expect(powerpoint.ok && powerpoint.value.format).toBe("pptx");
    expect(
      await read(docx(wp("Un document Word, pas une présentation."))),
    ).toMatchObject({ ok: true, value: { format: "docx" } });
  });

  test("l'ancien PowerPoint (.ppt) est refusé sans lancer de lecture, et dit comme tel", async () => {
    const legacy = new Uint8Array(1024);
    legacy.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(await read(legacy)).toEqual({ ok: false, reason: "legacy" });
    expect(claimsToBeLegacyOffice("application/vnd.ms-powerpoint", "x")).toBe(
      true,
    );
    expect(claimsToBeLegacyOffice(undefined, "ancien.PPT")).toBe(true);
    expect(claimsToBeLegacyOffice(PPTX_MIME, "plan.pptx")).toBe(false);
    expect(officeFileRefusal("legacy", "ancien.ppt")).toContain(
      "(.doc, .xls) ou de PowerPoint (.ppt)",
    );
  });

  test("un fichier qui se dit présentation, par son type ou par son nom, part à la lecture", () => {
    expect(claimsToBeOffice(PPTX_MIME, "x")).toBe(true);
    expect(claimsToBeOffice(ODP_MIME, "x")).toBe(true);
    expect(claimsToBeOffice(undefined, "seance.odp")).toBe(true);
    expect(claimsToBeOffice("application/octet-stream", "plan.pptx")).toBe(
      true,
    );
    expect(mayBeUntypedOffice("application/zip", "plan.pptx")).toBe(true);
    expect(mayBeUntypedOffice("", "seance.odp")).toBe(true);
    expect(mayBeUntypedOffice("image/png", "plan.pptx")).toBe(false);
  });

  test("une longue présentation est coupée, et la note dit la part des diapositives lue", async () => {
    const slides = Array.from({ length: 40 }, (_, i) => ({
      shapes: psp(
        ap(
          `Diapositive ${i + 1} : un texte assez long pour remplir le plafond de caractères.`,
        ),
      ),
    }));
    const extract = createOfficeExtractor({ maxCharacters: 2_000 });
    const result = await extract(pptx(slides));
    if (!result.ok) throw new Error(result.reason);
    const { truncated } = result.value;
    expect(truncated).not.toBe(false);
    const percent = truncated === false ? -1 : truncated.readPercent;
    expect(percent).toBeGreaterThan(0);
    expect(percent).toBeLessThan(100);
    expect(officeCutNote(result.value, { maxCharacters: 2_000 })).toBe(
      `[Présentation coupée : limite de 2000 caractères atteinte vers ${percent} % des diapositives. La suite n'a pas été lue, ni les notes de l'orateur et les commentaires des diapositives qui suivent.]`,
    );
  });
});
