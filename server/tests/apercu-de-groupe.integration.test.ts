// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APERCU_NON_PARTAGE,
  untitledLine,
} from "@openbot/shared/conversation-title";
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { activiteDuGroupe } from "../src/channels/apercu";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
} from "../src/channels/events";
import { createChannelStore } from "../src/channels/routes";
import {
  CHANNEL_SUMMARY_KIND,
  offerChannelsAwaitingSummary,
  summariseClaimedChannels,
} from "../src/channels/summary";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelMemberships,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import { createRoutineStore } from "../src/routines/store";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * L'APERÇU D'UNE CONVERSATION À PLUSIEURS SUIT LA RÈGLE DE PARTAGE DES RÉPONSES (`channels/apercu.ts`).
 *
 * Sur Postgres : la règle se lit dans la ligne écrite, dans ce que chaque lecteur rend et dans l'avis
 * envoyé aux membres.
 */

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-apercu"),
);
const routines = createRoutineStore(database);
const queue = createWorkQueue(database);

const prefixe = `apercu-${randomUUID()}`;
const TEXTE = "Le poste de Claire est supprimé en mars.";
const personnes: string[] = [];
const collegues: string[] = [];
const conversations: string[] = [];

/** Les avis reçus par les navigateurs, dans l'ordre où la base les valide. */
const ecoute = postgres(databaseUrl, { max: 1 });
const avis: ChannelActivityEvent[] = [];
const barrieres = new Map<string, () => void>();
await ecoute.listen(CHANNEL_ACTIVITY_TOPIC, (contenu) => {
  const barriere = barrieres.get(contenu);
  if (barriere) return barriere();
  avis.push(JSON.parse(contenu) as ChannelActivityEvent);
});
async function avisDe(channelId: string) {
  const barriere = `barriere-${randomUUID()}`;
  const passee = new Promise<void>((resolve) =>
    barrieres.set(barriere, resolve),
  );
  await ecoute.notify(CHANNEL_ACTIVITY_TOPIC, barriere);
  await passee;
  return avis.filter((each) => each.channelId === channelId);
}

beforeEach(() => {
  avis.length = 0;
});

afterEach(async () => {
  for (const id of conversations.splice(0)) {
    await database.delete(workItems).where(eq(workItems.key, id));
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of collegues.splice(0)) {
    await database.delete(agentProfiles).where(eq(agentProfiles.agentId, id));
    await database.delete(agents).where(eq(agents.id, id));
  }
  if (personnes.length > 0)
    await database.delete(users).where(inArray(users.id, personnes.splice(0)));
});

afterAll(async () => {
  await ecoute.end({ timeout: 1 });
  await database.$client.close();
});

