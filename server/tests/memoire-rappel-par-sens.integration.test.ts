// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #8 : le rappel par sens des mémoires personnelles, sur Postgres et pgvector.
 *
 * Le fournisseur d'embeddings est remplacé par un faux déterministe : chaque mot d'une petite liste
 * de notions (le budget, les congés, les animaux) pointe vers une même dimension, et tout autre mot
 * ajoute un peu de bruit. « dépenses » est donc proche de « Le budget de la direction… » sans
 * partager un mot avec lui, ce que le rappel par mots ne trouve pas.
 *
 * Les autres fichiers de la suite écrivent dans la même base : le rattrapage passe aussi sur leurs
 * lignes. Les assertions ne portent que sur les lignes de ce fichier.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, users } from "../src/db/schema/core";
import { personalMemories } from "../src/db/schema/memory";
import { EMBEDDING_DIMENSIONS } from "../src/memory/dimension";
import {
  createRappelParSens,
  dureeDePause,
  ESSAIS_SEULS_PAR_PASSAGE,
  PAUSE_APRES_PANNE_MS,
  PAUSE_MAX_MS,
  PAUSE_RECHERCHE_MS,
  REFUS_AVANT_PANNE,
  TAILLE_LOT,
  type Vectoriseur,
  vectoriseurDuFournisseur,
} from "../src/memory/rappel-par-sens";
import { createMemoryStore } from "../src/memory/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `sens-${randomUUID()}`;
const owner = `${prefix}-owner`;
const other = `${prefix}-other`;
const bot = `${prefix}-bot`;
const otherBot = `${prefix}-other-bot`;

const NOTIONS: Record<string, number> = {
  budget: 0,
  finances: 0,
  financier: 0,
  dépenses: 0,
  crédits: 0,
  congé: 1,
  congés: 1,
  vacances: 1,
  août: 1,
  chat: 2,
  animal: 2,
  tigre: 2,
};

/** Une empreinte stable d'un mot, pour le bruit. */
function empreinte(mot: string): number {
  let h = 0;
  for (const c of mot) h = (h * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  return h;
}

/** Le vecteur du faux fournisseur : une notion par dimension, le reste en bruit faible. */
function vecteurDe(texte: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const mot of texte.toLowerCase().split(/[^\p{L}]+/u)) {
    if (!mot) continue;
    const notion = NOTIONS[mot];
    if (notion !== undefined) v[notion] = (v[notion] ?? 0) + 1;
    else {
      const i = 16 + (empreinte(mot) % (EMBEDDING_DIMENSIONS - 16));
      v[i] = (v[i] ?? 0) + 0.2;
    }
  }
  const norme = Math.hypot(...v) || 1;
  return v.map((x) => x / norme);
}

type Faux = Vectoriseur & { envois: string[][]; ferme: string | null };

/** Le faux fournisseur, qui note chaque envoi. `panne` et `refuse` simulent ses erreurs. */
function fauxVectoriseur(
  options: {
    modele?: string;
    panne?: (textes: string[]) => boolean;
    refuse?: (texte: string) => boolean;
    pendant?: (textes: string[]) => Promise<void>;
  } = {},
): Faux {
  const faux: Faux = {
    modele: options.modele ?? "faux-modele",
    envois: [],
    ferme: null,
    fermeture: () => faux.ferme,
    async vectoriser(textes) {
      faux.envois.push(textes);
      await options.pendant?.(textes);
      if (options.panne?.(textes))
        return { ok: false, cause: "Panne simulée.", refusDuContenu: false };
      if (textes.some((texte) => options.refuse?.(texte)))
        return { ok: false, cause: "Refus simulé.", refusDuContenu: true };
      return { ok: true, vecteurs: textes.map(vecteurDe) };
    },
  };
  return faux;
}

/** Le cosinus de deux vecteurs : 1 quand ils pointent dans le même sens. */
function cosinus(a: readonly number[], b: readonly number[]): number {
  let produit = 0;
  for (const [i, x] of a.entries()) produit += x * (b[i] ?? 0);
  return produit / (Math.hypot(...a) * Math.hypot(...b));
}

/** Le vecteur et le modèle d'une mémoire, relus en base. */
async function vecteurEnBase(id: string) {
  const [row] = await database
    .select({
      embedding: personalMemories.embedding,
      modele: personalMemories.embeddingModel,
    })
    .from(personalMemories)
    .where(eq(personalMemories.id, id));
  return row;
}

/** Le rattrapage jusqu'au bout : la base partagée peut porter des lignes d'autres fichiers. */
async function rattraperTout(rappel: ReturnType<typeof createRappelParSens>) {
  for (let passage = 0; passage < 20; passage++) {
    const rapport = await rappel.rattraper();
    if (rapport.arret !== null || rapport.calcules === 0) return rapport;
  }
  throw new Error("Le rattrapage ne finit pas.");
}

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: other, email: `${other}@example.test` },
  ]);
  await database.insert(agents).values([
    { id: bot, name: "Bot du sens", type: "built_in", configuration: {} },
    { id: otherBot, name: "Autre bot", type: "built_in", configuration: {} },
  ]);
});

