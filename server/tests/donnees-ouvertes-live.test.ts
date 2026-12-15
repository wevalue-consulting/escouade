// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1506, spec 29, « Terminé quand ») : l'application « Données ouvertes » contre les vrais
 * hôtes d'essai de data.gouv.fr (`demo.data.gouv.fr`, `tabular-api.preprod.data.gouv.fr`), par le
 * vrai `callTool`, sans `fetch` remplacé. C'est la parade au risque « L'API tabulaire, en bêta,
 * change » : `donnees-ouvertes.test.ts` tourne sur des réponses enregistrées, et ne dirait rien si
 * data.gouv.fr changeait la forme des siennes.
 *
 * LANCÉ À LA DEMANDE, JAMAIS DANS LA CI ORDINAIRE. Depuis `server/` :
 *
 *   OPENBOT_LIVE_DONNEES_OUVERTES=1 bun test tests/donnees-ouvertes-live.test.ts
 *
 * ou, depuis la racine, `bun run test:live-donnees-ouvertes`. Le nom de la variable commence par
 * `OPENBOT_LIVE_` : c'est ce qui ouvre la sortie réseau que `scripts/test-network-guard.ts` ferme pour
 * toute la suite. Sans elle, la partie réelle est sautée, et le parcours ne fait aucun appel (le
 * premier bloc ci-dessous le vérifie, `fetch` observé). Le test vise toujours les hôtes d'essai :
 * il pose lui-même `DONNEES_OUVERTES_ENVIRONNEMENT=demo` le temps du parcours.
 *
 * LE JEU EST CHOISI PAR UNE RECHERCHE, pas par un identifiant écrit ici : `demo.data.gouv.fr` n'a pas
 * les mêmes données que la production et peut être rechargé, un identifiant fixe y casserait sans
 * rien dire de l'application. Le parcours prend le premier jeu trouvé qui a un fichier interrogeable
 * comme un tableau de plus de 50 lignes, pour que la borne des 50 lignes se vérifie vraiment.
 *
 * CE QUI EST VÉRIFIÉ : la forme de ce que lit le modèle, jamais des valeurs qui changent. La ligne
 * « Source : » (titre, producteur, licence, date, lien sur `demo.data.gouv.fr`), la partie structurée
 * telle que la relit l'écran (`sourcesLuesDuResultat`, sur le résultat enveloppé par `vendorAnswer`),
 * le total de lignes, au plus 50 lignes rendues. Le second bloc montre que ces vérifications échouent
 * sur un résultat sans « Source : », sans partie structurée, ou qui rend plus de 50 lignes.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  ligneDesSourcesLues,
  type SourceLue,
  sourcesLuesDuResultat,
} from "@openbot/shared/sources-lues";
import {
  callTool,
  type FicheJeu,
  LIGNES_PAR_PAGE,
  oublierLesFiches,
  reference,
  sourceDuJeu,
} from "../src/plugins/donnees-ouvertes";
import { ENVIRONNEMENT_VARIABLE } from "../src/plugins/donnees-ouvertes-acces";
import type { McpCallResult } from "../src/plugins/mcp";
import { vendorAnswer } from "../src/plugins/tools";

/** La variable qui lance la partie réelle. */
const VARIABLE = "OPENBOT_LIVE_DONNEES_OUVERTES";
const DEMO = "https://demo.data.gouv.fr";
const RECHERCHE = "population";
const DUREE_MS = 120_000;

function essaiReelDemande(env: Record<string, string | undefined>): boolean {
  return Boolean(env[VARIABLE]?.trim());
}

// --- Les vérifications de forme -----------------------------------------------------------------

/** Un nombre écrit en français (« 1 468 », espaces insécables compris). */
function entier(texte: string): number {
  return Number(texte.replace(/[\s  ]/g, ""));
}

/** La ligne « Source : » d'un jeu ou d'un fichier, et ses morceaux. */
const SOURCE_JEU =
  /^Source : « (?<titre>.+?) »(?: \(fichier « (?<fichier>.+?) »\))?, (?<reste>.+), (?:mis à jour le (?<date>\d{1,2}(?:er)? \p{L}+ \d{4})|date de mise à jour non précisée) — (?<lien>https:\/\/demo\.data\.gouv\.fr\/datasets\/[^\s/]+)$/u;

