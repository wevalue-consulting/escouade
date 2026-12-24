// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#876, spec 29 §5) : appeler les API ouvertes de l'État (`call_open_api`) et lire leur
 * documentation (`get_api_doc`), sur une fiche relevée le 14 décembre 2026 dans le catalogue des API
 * de data.gouv.fr (API Recherche d'Entreprises), réduite.
 *
 * Ce que ces tests tiennent :
 * - ce qui part : un GET à l'adresse IP vérifiée, le nom servant seulement à l'en-tête `Host` et au
 *   certificat (`tls.serverName`), sans redirection suivie ni connexion réutilisée ;
 * - un refus par cas, sans appel vers l'API : hôte privé écrit dans la fiche, nom public qui se résout
 *   en adresse privée, redirection, chemin qui sort, API sur habilitation ou à clé, producteur non
 *   public, et la limite publiée de l'API ;
 * - le registre : l'API appelée, jamais son chemin ni ses paramètres, ni dans les identifiants ni
 *   dans la phrase d'un refus ;
 * - la référence (l'API, son producteur, l'adresse appelée par son nom, l'heure) et la mention
 *   « Lu à la source ».
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sourcesLuesDuResultat } from "@openbot/shared/sources-lues";
import { callTool, oublierLesFiches } from "../src/plugins/donnees-ouvertes";
import { oublierLesAppels } from "../src/plugins/donnees-ouvertes-acces";
import {
  adresseDansLApi,
  adresseLueDansLaFiche,
  cheminLu,
  estPublique,
  limiteLue,
  oublierLesAppelsAuxApi,
  remplacerLaResolution,
  requeteLue,
} from "../src/plugins/donnees-ouvertes-api";
import { vendorAnswer } from "../src/plugins/tools";
import { transientAnswer } from "../src/plugins/transient";

const ID_API = "672cf684c3488a0c533f7094";
const NOM = "recherche-entreprises.api.gouv.fr";
const IP = "37.59.183.78";
const FICHE_PAGE =
  "https://www.data.gouv.fr/dataservices/api-recherche-dentreprises";

function ficheApi(champs: Record<string, unknown> = {}) {
  return {
    id: ID_API,
    slug: "api-recherche-dentreprises",
    title: "API Recherche d’Entreprises",
    access_type: "open",
    base_api_url: `https://${NOM}`,
    machine_documentation_url: `https://${NOM}/openapi.json`,
    rate_limiting:
      "7 appels / seconde. L’administration s'autorise à baisser cette limite en cas de surcharge des serveurs",
    organization: {
      name: "Direction interministérielle du numérique",
      badges: [{ kind: "certified" }, { kind: "public-service" }],
    },
    deleted_at: null,
    archived_at: null,
    private: false,
    ...champs,
  };
}

const json = (corps: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(corps), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    ...init,
  });

type Init = RequestInit & { tls?: { serverName?: string } };
let fiche: Record<string, unknown>;
let resolution: Record<string, string[]>;
let resolus: string[];
let envois: { adresse: URL; init?: Init }[];
let reponseApi: (adresse: URL) => Response;
const vraiFetch = globalThis.fetch;

