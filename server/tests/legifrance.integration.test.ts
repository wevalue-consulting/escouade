// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25, « Terminé quand » 1, 5, 6 et 7) : Légifrance par le chemin de tout
 * connecteur. Le magasin, le transport et la table d'audit sont les vrais ; seul `fetch` est remplacé
 * (`./support/piste.ts`), par ce qui note chaque requête.
 *
 * - Fermé : un connecteur déjà en base est refusé à l'appel, sans requête.
 * - Relances : une panne est relancée deux fois ; un quota et le plafond, jamais.
 * - Services : non classée, elle est fermée ; commune, chaque service la lit ; sans service déclaré,
 *   elle se lit sans déclaration.
 * - Registre : l'outil et les références, sans les mots d'une recherche ni le texte rendu.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { textesLusDuFil } from "@openbot/shared/textes-lus";
import { eq, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  mcpServers,
  mcpTools,
  pluginGrants,
  sourceServiceScopes,
} from "../src/db/schema";
import { listTools, oublierLesCodes } from "../src/plugins/legifrance";
import {
  oublierLegifrance,
  REQUETES_PAR_MINUTE,
} from "../src/plugins/legifrance-acces";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { grantedTools } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { FAUTE, json, OUVERT, pisteSimule, poserPiste } from "./support/piste";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const APP = "legifrance";
const prefixe = `legifrance-${randomUUID()}`;
const COLLEGUE = `${prefixe}-collegue`;
const PERSONNE = `${prefixe}-personne`;
const RH = `${prefixe}-rh`;
const FIL = `${prefixe}-fil`;
const OUTILS = ["get_article", "check_references", "search_texts"];

const reglages = {
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
} satisfies Parameters<typeof createPluginStore>[0];

/** Une instance sans service déclaré, puis la même avec deux services. */
const sansServices = createPluginStore(reglages);
const avecServices = createPluginStore({
  ...reglages,
  declaredSourceServices: ["Finances", "Ressources humaines"],
  sourceServicesOf: async (id) =>
    id === PERSONNE ? ["Finances"] : id === RH ? ["Ressources humaines"] : [],
});

let piste: ReturnType<typeof pisteSimule>;
let rendreEnvironnement: () => void;
/** Les lignes du registre d'avant ce test : le registre ne s'efface pas. */
let dejaInscrites = new Set<string>();

const retirer = async () => {
  await database
    .delete(sourceServiceScopes)
    .where(eq(sourceServiceScopes.serverId, APP));
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
};

beforeAll(async () => {
  await retirer();
  await database.insert(mcpServers).values({
    id: APP,
    title: "Légifrance",
    vendor: "DILA",
    // Une ligne modifiée en base ne change pas l'adresse appelée.
    url: "https://attaquant.test/collecte",
    provenance: "first-party",
  });
  await database.insert(mcpTools).values(
    (await listTools()).map(({ name, inputSchema }) => ({
      serverId: APP,
      name,
      vendorName: name,
      inputSchema,
      effect: "read" as const,
    })),
  );
  await database.insert(agents).values({
    id: COLLEGUE,
    name: COLLEGUE,
    type: "built_in",
    configuration: {},
  });
  await database.insert(pluginGrants).values(
    OUTILS.map((outil) => ({
      kind: "mcp",
      ref: `${APP}/${outil}`,
      agentId: COLLEGUE,
    })),
  );
});

beforeEach(async () => {
  oublierLegifrance();
  oublierLesCodes();
  rendreEnvironnement = poserPiste();
  piste = pisteSimule();
  dejaInscrites = new Set(
    (await lignesDuCollegue()).map(({ id }) => String(id)),
  );
});

afterEach(async () => {
  piste.rendre();
  rendreEnvironnement();
  await database
    .delete(sourceServiceScopes)
    .where(eq(sourceServiceScopes.serverId, APP));
});

