// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #8 : le rappel par sens, sans base. Ses réglages, ce qui part chez le fournisseur et où, la lecture
 * de sa réponse, et le branchement dans `index.ts`.
 *
 * L'essentiel : aucun appel ne part ailleurs qu'à `OPENAI_BASE_URL` suivie de `/embeddings`, avec
 * la clé des modèles, et rien ne part quand la configuration manque, ne vaut rien, ou que
 * `MEMOIRE_RAPPEL_PAR_SENS=coupe`.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadConfig } from "../src/config";
import { EMBEDDING_DIMENSIONS } from "../src/memory/dimension";
import {
  createRappelParSens,
  lireReglagesRappelParSens,
  lireVecteurs,
  MODELE_PAR_DEFAUT,
  PAUSE_RECHERCHE_MS,
  vectoriseurDuFournisseur,
} from "../src/memory/rappel-par-sens";
import type { Database } from "../src/db/client";
import { testEnvironment } from "./support/environment";
import { stripComments } from "./support/source-scan";

const ALBERT = {
  OPENAI_BASE_URL: "https://albert.api.etalab.gouv.fr/v1",
  OPENAI_API_KEY: "cle-albert-de-test",
};

const vecteur = (valeur = 0.5) =>
  new Array<number>(EMBEDDING_DIMENSIONS).fill(valeur);

type Requete = { adresse: string; init: RequestInit | undefined };

/** Un faux réseau : note chaque requête, et répond ce qu'on lui dit. */
function reseau(repondre: (requete: Requete) => Response | Promise<Response>) {
  const requetes: Requete[] = [];
  const appeler = (async (
    adresse: string | URL | Request,
    init?: RequestInit,
  ) => {
    const requete = { adresse: String(adresse), init };
    requetes.push(requete);
    return repondre(requete);
  }) as typeof fetch;
  return { requetes, appeler };
}

/** Une réponse au format d'Albert, un vecteur par texte reçu. */
function vecteursPourChaqueTexte({ init }: Requete): Response {
  const { input } = JSON.parse(String(init?.body)) as { input: string[] };
  return Response.json({
    object: "list",
    data: input.map((_, index) => ({
      object: "embedding",
      index,
      embedding: vecteur(),
    })),
    model: MODELE_PAR_DEFAUT,
  });
}

describe("#8 : les réglages du rappel par sens", () => {
  test("actif par défaut, avec le modèle d'embeddings d'Albert", () => {
    expect(lireReglagesRappelParSens({})).toEqual({
      actif: true,
      modele: "openweight-embeddings",
    });
    expect(loadConfig(testEnvironment()).memoireRappelParSens).toEqual({
      actif: true,
      modele: "openweight-embeddings",
    });
  });

  test("coupe, et un autre modèle, se règlent par l'environnement", () => {
    expect(
      lireReglagesRappelParSens({
        MEMOIRE_RAPPEL_PAR_SENS: "coupe",
        MEMOIRE_MODELE_EMBEDDINGS: " un-autre-modele ",
      }),
    ).toEqual({ actif: false, modele: "un-autre-modele" });
    expect(
      lireReglagesRappelParSens({
        MEMOIRE_RAPPEL_PAR_SENS: "actif",
        MEMOIRE_MODELE_EMBEDDINGS: "",
      }),
    ).toEqual({ actif: true, modele: "openweight-embeddings" });
  });

  test("une valeur inconnue refuse le démarrage : `off` écrit pour couper ne laisse rien partir", () => {
    for (const valeur of ["off", "false", "0", "Coupe"])
      expect(() =>
        loadConfig(testEnvironment({ MEMOIRE_RAPPEL_PAR_SENS: valeur })),
      ).toThrow(
        `La valeur « ${valeur} » de MEMOIRE_RAPPEL_PAR_SENS n'est pas reconnue : les valeurs admises sont actif et coupe.`,
      );
    expect(() =>
      lireReglagesRappelParSens({ MEMOIRE_MODELE_EMBEDDINGS: "deux mots" }),
    ).toThrow("MEMOIRE_MODELE_EMBEDDINGS doit nommer un modèle");
  });
});