beforeEach(() => {
  fiche = ficheApi();
  resolution = { [NOM]: [IP] };
  resolus = [];
  envois = [];
  reponseApi = () =>
    json({ results: [{ siren: "130025265" }], total_results: 1 });
  oublierLesAppels();
  oublierLesAppelsAuxApi();
  oublierLesFiches();
  delete process.env.DONNEES_OUVERTES_ENVIRONNEMENT;
  remplacerLaResolution(async (nom) => {
    resolus.push(nom);
    const adresses = resolution[nom];
    if (!adresses) throw new Error("ENOTFOUND");
    return adresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
  });
  globalThis.fetch = (async (entree: string | URL | Request, init?: Init) => {
    const adresse = new URL(
      entree instanceof Request ? entree.url : String(entree),
    );
    envois.push({ adresse, init });
    if (adresse.origin === "https://www.data.gouv.fr")
      return adresse.pathname === `/api/1/dataservices/${ID_API}/`
        ? json(fiche)
        : new Response("404", { status: 404 });
    return reponseApi(adresse);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = vraiFetch;
  remplacerLaResolution(null);
});

/** Ce qui est parti ailleurs que vers le catalogue : vers l'API ou sa documentation. */
const versLApi = () =>
  envois.filter(({ adresse }) => adresse.origin !== "https://www.data.gouv.fr");

const appel = (outil: string, args: Record<string, unknown>) =>
  callTool({ url: "builtin://donnees-ouvertes" }, outil, args);

const appelle = (args: Record<string, unknown> = {}) =>
  appel("call_open_api", { api: ID_API, path: "/search", ...args });

// --- Ce qui part --------------------------------------------------------------------------------

describe("call_open_api : ce qui part", () => {
  test("un GET à l'adresse vérifiée ; le nom ne sert qu'à l'en-tête Host et au certificat", async () => {
    const r = await appelle({ query: { q: "dinum", per_page: 1 } });
    expect(r.isError).toBe(false);
    expect(resolus).toEqual([NOM]);
    const envoyes = versLApi();
    expect(envoyes.length).toBe(1);
    const [{ adresse, init } = { adresse: new URL("https://x.invalid") }] =
      envoyes;
    expect(adresse.href).toBe(`https://${IP}/search?q=dinum&per_page=1`);
    if (!init) throw new Error("fetch est parti sans ses options");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("manual");
    expect(init.keepalive).toBe(false);
    expect(init.body).toBeUndefined();
    expect(init.tls?.serverName).toBe(NOM);
    expect(new Headers(init.headers).get("host")).toBe(NOM);
    // La fiche est relue au moment de l'appel, sur le catalogue.
    expect(envois[0]?.adresse.href).toBe(
      `https://www.data.gouv.fr/api/1/dataservices/${ID_API}/`,
    );
  });

  test("la réponse telle quelle, la référence par le nom, la mention « Lu à la source »", async () => {
    const r = await appelle({ query: { q: "dinum" } });
    expect(r.text).toContain('"siren":"130025265"');
    expect(r.text).toContain(
      "Source : API « API Recherche d’Entreprises », Direction interministérielle du numérique, appelée le ",
    );
    expect(r.text).toContain(
      `(heure de Paris) — https://${NOM}/search?q=dinum`,
    );
    expect(r.text).toContain(`Fiche de l'API : ${FICHE_PAGE}`);
    expect(r.text).not.toContain(IP);
    expect(sourcesLuesDuResultat(vendorAnswer(r))).toEqual([
      {
        lien: FICHE_PAGE,
        titre: "API Recherche d’Entreprises",
        producteur: "Direction interministérielle du numérique",
      },
    ]);
  });

  test("le registre garde l'API, jamais le chemin ni les paramètres", async () => {
    const r = await appelle({
      path: "/search/segment-confidentiel",
      query: { q: "Jean Dupont" },
    });
    expect(r.identifiers).toEqual({ apis: [ID_API] });
    // Et un refus, qui va au registre avec sa phrase, ne les reprend pas non plus.
    resolution[NOM] = ["10.1.2.3"];
    const refus = await appelle({
      path: "/search/segment-confidentiel",
      query: { q: "Jean Dupont" },
    });
    expect(refus.isError).toBe(true);
    expect(refus.identifiers).toEqual({ apis: [ID_API] });
    expect(refus.text).not.toContain("Dupont");
    expect(refus.text).not.toContain("segment-confidentiel");
  });

  test("une base qui porte un chemin : celui du modèle s'y ajoute", async () => {
    fiche = ficheApi({ base_api_url: "https://data.geopf.fr/geocodage/" });
    resolution = { "data.geopf.fr": ["51.91.201.8"] };
    const r = await appelle({ query: { q: "8 bd du port" } });
    expect(r.isError).toBe(false);
    expect(versLApi()[0]?.adresse.href).toBe(
      "https://51.91.201.8/geocodage/search?q=8+bd+du+port",
    );
    expect(versLApi()[0]?.init?.tls?.serverName).toBe("data.geopf.fr");
  });

  test("une adresse IPv6 publique, et l'IPv4 publique portée par NAT64, se joignent", async () => {
    resolution[NOM] = ["2001:41d0:301::21"];
    expect((await appelle()).isError).toBe(false);
    expect(versLApi()[0]?.adresse.host).toBe("[2001:41d0:301::21]");
    oublierLesAppelsAuxApi();
    resolution[NOM] = ["64:ff9b::253b:b74e"];
    expect((await appelle()).isError).toBe(false);
    expect(versLApi()[1]?.adresse.host).toBe("[64:ff9b::253b:b74e]");
  });
});

// --- Les refus ----------------------------------------------------------------------------------

describe("call_open_api : les refus, sans appel vers l'API", () => {
  test("un hôte privé ou interdit écrit dans la fiche", async () => {
    const avecIdentifiants = new URL(`https://${NOM}`);
    avecIdentifiants.username = "u";
    avecIdentifiants.password = "p";
    for (const base of [
      "https://10.0.0.5",
      "https://[::1]",
      "https://169.254.169.254/latest",
      "https://localhost",
      "https://intranet",
      "https://coffre.internal",
      "https://metadata.google.internal",
      `http://${NOM}`,
      avecIdentifiants.href,
      `https://${NOM}:8443`,
      `https://${NOM}/?jeton=1`,
      "ftp://ailleurs.example",
      42,
      null,
    ]) {
      fiche = ficheApi({ base_api_url: base });
      const r = await appelle();
      expect({ base, refus: r.isError }).toEqual({ base, refus: true });
      expect(r.text).toContain("Escouade ne l'appelle pas");
    }
    expect(versLApi()).toEqual([]);
    expect(resolus).toEqual([]);
  });

  test("un nom public qui se résout en adresse privée, de bouclage ou du cloud", async () => {
    for (const adresses of [
      ["10.1.2.3"],
      ["127.0.0.1"],
      ["192.168.1.10"],
      ["172.20.0.4"],
      ["100.64.0.1"],
      ["169.254.169.254"],
      ["100.100.100.200"],
      ["0.0.0.0"],
      ["::1"],
      ["fd00:ec2::254"],
      ["fe80::1"],
      ["::ffff:10.0.0.1"],
      ["64:ff9b::a00:1"],
      ["2001:db8::1"],
      // Une seule adresse privée parmi des publiques suffit.
      [IP, "10.0.0.1"],
    ]) {
      oublierLesAppelsAuxApi();
      resolution[NOM] = adresses;
      const r = await appelle();
      expect({ adresses, refus: r.isError }).toEqual({ adresses, refus: true });
      expect(r.text).toContain("n'est pas sur l'internet public");
    }
    expect(versLApi()).toEqual([]);
  });

  test("un nom qui ne se résout pas", async () => {
    resolution = {};
    const r = await appelle();
    expect(r.isError).toBe(true);
    expect(r.text).toContain("ne se résout pas");
    expect(versLApi()).toEqual([]);
  });

  test("une redirection n'est pas suivie, même vers le même hôte", async () => {
    for (const vers of [
      "https://ailleurs.example/x",
      `https://${NOM}/v2/search`,
    ]) {
      oublierLesAppelsAuxApi();
      envois = [];
      reponseApi = () =>
        new Response(null, { status: 302, headers: { location: vers } });
      const r = await appelle();
      expect(r.isError).toBe(true);
      expect(r.text).toContain("redirection, qui n'est pas suivie");
      expect(versLApi().length).toBe(1);
    }
  });

  test("un chemin qui sortirait de l'API, sans rien demander à personne", async () => {
    for (const path of [
      "..",
      "../x",
      "/../x",
      "/a/../../x",
      "/./x",
      "/%2e%2e/x",
      "/%2E%2e/x",
      "/a%2fb",
      "/a%5cb",
      "/a%00",
      "/..;/x",
      "/x/..;/..;/y",
      "/a;b",
      "/..%3b/x",
      "/%252e%252e/x",
      "/%zz",
      "//ailleurs.example/x",
      "/\\ailleurs.example",
      "https://ailleurs.example/",
      "@ailleurs.example",
      "search",
      "/a?b=c",
      "/a#b",
      "/a b",
      `/${"a".repeat(600)}`,
      42,
    ]) {
      const r = await appelle({ path });
      expect({ path, refus: r.isError }).toEqual({ path, refus: true });
    }
    expect(envois).toEqual([]);
  });

  test("des paramètres hors bornes", async () => {
    const trop = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`p${i}`, "x"]),
    );
    for (const query of [
      trop,
      { "nom piège": "x" },
      { q: { imbrique: true } },
      { q: "x".repeat(501) },
      { q: [] },
      { q: Array.from({ length: 11 }, () => "x") },
      ["q", "x"],
      "q=x",
    ]) {
      const r = await appelle({ query });
      expect(r.isError).toBe(true);
    }
    expect(envois).toEqual([]);
  });

  test("une API sur habilitation, à clé, d'un producteur non public, retirée ou archivée", async () => {
    const cas: Record<string, unknown>[] = [
      {
        access_type: "restricted",
        authorization_request_url: "https://datapass.api.gouv.fr",
      },
      { access_type: "open_with_account" },
      { access_type: undefined },
      { organization: { name: "Une association", badges: [] } },
      {
        organization: {
          name: "Un producteur certifié seulement",
          badges: [{ kind: "certified" }],
        },
      },
      { organization: null, owner: { first_name: "Un", last_name: "Compte" } },
      { deleted_at: "2026-11-01T00:00:00+00:00" },
      { archived_at: "2026-11-01T00:00:00+00:00" },
      { private: true },
    ];
    for (const champs of cas) {
      fiche = ficheApi(champs);
      const r = await appelle();
      expect({ champs, refus: r.isError }).toEqual({ champs, refus: true });
      expect(r.text).toContain(FICHE_PAGE);
      expect(r.identifiers).toEqual({ apis: [ID_API] });
    }
    expect(versLApi()).toEqual([]);
    expect(resolus).toEqual([]);
  });

  test("une collectivité territoriale s'appelle comme un service public", async () => {
    fiche = ficheApi({
      organization: {
        name: "Une métropole",
        badges: [{ kind: "local-authority" }],
      },
    });
    expect((await appelle()).isError).toBe(false);
  });

  test("un identifiant d'API qui ne se lit pas : rien ne part", async () => {
    for (const api of ["", "pas-un-identifiant", "../x", 42, undefined]) {
      const r = await appel("call_open_api", { api, path: "/search" });
      expect(r.isError).toBe(true);
    }
    expect(envois).toEqual([]);
  });
});

