// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#884) : le serveur MCP Judilibre contre un faux PISTE, sans réseau.
 *
 * Le faux PISTE est un `fetch` qui note chaque requête et répond selon l'adresse. Les cas de bout en
 * bout passent par le gestionnaire HTTP et le vrai client MCP du SDK, comme Escouade.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  ADRESSES,
  ErreurConfiguration,
  lireConfiguration,
} from "../src/config";
import {
  CASSATION_SEULE,
  DEFINITIONS,
  DEPUIS,
  finDeTranche,
  lireDecision,
  listerValeurs,
  PAR_PAGE_MAX,
  rechercherDecisions,
  TAILLE_TRANCHE,
  viderCache,
} from "../src/outils";
import { ClientPiste, DELAI_MS, ErreurJudilibre } from "../src/piste";
import { gestionnaire } from "../src/serveur";

const ID = "piste-id-a-ne-jamais-montrer";
const SECRET = "piste-secret-a-ne-jamais-montrer";
const CLE = "cle-escouade-0123456789abcdef0123456789abcdef";
const JETON_1 = "jeton-numero-un";
const JETON_2 = "jeton-numero-deux";
const SECRETS = [ID, SECRET, CLE, JETON_1, JETON_2];

type Appel = { url: URL; init: RequestInit };
type Repondeur = (
  url: URL,
  init: RequestInit,
  appels: Appel[],
) => Response | Promise<Response>;