afterAll(async () => {
  await database.delete(users).where(inArray(users.id, [owner, other]));
  await database.delete(agents).where(inArray(agents.id, [bot, otherBot]));
  await database.$client.close();
});

describe("#8 : le rappel par sens", () => {
  test("une recherche sans mot commun trouve la mémoire proche, en tête, et une seule fois", async () => {
    const faux = fauxVectoriseur();
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: () => {},
    });
    const store = createMemoryStore(database, { rappelParSens: rappel });
    const parMots = createMemoryStore(database);
    const budget = await store.create(owner, {
      content: "Le budget de la direction est voté en mars",
    });
    const chat = await store.create(owner, {
      content: "Mon chat s'appelle Tigre",
    });
    const conge = await store.create(owner, {
      content: "Je pars en congé du 3 au 14 août",
    });
    await rappel.calculsTermines();

    // Le calcul à l'écriture : chaque mémoire a son vecteur, du modèle configuré.
    for (const memoire of [budget, chat, conge]) {
      const lu = await vecteurEnBase(memoire.id);
      expect(lu?.modele).toBe("faux-modele");
      expect(lu?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
    }

    // Le rappel par mots seul ne trouve rien : aucun mot commun.
    expect(await parMots.retrieve(owner, [], "dépenses")).toEqual([]);

    const trouves = await store.retrieve(owner, [], "dépenses");
    expect(trouves[0]?.id).toBe(budget.id);
    // Le vecteur ne sort pas du magasin.
    expect(trouves[0]).not.toHaveProperty("embedding");
    expect(trouves[0]).not.toHaveProperty("embeddingModel");
    expect((await store.list(owner))[0]).not.toHaveProperty("embedding");

    // Trouvée par mots et par sens, la mémoire ne revient qu'une fois, en tête.
    const deuxFois = await store.retrieve(owner, [], "budget");
    expect(deuxFois[0]?.id).toBe(budget.id);
    expect(deuxFois.filter((row) => row.id === budget.id)).toHaveLength(1);
    expect(new Set(deuxFois.map((row) => row.id)).size).toBe(deuxFois.length);

    // Le texte de la recherche est parti pour son vecteur, seul.
    expect(faux.envois).toContainEqual(["dépenses"]);

    // Sans recherche, rien ne part : le contexte du tour garde les plus récentes.
    const avant = faux.envois.length;
    await store.retrieve(owner, []);
    expect(faux.envois).toHaveLength(avant);
  });

  test("isolation : ni la mémoire d'une autre personne, ni celle d'un autre collègue IA, ni une mémoire oubliée ou éteinte", async () => {
    const marque = randomUUID().slice(0, 8);
    const faux = fauxVectoriseur();
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: () => {},
    });
    const store = createMemoryStore(database, { rappelParSens: rappel });
    const proche = (qui: string) =>
      `Les dépenses et le budget financier ${qui} ${marque}`;
    const autrePersonne = await store.create(other, {
      content: proche("de l'autre personne"),
    });
    const autreCollegue = await store.formMemory(owner, {
      agentId: otherBot,
      content: proche("vu par l'autre collègue"),
      sourceApp: "Docs",
    });
    const ceCollegue = await store.formMemory(owner, {
      agentId: bot,
      content: proche("vu par ce collègue"),
      sourceApp: "Docs",
    });
    const oubliee = await store.create(owner, {
      content: proche("oubliée"),
    });
    const eteinte = await store.create(owner, {
      content: proche("éteinte"),
      enabled: false,
    });
    await rappel.calculsTermines();
    expect((await vecteurEnBase(oubliee.id))?.modele).toBe("faux-modele");
    await store.remove(owner, oubliee.id);

    // Oubliée, la mémoire perd son vecteur avec son texte, et le rattrapage ne lui en rend pas.
    expect(await vecteurEnBase(oubliee.id)).toEqual({
      embedding: null,
      modele: null,
    });
    await rattraperTout(rappel);
    expect(await vecteurEnBase(oubliee.id)).toEqual({
      embedding: null,
      modele: null,
    });
    // Éteinte, son texte n'est pas parti.
    expect(faux.envois.flat()).not.toContain(proche("éteinte"));
    // La mémoire de l'autre personne a bien son vecteur : elle serait la plus proche de toutes.
    expect((await vecteurEnBase(autrePersonne.id))?.embedding).toHaveLength(
      EMBEDDING_DIMENSIONS,
    );

    const interdits = [
      autrePersonne.id,
      autreCollegue.id,
      oubliee.id,
      eteinte.id,
    ];
    // Ce collègue IA : ses propres observations, jamais celles d'un autre.
    const pourCeCollegue = (
      await store.retrieve(owner, [], "dépenses", {
        botId: bot,
        heldServerIds: new Set(),
      })
    ).map((row) => row.id);
    expect(pourCeCollegue).toContain(ceCollegue.id);
    for (const id of interdits) expect(pourCeCollegue).not.toContain(id);

    // Sans collègue IA nommé, aucune observation.
    const sansCollegue = (await store.retrieve(owner, [], "dépenses")).map(
      (row) => row.id,
    );
    expect(sansCollegue).not.toContain(ceCollegue.id);
    for (const id of interdits) expect(sansCollegue).not.toContain(id);

    // L'autre personne ne retrouve que la sienne.
    const pourLAutre = (await store.retrieve(other, [], "dépenses")).map(
      (row) => row.id,
    );
    expect(pourLAutre).toEqual([autrePersonne.id]);
  });

  test("le vecteur suit le texte : modifié, il est recalculé ; changé pendant le calcul, il n'est pas écrit", async () => {
    let changer: (() => Promise<void>) | null = null;
    const faux = fauxVectoriseur({
      pendant: async () => {
        const action = changer;
        changer = null;
        await action?.();
      },
    });
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: () => {},
    });
    const store = createMemoryStore(database, { rappelParSens: rappel });
    const memoire = await store.create(owner, {
      content: "Mon chat s'appelle Tigre",
    });
    await rappel.calculsTermines();
    await store.update(owner, memoire.id, {
      content: "Le budget est voté en mars",
    });
    await rappel.calculsTermines();
    const recalcule = (await vecteurEnBase(memoire.id))?.embedding ?? [];
    expect(
      cosinus(recalcule, vecteurDe("Le budget est voté en mars")),
    ).toBeGreaterThan(0.9999);

    // Le texte change pendant que son vecteur est calculé : le vecteur de l'ancien texte n'est pas
    // écrit.
    changer = async () => {
      await database
        .update(personalMemories)
        .set({ content: "Un tout autre texte", embedding: null })
        .where(eq(personalMemories.id, memoire.id));
    };
    await database
      .update(personalMemories)
      .set({ embedding: null, embeddingModel: null })
      .where(eq(personalMemories.id, memoire.id));
    rappel.apresEcriture([memoire.id]);
    await rappel.calculsTermines();
    expect(await vecteurEnBase(memoire.id)).toEqual({
      embedding: null,
      modele: null,
    });
  });

  test("une source resynchronisée garde le vecteur d'un texte inchangé et recalcule celui d'un texte remplacé", async () => {
    const faux = fauxVectoriseur();
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: () => {},
    });
    const store = createMemoryStore(database, { rappelParSens: rappel });
    const source = await store.createSource(owner, {
      agentId: bot,
      toolRef: `${prefix}/lire`,
      title: "Source du sens",
      args: {},
    });
    const record = (id: string, content: string, digest: string) => ({
      externalId: id,
      content,
      provenance: "Banc du sens",
      digest,
    });
    await store.completeSync(owner, source.id, [
      record("stable", "Le budget est voté en mars", "d1"),
      record("change", "Mon chat s'appelle Tigre", "d2"),
    ]);
    await rappel.calculsTermines();
    const [stable] = await database
      .select({ id: personalMemories.id })
      .from(personalMemories)
      .where(
        sql`${personalMemories.sourceId} = ${source.id} AND ${personalMemories.externalId} = 'stable'`,
      );
    expect(stable).toBeDefined();
    const envoisAvant = faux.envois.flat().length;

    await store.completeSync(owner, source.id, [
      // Même texte, autre empreinte : la ligne est réécrite, le vecteur reste.
      record("stable", "Le budget est voté en mars", "d1-bis"),
      record("change", "Je pars en congé en août", "d3"),
    ]);
    await rappel.calculsTermines();
    expect(faux.envois.flat().slice(envoisAvant)).toEqual([
      "Je pars en congé en août",
    ]);
    const [change] = await database
      .select({ id: personalMemories.id })
      .from(personalMemories)
      .where(
        sql`${personalMemories.sourceId} = ${source.id} AND ${personalMemories.externalId} = 'change'`,
      );
    expect((await vecteurEnBase(change?.id ?? ""))?.modele).toBe("faux-modele");
    // Le nouveau texte de la source se retrouve par sens (la mémoire du premier test parle aussi
    // d'un congé en août : l'ordre entre les deux n'est pas le sujet).
    expect(
      (await store.retrieve(owner, [source.id], "vacances")).map(
        (row) => row.id,
      ),
    ).toContain(change?.id ?? "");
    expect((await vecteurEnBase(stable?.id ?? ""))?.embedding).toHaveLength(
      EMBEDDING_DIMENSIONS,
    );
  });
});

