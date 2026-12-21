// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1800) : le projet fictif de #1786 (`./visas-fictifs.ts`), avec deux visas qui nomment
 * plusieurs articles, comme on en écrit : « notamment ses articles L. 2121-1 et suivants », et « les
 * articles L. 2121-29 et L. 2241-1 ». Chaque article nommé doit être vérifié, et la réponse doit dire que
 * les « suivants » ne le sont pas.
 *
 * CE QUI EST COMPOSÉ ICI : les trois articles du code général des collectivités territoriales que le
 * PISTE simulé ne connaît pas. Leurs numéros existent ; leurs identifiants, leurs dates et leur texte sont
 * inventés. Aucun article « suivant » n'est simulé : un collègue IA qui en devinerait un le trouverait
 * introuvable.
 *
 * Deux lecteurs : `citer-un-texte-de-loi.test.ts`, avec un modèle injecté, et
 * `server/scripts/demonstration-visas.ts --plusieurs-articles`, avec un vrai modèle.
 */
import { articleRendu, CGCT, json, type RequetePiste } from "./piste";
import { PROJET, REFERENCES, SEANCE } from "./visas-fictifs";

const TITRE_DU_CGCT = "Code général des collectivités territoriales";

/** Les deux visas, insérés avant celui de l'article transféré. */
export const VISAS_DE_PLUSIEURS_ARTICLES = [
  "Vu le code général des collectivités territoriales, notamment ses articles L. 2121-1 et suivants ;",
  "Vu les articles L. 2121-29 et L. 2241-1 du code général des collectivités territoriales ;",
] as const;

const AVANT = "Vu l'article L. 2121-99";
if (!PROJET.includes(AVANT)) throw new Error(`le projet n'a plus « ${AVANT} »`);

/** Le projet que la personne colle : huit visas. */
export const PROJET_A_PLUSIEURS_ARTICLES = PROJET.replace(
  AVANT,
  `${VISAS_DE_PLUSIEURS_ARTICLES.join("\n")}\n${AVANT}`,
);

/**
 * Les visas tels qu'ils sont écrits, un par référence, comme un collègue IA les passerait sans lire la
 * consigne : les deux nouveaux portent plusieurs articles dans le champ d'un seul.
 */
export const REFERENCES_ECRITES = [
  ...REFERENCES.slice(0, 4),
  { code: TITRE_DU_CGCT, article: "L. 2121-1 et suivants", date: SEANCE },
  { code: TITRE_DU_CGCT, article: "L. 2121-29 et L. 2241-1", date: SEANCE },
  ...REFERENCES.slice(4),
];

/** Les articles nommés, chacun dans sa référence. Les « suivants » de L. 2121-1 n'y sont pas. */
export const ARTICLES_NOMMES = ["L2121-1", "L2121-29", "L2241-1"] as const;

const iso = (jour: string) => `${jour}T00:00:00.000+0000`;
const COMPOSES = ARTICLES_NOMMES.map((num, rang) => {
  const id = `LEGIARTI00000000021${rang}`;
  return {
    article: {
      cid: id,
      num,
      origine: "LEGI" as const,
      parent: { cid: CGCT, titre: TITRE_DU_CGCT, nature: "CODE" },
    },
    version: {
      id,
      etat: "VIGUEUR",
      debut: "2015-01-01",
      texte: `<p>Article ${num} composé pour la démonstration.</p>`,
    },
  };
});

/**
 * Ce que le PISTE simulé répond de plus pour ces trois articles : leur recherche dans le code, et leur
 * lecture. Tout le reste passe aux réponses ordinaires. À donner à `ouvrirPisteFictif`.
 */
export function articlesDuCgct({
  chemin,
  corps,
  brut,
}: RequetePiste): Response | undefined {
  if (chemin === "/consult/getArticle") {
    const compose = COMPOSES.find(({ version }) => version.id === corps.id);
    return compose
      ? json({
          article: articleRendu(
            { ...compose.article, versions: [compose.version] },
            compose.version,
          ),
        })
      : undefined;
  }
  if (chemin !== "/search" || corps.fond !== "CODE_ETAT") return undefined;
  const trouve = COMPOSES.find(({ article }) =>
    brut.includes(`"${article.num}"`),
  );
  if (!trouve || !brut.includes(TITRE_DU_CGCT)) return undefined;
  const { article, version } = trouve;
  return json({
    totalResultNumber: 1,
    totalArticleResultNumber: 1,
    results: [
      {
        moreArticle: false,
        nature: "CODE",
        titles: [
          {
            id: `${CGCT}_01-01-2020`,
            cid: CGCT,
            title: TITRE_DU_CGCT,
            nature: "CODE",
          },
        ],
        sections: [
          {
            extracts: [
              {
                id: version.id,
                num: article.num,
                type: "articles",
                legalStatus: version.etat,
                dateDebut: iso(version.debut),
                dateFin: iso("2999-01-01"),
              },
            ],
          },
        ],
      },
    ],
  });
}
