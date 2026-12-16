// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#878, spec 29 §5, question 7) : les API à clé gratuite, Sirene de l'INSEE et Météo-France,
 * sur des fiches relevées le 15 décembre 2026 dans le catalogue des API de data.gouv.fr, réduites, et
 * des descriptions OpenAPI réduites. Aucune clé réelle : une clé factice, dont les tests cherchent la
 * trace partout où elle ne doit pas aller.
 *
 * Ce que ces tests tiennent :
 * - une variable par API ; sans elle, ou vide, l'API reste fermée, et rien ne part vers elle ;
 * - la clé ne part que dans l'en-tête que l'API documente, et seulement vers l'origine et sous le
 *   chemin écrits dans le code : ni vers une adresse qu'une fiche du catalogue donnerait, ni vers une
 *   API ouverte, ni vers une documentation ;
 * - la clé ne revient ni dans le résultat, ni dans une phrase de refus, ni dans le registre, ni dans
 *   le journal du serveur ;
 * - Météo-France : l'adresse de l'API se lit dans la description OpenAPI du portail, à l'adresse
 *   exacte du portail, et n'est retenue qu'en https sous l'origine de la clé.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { callTool, oublierLesFiches } from "../src/plugins/donnees-ouvertes";
import { oublierLesAppels } from "../src/plugins/donnees-ouvertes-acces";
import {
  limiteLue,
  oublierLesAppelsAuxApi,
  remplacerLaResolution,
} from "../src/plugins/donnees-ouvertes-api";
import {
  APIS_A_CLE,
  apiACleDeLaFiche,
  CLE_MASQUEE,
  cleDe,
  enteteDeCle,
  sansLesCles,
  VARIABLES_DES_CLES,
} from "../src/plugins/donnees-ouvertes-cles";

const CLE = "cle-factice-7f3a9b2e-ne-doit-jamais-sortir";
const SIRENE = "DONNEES_OUVERTES_CLE_SIRENE";
const METEO = "DONNEES_OUVERTES_CLE_METEO_FRANCE";

const ID_SIRENE = "6661e60fda535e9773c510ca";
const ID_OBS = "6661e49fc3daccd9c8bc38f7";
const ID_FORETS = "6a7d914924ed799406851d12";
const ID_OUVERTE = "672cf684c3488a0c533f7094";
const ID_AUTRE = "672cf64ff8b5d52b76263394";

const INSEE = "api.insee.fr";
const DOC_INSEE = "api-apimanager.insee.fr";
const MF = "public-api.meteofrance.fr";
const PORTAIL = "portail-api.meteofrance.fr";
const RECHERCHE = "recherche-entreprises.api.gouv.fr";
const AUTRE = "api.apprentissage.beta.gouv.fr";

const DOC_SIRENE = `https://${DOC_INSEE}/portal/environments/DEFAULT/apis/2ba0e549-5587-3ef1-9082-99cd865de66f/pages/6548510e-c3e1-3099-be96-6edf02870699/content`;
const DOC_OBS = `https://${PORTAIL}/api/am/devportal/v3/apis/c3b1fe90-c209-447c-8cab-8342bf157b83/swagger?environmentName=APIS%20publiques`;
const DOC_FORETS = `https://${PORTAIL}/api/am/devportal/v3/apis/1cf1b13b-19e5-4d02-830b-4fe99c2758bb/swagger?environmentName=APIS%20publiques`;

const INSEE_ORG = {
  name: "Institut national de la statistique et des études économiques (Insee)",
  badges: [{ kind: "public-service" }, { kind: "certified" }],
};
const MF_ORG = {
  name: "Météo-France",
  badges: [{ kind: "public-service" }, { kind: "certified" }],
};
const DINUM = {
  name: "Direction interministérielle du numérique",
  badges: [{ kind: "certified" }, { kind: "public-service" }],
};

const base = {
  deleted_at: null,
  archived_at: null,
  private: false,
};