describe("#8 : sans le fournisseur, le rappel par mots", () => {
  test("la recherche par sens échoue en base : le rappel par mots répond, et le journal ne garde ni la recherche ni le vecteur", async () => {
    const marque = randomUUID().slice(0, 8);
    const parMots = createMemoryStore(database);
    await parMots.create(owner, { content: `Note de séance ${marque}` });
    // Un vecteur de trois dimensions : la colonne en attend 1 024, et Postgres refuse la requête.
    const casse: Vectoriseur = {
      modele: "faux-modele",
      fermeture: () => null,
      vectoriser: async (textes) => ({
        ok: true,
        vecteurs: textes.map(() => [0.1, 0.2, 0.3]),
      }),
    };
    const store = createMemoryStore(database, {
      rappelParSens: createRappelParSens({
        database,
        vectoriseur: casse,
        journal: () => {},
      }),
    });
    const erreurs = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await store.retrieve(owner, [], marque)).toEqual(
        await parMots.retrieve(owner, [], marque),
      );
      const lignes = erreurs.mock.calls.map((appel) => String(appel[0]));
      expect(lignes).toHaveLength(1);
      expect(JSON.parse(lignes[0] ?? "{}")).toMatchObject({
        type: "memoire-rappel-par-sens",
        etat: "indisponible",
        operation: "rappel",
        // data_exception : pgvector refuse un vecteur de la mauvaise dimension.
        sqlstate: "22000",
      });
      expect(lignes[0]).not.toContain(marque);
      expect(lignes[0]).not.toContain("0.1,0.2,0.3");
    } finally {
      erreurs.mockRestore();
    }
  });

  test("le fournisseur ne répond pas : l'écriture passe, le rappel par mots répond, le journal le dit, et le rattrapage reprend après la pause", async () => {
    const marque = randomUUID().slice(0, 8);
    let horloge = 1_000_000;
    let enPanne = true;
    const appels: string[] = [];
    const vectoriseur = vectoriseurDuFournisseur({
      reglages: { actif: true, modele: "faux-modele" },
      environment: {
        OPENAI_BASE_URL: "https://albert.api.etalab.gouv.fr/v1",
        OPENAI_API_KEY: "cle-de-test",
      },
      fetch: (async (adresse: string | URL | Request, init?: RequestInit) => {
        appels.push(String(adresse));
        if (enPanne) throw new TypeError("fetch failed");
        const corps = JSON.parse(String(init?.body)) as { input: string[] };
        return Response.json({
          object: "list",
          data: corps.input.map((texte, index) => ({
            object: "embedding",
            index,
            embedding: vecteurDe(texte),
          })),
          model: "faux-modele",
        });
      }) as typeof fetch,
    });
    const journal: string[] = [];
    const rappel = createRappelParSens({
      database,
      vectoriseur,
      journal: (ligne) => journal.push(ligne),
      maintenant: () => horloge,
    });
    const store = createMemoryStore(database, { rappelParSens: rappel });
    const parMots = createMemoryStore(database);

    // L'écriture ne dépend pas du fournisseur.
    const memoire = await store.create(owner, {
      content: `Le budget ${marque} est voté en mars`,
    });
    await rappel.calculsTermines();
    expect(await vecteurEnBase(memoire.id)).toEqual({
      embedding: null,
      modele: null,
    });
    expect(journal).toHaveLength(1);
    expect(JSON.parse(journal[0] ?? "{}")).toMatchObject({
      type: "memoire-rappel-par-sens",
      etat: "indisponible",
      operation: "ecriture",
      statut: null,
      cause: "Le fournisseur est injoignable.",
      pauseSecondes: PAUSE_APRES_PANNE_MS / 1000,
    });

    // La pause du calcul ne touche pas les recherches : une recherche essaie, échoue sur le réseau,
    // se fait par mots comme sans rappel par sens, et ouvre la pause des recherches.
    const appelsAvant = appels.length;
    expect(await store.retrieve(owner, [], marque)).toEqual(
      await parMots.retrieve(owner, [], marque),
    );
    expect(appels).toHaveLength(appelsAvant + 1);
    expect(journal).toHaveLength(2);
    expect(JSON.parse(journal[1] ?? "{}")).toMatchObject({
      operation: "rappel",
      statut: null,
      cause: "Le fournisseur est injoignable.",
      pauseSecondes: PAUSE_RECHERCHE_MS / 1000,
    });

    // Pendant les deux pauses, rien ne part : le rappel par mots seul.
    expect(await store.retrieve(owner, [], "dépenses")).toEqual(
      await parMots.retrieve(owner, [], "dépenses"),
    );
    expect((await rappel.rattraper()).arret).toBe("fermé ou en pause");
    expect(appels).toHaveLength(appelsAvant + 1);
    expect(journal).toHaveLength(2);

    // Une minute après, toujours en panne. La pause des recherches reste d'une minute ; celle du
    // calcul double, puisqu'aucun lot n'a réussi entre les deux pannes.
    horloge += PAUSE_APRES_PANNE_MS + 1;
    expect(await store.retrieve(owner, [], marque)).toEqual(
      await parMots.retrieve(owner, [], marque),
    );
    expect((await rappel.rattraper()).arret).toBe(
      "Le fournisseur est injoignable.",
    );
    expect(journal.slice(2).map((ligne) => JSON.parse(ligne))).toMatchObject([
      { operation: "rappel", pauseSecondes: PAUSE_RECHERCHE_MS / 1000 },
      { operation: "rattrapage", pauseSecondes: dureeDePause(2) / 1000 },
    ]);
    horloge += PAUSE_APRES_PANNE_MS + 1;
    expect((await rappel.rattraper()).arret).toBe("fermé ou en pause");

    // Le fournisseur revient : le rattrapage calcule le vecteur manquant.
    horloge += PAUSE_APRES_PANNE_MS + 1;
    enPanne = false;
    const rapport = await rattraperTout(rappel);
    expect(rapport.arret).toBeNull();
    expect((await vecteurEnBase(memoire.id))?.modele).toBe("faux-modele");
    expect((await store.retrieve(owner, [], "dépenses"))[0]?.content).toContain(
      "budget",
    );
    // Aucun appel ailleurs que chez le fournisseur configuré.
    expect(new Set(appels)).toEqual(
      new Set(["https://albert.api.etalab.gouv.fr/v1/embeddings"]),
    );
  });

  test("fermé (sans clé, ou coupé) : aucun appel, le rappel par mots seul", async () => {
    const appels: string[] = [];
    const fetchNote = (async (adresse: string | URL | Request) => {
      appels.push(String(adresse));
      return new Response(null, { status: 500 });
    }) as typeof fetch;
    for (const [reglages, environment] of [
      [
        { actif: true, modele: "openweight-embeddings" },
        { OPENAI_BASE_URL: "https://albert.api.etalab.gouv.fr/v1" },
      ],
      [
        { actif: false, modele: "openweight-embeddings" },
        {
          OPENAI_BASE_URL: "https://albert.api.etalab.gouv.fr/v1",
          OPENAI_API_KEY: "cle-de-test",
        },
      ],
    ] as const) {
      const rappel = createRappelParSens({
        database,
        vectoriseur: vectoriseurDuFournisseur({
          reglages,
          environment,
          fetch: fetchNote,
        }),
        journal: () => {},
      });
      const store = createMemoryStore(database, { rappelParSens: rappel });
      const memoire = await store.create(owner, {
        content: "Le budget est voté en avril",
      });
      await rappel.calculsTermines();
      expect(
        (await store.retrieve(owner, [], "avril")).map((row) => row.id),
      ).toContain(memoire.id);
      expect((await rappel.rattraper()).calcules).toBe(0);
      expect(JSON.parse(rappel.etat())).toMatchObject({ etat: "ferme" });
    }
    expect(appels).toEqual([]);
  });
});