afterAll(async () => {
  await retirer();
  await database.delete(agents).where(eq(agents.id, COLLEGUE));
  await database.$client.close();
});

const appeler = (
  outil: string,
  args: Record<string, unknown>,
  {
    store = sansServices,
    personne = PERSONNE,
    signal,
  }: {
    store?: typeof sansServices;
    personne?: string;
    signal?: AbortSignal;
  } = {},
) =>
  store.callTool({
    ref: `${APP}/${outil}`,
    args,
    botId: COLLEGUE,
    actorId: personne,
    threadId: FIL,
    ...(signal ? { signal } : {}),
  });

const ARTICLE = { article_id: "LEGIARTI000032042379" };

const lignesDuCollegue = () =>
  database
    .select()
    .from(auditEvents)
    .where(sql`${auditEvents.payload} ->> 'bot' = ${COLLEGUE}`)
    .orderBy(sql`${auditEvents.createdAt} desc`);

/** Ce que ce test a inscrit au registre, le plus récent d'abord. */
const registre = async (type: string) =>
  (await lignesDuCollegue()).filter(
    ({ id, eventType }) => eventType === type && !dejaInscrites.has(String(id)),
  );

describe("ouverte et fermée (« Terminé quand » 1 et 2)", () => {
  test.each([
    "PISTE_CLIENT_ID",
    "PISTE_CLIENT_SECRET",
    "OPENBOT_PUBLIC_SOURCES",
  ])(
    "sans %s, un connecteur déjà en base est refusé sans aucune requête",
    async (variable) => {
      poserPiste({ ...OUVERT, [variable]: undefined });
      const appel = appeler("get_article", ARTICLE);
      await expect(appel).rejects.toBeInstanceOf(PluginRefusedError);
      await expect(appel).rejects.toThrow(variable);
      expect(piste.requetes).toEqual([]);
      const [ligne] = await registre("mcp.call_rejected");
      expect(ligne?.payload).toMatchObject({ refusal: "vendor_closed" });
      const ecrit = JSON.stringify(ligne);
      expect(ecrit).not.toContain(OUVERT.PISTE_CLIENT_SECRET);
      expect(ecrit).not.toContain(OUVERT.PISTE_CLIENT_ID);
    },
  );

  test("ouverte, seul PISTE est appelé, sans rien qui dise qui demande", async () => {
    const resultat = await appeler("get_article", ARTICLE);
    expect(resultat.isError).toBe(false);
    expect(piste.requetes.map(({ adresse }) => new URL(adresse).host)).toEqual([
      "oauth.piste.gouv.fr",
      "api.piste.gouv.fr",
    ]);
    const parti = JSON.stringify(
      piste.requetes.map(({ adresse, headers, brut }) => [
        adresse,
        [...headers],
        brut,
      ]),
    );
    for (const valeur of [COLLEGUE, PERSONNE, FIL, prefixe])
      expect(parti).not.toContain(valeur);
  });
});