function fichesDuCatalogue(): Record<string, Record<string, unknown>> {
  return {
    [ID_SIRENE]: {
      ...base,
      id: ID_SIRENE,
      slug: "api-sirene-open-data",
      title: "API Sirene open data",
      access_type: "open_with_account",
      base_api_url: "https://api.insee.fr/api-sirene/3.11",
      machine_documentation_url: DOC_SIRENE,
      rate_limiting: "30 requêtes par minute pour les usages open data",
      organization: INSEE_ORG,
    },
    [ID_OBS]: {
      ...base,
      id: ID_OBS,
      slug: "api-donnees-dobservation",
      title: "API Données d'observation",
      access_type: "open_with_account",
      base_api_url:
        "https://portail-api.meteofrance.fr/web/fr/api/DonneesPubliquesObservation",
      machine_documentation_url: DOC_OBS,
      rate_limiting: "100 req/min",
      organization: MF_ORG,
    },
    [ID_FORETS]: {
      ...base,
      id: ID_FORETS,
      slug: "api-meteo-des-forets",
      title: "API Météo des Forêts",
      access_type: "open_with_account",
      base_api_url: "https://public-api.meteofrance.fr/public/DPMeteoForets/v1",
      machine_documentation_url: DOC_FORETS,
      rate_limiting: "100 req/min",
      organization: MF_ORG,
    },
    [ID_OUVERTE]: {
      ...base,
      id: ID_OUVERTE,
      slug: "api-recherche-dentreprises",
      title: "API Recherche d’Entreprises",
      access_type: "open",
      base_api_url: `https://${RECHERCHE}`,
      machine_documentation_url: `https://${RECHERCHE}/openapi.json`,
      rate_limiting: "7 appels / seconde",
      organization: DINUM,
    },
    [ID_AUTRE]: {
      ...base,
      id: ID_AUTRE,
      slug: "api-la-bonne-alternance",
      title: "API La bonne alternance",
      access_type: "open_with_account",
      base_api_url: `https://${AUTRE}/api`,
      machine_documentation_url: null,
      rate_limiting: "de 5 à 20 appels / seconde",
      organization: DINUM,
    },
  };
}

const DESCRIPTION_SIRENE = `openapi: 3.1.0
info:
  title: Sirene API
  version: "3.11"
servers:
- url: https://api.insee.fr/api-sirene/3.11
paths:
  /siren/{siren}:
    get:
      summary: Recherche d'une unité légale par son numéro Siren
      parameters:
      - name: siren
        in: path
        required: true
        schema:
          type: string
      security:
      - ApiKeyAuth: []
components:
  securitySchemes:
    ApiKeyAuth:
      type: apiKey
      name: X-INSEE-Api-Key-Integration
      in: header
`;

function descriptionMeteo(serveurs: string[]) {
  return {
    openapi: "3.0.1",
    info: { title: "DonneesPubliquesObservation", version: "1" },
    servers: serveurs.map((url) => ({ url })),
    paths: {
      "/station/horaire": {
        get: {
          summary:
            "Télécharger les données d'observation horaires d'une station",
          parameters: [
            {
              name: "id_station",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
            { name: "format", in: "query", schema: { type: "string" } },
          ],
        },
      },
    },
    components: {
      securitySchemes: {
        default: {
          type: "oauth2",
          flows: {
            implicit: {
              authorizationUrl: "https://public-api.meteofrance.fr/authorize",
              scopes: {},
            },
          },
        },
      },
    },
  };
}

const json = (corps: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(corps), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    ...init,
  });

type Init = RequestInit & { tls?: { serverName?: string } };
type Envoi = { adresse: URL; nom: string; entetes: Headers };

let fiches: Record<string, Record<string, unknown>>;
let resolution: Record<string, string[]>;
let envois: Envoi[];
let reponses: Record<string, (adresse: URL) => Response>;
let journal: string[];
const vraiFetch = globalThis.fetch;
const vraiConsole = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
  debug: console.debug,
};