describe("#8 : le rattrapage", () => {
  test("par lots, sans bloquer, avec reprise après une panne, et les vecteurs d'un autre modèle recalculés", async () => {
    const marque = randomUUID().slice(0, 8);
    // Des mémoires d'avant la migration : écrites sans vecteur.
    const ids = Array.from({ length: TAILLE_LOT + 8 }, (_, rang) => ({
      id: `${prefix}-ancienne-${String(rang).padStart(3, "0")}`,
      ownerUserId: owner,
      content: `Souvenir ancien ${rang} ${marque}`,
      provenance: "You",
    }));
    await database.insert(personalMemories).values(ids);
    // Une mémoire au vecteur d'un ancien modèle.
    const ancienModele = `${prefix}-ancien-modele`;
    await database.insert(personalMemories).values({
      id: ancienModele,
      ownerUserId: owner,
      content: `Souvenir d'un autre modèle ${marque}`,
      provenance: "You",
      embedding: sql`${JSON.stringify(vecteurDe("autre"))}::vector`,
      embeddingModel: "modele-retire",
    });

    // Le premier lot passe, puis le fournisseur tombe : le passage s'arrête.
    let lots = 0;
    let tombe = true;
    const faux = fauxVectoriseur({ panne: () => tombe && ++lots > 1 });
    const journal: string[] = [];
    let horloge = 5_000_000;
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: (ligne) => journal.push(ligne),
      maintenant: () => horloge,
    });
    const premier = await rappel.rattraper();
    expect(premier.arret).toBe("Panne simulée.");
    expect(premier.calcules).toBe(TAILLE_LOT);
    for (const envoi of faux.envois)
      expect(envoi.length).toBeLessThanOrEqual(TAILLE_LOT);

    // Reprise : le passage suivant ne renvoie pas ce qui est déjà fait.
    horloge += PAUSE_APRES_PANNE_MS + 1;
    tombe = false;
    const dejaFaits = new Set(faux.envois[0]);
    const envoisAvant = faux.envois.length;
    const fin = await rattraperTout(rappel);
    expect(fin.arret).toBeNull();
    for (const envoi of faux.envois.slice(envoisAvant))
      for (const texte of envoi)
        if (texte.includes(marque)) expect(dejaFaits.has(texte)).toBe(false);

    const lignes = await database
      .select({
        id: personalMemories.id,
        modele: personalMemories.embeddingModel,
      })
      .from(personalMemories)
      .where(
        inArray(personalMemories.id, [...ids.map((m) => m.id), ancienModele]),
      );
    expect(lignes).toHaveLength(ids.length + 1);
    for (const ligne of lignes) expect(ligne.modele).toBe("faux-modele");
    // Le journal dit la panne, puis ce qui a été calculé.
    expect(
      journal
        .map((ligne) => JSON.parse(ligne) as { etat: string })
        .map((l) => l.etat),
    ).toContain("rattrapage");
  });

  test("un texte que le fournisseur refuse est essayé seul et sauté, sans arrêter les autres", async () => {
    const marque = randomUUID().slice(0, 8);
    const refuse = `Texte refusé ${marque}`;
    const memoires = [
      `Premier texte ${marque}`,
      refuse,
      `Dernier texte ${marque}`,
    ].map((content, rang) => ({
      id: `${prefix}-refus-${rang}`,
      ownerUserId: owner,
      content,
      provenance: "You",
    }));
    await database.insert(personalMemories).values(memoires);
    const faux = fauxVectoriseur({ refuse: (texte) => texte === refuse });
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: () => {},
    });
    const rapport = await rattraperTout(rappel);
    expect(rapport.arret).toBeNull();
    const lus = Object.fromEntries(
      await Promise.all(
        memoires.map(async (m) => [
          m.content,
          (await vecteurEnBase(m.id))?.modele,
        ]),
      ),
    );
    expect(lus).toEqual({
      [`Premier texte ${marque}`]: "faux-modele",
      [refuse]: null,
      [`Dernier texte ${marque}`]: "faux-modele",
    });
    // Un passage suivant le réessaie, seul ou dans un lot : il n'est jamais perdu de vue.
    const avant = faux.envois.length;
    await rappel.rattraper();
    expect(faux.envois.slice(avant).flat()).toContain(refuse);
  });
});

