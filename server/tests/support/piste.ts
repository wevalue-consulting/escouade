// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785) : un PISTE simulé, et l'API Légifrance derrière lui. `fetch` est remplacé ; chaque
 * requête est notée, telle qu'elle serait partie.
 *
 * LES RÉPONSES. Aucune n'a été reçue par Escouade, qui n'a pas de compte PISTE : elles restent à
 * confronter au bac d'essai. Elles sont réduites aux champs que le transport lit et suivent deux
 * sources publiques : le Swagger 2.4.2 de l'API, et des réponses de production de l'API Légifrance (DILA,
 * Licence Ouverte 2.0) enregistrées du 12 au 14 novembre 2026 et publiées par le projet vigueur-mcp.
 *
 * - D'après une réponse enregistrée : l'article 1382 du code civil, R4217-2 et L1521-2-2 du
 *   code du travail, la recherche d'un article dans un code, la recherche d'un texte par son numéro, la
 *   consultation du décret n° 2005-1309 et de l'ordonnance n° 2016-131, un article inconnu, l'erreur 400
 *   d'un texte inconnu, la liste des codes.
 * - D'après le Swagger seul, donc les plus incertaines : `getArticleByCid`, la recherche d'un article
 *   dans une loi, un article lu par l'identifiant de sa publication, un article du seul Journal officiel.
 *   Le code public du site (`administration-solrep/legifrance`, lu, pas copié) dit de plus qu'un texte se
 *   cherche par le début de son identifiant, et qu'une recherche coupée le marque (`moreArticle`). Il peut
 *   différer de la version en service.
 * - Composé ici : les articles du code forestier (la liste des codes, elle, est relevée) ; R*421-1, R*123-11 et R123-11 du code de l'urbanisme, leurs identifiants et leurs dates,
 *   et l'arrêté aux articles « 1.1 » d'un des tests. Seule la forme étoilée du numéro est relevée (« R*226-18 », dans la réponse enregistrée de l'article 1382).
 */

export type RequetePiste = {
  adresse: string;
  /** Le chemin sous l'API, ou `jeton`. */
  chemin: string;
  headers: Headers;
  redirect: RequestInit["redirect"];
  brut: string;
  corps: Record<string, unknown>;
};

type Repondre = (requete: RequetePiste) => Response | undefined;

const SANS_FIN = 32_472_144_000_000;
const ms = (jour: string) => Date.parse(`${jour}T00:00:00Z`);
const iso = (jour: string) => `${jour}T00:00:00.000+0000`;

export const json = (corps: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(corps), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export const CODE_CIVIL = "LEGITEXT000006070721";
export const CODE_DU_TRAVAIL = "LEGITEXT000006072050";
export const CGCT = "LEGITEXT000006070633";
export const CODE_DE_L_URBANISME = "LEGITEXT000006074075";
export const CODE_ABROGE = "LEGITEXT000006074947";
export const LOI_78_17 = "JORFTEXT000000886460";
export const DECRET_2005_1309 = "JORFTEXT000000241445";
export const ORDONNANCE_2016_131 = "JORFTEXT000032004939";
export const ARRETE_JO = "JORFTEXT000055078758";

const CODES = [
  { cid: CODE_CIVIL, titre: "Code civil", debut: "1804-03-21" },
  { cid: CODE_DU_TRAVAIL, titre: "Code du travail", debut: "1973-01-03" },
  {
    cid: CODE_DE_L_URBANISME,
    titre: "Code de l'urbanisme",
    debut: "1973-11-13",
  },
  {
    cid: CGCT,
    titre: "Code général des collectivités territoriales",
    debut: "1996-02-24",
  },
  {
    cid: CODE_ABROGE,
    titre: "Code de la route (ancien)",
    debut: "1954-07-10",
    fin: "2001-06-01",
  },
  // Des homonymes que seule une parenthèse distingue, tels que la liste de production les donne.
  {
    cid: "LEGITEXT000006071514",
    titre: "Code forestier",
    debut: "1979-02-07",
    fin: "2012-07-01",
  },
  {
    cid: "LEGITEXT000025244092",
    titre: "Code forestier (nouveau)",
    debut: "2012-07-01",
  },
  {
    cid: "LEGITEXT000006071785",
    titre: "Code minier",
    debut: "1956-08-21",
  },
  {
    cid: "LEGITEXT000023501962",
    titre: "Code minier (nouveau)",
    debut: "2011-03-01",
  },
  {
    cid: "LEGITEXT000006071366",
    titre: "Code rural (ancien)",
    debut: "1955-04-19",
  },
  {
    cid: "LEGITEXT000006071367",
    titre: "Code rural et de la pêche maritime",
    debut: "1979-12-01",
  },
];

type VersionSimulee = {
  id: string;
  etat: string | null;
  debut?: string;
  fin?: string;
};

type ArticleSimule = {
  cid: string;
  num: string;
  origine: "LEGI" | "JORF";
  parent: { cid: string; titre: string; nature: string; publie?: string };
  versions: (VersionSimulee & { texte: string; nota?: string })[];
};

const CIVIL = { cid: CODE_CIVIL, titre: "Code civil", nature: "CODE" };
const TRAVAIL = {
  cid: CODE_DU_TRAVAIL,
  titre: "Code du travail",
  nature: "CODE",
};
const URBANISME = {
  cid: CODE_DE_L_URBANISME,
  titre: "Code de l'urbanisme",
  nature: "CODE",
};
const INFORMATIQUE_ET_LIBERTES = {
  cid: LOI_78_17,
  titre:
    "Loi n° 78-17 du 6 janvier 1978 relative à l'informatique, aux fichiers et aux libertés",
  nature: "LOI",
  publie: "1978-01-07",
};

export const FAUTE =
  "Tout fait quelconque de l'homme, qui cause à autrui un dommage, oblige celui par la faute duquel il est arrivé à le réparer.";

export const ARTICLES: ArticleSimule[] = [
  {
    cid: "LEGIARTI000006438819",
    num: "1382",
    origine: "LEGI",
    parent: CIVIL,
    versions: [
      {
        id: "LEGIARTI000006438819",
        etat: "MODIFIE",
        debut: "1804-03-21",
        fin: "2016-10-01",
        texte: `<p>${FAUTE}</p>`,
      },
      {
        id: "LEGIARTI000032042379",
        etat: "VIGUEUR",
        debut: "2016-10-01",
        texte:
          "<p>Les présomptions qui ne sont pas établies par la loi, sont laissées à l'appréciation du juge&nbsp;;<br/>il ne doit les admettre que si elles sont graves, pr&#233;cises et concordantes.</p>",
      },
    ],
  },
  {
    cid: "LEGIARTI000018488850",
    num: "R4217-2",
    origine: "LEGI",
    parent: TRAVAIL,
    versions: [
      {
        id: "LEGIARTI000018532352",
        etat: "ABROGE",
        debut: "2008-05-01",
        fin: "2026-10-01",
        texte: "<p>Lorsque dix cabinets d'aisance doivent être réalisés…</p>",
        nota: "Dispositions abrogées, sauf pour les parties neuves de bâtiments existants.",
      },
    ],
  },
  {
    cid: "LEGIARTI000035881496",
    num: "L1521-2-2",
    origine: "LEGI",
    parent: TRAVAIL,
    versions: [
      {
        id: "LEGIARTI000035881502",
        etat: "MODIFIE",
        debut: "2018-01-01",
        fin: "2020-01-01",
        texte: "<p>Première rédaction.</p>",
      },
      {
        // Remplacée avant d'avoir valu : sa fin précède son début.
        id: "LEGIARTI000036261495",
        etat: "MODIFIE_MORT_NE",
        debut: "2022-01-01",
        fin: "2017-12-22",
        texte: "<p>Jamais entrée en vigueur.</p>",
      },
      {
        id: "LEGIARTI000038902327",
        etat: "MODIFIE",
        debut: "2020-01-01",
        fin: "2022-01-01",
        texte: "<p>Deuxième rédaction.</p>",
      },
      {
        id: "LEGIARTI000036261425",
        etat: "ABROGE_DIFF",
        debut: "2022-01-01",
        fin: "2027-12-31",
        texte: "<p>Pour l'application de la présente partie à Mayotte…</p>",
      },
      {
        id: "LEGIARTI000052085723",
        etat: "VIGUEUR_DIFF",
        debut: "2027-12-31",
        texte: "<p>Rédaction à venir.</p>",
      },
    ],
  },
  {
    // Légifrance numérote avec l'astérisque ce que les actes citent « R. 421-1 ».
    cid: "LEGIARTI000006819050",
    num: "R*421-1",
    origine: "LEGI",
    parent: URBANISME,
    versions: [
      {
        id: "LEGIARTI000033037500",
        etat: "VIGUEUR",
        debut: "2016-08-01",
        texte: "<p>Les constructions nouvelles doivent être précédées…</p>",
      },
    ],
  },
  {
    // Deux articles que seul l'astérisque distingue : le premier abrogé, le second venu après lui.
    cid: "LEGIARTI000006816300",
    num: "R*123-11",
    origine: "LEGI",
    parent: URBANISME,
    versions: [
      {
        id: "LEGIARTI000025430337",
        etat: "ABROGE",
        debut: "2012-03-01",
        fin: "2016-01-01",
        texte: "<p>Les zones U, AU, A et N sont délimitées…</p>",
      },
    ],
  },
  {
    cid: "LEGIARTI000031720832",
    num: "R123-11",
    origine: "LEGI",
    parent: URBANISME,
    versions: [
      {
        id: "LEGIARTI000031720832",
        etat: "VIGUEUR",
        debut: "2016-01-01",
        texte: "<p>Un tout autre article…</p>",
      },
    ],
  },
  ...[
    {
      cid: "LEGIARTI000000000101",
      titre: "Code forestier",
      parent: "LEGITEXT000006071514",
      etat: "ABROGE",
      debut: "1979-02-07",
      fin: "2012-07-01",
    },
    {
      cid: "LEGIARTI000000000102",
      titre: "Code forestier (nouveau)",
      parent: "LEGITEXT000025244092",
      etat: "VIGUEUR",
      debut: "2012-07-01",
    },
  ].map(({ cid, titre, parent, ...version }) => ({
    cid,
    num: "L211-1",
    origine: "LEGI" as const,
    parent: { cid: parent, titre, nature: "CODE" },
    versions: [{ id: cid, ...version, texte: `<p>L211-1, ${titre}.</p>` }],
  })),
  {
    cid: "LEGIARTI000000000103",
    num: "L999-1",
    origine: "LEGI",
    parent: {
      cid: "LEGITEXT000006071514",
      titre: "Code forestier",
      nature: "CODE",
    },
    versions: [
      {
        id: "LEGIARTI000000000103",
        etat: "ABROGE",
        debut: "1979-02-07",
        fin: "2012-07-01",
        texte: "<p>Dans l'ancien code seulement.</p>",
      },
    ],
  },
  {
    // Le même article 1er, tel que le Journal officiel l'a publié : un autre CID que dans LEGI.
    cid: "JORFARTI000000886461",
    num: "1",
    origine: "JORF",
    parent: INFORMATIQUE_ET_LIBERTES,
    versions: [
      {
        id: "JORFARTI000000886461",
        etat: null,
        texte: "<p>L'informatique doit être au service de chaque citoyen.</p>",
      },
    ],
  },
  {
    // Un article de loi consolidée.
    cid: "LEGIARTI000006528059",
    num: "1",
    origine: "LEGI",
    parent: INFORMATIQUE_ET_LIBERTES,
    versions: [
      {
        id: "LEGIARTI000006528059",
        etat: "MODIFIE",
        debut: "1978-01-07",
        fin: "2019-06-01",
        texte: "<p>L'informatique doit être au service de chaque citoyen.</p>",
      },
      {
        id: "LEGIARTI000037814600",
        etat: "VIGUEUR",
        debut: "2019-06-01",
        texte:
          "<p>L'informatique doit être au service de chaque citoyen. Son développement doit s'opérer dans le cadre de la coopération internationale.</p>",
      },
    ],
  },
  {
    // Le seul Journal officiel a cet article : un arrêté que LEGI ne consolide pas.
    cid: "JORFARTI000055078760",
    num: "1",
    origine: "JORF",
    parent: {
      cid: ARRETE_JO,
      titre: "Arrêté du 24 septembre 2026 fixant la liste des pièces à fournir",
      nature: "ARRETE",
      publie: "2026-11-11",
    },
    versions: [
      {
        id: "JORFARTI000055078760",
        etat: null,
        texte: "<p>La liste des pièces est fixée en annexe.</p>",
      },
    ],
  },
];

const versionsDe = (article: ArticleSimule) =>
  article.versions.map(({ id, etat, debut, fin }, rang) => ({
    id,
    etat,
    version: `${rang + 1}.0`,
    dateDebut: debut ? ms(debut) : SANS_FIN,
    dateFin: fin ? ms(fin) : SANS_FIN,
  }));

/** Un article tel que `/consult/getArticle` et `/consult/getArticleByCid` le rendent. */
export function articleRendu(
  article: ArticleSimule,
  version: ArticleSimule["versions"][number],
) {
  const { parent } = article;
  return {
    id: version.id,
    cid: article.cid,
    num: article.num,
    etat: version.etat,
    origine: article.origine,
    dateDebut: version.debut ? ms(version.debut) : SANS_FIN,
    dateFin: version.fin ? ms(version.fin) : SANS_FIN,
    texte: version.texte.replace(/<[^>]*>/g, " "),
    texteHtml: version.texte,
    nota: version.nota ?? "",
    textTitles: [
      // Un article de loi nomme d'abord sa publication, sans état.
      ...(parent.nature === "CODE"
        ? []
        : [
            {
              id: parent.cid,
              cid: parent.cid,
              titre: parent.titre.split(" relative")[0],
              titreLong: parent.titre,
              etat: "",
              nature: parent.nature,
              datePubli: parent.publie ? ms(parent.publie) : SANS_FIN,
            },
          ]),
      ...(article.origine === "LEGI"
        ? [
            {
              id:
                parent.nature === "CODE" ? parent.cid : "LEGITEXT000006068624",
              cid: parent.cid,
              titre: parent.titre,
              titreLong: parent.titre,
              etat: "VIGUEUR",
              nature: parent.nature,
              datePubli: SANS_FIN,
            },
          ]
        : []),
    ],
    articleVersions: versionsDe(article),
  };
}

const extrait = (article: ArticleSimule, version: VersionSimulee) => ({
  id: version.id,
  num: article.num,
  title: article.parent.titre,
  type: "articles",
  legalStatus: version.etat,
  dateDebut: version.debut ? iso(version.debut) : iso("2999-01-01"),
  dateFin: version.fin ? iso(version.fin) : iso("2999-01-01"),
  values: [`[...]<mark>${FAUTE}</mark>[...]`],
});

type Resultat = {
  sections: { extracts?: unknown[] }[];
  [champ: string]: unknown;
};

const recherche = (results: Resultat[]) =>
  json({
    executionTime: 5,
    results: results.map((resultat) => ({ moreArticle: false, ...resultat })),
    totalResultNumber: results.length,
    totalArticleResultNumber: results
      .flatMap(({ sections }) => sections)
      .flatMap(({ extracts }) => extracts ?? []).length,
    typePagination: "ARTICLE",
    facets: [],
  });

const criteres = (requete: RequetePiste) => {
  const { champs, filtres } = requete.corps.recherche as {
    champs: { typeChamp: string; criteres: { valeur: string }[] }[];
    filtres: { facette: string; valeurs?: string[] }[];
  };
  return {
    champ: (nom: string) =>
      champs
        .find(({ typeChamp }) => typeChamp === nom)
        ?.criteres.map(({ valeur }) => valeur),
    filtre: (nom: string) =>
      filtres.find(({ facette }) => facette === nom)?.valeurs,
  };
};

const TEXTES = [
  {
    numero: "78-17",
    nature: "LOI",
    cid: LOI_78_17,
    legi: "LEGITEXT000006068624_01-10-2026",
    titre: INFORMATIQUE_ET_LIBERTES.titre,
    etat: "VIGUEUR",
    debut: "1978-01-07",
    publie: "1978-01-07",
  },
  {
    // Rendu ainsi par la recherche dans toutes les versions : « VIGUEUR », jusqu'à son abrogation.
    numero: "2005-1309",
    nature: "DECRET",
    cid: DECRET_2005_1309,
    legi: "LEGITEXT000006052581_28-03-2007",
    titre:
      "Décret n°2005-1309 du 20 octobre 2005 pris pour l'application de la loi n° 78-17 du 6 janvier 1978 relative à l'informatique, aux fichiers et aux libertés.",
    etat: "VIGUEUR",
    debut: "2005-10-22",
    fin: "2019-06-01",
    publie: "2005-10-22",
  },
];

const PUBLIES = [
  {
    numero: "78-17",
    nature: "LOI",
    cid: LOI_78_17,
    titre: INFORMATIQUE_ET_LIBERTES.titre,
    publie: "1978-01-07",
    hasLoda: true,
    articles: [],
  },
  {
    numero: "2016-131",
    nature: "ORDONNANCE",
    cid: ORDONNANCE_2016_131,
    titre:
      "Ordonnance n° 2016-131 du 10 février 2016 portant réforme du droit des contrats, du régime général et de la preuve des obligations",
    publie: "2016-02-11",
    hasLoda: true,
    articles: ["1", "2", "9", "10"],
  },
  {
    numero: null,
    nature: "ARRETE",
    cid: ARRETE_JO,
    titre: "Arrêté du 24 septembre 2026 fixant la liste des pièces à fournir",
    publie: "2026-11-11",
    hasLoda: false,
    articles: ["1"],
  },
];

const texteAbsent = () =>
  json(
    {
      timestamp: 1_794_507_827_401,
      error: 400,
      status: "Bad Request",
      message: "L'expression à valider est fausse.",
    },
    400,
  );

/** Les réponses ordinaires de l'API simulée. */
function repondre(requete: RequetePiste): Response {
  const { chemin, corps } = requete;
  if (chemin === "jeton")
    return json({
      access_token: "jeton-simule",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "openid",
    });
  if (chemin === "/list/code") {
    const page = Number(corps.pageNumber);
    const taille = Number(corps.pageSize);
    return json({
      executionTime: 3,
      totalResultNumber: CODES.length,
      results: CODES.slice((page - 1) * taille, page * taille).map((code) => ({
        id: code.cid,
        cid: code.cid,
        titre: code.titre,
        etat: code.fin ? "ABROGE" : "VIGUEUR",
        dateDebut: iso(code.debut),
        dateFin: iso(code.fin ?? "2999-01-01"),
      })),
    });
  }
  if (chemin === "/consult/getArticle") {
    for (const article of ARTICLES)
      for (const version of article.versions)
        if (version.id === corps.id)
          return json({
            executionTime: 1,
            article: articleRendu(article, version),
          });
    return json({ executionTime: 0, dereferenced: false, article: null });
  }
  if (chemin === "/consult/getArticleByCid") {
    const article = ARTICLES.find(({ cid }) => cid === corps.cid);
    return json({
      executionTime: 1,
      listArticle: article
        ? [...article.versions]
            .reverse()
            .map((version) => articleRendu(article, version))
        : [],
    });
  }
  if (chemin === "/consult/lawDecree") {
    if (corps.textId === LOI_78_17 || corps.textId === "LEGITEXT000006068624") {
      if (String(corps.date) < "1978-01-07") return texteAbsent();
      const article = ARTICLES.find(
        ({ parent, origine }) => parent.cid === LOI_78_17 && origine === "LEGI",
      );
      return json({
        id: "LEGITEXT000006068624_01-10-2026",
        cid: LOI_78_17,
        title: INFORMATIQUE_ET_LIBERTES.titre,
        jurisState: "Vigueur",
        jurisDate: "1978-01-07",
        dateDebutVersion: "2026-10-01",
        dateFinVersion: "2027-11-26",
        dateParution: ms("1978-01-07"),
        etat: null,
        nature: "LOI",
        articles: [],
        sections: [
          {
            title: "Titre Ier",
            articles: article?.versions.slice(-1).map((version) => ({
              id: version.id,
              cid: article.cid,
              num: article.num,
              etat: version.etat,
              dateDebut: ms(version.debut ?? ""),
              dateFin: SANS_FIN,
              content: version.texte,
            })),
            sections: [],
          },
        ],
      });
    }
    // Rendu ainsi aujourd'hui par la production : un décret abrogé, « Modifié » et sans fin.
    if (corps.textId === DECRET_2005_1309)
      return json({
        id: "LEGITEXT000006052580_01-06-2019",
        cid: DECRET_2005_1309,
        title: TEXTES[1]?.titre,
        jurisState: "Modifié",
        jurisDate: "2005-10-22",
        dateDebutVersion: "2019-06-01",
        dateFinVersion: "2999-01-01",
        nature: "DECRET",
        articles: [],
        sections: [],
      });
    return texteAbsent();
  }
  if (chemin === "/consult/jorf") {
    const texte = PUBLIES.find(({ cid }) => cid === corps.textCid);
    if (!texte) return texteAbsent();
    return json({
      id: `${texte.cid}_01-01-2999`,
      cid: texte.cid,
      title: texte.titre,
      jurisState: "Sans état juridique",
      dateDebutVersion: "2999-01-01",
      dateFinVersion: "2999-01-01",
      dateParution: ms(texte.publie),
      nature: texte.nature,
      hasLoda: texte.hasLoda,
      articles: texte.articles.map((num) => ({
        id: `JORFARTI0000320051${num.padStart(2, "0")}`,
        cid: `JORFARTI0000320051${num.padStart(2, "0")}`,
        num,
        etat: "VIGUEUR",
        dateDebut: SANS_FIN,
        dateFin: SANS_FIN,
        content: `<p>Article ${num} tel que publié.</p>`,
      })),
      sections: [],
    });
  }
  if (chemin === "/search") {
    const { champ, filtre } = criteres(requete);
    const fond = corps.fond;
    const numeros = champ("NUM_ARTICLE");
    if (fond === "CODE_ETAT") {
      const titre = filtre("TEXT_NOM_CODE")?.[0];
      const trouves = ARTICLES.filter(
        ({ parent, num }) =>
          parent.titre === titre && (numeros ?? []).includes(num),
      );
      const code = CODES.find((connu) => connu.titre === titre);
      return recherche(
        trouves.length === 0 || !code
          ? []
          : [
              {
                titles: [
                  {
                    id: "LEGISCTA000006136352",
                    cid: "LEGISCTA000006136352",
                    title: titre,
                    nature: null,
                  },
                  {
                    id: `${code.cid}_21-05-1998`,
                    cid: code.cid,
                    title: titre,
                    legalStatus: "VIGUEUR",
                    startDate: iso(code.debut),
                    endDate: iso("2999-01-01"),
                    nature: "CODE",
                  },
                ],
                nature: "CODE",
                sections: trouves.map((article) => ({
                  id: "LEGISCTA000006136352",
                  title: "Une section",
                  extracts: article.versions.map((version) =>
                    extrait(article, version),
                  ),
                })),
              },
            ],
      );
    }
    if (fond === "LODA_ETAT") {
      const texte = TEXTES.find(
        ({ numero, nature }) =>
          champ("NUM")?.includes(numero) &&
          filtre("TEXT_NATURE")?.includes(nature),
      );
      const articles = ARTICLES.filter(
        ({ parent, num, origine }) =>
          origine === "LEGI" &&
          parent.cid === texte?.cid &&
          numeros?.includes(num),
      );
      if (!texte || (numeros && articles.length === 0)) return recherche([]);
      return recherche([
        {
          titles: [
            {
              id: texte.legi,
              cid: texte.cid,
              title: texte.titre,
              legalStatus: texte.etat,
              startDate: iso(texte.debut),
              endDate: iso(texte.fin ?? "2999-01-01"),
              nature: texte.nature,
            },
          ],
          nature: texte.nature,
          num: texte.numero,
          etat: "VIGUEUR",
          datePublication: null,
          sections: articles.map((article) => ({
            id: "LEGISCTA000006095896",
            extracts: article.versions.map((version) =>
              extrait(article, version),
            ),
          })),
        },
      ]);
    }
    if (fond === "JORF" && champ("NUM"))
      return recherche(
        PUBLIES.filter(
          ({ numero, nature }) =>
            numero !== null &&
            champ("NUM")?.includes(numero) &&
            filtre("NATURE")?.includes(nature),
        ).map((texte) => ({
          titles: [
            {
              id: `${texte.cid}_01-01-2999`,
              cid: texte.cid,
              title: texte.titre,
              legalStatus: null,
              nature: null,
            },
          ],
          nature: texte.nature,
          num: texte.numero,
          datePublication: iso(texte.publie),
          sections: [],
        })),
      );
    // Une recherche par mots.
    const [article] = ARTICLES;
    const version = article?.versions.at(-1);
    if (fond === "CODE_DATE" && article && version)
      return recherche([
        {
          titles: [
            {
              id: `${CODE_CIVIL}_29-07-2026`,
              cid: CODE_CIVIL,
              title: "Code <mark>civil</mark>",
              nature: null,
            },
          ],
          nature: "code",
          sections: [{ extracts: [extrait(article, version)] }],
        },
      ]);
    return recherche([
      {
        titles: [
          {
            id: `${ARRETE_JO}_01-01-2999`,
            cid: ARRETE_JO,
            title:
              "Arrêté du 24 septembre 2026 fixant la liste des <mark>pièces</mark> à fournir",
            nature: null,
          },
        ],
        nature: "ARRETE",
        text: "[...]un extrait du texte[...]",
        sections: [],
      },
    ]);
  }
  throw new Error(`PISTE simulé : ${chemin} n'est pas une requête attendue.`);
}

/**
 * Remplace `fetch` par ce PISTE. `avant` peut répondre à la place, pour une panne ou une autre forme.
 * Rend les requêtes notées, et `rendre` pour remettre le vrai `fetch`.
 */
export function pisteSimule(avant: Repondre = () => undefined) {
  const requetes: RequetePiste[] = [];
  const vrai = globalThis.fetch;
  globalThis.fetch = (async (
    entree: string | URL | Request,
    init?: RequestInit,
  ) => {
    init?.signal?.throwIfAborted();
    const adresse = String(entree instanceof Request ? entree.url : entree);
    const brut = String(init?.body ?? "");
    const deJeton = adresse.endsWith("/api/oauth/token");
    const requete: RequetePiste = {
      adresse,
      chemin: deJeton ? "jeton" : (adresse.split("/lf-engine-app")[1] ?? ""),
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
      brut,
      corps: deJeton
        ? Object.fromEntries(new URLSearchParams(brut))
        : (JSON.parse(brut) as Record<string, unknown>),
    };
    requetes.push(requete);
    return avant(requete) ?? repondre(requete);
  }) as unknown as typeof fetch;
  return {
    requetes,
    /** Les requêtes à l'API, sans celle du jeton. */
    api: () => requetes.filter(({ chemin }) => chemin !== "jeton"),
    rendre: () => {
      globalThis.fetch = vrai;
    },
  };
}

/** L'environnement d'un déploiement qui a ouvert Légifrance. Les clés sont inventées. */
export const OUVERT = Object.freeze({
  PISTE_CLIENT_ID: "identifiant-invente",
  PISTE_CLIENT_SECRET: "secret-invente-a-ne-jamais-lire",
  OPENBOT_PUBLIC_SOURCES: "legifrance",
});

/** Pose ces variables, et rend de quoi remettre l'environnement comme il était. */
export function poserPiste(
  variables: Record<string, string | undefined> = OUVERT,
): () => void {
  const noms = [
    "PISTE_CLIENT_ID",
    "PISTE_CLIENT_SECRET",
    "PISTE_ENVIRONMENT",
    "OPENBOT_PUBLIC_SOURCES",
  ];
  const avant = noms.map((nom) => [nom, process.env[nom]] as const);
  for (const nom of noms) {
    const valeur = variables[nom];
    if (valeur === undefined) delete process.env[nom];
    else process.env[nom] = valeur;
  }
  return () => {
    for (const [nom, valeur] of avant)
      if (valeur === undefined) delete process.env[nom];
      else process.env[nom] = valeur;
  };
}

/** L'article 1382 du code civil, et sa version d'aujourd'hui. */
export function article1382() {
  const [article] = ARTICLES;
  const version = article?.versions.at(-1);
  if (!article || version?.id !== "LEGIARTI000032042379")
    throw new Error("article simulé absent");
  return { article, version };
}
