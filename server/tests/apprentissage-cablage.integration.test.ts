// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import {
  APPRENTISSAGE_KIND,
  offrirConversations,
} from "../src/apprentissage/analyse";
import {
  cablerApprentissage,
  type RapportPasse,
} from "../src/apprentissage/cablage";
import { type ApprentissageConfig, DEFAUTS } from "../src/apprentissage/config";
import { commandesPourLeRoutage } from "../src/apprentissage/livraison";
import { apprentissageRoutes } from "../src/apprentissage/routes";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import type { ActionPolicy } from "../src/computer/policy";
import { createDatabase } from "../src/db/client";
import {
  agents,
  apprentissageAnalyses,
  apprentissagePartages,
  apprentissagePropositions,
  apprentissageReglages,
  channelMemberships,
  channels,
  channelThreads,
  localThreads,
  skills,
  users,
  workItems,
} from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import type { IntentRouter } from "../src/routing/classify";
import { createCoworkerRoutingService } from "../src/routing/service";
import { createWorkQueue, type WorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Le câblage de l'apprentissage (#61), sur la base de test : la passe que la boucle de `index.ts`
 * répète (`apprentissage/cablage.ts`), le menu `/` des compétences apprises, et les suites de la
 * revue de #44 qui ne comptent qu'une fois la boucle branchée.
 *
 * Le modèle est un faux branché par `fetchImpl` : il note chaque appel et répond ce qu'on lui dit.
 * Les garanties de l'analyse elle-même sont dans `apprentissage.integration.test.ts`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const queue = createWorkQueue(database);

const suite = randomUUID().slice(0, 8);
const P = `user_cabl_p_${suite}`;
const Q = `user_cabl_q_${suite}`;
const ADMIN = `user_cabl_admin_${suite}`;
const integre = `agent_cabl_integre_${suite}`;
const externe = `agent_cabl_externe_${suite}`;
const ADRESSE = `https://modele-cablage-${suite}.exemple.test/v1`;
const fil = {
  un: `thread_cabl_un_${suite}`,
  deux: `thread_cabl_deux_${suite}`,
};
const email = (id: string) => `${id}@exemple.test`;

const config: ApprentissageConfig = {
  ...DEFAUTS,
  actif: true,
  inactiviteMs: 60 * 60_000,
  analysesParPersonne: 1_000,
  analysesParInstance: 100_000,
};

// --- Le faux modèle ------------------------------------------------------------------------------

const appels: { url: string; corps: string }[] = [];
let cles = 0;
let reponse: unknown = { proposition: null };
let panne: "non" | "503" | "delai" = "non";
/** Appelé à chaque requête, avant la réponse : pour changer la base pendant un appel. */
let pendantLAppel: ((corps: string) => Promise<void>) | null = null;

const fauxFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const corps = String(init?.body ?? "");
  appels.push({ url: String(url), corps });
  await pendantLAppel?.(corps);
  if (panne === "delai")
    throw new DOMException("The operation timed out.", "TimeoutError");
  if (panne === "503") return new Response("indisponible", { status: 503 });
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(reponse) } }],
      usage: { prompt_tokens: 6_000, completion_tokens: 120 },
    }),
    { status: 200 },
  );
}) as unknown as typeof fetch;

function cabler(
  reglages: ApprentissageConfig = config,
  modele: { provider: "openai"; defaultModel: string; plan?: unknown } = {
    provider: "openai",
    defaultModel: "modele-de-test",
  },
) {
  return cablerApprentissage({
    database,
    auditStore,
    modele,
    resolveApiKey: async () => {
      cles++;
      return "cle-de-test";
    },
    owner: `test-cablage-${suite}`,
    environment: { OPENAI_BASE_URL: ADRESSE },
    fetchImpl: fauxFetch,
    queue,
    config: reglages,
  });
}

// --- Les données ---------------------------------------------------------------------------------

const HEURE = 60 * 60_000;
const ilYA = (ms: number) => new Date(Date.now() - ms);

