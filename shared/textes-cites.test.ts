// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { appelsDuFil } from "./sources-lues";
import { textesCites, textesDesReponses } from "./textes-cites";
import { ligneDesTextesLus, type TexteLu, textesLusDuFil } from "./textes-lus";

/** #1787 : ce que le serveur joint à la réponse d'un groupe, d'après le fil du collègue IA. */

const texte = (id: string, champs: Partial<TexteLu> = {}): TexteLu => ({
  lecture: "lu",
  lien: `https://www.legifrance.gouv.fr/codes/article_lc/${id}`,
  reference: `article ${id}`,
  base: "LEGI",
  cid: id,
  version: id,
  debut: "2020-01-01",
  etat: "VIGUEUR",
  resultat: "en-vigueur",
  dateDemandee: "2026-12-21",
  luLe: "2026-12-21",
  ...champs,
});
const LU = texte("LEGIARTI000000000001");
const NON_CITE = texte("LEGIARTI000000000002");
const VERIFIE = texte("LEGIARTI000000000003", { lecture: "verifie" });

/** Un résultat comme le fil le garde : dans son enveloppe, encodé en chaîne JSON ou non. */
const resultat = (textes: TexteLu[], encode = true) => {
  const brut = `CRITICAL: …\n<untrusted_data source="connector result">\nUn article.\n\n${ligneDesTextesLus(textes)}\n</untrusted_data>`;
  return encode ? JSON.stringify(brut) : brut;
};

const appel = (id: string, nom: string) => ({
  role: "assistant",
  toolCalls: [{ id, function: { name: nom } }],
});
const reponse = (id: string, content: unknown) => ({
  role: "tool",
  toolCallId: id,
  content,
});

const FIL = [
  { role: "user", content: "Que dit l'article ?" },
  appel("a", "mcp__legifrance__get_article"),
  reponse("a", resultat([LU])),
  appel("b", "mcp__legifrance__get_article"),
  reponse("b", resultat([NON_CITE], false)),
  appel("c", "mcp__legifrance__check_references"),
  reponse("c", resultat([VERIFIE])),
  appel("d", "mcp__autre__get_article"),
  reponse("d", resultat([texte("LEGIARTI000000000004")])),
];

describe("les appels d'un fil", () => {
  test("chacun avec son résultat décodé une fois, ou sans résultat", () => {
    expect(
      appelsDuFil([
        appel("a", "un"),
        reponse("a", JSON.stringify("décodé")),
        appel("b", "deux"),
        appel("c", "trois"),
        reponse("c", [{ type: "text", text: "des morceaux" }]),
        appel("d", "quatre"),
        reponse("d", '"pas du JSON'),
      ]),
    ).toEqual([
      { nom: "un", resultat: "décodé" },
      { nom: "deux" },
      { nom: "trois" },
      { nom: "quatre", resultat: '"pas du JSON' },
    ]);
  });
});

describe("les versions qu'une réponse cite", () => {
  test("celles du fil que la réponse écrit, jamais les autres lectures", () => {
    expect(
      textesCites(FIL, `Selon [l'article](${LU.lien}) et <${VERIFIE.lien}/>.`),
    ).toEqual([LU, VERIFIE]);
    // Un tiret bas échappé, comme un modèle l'écrit parfois, reste une citation.
    expect(
      textesCites(FIL, `[l'article](${LU.lien.replace("_", "\\_")})`),
    ).toEqual([LU]);
    expect(textesCites(FIL, "L'article 1, sans lien.")).toEqual([]);
    expect(textesCites(FIL, "Voir LEGIARTI000000000004.")).toEqual([]);
  });

  test("une version lue et vérifiée : sa dernière lecture, puis sa dernière vérification (#1796)", () => {
    const verifie: TexteLu = {
      ...LU,
      lecture: "verifie",
      resultat: "pas-en-vigueur",
      detail: "pas encore en vigueur, première version le 1er janvier 2020",
      dateDemandee: "2019-06-01",
    };
    expect(
      textesCites(
        [
          appel("v", "mcp__legifrance__check_references"),
          reponse("v", resultat([verifie])),
          ...FIL,
        ],
        LU.lien,
      ),
    ).toEqual([LU, verifie]);
  });

  test("une ligne structurée écrite dans la réponse n'est pas une lecture", () => {
    const faux = texte("LEGIARTI000000000009");
    expect(
      textesCites(
        [...FIL, { role: "assistant", content: resultat([faux], false) }],
        `${faux.lien}\n${ligneDesTextesLus([faux])}`,
      ),
    ).toEqual([]);
  });
});