/** Un rappel sur un faux qui accepte tout : la base partagée n'a plus de mémoire sans vecteur. */
async function viderLeRetard() {
  await rattraperTout(
    createRappelParSens({
      database,
      vectoriseur: fauxVectoriseur(),
      journal: () => {},
    }),
  );
}

/** Des mémoires de la personne, écrites sans vecteur, comme avant la migration. */
async function sansVecteurs(nom: string, textes: string[]) {
  const lignes = textes.map((content, rang) => ({
    id: `${prefix}-${nom}-${String(rang).padStart(4, "0")}`,
    ownerUserId: owner,
    content,
    provenance: "You",
  }));
  await database.insert(personalMemories).values(lignes);
  return lignes;
}

describe("#8 : un refus qui ne vient pas d'un texte (revue de la PR 860)", () => {
  test("le fournisseur répond 422 à tout, puis 400 : une poignée d'appels par passage, une panne au journal avec le statut, une pause qui s'allonge", async () => {
    await viderLeRetard();
    const marque = randomUUID().slice(0, 8);
    await sansVecteurs(
      "refus-tout",
      Array.from({ length: 200 }, (_, rang) => `Souvenir ${rang} ${marque}`),
    );
    let statut = 422;
    const appels: string[][] = [];
    let horloge = 9_000_000;
    const journal: string[] = [];
    const rappel = createRappelParSens({
      database,
      // Le vrai client du fournisseur ; seul le réseau est simulé, comme dans la revue.
      vectoriseur: vectoriseurDuFournisseur({
        reglages: { actif: true, modele: "faux-modele" },
        environment: {
          OPENAI_BASE_URL: "https://albert.api.etalab.gouv.fr/v1",
          OPENAI_API_KEY: "cle-de-test",
        },
        fetch: (async (
          _adresse: string | URL | Request,
          init?: RequestInit,
        ) => {
          appels.push(
            (JSON.parse(String(init?.body)) as { input: string[] }).input,
          );
          return Response.json(
            { detail: "Model is not an embeddings model." },
            { status: statut },
          );
        }) as typeof fetch,
      }),
      journal: (ligne) => journal.push(ligne),
      maintenant: () => horloge,
    });
    const passage = async () => {
      const avant = appels.length;
      const rapport = await rappel.rattraper();
      const envoyes = appels.slice(avant);
      return {
        rapport,
        appels: envoyes.length,
        seuls: envoyes.filter((textes) => textes.length === 1).flat(),
      };
    };
    const pannes = () =>
      journal
        .map((ligne) => JSON.parse(ligne) as Record<string, unknown>)
        .filter((ligne) => ligne.etat === "indisponible");

    // Un lot, puis trois textes seuls, différents : c'est le modèle, pas un texte.
    const premier = await passage();
    expect(premier.appels).toBe(1 + REFUS_AVANT_PANNE);
    expect(premier.rapport.arret).toContain("Le fournisseur refuse aussi");
    expect(pannes()).toHaveLength(1);
    expect(pannes()[0]).toMatchObject({
      operation: "rattrapage",
      statut: 422,
      cause: expect.stringContaining("Vérifiez MEMOIRE_MODELE_EMBEDDINGS"),
      pauseSecondes: PAUSE_APRES_PANNE_MS / 1000,
    });

    // Pendant la pause, rien ne part.
    expect((await passage()).appels).toBe(0);

    // Après la pause, de nouveau : la même poignée, une pause deux fois plus longue.
    horloge += PAUSE_APRES_PANNE_MS + 1;
    const troisieme = await passage();
    expect(troisieme.appels).toBe(1 + REFUS_AVANT_PANNE);
    // Le curseur avance : les textes refusés ne repartent pas, et le passage reprend au texte dont
    // le refus a fait la panne.
    const [refuse1, refuse2, refuseEnPanne] = premier.seuls;
    expect(troisieme.seuls[0]).toBe(refuseEnPanne ?? "");
    expect(troisieme.seuls).not.toContain(refuse1 ?? "");
    expect(troisieme.seuls).not.toContain(refuse2 ?? "");
    expect(pannes()[1]).toMatchObject({
      statut: 422,
      pauseSecondes: dureeDePause(2) / 1000,
    });

    // 400 à tout : de même.
    statut = 400;
    horloge += dureeDePause(2) + 1;
    expect((await passage()).appels).toBe(1 + REFUS_AVANT_PANNE);
    expect(pannes()[2]).toMatchObject({
      statut: 400,
      pauseSecondes: dureeDePause(3) / 1000,
    });
    // La pause ne dépasse pas une heure.
    expect(dureeDePause(50)).toBe(PAUSE_MAX_MS);
    // Rien n'a été écrit.
    const [{ vecteurs } = { vecteurs: -1 }] = await database
      .select({
        vecteurs: sql<number>`count(${personalMemories.embedding})::int`,
      })
      .from(personalMemories)
      .where(sql`${personalMemories.content} like ${`%${marque}`}`);
    expect(vecteurs).toBe(0);
  });

  test("un texte sur deux refusé : au plus ESSAIS_SEULS_PAR_PASSAGE textes essayés seuls par passage, et le rattrapage avance", async () => {
    await viderLeRetard();
    const marque = randomUUID().slice(0, 8);
    const lignes = await sansVecteurs(
      "refus-impair",
      Array.from({ length: 40 }, (_, rang) =>
        rang % 2 === 1
          ? `Texte refusé ${rang} ${marque}`
          : `Texte admis ${rang} ${marque}`,
      ),
    );
    const faux = fauxVectoriseur({
      refuse: (texte) => texte.startsWith("Texte refusé"),
    });
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: () => {},
    });
    const admis = lignes.filter((ligne) =>
      ligne.content.startsWith("Texte admis"),
    );
    const tousCalcules = async () =>
      (
        await database
          .select({ id: personalMemories.id })
          .from(personalMemories)
          .where(
            and(
              inArray(
                personalMemories.id,
                admis.map((ligne) => ligne.id),
              ),
              isNotNull(personalMemories.embedding),
            ),
          )
      ).length === admis.length;
    let passages = 0;
    while (!(await tousCalcules())) {
      passages += 1;
      expect(passages).toBeLessThanOrEqual(10);
      const avant = faux.envois.length;
      const rapport = await rappel.rattraper();
      const seuls = faux.envois
        .slice(avant)
        .filter((textes) => textes.length === 1);
      expect(seuls.length).toBeLessThanOrEqual(ESSAIS_SEULS_PAR_PASSAGE);
      // Le premier lot, de 32 textes, épuise les essais : le passage s'arrête et le dit.
      if (passages === 1)
        expect(rapport.arret).toContain("textes essayés un à un");
      expect(rapport.dernierRefus).toBe("Refus simulé.");
    }
    // Un passage ne suffit pas : le budget a arrêté le premier, le suivant a repris la suite.
    expect(passages).toBeGreaterThan(1);
    for (const ligne of lignes.filter((l) =>
      l.content.startsWith("Texte refusé"),
    ))
      expect((await vecteurEnBase(ligne.id))?.modele).toBeNull();
  });

  test("un lot qui fait toujours tomber le fournisseur ne bloque pas le rattrapage à cet endroit", async () => {
    await viderLeRetard();
    const marque = randomUUID().slice(0, 8);
    const lignes = await sansVecteurs(
      "lot-qui-tombe",
      Array.from({ length: TAILLE_LOT + 8 }, (_, rang) =>
        rang === 5
          ? `Texte qui fait tomber ${marque}`
          : `Texte ${rang} ${marque}`,
      ),
    );
    const poison = `Texte qui fait tomber ${marque}`;
    const faux = fauxVectoriseur({
      panne: (textes) => textes.includes(poison),
    });
    let horloge = 12_000_000;
    const rappel = createRappelParSens({
      database,
      vectoriseur: faux,
      journal: () => {},
      maintenant: () => horloge,
    });
    const restants = async () =>
      (
        await database
          .select({ id: personalMemories.id })
          .from(personalMemories)
          .where(
            and(
              inArray(
                personalMemories.id,
                lignes.filter((l) => l.content !== poison).map((l) => l.id),
              ),
              isNull(personalMemories.embedding),
            ),
          )
      ).length;
    let passages = 0;
    while ((await restants()) > 0) {
      passages += 1;
      // Le lot qui tombe est coupé en deux à chaque panne, puis le texte seul est sauté.
      expect(passages).toBeLessThanOrEqual(20);
      await rappel.rattraper();
      horloge += PAUSE_MAX_MS + 1;
    }
    const memoirePoison = lignes.find((l) => l.content === poison);
    expect((await vecteurEnBase(memoirePoison?.id ?? ""))?.modele).toBeNull();
    // Il n'est pas perdu de vue : il reviendra au tour suivant de la table.
    expect(
      faux.envois.filter((textes) => textes.includes(poison)).length,
    ).toBeGreaterThan(1);
  });
});