// --- Les réponses -------------------------------------------------------------------------------

describe("call_open_api : les réponses de l'API", () => {
  test("un 429 est dit avec son délai, jamais rejoué", async () => {
    reponseApi = () =>
      new Response("trop", { status: 429, headers: { "retry-after": "30" } });
    const r = await appelle();
    expect(r.isError).toBe(true);
    expect(r.definitive).toBe(true);
    expect(r.text).toContain("Attendre 30 s");
    expect(versLApi().length).toBe(1);
  });

  test("la limite publiée de l'API est tenue sur le déploiement", async () => {
    fiche = ficheApi({ rate_limiting: "1 appel par minute" });
    expect((await appelle()).isError).toBe(false);
    const deuxieme = await appelle();
    expect(deuxieme.isError).toBe(true);
    expect(deuxieme.text).toContain("La limite d'appels de cette API");
    expect(versLApi().length).toBe(1);
  });

  test("un refus de la demande (404) est rendu comme une réponse, avec ce que dit l'API", async () => {
    reponseApi = () =>
      json({ erreur: "Aucun établissement pour ce SIREN" }, { status: 404 });
    const r = await appelle();
    expect(r.isError).toBe(false);
    expect(r.text).toContain("refuse la demande (404)");
    expect(r.text).toContain("Aucun établissement pour ce SIREN");
  });

  test("un 401, un 403 ou une erreur du serveur sont des échecs, sans leur corps", async () => {
    for (const status of [401, 403, 500, 503]) {
      oublierLesAppelsAuxApi();
      reponseApi = () => new Response("détail interne", { status });
      const r = await appelle();
      expect({ status, refus: r.isError }).toEqual({ status, refus: true });
      expect(r.text).not.toContain("détail interne");
    }
  });

  test("une réponse qui n'est pas un texte n'est pas lue", async () => {
    reponseApi = () =>
      new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf" },
      });
    const r = await appelle();
    expect(r.isError).toBe(true);
    expect(r.text).toContain("application/pdf");
  });

  test("une réponse de plus de 2 Mo est laissée de côté", async () => {
    reponseApi = () =>
      new Response("x".repeat(2_000_001), {
        headers: { "content-type": "text/plain" },
      });
    const r = await appelle();
    expect(r.isError).toBe(true);
    expect(r.text).toContain("dépasse 2 Mo");
  });

  test("une longue réponse est coupée dans le texte, et garde sa référence", async () => {
    reponseApi = () => json({ donnees: "x".repeat(30_000) });
    const r = await appelle();
    expect(r.isError).toBe(false);
    expect(r.truncated).toBe(true);
    expect(r.text).toContain("seul son début tient ici");
    expect(sourcesLuesDuResultat(vendorAnswer(r)).length).toBe(1);
  });
});