/**
 * La référence d'un résultat qui rend un jeu (fiche, description ou lecture d'un tableau) : la ligne
 * « Source : », puis la partie structurée qui dit le même jeu. Rend la source lue par l'écran.
 */
function verifierReference(
  r: McpCallResult,
  attendu: { fichier: boolean },
): SourceLue {
  if (r.isError) throw new Error(`résultat en erreur : ${r.text}`);
  const lignes = r.text.split("\n");
  const ligneSource = lignes.find((l) => l.startsWith("Source : "));
  if (!ligneSource) throw new Error("pas de ligne « Source : »");
  const m = SOURCE_JEU.exec(ligneSource);
  if (!m?.groups)
    throw new Error(`ligne « Source : » d'une autre forme : ${ligneSource}`);
  const { titre, fichier, reste, date, lien } = m.groups;
  if (attendu.fichier !== Boolean(fichier))
    throw new Error(
      `la ligne « Source : » ${fichier ? "nomme" : "ne nomme pas"} le fichier : ${ligneSource}`,
    );

  const sources = sourcesLuesDuResultat(vendorAnswer(r));
  if (sources.length !== 1)
    throw new Error(
      `partie structurée absente ou illisible (${sources.length} source lue)`,
    );
  const [s] = sources as [SourceLue];
  if (!s.producteur || !s.licence)
    throw new Error("la partie structurée ne dit pas producteur et licence");
  const attenduDansSource = {
    lien,
    titre,
    reste: `${s.producteur}, ${s.licence}`,
    date,
    fichier,
  };
  const lu = {
    lien: s.lien,
    titre: s.titre,
    reste,
    date: s.date,
    fichier: s.fichier,
  };
  expect(lu).toEqual(attenduDansSource);
  expect(new URL(s.lien).origin).toBe(DEMO);
  return s;
}

/** La lecture d'un tableau : le total, au plus 50 lignes, autant de lignes que l'en-tête le dit. */
function verifierTableau(r: McpCallResult): { total: number; rendues: number } {
  const lignes = r.text.split("\n");
  const entete =
    /^(?<total>[\d\s  ]+) lignes? répondent aux filtres ; lignes (?<premier>[\d\s  ]+) à (?<dernier>[\d\s  ]+) ci-dessous/u.exec(
      lignes[0] ?? "",
    );
  if (!entete?.groups)
    throw new Error(`pas de total de lignes en tête : ${lignes[0]}`);
  const total = entier(entete.groups.total as string);
  const annoncees =
    entier(entete.groups.dernier as string) -
    entier(entete.groups.premier as string) +
    1;
  if (!lignes.some((l) => l.startsWith("Colonnes : ")))
    throw new Error("pas de ligne « Colonnes : »");
  const separateur = lignes.findIndex((l) => /^\| ---( \| ---)* \|$/.test(l));
  if (separateur < 1) throw new Error("pas de tableau en texte");
  let rendues = 0;
  for (const l of lignes.slice(separateur + 1)) {
    if (!l.startsWith("| ")) break;
    rendues++;
  }
  if (rendues > LIGNES_PAR_PAGE || annoncees > LIGNES_PAR_PAGE)
    throw new Error(
      `${rendues} lignes rendues, ${annoncees} annoncées : plus de ${LIGNES_PAR_PAGE}`,
    );
  if (rendues !== annoncees)
    throw new Error(`${rendues} lignes rendues, ${annoncees} annoncées`);
  if (rendues > total)
    throw new Error(`${rendues} lignes rendues pour ${total} au total`);
  return { total, rendues };
}

// --- Le parcours --------------------------------------------------------------------------------

type Parcours = {
  recherche: McpCallResult;
  jeu: McpCallResult;
  description: McpCallResult;
  lecture: McpCallResult;
  colonne: string;
  lignesDuFichier: number;
};

const appel = (outil: string, args: Record<string, unknown>) =>
  callTool({ url: "builtin://donnees-ouvertes" }, outil, args);

/**
 * Le parcours d'un collègue IA : une recherche libre, la fiche d'un jeu trouvé, la description d'un
 * de ses tableaux, puis une lecture filtrée et triée. Rien ne part si la variable n'est pas posée.
 */
