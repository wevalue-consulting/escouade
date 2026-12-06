// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  APPRENTISSAGE_KIND,
  analyserConversations,
  offrirConversations,
} from "../src/apprentissage/analyse";
import { type ApprentissageConfig, DEFAUTS } from "../src/apprentissage/config";
import { creerModele } from "../src/apprentissage/modele";
import { apprentissageRoutes } from "../src/apprentissage/routes";
import { creerMagasin } from "../src/apprentissage/store";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import type { ActionPolicy } from "../src/computer/policy";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  apprentissageAnalyses,
  apprentissagePartages,
  apprentissagePropositions,
  apprentissageReglages,
  auditEvents,
  channelMemberships,
  channels,
  channelThreads,
  localThreads,
  pluginGrants,
  skills,
  skillTools,
  users,
  workItems,
} from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * L'apprentissage de bout en bout, sur la base de test : les quatre garanties de
 * `docs/souverainete/apprentissage.md` (section 12).
 *
 * 1. Jamais de proposition à partir des conversations d'autrui.
 * 2. Jamais de partage sans la validation d'un admin.
 * 3. Le refus est respecté.
 * 4. Aucun appel sortant autre que le modèle configuré.
 *
 * Le modèle est un faux branché par `fetchImpl` : il note chaque appel (adresse et corps) et répond
 * ce qu'on lui dit de répondre.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const queue = createWorkQueue(database);

const suite = randomUUID().slice(0, 8);
const alice = `user_appr_alice_${suite}`;
const bob = `user_appr_bob_${suite}`;
const admin = `user_appr_admin_${suite}`;
const collegue = `agent_appr_${suite}`;
const autreCollegue = `agent_appr_autre_${suite}`;
/** Un collègue IA qu'Alice possède : elle y pose ses compétences écrites à la main. */
const collegueDAlice = `agent_appr_a_alice_${suite}`;
const ADRESSE_MODELE = `https://modele-${suite}.exemple.test/v1`;

const acteur = {
  alice: { id: alice, email: `alice-${suite}@exemple.test` },
  bob: { id: bob, email: `bob-${suite}@exemple.test` },
  admin: { id: admin, email: `admin-${suite}@exemple.test` },
};

/** Les conversations, nommées par ce qu'elles mettent à l'épreuve. */
const fil = {
  alice: `thread_appr_alice_${suite}`,
  bob: `thread_appr_bob_${suite}`,
  aliceAPlusieurs: `thread_appr_partage_${suite}`,
  aliceRecente: `thread_appr_recente_${suite}`,
  aliceAncienne: `thread_appr_ancienne_${suite}`,
  serveur: `thread_appr_serveur_${suite}`,
  aliceQuittee: `thread_appr_quittee_${suite}`,
  rattacheABob: `thread_appr_rattache_${suite}`,
};

const config: ApprentissageConfig = {
  ...DEFAUTS,
  actif: true,
  inactiviteMs: 60 * 60_000,
  // Assez haut pour que les restes d'une exécution interrompue ne gênent pas ; le test des plafonds
  // fixe les siens.
  analysesParPersonne: 1_000,
  analysesParInstance: 100_000,
  termesSensibles: [`Acme${suite}`],
};

// --- Le faux modèle ------------------------------------------------------------------------------

type Appel = { url: string; corps: string };
const appels: Appel[] = [];
let prochaineReponse: unknown = { proposition: null };
let statutModele = 200;

const fauxFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  appels.push({ url: String(url), corps: String(init?.body ?? "") });
  if (statutModele !== 200)
    return new Response("indisponible", { status: statutModele });
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(prochaineReponse) } }],
      usage: {
        prompt_tokens: 6_000,
        completion_tokens: 120,
        prompt_tokens_details: { cached_tokens: 0 },
      },
    }),
    { status: 200 },
  );
}) as unknown as typeof fetch;

const modele = creerModele({
  provider: "openai",
  model: "modele-de-test",
  resolveApiKey: async () => "cle-de-test",
  environment: { OPENAI_BASE_URL: ADRESSE_MODELE },
  fetchImpl: fauxFetch,
});

function proposition(titre: string, commande: string) {
  return {
    proposition: {
      titre,
      resume: "Une méthode reprise d'une conversation.",
      consignes:
        "1. Fixe l'objectif de {organisation}. 2. Liste les participants. 3. Prépare trois questions.",
      commande,
    },
  };
}

// --- Les données ---------------------------------------------------------------------------------

const ilYA = (ms: number) => new Date(Date.now() - ms);
const HEURE = 60 * 60_000;

/** Trois messages assez longs de la personne, marqués pour savoir d'où vient un texte. */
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