/**
 * #1753 : deux réponses relevées le 16 décembre 2026 par le vrai `callTool`, réduites à leur forme.
 * L'API Géo rend les 647 communes du Nord (`/departements/59/communes?fields=nom,code,population`)
 * en une liste sans pagination ; la recherche d'entreprises (`/search?q=mairie&code_postal=69001`)
 * écrit `total_results`, `page`, `per_page` et `total_pages` après ses dix résultats, à la fin de 52 536
 * caractères.
 */
const COMMUNES_DU_NORD = Array.from({ length: 647 }, (_, i) => ({
  nom: `Commune ${i + 1}`,
  code: `59${String(i + 1).padStart(3, "0")}`,
  population: 1_000 + i,
}));

function entrepriseDeMairie(i: number) {
  return {
    siren: `21690${String(i).padStart(4, "0")}`,
    nom_complet: `MAIRIE ${i}`,
    nombre_etablissements: 40,
    matching_etablissements: Array.from({ length: 40 }, (_, j) => ({
      siret: `21690${String(i).padStart(4, "0")}${String(j).padStart(5, "0")}`,
      adresse: `${j + 1} RUE DE LA REPUBLIQUE 69001 LYON`,
      libelle_commune: "LYON",
    })),
  };
}

const MAIRIES_DE_LYON_1 = {
  results: Array.from({ length: 10 }, (_, i) => entrepriseDeMairie(i + 1)),
  total_results: 64,
  page: 1,
  per_page: 10,
  total_pages: 7,
};