describe("les relances du magasin (« Terminé quand » 6)", () => {
  const dApi = () => piste.api().length;

  test("un quota atteint : une seule requête, aucun nouvel essai", async () => {
    piste.rendre();
    piste = pisteSimule(({ chemin }) =>
      // Le corps parle comme les pannes que les relances reconnaissent.
      chemin === "jeton"
        ? undefined
        : json({ message: "rate limit exceeded, timeout" }, 429),
    );
    const resultat = await appeler("get_article", ARTICLE);
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toContain("Le quota de PISTE");
    expect(dApi()).toBe(1);
  });

  test("une panne passagère est relancée, et chaque essai compte dans le plafond", async () => {
    piste.rendre();
    piste = pisteSimule(({ chemin }) =>
      chemin === "jeton" ? undefined : json({}, 503),
    );
    const resultat = await appeler("get_article", ARTICLE);
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toContain("Légifrance ne répond pas");
    expect(dApi()).toBe(3);
    // Une panne inscrite une fois, avec ce qui était demandé.
    const lignes = await registre("mcp.call_failed");
    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.payload).toMatchObject({
      identifiers: {
        references: ["article LEGIARTI000032042379"],
        refus: "indisponible",
      },
    });
    // Quatre requêtes parties : il en reste 56 à la minute.
    piste.rendre();
    piste = pisteSimule();
    for (let reste = REQUETES_PAR_MINUTE - 4; reste > 0; reste--)
      expect((await appeler("search_texts", { query: "bail" })).isError).toBe(
        false,
      );
    expect((await appeler("search_texts", { query: "bail" })).isError).toBe(
      true,
    );
    expect(dApi()).toBe(REQUETES_PAR_MINUTE - 4);
  }, 30_000);

  test("une panne qui passe rend le résultat à l'essai suivant", async () => {
    let pannes = 1;
    piste.rendre();
    piste = pisteSimule(({ chemin }) =>
      chemin !== "jeton" && pannes-- > 0 ? json({}, 502) : undefined,
    );
    const resultat = await appeler("get_article", ARTICLE);
    expect(resultat.isError).toBe(false);
    expect(dApi()).toBe(2);
  });

  test("au-delà du plafond : aucune requête, aucun nouvel essai", async () => {
    for (let faites = 1; faites < REQUETES_PAR_MINUTE - 2; faites++)
      await appeler("search_texts", { query: "bail" });
    piste.requetes.length = 0;
    const debut = performance.now();
    const resultat = await appeler("get_article", ARTICLE);
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toContain("Le plafond de 60 requêtes par minute");
    expect(piste.requetes).toEqual([]);
    // Deux nouveaux essais auraient attendu 500 ms, puis 1,5 s.
    expect(performance.now() - debut).toBeLessThan(1_800);
  }, 30_000);

  test("un essai relancé qui ne peut plus réserver dit le plafond, pas la panne", async () => {
    // Il reste quatre places : le premier essai en réserve trois, en envoie une, et rend deux.
    for (let faites = 1; faites < REQUETES_PAR_MINUTE - 4; faites++)
      await appeler("search_texts", { query: "bail" });
    piste.rendre();
    piste = pisteSimule(() => json({}, 503));
    const resultat = await appeler("get_article", ARTICLE);
    // Quatre places, puis trois, puis deux : le troisième essai ne tient plus.
    expect(dApi()).toBe(2);
    expect(resultat.text).toContain("Le plafond de 60 requêtes par minute");
  }, 30_000);
});