async function parcours(
  env: Record<string, string | undefined>,
): Promise<Parcours | "non demandé"> {
  if (!essaiReelDemande(env)) return "non demandé";
  const avant = process.env[ENVIRONNEMENT_VARIABLE];
  process.env[ENVIRONNEMENT_VARIABLE] = "demo";
  oublierLesFiches();
  try {
    const recherche = await appel("search_datasets", {
      query: RECHERCHE,
      format: "csv",
    });
    if (recherche.isError) throw new Error(recherche.text);
    const ids = [
      ...recherche.text.matchAll(/; identifiant ([0-9a-f]{24}) ;/g),
    ].map((m) => m[1] as string);
    if (ids.length === 0)
      throw new Error(`la recherche « ${RECHERCHE} » ne rend aucun jeu`);
    for (const id of ids) {
      const jeu = await appel("get_dataset", { dataset: id });
      if (jeu.isError) continue;
      const rids = [
        ...jeu.text.matchAll(
          /: rid ([0-9a-f-]{36}) ;.*s'interroge comme un tableau \(query_table\)$/gm,
        ),
      ].map((m) => m[1] as string);
      for (const rid of rids) {
        const description = await appel("describe_table", { resource: rid });
        if (description.isError) continue;
        const tete =
          /^(?<n>[\d\s  ]+) lignes ; \d+ colonnes?, dans l'ordre :/u.exec(
            description.text,
          );
        const colonne = /^- (?<nom>.+?) \([^()]*\)(?: ;|$)/mu.exec(
          description.text,
        )?.groups?.nom;
        if (!tete?.groups || !colonne) continue;
        const lignesDuFichier = entier(tete.groups.n as string);
        if (lignesDuFichier <= LIGNES_PAR_PAGE) continue;
        const lecture = await appel("query_table", {
          resource: rid,
          filters: [{ column: colonne, op: "isnotnull" }],
          sort: { column: colonne, direction: "desc" },
        });
        return {
          recherche,
          jeu,
          description,
          lecture,
          colonne,
          lignesDuFichier,
        };
      }
    }
    throw new Error(
      `aucun jeu trouvé par « ${RECHERCHE} » n'a de tableau de plus de ${LIGNES_PAR_PAGE} lignes sur demo.data.gouv.fr`,
    );
  } finally {
    if (avant === undefined) delete process.env[ENVIRONNEMENT_VARIABLE];
    else process.env[ENVIRONNEMENT_VARIABLE] = avant;
  }
}

// --- Sans la variable ---------------------------------------------------------------------------

describe("sans la variable", () => {
  const vraiFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = vraiFetch;
  });

  test("le parcours ne fait aucun appel réseau", async () => {
    const appels: string[] = [];
    globalThis.fetch = (async (entree: string | URL | Request) => {
      appels.push(entree instanceof Request ? entree.url : String(entree));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const env = { ...process.env };
    delete env[VARIABLE];
    expect(await parcours(env)).toBe("non demandé");
    expect(await parcours({ [ENVIRONNEMENT_VARIABLE]: "demo" })).toBe(
      "non demandé",
    );
    expect(await parcours({ [VARIABLE]: "  " })).toBe("non demandé");
    expect(appels).toEqual([]);
  });
});

// --- Les vérifications échouent quand il faut ---------------------------------------------------