describe("call_open_api : une longue réponse dit ce qui est coupé (#1753)", () => {
  test("une liste coupée dit son nombre d'éléments : 647 communes du Nord, pas les 357 lisibles", async () => {
    reponseApi = () => json(COMMUNES_DU_NORD);
    const r = await appelle({ path: "/departements/59/communes" });
    expect(r.isError).toBe(false);
    expect(r.truncated).toBe(true);
    expect(r.text).toContain(
      "La réponse entière est une liste de 647 éléments",
    );
    expect(r.text).toContain("ne pas compter ceux qui sont lus ici");
    expect(r.text).toContain(
      `La réponse entière fait ${JSON.stringify(COMMUNES_DU_NORD).length.toLocaleString("fr-FR")} caractères`,
    );
    expect(sourcesLuesDuResultat(vendorAnswer(r)).length).toBe(1);
  });

  test("un objet coupé dit ses champs de premier niveau, même écrits à la fin, et la taille de ses listes", async () => {
    reponseApi = () => json(MAIRIES_DE_LYON_1);
    const r = await appelle({
      query: { q: "mairie", code_postal: "69001" },
    });
    expect(r.isError).toBe(false);
    expect(r.truncated).toBe(true);
    expect(JSON.stringify(MAIRIES_DE_LYON_1).length).toBeGreaterThan(40_000);
    expect(r.text).toContain(
      "Ses champs de premier niveau, lus dans la réponse entière : total_results : 64 ; page : 1 ; per_page : 10 ; total_pages : 7.",
    );
    expect(r.text).toContain("results : une liste de 10 éléments.");
    // Le résumé vient avant le texte coupé : il tient toujours.
    expect(r.text.indexOf("total_results : 64")).toBeLessThan(
      r.text.indexOf('{"results"'),
    );
  });

  test("un texte de champ long ou un objet imbriqué n'entre pas dans le résumé", async () => {
    reponseApi = () =>
      json({
        description: "y".repeat(300),
        meta: { total: 3 },
        nom: "court",
        donnees: "x".repeat(30_000),
      });
    const r = await appelle();
    expect(r.text).toContain(
      'Ses champs de premier niveau, lus dans la réponse entière : nom : "court".',
    );
    expect(r.text).not.toContain("description :");
    expect(r.text).not.toContain("meta :");
  });

  test("un texte de champ écrit en échappements perd ses caractères invisibles dans le résumé", async () => {
    reponseApi = () =>
      new Response(
        `{"nom":"a\\u202eb\\u200bc\\u2028d","donnees":"${"x".repeat(30_000)}"}`,
        { headers: { "content-type": "application/json" } },
      );
    const r = await appelle();
    expect(r.text).toContain(
      'Ses champs de premier niveau, lus dans la réponse entière : nom : "abc d".',
    );
    for (const invisible of [0x202e, 0x200b, 0x2028])
      expect(r.text).not.toContain(String.fromCharCode(invisible));
  });

  test("une réponse courte, ou longue mais pas du JSON, reste sans résumé", async () => {
    reponseApi = () => json(COMMUNES_DU_NORD.slice(0, 3));
    const courte = await appelle();
    expect(courte.text).not.toContain("La réponse entière");
    reponseApi = () =>
      new Response("a;b\n".repeat(10_000), {
        headers: { "content-type": "text/csv" },
      });
    const csv = await appelle();
    expect(csv.text).toContain("seul son début tient ici");
    expect(csv.text).not.toContain("liste de");
    expect(csv.text).toContain(
      `La réponse entière fait ${(40_000).toLocaleString("fr-FR")} caractères`,
    );
  });
});