async function personne(): Promise<AgentActor> {
  const id = `${prefixe}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Personne" });
  personnes.push(id);
  return { id, role: "user" };
}

async function conversation(nombreDeCollegues: number) {
  const alice = await personne();
  const bots: string[] = [];
  for (let i = 0; i < nombreDeCollegues; i += 1) {
    const { id } = await profileStore.create(alice, {
      name: `Collègue ${i + 1}`,
      title: "Budget",
      roleDescription: "Suivre le budget.",
      visibility: "private",
    });
    bots.push(id);
    collegues.push(id);
  }
  const canal = await store.create(alice, bots);
  conversations.push(canal.id);
  return { alice, bot: bots[0] ?? "", id: canal.id };
}

/** Comme un groupe ajoute quelqu'un : une place de membre et un fil à lui. */
async function ajouter(channelId: string): Promise<AgentActor> {
  const bob = await personne();
  await database
    .insert(channelMemberships)
    .values({ channelId, userId: bob.id });
  await database.insert(channelThreads).values({
    channelId,
    userId: bob.id,
    threadId: `fil-${randomUUID()}`,
  });
  return bob;
}

async function aPlusieurs() {
  const g = await conversation(2);
  return { ...g, bob: await ajouter(g.id) };
}

let instant = Date.now() - 600_000;
/** Une activité plus récente que la précédente. */
function activite(agentId: string | null, text: string) {
  instant += 1_000;
  return { agentId, text, at: new Date(instant) };
}

async function ligne(channelId: string) {
  const [row] = await database
    .select({
      apercu: channels.lastMessage,
      source: channels.lastMessageSourceId,
      ouverture: channels.opening,
      resume: channels.summary,
    })
    .from(channels)
    .where(eq(channels.id, channelId));
  return row;
}

async function dansLaListe(qui: AgentActor, channelId: string) {
  const { channels: liste } = await store.list(qui, { limit: 50 });
  return liste.find(({ id }) => id === channelId);
}

/** Tout ce qu'une personne peut lire de la conversation hors de son fil. */
async function luPar(qui: AgentActor, channelId: string) {
  return JSON.stringify([
    await dansLaListe(qui, channelId),
    await store.get(qui, channelId),
    (await store.list(qui, { limit: 50, search: "Claire" })).channels,
    await routines.listFor(qui.id),
    await store.colleagues(qui),
    (await avisDe(channelId)).filter(({ memberIds }) =>
      memberIds.includes(qui.id),
    ),
  ]);
}

describe("l'aperçu d'une conversation à plusieurs personnes", () => {
  test("un texte non partagé donne la phrase neutre, à chaque membre et dans l'avis", async () => {
    const { alice, bob, bot, id } = await aPlusieurs();
    await store.recordActivity(alice, id, activite(bot, TEXTE));

    expect((await ligne(id))?.apercu).toBe(APERCU_NON_PARTAGE);
    for (const qui of [alice, bob]) {
      expect((await dansLaListe(qui, id))?.lastMessage).toBe(
        APERCU_NON_PARTAGE,
      );
      expect(await luPar(qui, id)).not.toContain("Claire");
    }
    const [recu] = await avisDe(id);
    expect(recu).toMatchObject({
      lastMessage: APERCU_NON_PARTAGE,
      firstLine: APERCU_NON_PARTAGE,
      lastMessageAgentId: bot,
    });
    expect(recu?.memberIds.toSorted()).toEqual([alice.id, bob.id].toSorted());
  });

  test("les premiers mots d'une personne, non partagés, ne deviennent pas le titre", async () => {
    const { alice, bob, id } = await aPlusieurs();
    await store.recordActivity(alice, id, activite(null, TEXTE), {
      id: "source",
    });
    expect(await ligne(id)).toMatchObject({
      apercu: APERCU_NON_PARTAGE,
      ouverture: null,
    });
    expect(await luPar(bob, id)).not.toContain("Claire");

    // Ce que la personne publie dans le groupe reste son titre provisoire.
    await activiteDuGroupe(store, async () => alice)(
      { ownerUserId: alice.id, channelId: id },
      null,
      "Préparons le budget de mars.",
      `group:${randomUUID()}`,
    );
    expect((await ligne(id))?.ouverture).toBe("Préparons le budget de mars.");
  });

  test("seule dans un groupe, ses premiers mots non publiés ne sont pas le titre de la personne qui arrive", async () => {
    const { alice, id } = await conversation(2);
    await store.recordActivity(alice, id, activite(null, TEXTE), {
      id: "source",
    });
    expect((await dansLaListe(alice, id))?.lastMessage).toBe(TEXTE);
    const bob = await ajouter(id);
    const lue = await dansLaListe(bob, id);
    expect(lue?.opening ?? null).toBeNull();
    // Sans premiers mots publiés, le groupe garde le nom de ses collègues IA.
    expect(untitledLine(lue ?? {})).toBeUndefined();
    expect(lue?.name).toBe("Collègue 1, Collègue 2");
  });

  test("ce que le groupe publie se lit dans l'aperçu et dans l'avis", async () => {
    const { alice, bob, bot, id } = await aPlusieurs();
    await activiteDuGroupe(store, async () => alice)(
      { ownerUserId: alice.id, channelId: id },
      bot,
      TEXTE,
      `group:${randomUUID()}`,
    );
    expect((await dansLaListe(bob, id))?.lastMessage).toBe(TEXTE);
    expect(await avisDe(id)).toMatchObject([
      { lastMessage: TEXTE, firstLine: TEXTE },
    ]);
  });

  test("le serveur branche ses groupes sur cette activité", () => {
    const index = readFileSync(
      join(import.meta.dir, "../src/index.ts"),
      "utf8",
    );
    expect(index).toContain(
      "activity: activiteDuGroupe(channelStore, actorFor),",
    );
  });

  test("une phrase fixe partagée se relit, quel que soit son identifiant", async () => {
    const { alice, bob, bot, id } = await aPlusieurs();
    const dit = activite(bot, "Je n'ai pas pu finir.");
    await store.recordActivity(alice, id, dit, {
      id: "approval:1:cut-off",
      partage: true,
    });
    expect((await ligne(id))?.source).toBe("group:approval:1:cut-off");
    expect((await dansLaListe(bob, id))?.lastMessage).toBe(dit.text);
    // La même source, complétée au même instant, retrouve sa ligne.
    await store.recordActivity(
      alice,
      id,
      { ...dit, text: "Je n'ai pas pu finir : la base est arrêtée." },
      { id: "approval:1:cut-off", partage: true, enrichFrom: dit.text },
    );
    expect((await dansLaListe(bob, id))?.lastMessage).toBe(
      "Je n'ai pas pu finir : la base est arrêtée.",
    );
  });

  test("un texte complété après coup reste neutre", async () => {
    const { alice, bob, bot, id } = await aPlusieurs();
    const dit = activite(bot, "Je regarde.");
    await store.recordActivity(alice, id, dit, { id: "source" });
    await store.recordActivity(
      alice,
      id,
      { ...dit, text: TEXTE },
      { id: "source", enrichFrom: dit.text },
    );
    expect((await ligne(id))?.apercu).toBe(APERCU_NON_PARTAGE);
    expect(await luPar(bob, id)).not.toContain("Claire");
  });
});

describe("un aperçu déjà enregistré se relit par la même règle", () => {
  test.each([
    { source: null, lu: APERCU_NON_PARTAGE },
    { source: "approval:1", lu: APERCU_NON_PARTAGE },
    { source: "group:message", lu: TEXTE },
  ])("source $source", async ({ source, lu }) => {
    const { alice, bob, bot, id } = await aPlusieurs();
    await database
      .update(channels)
      .set({
        lastMessage: TEXTE,
        lastMessageAt: new Date(),
        lastMessageAgentId: bot,
        lastMessageSourceId: source,
      })
      .where(eq(channels.id, id));
    await routines.create({
      ownerUserId: alice.id,
      agentId: bot,
      title: "Point du jour",
      instruction: "Faire le point.",
      cron: "0 9 * * *",
      timezone: "Europe/Paris",
      channelId: id,
    });
    for (const qui of [alice, bob])
      expect((await dansLaListe(qui, id))?.lastMessage).toBe(lu);
    const routine = JSON.stringify(await routines.listFor(alice.id));
    expect(routine.includes("Claire")).toBe(lu === TEXTE);
    // Le refus qui nomme les conversations possibles lit le même aperçu.
    conversations.push((await store.create(alice, [bot])).id);
    const refus = await routines
      .conversationFor(alice.id, bot, {})
      .then(String, (error: unknown) => String(error));
    expect(refus.includes("Claire")).toBe(lu === TEXTE);
    // La phrase neutre n'est jamais un titre.
    expect(refus).not.toContain(APERCU_NON_PARTAGE);
    // Rien n'est réécrit en base.
    expect((await ligne(id))?.apercu).toBe(TEXTE);
  });

  test("écrit quand la personne était seule, il devient neutre à l'arrivée d'une autre", async () => {
    const { alice, bot, id } = await conversation(2);
    await store.recordActivity(alice, id, activite(bot, TEXTE));
    expect((await dansLaListe(alice, id))?.lastMessage).toBe(TEXTE);
    const bob = await ajouter(id);
    expect((await dansLaListe(bob, id))?.lastMessage).toBe(APERCU_NON_PARTAGE);
    expect(await store.get(bob, id)).toBeTruthy();
  });

  test("sans aucun message, il reste vide", async () => {
    const { bob, id } = await aPlusieurs();
    expect((await dansLaListe(bob, id))?.lastMessage).toBeNull();
  });
});

describe("une conversation directe ne change pas", () => {
  test("la personne lit toujours le texte de son collègue IA", async () => {
    const { alice, bot, id } = await conversation(1);
    await store.recordActivity(alice, id, activite(null, "Où en est-on ?"));
    await store.recordActivity(alice, id, activite(bot, TEXTE), {
      id: "approval:1",
    });
    expect(await ligne(id)).toMatchObject({
      apercu: TEXTE,
      source: "approval:1",
      ouverture: "Où en est-on ?",
    });
    expect((await dansLaListe(alice, id))?.lastMessage).toBe(TEXTE);
    expect((await avisDe(id)).at(-1)).toMatchObject({
      lastMessage: TEXTE,
      firstLine: TEXTE,
    });
  });
});

test("la ligne d'un collègue IA suit la même règle dès qu'une autre personne lit la conversation", async () => {
  const { alice, bot, id } = await conversation(1);
  await store.recordActivity(alice, id, activite(bot, TEXTE));
  expect(await luPar(alice, id)).toContain("Claire");
  expect(JSON.stringify(await store.colleagues(alice))).toContain("Claire");
  const bob = await ajouter(id);
  for (const qui of [alice, bob])
    expect(JSON.stringify(await store.colleagues(qui))).not.toContain("Claire");
  await store.recordActivity(alice, id, activite(null, TEXTE));
  expect((await ligne(id))?.ouverture).toBeNull();
});

describe("le titre proposé par le modèle", () => {
  const titrer = (channelId: string, title: () => Promise<string | null>) =>
    summariseClaimedChannels({
      database,
      queue: {
        ...queue,
        // La file est commune à tous les tests : ne prendre que cette conversation.
        claim: (input) =>
          queue.claim({ ...input, only: eq(workItems.key, channelId) }),
      },
      owner: `test-${randomUUID()}`,
      transcript: {
        getThreadMessages: async () => ({
          messages: [
            { role: "user", content: "Où en est le poste ?" },
            { role: "assistant", content: TEXTE },
          ],
        }),
      },
      ecart: async () => null,
      title,
    });
  const proposer = (channelId: string) =>
    queue.offer({
      kind: CHANNEL_SUMMARY_KIND,
      key: channelId,
      payload: { channelId },
    });

  test("à plusieurs, il n'est ni proposé, ni demandé, ni écrit", async () => {
    const { alice, bot, id } = await aPlusieurs();
    await store.recordActivity(alice, id, activite(bot, TEXTE));
    const { offered } = await offerChannelsAwaitingSummary({
      database,
      queue,
      limit: 500,
    });
    expect(offered).not.toContain(id);

    await proposer(id);
    let appels = 0;
    const { considered } = await titrer(id, async () => {
      appels += 1;
      return "Poste de Claire";
    });
    expect({ considered, appels }).toEqual({ considered: 1, appels: 0 });
    expect((await ligne(id))?.resume).toBeNull();
  });

  test("une personne arrivée pendant l'appel au modèle ne le lit pas", async () => {
    const { alice, bot, id } = await conversation(2);
    await store.recordActivity(alice, id, activite(bot, TEXTE));
    await proposer(id);
    let bob: AgentActor | undefined;
    await titrer(id, async () => {
      bob = await ajouter(id);
      return "Poste de Claire";
    });
    expect((await ligne(id))?.resume).toBeNull();
    expect(await luPar(bob as AgentActor, id)).not.toContain("Claire");
  });

  test("un titre déjà enregistré ne se lit ni ne se cherche à plusieurs ; celui d'une personne reste", async () => {
    const { alice, bob, id } = await aPlusieurs();
    await database
      .update(channels)
      .set({ summary: "Poste de Claire", lastMessageAt: new Date() })
      .where(eq(channels.id, id));
    expect((await dansLaListe(bob, id))?.summary).toBeNull();
    expect(await luPar(bob, id)).not.toContain("Claire");
    const chercher = async (search: string) =>
      (await store.list(bob, { limit: 50, search })).channels.map(
        (each) => each.id,
      );
    expect(await chercher("Claire")).toEqual([]);

    await store.rename(alice, id, "Budget de mars");
    expect((await dansLaListe(bob, id))?.summary).toBe("Budget de mars");
    expect(await chercher("Budget")).toEqual([id]);
  });
});