function messages(marque: string) {
  const phrase = (n: number) =>
    `${marque} message ${n} : je prépare un atelier de cadrage avec une équipe et je veux une méthode claire, avec un objectif, des participants et des questions précises pour la séance.`;
  return [
    { id: `${marque}-1`, role: "user", content: phrase(1) },
    { id: `${marque}-2`, role: "assistant", content: "Voici une proposition." },
    { id: `${marque}-3`, role: "user", content: phrase(2) },
    { id: `${marque}-4`, role: "assistant", content: "Je complète." },
    { id: `${marque}-5`, role: "user", content: phrase(3) },
  ];
}

async function conversation(threadId: string, marque: string, misAJour: Date) {
  const channelId = `channel_${threadId}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: threadId, description: "" });
  await database.insert(channelMemberships).values({ channelId, userId: P });
  await database
    .insert(channelThreads)
    .values({ userId: P, channelId, threadId });
  await database.insert(localThreads).values({
    id: threadId,
    ownerId: P,
    agentId: integre,
    messages: messages(marque),
    createdAt: misAJour,
    updatedAt: misAJour,
  });
}

async function activer(actif: boolean) {
  await database
    .insert(apprentissageReglages)
    .values({ userId: P, actif, actifDepuis: actif ? ilYA(24 * HEURE) : null })
    .onConflictDoUpdate({
      target: apprentissageReglages.userId,
      set: { actif, actifDepuis: actif ? ilYA(24 * HEURE) : null },
    });
}

async function oublier() {
  await database
    .delete(apprentissageAnalyses)
    .where(eq(apprentissageAnalyses.userId, P));
  await database
    .delete(apprentissagePropositions)
    .where(eq(apprentissagePropositions.userId, P));
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, APPRENTISSAGE_KIND),
        like(workItems.key, `%${suite}%`),
      ),
    );
}

const analysesDeP = () =>
  database
    .select()
    .from(apprentissageAnalyses)
    .where(eq(apprentissageAnalyses.userId, P));

const elementsDeP = () =>
  database
    .select()
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, APPRENTISSAGE_KIND),
        like(workItems.key, `%${suite}%`),
      ),
    );

/** Le délai de dix minutes avant une reprise, raccourci pour le test. */
const repriseImmediate = () =>
  database
    .update(workItems)
    .set({ runAt: sql`now() - interval '1 second'` })
    .where(
      and(
        eq(workItems.kind, APPRENTISSAGE_KIND),
        like(workItems.key, `%${suite}%`),
      ),
    );

beforeAll(async () => {
  for (const id of [P, Q, ADMIN])
    await database.insert(users).values({ id, email: email(id), name: id });
  await database.insert(agents).values([
    { id: integre, name: integre, type: "built_in", configuration: {} },
    { id: externe, name: externe, type: "remote_ag_ui", configuration: {} },
  ]);
  await conversation(fil.un, "UN", ilYA(3 * HEURE));
  await activer(true);
});

afterAll(async () => {
  await oublier();
  await database
    .delete(apprentissagePartages)
    .where(eq(apprentissagePartages.demandeurId, P));
  await database.delete(skills).where(like(skills.slug, `%${suite}%`));
  await database
    .delete(localThreads)
    .where(inArray(localThreads.id, Object.values(fil)));
  await database
    .delete(channels)
    .where(like(channels.id, `channel_thread_cabl_%${suite}`));
  await database.delete(agents).where(inArray(agents.id, [integre, externe]));
  await database.delete(users).where(inArray(users.id, [P, Q, ADMIN]));
  await database.$client.close();
});

beforeEach(() => {
  appels.length = 0;
  cles = 0;
  reponse = { proposition: null };
  panne = "non";
  pendantLAppel = null;
});

// =================================================================================================

/**
 * Une erreur dont le message porte ce qu'un journal ne doit jamais garder : un bout de conversation
 * et une ligne de la base. Son nom seul peut y aller.
 */
function erreurBavarde(nom: string) {
  const erreur = new Error(
    `Consignes secrètes de ${suite} ; ligne de ${P} : « je prépare un atelier »`,
  );
  erreur.name = nom;
  return erreur;
}

/**
 * Ce que `faire` écrit par `console.warn`, chaque ligne lue : un seul argument, du JSON, sans rien du
 * message de l'erreur. Copié avant `mockRestore`, qui efface les appels notés.
 */
async function journalDe(faire: () => Promise<void>) {
  const avertissements = spyOn(console, "warn").mockImplementation(() => {});
  let appels: unknown[][] = [];
  try {
    await faire();
  } finally {
    appels = [...avertissements.mock.calls];
    avertissements.mockRestore();
  }
  const texte = JSON.stringify(appels);
  expect(texte).not.toContain("secrètes");
  expect(texte).not.toContain(P);
  expect(texte).not.toContain("atelier");
  return appels.map((appel) => {
    expect(appel).toHaveLength(1);
    return JSON.parse(String(appel[0])) as Record<string, unknown>;
  });
}

describe("la passe de la boucle", () => {
  test("une étape qui casse : les suivantes tournent, et le journal n'a que le nom de l'erreur (#143)", async () => {
    // Une file dont chaque méthode échoue.
    const enPanne = new Proxy(
      {},
      {
        get: (_cible, cle) =>
          cle === "then"
            ? undefined
            : async () => {
                throw erreurBavarde("PanneDeFile");
              },
      },
    ) as WorkQueue;
    let rapport: RapportPasse | undefined;
    const journal = await journalDe(async () => {
      rapport = await cablerApprentissage({
        database,
        auditStore,
        modele: { provider: "openai", defaultModel: "modele-de-test" },
        resolveApiKey: async () => "cle-de-test",
        owner: `test-cablage-${suite}`,
        environment: { OPENAI_BASE_URL: ADRESSE },
        fetchImpl: fauxFetch,
        queue: enPanne,
        config,
      }).passe();
    });
    // Chaque étape qui passe par la file a cassé ; chacune a quand même eu sa chance, et
    // l'entretien, qui n'y passe pas, a tourné.
    expect(rapport?.echecs).toEqual(["offrir", "analyser", "oublier"]);
    expect(journal).toEqual([
      {
        type: "apprentissage-passe-echouee",
        etape: "offrir",
        erreur: "PanneDeFile",
      },
      {
        type: "apprentissage-passe-echouee",
        etape: "analyser",
        erreur: "PanneDeFile",
      },
      {
        type: "apprentissage-passe-echouee",
        etape: "oublier",
        erreur: "PanneDeFile",
      },
    ]);
  });

  test("une passe complète : offrir, analyser, un seul appel, au modèle configuré ; la suivante ne repaie pas", async () => {
    await oublier();
    reponse = {
      proposition: {
        titre: `Préparer un atelier ${suite}`,
        resume: "Une méthode.",
        consignes:
          "1. Fixe l'objectif de {organisation}. 2. Liste les participants. 3. Prépare trois questions.",
        commande: `atelier-${suite}`,
      },
    };
    const { passe } = cabler();
    const rapport = await passe();
    // `oubliees` compte toute la file de la base : pas d'attente sur lui.
    expect(rapport).toMatchObject({
      offertes: 1,
      analysees: 1,
      proposees: 1,
      echecs: [],
    });
    expect(appels.map((appel) => appel.url)).toEqual([
      `${ADRESSE}/chat/completions`,
    ]);
    expect(appels[0]?.corps).toContain("UN message 1");

    const suivante = await passe();
    expect(suivante.offertes).toBe(0);
    expect(appels).toHaveLength(1);
  });

  test("un balayage à vide : aucun appel, et la clé n'est même pas lue", async () => {
    await oublier();
    await activer(false);
    try {
      const { passe } = cabler();
      const debut = performance.now();
      const rapports = [];
      for (let n = 0; n < 5; n++) rapports.push(await passe());
      const parPasse = (performance.now() - debut) / 5;
      // Mesuré, pas exigé : ce qu'une passe sans conversation à analyser coûte en temps.
      console.info(
        JSON.stringify({
          type: "apprentissage-balayage-a-vide",
          millisecondesParPasse: Math.round(parPasse),
        }),
      );
      for (const rapport of rapports)
        expect(rapport).toMatchObject({
          offertes: 0,
          analysees: 0,
          proposees: 0,
          echecs: [],
        });
      expect(appels).toHaveLength(0);
      expect(cles).toBe(0);
    } finally {
      await activer(true);
    }
  });

  test("l'interrupteur de la personne coupé : rien n'est offert ni envoyé", async () => {
    await oublier();
    await activer(false);
    try {
      const rapport = await cabler().passe();
      expect(rapport.offertes).toBe(0);
      expect(appels).toHaveLength(0);
      expect(await analysesDeP()).toHaveLength(0);
    } finally {
      await activer(true);
    }
  });

  test("coupé entre l'offre et la passe suivante : l'élément est clos sans appel", async () => {
    await oublier();
    const cable = cabler();
    expect(
      await offrirConversations({
        magasin: cable.magasin,
        queue,
        modele: cable.modele,
        config,
        owner: `test-cablage-${suite}`,
      }),
    ).toBe(1);
    await activer(false);
    try {
      await cable.passe();
      expect(appels).toHaveLength(0);
      expect(await analysesDeP()).toHaveLength(0);
      const [element] = await elementsDeP();
      expect(element?.finishedAt).not.toBeNull();
    } finally {
      await activer(true);
    }
  });

  test("l'instance coupée : ni offre ni appel, mais l'entretien tourne, l'effacement est une promesse", async () => {
    await oublier();
    const [vieille] = await database
      .insert(apprentissagePropositions)
      .values({
        userId: P,
        threadId: null,
        titre: "Vieille",
        resume: "",
        consignes: "Des consignes.",
        commande: `vieille-${suite}`,
        empreinte: "x",
        createdAt: ilYA(31 * 24 * HEURE),
      })
      .returning();
    const rapport = await cabler({ ...config, actif: false }).passe();
    expect(rapport.offertes).toBe(0);
    expect(appels).toHaveLength(0);
    const [apres] = await database
      .select()
      .from(apprentissagePropositions)
      .where(eq(apprentissagePropositions.id, vieille?.id ?? ""));
    expect(apres?.statut).toBe("expiree");
  });

  test("un forfait (plan) : aucune analyse, aucune clé lue", async () => {
    await oublier();
    const cable = cabler(config, {
      provider: "openai",
      defaultModel: "modele-de-test",
      plan: { provider: "claude" },
    });
    expect(cable.modele).toBeNull();
    const rapport = await cable.passe();
    expect(rapport.offertes).toBe(0);
    expect(appels).toHaveLength(0);
    expect(cles).toBe(0);
  });

  test("la file est oubliée : un élément fini depuis plus d'un jour part, un récent reste", async () => {
    await oublier();
    await activer(false);
    try {
      const vieux = `vieux-${suite}:3`;
      const recent = `recent-${suite}:3`;
      await database.insert(workItems).values([
        {
          kind: APPRENTISSAGE_KIND,
          key: vieux,
          attempts: 1,
          finishedAt: ilYA(2 * 24 * HEURE),
        },
        {
          kind: APPRENTISSAGE_KIND,
          key: recent,
          attempts: 1,
          finishedAt: ilYA(HEURE),
        },
      ]);
      const rapport = await cabler().passe();
      expect(rapport.oubliees).toBeGreaterThanOrEqual(1);
      expect((await elementsDeP()).map((element) => element.key)).toEqual([
        recent,
      ]);
    } finally {
      await activer(true);
    }
  });
});

describe("les coûts relevés par la revue de #44", () => {
  test("échec à la dernière tentative : noté, même si la conversation est reprise pendant l'appel", async () => {
    await oublier();
    panne = "503";
    const { passe } = cabler();
    try {
      for (let tentative = 1; tentative <= 3; tentative++) {
        if (tentative === 3)
          // Reprise pendant le dernier appel : relue, elle ne serait plus « prête ».
          pendantLAppel = async () => {
            await database
              .update(localThreads)
              .set({ updatedAt: new Date() })
              .where(eq(localThreads.id, fil.un));
          };
        await passe();
        await repriseImmediate();
      }
      expect(appels).toHaveLength(3);
      const notees = await analysesDeP();
      expect(notees.map((a) => [a.issue, a.messagesPersonne])).toEqual([
        ["echec", 3],
      ]);
    } finally {
      await database
        .update(localThreads)
        .set({ updatedAt: ilYA(3 * HEURE) })
        .where(eq(localThreads.id, fil.un));
    }
  });

  test("un appel coupé par son délai : noté en échec à la première tentative, jamais retenté", async () => {
    await oublier();
    panne = "delai";
    const { passe } = cabler();
    await passe();
    expect(appels).toHaveLength(1);
    expect((await analysesDeP()).map((a) => a.issue)).toEqual(["echec"]);
    const [element] = await elementsDeP();
    expect(element?.finishedAt).not.toBeNull();
    await repriseImmediate();
    await passe();
    expect(appels).toHaveLength(1);
  });

  test("le bail perdu pendant la prise : l'élément n'est pas payé une seconde fois", async () => {
    await oublier();
    await conversation(fil.deux, "DEUX", ilYA(2 * HEURE));
    try {
      // Pendant le premier appel, un autre réplica reprend l'élément qui attend son tour.
      pendantLAppel = async (corps) => {
        pendantLAppel = null;
        const autre = corps.includes("UN message") ? fil.deux : fil.un;
        await database
          .update(workItems)
          .set({
            claimedBy: `autre-replica-${suite}`,
            leaseUntil: sql`now() + interval '2 minutes'`,
          })
          .where(
            and(
              eq(workItems.kind, APPRENTISSAGE_KIND),
              like(workItems.key, `${autre}:%`),
            ),
          );
      };
      const rapport = await cabler().passe();
      expect(rapport.offertes).toBe(2);
      expect(appels).toHaveLength(1);
      expect(rapport.analysees).toBe(1);
    } finally {
      await oublier();
      await database.delete(localThreads).where(eq(localThreads.id, fil.deux));
      await database
        .delete(channels)
        .where(eq(channels.id, `channel_${fil.deux}`));
    }
  });
});

// --- Le menu `/` et les routes ------------------------------------------------------------------

const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };
const pluginStore = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: { readSecret: async () => null } as never,
  encryptionKey: "x".repeat(44),
  policy: () => policy,
});

const quiEst = (id: string) =>
  (async (context, next) => {
    context.set("actor", {
      id,
      email: email(id),
      role: id === ADMIN ? "admin" : "user",
    } as never);
    await next();
  }) as Parameters<typeof createPluginRoutes>[1];

function pluginRoutesPour(id: string) {
  return createPluginRoutes(
    pluginStore as never,
    quiEst(id),
    async () => true,
    undefined,
    undefined,
    undefined,
    // Le menu que `index.ts` donne à `createApp` : celui du câblage.
    cabler().menu,
  );
}

function routesPour(id: string, partage: boolean) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    apprentissageRoutes({
      requireUser: quiEst(id),
      magasin: cabler().magasin,
      config,
      partage,
    }),
  );
  return app;
}

const json = (corps: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(corps),
});

async function competenceApprise(commande: string) {
  await database.insert(skills).values({
    id: commande,
    slug: commande,
    ownerUserId: P,
    title: `Méthode ${commande}`,
    summary: `Résumé ${commande}`,
    instructions: `Consignes de ${commande}.`,
    origin: "apprentissage",
    installedBy: email(P),
  });
}

type Tenus = {
  skills: { slug: string }[];
  apprises?: { slug: string; title: string; summary: string }[];
};

describe("le menu `/` : les compétences apprises de la personne qui lit", () => {
  const commande = `menu-${suite}`;

  beforeAll(() => competenceApprise(commande));

  test("P, sur un collègue IA intégré : à part de ce que le collègue tient, sans les consignes", async () => {
    const reponse = await pluginRoutesPour(P).request(`/for/${integre}`);
    expect(reponse.status).toBe(200);
    const tenus = (await reponse.json()) as Tenus;
    expect(tenus.apprises).toEqual([
      {
        slug: commande,
        title: `Méthode ${commande}`,
        summary: `Résumé ${commande}`,
      },
    ]);
    expect(tenus.skills.map((s) => s.slug)).not.toContain(commande);
    expect(JSON.stringify(tenus)).not.toContain(`Consignes de ${commande}`);
  });

  test("Q et l'admin, sur le même collègue : rien de P", async () => {
    for (const qui of [Q, ADMIN]) {
      const texte = await (
        await pluginRoutesPour(qui).request(`/for/${integre}`)
      ).text();
      expect(texte).not.toContain(commande);
    }
  });

  test("la lecture des compétences apprises casse : ce que le collègue tient part quand même, sans elles, et le journal n'a que le nom de l'erreur (#143)", async () => {
    const routes = createPluginRoutes(
      pluginStore as never,
      quiEst(P),
      async () => true,
      undefined,
      undefined,
      undefined,
      async () => {
        throw erreurBavarde("PanneDeLecture");
      },
    );
    let reponse = new Response(null, { status: 599 });
    const journal = await journalDe(async () => {
      reponse = await routes.request(`/for/${integre}`);
    });
    expect(reponse.status).toBe(200);
    const tenus = (await reponse.json()) as Tenus;
    expect(tenus).not.toHaveProperty("apprises");
    expect(tenus).toEqual(
      JSON.parse(JSON.stringify(await pluginStore.listForAgent(integre))),
    );
    expect(journal).toEqual([
      { type: "apprentissage-menu-illisible", erreur: "PanneDeLecture" },
    ]);
  });

  test("P, sur un collègue IA sur un agent externe : rien, son run ne les recevrait pas", async () => {
    const texte = await (
      await pluginRoutesPour(P).request(`/for/${externe}`)
    ).text();
    expect(texte).not.toContain(commande);
  });

  /**
   * L'accueil route un message sans `@` vers un collègue IA qui accepte toutes les commandes choisies
   * (`/api/route`, `skillSlugs`). Une compétence apprise choisie dans le menu `/` de l'accueil doit y
   * trouver les collègues qui la reçoivent : ceux du menu, pour la personne qui écrit.
   */
  function routagePour(
    annuaire: string[],
    reglages: ApprentissageConfig = config,
  ) {
    const profil = (id: string) =>
      ({
        id,
        name: id,
        roleDescription: id,
        visibility: "public",
        deletedAt: null,
        ownerUserId: ADMIN,
      }) as AgentProfile;
    const candidats: string[][] = [];
    const service = createCoworkerRoutingService({
      store: {
        list: async () => annuaire.map(profil),
      } as unknown as AgentProfileStore,
      router: {
        route: async (
          _texte: string,
          liste: { id: string; name: string }[],
        ) => {
          candidats.push(liste.map((candidat) => candidat.id));
          return {
            agentId: liste[0]?.id ?? "",
            name: liste[0]?.name ?? "",
            reason: "le premier",
            fallback: false,
            undecided: null,
          };
        },
      } as unknown as IntentRouter,
      skillsFor: commandesPourLeRoutage(
        async (agentId) =>
          (await pluginStore.listForAgent(agentId)).skills.map((s) => s.slug),
        cabler(reglages).menu,
      ),
    });
    const router = (qui: string) =>
      service.route({
        actor: { id: qui, email: email(qui), role: "user" },
        text: "Prépare l'atelier de jeudi",
        skillSlugs: [commande],
      });
    return { router, candidats };
  }

  test("l'accueil route la compétence apprise de P vers les collègues IA intégrés, et seulement pour P", async () => {
    const { router, candidats } = routagePour([integre, externe]);
    expect(await router(P)).toMatchObject({
      kind: "selected",
      agentId: integre,
    });
    // Le collègue externe n'est pas candidat : son run ne la recevrait pas.
    expect(candidats).toEqual([[integre]]);
    expect(await router(Q)).toEqual({ kind: "none" });
    expect(candidats).toHaveLength(1);
  });

  test("l'accueil, avec le seul collègue IA externe : personne pour la compétence apprise", async () => {
    const { router } = routagePour([externe]);
    expect(await router(P)).toEqual({ kind: "none" });
  });

  test("P coupe son interrupteur : sa compétence ne sert plus, ni au menu ni à l'accueil ; rallumé, elle revient", async () => {
    await activer(false);
    try {
      expect(await cabler().livrables(P)).toEqual([]);
      // Ce que `index.ts` donne aux runs et au menu `/` : la même livraison, pas le magasin (#143).
      expect(await cabler().pourLesRuns(P)()).toEqual([]);
      expect(await cabler().menu(P, integre)).toEqual([]);
      const texte = await (
        await pluginRoutesPour(P).request(`/for/${integre}`)
      ).text();
      expect(texte).not.toContain(commande);
      expect(await routagePour([integre]).router(P)).toEqual({ kind: "none" });
    } finally {
      await activer(true);
    }
    // Elle est restée dans sa liste : rallumé, elle resert.
    expect((await cabler().livrables(P)).map((c) => c.slug)).toContain(
      commande,
    );
    expect((await cabler().pourLesRuns(P)()).map((c) => c.slug)).toContain(
      commande,
    );
    expect((await cabler().menu(P, integre)).map((c) => c.slug)).toContain(
      commande,
    );
  });

  test("l'instance coupée (`APPRENTISSAGE=coupe`) : plus aucune compétence apprise ne sert", async () => {
    const coupee = { ...config, actif: false };
    expect(await cabler(coupee).livrables(P)).toEqual([]);
    expect(await cabler(coupee).pourLesRuns(P)()).toEqual([]);
    expect(await cabler(coupee).menu(P, integre)).toEqual([]);
    expect(await routagePour([integre], coupee).router(P)).toEqual({
      kind: "none",
    });
  });
});

describe("le partage n'existe pas dans l'édition personnelle, sur aucune de ses huit routes", () => {
  test("chaque route répond 404, et rien ne change", async () => {
    const commande = `perso-${suite}`;
    await competenceApprise(commande);
    const demande = await cabler().magasin.demanderPartage(
      { id: P, email: email(P) },
      commande,
      { titre: `Méthode ${commande}`, resume: "", consignes: "Des consignes." },
    );
    const texte = {
      titre: "Un titre",
      resume: "",
      consignes: "Des consignes.",
    };
    const personne = routesPour(P, false);
    const admin = routesPour(ADMIN, false);
    const statuts = {
      relecture: (await personne.request("/partages/relecture", json(texte)))
        .status,
      lire: (await personne.request("/partages")).status,
      demander: (await personne.request("/partages", json({}))).status,
      retirer: (
        await personne.request(`/partages/${demande.id}`, {
          method: "DELETE",
        })
      ).status,
      lireAdmin: (await admin.request("/admin/partages")).status,
      valider: (
        await admin.request(`/admin/partages/${demande.id}/valider`, json({}))
      ).status,
      refuser: (
        await admin.request(`/admin/partages/${demande.id}/refuser`, json({}))
      ).status,
      // Escouade (#630) : les services à choisir à la validation.
      services: (await admin.request("/admin/services")).status,
    };
    expect(statuts).toEqual({
      relecture: 404,
      lire: 404,
      demander: 404,
      retirer: 404,
      lireAdmin: 404,
      valider: 404,
      refuser: 404,
      services: 404,
    });
    const [inchangee] = await database
      .select({ statut: apprentissagePartages.statut })
      .from(apprentissagePartages)
      .where(eq(apprentissagePartages.id, demande.id));
    expect(inchangee?.statut).toBe("demandee");
  });
});

describe("supprimer une compétence dont le partage a été refusé", () => {
  test("le refus reste dans l'historique de l'admin : seule une demande ouverte est retirée", async () => {
    const commande = `refusee-${suite}`;
    await competenceApprise(commande);
    const magasin = cabler().magasin;
    const demande = await magasin.demanderPartage(
      { id: P, email: email(P) },
      commande,
      { titre: `Méthode ${commande}`, resume: "", consignes: "Des consignes." },
    );
    await magasin.refuserPartage(
      { id: ADMIN, email: email(ADMIN) },
      demande.id,
      "Trop proche d'une autre.",
    );
    const suppression = await pluginRoutesPour(P).request(
      `/skills/${commande}`,
      { method: "DELETE" },
    );
    expect(suppression.status).toBe(200);
    const [apres] = await database
      .select({ statut: apprentissagePartages.statut })
      .from(apprentissagePartages)
      .where(eq(apprentissagePartages.id, demande.id));
    expect(apres?.statut).toBe("refusee");
  });
});