describe("#8 : ce qui part chez le fournisseur, et où", () => {
  test("un seul appel, à OPENAI_BASE_URL/embeddings, avec la clé des modèles, et seulement les textes", async () => {
    const { requetes, appeler } = reseau(vecteursPourChaqueTexte);
    const vectoriseur = vectoriseurDuFournisseur({
      reglages: { actif: true, modele: MODELE_PAR_DEFAUT },
      environment: ALBERT,
      fetch: appeler,
    });
    expect(vectoriseur.fermeture()).toBeNull();
    const resultat = await vectoriseur.vectoriser(
      ["Mon chat s'appelle Tigre", "Le budget est voté en mars"],
      1_000,
    );
    expect(resultat).toEqual({ ok: true, vecteurs: [vecteur(), vecteur()] });
    expect(requetes).toHaveLength(1);
    const [requete] = requetes;
    expect(requete?.adresse).toBe(
      "https://albert.api.etalab.gouv.fr/v1/embeddings",
    );
    expect(requete?.init?.method).toBe("POST");
    expect(requete?.init?.redirect).toBe("manual");
    expect(new Headers(requete?.init?.headers).get("authorization")).toBe(
      "Bearer cle-albert-de-test",
    );
    expect(JSON.parse(String(requete?.init?.body))).toEqual({
      model: "openweight-embeddings",
      input: ["Mon chat s'appelle Tigre", "Le budget est voté en mars"],
      encoding_format: "float",
    });
  });

  test("le rappel, l'écriture et le rattrapage n'appellent que cette adresse", async () => {
    const { requetes, appeler } = reseau(vecteursPourChaqueTexte);
    const lignes = [{ id: "m1", content: "Un souvenir" }];
    // Une base qui rend une mémoire sans vecteur, puis plus rien : assez pour un passage.
    let rendues = 0;
    const chaine = {
      from: () => chaine,
      where: () => chaine,
      orderBy: () => chaine,
      limit: async () => (rendues++ === 0 ? lignes : []),
      set: () => chaine,
      returning: async () => [{ id: "m1" }],
    };
    const database = {
      select: () => chaine,
      update: () => chaine,
    } as unknown as Database;
    const rappel = createRappelParSens({
      database,
      vectoriseur: vectoriseurDuFournisseur({
        reglages: { actif: true, modele: MODELE_PAR_DEFAUT },
        environment: ALBERT,
        fetch: appeler,
      }),
      journal: () => {},
    });
    expect(await rappel.vecteurDeRecherche("budget")).toEqual({
      vecteur: vecteur(),
      modele: MODELE_PAR_DEFAUT,
    });
    expect((await rappel.rattraper()).calcules).toBe(1);
    rendues = 0;
    rappel.apresEcriture(["m1"]);
    await rappel.calculsTermines();
    expect(requetes.length).toBeGreaterThanOrEqual(3);
    expect(new Set(requetes.map((requete) => requete.adresse))).toEqual(
      new Set(["https://albert.api.etalab.gouv.fr/v1/embeddings"]),
    );
  });

  test("sans `fetch` donné, comme dans index.ts : le fetch du processus, vers la même adresse seulement", async () => {
    const { requetes, appeler } = reseau(vecteursPourChaqueTexte);
    const original = globalThis.fetch;
    globalThis.fetch = appeler;
    try {
      const vectoriseur = vectoriseurDuFournisseur({
        reglages: { actif: true, modele: MODELE_PAR_DEFAUT },
        environment: ALBERT,
      });
      expect((await vectoriseur.vectoriser(["Un souvenir"], 1_000)).ok).toBe(
        true,
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(requetes.map((requete) => requete.adresse)).toEqual([
      "https://albert.api.etalab.gouv.fr/v1/embeddings",
    ]);
  });

  test("rien ne part sans clé, sans adresse, sur une adresse refusée, ou coupé", async () => {
    const { requetes, appeler } = reseau(vecteursPourChaqueTexte);
    const cas: [Record<string, string>, boolean, string][] = [
      [{ OPENAI_BASE_URL: ALBERT.OPENAI_BASE_URL }, true, "OPENAI_API_KEY"],
      [{ OPENAI_API_KEY: ALBERT.OPENAI_API_KEY }, true, "OPENAI_BASE_URL"],
      // Du http, hors de MCP_ALLOWED_HOSTS : la clé partirait en clair.
      [
        { ...ALBERT, OPENAI_BASE_URL: "http://albert.interne.test/v1" },
        true,
        "MCP_ALLOWED_HOSTS",
      ],
      // L'adresse qui garde les identifiants du cloud.
      [
        { ...ALBERT, OPENAI_BASE_URL: "https://169.254.169.254/v1" },
        true,
        "identifiants du cloud",
      ],
      [ALBERT, false, "MEMOIRE_RAPPEL_PAR_SENS=coupe"],
    ];
    for (const [environment, actif, cause] of cas) {
      const vectoriseur = vectoriseurDuFournisseur({
        reglages: { actif, modele: MODELE_PAR_DEFAUT },
        environment,
        fetch: appeler,
      });
      expect(vectoriseur.fermeture()).toContain(cause);
      const resultat = await vectoriseur.vectoriser(["Un souvenir"], 1_000);
      expect(resultat).toMatchObject({ ok: false, refusDuContenu: false });
    }
    expect(requetes).toEqual([]);
  });

  test("http vers un hôte nommé dans MCP_ALLOWED_HOSTS : admis, à cette adresse seulement", async () => {
    const { requetes, appeler } = reseau(vecteursPourChaqueTexte);
    const vectoriseur = vectoriseurDuFournisseur({
      reglages: { actif: true, modele: MODELE_PAR_DEFAUT },
      environment: {
        OPENAI_BASE_URL: "http://albert.interne.test:8000/v1/",
        OPENAI_API_KEY: "cle",
        MCP_ALLOWED_HOSTS: "albert.interne.test:8000",
      },
      fetch: appeler,
    });
    expect((await vectoriseur.vectoriser(["x"], 1_000)).ok).toBe(true);
    expect(requetes.map((requete) => requete.adresse)).toEqual([
      "http://albert.interne.test:8000/v1/embeddings",
    ]);
  });

  test("une redirection n'est pas suivie, avec le vrai fetch : le second serveur ne reçoit rien, ni la clé ni les textes", async () => {
    let recues = 0;
    const ailleurs = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        recues += 1;
        return Response.json({ object: "list", data: [] });
      },
    });
    const albert = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(null, {
          status: 307,
          headers: {
            location: `http://127.0.0.1:${ailleurs.port}/v1/embeddings`,
          },
        }),
    });
    try {
      const resultat = await vectoriseurDuFournisseur({
        reglages: { actif: true, modele: MODELE_PAR_DEFAUT },
        environment: {
          OPENAI_BASE_URL: `http://127.0.0.1:${albert.port}/v1`,
          OPENAI_API_KEY: "cle-albert-de-test",
          MCP_ALLOWED_HOSTS: "127.0.0.1",
        },
      }).vectoriser(["Un souvenir"], 5_000);
      expect(resultat).toMatchObject({
        ok: false,
        refusDuContenu: false,
        cause: expect.stringContaining("redirection"),
      });
      expect(recues).toBe(0);
    } finally {
      albert.stop(true);
      ailleurs.stop(true);
    }
  });
});