const json = (corps: unknown, status = 200) =>
  new Response(JSON.stringify(corps), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** Un faux PISTE : jeton, puis l'API par le répondeur donné. */
function fauxPiste(api: Repondeur, jeton?: Repondeur) {
  const appels: Appel[] = [];
  let jetons = 0;
  const fetchFaux = (async (
    entree: string | URL | Request,
    init: RequestInit = {},
  ) => {
    const url = new URL(
      String(entree instanceof Request ? entree.url : entree),
    );
    appels.push({ url, init });
    if (url.pathname === "/api/oauth/token") {
      if (jeton) return jeton(url, init, appels);
      jetons += 1;
      return json({
        access_token: jetons === 1 ? JETON_1 : JETON_2,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    return api(url, init, appels);
  }) as typeof fetch;
  return { fetch: fetchFaux, appels };
}

const configuration = (identifiants = true) => ({
  adresses: ADRESSES["bac-a-sable"],
  identifiants: identifiants ? { id: ID, secret: SECRET } : null,
});

function client(
  faux: { fetch: typeof fetch },
  options: {
    identifiants?: boolean;
    maintenant?: () => number;
    journal?: string[];
  } = {},
) {
  return new ClientPiste({
    configuration: configuration(options.identifiants ?? true),
    fetch: faux.fetch,
    maintenant: options.maintenant,
    journal: (ligne) => options.journal?.push(ligne),
  });
}

const RESULTAT = {
  score: 0.68,
  highlights: {
    motivations: [
      "le salarié soumis à une convention de <em>forfait en jours</em> doit bénéficier d'un suivi",
    ],
  },
  id: "5fca7d162a251e6bf9c78514",
  jurisdiction: "Cour de cassation",
  chamber: "Chambre sociale",
  number: "23-12.345",
  numbers: ["23-12.345"],
  ecli: "ECLI:FR:CCASS:2025:SO00123",
  publication: ["Publié au Bulletin"],
  decision_date: "2025-03-01",
  type: "Arrêt",
  solution: "Cassation",
  summary: "Sommaire de la décision.",
};

const AUTRE_RESULTAT = {
  id: "6123abc",
  jurisdiction: "Cour d'appel",
  location: "Cour d'appel de Paris",
  chamber: "Pôle 6 - Chambre 5",
  number: "21/01234",
  publication: [],
  decision_date: "2025-06-12",
  solution: "Infirmation",
  summary: "Un sommaire.",
};

const texteDe = (resultat: { content: { text: string }[] }) =>
  resultat.content.map((part) => part.text).join("\n");

beforeEach(() => viderCache());

describe("configuration", () => {
  test("le bac à sable par défaut, et ses deux hôtes", () => {
    const lue = lireConfiguration({ JUDILIBRE_MCP_CLE: CLE });
    expect(lue.environnement).toBe("bac-a-sable");
    expect(lue.adresses).toEqual({
      jeton: "https://sandbox-oauth.piste.gouv.fr/api/oauth/token",
      api: "https://sandbox-api.piste.gouv.fr/cassation/judilibre/v1.0",
    });
    expect(lue.identifiants).toBeNull();
  });

  test("la production a ses deux hôtes", () => {
    const lue = lireConfiguration({
      JUDILIBRE_MCP_CLE: CLE,
      JUDILIBRE_ENVIRONNEMENT: "production",
      PISTE_CLIENT_ID: ID,
      PISTE_CLIENT_SECRET: SECRET,
    });
    expect(lue.adresses).toEqual({
      jeton: "https://oauth.piste.gouv.fr/api/oauth/token",
      api: "https://api.piste.gouv.fr/cassation/judilibre/v1.0",
    });
    expect(lue.identifiants).toEqual({ id: ID, secret: SECRET });
  });

  test("une clé absente ou courte, ou un environnement inconnu, arrêtent le démarrage sans citer de valeur", () => {
    expect(() => lireConfiguration({})).toThrow(ErreurConfiguration);
    expect(() => lireConfiguration({ JUDILIBRE_MCP_CLE: "courte" })).toThrow(
      /32 caractères/,
    );
    try {
      lireConfiguration({
        JUDILIBRE_MCP_CLE: CLE,
        JUDILIBRE_ENVIRONNEMENT: "https://ailleurs.example",
      });
      throw new Error("attendu");
    } catch (e) {
      expect(e).toBeInstanceOf(ErreurConfiguration);
      expect((e as Error).message).not.toContain("ailleurs");
    }
  });

  test("un identifiant sans secret compte comme absent", () => {
    expect(
      lireConfiguration({ JUDILIBRE_MCP_CLE: CLE, PISTE_CLIENT_ID: ID })
        .identifiants,
    ).toBeNull();
  });
});

describe("jeton", () => {
  test("obtenu par client credentials, puis gardé en cache", async () => {
    const faux = fauxPiste(() => json({ total: 0, results: [] }));
    const piste = client(faux);
    await piste.lire("/search", new URLSearchParams({ query: "a" }));
    await piste.lire("/search", new URLSearchParams({ query: "b" }));
    const demandes = faux.appels.filter(
      (a) => a.url.pathname === "/api/oauth/token",
    );
    expect(demandes).toHaveLength(1);
    const corps = new URLSearchParams(String(demandes[0]?.init.body));
    expect(corps.get("grant_type")).toBe("client_credentials");
    expect(corps.get("client_id")).toBe(ID);
    expect(corps.get("client_secret")).toBe(SECRET);
    expect(corps.get("scope")).toBe("openid");
    expect(demandes[0]?.init.method).toBe("POST");
    const api = faux.appels.filter((a) => a.url.pathname.endsWith("/search"));
    for (const appel of api) {
      expect(new Headers(appel.init.headers).get("authorization")).toBe(
        `Bearer ${JETON_1}`,
      );
      // Les identifiants ne vont jamais vers l'API.
      expect(appel.url.toString()).not.toContain(SECRET);
    }
  });

  test("renouvelé à son expiration", async () => {
    let maintenant = 0;
    const faux = fauxPiste(() => json({ total: 0, results: [] }));
    const piste = client(faux, { maintenant: () => maintenant });
    await piste.lire("/search", new URLSearchParams({ query: "a" }));
    maintenant = 3_600_000;
    await piste.lire("/search", new URLSearchParams({ query: "a" }));
    expect(
      faux.appels.filter((a) => a.url.pathname === "/api/oauth/token"),
    ).toHaveLength(2);
  });

  test("renouvelé une fois sur un 401, et la requête repart avec le nouveau", async () => {
    const faux = fauxPiste((_url, init) =>
      new Headers(init.headers).get("authorization") === `Bearer ${JETON_1}`
        ? new Response("expiré", { status: 401 })
        : json({ total: 0, results: [] }),
    );
    const piste = client(faux);
    await piste.lire("/search", new URLSearchParams({ query: "a" }));
    expect(faux.appels.map((a) => a.url.pathname)).toEqual([
      "/api/oauth/token",
      "/cassation/judilibre/v1.0/search",
      "/api/oauth/token",
      "/cassation/judilibre/v1.0/search",
    ]);
  });

  test("un 401 encore après le renouvellement est une erreur claire, sans troisième essai", async () => {
    const faux = fauxPiste(() => new Response("non", { status: 401 }));
    const resultat = await rechercherDecisions(client(faux), {
      texte: "forfait jours",
    });
    expect(resultat.isError).toBe(true);
    expect(texteDe(resultat)).toContain("souscrit à l'API Judilibre");
    expect(
      faux.appels.filter((a) => a.url.pathname.endsWith("/search")),
    ).toHaveLength(2);
  });

  test("des identifiants refusés au point de jeton : le corps de PISTE n'est pas repris", async () => {
    const faux = fauxPiste(
      () => json({}),
      () => json({ error: "invalid_client", client_id: ID }, 401),
    );
    const resultat = await rechercherDecisions(client(faux), { texte: "x" });
    expect(resultat.isError).toBe(true);
    expect(texteDe(resultat)).toContain("PISTE refuse les identifiants");
    expect(texteDe(resultat)).not.toContain(ID);
  });

  test("sans identifiants, aucune requête ne part et le modèle sait pourquoi", async () => {
    const faux = fauxPiste(() => json({}));
    const resultat = await rechercherDecisions(
      client(faux, { identifiants: false }),
      { texte: "x" },
    );
    expect(resultat.isError).toBe(true);
    expect(texteDe(resultat)).toContain(
      "PISTE_CLIENT_ID et PISTE_CLIENT_SECRET",
    );
    expect(faux.appels).toHaveLength(0);
  });
});

describe("rechercher_decisions", () => {
  test("transcrit le texte et les filtres vers Judilibre", async () => {
    let recue: URLSearchParams | null = null;
    const faux = fauxPiste((url) => {
      recue = url.searchParams;
      return json({ total: 0, results: [] });
    });
    await rechercherDecisions(client(faux), {
      texte: "forfait jours",
      operateur: "et",
      juridiction: ["cc"],
      chambre: ["soc"],
      formation: "fs",
      type: ["arret"],
      publication: ["b", "r"],
      solution: ["cassation"],
      matiere: ["contrat-de-travail"],
      date_debut: "2025-01-01",
      date_fin: "2025-12-31",
      tri: "date",
      page: 3,
      par_page: 5,
    });
    const p = recue as unknown as URLSearchParams;
    expect(p.get("query")).toBe("forfait jours");
    expect(p.get("operator")).toBe("and");
    expect(p.getAll("jurisdiction")).toEqual(["cc"]);
    expect(p.getAll("chamber")).toEqual(["soc"]);
    expect(p.getAll("formation")).toEqual(["fs"]);
    expect(p.getAll("type")).toEqual(["arret"]);
    expect(p.getAll("publication")).toEqual(["b", "r"]);
    expect(p.getAll("solution")).toEqual(["cassation"]);
    expect(p.getAll("theme")).toEqual(["contrat-de-travail"]);
    expect(p.get("date_start")).toBe("2025-01-01");
    expect(p.get("date_end")).toBe("2025-12-31");
    expect(p.get("sort")).toBe("date");
    expect(p.get("order")).toBe("desc");
    expect(p.get("page")).toBe("2");
    expect(p.get("page_size")).toBe("5");
    expect(p.get("resolve_references")).toBe("true");
  });

  test("rend chaque champ demandé, avec la source et le lien officiel", async () => {
    const faux = fauxPiste(() =>
      json({
        total: 2,
        results: [RESULTAT, AUTRE_RESULTAT],
        next_page: "page=1",
        relaxed: false,
      }),
    );
    const sortie = texteDe(
      await rechercherDecisions(client(faux), { texte: "forfait jours" }),
    );
    expect(sortie).toContain("Judilibre : 2 décisions trouvées, page 1.");
    expect(sortie).toContain("pseudonymisées");
    expect(sortie).toContain("Licence Ouverte 2.0");
    expect(sortie).toContain("Citez chaque décision");
    expect(sortie).toContain(
      "1. Cour de cassation, Chambre sociale, 1er mars 2025, pourvoi n° 23-12.345",
    );
    expect(sortie).toContain("Identifiant : 5fca7d162a251e6bf9c78514");
    expect(sortie).toContain("Solution : Cassation");
    expect(sortie).toContain("Publication : Publié au Bulletin");
    expect(sortie).toContain("ECLI : ECLI:FR:CCASS:2025:SO00123");
    expect(sortie).toContain(
      "Lien officiel : https://www.courdecassation.fr/decision/5fca7d162a251e6bf9c78514",
    );
    expect(sortie).toContain(
      "Extrait : « le salarié soumis à une convention de forfait en jours",
    );
    expect(sortie).not.toContain("<em>");
    expect(sortie).toContain(
      "2. Cour d'appel de Paris, Pôle 6 - Chambre 5, 12 juin 2025, RG n° 21/01234",
    );
    expect(sortie).toContain("Publication : non publiée");
    expect(sortie).toContain("Extrait : « Un sommaire. »");
    expect(sortie).toContain("page 2");
  });

  test("jamais plus de 10 résultats, même si on en demande ou en reçoit plus", async () => {
    const beaucoup = Array.from({ length: 25 }, (_, i) => ({
      ...RESULTAT,
      id: `id${i}`,
    }));
    let taille: string | null = null;
    const faux = fauxPiste((url) => {
      taille = url.searchParams.get("page_size");
      return json({ total: 25, results: beaucoup });
    });
    const piste = client(faux);
    const refus = await rechercherDecisions(piste, {
      texte: "x",
      par_page: 50,
    });
    expect(refus.isError).toBe(true);
    expect(faux.appels).toHaveLength(0);
    const sortie = texteDe(await rechercherDecisions(piste, { texte: "x" }));
    expect(taille as unknown as string).toBe(String(PAR_PAGE_MAX));
    expect(sortie).toContain("10. ");
    expect(sortie).not.toContain("11. ");
    expect(sortie).not.toContain("id10");
  });

  test("aucun résultat : le dire, sans rien citer de mémoire", async () => {
    const faux = fauxPiste(() => json({ total: 0, results: [] }));
    const sortie = texteDe(
      await rechercherDecisions(client(faux), { texte: "x" }),
    );
    expect(sortie).toContain("Judilibre ne trouve aucune décision");
    expect(sortie).toContain("ne citez aucune décision de mémoire");
  });

  // Escouade (#1788) : sans juridiction, Judilibre s'en tient à la Cour de cassation. « Aucune
  // décision » ne vaut alors pas pour les cours d'appel ni les tribunaux.
  test("sans juridiction, le résultat dit que seule la Cour de cassation a été cherchée ; avec, non", async () => {
    for (const results of [[], [RESULTAT]]) {
      const faux = fauxPiste(() => json({ total: results.length, results }));
      const chercher = async (args: Record<string, unknown>) =>
        texteDe(
          await rechercherDecisions(client(faux), { texte: "x", ...args }),
        );
      expect(await chercher({})).toContain(CASSATION_SEULE);
      expect(await chercher({ juridiction: [] })).toContain(CASSATION_SEULE);
      expect(await chercher({ juridiction: ["ca"] })).not.toContain(
        CASSATION_SEULE,
      );
      expect(
        faux.appels.at(-1)?.url.searchParams.getAll("jurisdiction"),
      ).toEqual(["ca"]);
    }
  });

  test("des arguments mal formés sont refusés avant tout appel", async () => {
    const faux = fauxPiste(() => json({}));
    const piste = client(faux);
    for (const args of [
      {},
      { texte: "  " },
      { texte: "x", chambre: ["soc&x=1"] },
      { texte: "x", date_debut: "01/02/2025" },
      { texte: "x", page: 0 },
      { texte: "x", page: 101 },
      { texte: "x", operateur: "presque" },
      { texte: "x", tri: "hasard" },
    ]) {
      expect((await rechercherDecisions(piste, args)).isError).toBe(true);
    }
    expect(faux.appels).toHaveLength(0);
  });

  test("un 400 de Judilibre dit ses motifs de validation", async () => {
    const faux = fauxPiste(() =>
      json(
        {
          route: "GET /search",
          errors: [
            { msg: "Value is not valid", param: "chamber", value: "zz" },
          ],
        },
        400,
      ),
    );
    const resultat = await rechercherDecisions(client(faux), {
      texte: "x",
      chambre: ["zz"],
    });
    expect(resultat.isError).toBe(true);
    expect(texteDe(resultat)).toContain("chamber : Value is not valid");
    expect(texteDe(resultat)).toContain("lister_valeurs");
  });
});

describe("lire_decision", () => {
  const long = Array.from(
    { length: 4000 },
    (_, i) => `Ligne ${i} de la décision.`,
  ).join("\r\n");
  const decision = {
    ...RESULTAT,
    formation: "Formation de section",
    themes: ["Contrat de travail", "Durée du travail"],
    text: long,
  };
  const texteNormalise = long.replace(/\r\n/g, "\n");

  test("la première tranche donne les métadonnées, l'ECLI, le lien, et où reprendre", async () => {
    const faux = fauxPiste((url) => {
      expect(url.searchParams.get("id")).toBe(RESULTAT.id);
      return json(decision);
    });
    const sortie = texteDe(
      await lireDecision(client(faux), { identifiant: RESULTAT.id }),
    );
    expect(sortie).toContain(
      "Décision Judilibre : Cour de cassation, Chambre sociale, 1er mars 2025, pourvoi n° 23-12.345",
    );
    expect(sortie).toContain("ECLI : ECLI:FR:CCASS:2025:SO00123");
    expect(sortie).toContain(
      `Lien officiel : https://www.courdecassation.fr/decision/${RESULTAT.id}`,
    );
    // Escouade (#1788) : ce que l'outil ignore est dit à côté du lien, là où la citation se recopie.
    expect(sortie).toContain(`decision/${RESULTAT.id}\n${DEPUIS}\n`);
    expect(sortie).toContain("Formation : Formation de section");
    expect(sortie).toContain(
      "Matières : Contrat de travail ; Durée du travail",
    );
    expect(sortie).toContain("pseudonymisées");
    const fin = finDeTranche(texteNormalise, 0);
    expect(fin).toBeLessThanOrEqual(TAILLE_TRANCHE);
    expect(fin).toBeGreaterThan(TAILLE_TRANCHE * 0.8);
    expect(sortie).toContain(
      `caractères 0 à ${fin} sur ${texteNormalise.length}`,
    );
    expect(sortie).toContain(`debut ${fin}.`);
    expect(sortie).toContain(texteNormalise.slice(0, fin));
    // Toute la sortie tient sous la coupure d'Escouade (MAX_RESULT_CHARS, 20 000).
    expect(sortie.length).toBeLessThan(20_000);
  });

  test("les tranches se suivent sans trou ni doublon, et la dernière le dit", async () => {
    const faux = fauxPiste(() => json(decision));
    const piste = client(faux);
    let debut = 0;
    let relu = "";
    for (let tour = 0; tour < 10; tour++) {
      const sortie = texteDe(
        await lireDecision(piste, { identifiant: RESULTAT.id, debut }),
      );
      const entete = /caractères (\d+) à (\d+) sur/.exec(sortie);
      const [a, b] = [Number(entete?.[1]), Number(entete?.[2])];
      expect(a).toBe(debut);
      expect(sortie.includes(DEPUIS)).toBe(debut === 0);
      relu += texteNormalise.slice(a, b);
      expect(sortie).toContain(texteNormalise.slice(a, b));
      if (sortie.includes("Fin du texte de la décision.")) break;
      debut = b;
    }
    expect(relu).toBe(texteNormalise);
    // La décision n'est demandée qu'une fois : les tranches suivantes viennent du cache.
    expect(
      faux.appels.filter((a) => a.url.pathname.endsWith("/decision")),
    ).toHaveLength(1);
  });

  test("un début au-delà du texte est refusé", async () => {
    const faux = fauxPiste(() => json(decision));
    const resultat = await lireDecision(client(faux), {
      identifiant: RESULTAT.id,
      debut: 10_000_000,
    });
    expect(resultat.isError).toBe(true);
  });

  test("une décision introuvable", async () => {
    const faux = fauxPiste(() => json({ message: "Not found" }, 404));
    const resultat = await lireDecision(client(faux), {
      identifiant: "inconnue",
    });
    expect(resultat.isError).toBe(true);
    expect(texteDe(resultat)).toContain(
      "Judilibre ne connaît pas cette décision",
    );
  });

  test("un identifiant mal formé est refusé sans appel", async () => {
    const faux = fauxPiste(() => json(decision));
    for (const identifiant of ["../export", "a?b=c", "", "x".repeat(65)]) {
      expect((await lireDecision(client(faux), { identifiant })).isError).toBe(
        true,
      );
    }
    expect(faux.appels).toHaveLength(0);
  });
});

describe("lister_valeurs", () => {
  test("rend les clés et leurs intitulés, dans le contexte d'une juridiction", async () => {
    let recue: URLSearchParams | null = null;
    const faux = fauxPiste((url) => {
      recue = url.searchParams;
      return json({
        id: "chamber",
        result: { soc: "Chambre sociale", civ1: "Première chambre civile" },
      });
    });
    const sortie = texteDe(
      await listerValeurs(client(faux), { filtre: "chambre" }),
    );
    const p = recue as unknown as URLSearchParams;
    expect(p.get("id")).toBe("chamber");
    expect(p.get("context_value")).toBe("cc");
    expect(sortie).toContain("soc : Chambre sociale");
    expect(sortie).toContain("civ1 : Première chambre civile");
  });

  test("un filtre inconnu est refusé", async () => {
    const faux = fauxPiste(() => json({}));
    expect(
      (await listerValeurs(client(faux), { filtre: "export" })).isError,
    ).toBe(true);
    expect(faux.appels).toHaveLength(0);
  });
});

describe("erreurs de PISTE", () => {
  test("429 : le quota, dit au modèle", async () => {
    const faux = fauxPiste(() => new Response("trop", { status: 429 }));
    const resultat = await rechercherDecisions(client(faux), { texte: "x" });
    expect(resultat.isError).toBe(true);
    expect(texteDe(resultat)).toContain(
      "quota de requêtes de Judilibre est atteint",
    );
  });

  test.each([500, 502, 503, 423])(
    "%d : service indisponible",
    async (status) => {
      const faux = fauxPiste(() => new Response("panne", { status }));
      const resultat = await lireDecision(client(faux), { identifiant: "abc" });
      expect(resultat.isError).toBe(true);
      expect(texteDe(resultat)).toContain("Judilibre est indisponible");
      expect(texteDe(resultat)).not.toContain("panne");
    },
  );

  test("une erreur réseau : indisponible, sans reprendre son message", async () => {
    const faux = fauxPiste(() => {
      throw new Error(`connexion perdue vers https://x/?secret=${SECRET}`);
    });
    const resultat = await rechercherDecisions(client(faux), { texte: "x" });
    expect(texteDe(resultat)).toContain("Judilibre est indisponible");
    expect(texteDe(resultat)).not.toContain(SECRET);
  });

  test("une redirection n'est pas suivie", async () => {
    const faux = fauxPiste(
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://ailleurs.example/" },
        }),
    );
    const resultat = await rechercherDecisions(client(faux), { texte: "x" });
    expect(resultat.isError).toBe(true);
    expect(faux.appels.some((a) => a.url.host === "ailleurs.example")).toBe(
      false,
    );
    expect(
      faux.appels.find((a) => a.url.pathname.endsWith("/search"))?.init
        .redirect,
    ).toBe("manual");
  });
});

describe("sortie réseau", () => {
  test("seuls les deux hôtes de l'environnement choisi sont appelés", async () => {
    const faux = fauxPiste(() => json({ total: 0, results: [] }));
    const piste = client(faux);
    await rechercherDecisions(piste, { texte: "x" });
    await lireDecision(piste, { identifiant: "abc" });
    await listerValeurs(piste, { filtre: "type" });
    const hotes = new Set(faux.appels.map((a) => a.url.host));
    expect([...hotes].sort()).toEqual([
      "sandbox-api.piste.gouv.fr",
      "sandbox-oauth.piste.gouv.fr",
    ]);
    for (const appel of faux.appels) expect(appel.url.protocol).toBe("https:");
  });

  test.each([
    "https://ailleurs.example/cassation/judilibre/v1.0/search",
    "https://api.piste.gouv.fr/cassation/judilibre/v1.0/search",
    "http://sandbox-api.piste.gouv.fr/cassation/judilibre/v1.0/search",
    "https://sandbox-api.piste.gouv.fr.ailleurs.example/x",
    "https://169.254.169.254/latest/meta-data/",
    "pas une adresse",
  ])("refuse %s", async (adresse) => {
    const faux = fauxPiste(() => json({}));
    const piste = client(faux);
    await expect(
      piste.sortir(adresse, { method: "GET" }),
    ).rejects.toBeInstanceOf(ErreurJudilibre);
    expect(faux.appels).toHaveLength(0);
  });
});

describe("serveur MCP", () => {
  function monter(api: Repondeur, journal: string[] = []) {
    const faux = fauxPiste(api);
    const piste = client(faux, { journal });
    const traiter = gestionnaire({
      piste,
      cleAcces: CLE,
      journal: (l) => journal.push(l),
    });
    const fetchServeur = (async (
      entree: string | URL | Request,
      init?: RequestInit,
    ) => traiter(new Request(entree as string | URL, init))) as typeof fetch;
    return { faux, traiter, fetchServeur, journal };
  }

  async function connecter(fetchServeur: typeof fetch, cle = CLE) {
    const transport = new StreamableHTTPClientTransport(
      new URL("http://judilibre.test/mcp"),
      {
        fetch: fetchServeur,
        requestInit: { headers: { Authorization: `Bearer ${cle}` } },
      },
    );
    const mcp = new Client({ name: "essai", version: "1" });
    await mcp.connect(transport);
    return mcp;
  }

  test("liste trois outils, tous marqués en lecture seule", async () => {
    const { fetchServeur } = monter(() => json({}));
    const mcp = await connecter(fetchServeur);
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "lire_decision",
      "lister_valeurs",
      "rechercher_decisions",
    ]);
    for (const outil of tools) {
      expect(outil.annotations?.readOnlyHint).toBe(true);
      expect(outil.annotations?.destructiveHint).toBe(false);
    }
    expect(DEFINITIONS).toHaveLength(3);
    await mcp.close();
  });

  test("un appel de bout en bout rend le résultat, et aucun secret n'apparaît ni dans la sortie ni au journal", async () => {
    const journal: string[] = [];
    const { fetchServeur } = monter(
      () => json({ total: 1, results: [RESULTAT] }),
      journal,
    );
    const mcp = await connecter(fetchServeur);
    const resultat = (await mcp.callTool({
      name: "rechercher_decisions",
      arguments: { texte: "forfait jours" },
    })) as { content: { text: string }[] };
    const sortie = texteDe(resultat);
    expect(sortie).toContain("pourvoi n° 23-12.345");
    const tout = `${sortie}\n${journal.join("\n")}`;
    for (const secret of SECRETS) expect(tout).not.toContain(secret);
    expect(journal.some((l) => l.includes("rechercher_decisions"))).toBe(true);
    await mcp.close();
  });

  test("les erreurs non plus ne citent aucun secret", async () => {
    const journal: string[] = [];
    const { fetchServeur } = monter(
      () => new Response(`refus ${JETON_1}`, { status: 401 }),
      journal,
    );
    const mcp = await connecter(fetchServeur);
    for (const [name, args] of [
      ["rechercher_decisions", { texte: "x" }],
      ["lire_decision", { identifiant: "abc" }],
      ["lister_valeurs", { filtre: "type" }],
    ] as const) {
      const resultat = (await mcp.callTool({ name, arguments: args })) as {
        content: { text: string }[];
        isError?: boolean;
      };
      expect(resultat.isError).toBe(true);
      const tout = `${texteDe(resultat)}\n${journal.join("\n")}`;
      for (const secret of SECRETS) expect(tout).not.toContain(secret);
    }
    await mcp.close();
  });

  test("sans la bonne clé d'accès, le serveur refuse", async () => {
    const { traiter, fetchServeur } = monter(() => json({}));
    const sansCle = await traiter(
      new Request("http://judilibre.test/mcp", { method: "POST", body: "{}" }),
    );
    expect(sansCle.status).toBe(401);
    await expect(connecter(fetchServeur, `${CLE}x`)).rejects.toThrow();
    await expect(connecter(fetchServeur, CLE.slice(0, -1))).rejects.toThrow();
  });

  test("/sante répond sans clé et sans rien dire de plus", async () => {
    const { traiter } = monter(() => json({}));
    const reponse = await traiter(new Request("http://judilibre.test/sante"));
    expect(reponse.status).toBe(200);
    expect(await reponse.text()).toBe("ok");
  });
});