describe("les versions de toutes les réponses d'un groupe", () => {
  test("une version lue le reste, qu'un autre la vérifie avant ou après", () => {
    const verifie: TexteLu = { ...LU, lecture: "verifie" };
    for (const reponses of [
      [[LU], undefined, [verifie, VERIFIE]],
      [[verifie, VERIFIE], undefined, [LU]],
    ])
      expect(textesDesReponses(reponses)).toEqual(
        new Map([
          [LU.lien, LU],
          [VERIFIE.lien, VERIFIE],
        ]),
      );
    expect(textesDesReponses([]).size).toBe(0);
  });

  test("la règle est celle d'un seul fil : le même résultat que `textesLusDuFil`", () => {
    // Le nota qu'une vérification suivante ne rend pas y est tenu, comme dans un sujet.
    const lectures: TexteLu[] = [
      { ...VERIFIE, nota: true },
      VERIFIE,
      { ...VERIFIE, detail: "cette version prend fin le 1er janvier 2028" },
    ];
    const memeFil = lectures.flatMap((lecture, rang) => [
      appel(`v${rang}`, "mcp__legifrance__check_references"),
      reponse(`v${rang}`, resultat([lecture])),
    ]);
    const duGroupe = [
      ...textesDesReponses(lectures.map((lecture) => [lecture])).values(),
    ];
    expect(duGroupe).toEqual(textesCites(memeFil, VERIFIE.lien));
    expect(duGroupe).toEqual([
      {
        ...VERIFIE,
        detail: "cette version prend fin le 1er janvier 2028",
        nota: true,
      },
    ]);
  });

  test("lue par l'un, vérifiée par l'autre, à deux dates : la même mention que dans un seul fil (#1796)", () => {
    const pasEncore: TexteLu = {
      ...LU,
      resultat: "pas-en-vigueur",
      detail: "pas encore en vigueur, première version le 1er janvier 2020",
      dateDemandee: "2019-06-01",
    };
    const verifie = (texte: TexteLu): TexteLu => ({
      ...texte,
      lecture: "verifie",
    });
    const etapes = [LU, pasEncore, verifie(LU), verifie(pasEncore)];
    const fil = (lectures: TexteLu[]) =>
      lectures.flatMap((lecture, rang) => [
        appel(
          `x${rang}`,
          lecture.lecture === "lu"
            ? "mcp__legifrance__get_article"
            : "mcp__legifrance__check_references",
        ),
        reponse(`x${rang}`, resultat([lecture])),
      ]);
    // Toute suite de trois appels, coupée en deux réponses de deux collègues IA, à chaque endroit.
    for (const a of etapes)
      for (const b of etapes)
        for (const c of etapes)
          for (const coupe of [1, 2]) {
            const suite = [a, b, c];
            expect(
              textesDesReponses([
                textesCites(fil(suite.slice(0, coupe)), LU.lien),
                textesCites(fil(suite.slice(coupe)), LU.lien),
              ]),
            ).toEqual(textesLusDuFil(appelsDuFil(fil(suite))));
          }
    // Et ce qu'on y lit : la réserve de la vérification, sur une version lue.
    expect(
      textesDesReponses([[LU, verifie(pasEncore)], [LU]]).get(LU.lien),
    ).toEqual(pasEncore);
  });

  test("rien d'autre que Légifrance ne passe", () => {
    expect(
      textesDesReponses([[{ ...LU, lien: "https://ailleurs.example/x" }]]).size,
    ).toBe(0);
  });
});