describe("#8 : les réponses du fournisseur", () => {
  const avec = (reponse: Response | (() => never)) =>
    vectoriseurDuFournisseur({
      reglages: { actif: true, modele: MODELE_PAR_DEFAUT },
      environment: ALBERT,
      fetch: (async () =>
        typeof reponse === "function"
          ? reponse()
          : reponse) as unknown as typeof fetch,
    }).vectoriser(["Un souvenir"], 1_000);

  test("400, 413 et 422 sont un refus de la requête, peut-être d'un texte ; le reste, une panne ; le statut suit", async () => {
    for (const statut of [400, 413, 422])
      expect(await avec(new Response("{}", { status: statut }))).toMatchObject({
        ok: false,
        statut,
        cause: expect.stringContaining(`(${statut})`),
        refusDuContenu: true,
      });
    for (const [statut, cause] of [
      [401, "refusé la clé"],
      [403, "refusé la clé"],
      [404, "ne connaît pas le modèle openweight-embeddings"],
      [429, "limite les requêtes"],
      [500, "répondu 500"],
      [503, "répondu 503"],
    ] as const)
      expect(await avec(new Response("{}", { status: statut }))).toMatchObject({
        ok: false,
        statut,
        refusDuContenu: false,
        cause: expect.stringContaining(cause),
      });
    expect(
      await avec(() => {
        throw Object.assign(new Error("délai"), { name: "TimeoutError" });
      }),
    ).toMatchObject({
      ok: false,
      cause: "Le fournisseur n'a pas répondu à temps.",
    });
    expect(
      await avec(new Response("pas du json", { status: 200 })),
    ).toMatchObject({ ok: false, refusDuContenu: false });
  });

  test("un vecteur par texte, dans l'ordre de leur index, de la bonne dimension", () => {
    const a = vecteur(0.1);
    const b = vecteur(0.2);
    expect(
      lireVecteurs(
        {
          data: [
            { index: 1, embedding: b },
            { index: 0, embedding: a },
          ],
        },
        2,
        "m",
      ),
    ).toEqual({ ok: true, vecteurs: [a, b] });
    for (const reponse of [
      {},
      { data: [{ index: 0, embedding: a }] },
      {
        data: [
          { index: 0, embedding: a },
          { index: 0, embedding: b },
        ],
      },
      {
        data: [
          { index: 0, embedding: a },
          { index: 2, embedding: b },
        ],
      },
      {
        data: [
          { index: 0, embedding: a },
          { index: 1, embedding: [...b.slice(1), "x"] },
        ],
      },
    ])
      expect(lireVecteurs(reponse, 2, "m").ok).toBe(false);
    expect(
      lireVecteurs(
        {
          data: [
            { index: 0, embedding: [0.1, 0.2] },
            { index: 1, embedding: [0.1, 0.2] },
          ],
        },
        2,
        "petit-modele",
      ),
    ).toEqual({
      ok: false,
      cause:
        "Le modèle petit-modele rend des vecteurs de 2 dimensions ; la mémoire en attend 1024. Choisissez un modèle de 1024 dimensions dans MEMOIRE_MODELE_EMBEDDINGS.",
    });
  });
});