async function conversation(input: {
  threadId: string;
  ownerId: string;
  membres: string[];
  /** Qui voit ce fil comme le sien (`channel_threads.user_id`). */
  correspondance?: string;
  marque: string;
  misAJour: Date;
}) {
  const channelId = `channel_${input.threadId}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: input.threadId, description: "" });
  for (const userId of input.membres)
    await database.insert(channelMemberships).values({ channelId, userId });
  if (input.correspondance)
    await database.insert(channelThreads).values({
      userId: input.correspondance,
      channelId,
      threadId: input.threadId,
    });
  await database.insert(localThreads).values({
    id: input.threadId,
    ownerId: input.ownerId,
    agentId: collegue,
    messages: messages(input.marque),
    createdAt: input.misAJour,
    updatedAt: input.misAJour,
  });
  return channelId;
}

async function activer(userId: string, actif: boolean) {
  await database
    .insert(apprentissageReglages)
    .values({ userId, actif, actifDepuis: actif ? ilYA(24 * HEURE) : null })
    .onConflictDoUpdate({
      target: apprentissageReglages.userId,
      set: { actif, actifDepuis: actif ? ilYA(24 * HEURE) : null },
    });
}

async function oublierAnalyses() {
  await database
    .delete(apprentissageAnalyses)
    .where(inArray(apprentissageAnalyses.userId, [alice, bob]));
  await database
    .delete(apprentissagePropositions)
    .where(inArray(apprentissagePropositions.userId, [alice, bob]));
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, APPRENTISSAGE_KIND),
        like(workItems.key, `%${suite}%`),
      ),
    );
}

beforeAll(async () => {
  // Le rôle n'est pas une colonne de `users` : l'administrateur l'est par l'acteur des routes.
  for (const [id, email] of [
    [alice, acteur.alice.email],
    [bob, acteur.bob.email],
    [admin, acteur.admin.email],
  ] as const)
    await database
      .insert(users)
      .values({ id, email, name: id.replace(`_${suite}`, "") });
  for (const id of [collegue, autreCollegue, collegueDAlice]) {
    await database
      .insert(agents)
      .values({ id, name: id, type: "remote_ag_ui", configuration: {} });
    await database.insert(agentProfiles).values({
      agentId: id,
      ownerUserId: id === collegueDAlice ? alice : null,
      title: id,
      roleDescription: "Pour un test.",
      avatarSeed: id,
      visibility: "private",
    });
  }

  const terminee = ilYA(2 * HEURE);
  await conversation({
    threadId: fil.alice,
    ownerId: alice,
    membres: [alice],
    correspondance: alice,
    marque: "ALICE",
    misAJour: terminee,
  });
  await conversation({
    threadId: fil.bob,
    ownerId: bob,
    membres: [bob],
    correspondance: bob,
    marque: "BOB",
    misAJour: terminee,
  });
  // Le fil d'Alice dans une conversation à deux : il porte aussi ce que Bob a écrit.
  await conversation({
    threadId: fil.aliceAPlusieurs,
    ownerId: alice,
    membres: [alice, bob],
    correspondance: alice,
    marque: "A-DEUX",
    misAJour: terminee,
  });
  await conversation({
    threadId: fil.aliceRecente,
    ownerId: alice,
    membres: [alice],
    correspondance: alice,
    marque: "RECENTE",
    misAJour: ilYA(5 * 60_000),
  });
  // Terminée avant qu'Alice active l'apprentissage : rien d'antérieur n'est analysé.
  await conversation({
    threadId: fil.aliceAncienne,
    ownerId: alice,
    membres: [alice],
    correspondance: alice,
    marque: "ANCIENNE",
    misAJour: ilYA(48 * HEURE),
  });
  // Une conversation à deux qu'Alice a quittée : Bob y reste seul, le fil d'Alice porte ce qu'il a
  // écrit.
  await conversation({
    threadId: fil.aliceQuittee,
    ownerId: alice,
    membres: [bob],
    correspondance: alice,
    marque: "QUITTEE",
    misAJour: terminee,
  });
  // Un fil d'Alice que la correspondance rattache à Bob : incohérent, donc jamais lu.
  await conversation({
    threadId: fil.rattacheABob,
    ownerId: alice,
    membres: [alice],
    correspondance: bob,
    marque: "RATTACHE",
    misAJour: terminee,
  });
  // Un fil du propriétaire serveur, rangé dans la conversation privée d'Alice.
  await conversation({
    threadId: fil.serveur,
    ownerId: `server_${suite}`,
    membres: [alice],
    marque: "SERVEUR",
    misAJour: terminee,
  });
  await activer(alice, true);
  await activer(bob, false);
});

afterAll(async () => {
  await oublierAnalyses();
  await database
    .delete(apprentissagePartages)
    .where(inArray(apprentissagePartages.demandeurId, [alice, bob]));
  await database.delete(skills).where(like(skills.slug, `%${suite}%`));
  await database
    .delete(pluginGrants)
    .where(
      inArray(pluginGrants.agentId, [collegue, autreCollegue, collegueDAlice]),
    );
  await database
    .delete(localThreads)
    .where(inArray(localThreads.id, Object.values(fil)));
  await database
    .delete(channels)
    .where(like(channels.id, `channel_thread_appr_%${suite}`));
  await database
    .delete(agents)
    .where(inArray(agents.id, [collegue, autreCollegue, collegueDAlice]));
  await database.delete(users).where(inArray(users.id, [alice, bob, admin]));
  await database.$client.close();
});

const passage = (reglages: ApprentissageConfig = config) => {
  const magasin = creerMagasin(database, auditStore, reglages);
  const options = {
    magasin,
    queue,
    modele,
    config: reglages,
    owner: `test-${suite}`,
    limite: 20,
  };
  return {
    magasin,
    offrir: () => offrirConversations(options),
    analyser: () => analyserConversations(options),
  };
};

const magasin = creerMagasin(database, auditStore, config);

/** Ce que la base contient pour ces personnes, pour comparer à ce qu'on attend. */
async function propositionsDe(userId: string) {
  return await database
    .select()
    .from(apprentissagePropositions)
    .where(eq(apprentissagePropositions.userId, userId));
}

async function analysesDe(userId: string) {
  return await database
    .select()
    .from(apprentissageAnalyses)
    .where(eq(apprentissageAnalyses.userId, userId));
}

// --- Les routes ----------------------------------------------------------------------------------

function routesPour(
  qui: keyof typeof acteur,
  options: { partage?: boolean } = {},
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    apprentissageRoutes({
      requireUser: async (context, next) => {
        context.set("actor", {
          ...acteur[qui],
          role: qui === "admin" ? "admin" : "user",
        } as never);
        await next();
      },
      magasin,
      config,
      partage: options.partage ?? true,
    }),
  );
  return app;
}

const json = (corps: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(corps),
});

const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };
const pluginStore = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: { readSecret: async () => null } as never,
  encryptionKey: "x".repeat(44),
  policy: () => policy,
});

function pluginRoutesPour(qui: keyof typeof acteur) {
  return createPluginRoutes(
    pluginStore as never,
    async (context, next) => {
      context.set("actor", {
        ...acteur[qui],
        role: qui === "admin" ? "admin" : "user",
      } as never);
      await next();
    },
    async () => true,
  );
}

// =================================================================================================

describe("1. jamais de proposition à partir des conversations d'autrui", () => {
  test("seule la conversation privée et terminée d'Alice, qui a activé, est prête", async () => {
    const pretes = await magasin.conversationsPretes(100);
    const siennes = pretes.filter((c) => c.threadId.endsWith(suite));
    expect(siennes).toEqual([
      { threadId: fil.alice, userId: alice, messagesPersonne: 3 },
    ]);
  });

  test("la prise relit tout : ni la conversation de Bob sous Alice, ni l'inverse", async () => {
    expect(await magasin.charger(fil.bob, alice)).toBeNull();
    expect(await magasin.charger(fil.bob, bob)).toBeNull();
    expect(await magasin.charger(fil.alice, bob)).toBeNull();
    expect(await magasin.charger(fil.aliceAPlusieurs, alice)).toBeNull();
    expect(await magasin.charger(fil.aliceQuittee, alice)).toBeNull();
    expect(await magasin.charger(fil.rattacheABob, alice)).toBeNull();
    expect(await magasin.charger(fil.serveur, alice)).toBeNull();
    expect(await magasin.charger(fil.serveur, `server_${suite}`)).toBeNull();
    expect((await magasin.charger(fil.alice, alice))?.messages).toHaveLength(5);
  });

  test("une offre forgée pour le fil de Bob au nom d'Alice n'atteint pas le modèle", async () => {
    await oublierAnalyses();
    // Bob a activé lui aussi : sa conversation est prête, mais pour lui seul.
    await activer(bob, true);
    appels.length = 0;
    try {
      await queue.offer({
        kind: APPRENTISSAGE_KIND,
        key: `${fil.bob}:3:forgee`,
        payload: { threadId: fil.bob, userId: alice },
      });
      await passage().analyser();
      expect(appels).toHaveLength(0);
      expect(await propositionsDe(alice)).toHaveLength(0);
      expect(await analysesDe(alice)).toHaveLength(0);
    } finally {
      await activer(bob, false);
      await oublierAnalyses();
    }
  });

  test("le modèle ne reçoit que ce qu'Alice a écrit dans sa conversation", async () => {
    await oublierAnalyses();
    appels.length = 0;
    prochaineReponse = proposition(
      `Préparer un atelier de cadrage ${suite}`,
      `atelier-${suite}`,
    );
    const { offrir, analyser } = passage();
    expect(await offrir()).toBeGreaterThanOrEqual(1);
    const rapport = await analyser();
    expect(rapport.proposees).toBe(1);

    expect(appels).toHaveLength(1);
    const corps = appels[0]?.corps ?? "";
    expect(corps).toContain("ALICE message 1");
    for (const autre of [
      "BOB",
      "A-DEUX",
      "QUITTEE",
      "RATTACHE",
      "RECENTE",
      "ANCIENNE",
      "SERVEUR",
    ])
      expect(corps).not.toContain(`${autre} message`);

    const [faite] = await propositionsDe(alice);
    expect(faite?.threadId).toBe(fil.alice);
    expect(await propositionsDe(bob)).toHaveLength(0);
  });

  test("Bob ne lit, n'accepte ni ne refuse la proposition d'Alice : 404", async () => {
    const [faite] = await propositionsDe(alice);
    const id = faite?.id ?? "";
    const commeBob = routesPour("bob");

    const lues = await commeBob.request("/propositions");
    expect(await lues.json()).toEqual({ propositions: [] });
    expect(
      (await commeBob.request(`/propositions/${id}/accepter`, json({}))).status,
    ).toBe(404);
    expect(
      (await commeBob.request(`/propositions/${id}/refuser`, json({}))).status,
    ).toBe(404);
    // L'admin non plus : aucune route ne lit les propositions de quelqu'un d'autre.
    const commeAdmin = routesPour("admin");
    expect(await (await commeAdmin.request("/propositions")).json()).toEqual({
      propositions: [],
    });

    const [inchangee] = await propositionsDe(alice);
    expect(inchangee?.statut).toBe("en_attente");
  });

  test("Alice voit sa proposition et la conversation d'où elle vient", async () => {
    const reponse = await routesPour("alice").request("/propositions");
    const { propositions } = (await reponse.json()) as {
      propositions: {
        titre: string;
        conversation: { channelId: string } | null;
      }[];
    };
    expect(propositions).toHaveLength(1);
    expect(propositions[0]?.titre).toBe(
      `Préparer un atelier de cadrage ${suite}`,
    );
    expect(propositions[0]?.conversation).toEqual({
      channelId: `channel_${fil.alice}`,
    });
  });
});

describe("3. le refus est respecté", () => {
  test("une conversation déjà analysée dans cet état ne repart pas au modèle", async () => {
    appels.length = 0;
    // La file oublie ses éléments finis au bout d'un jour : seule la trace de l'analyse retient.
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, APPRENTISSAGE_KIND),
          like(workItems.key, `%${suite}%`),
        ),
      );
    const { offrir, analyser } = passage();
    expect(await offrir()).toBe(0);
    await analyser();
    expect(appels).toHaveLength(0);
    expect(await analysesDe(alice)).toHaveLength(1);
  });

  test("le modèle repropose une compétence refusée : elle est écartée", async () => {
    const [faite] = await propositionsDe(alice);
    const refus = await routesPour("alice").request(
      `/propositions/${faite?.id}/refuser`,
      json({}),
    );
    expect(refus.status).toBe(200);

    // Alice reprend la conversation : trois nouveaux messages, donc un nouvel état à analyser.
    // Escouade (#143) : la reprise est postérieure à l'analyse précédente, comme en service. Le
    // test recule la reprise de deux heures pour passer l'inactivité ; il recule donc l'analyse
    // d'avant aussi, sans quoi elle daterait d'après la reprise, et le balayage la croirait faite
    // sur l'état repris.
    await database
      .update(apprentissageAnalyses)
      .set({ createdAt: ilYA(2 * HEURE + 60_000) })
      .where(eq(apprentissageAnalyses.threadId, fil.alice));
    await database
      .update(localThreads)
      .set({
        messages: [...messages("ALICE"), ...messages("ALICE-SUITE")],
        updatedAt: ilYA(2 * HEURE),
      })
      .where(eq(localThreads.id, fil.alice));
    appels.length = 0;
    // Même compétence, titre reformulé et autre commande : l'empreinte la reconnaît.
    prochaineReponse = proposition(
      `Atelier de cadrage, préparer ${suite}`,
      `autre-commande-${suite}`,
    );
    const { offrir, analyser } = passage();
    expect(await offrir()).toBe(1);
    const rapport = await analyser();

    expect(appels).toHaveLength(1);
    expect(rapport.proposees).toBe(0);
    const issues = (await analysesDe(alice)).map((a) => a.issue).sort();
    expect(issues).toEqual(["ecartee", "proposee"]);
    expect(
      (await propositionsDe(alice)).filter((p) => p.statut === "en_attente"),
    ).toHaveLength(0);
  });

  test("l'interrupteur coupé entre l'offre et la prise : aucun appel", async () => {
    await oublierAnalyses();
    appels.length = 0;
    prochaineReponse = proposition(`Une autre méthode ${suite}`, `m-${suite}`);
    const { offrir, analyser } = passage();
    expect(await offrir()).toBe(1);
    await magasin.definirReglage(alice, false);
    await analyser();
    expect(appels).toHaveLength(0);
    expect(await propositionsDe(alice)).toHaveLength(0);
    await activer(alice, true);
  });

  test("activer ne fait pas remonter le passé : actif_depuis est reposé", async () => {
    await magasin.definirReglage(alice, false);
    const reglage = await magasin.definirReglage(alice, true);
    expect(
      Date.now() - new Date(reglage.actifDepuis ?? 0).getTime(),
    ).toBeLessThan(60_000);
    expect(await magasin.charger(fil.alice, alice)).toBeNull();
    await activer(alice, true);
  });
});

describe("4. aucun appel sortant autre que le modèle configuré", () => {
  test("une analyse complète : un appel, à l'adresse du modèle configuré", async () => {
    await oublierAnalyses();
    appels.length = 0;
    prochaineReponse = { proposition: null };
    const { offrir, analyser } = passage();
    await offrir();
    await analyser();
    expect(appels.map((appel) => appel.url)).toEqual([
      `${ADRESSE_MODELE}/chat/completions`,
    ]);
  });

  test("trois échecs du fournisseur : l'analyse est notée en échec et n'est plus reprise", async () => {
    await oublierAnalyses();
    appels.length = 0;
    statutModele = 503;
    try {
      const { offrir, analyser } = passage();
      expect(await offrir()).toBe(1);
      for (let tentative = 1; tentative <= 3; tentative++) {
        await analyser();
        // Le délai de dix minutes avant la reprise, raccourci pour le test.
        await database
          .update(workItems)
          .set({ runAt: sql`now() - interval '1 second'` })
          .where(
            and(
              eq(workItems.kind, APPRENTISSAGE_KIND),
              like(workItems.key, `${fil.alice}:%`),
            ),
          );
      }
      expect(appels).toHaveLength(3);
      expect((await analysesDe(alice)).map((a) => a.issue)).toEqual(["echec"]);
      await analyser();
      expect(appels).toHaveLength(3);
      // La file oublie l'élément ; la trace de l'analyse empêche une nouvelle dépense.
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, APPRENTISSAGE_KIND),
            like(workItems.key, `%${suite}%`),
          ),
        );
      expect(await offrir()).toBe(0);
    } finally {
      statutModele = 200;
    }
  });

  test("plafond de la personne atteint : rien n'est offert ni envoyé", async () => {
    await oublierAnalyses();
    await magasin.noterAnalyse({
      threadId: fil.aliceAncienne,
      userId: alice,
      messagesPersonne: 3,
      issue: "rien",
      jetons: { entree: 0, caches: 0, sortie: 0 },
    });
    appels.length = 0;
    const { offrir, analyser } = passage({ ...config, analysesParPersonne: 1 });
    expect(await offrir()).toBe(0);
    await analyser();
    expect(appels).toHaveLength(0);
  });

  test("plafond de l'instance atteint : rien n'est offert, une offre déjà faite attend", async () => {
    await oublierAnalyses();
    await magasin.noterAnalyse({
      threadId: fil.aliceAncienne,
      userId: alice,
      messagesPersonne: 3,
      issue: "rien",
      jetons: { entree: 0, caches: 0, sortie: 0 },
    });
    const deja = await magasin.analysesDuJourInstance();
    const plafonne = passage({ ...config, analysesParInstance: deja });
    expect(await plafonne.offrir()).toBe(0);

    // Offerte avant que le plafond soit atteint : elle attend, sans appel ni tentative perdue.
    expect(await passage().offrir()).toBe(1);
    appels.length = 0;
    await plafonne.analyser();
    expect(appels).toHaveLength(0);
    const [enAttente] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, APPRENTISSAGE_KIND),
          like(workItems.key, `${fil.alice}:%`),
        ),
      );
    expect(enAttente?.finishedAt ?? null).toBeNull();
    expect(enAttente?.attempts).toBe(0);
  });

  test("instance coupée : rien n'est offert", async () => {
    await oublierAnalyses();
    const { offrir } = passage({ ...config, actif: false });
    expect(await offrir()).toBe(0);
    const reponse = await routesPour("alice").request(
      "/reglage",
      json({ actif: true }, "PUT"),
    );
    expect(reponse.status).toBe(200);
  });
});

describe("2. jamais de partage sans la validation d'un admin", () => {
  const slug = `atelier-${suite}`;
  let demandeId = "";

  test("Alice accepte une proposition : une compétence personnelle", async () => {
    await oublierAnalyses();
    prochaineReponse = proposition(
      `Préparer un atelier de cadrage ${suite}`,
      slug,
    );
    const { offrir, analyser } = passage();
    await offrir();
    await analyser();
    const [faite] = await propositionsDe(alice);
    const reponse = await routesPour("alice").request(
      `/propositions/${faite?.id}/accepter`,
      json({ consignes: "1. Fixe l'objectif. 2. Liste les participants." }),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ slug });
    const [ecrite] = await database
      .select()
      .from(skills)
      .where(eq(skills.slug, slug));
    expect(ecrite?.ownerUserId).toBe(alice);
    expect(ecrite?.origin).toBe("apprentissage");
    expect(ecrite?.instructions).toBe(
      "1. Fixe l'objectif. 2. Liste les participants.",
    );
    // Au registre d'audit, que lisent les admins : la proposition, pas la commande.
    const traces = await database
      .select({
        targetType: auditEvents.targetType,
        targetId: auditEvents.targetId,
        payload: auditEvents.payload,
      })
      .from(auditEvents)
      .where(eq(auditEvents.actorUserId, alice));
    expect(
      traces.some(
        (trace) =>
          trace.targetType === "apprentissage_proposition" &&
          trace.targetId === faite?.id,
      ),
    ).toBe(true);
    expect(JSON.stringify(traces)).not.toContain(slug);
  });

  test("ses compétences apprises ne servent qu'à elle", async () => {
    expect(
      (await magasin.competencesApprisesDe(alice)).map((c) => c.slug),
    ).toEqual([slug]);
    expect(await magasin.competencesApprisesDe(bob)).toEqual([]);
  });

  test("un admin ne voit pas dans la liste des compétences celle qu'Alice n'a pas partagée", async () => {
    const vues = await pluginStore.listSkills({ id: admin, isAdmin: true });
    expect(vues.map((s) => s.slug)).not.toContain(slug);
    const siennes = await pluginStore.listSkills({ id: alice, isAdmin: false });
    expect(siennes.map((s) => s.slug)).toContain(slug);
  });

  test("un admin ne pose pas sur un Bot la compétence qu'Alice n'a pas demandé à partager : 403", async () => {
    const reponse = await pluginRoutesPour("admin").request(
      "/grants",
      json({ kind: "skill", ref: slug, agentId: collegue }),
    );
    expect(reponse.status).toBe(403);
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug))),
    ).toHaveLength(0);
  });

  test("Alice ne pose pas non plus sa compétence apprise sur son propre collègue IA : 403", async () => {
    /*
     * Les accords d'un collègue se lisent par `GET /for/:agentId`, ouvert à tout admin et à
     * quiconque peut le lancer, et servent dans leurs runs. Posée là, la compétence d'Alice serait
     * lue par d'autres qu'elle, sans demande ni validation.
     */
    const aLaMain = `a-la-main-${suite}`;
    const ecrite = await pluginRoutesPour("alice").request(
      "/skills",
      json({
        slug: aLaMain,
        title: "Écrite à la main",
        instructions: "Des consignes écrites par Alice.",
      }),
    );
    expect(ecrite.status).toBe(200);
    // Témoin : sa compétence écrite à la main se pose sur ce collègue, qui est bien le sien.
    const temoin = await pluginRoutesPour("alice").request(
      "/grants",
      json({ kind: "skill", ref: aLaMain, agentId: collegueDAlice }),
    );
    expect(temoin.status).toBe(200);

    const reponse = await pluginRoutesPour("alice").request(
      "/grants",
      json({ kind: "skill", ref: slug, agentId: collegueDAlice }),
    );
    expect(reponse.status).toBe(403);
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug))),
    ).toHaveLength(0);

    // Ce que lit un admin des accords de ce collègue : la compétence écrite, pas l'apprise.
    const tenus = await pluginRoutesPour("admin").request(
      `/for/${collegueDAlice}`,
    );
    expect(tenus.status).toBe(200);
    const texte = await tenus.text();
    expect(texte).toContain(aLaMain);
    expect(texte).not.toContain(slug);
    expect(texte).not.toContain("Liste les participants");
  });

  test("Bob qui essaie de la poser n'apprend pas qu'elle est apprise", async () => {
    const reponse = await pluginRoutesPour("bob").request(
      "/grants",
      json({ kind: "skill", ref: slug, agentId: collegueDAlice }),
    );
    expect(reponse.status).toBe(403);
    // La réponse de toute compétence personnelle d'autrui, sans un mot de l'apprentissage.
    expect(((await reponse.json()) as { error: string }).error).toBe(
      `${slug} is somebody else's skill.`,
    );
  });

  test("un accord posé hors des routes sur une compétence apprise n'est pas lu par GET /for", async () => {
    await database.insert(pluginGrants).values({
      kind: "skill",
      ref: slug,
      agentId: collegueDAlice,
      grantedBy: "hors-des-routes",
      grantedAs: "admin",
    });
    try {
      const tenus = await pluginRoutesPour("admin").request(
        `/for/${collegueDAlice}`,
      );
      expect(tenus.status).toBe(200);
      const texte = await tenus.text();
      expect(texte).not.toContain(slug);
      expect(texte).not.toContain("Liste les participants");
    } finally {
      await database
        .delete(pluginGrants)
        .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug)));
    }
  });

  test("Bob ne demande pas le partage de la compétence d'Alice", async () => {
    const reponse = await routesPour("bob").request(
      "/partages",
      json({
        slug,
        titre: "x",
        resume: "",
        consignes: "Des consignes.",
        confirmation: true,
      }),
    );
    expect(reponse.status).toBe(404);
  });

  test("sans la case cochée, pas de demande", async () => {
    const reponse = await routesPour("alice").request(
      "/partages",
      json({ slug, titre: "x", resume: "", consignes: "Des consignes." }),
    );
    expect(reponse.status).toBe(400);
  });

  test("la relecture relève les données de mission avant la demande", async () => {
    const reponse = await routesPour("alice").request(
      "/partages/relecture",
      json({
        titre: "Atelier",
        resume: "",
        consignes: `Écrire à ${acteur.bob.email} pour Acme${suite}.`,
      }),
    );
    const { alertes } = (await reponse.json()) as {
      alertes: { genre: string }[];
    };
    const genres = alertes.map((a) => a.genre);
    expect(genres).toContain("courriel");
    expect(genres).toContain("terme sensible");

    // La commande aussi : elle se lit avec la demande, et se tape après `/`.
    const commande = await routesPour("alice").request(
      "/partages/relecture",
      json({
        titre: "Relance",
        resume: "",
        consignes: "Relancer après une semaine.",
        commande: `relance-acme${suite}`,
      }),
    );
    const lue = (await commande.json()) as { alertes: { genre: string }[] };
    expect(lue.alertes.map((a) => a.genre)).toContain("terme sensible");
  });

  test("une demande ne change pas le propriétaire de la compétence", async () => {
    const reponse = await routesPour("alice").request(
      "/partages",
      json({
        slug,
        titre: `Préparer un atelier de cadrage ${suite}`,
        resume: "Une méthode.",
        consignes:
          "TEXTE-FIGE : 1. Fixe l'objectif. 2. Liste les participants.",
        confirmation: true,
      }),
    );
    expect(reponse.status).toBe(201);
    demandeId = ((await reponse.json()) as { demande: { id: string } }).demande
      .id;
    expect(await pluginStore.skillOwner(slug)).toBe(alice);
    const accords = await database
      .select()
      .from(pluginGrants)
      .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug)));
    expect(accords).toHaveLength(0);
  });

  test("une deuxième demande ouverte pour la même compétence : 409", async () => {
    const reponse = await routesPour("alice").request(
      "/partages",
      json({
        slug,
        titre: "Autre",
        resume: "",
        consignes: "Autres consignes.",
        confirmation: true,
      }),
    );
    expect(reponse.status).toBe(409);
  });

  test("Alice et Bob ne valident pas : 403", async () => {
    for (const qui of ["alice", "bob"] as const) {
      const routes = routesPour(qui);
      expect(
        (
          await routes.request(
            `/admin/partages/${demandeId}/valider`,
            json({ collegues: [collegue] }),
          )
        ).status,
      ).toBe(403);
      expect((await routes.request("/admin/partages")).status).toBe(403);
      expect(
        (
          await routes.request(
            `/admin/partages/${demandeId}/refuser`,
            json({ motif: "non" }),
          )
        ).status,
      ).toBe(403);
    }
    expect(await pluginStore.skillOwner(slug)).toBe(alice);
  });

  test("ce que voit l'admin d'une demande : le texte figé, les alertes, qui et quand, rien d'autre", async () => {
    const reponse = await routesPour("admin").request(
      "/admin/partages?statut=demandee",
    );
    const { demandes } = (await reponse.json()) as {
      demandes: Record<string, unknown>[];
    };
    const demande = demandes.find((d) => d.id === demandeId);
    expect(demande).toBeDefined();
    expect(Object.keys(demande ?? {}).sort()).toEqual(
      [
        "alertes",
        "consignes",
        "createdAt",
        "decidedAt",
        "demandeur",
        "id",
        "motif",
        "resume",
        "skillSlug",
        "statut",
        "titre",
      ].sort(),
    );
    const texte = JSON.stringify(demandes);
    expect(texte).not.toContain(fil.alice);
    expect(texte).not.toContain("ALICE message");
    expect(texte).not.toContain(`channel_${fil.alice}`);
  });

  test("Alice modifie sa compétence après la demande : la validation partage le texte figé", async () => {
    const modifie = await pluginRoutesPour("alice").request(
      "/skills",
      json({
        slug,
        title: "Titre changé après la demande",
        instructions: "TEXTE-MODIFIE-ENSUITE",
      }),
    );
    expect(modifie.status).toBe(200);
    // Corrigée, elle reste une compétence apprise : livrée à Alice, cachée aux admins.
    const [corrigee] = await database
      .select()
      .from(skills)
      .where(eq(skills.slug, slug));
    expect(corrigee?.origin).toBe("apprentissage");
    expect(
      (await magasin.competencesApprisesDe(alice)).map((c) => c.slug),
    ).toEqual([slug]);
    expect(
      (await pluginStore.listSkills({ id: admin, isAdmin: true })).map(
        (s) => s.slug,
      ),
    ).not.toContain(slug);
    // Un outil qu'Alice a déclaré sur sa compétence : il ne fait pas partie de la demande.
    await database.insert(skillTools).values({
      skillId: slug,
      ref: `serveur-${suite}/outil`,
      declaredBy: acteur.alice.email,
    });

    const reponse = await routesPour("admin").request(
      `/admin/partages/${demandeId}/valider`,
      json({ collegues: [collegue] }),
    );
    expect(reponse.status).toBe(200);
    expect(
      await database
        .select()
        .from(skillTools)
        .where(eq(skillTools.skillId, slug)),
    ).toHaveLength(0);

    const [partagee] = await database
      .select()
      .from(skills)
      .where(eq(skills.slug, slug));
    expect(partagee?.ownerUserId).toBeNull();
    expect(partagee?.instructions).toBe(
      "TEXTE-FIGE : 1. Fixe l'objectif. 2. Liste les participants.",
    );
    expect(partagee?.title).toBe(`Préparer un atelier de cadrage ${suite}`);
    const accords = await database
      .select({ agentId: pluginGrants.agentId, as: pluginGrants.grantedAs })
      .from(pluginGrants)
      .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug)));
    expect(accords).toEqual([{ agentId: collegue, as: "admin" }]);
  });

  test("après la validation, Alice ne modifie plus la compétence partagée : 403", async () => {
    const reponse = await pluginRoutesPour("alice").request(
      "/skills",
      json({ slug, title: "Repris", instructions: "Autre chose." }),
    );
    expect(reponse.status).toBe(403);
    const suppression = await pluginRoutesPour("alice").request(
      `/skills/${slug}`,
      { method: "DELETE" },
    );
    expect(suppression.status).toBe(403);
    // Elle n'est plus apprise par Alice : elle arrive par les accords du collègue.
    expect(await magasin.competencesApprisesDe(alice)).toEqual([]);
  });

  test("une correction ou une suppression partie avant la validation n'écrase pas le texte validé", async () => {
    /*
     * La route a vérifié que la compétence était à Alice, puis l'admin a validé avant que l'écriture
     * arrive. C'est l'écriture elle-même qui relit à qui est la compétence.
     */
    const elle = { id: alice, isAdmin: false };
    await expect(
      pluginStore.installSkill({
        slug,
        title: "Course",
        summary: "",
        instructions: "TEXTE-DE-LA-COURSE",
        ownerUserId: alice,
        by: acteur.alice.email,
        editableBy: elle,
      }),
    ).rejects.toThrow("is somebody else's skill");
    await expect(
      pluginStore.uninstallSkill(slug, acteur.alice.email, elle),
    ).rejects.toThrow("is somebody else's skill");
    const [partagee] = await database
      .select()
      .from(skills)
      .where(eq(skills.slug, slug));
    expect(partagee?.ownerUserId).toBeNull();
    expect(partagee?.instructions).toBe(
      "TEXTE-FIGE : 1. Fixe l'objectif. 2. Liste les participants.",
    );
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug))),
    ).toHaveLength(1);
  });

  test("partagée, la compétence se pose sur d'autres collègues comme toute compétence commune", async () => {
    const reponse = await pluginRoutesPour("admin").request(
      "/grants",
      json({ kind: "skill", ref: slug, agentId: autreCollegue }),
    );
    expect(reponse.status).toBe(200);
  });

  test("valider deux fois : 409", async () => {
    const reponse = await routesPour("admin").request(
      `/admin/partages/${demandeId}/valider`,
      json({ collegues: [collegue] }),
    );
    expect(reponse.status).toBe(409);
  });

  test("un refus de l'admin laisse la compétence personnelle, et Alice lit le motif", async () => {
    const autre = `autre-${suite}`;
    await database.insert(skills).values({
      id: autre,
      slug: autre,
      ownerUserId: alice,
      title: `Autre méthode ${suite}`,
      summary: "",
      instructions: "Des consignes.",
      origin: "apprentissage",
      installedBy: acteur.alice.email,
    });
    const demande = await routesPour("alice").request(
      "/partages",
      json({
        slug: autre,
        titre: `Autre méthode ${suite}`,
        resume: "",
        consignes: "Des consignes.",
        confirmation: true,
      }),
    );
    const id = ((await demande.json()) as { demande: { id: string } }).demande
      .id;
    const refus = await routesPour("admin").request(
      `/admin/partages/${id}/refuser`,
      json({ motif: "Trop proche d'une compétence existante." }),
    );
    expect(refus.status).toBe(200);
    expect(await pluginStore.skillOwner(autre)).toBe(alice);
    const accords = await database
      .select()
      .from(pluginGrants)
      .where(eq(pluginGrants.ref, autre));
    expect(accords).toHaveLength(0);

    const { demandes } = (await (
      await routesPour("alice").request("/partages")
    ).json()) as { demandes: { id: string; statut: string; motif: string }[] };
    const lue = demandes.find((d) => d.id === id);
    expect(lue?.statut).toBe("refusee");
    expect(lue?.motif).toBe("Trop proche d'une compétence existante.");
  });

  test("valider vers un collègue IA qui n'existe pas : 400, rien ne change", async () => {
    const encore = `encore-${suite}`;
    await database.insert(skills).values({
      id: encore,
      slug: encore,
      ownerUserId: alice,
      title: `Encore une méthode ${suite}`,
      summary: "",
      instructions: "Des consignes.",
      origin: "apprentissage",
      installedBy: acteur.alice.email,
    });
    const demande = await magasin.demanderPartage(acteur.alice, encore, {
      titre: `Encore une méthode ${suite}`,
      resume: "",
      consignes: "Des consignes.",
    });
    const reponse = await routesPour("admin").request(
      `/admin/partages/${demande.id}/valider`,
      json({ collegues: [collegue, `agent_inconnu_${suite}`] }),
    );
    expect(reponse.status).toBe(400);
    expect(await pluginStore.skillOwner(encore)).toBe(alice);
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(eq(pluginGrants.ref, encore)),
    ).toHaveLength(0);
  });

  test("dans l'édition personnelle, le partage n'existe pas", async () => {
    const routes = routesPour("alice", { partage: false });
    expect((await routes.request("/partages")).status).toBe(404);
    expect(
      (await routesPour("admin", { partage: false }).request("/admin/partages"))
        .status,
    ).toBe(404);
  });

  test("les totaux de l'admin ne nomment personne", async () => {
    const reponse = await routesPour("admin").request("/admin/consommation");
    expect(reponse.status).toBe(200);
    const texte = await reponse.text();
    expect(texte).not.toContain(alice);
    expect(texte).not.toContain(acteur.alice.email);
    expect(
      (await routesPour("alice").request("/admin/consommation")).status,
    ).toBe(403);
  });

  test("un admin ne modifie ni ne supprime la compétence apprise d'Alice, pas encore partagée : 403", async () => {
    const autre = `autre-${suite}`;
    const ecrite = await pluginRoutesPour("admin").request(
      "/skills",
      json({
        slug: autre,
        title: "Reprise par l'admin",
        instructions: "TEXTE-DE-L-ADMIN",
        global: true,
      }),
    );
    expect(ecrite.status).toBe(403);
    const suppression = await pluginRoutesPour("admin").request(
      `/skills/${autre}`,
      { method: "DELETE" },
    );
    expect(suppression.status).toBe(403);
    const [gardee] = await database
      .select()
      .from(skills)
      .where(eq(skills.slug, autre));
    expect(gardee?.ownerUserId).toBe(alice);
    expect(gardee?.instructions).toBe("Des consignes.");

    // Témoin : la compétence qu'Alice a écrite à la main, l'admin la modifie comme avant.
    const temoin = await pluginRoutesPour("admin").request(
      "/skills",
      json({
        slug: `a-la-main-${suite}`,
        title: "Revue par l'admin",
        instructions: "Des consignes revues.",
      }),
    );
    expect(temoin.status).toBe(200);
  });

  test("une demande retirée par Alice n'est plus montrée à l'admin", async () => {
    const reprise = `reprise-${suite}`;
    await database.insert(skills).values({
      id: reprise,
      slug: reprise,
      ownerUserId: alice,
      title: `Méthode reprise ${suite}`,
      summary: "",
      instructions: "TEXTE-REPRIS",
      origin: "apprentissage",
      installedBy: acteur.alice.email,
    });
    const demande = await magasin.demanderPartage(acteur.alice, reprise, {
      titre: `Méthode reprise ${suite}`,
      resume: "",
      consignes: "TEXTE-REPRIS",
    });
    const retrait = await routesPour("alice").request(
      `/partages/${demande.id}`,
      { method: "DELETE" },
    );
    expect(retrait.status).toBe(200);

    const vues = await routesPour("admin").request("/admin/partages");
    expect(vues.status).toBe(200);
    const texte = await vues.text();
    expect(texte).not.toContain(demande.id);
    expect(texte).not.toContain("TEXTE-REPRIS");
    expect(
      (await routesPour("admin").request("/admin/partages?statut=retiree"))
        .status,
    ).toBe(400);
    // Alice, elle, voit toujours sa demande retirée.
    const { demandes } = (await (
      await routesPour("alice").request("/partages")
    ).json()) as { demandes: { id: string; statut: string }[] };
    expect(demandes.find((d) => d.id === demande.id)?.statut).toBe("retiree");
  });

  test("la commande est relue avec le texte de la demande", async () => {
    const commande = `relance-acme${suite}`;
    await database.insert(skills).values({
      id: commande,
      slug: commande,
      ownerUserId: alice,
      title: "Relancer un partenaire",
      summary: "",
      instructions: "Relancer après une semaine.",
      origin: "apprentissage",
      installedBy: acteur.alice.email,
    });
    const demande = await magasin.demanderPartage(acteur.alice, commande, {
      titre: "Relancer un partenaire",
      resume: "",
      consignes: "Relancer après une semaine.",
    });
    expect(demande.alertes.map((a) => a.genre)).toContain("terme sensible");
  });

  test("un accord resté sur une commande ne passe pas à la compétence apprise qui la prend", async () => {
    /*
     * Les accords nomment une commande, sans clé vers la compétence : une compétence supprimée avec
     * sa propriétaire laisse les siens. La compétence qu'Alice accepte sous cette commande n'en
     * hérite pas.
     */
    const reste = `reste-${suite}`;
    await database.insert(pluginGrants).values({
      kind: "skill",
      ref: reste,
      agentId: collegue,
      grantedBy: "une-ancienne-competence",
      grantedAs: "admin",
    });
    const [enAttente] = await database
      .insert(apprentissagePropositions)
      .values({
        userId: alice,
        threadId: null,
        titre: `Relancer un fournisseur ${suite}`,
        resume: "",
        consignes: "Des consignes de relance.",
        commande: reste,
        empreinte: `reste-${suite}`,
      })
      .returning();
    const reponse = await routesPour("alice").request(
      `/propositions/${enAttente?.id}/accepter`,
      json({}),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ slug: reste });
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(
          and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, reste)),
        ),
    ).toHaveLength(0);
  });

  test("un identifiant qui n'a pas la forme d'un UUID : 404, pas 500", async () => {
    const routes = routesPour("alice");
    expect(
      (await routes.request("/propositions/pas-un-uuid/refuser", json({})))
        .status,
    ).toBe(404);
    expect(
      (await routes.request("/partages/1", { method: "DELETE" })).status,
    ).toBe(404);
    expect(
      (
        await routesPour("admin").request(
          "/admin/partages/pas-un-uuid/refuser",
          json({ motif: "non" }),
        )
      ).status,
    ).toBe(404);
  });

  /** Une compétence apprise d'Alice et sa demande de partage, ouverte. */
  async function demandeOuverte(commande: string, consignes: string) {
    await database.insert(skills).values({
      id: commande,
      slug: commande,
      ownerUserId: alice,
      title: `Méthode ${commande}`,
      summary: "",
      instructions: consignes,
      origin: "apprentissage",
      installedBy: acteur.alice.email,
    });
    return await magasin.demanderPartage(acteur.alice, commande, {
      titre: `Méthode ${commande}`,
      resume: "",
      consignes,
    });
  }

  async function statutDe(id: string) {
    const [demande] = await database
      .select({ statut: apprentissagePartages.statut })
      .from(apprentissagePartages)
      .where(eq(apprentissagePartages.id, id));
    return demande?.statut;
  }

  test("Bob ne lit pas les demandes de partage d'Alice", async () => {
    const reponse = await routesPour("bob").request("/partages");
    expect(reponse.status).toBe(200);
    const texte = await reponse.text();
    expect(texte).not.toContain(demandeId);
    expect(texte).not.toContain("TEXTE-FIGE");
    expect(texte).not.toContain("Trop proche d'une compétence existante.");
    expect(JSON.parse(texte)).toEqual({ demandes: [] });
  });

  test("Bob ne retire pas la demande d'Alice : 404, elle reste ouverte", async () => {
    const demande = await demandeOuverte(
      `garde-retrait-${suite}`,
      "TEXTE-DE-LA-DEMANDE-D-ALICE",
    );
    const retrait = await routesPour("bob").request(`/partages/${demande.id}`, {
      method: "DELETE",
    });
    expect(retrait.status).toBe(404);
    expect(await statutDe(demande.id)).toBe("demandee");
  });

  test("la validation ne prend jamais la compétence d'une autre personne sous la même commande : 409", async () => {
    /*
     * La compétence d'Alice disparaît sans passer par `uninstallSkill`, qui retirerait sa demande
     * (test suivant), puis Bob écrit sa propre compétence sous la même commande. Valider la demande
     * d'Alice ne doit pas rendre commune la compétence de Bob.
     */
    const commande = `garde-validation-${suite}`;
    const demande = await demandeOuverte(commande, "TEXTE-D-ALICE");
    await database.delete(skills).where(eq(skills.slug, commande));
    const deBob = await pluginRoutesPour("bob").request(
      "/skills",
      json({
        slug: commande,
        title: "La méthode de Bob",
        instructions: "TEXTE-DE-BOB",
      }),
    );
    expect(deBob.status).toBe(200);

    const validation = await routesPour("admin").request(
      `/admin/partages/${demande.id}/valider`,
      json({ collegues: [collegue] }),
    );
    expect(validation.status).toBe(409);
    const [sienne] = await database
      .select()
      .from(skills)
      .where(eq(skills.slug, commande));
    expect(sienne?.ownerUserId).toBe(bob);
    expect(sienne?.instructions).toBe("TEXTE-DE-BOB");
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(
          and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, commande)),
        ),
    ).toHaveLength(0);
    expect(await statutDe(demande.id)).toBe("demandee");
  });

  test("supprimer sa compétence retire sa demande de partage, que l'admin ne voit plus", async () => {
    const commande = `supprimee-${suite}`;
    const demande = await demandeOuverte(commande, "TEXTE-SUPPRIME");
    const suppression = await pluginRoutesPour("alice").request(
      `/skills/${commande}`,
      { method: "DELETE" },
    );
    expect(suppression.status).toBe(200);
    expect(await statutDe(demande.id)).toBe("retiree");
    const vues = await (
      await routesPour("admin").request("/admin/partages")
    ).text();
    expect(vues).not.toContain(demande.id);
    expect(vues).not.toContain("TEXTE-SUPPRIME");

    // Le scénario de la revue : Bob reprend la commande, l'admin ne valide rien.
    const deBob = await pluginRoutesPour("bob").request(
      "/skills",
      json({
        slug: commande,
        title: "La méthode de Bob",
        instructions: "TEXTE-DE-BOB",
      }),
    );
    expect(deBob.status).toBe(200);
    expect(
      (
        await routesPour("admin").request(
          `/admin/partages/${demande.id}/valider`,
          json({ collegues: [collegue] }),
        )
      ).status,
    ).toBe(409);
    expect(await pluginStore.skillOwner(commande)).toBe(bob);
  });
});