// --- La documentation ---------------------------------------------------------------------------

const DOC = {
  openapi: "3.0.3",
  info: { title: "API Recherche d'entreprises", version: "1.0.0" },
  paths: {
    "/search": {
      get: {
        summary: "Recherche textuelle",
        parameters: [
          {
            name: "q",
            in: "query",
            required: true,
            schema: { type: "string" },
            description: "Les mots cherchés",
          },
          { $ref: "#/components/parameters/page" },
        ],
      },
      post: { summary: "Rien" },
    },
    "/near_point": {
      get: {
        summary: "Autour d'un point",
        parameters: [{ name: "lat", in: "query", schema: { type: "number" } }],
      },
    },
    "/admin": { delete: { summary: "Rien non plus" } },
  },
  components: {
    parameters: {
      page: { name: "page", in: "query", schema: { type: "integer" } },
    },
  },
};

describe("get_api_doc", () => {
  test("la description OpenAPI résumée : les chemins en GET et leurs paramètres", async () => {
    reponseApi = () => json(DOC);
    const r = await appel("get_api_doc", { api: ID_API });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("GET /search — Recherche textuelle");
    expect(r.text).toContain("- q (query, string, requis) : Les mots cherchés");
    expect(r.text).toContain("- page (query, integer)");
    expect(r.text).toContain("GET /near_point — Autour d'un point");
    expect(r.text).toContain("2 opérations autres que GET ne sont pas listées");
    expect(r.text).not.toContain("/admin");
    expect(r.text).toContain(`Adresse de l'API : https://${NOM}/`);
    expect(r.text).toContain("Source : documentation de l'API");
    expect(versLApi()[0]?.adresse.href).toBe(`https://${IP}/openapi.json`);
    expect(versLApi()[0]?.init?.tls?.serverName).toBe(NOM);
    expect(r.identifiers).toEqual({ apis: [ID_API] });
  });

  test("path_prefix ne garde que les chemins qui commencent ainsi", async () => {
    reponseApi = () => json(DOC);
    const r = await appel("get_api_doc", {
      api: ID_API,
      path_prefix: "/near",
    });
    expect(r.text).toContain("GET /near_point");
    expect(r.text).not.toContain("GET /search");
  });

  test("une description en YAML (Swagger 2)", async () => {
    reponseApi = () =>
      new Response(
        [
          "swagger: '2.0'",
          "info: { title: Découpage, version: '2' }",
          "paths:",
          "  /communes:",
          "    get:",
          "      summary: Les communes",
          "      parameters:",
          "        - { name: nom, in: query, type: string }",
        ].join("\n"),
        { headers: { "content-type": "application/yaml" } },
      );
    const r = await appel("get_api_doc", { api: ID_API });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("GET /communes — Les communes");
    expect(r.text).toContain("- nom (query, string)");
  });

  test("une page web, ou un texte qui n'est pas une description OpenAPI, est refusé proprement", async () => {
    for (const [corps, type] of [
      ["<html><body>Documentation</body></html>", "text/html"],
      ['{"bonjour": "le monde"}', "application/json"],
      ["pas: [du yaml", "text/plain"],
    ]) {
      oublierLesAppelsAuxApi();
      reponseApi = () =>
        new Response(corps, { headers: { "content-type": type ?? "" } });
      const r = await appel("get_api_doc", { api: ID_API });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("n'est pas une description OpenAPI lisible");
      expect(r.text).toContain(FICHE_PAGE);
    }
  });

  test("la documentation sur un hôte qui se résout en adresse privée n'est pas lue", async () => {
    fiche = ficheApi({
      machine_documentation_url: "https://doc.exemple.gouv.fr/openapi.json",
    });
    resolution["doc.exemple.gouv.fr"] = ["192.168.0.12"];
    const r = await appel("get_api_doc", { api: ID_API });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("n'est pas sur l'internet public");
    expect(versLApi()).toEqual([]);
  });

  test("sans adresse de documentation, ou une API qu'on n'appelle pas : rien ne part vers elle", async () => {
    fiche = ficheApi({ machine_documentation_url: null });
    expect((await appel("get_api_doc", { api: ID_API })).isError).toBe(true);
    fiche = ficheApi({ access_type: "restricted" });
    expect((await appel("get_api_doc", { api: ID_API })).isError).toBe(true);
    expect(versLApi()).toEqual([]);
  });
});