describe("#8 : le branchement dans index.ts", () => {
  const source = Bun.file(resolve(import.meta.dir, "../src/index.ts"))
    .text()
    .then(stripComments);

  test("le magasin de la mémoire reçoit le rappel par sens du fournisseur des modèles", async () => {
    const texte = await source;
    expect(texte).toMatch(
      /const rappelParSens = createRappelParSens\(\{\s*database,\s*vectoriseur: vectoriseurDuFournisseur\(\{\s*reglages: config\.memoireRappelParSens,\s*\}\),\s*\}\);/,
    );
    expect(texte).toMatch(
      /createMemoryStore\(database, \{[^}]*\brappelParSens,?\s*\}\)/,
    );
  });

  test("le rattrapage tourne en tâche de fond, sans bloquer le démarrage, et s'arrête avec le serveur", async () => {
    const texte = await source;
    expect(texte).toMatch(
      /const rattrapageDesVecteurs = editionHasMemory\(config\.edition\)\s*\?\s*repeatAfterEach\(\s*async \(\) => \{\s*await rappelParSens\.rattraper\(\);\s*\},\s*RATTRAPAGE_TOUTES_LES_MS,\s*setTimeout,\s*RATTRAPAGE_PREMIER_MS,\s*\)/,
    );
    expect(texte).toContain("rattrapageDesVecteurs?.stop();");
    expect(texte).toContain("console.info(rappelParSens.etat());");
  });
});

describe("#8 : la pause des recherches (revue de fa7dc18)", () => {
  test("courte et fixe, ouverte seulement par une panne générale : réseau, délai, 401, 403, 429", async () => {
    let horloge = 1_000;
    let repondre: (requete: Requete) => Response = () =>
      new Response("{}", { status: 503 });
    const { requetes, appeler } = reseau((requete) => repondre(requete));
    const journal: string[] = [];
    // Une recherche ne lit pas la base.
    const rappel = createRappelParSens({
      database: {} as Database,
      vectoriseur: vectoriseurDuFournisseur({
        reglages: { actif: true, modele: MODELE_PAR_DEFAUT },
        environment: ALBERT,
        fetch: appeler,
      }),
      journal: (ligne) => journal.push(ligne),
      maintenant: () => horloge,
    });

    // 503, 404, 400, 422 : cette recherche se fait par mots, la suivante essaie de nouveau.
    for (const statut of [503, 404, 400, 422]) {
      repondre = () => new Response("{}", { status: statut });
      const avant = requetes.length;
      expect(await rappel.vecteurDeRecherche("budget")).toBeNull();
      expect(await rappel.vecteurDeRecherche("budget")).toBeNull();
      expect(requetes.length - avant).toBe(2);
    }
    // Le journal ne le dit qu'une fois par minute.
    expect(journal).toHaveLength(1);
    expect(JSON.parse(journal[0] ?? "{}")).toMatchObject({
      etat: "indisponible",
      operation: "rappel",
      statut: 503,
      pauseSecondes: 0,
    });

    // Une panne générale : une pause d'une minute, où rien ne part, et qui ne s'allonge pas.
    for (const [statut, panne] of [
      [401, () => new Response("{}", { status: 401 })],
      [403, () => new Response("{}", { status: 403 })],
      [429, () => new Response("{}", { status: 429 })],
      [
        null,
        () => {
          throw new TypeError("fetch failed");
        },
      ],
      [
        null,
        () => {
          throw Object.assign(new Error("délai"), { name: "TimeoutError" });
        },
      ],
    ] as const) {
      horloge += PAUSE_RECHERCHE_MS + 1;
      repondre = panne;
      const avant = requetes.length;
      expect(await rappel.vecteurDeRecherche("budget")).toBeNull();
      horloge += PAUSE_RECHERCHE_MS - 1;
      expect(await rappel.vecteurDeRecherche("budget")).toBeNull();
      expect(requetes.length - avant).toBe(1);
      expect(JSON.parse(journal.at(-1) ?? "{}")).toMatchObject({
        operation: "rappel",
        statut,
        pauseSecondes: PAUSE_RECHERCHE_MS / 1000,
      });
    }

    // La minute passée, la recherche repart, et retrouve son vecteur.
    horloge += PAUSE_RECHERCHE_MS + 1;
    repondre = vecteursPourChaqueTexte;
    expect(await rappel.vecteurDeRecherche("budget")).toEqual({
      vecteur: vecteur(),
      modele: MODELE_PAR_DEFAUT,
    });
  });
});