describe("les vérifications de forme", () => {
  const jeu: FicheJeu = {
    id: "0123456789abcdef01234567",
    titre: "Population des communes",
    producteur: "Insee",
    licence: "Licence Ouverte 2.0",
    miseAJour: "3 décembre 2026",
    lien: `${DEMO}/datasets/population-des-communes`,
  };
  const fichier = { titre: "communes.csv", miseAJour: "2 décembre 2026" };

  function lecture(n: number, total = 120): McpCallResult {
    const corps = [
      `${total} lignes répondent aux filtres ; lignes 1 à ${n} ci-dessous (page suivante : page=2).`,
      "Colonnes : commune, population",
      "",
      "| commune | population |",
      "| --- | --- |",
      ...Array.from({ length: n }, (_, i) => `| C${i} | ${i} |`),
    ];
    return {
      text: [
        ...corps,
        "",
        reference(jeu, fichier),
        ligneDesSourcesLues([sourceDuJeu(jeu, fichier)]),
      ].join("\n"),
      isError: false,
      truncated: false,
    };
  }

  test("un résultat bien formé passe", () => {
    const r = lecture(LIGNES_PAR_PAGE);
    expect(verifierReference(r, { fichier: true }).fichier).toBe(
      "communes.csv",
    );
    expect(verifierTableau(r)).toEqual({ total: 120, rendues: 50 });
  });

  test("sans ligne « Source : », il échoue", () => {
    const r = lecture(10);
    r.text = r.text
      .split("\n")
      .filter((l) => !l.startsWith("Source : "))
      .join("\n");
    expect(() => verifierReference(r, { fichier: true })).toThrow(
      "pas de ligne « Source : »",
    );
  });

  test("une ligne « Source : » sans lien sur demo.data.gouv.fr échoue", () => {
    const r = lecture(10);
    r.text = r.text.replace(DEMO, "https://www.data.gouv.fr");
    expect(() => verifierReference(r, { fichier: true })).toThrow(
      "d'une autre forme",
    );
  });

  test("sans partie structurée, il échoue", () => {
    const r = lecture(10);
    r.text = r.text
      .split("\n")
      .filter((l) => !l.startsWith("Partie structurée"))
      .join("\n");
    expect(() => verifierReference(r, { fichier: true })).toThrow(
      "partie structurée absente",
    );
  });

  test("une partie structurée qui ne dit pas le même jeu échoue", () => {
    const r = lecture(10);
    r.text = r.text.replace(`"titre":"${jeu.titre}"`, `"titre":"Un autre jeu"`);
    expect(() => verifierReference(r, { fichier: true })).toThrow();
  });

  test("plus de 50 lignes rendues, il échoue", () => {
    expect(() => verifierTableau(lecture(LIGNES_PAR_PAGE + 1))).toThrow(
      `plus de ${LIGNES_PAR_PAGE}`,
    );
  });

  test("sans total en tête, il échoue", () => {
    const r = lecture(10);
    r.text = r.text.split("\n").slice(1).join("\n");
    expect(() => verifierTableau(r)).toThrow("pas de total de lignes");
  });
});

// --- Avec la variable : demo.data.gouv.fr -------------------------------------------------------

describe.skipIf(!essaiReelDemande(process.env))(
  "contre demo.data.gouv.fr",
  () => {
    let p: Parcours;

    beforeAll(async () => {
      const fait = await parcours(process.env);
      if (fait === "non demandé") throw new Error("parcours non lancé");
      p = fait;
    }, DUREE_MS);

    test("une recherche libre rend des jeux, cités sur demo.data.gouv.fr", () => {
      const r = p.recherche;
      expect(r.isError).toBe(false);
      const tete =
        /^(?<n>[\d\s  ]+) jeux? trouvés? .* ; page 1, (?<montres>\d+) ci-dessous\./u.exec(
          r.text,
        );
      expect(tete?.groups).toBeDefined();
      const montres = Number(tete?.groups?.montres);
      expect(montres).toBeGreaterThan(0);
      expect(montres).toBeLessThanOrEqual(10);
      expect(r.text.split("\n")).toContain(
        `Source : catalogue de data.gouv.fr, ${DEMO}`,
      );
      const sources = sourcesLuesDuResultat(vendorAnswer(r));
      expect(sources.length).toBe(montres);
      for (const s of sources) {
        expect(new URL(s.lien).origin).toBe(DEMO);
        expect(s.titre.length).toBeGreaterThan(0);
        expect(s.producteur).toBeTruthy();
        expect(s.licence).toBeTruthy();
      }
    });

    test("la fiche du jeu trouvé porte sa référence", () => {
      const s = verifierReference(p.jeu, { fichier: false });
      expect(p.jeu.text).toContain(`« ${s.titre} »`);
      expect(p.jeu.text).toMatch(
        /^Fichiers : .* au total ; page 1, \d+ ci-dessous\.$/m,
      );
    });

    test("la description du tableau dit ses lignes, ses colonnes et sa référence", () => {
      expect(p.lignesDuFichier).toBeGreaterThan(LIGNES_PAR_PAGE);
      expect(p.description.text).toContain(`- ${p.colonne} (`);
      verifierReference(p.description, { fichier: true });
    });

    test("une lecture filtrée et triée rend le total et au plus 50 lignes", () => {
      expect(p.lecture.isError).toBe(false);
      const { total, rendues } = verifierTableau(p.lecture);
      expect(total).toBeGreaterThan(0);
      expect(rendues).toBeGreaterThan(0);
      expect(rendues).toBeLessThanOrEqual(LIGNES_PAR_PAGE);
      expect(p.lecture.text).toContain(`Colonnes : `);
      expect(p.lecture.text).toContain(p.colonne);
      verifierReference(p.lecture, { fichier: true });
    });
  },
);