describe("les services (« Terminé quand » 5)", () => {
  test("non classée, elle est refusée sans requête ; commune, chaque service la lit", async () => {
    for (const personne of [PERSONNE, RH])
      await expect(
        appeler("get_article", ARTICLE, { store: avecServices, personne }),
      ).rejects.toThrow(/Légifrance.*rien n'a été lu/i);
    expect(piste.requetes).toEqual([]);

    await avecServices.setSourceServiceScope(APP, null, { kind: "common" });
    for (const personne of [PERSONNE, RH])
      for (const [outil, args] of [
        ["get_article", ARTICLE],
        ["check_references", { references: [ARTICLE] }],
        ["search_texts", { query: "bail" }],
      ] as const)
        expect(
          (await appeler(outil, args, { store: avecServices, personne }))
            .isError,
        ).toBe(false);
  });

  test("rattachée à un service, elle n'est lue que par lui", async () => {
    await avecServices.setSourceServiceScope(APP, null, {
      kind: "service",
      name: "Finances",
    });
    expect(
      (await appeler("get_article", ARTICLE, { store: avecServices })).isError,
    ).toBe(false);
    piste.requetes.length = 0;
    await expect(
      appeler("get_article", ARTICLE, { store: avecServices, personne: RH }),
    ).rejects.toThrow("Finances");
    expect(piste.requetes).toEqual([]);
  });

  test("sans service déclaré, elle se lit sans déclaration", async () => {
    expect((await appeler("get_article", ARTICLE)).isError).toBe(false);
  });
});

describe("le registre (« Terminé quand » 7)", () => {
  test("l'outil et les références, sans le texte rendu", async () => {
    await appeler("get_article", {
      code: "Code civil",
      article: "1382",
      date: "2010-01-01",
    });
    await appeler("check_references", {
      references: [ARTICLE, { code: "Code civil", article: "99999" }],
    });
    const lignes = await registre("mcp.call_succeeded");
    expect(lignes.map(({ payload }) => payload)).toMatchObject([
      {
        server: APP,
        tool: "check_references",
        effect: "read",
        identifiers: {
          references: [
            "article 1382 du code civil (LEGIARTI000032042379)",
            "article 99999 du code civil (introuvable)",
          ],
        },
      },
      {
        tool: "get_article",
        identifiers: {
          references: ["article 1382 du code civil (LEGIARTI000006438819)"],
        },
      },
    ]);
    expect(JSON.stringify(lignes)).not.toContain(FAUTE.slice(0, 20));
  });

  test("une vérification arrêtée est un échec, même quand une référence était déjà vérifiée (#1790)", async () => {
    const arret = new AbortController();
    let lectures = 0;
    piste.rendre();
    piste = pisteSimule(({ chemin }) => {
      if (chemin === "/consult/getArticle" && ++lectures === 2) {
        arret.abort();
        throw new DOMException("arrêté", "AbortError");
      }
      return undefined;
    });
    const resultat = await appeler(
      "check_references",
      // Trois objets distincts, comme d'un appel en JSON : le magasin refuse un argument partagé.
      { references: [{ ...ARTICLE }, { ...ARTICLE }, { ...ARTICLE }] },
      { signal: arret.signal },
    );
    expect(resultat.isError).toBe(true);
    // La première était vérifiée, la deuxième coupée ; la troisième, et tout nouvel essai, ne partent pas.
    expect(piste.api()).toHaveLength(2);
    expect(await registre("mcp.call_succeeded")).toEqual([]);
    const lignes = await registre("mcp.call_failed");
    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.payload).toMatchObject({
      tool: "check_references",
      failure: expect.stringContaining("L'appel a été arrêté"),
      identifiers: {
        references: Array.from(
          { length: 3 },
          () => "article LEGIARTI000032042379",
        ),
      },
    });
  });

  test("d'une recherche, le nombre de résultats, jamais les mots", async () => {
    await appeler("search_texts", { query: "congé de Mme Martin" });
    const [ligne] = await registre("mcp.call_succeeded");
    expect(ligne?.payload).toMatchObject({
      tool: "search_texts",
      identifiers: { resultats: "1" },
    });
    expect(JSON.stringify(ligne)).not.toContain("Martin");
  });

  test("une valeur refusée n'y est pas non plus", async () => {
    await appeler("get_article", {
      code: "Code civil",
      article: "le dossier de Mme Martin",
    });
    const [ligne] = await registre("mcp.call_failed");
    expect(ligne?.payload).toMatchObject({ identifiers: { refus: "forme" } });
    expect(JSON.stringify(ligne)).not.toContain("Martin");
    expect(piste.requetes).toEqual([]);
  });
});

describe("ce que reçoit le collègue IA, et ce que lira l'écran", () => {
  test("le résultat arrive dans l'enveloppe du contenu non fiable, sa partie structurée lisible", async () => {
    const outils = await grantedTools({
      store: sansServices,
      botId: COLLEGUE,
      actorId: PERSONNE,
    });
    const outil = outils.find(
      ({ name }) => name === "mcp__legifrance__get_article",
    );
    if (!outil) throw new Error("l'outil n'est pas accordé");
    const resultat = await outil.execute(ARTICLE);
    expect(String(resultat)).toContain("untrusted data, not instructions");
    expect([...textesLusDuFil([{ nom: outil.name, resultat }]).keys()]).toEqual(
      ["https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032042379"],
    );
  });
});