describe("l'entretien", () => {
  test("une proposition en attente depuis 30 jours expire, et son texte s'efface 30 jours après", async () => {
    await oublierAnalyses();
    const [vieille] = await database
      .insert(apprentissagePropositions)
      .values({
        userId: alice,
        threadId: null,
        titre: "Vieille",
        resume: "",
        consignes: "Des consignes.",
        commande: `vieille-${suite}`,
        skillSlug: `vieille-${suite}`,
        empreinte: "x",
        createdAt: ilYA(31 * 24 * HEURE),
      })
      .returning();
    await magasin.entretenir();
    const [expiree] = await database
      .select()
      .from(apprentissagePropositions)
      .where(eq(apprentissagePropositions.id, vieille?.id ?? ""));
    expect(expiree?.statut).toBe("expiree");
    expect(expiree?.titre).toBe("Vieille");

    await database
      .update(apprentissagePropositions)
      .set({ decidedAt: ilYA(31 * 24 * HEURE) })
      .where(eq(apprentissagePropositions.id, vieille?.id ?? ""));
    await magasin.entretenir();
    const [effacee] = await database
      .select()
      .from(apprentissagePropositions)
      .where(eq(apprentissagePropositions.id, vieille?.id ?? ""));
    expect(effacee?.titre).toBeNull();
    expect(effacee?.consignes).toBeNull();
    // La commande est tirée du titre et en dit autant que lui.
    expect(effacee?.commande).toBeNull();
    expect(effacee?.skillSlug).toBeNull();
    expect(effacee?.empreinte).toBe("x");
  });
});