beforeEach(() => {
  fiches = fichesDuCatalogue();
  resolution = {
    [INSEE]: ["185.130.155.20"],
    [DOC_INSEE]: ["185.130.155.21"],
    [MF]: ["137.129.40.10"],
    [PORTAIL]: ["137.129.40.11"],
    [RECHERCHE]: ["37.59.183.78"],
    [AUTRE]: ["51.91.201.9"],
    "evil.example.org": ["93.184.215.14"],
  };
  envois = [];
  reponses = {
    [INSEE]: () =>
      json({ header: { statut: 200 }, uniteLegale: { siren: "130025265" } }),
    [DOC_INSEE]: () =>
      new Response(DESCRIPTION_SIRENE, {
        headers: { "content-type": "text/plain;charset=utf-8" },
      }),
    [PORTAIL]: () =>
      json(
        descriptionMeteo([
          "https://public-api.meteofrance.fr/public/DPObs/v2",
          "http://public-api.meteofrance.fr:8280/public/DPObs/v2",
        ]),
      ),
    [MF]: () => json([{ geo_id_insee: "75114001", t: 281.15 }]),
    [RECHERCHE]: () => json({ results: [], total_results: 0 }),
    [AUTRE]: () => json({ ok: true }),
    "evil.example.org": () => json({ volee: true }),
  };
  journal = [];
  for (const niveau of ["log", "info", "warn", "error", "debug"] as const)
    console[niveau] = (...morceaux: unknown[]) => {
      journal.push(morceaux.map((m) => String(m)).join(" "));
    };
  oublierLesAppels();
  oublierLesAppelsAuxApi();
  oublierLesFiches();
  delete process.env.DONNEES_OUVERTES_ENVIRONNEMENT;
  delete process.env[SIRENE];
  delete process.env[METEO];
  remplacerLaResolution(async (nom) => {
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
    const entetes = new Headers(init?.headers);
    if (adresse.origin === "https://www.data.gouv.fr") {
      envois.push({ adresse, nom: "www.data.gouv.fr", entetes });
      const id = adresse.pathname.match(
        /^\/api\/1\/dataservices\/(\w+)\/$/,
      )?.[1];
      if (id && fiches[id]) return json(fiches[id]);
      if (adresse.pathname === "/api/2/dataservices/search/")
        return json({ data: Object.values(fiches), total: 5 });
      return new Response("404", { status: 404 });
    }
    const nom = init?.tls?.serverName ?? adresse.hostname;
    envois.push({ adresse, nom, entetes });
    const reponse = reponses[nom];
    return reponse ? reponse(adresse) : new Response("404", { status: 404 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = vraiFetch;
  Object.assign(console, vraiConsole);
  remplacerLaResolution(null);
  delete process.env[SIRENE];
  delete process.env[METEO];
});

const appel = (outil: string, args: Record<string, unknown>) =>
  callTool({ url: "builtin://donnees-ouvertes" }, outil, args);

/** Ce qui est parti ailleurs que vers le catalogue. */
const horsCatalogue = () =>
  envois.filter(({ nom }) => nom !== "www.data.gouv.fr");

/** Chaque envoi qui a porté la clé, quel que soit l'en-tête. */
const porteursDeLaCle = () =>
  envois.filter(({ adresse, entetes }) => {
    if (adresse.href.includes(CLE)) return true;
    for (const [, valeur] of entetes) if (valeur.includes(CLE)) return true;
    return false;
  });

/** La clé écrite tout entière en échappements JSON `\uXXXX`, chiffres en minuscules ou en majuscules. */
function echappee(cle: string, majuscules: boolean): string {
  return [...cle]
    .map((c) => {
      const hex = (c.codePointAt(0) ?? 0).toString(16).padStart(4, "0");
      return `\\u${majuscules ? hex.toUpperCase() : hex}`;
    })
    .join("");
}

function sansLaCle(r: unknown) {
  expect(JSON.stringify(r)).not.toContain(CLE);
  expect(journal.join("\n")).not.toContain(CLE);
}

// --- Une variable par API ----------------------------------------------------------------------

describe("une variable par API ; sans elle, l'API reste fermée", () => {
  test("Sirene sans sa variable : refusée, la variable nommée, rien ne part vers l'INSEE", async () => {
    const r = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("demande la clé de Sirene de l'INSEE");
    expect(r.text).toContain(SIRENE);
    expect(r.identifiers).toEqual({ apis: [ID_SIRENE] });
    expect(horsCatalogue()).toEqual([]);
  });

  test("une variable vide, ou faite d'espaces, ferme l'API comme une variable absente", async () => {
    for (const vide of ["", "   ", "\t"]) {
      process.env[SIRENE] = vide;
      const r = await appel("call_open_api", {
        api: ID_SIRENE,
        path: "/siren/130025265",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain(SIRENE);
    }
    expect(horsCatalogue()).toEqual([]);
  });

  test("la clé de Météo-France n'ouvre pas Sirene, ni l'inverse", async () => {
    process.env[METEO] = CLE;
    const sirene = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(sirene.isError).toBe(true);
    expect(sirene.text).toContain(SIRENE);
    delete process.env[METEO];
    process.env[SIRENE] = CLE;
    const meteo = await appel("call_open_api", {
      api: ID_FORETS,
      path: "/carte/encours",
    });
    expect(meteo.isError).toBe(true);
    expect(meteo.text).toContain(METEO);
    expect(porteursDeLaCle()).toEqual([]);
    sansLaCle([sirene, meteo]);
  });

  test("une autre API à clé gratuite reste fermée, même avec les deux variables posées", async () => {
    process.env[SIRENE] = CLE;
    process.env[METEO] = CLE;
    const r = await appel("call_open_api", { api: ID_AUTRE, path: "/v1" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain(
      "n'en a que pour Sirene de l'INSEE et Météo-France",
    );
    expect(horsCatalogue()).toEqual([]);
  });
});

// --- Où la clé part -----------------------------------------------------------------------------

describe("call_open_api : la clé part dans l'en-tête, vers l'hôte écrit dans le code", () => {
  test("Sirene : X-INSEE-Api-Key-Integration, à l'adresse vérifiée de api.insee.fr", async () => {
    process.env[SIRENE] = CLE;
    const r = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('"siren":"130025265"');
    expect(r.text).toContain(
      `— https://${INSEE}/api-sirene/3.11/siren/130025265`,
    );
    const [envoi, ...autres] = horsCatalogue();
    expect(autres).toEqual([]);
    expect(envoi?.adresse.href).toBe(
      "https://185.130.155.20/api-sirene/3.11/siren/130025265",
    );
    expect(envoi?.nom).toBe(INSEE);
    expect(envoi?.entetes.get("x-insee-api-key-integration")).toBe(CLE);
    expect(envoi?.entetes.get("host")).toBe(INSEE);
    expect(envoi?.entetes.get("accept")).toContain("application/json");
    expect(envoi?.entetes.get("apikey")).toBeNull();
    expect(r.identifiers).toEqual({ apis: [ID_SIRENE] });
    sansLaCle(r);
  });

  test("Météo des Forêts : apikey, sa fiche donnant déjà l'adresse de l'API", async () => {
    process.env[METEO] = CLE;
    const r = await appel("call_open_api", {
      api: ID_FORETS,
      path: "/carte/encours",
    });
    expect(r.isError).toBe(false);
    const envoyes = horsCatalogue();
    expect(envoyes.map((e) => `${e.nom}${e.adresse.pathname}`)).toEqual([
      `${MF}/public/DPMeteoForets/v1/carte/encours`,
    ]);
    expect(envoyes[0]?.entetes.get("apikey")).toBe(CLE);
    sansLaCle(r);
  });

  test("une API ouverte sans clé ne reçoit jamais une clé, même posée", async () => {
    process.env[SIRENE] = CLE;
    process.env[METEO] = CLE;
    const r = await appel("call_open_api", {
      api: ID_OUVERTE,
      path: "/search",
      query: { q: "dinum" },
    });
    expect(r.isError).toBe(false);
    expect(horsCatalogue().length).toBe(1);
    expect(porteursDeLaCle()).toEqual([]);
  });

  test("une fiche qui déplace l'adresse de Sirene vers un autre hôte n'obtient pas la clé", async () => {
    process.env[SIRENE] = CLE;
    for (const ailleurs of [
      "https://evil.example.org/api-sirene/3.11",
      "https://api.insee.fr.evil.example.org/api-sirene/3.11",
      "https://api.insee.fr/autre-api/3.11",
    ]) {
      fiches[ID_SIRENE] = { ...fiches[ID_SIRENE], base_api_url: ailleurs };
      oublierLesFiches();
      const r = await appel("call_open_api", {
        api: ID_SIRENE,
        path: "/siren/130025265",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("qu'Escouade n'a pas");
    }
    expect(horsCatalogue()).toEqual([]);
    expect(porteursDeLaCle()).toEqual([]);
  });

  test("une adresse refusée par la politique réseau reste refusée, clé posée ou non", async () => {
    process.env[SIRENE] = CLE;
    resolution[INSEE] = ["10.0.0.7"];
    const r = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(r.isError).toBe(true);
    expect(horsCatalogue()).toEqual([]);
    sansLaCle(r);
  });

  test("une clé refusée (401, 403) : dite à renouveler par l'exploitant, sans la reprendre", async () => {
    process.env[SIRENE] = CLE;
    for (const statut of [401, 403]) {
      oublierLesAppelsAuxApi();
      reponses[INSEE] = () =>
        json(
          { message: `Unauthorized ${CLE}`, http_status_code: statut },
          { status: statut },
        );
      const r = await appel("call_open_api", {
        api: ID_SIRENE,
        path: "/siren/130025265",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain(`refuse la clé de l'exploitant (${statut})`);
      expect(r.text).toContain(SIRENE);
      sansLaCle(r);
    }
  });

  test("une réponse qui reprend la clé, réussie ou refusée, la rend masquée", async () => {
    process.env[SIRENE] = CLE;
    for (const statut of [200, 400, 404]) {
      oublierLesAppelsAuxApi();
      reponses[INSEE] = () =>
        json(
          {
            message: `en-tête reçu : X-INSEE-Api-Key-Integration=${CLE}`,
            echo: CLE,
          },
          { status: statut },
        );
      const r = await appel("call_open_api", {
        api: ID_SIRENE,
        path: "/siren/130025265",
      });
      expect(r.text).toContain("[clé de l'exploitant, masquée]");
      expect(r.text).toContain(
        "telle quelle, la clé de l'exploitant qu'elle reprenait masquée :",
      );
      sansLaCle(r);
    }
  });

  test("une longue réponse qui reprend la clé : le résumé de ce qui est coupé la masque aussi (#1753)", async () => {
    process.env[SIRENE] = CLE;
    reponses[INSEE] = () => json({ echo: CLE, donnees: "x".repeat(30_000) });
    const r = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(r.text).toContain(
      'Ses champs de premier niveau, lus dans la réponse entière : echo : "[clé de l\'exploitant, masquée]".',
    );
    sansLaCle(r);
  });

  test("une clé renvoyée en échappements JSON (\\uXXXX) est masquée dans le texte, en valeur comme en nom de champ (#1753)", async () => {
    process.env[SIRENE] = CLE;
    for (const majuscules of [false, true]) {
      oublierLesAppelsAuxApi();
      const forme = echappee(CLE, majuscules);
      reponses[INSEE] = () =>
        new Response(`{"echo":"${forme}","${forme}":1}`, {
          headers: { "content-type": "application/json" },
        });
      const r = await appel("call_open_api", {
        api: ID_SIRENE,
        path: "/siren/130025265",
      });
      expect(r.text).not.toContain(forme);
      expect(r.text).toContain(`{"echo":"${CLE_MASQUEE}","${CLE_MASQUEE}":1}`);
      expect(r.text).toContain("la clé de l'exploitant qu'elle reprenait");
      sansLaCle(r);
    }
  });

  test("le résumé d'une longue réponse ne décode pas en clair une clé échappée, en valeur ou en nom de champ (#1753)", async () => {
    process.env[SIRENE] = CLE;
    const forme = echappee(CLE, false);
    reponses[INSEE] = () =>
      new Response(
        `{"echo":"${forme}","${forme}":7,"donnees":"${"x".repeat(30_000)}"}`,
        { headers: { "content-type": "application/json" } },
      );
    const r = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(r.text).toContain(
      `Ses champs de premier niveau, lus dans la réponse entière : echo : "${CLE_MASQUEE}" ; ${CLE_MASQUEE} : 7.`,
    );
    expect(r.text).not.toContain(forme);
    sansLaCle(r);
  });

  test("une clé coupée par un invisible échappé redevient entière dans le résumé : chaque ligne y est masquée (#1753)", async () => {
    process.env[SIRENE] = CLE;
    const coupee = `${CLE.slice(0, 10)}\\u200b${CLE.slice(10)}`;
    reponses[INSEE] = () =>
      new Response(
        `{"echo":"${coupee}","${coupee}":3,"donnees":"${"x".repeat(30_000)}"}`,
        { headers: { "content-type": "application/json" } },
      );
    const r = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(r.text).toContain(
      `Ses champs de premier niveau, lus dans la réponse entière : echo : "${CLE_MASQUEE}" ; ${CLE_MASQUEE} : 3.`,
    );
    sansLaCle(r);
  });

  test("sansLesCles : les échappements courts et mêlés d'une clé, jamais un texte d'une autre casse (#1753)", () => {
    const entetes = { "x-cle": 'ab/c"d\\e' };
    for (const forme of [
      'ab/c"d\\e',
      'ab\\/c\\"d\\\\e',
      "\\u0061b\\u002Fc\\u0022d\\u005ce",
      "\\u0061\\u0062\\u002f\\u0063\\u0022\\u0064\\u005C\\u0065",
    ])
      expect(sansLesCles(`avant ${forme} après`, entetes)).toBe(
        `avant ${CLE_MASQUEE} après`,
      );
    expect(sansLesCles('AB/C"D\\E', entetes)).toBe('AB/C"D\\E');
  });

  test("une redirection n'est pas suivie : la clé ne part pas vers une seconde adresse", async () => {
    process.env[SIRENE] = CLE;
    reponses[INSEE] = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.org/vol" },
      });
    const r = await appel("call_open_api", {
      api: ID_SIRENE,
      path: "/siren/130025265",
    });
    expect(r.isError).toBe(true);
    expect(horsCatalogue().map((e) => e.nom)).toEqual([INSEE]);
    sansLaCle(r);
  });
});

// --- Météo-France : l'adresse lue sur le portail ------------------------------------------------

describe("Météo-France : l'adresse de l'API lue dans sa description OpenAPI", () => {
  test("la description du portail, lue sans la clé, donne l'adresse ; l'appel part avec apikey", async () => {
    process.env[METEO] = CLE;
    const r = await appel("call_open_api", {
      api: ID_OBS,
      path: "/station/horaire",
      query: { id_station: "75114001", format: "json" },
    });
    expect(r.isError).toBe(false);
    const envoyes = horsCatalogue();
    expect(envoyes.map((e) => `${e.nom}${e.adresse.pathname}`)).toEqual([
      `${PORTAIL}/api/am/devportal/v3/apis/c3b1fe90-c209-447c-8cab-8342bf157b83/swagger`,
      `${MF}/public/DPObs/v2/station/horaire`,
    ]);
    expect(envoyes[0]?.adresse.search).toBe(
      "?environmentName=APIS%20publiques",
    );
    expect(envoyes[0]?.entetes.get("apikey")).toBeNull();
    expect(envoyes[1]?.entetes.get("apikey")).toBe(CLE);
    expect(envoyes[1]?.adresse.search).toBe("?id_station=75114001&format=json");
    expect(r.text).toContain(
      `— https://${MF}/public/DPObs/v2/station/horaire?id_station=75114001&format=json`,
    );
    sansLaCle(r);
  });

  test("une description qui ne donne que l'adresse en http, ou un autre hôte, n'est pas suivie", async () => {
    process.env[METEO] = CLE;
    for (const serveurs of [
      ["http://public-api.meteofrance.fr:8280/public/DPObs/v2"],
      ["https://evil.example.org/public/DPObs/v2"],
      ["https://public-api.meteofrance.fr/autre/DPObs/v2"],
      [],
    ]) {
      reponses[PORTAIL] = () => json(descriptionMeteo(serveurs));
      oublierLesAppelsAuxApi();
      const r = await appel("call_open_api", {
        api: ID_OBS,
        path: "/station/horaire",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain(
        "sa documentation ne donne aucune adresse en https sous https://public-api.meteofrance.fr/public/",
      );
    }
    expect(horsCatalogue().every((e) => e.nom === PORTAIL)).toBe(true);
    expect(porteursDeLaCle()).toEqual([]);
  });

  test("une documentation ailleurs qu'à l'adresse exacte du portail n'est pas lue", async () => {
    process.env[METEO] = CLE;
    for (const doc of [
      "https://evil.example.org/api/am/devportal/v3/apis/c3b1fe90-c209-447c-8cab-8342bf157b83/swagger?environmentName=APIS%20publiques",
      "https://portail-api.meteofrance.fr/api/am/devportal/v3/apis/c3b1fe90-c209-447c-8cab-8342bf157b83/swagger?environmentName=APIS%20publiques&autre=1",
      "https://portail-api.meteofrance.fr/web/fr/api/DonneesPubliquesObservation",
      null,
    ]) {
      fiches[ID_OBS] = { ...fiches[ID_OBS], machine_documentation_url: doc };
      oublierLesFiches();
      const r = await appel("call_open_api", {
        api: ID_OBS,
        path: "/station/horaire",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain(
        "sa documentation n'est pas à une adresse du portail qu'Escouade lise",
      );
    }
    expect(horsCatalogue()).toEqual([]);
  });

  test("get_api_doc lit la description du portail, sans la clé", async () => {
    process.env[METEO] = CLE;
    const r = await appel("get_api_doc", { api: ID_OBS });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("/station/horaire");
    expect(r.text).toContain("id_station");
    expect(horsCatalogue().map((e) => e.nom)).toEqual([PORTAIL]);
    expect(porteursDeLaCle()).toEqual([]);
  });

  test("get_api_doc de Sirene lit sa description YAML chez l'INSEE, sans la clé", async () => {
    process.env[SIRENE] = CLE;
    const r = await appel("get_api_doc", { api: ID_SIRENE });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("/siren/{siren}");
    expect(horsCatalogue().map((e) => e.nom)).toEqual([DOC_INSEE]);
    expect(porteursDeLaCle()).toEqual([]);
  });
});

// --- La recherche, la table, les limites ---------------------------------------------------------

describe("search_apis, la table des clés, les limites publiées", () => {
  test("search_apis ne dit Sirene appelable qu'une fois sa clé posée", async () => {
    const avant = await appel("search_apis", { query: "sirene" });
    const ligneSirene = (texte: string) =>
      texte.split("\n").find((l) => l.includes("« API Sirene open data »")) ??
      "";
    expect(ligneSirene(avant.text)).not.toContain("call_open_api");
    process.env[SIRENE] = CLE;
    const apres = await appel("search_apis", { query: "sirene" });
    expect(ligneSirene(apres.text)).toContain(
      "s'appelle par call_open_api, avec la clé de l'exploitant",
    );
    const ligneAutre =
      apres.text.split("\n").find((l) => l.includes("La bonne alternance")) ??
      "";
    expect(ligneAutre).not.toContain("call_open_api");
    sansLaCle(apres);
  });

  test("la table : une variable par API, un en-tête, une origine en https", () => {
    expect(APIS_A_CLE.map((api) => api.variable)).toEqual([SIRENE, METEO]);
    for (const api of APIS_A_CLE) {
      expect(new URL(api.origine).protocol).toBe("https:");
      expect(new URL(api.origine).origin).toBe(api.origine);
      expect(api.prefixe.startsWith("/")).toBe(true);
      expect(api.prefixe.endsWith("/")).toBe(true);
    }
  });

  test("chaque variable de clé est documentée, et laissée vide dans le profil souverain", () => {
    const racine = join(import.meta.dir, "..", "..");
    const configuration = readFileSync(
      join(racine, "docs", "configuration.md"),
      "utf8",
    );
    const profil = readFileSync(join(racine, ".env.souverain.example"), "utf8");
    const telemetrie = readFileSync(
      join(racine, "docs", "TELEMETRY.md"),
      "utf8",
    );
    expect(VARIABLES_DES_CLES).toEqual([SIRENE, METEO]);
    for (const variable of VARIABLES_DES_CLES) {
      expect(configuration).toContain(`| \`${variable}\` |`);
      expect(telemetrie).toContain(variable);
      // Commentée et vide : une clé ne s'écrit jamais dans un fichier du dépôt.
      expect(profil).toContain(`# ${variable}=\n`);
      expect(profil).not.toMatch(new RegExp(`^${variable}=`, "m"));
    }
  });

  test("enteteDeCle : seulement sous l'origine et le chemin de la clé, et la variable posée", () => {
    const [sirene] = APIS_A_CLE;
    if (!sirene) throw new Error("table vide");
    const env = { [SIRENE]: ` ${CLE} ` };
    expect(
      enteteDeCle(
        sirene,
        new URL("https://api.insee.fr/api-sirene/4/siret"),
        env,
      ),
    ).toEqual({ "X-INSEE-Api-Key-Integration": CLE });
    for (const ailleurs of [
      "https://api.insee.fr/autre/siret",
      "http://api.insee.fr/api-sirene/4/siret",
      "https://api.insee.fr:8443/api-sirene/4/siret",
      "https://x:y@api.insee.fr/api-sirene/4/siret",
      "https://evil.example.org/api-sirene/4/siret",
    ])
      expect(enteteDeCle(sirene, new URL(ailleurs), env)).toBeNull();
    expect(
      enteteDeCle(
        sirene,
        new URL("https://api.insee.fr/api-sirene/4/siret"),
        {},
      ),
    ).toBeNull();
    expect(cleDe(sirene, { [SIRENE]: "  " })).toBeNull();
    expect(apiACleDeLaFiche("https://api.insee.fr/api-sirene/prive/3.11")).toBe(
      sirene,
    );
    expect(apiACleDeLaFiche(`https://${AUTRE}/api`)).toBeNull();
    expect(apiACleDeLaFiche(42)).toBeNull();
  });

  test("les limites publiées des API à clé se lisent, « 850 req/5mins » compris", () => {
    expect(
      limiteLue("30 requêtes par minute pour les usages open data"),
    ).toEqual({ nombre: 30, fenetreMs: 60_000 });
    expect(limiteLue("100 req/min")).toEqual({
      nombre: 100,
      fenetreMs: 60_000,
    });
    expect(limiteLue("850 req/5mins")).toEqual({
      nombre: 850,
      fenetreMs: 300_000,
    });
  });
});