describe("sous la coupure d'Escouade (20 000 caractères)", () => {
  test("une première tranche aux métadonnées longues garde sa reprise, et les tranches se suivent", async () => {
    const texteSansSaut = "mot ".repeat(15_000);
    const decision = {
      ...RESULTAT,
      chamber: "C".repeat(2_000),
      numbers: Array.from({ length: 200 }, (_, i) => `2${i}-12.345`),
      themes: Array.from(
        { length: 30 },
        (_, i) => `Matière numéro ${i} de la décision`,
      ),
      summary: "S".repeat(5_000),
      formation: "F".repeat(1_000),
      text: texteSansSaut,
    };
    const faux = fauxPiste(() => json(decision));
    const piste = client(faux);
    let debut = 0;
    let relu = "";
    for (let tour = 0; tour < 20; tour++) {
      const sortie = texteDe(
        await lireDecision(piste, { identifiant: RESULTAT.id, debut }),
      );
      expect(sortie.length).toBeLessThan(20_000);
      const entete = /caractères (\d+) à (\d+) sur/.exec(sortie);
      const [a, b] = [Number(entete?.[1]), Number(entete?.[2])];
      expect(a).toBe(debut);
      expect(sortie).toContain(texteSansSaut.slice(a, b));
      relu += texteSansSaut.slice(a, b);
      if (sortie.includes("Fin du texte de la décision.")) break;
      expect(sortie).toContain(`debut ${b}.`);
      debut = b;
    }
    expect(relu).toBe(texteSansSaut);
  });

  test("une longue liste de valeurs reste sous la coupure, et dit ce qu'elle ne montre pas", async () => {
    const result = Object.fromEntries(
      Array.from({ length: 1_000 }, (_, i) => [
        `matiere-${i}`,
        `Intitulé assez long de la matière ${i} `.repeat(3),
      ]),
    );
    const faux = fauxPiste(() => json({ id: "theme", result }));
    const sortie = texteDe(
      await listerValeurs(client(faux), { filtre: "matiere" }),
    );
    expect(sortie.length).toBeLessThan(20_000);
    expect(sortie).toMatch(/\d+ valeurs de plus ne sont pas montrées\./);
  });

  test("le pire cas d'un appel tient dans le délai d'Escouade (60 s)", () => {
    expect(4 * DELAI_MS).toBeLessThan(55_000);
  });
});