// --- Les briques --------------------------------------------------------------------------------

describe("les briques de la sortie vers les API", () => {
  test("l'internet public, et lui seulement", () => {
    for (const adresse of [IP, "2001:41d0:301::21", "::ffff:37.59.183.78"])
      expect({ adresse, publique: estPublique(adresse) }).toEqual({
        adresse,
        publique: true,
      });
    for (const adresse of [
      "10.0.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "100.100.100.200",
      "::1",
      "fe80::1",
      "fd00:ec2::254",
      "::ffff:10.0.0.1",
      "64:ff9b::a00:1",
      "2001:db8::1",
      "pas une adresse",
    ])
      expect({ adresse, publique: estPublique(adresse) }).toEqual({
        adresse,
        publique: false,
      });
  });

  test("la limite publiée se lit dans les phrases du catalogue", () => {
    expect(limiteLue("7 appels / seconde. L’administration…")).toEqual({
      nombre: 7,
      fenetreMs: 1_000,
    });
    expect(limiteLue("1000 requêtes/min par IP.")).toEqual({
      nombre: 1000,
      fenetreMs: 60_000,
    });
    expect(
      limiteLue("30 requêtes par minute pour les usages open data"),
    ).toEqual({ nombre: 30, fenetreMs: 60_000 });
    expect(limiteLue("50 appels / seconde / IP\nL'API unitaire…")).toEqual({
      nombre: 50,
      fenetreMs: 1_000,
    });
    expect(limiteLue("1 000 requêtes par jour")).toEqual({
      nombre: 1000,
      fenetreMs: 86_400_000,
    });
    for (const rien of ["", "Aucune limite", undefined, 7])
      expect(limiteLue(rien)).toBeNull();
  });

  test("le chemin et l'adresse composée restent sous la base", () => {
    const base = new URL("https://data.geopf.fr/geocodage/");
    expect(adresseDansLApi(base, "/search", [])?.href).toBe(
      "https://data.geopf.fr/geocodage/search",
    );
    expect(adresseDansLApi(base, "", [])?.href).toBe(
      "https://data.geopf.fr/geocodage",
    );
    expect(cheminLu("")).toBe("");
    expect(cheminLu("/communes/75056")).toBe("/communes/75056");
    expect(cheminLu("/%2e%2e/wfs")).toBeNull();
    // L'adresse composée est revérifiée, même pour un chemin que cheminLu n'aurait pas vu.
    expect(adresseDansLApi(base, "/../wfs", [])).toBeNull();
    expect(adresseDansLApi(base, "/x", [["q", "a".repeat(2_000)]])).toBeNull();
  });

  test("les paramètres : textes, nombres, booléens, listes courtes", () => {
    expect(
      requeteLue({ q: "dinum", per_page: 2, actif: true, type: ["a", "b"] }),
    ).toEqual([
      ["q", "dinum"],
      ["per_page", "2"],
      ["actif", "true"],
      ["type", "a"],
      ["type", "b"],
    ]);
    expect(requeteLue(undefined)).toEqual([]);
    expect(requeteLue({ q: Number.NaN })).toBeNull();
  });

  test("l'adresse d'une fiche : un nom, en https, sans rien d'autre", () => {
    const lue = adresseLueDansLaFiche("https://Geo.API.gouv.fr./");
    expect(lue.ok && lue.adresse.href).toBe("https://geo.api.gouv.fr/");
    expect(adresseLueDansLaFiche("https://8.8.8.8/").ok).toBe(false);
  });
});

// --- Une panne qui passe (#1974) ------------------------------------------------------------------

describe("call_open_api : une panne qui passe est marquée pour les relances (#1974)", () => {
  const coupee = (erreur: Error) =>
    new Response(
      new ReadableStream({
        pull(controleur) {
          controleur.error(erreur);
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const CAS: [string, () => Response, boolean][] = [
    ["un 503", () => new Response("", { status: 503 }), true],
    [
      "une connexion perdue",
      () => {
        throw new TypeError("fetch failed");
      },
      true,
    ],
    ["un corps coupé", () => coupee(new TypeError("coupée")), true],
    [
      "un corps trop lent",
      () => coupee(new DOMException("trop long", "TimeoutError")),
      false,
    ],
    [
      "une réponse trop grosse",
      () => new Response("x".repeat(2 * 1024 * 1024 + 1)),
      false,
    ],
    ["un 429", () => new Response("", { status: 429 }), false],
  ];
  test.each(CAS)("%s", async (_quoi, reponse, passager) => {
    reponseApi = reponse;
    const r = await appelle();
    expect(r.isError).toBe(true);
    expect(transientAnswer(r)).toBe(passager);
  });
});