describe("#8 : une panne du calcul ne coupe pas les recherches (revue de fa7dc18)", () => {
  test("un lot en 503, puis trois textes refusés seuls : pendant la pause du rattrapage, « dépenses » retrouve encore « budget » par le sens", async () => {
    await viderLeRetard();
    const marque = randomUUID().slice(0, 8);
    const personne = `${prefix}-pause-du-calcul`;
    await database
      .insert(users)
      .values({ id: personne, email: `${personne}@example.test` });
    // Le statut d'erreur que rend le fournisseur pour ces textes, ou null pour leurs vecteurs.
    let regle: (textes: string[]) => number | null = () => null;
    const appels: string[][] = [];
    let horloge = 20_000_000;
    const journal: string[] = [];
    const rappel = createRappelParSens({
      database,
      vectoriseur: vectoriseurDuFournisseur({
        reglages: { actif: true, modele: "faux-modele" },
        environment: {
          OPENAI_BASE_URL: "https://albert.api.etalab.gouv.fr/v1",
          OPENAI_API_KEY: "cle-de-test",
        },
        fetch: (async (
          _adresse: string | URL | Request,
          init?: RequestInit,
        ) => {
          const { input } = JSON.parse(String(init?.body)) as {
            input: string[];
          };
          appels.push(input);
          const statut = regle(input);
          if (statut !== null) return new Response("{}", { status: statut });
          return Response.json({
            object: "list",
            data: input.map((texte, index) => ({
              object: "embedding",
              index,
              embedding: vecteurDe(texte),
            })),
            model: "faux-modele",
          });
        }) as typeof fetch,
      }),
      journal: (ligne) => journal.push(ligne),
      maintenant: () => horloge,
    });
    const store = createMemoryStore(database, { rappelParSens: rappel });
    const budget = await store.create(personne, {
      content: `Le budget de la direction est voté en mars ${marque}`,
    });
    await rappel.calculsTermines();
    expect((await vecteurEnBase(budget.id))?.modele).toBe("faux-modele");
    /** « dépenses » : aucun mot commun avec la mémoire, seul le sens la retrouve. */
    const parSens = async () => {
      const avant = appels.length;
      const ids = (await store.retrieve(personne, [], "dépenses")).map(
        (row) => row.id,
      );
      return { ids, appels: appels.length - avant };
    };
    expect((await parSens()).ids).toEqual([budget.id]);

    // Un lot en 503, les textes seuls acceptés : le rattrapage ouvre sa pause.
    regle = (textes) => (textes.length > 1 ? 503 : null);
    await sansVecteurs("pause-lot", [
      `Souvenir un ${marque}`,
      `Souvenir deux ${marque}`,
    ]);
    expect((await rappel.rattraper()).arret).toBe(
      "Le fournisseur a répondu 503.",
    );
    expect((await rappel.rattraper()).arret).toBe("fermé ou en pause");
    expect(await parSens()).toEqual({ ids: [budget.id], appels: 1 });

    // Trois textes refusés seuls de suite, tout le reste accepté : de même.
    horloge += PAUSE_MAX_MS + 1;
    regle = (textes) =>
      textes.some((texte) => texte.startsWith("Refusé")) ? 400 : null;
    await sansVecteurs(
      "pause-refus",
      [1, 2, 3].map((rang) => `Refusé ${rang} ${marque}`),
    );
    expect((await rappel.rattraper()).arret).toContain(
      "Le fournisseur refuse aussi",
    );
    expect((await rappel.rattraper()).arret).toBe("fermé ou en pause");
    expect(await parSens()).toEqual({ ids: [budget.id], appels: 1 });

    // Les recherches n'ont rien écrit au journal : seules les pannes du rattrapage y sont.
    const pannes = journal
      .map((ligne) => JSON.parse(ligne) as Record<string, unknown>)
      .filter((ligne) => ligne.etat === "indisponible");
    expect(pannes.map((ligne) => [ligne.operation, ligne.statut])).toEqual([
      ["rattrapage", 503],
      ["rattrapage", 400],
    ]);
  });
});
