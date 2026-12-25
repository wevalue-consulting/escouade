import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { MINUTES_REQUEST_FR } from "@openbot/shared/meeting-minutes";
import { randomUUID } from "node:crypto";
import { FIRING_FRAME, frameFiring } from "@openbot/shared/routine-firing";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
} from "../src/channels/events";
import { createGroupStore } from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import {
  CHANNEL_SUMMARY_KIND,
  type ChannelSummaryOptions,
  type ChannelTitler,
  offerChannelsAwaitingSummary,
  summariseClaimedChannels,
  type ThreadTranscript,
} from "../src/channels/summary";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createChannelTitler } from "../src/channels/titler";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelMemberships,
  channels,
  channelThreads,
  consommationJetons,
  users,
  workItems,
} from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const queue = createWorkQueue(database);

const testPrefix = `channel-summary-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];

afterEach(async () => {
  for (const channelId of createdChannelIds.splice(0)) {
    await database.delete(workItems).where(eq(workItems.key, channelId));
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
  }
  for (const agentId of createdAgentIds.splice(0)) {
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, agentId));
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  for (const userId of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function createUser(): Promise<AgentActor> {
  const id = `${testPrefix}-user-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Channel Summary Test User",
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(owner: AgentActor) {
  const profile = await profileStore.create(owner, {
    name: "Expense Manager",
    title: "Finance Operations",
    roleDescription: "Review receipts.",
    visibility: "private",
  });
  createdAgentIds.push(profile.id);
  return profile.id;
}

/** A channel somebody has actually said something in, which is the only kind worth naming. */
async function createUsedChannel(owner: AgentActor, answered = true) {
  const agentId = await createAgent(owner);
  const channel = await store.create(owner, [agentId]);
  createdChannelIds.push(channel.id);
  await store.recordActivity(owner, channel.id, {
    text: "Which of these receipts count as travel?",
    agentId: null,
    at: new Date(Date.now() - 500),
  });
  if (answered)
    await store.recordActivity(owner, channel.id, {
      text: "The hotel counts.",
      agentId,
      at: new Date(),
    });
  return channel;
}

/** A transcript with one question and one answer in it, which is what a title is made from. */
function transcriptOf(question: string, answer?: string): ThreadTranscript {
  return {
    getThreadMessages: async () => ({
      messages: [
        { role: "user", content: question },
        ...(answer ? [{ role: "assistant", content: answer }] : []),
      ],
    }),
  };
}

function titler(answer: string | null): ChannelTitler {
  return async () => answer;
}

async function summaryOf(channelId: string) {
  const [row] = await database
    .select({ summary: channels.summary, summaryAt: channels.summaryAt })
    .from(channels)
    .where(eq(channels.id, channelId));
  return row;
}

/**
 * Queue one conversation, by name.
 *
 * Deliberately not `offerChannelsAwaitingSummary`, which offers every unnamed conversation in the
 * database. A claim takes whatever is queued, so a test that offers the whole table and then claims
 * will happily write a fabricated title onto somebody's real conversation when the suite is pointed
 * at a database that has any — a development one, for instance. Tests that exercise the offer query
 * itself assert on what it returns and never claim.
 */
async function offer(channelId: string) {
  await queue.offer({ kind: CHANNEL_SUMMARY_KIND, key: channelId });
}

const options = (overrides: {
  ecart?: ChannelSummaryOptions["ecart"];
  transcript?: ThreadTranscript;
  title?: ChannelTitler;
  owner?: string;
}) => ({
  database,
  queue,
  ecart: overrides.ecart ?? (async () => null),
  transcript:
    overrides.transcript ?? transcriptOf("Which receipts?", "The hotel."),
  title: overrides.title ?? titler("Travel receipt rules"),
  owner: overrides.owner ?? `test-${randomUUID()}`,
});

describe("offering conversations to be named", () => {
  test("offers one that has been used and has no name yet", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);

    const { offered } = await offerChannelsAwaitingSummary({
      database,
      queue,
      limit: 200,
    });

    expect(offered).toContain(channel.id);
  });

  test("un arrêt avant la réponse garde l'ouverture sans occuper la file, puis la réponse suivante permet un titre", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner, false);
    const sweep = () =>
      offerChannelsAwaitingSummary({ database, queue, limit: 200 });
    expect((await sweep()).offered).not.toContain(channel.id);
    const [before] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, channel.id));
    expect(before?.opening).toBe("Which of these receipts count as travel?");
    expect(before?.summary).toBeNull();

    await store.recordActivity(owner, channel.id, {
      text: "The hotel counts.",
      agentId: channel.agentIds[0] ?? null,
      at: new Date(),
    });
    expect((await sweep()).offered).toContain(channel.id);
  });

  test("does not offer a channel nobody has said anything in", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const channel = await store.create(owner, [agentId]);
    createdChannelIds.push(channel.id);

    const { offered } = await offerChannelsAwaitingSummary({
      database,
      queue,
      limit: 200,
    });

    // There is nothing for a model to read, and asking it to name an empty thread spends money to
    // produce a guess.
    expect(offered).not.toContain(channel.id);
  });

  test("offering the same conversation twice leaves one piece of work", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);

    await offerChannelsAwaitingSummary({ database, queue, limit: 200 });
    await offerChannelsAwaitingSummary({ database, queue, limit: 200 });

    const rows = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    expect(rows).toHaveLength(1);
  });

  /*
   * A pass offers at most `limit` conversations, twenty by default, and a conversation it could not
   * name keeps no summary, so it stays in the set the pass reads. Offering it again while its settled
   * work row stands does nothing, but it still used one of those places. Twenty such conversations
   * ahead of a new one left nothing for it, pass after pass.
   */
  test("does not spend a place on a conversation whose settled work still stands", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);
    // Settled without a name, the way a model that answers with nothing leaves it.
    await summariseClaimedChannels(options({ title: titler(null) }));
    expect((await summaryOf(channel.id))?.summary).toBeNull();

    const { offered } = await offerChannelsAwaitingSummary({
      database,
      queue,
      limit: 200,
    });

    expect(offered).not.toContain(channel.id);
  });

  test("offers it again once its settled work has been forgotten", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);
    await summariseClaimedChannels(options({ title: titler(null) }));
    // What `forgetSettledSummaries` does once the finished row is an hour old.
    await database.delete(workItems).where(eq(workItems.key, channel.id));

    const { offered } = await offerChannelsAwaitingSummary({
      database,
      queue,
      limit: 200,
    });

    expect(offered).toContain(channel.id);
  });
});

/**
 * What the first pass on a deployment with a history looks like.
 *
 * Every conversation ever used and never named is eligible at once, so the only thing standing
 * between a deploy and a model request per historical conversation is the claim limit. These pin
 * that limit as behaviour rather than leaving it a constant somebody can raise without noticing what
 * it is holding back.
 */
describe("a backlog of unnamed conversations", () => {
  test("names at most one batch per pass, not one per conversation", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const made: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const channel = await store.create(owner, [agentId]);
      createdChannelIds.push(channel.id);
      await store.recordActivity(owner, channel.id, {
        text: `Question ${index}`,
        agentId: null,
        at: new Date(),
      });
      made.push(channel.id);
    }
    for (const id of made) await offer(id);

    let calls = 0;
    const counting = options({
      title: async () => {
        calls += 1;
        return "A title";
      },
    });

    const first = await summariseClaimedChannels({ ...counting, limit: 2 });
    expect(first.written).toHaveLength(2);
    expect(calls).toBe(2);

    const second = await summariseClaimedChannels({ ...counting, limit: 2 });
    expect(second.written).toHaveLength(2);
    // The next batch, not the first one again.
    expect(second.written.some((id) => first.written.includes(id))).toBe(false);
    expect(calls).toBe(4);
  });
});

describe("#1269, titres et droits du propriétaire du fil", () => {
  test("seul le fil encore autorisé est lu et nommé", async () => {
    const removed = await createUser();
    const active = await createUser();
    const first = await createUsedChannel(removed);
    const second = await createUsedChannel(active);
    await offer(first.id);
    await offer(second.id);
    const reads: string[] = [];
    let calls = 0;
    const run = options({
      ecart: async (id) => (id === removed.id ? "person_removed" : null),
      transcript: {
        async getThreadMessages(params) {
          reads.push(params.userId);
          return transcriptOf("Le comité ?", "Demain.").getThreadMessages(
            params,
          );
        },
      },
      title: async () => {
        calls++;
        return "Comité";
      },
    });
    const report = await summariseClaimedChannels(run);
    expect(reads).toEqual([active.id]);
    expect(calls).toBe(1);
    expect(report.written).toEqual([second.id]);
    expect((await summaryOf(first.id))?.summary).toBeNull();
    expect((await summariseClaimedChannels(run)).considered).toBe(0);
  });

  /** #2215 : la demande du bouton est toujours la même ; le fichier joint nomme la réunion. */
  for (const [filename, reponse, attendu] of [
    [
      "2026-12-10_comite-littoral.vtt",
      "## Décisions",
      "Compte rendu : 2026-12-10 comite-littoral",
    ],
    ["Réunion budget.docx.srt", "Rien.", "Compte rendu : Réunion budget"],
    ["Point CODIR.vtt", "Rien.", "Compte rendu : Point CODIR"],
    ["Budget2027.vtt", "Rien.", "Compte rendu : Budget2027"],
    [
      "transcript (2).srt",
      "# Brouillon de compte rendu : comité Littoral\n\n## Décisions",
      "Brouillon de compte rendu : comité Littoral",
    ],
    [
      "meeting_saved_closed_caption.txt",
      "Voici.\n\n# **Compte rendu** du comité Rivage",
      "Compte rendu du comité Rivage",
    ],
    [
      "GMT20261210-090000_Recording_1920x1080.transcript.vtt",
      "# Draft meeting minutes",
      "Compte rendu du 10 décembre 2026",
    ],
    [
      "Enregistrement de la réunion 01-12-2026.srt",
      "# Compte rendu – Brouillon",
      "Compte rendu du 1er décembre 2026",
    ],
    [
      "Transcription de la réunion.srt",
      "# Compte rendu de la réunion\n\n## Décisions",
      "Compte rendu demandé le 1er janvier 2027, 0 h 30",
    ],
    [
      "Nouvel enregistrement 12.srt",
      "# Projet de compte rendu",
      "Compte rendu demandé le 1er janvier 2027, 0 h 30",
    ],
    [
      "3f2a9c1e-7b54-4d08-9e6f-5c1d2ab3e471.vtt",
      "# Diffusion du compte rendu",
      "Compte rendu demandé le 1er janvier 2027, 0 h 30",
    ],
    [
      "sans titre.srt",
      "## Durée : 45 minutes",
      "Compte rendu demandé le 1er janvier 2027, 0 h 30",
    ],
    [
      "export 2026-02-31.vtt",
      "## Décisions du comité Littoral",
      "Compte rendu demandé le 1er janvier 2027, 0 h 30",
    ],
    [
      "Comité du 10.12.2026.vtt",
      "Rien.",
      "Compte rendu : Comité du 10.12.2026",
    ],
    ["Réunion 10.12.2026.srt", "Rien.", "Compte rendu du 10 décembre 2026"],
    ["2026.12.10.srt", "Rien.", "Compte rendu du 10 décembre 2026"],
    [
      "rec_001.srt",
      "# Brouillon de compte rendu (non diffusé)",
      "Compte rendu demandé le 1er janvier 2027, 0 h 30",
    ],
    ["—.vtt", "Rien.", "Compte rendu demandé le 1er janvier 2027, 0 h 30"],
  ] as const)
    test(`le sujet d'un compte rendu, ${filename} : ${attendu}`, async () => {
      const channel = await createUsedChannel(await createUser());
      // Déjà le lendemain à Paris.
      await database
        .update(channels)
        .set({ createdAt: new Date("2026-12-31T23:30:00Z") })
        .where(eq(channels.id, channel.id));
      await offer(channel.id);
      let calls = 0;
      await summariseClaimedChannels(
        options({
          transcript: {
            getThreadMessages: async () => ({
              messages: [
                {
                  role: "user",
                  content: [
                    { type: "text", text: MINUTES_REQUEST_FR },
                    { type: "document", metadata: { filename } },
                  ],
                },
                { role: "assistant", content: reponse },
              ],
            }),
          },
          title: async () => {
            calls++;
            return "Titre du modèle";
          },
        }),
      );
      expect((await summaryOf(channel.id))?.summary).toBe(attendu);
      expect(calls).toBe(0);
    });

  test("la demande du bouton après la mention du collègue IA prend aussi le nom du fichier", async () => {
    const channel = await createUsedChannel(await createUser());
    await offer(channel.id);
    await summariseClaimedChannels(
      options({
        transcript: {
          getThreadMessages: async () => ({
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `@Assistant général ${MINUTES_REQUEST_FR}`,
                  },
                  { type: "document", metadata: { filename: "littoral.vtt" } },
                ],
              },
              { role: "assistant", content: "Voici." },
            ],
          }),
        },
        title: titler("Titre du modèle"),
      }),
    );
    expect((await summaryOf(channel.id))?.summary).toBe(
      "Compte rendu : littoral",
    );
  });

  test("un fichier joint à une autre demande ne nomme pas le sujet", async () => {
    const channel = await createUsedChannel(await createUser());
    await offer(channel.id);
    const recus: string[] = [];
    await summariseClaimedChannels(
      options({
        transcript: {
          getThreadMessages: async () => ({
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Résume cette note." },
                  { type: "document", metadata: { filename: "secret.docx" } },
                ],
              },
              { role: "assistant", content: "C'est fait." },
            ],
          }),
        },
        title: async (excerpt) => {
          recus.push(excerpt);
          return "Résumé de note";
        },
      }),
    );
    expect((await summaryOf(channel.id))?.summary).toBe("Résumé de note");
    expect(recus).toEqual(["Asked: Résume cette note."]);
  });

  test("un rôle perdu pendant la lecture empêche l’appel au modèle", async () => {
    const channel = await createUsedChannel(await createUser());
    await offer(channel.id);
    let read = false;
    let calls = 0;
    const report = await summariseClaimedChannels(
      options({
        ecart: async () => (read ? "no_role" : null),
        transcript: {
          async getThreadMessages(params) {
            read = true;
            return transcriptOf("Le comité ?", "Demain.").getThreadMessages(
              params,
            );
          },
        },
        title: async () => {
          calls++;
          return "Comité";
        },
      }),
    );
    expect(read).toBe(true);
    expect(calls).toBe(0);
    expect(report.written).toEqual([]);
    expect((await summaryOf(channel.id))?.summary).toBeNull();
  });

  test("retrait pendant la lecture de la clé, aucun envoi ni relevé", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);
    let removed = false;
    let calls = 0;
    const run = options({
      ecart: async () => (removed ? "person_removed" : null),
      title: createChannelTitler({
        model: "test",
        environment: { OPENAI_BASE_URL: "https://modele.example.test/v1" },
        resolveApiKey: async () => {
          removed = true;
          return "test";
        },
        fetchImpl: (async () => {
          calls++;
          return Response.json({
            choices: [{ message: { content: "Comité" } }],
          });
        }) as unknown as typeof fetch,
      }),
    });
    const report = await summariseClaimedChannels(run);
    const rows = await database
      .select()
      .from(consommationJetons)
      .where(eq(consommationJetons.userId, owner.id));
    expect(removed).toBe(true);
    expect(calls).toBe(0);
    expect(rows).toEqual([]);
    expect(report.written).toEqual([]);
    expect((await summaryOf(channel.id))?.summary).toBeNull();
  });

  test("une panne de contrôle laisse la tâche en attente sans appel", async () => {
    const channel = await createUsedChannel(await createUser());
    await offer(channel.id);
    let calls = 0;
    await summariseClaimedChannels(
      options({
        ecart: async () => {
          throw new Error("indisponible");
        },
        title: async () => {
          calls++;
          return "Comité";
        },
      }),
    );
    expect(calls).toBe(0);
    const [item] = await database
      .select()
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    expect(item?.finishedAt).toBeNull();
    expect(item?.attempts).toBe(1);
    await database
      .update(workItems)
      .set({ runAt: new Date(0) })
      .where(eq(workItems.key, channel.id));
    expect((await summariseClaimedChannels(options({}))).written).toEqual([
      channel.id,
    ]);
  });
});

describe("naming a claimed conversation", () => {
  test("échec, outil, raisonnement et avis de délai sans réponse ne déclenchent pas le titre", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);
    const messages: Awaited<
      ReturnType<ThreadTranscript["getThreadMessages"]>
    >["messages"] = [
      { role: "assistant", content: "Avant la demande" },
      { role: "user", content: "Demande interrompue" },
      { role: "assistant", content: "  " },
      { role: "tool", content: "Erreur" },
      {
        id: "approval:validation:deadline",
        role: "assistant",
        content: "Le délai est écoulé.",
      },
      {
        id: "person-response:question:deadline",
        role: "assistant",
        content: "The reply timed out.",
      },
      { role: "assistant", content: [{ type: "reasoning", text: "En cours" }] },
    ];
    const calls: string[] = [];
    const run = () =>
      summariseClaimedChannels(
        options({
          transcript: { getThreadMessages: async () => ({ messages }) },
          title: async (excerpt) => {
            calls.push(excerpt);
            return "Trajet en train";
          },
        }),
      );
    const advance = () =>
      database
        .update(workItems)
        .set({ runAt: sql`now()` })
        .where(eq(workItems.key, channel.id));
    await run();
    await advance();
    await run();
    await advance();
    expect((await run()).considered).toBe(0);
    const [item] = await database
      .select()
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    expect(item?.attempts).toBe(0);
    expect(calls).toEqual([]);
    expect((await summaryOf(channel.id))?.summary).toBeNull();
    messages.push(
      { role: "user", content: "Quels trains demain ?" },
      {
        id: "answer:deadline",
        role: "assistant",
        content: [{ type: "text", text: "Un train à neuf heures." }],
      },
    );
    await store.recordActivity(owner, channel.id, {
      text: "Un train à neuf heures.",
      agentId: channel.agentIds[0] ?? null,
      at: new Date(),
    });
    await run();
    expect(calls).toEqual(["Asked: Quels trains demain ?"]);
    expect((await summaryOf(channel.id))?.summary).toBe("Trajet en train");
  });

  test("un nom choisi pendant l'attente évite aussi l'appel", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);
    await database
      .update(channels)
      .set({ title: "Voyage" })
      .where(eq(channels.id, channel.id));
    let calls = 0;
    await summariseClaimedChannels(
      options({
        title: async () => {
          calls++;
          return "Autre";
        },
      }),
    );
    expect(calls).toBe(0);
    expect((await summaryOf(channel.id))?.summary).toBeNull();
  });

  test("writes the title and stamps when it was written", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    const report = await summariseClaimedChannels(
      options({
        transcript: transcriptOf(
          "Which of these receipts count as travel?",
          "The three flights and the hotel do.",
        ),
        title: titler("Travel receipt rules"),
      }),
    );

    expect(report.written).toContain(channel.id);
    const row = await summaryOf(channel.id);
    expect(row?.summary).toBe("Travel receipt rules");
    expect(row?.summaryAt).toBeInstanceOf(Date);
  });

  test("un groupe ne fait pas titrer les fils privés de ses collègues", async () => {
    const owner = await createUser();
    const bot = await createAgent(owner);
    const channel = await store.create(owner, [bot, await createAgent(owner)]);
    createdChannelIds.push(channel.id);
    const group = createGroupStore(database, () => randomUUID());
    const privateThread = await group.thread(owner.id, channel.id, bot);
    await store.recordActivity(owner, channel.id, {
      text: "Réponse au groupe",
      agentId: bot,
      at: new Date(),
    });
    await offer(channel.id);
    const threads: string[] = [];
    let calls = 0;
    await summariseClaimedChannels(
      options({
        transcript: {
          getThreadMessages: async ({ threadId }) => {
            threads.push(threadId);
            return {
              messages:
                threadId === privateThread
                  ? [
                      { role: "user", content: "Privé" },
                      { role: "assistant", content: "Réponse" },
                    ]
                  : [],
            };
          },
        },
        title: async () => {
          calls++;
          return "Privé";
        },
      }),
    );
    expect(threads).toEqual([channel.threadId]);
    expect(calls).toBe(0);
  });

  test("titles a routine-opened channel from the instruction, not the firing frame", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    let excerptSeen = "";
    await summariseClaimedChannels(
      options({
        // A channel a routine opened has its first message framed, not typed by a person: see
        // `shared/routine-firing.ts`. The title has to come from the instruction inside the frame.
        transcript: transcriptOf(
          frameFiring("Post the standup summary."),
          "Standup summary.",
        ),
        title: async (excerpt) => {
          excerptSeen = excerpt;
          return "Standup summary";
        },
      }),
    );

    expect(excerptSeen).toContain("Post the standup summary.");
    expect(excerptSeen).not.toContain(FIRING_FRAME[0]);
    expect((await summaryOf(channel.id))?.summary).toBe("Standup summary");
  });

  test("two replicas racing for the same conversation name it once", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    /*
     * Overlapping, not sequential. Two sweeps run one after the other pass just as happily with the
     * row-level locking removed, so they prove the conditional update and nothing about the claim.
     * These two are in flight together on separate pooled connections, which is what `for update
     * skip locked` is there for: the second finds nothing to take rather than waiting behind the
     * first and then doing the work twice.
     */
    const [left, right] = await Promise.all([
      summariseClaimedChannels(options({ title: titler("Left title") })),
      summariseClaimedChannels(options({ title: titler("Right title") })),
    ]);

    expect([...left.written, ...right.written]).toEqual([channel.id]);
    expect(left.considered + right.considered).toBe(1);
    const written = (await summaryOf(channel.id))?.summary;
    expect(["Left title", "Right title"]).toContain(written);
  });

  test("never overwrites a name the conversation already has", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await database
      .update(channels)
      .set({ summary: "Named already", summaryAt: new Date() })
      .where(eq(channels.id, channel.id));
    // Offered before it was named, which is exactly the race two replicas produce.
    await queue.offer({ kind: CHANNEL_SUMMARY_KIND, key: channel.id });

    const report = await summariseClaimedChannels(
      options({ title: titler("A second opinion") }),
    );

    expect((await summaryOf(channel.id))?.summary).toBe("Named already");
    expect(report.written).toContain(channel.id);
  });

  test("leaves the conversation unnamed when the model has no answer", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    const report = await summariseClaimedChannels(
      options({ title: titler(null) }),
    );

    // A deployment with no model key reaches this on every pass. Nothing is written, nothing is
    // broken, and the roster keeps drawing the Bot's name.
    expect(report.written).not.toContain(channel.id);
    expect((await summaryOf(channel.id))?.summary).toBeNull();
  });

  test("comes back later when the conversation is not readable yet", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    // What a conversation looks like in the seconds between somebody sending a message and
    // Intelligence holding it. Finishing the work here is how an ordinary conversation ends up
    // never named at all.
    const report = await summariseClaimedChannels(
      options({
        transcript: { getThreadMessages: async () => ({ messages: [] }) },
      }),
    );

    expect(report.skipped).toContainEqual({
      channelId: channel.id,
      reason: "not readable yet",
    });
    const [item] = await database
      .select({ finishedAt: workItems.finishedAt, runAt: workItems.runAt })
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    expect(item?.finishedAt).toBeNull();
    expect(item?.runAt.getTime()).toBeGreaterThan(Date.now());
  });

  test("comes back later when Intelligence does not know the thread yet", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    // A channel holds its thread id from the moment it is created, but Intelligence creates the
    // thread only when the first run starts, so a sweep on any replica can ask about it first and
    // be told 404 THREAD_NOT_FOUND. That is "not yet", not a failure that waits a minute.
    const notFound = Object.assign(
      new Error(
        'Intelligence platform error 404: {"error":{"code":"THREAD_NOT_FOUND"}}',
      ),
      { name: "PlatformRequestError", status: 404 },
    );
    const report = await summariseClaimedChannels(
      options({
        transcript: {
          getThreadMessages: async () => {
            throw notFound;
          },
        },
      }),
    );

    expect(report.skipped).toContainEqual({
      channelId: channel.id,
      reason: "not readable yet",
    });
    const [item] = await database
      .select({ finishedAt: workItems.finishedAt, runAt: workItems.runAt })
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    expect(item?.finishedAt).toBeNull();
    expect(item?.runAt.getTime()).toBeLessThan(Date.now() + 30_000);
  });

  test("a conversation that no longer exists is dropped, not retried", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);
    // The channel goes while its naming is still queued. A queue key is not a foreign key, so the
    // work outlives the thing it was about — which happens for real on a delete, and happens on
    // every integration test that seeds a channel and tears it down.
    await database.delete(channels).where(eq(channels.id, channel.id));

    await summariseClaimedChannels(options({}));

    const [item] = await database
      .select({
        finishedAt: workItems.finishedAt,
        attempts: workItems.attempts,
      })
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    // Finished rather than released: nothing about a deleted conversation is different in fifteen
    // seconds, and retrying it to the attempt cap burns a model call's worth of work each time.
    expect(item?.finishedAt).not.toBeNull();
    expect(item?.attempts).toBe(1);
  });

  test.each(["soft", "hard"] as const)(
    "a %s delete while the model is naming a conversation is final",
    async (kind) => {
      const owner = await createUser();
      const channel = await createUsedChannel(owner);
      await offer(channel.id);
      const started = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const work = summariseClaimedChannels(
        options({
          title: async () => {
            started.resolve();
            await resume.promise;
            return "A title that arrived after deletion";
          },
        }),
      );
      void work.catch(started.reject);
      const notifications = postgres(databaseUrl, { max: 1 });
      const barrier = `summary-barrier-${randomUUID()}`;
      const observed = Promise.withResolvers<void>();
      const summaries: (string | null)[] = [];
      try {
        await notifications.listen(CHANNEL_ACTIVITY_TOPIC, (payload) => {
          if (payload === barrier) {
            observed.resolve();
            return;
          }
          const event = JSON.parse(payload) as ChannelActivityEvent;
          if (event.channelId === channel.id && event.summary !== undefined)
            summaries.push(event.summary);
        });
        await started.promise;
        if (kind === "soft")
          expect(await store.softDelete(owner, channel.id)).toBe(true);
        else await database.delete(channels).where(eq(channels.id, channel.id));
        resume.resolve();
        const report = await work;
        // NOTIFY is commit-ordered. This marker follows the completed worker transaction, so
        // observing it also observes any summary announcement that worker could have committed.
        await database.execute(
          sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${barrier})`,
        );
        await observed.promise;
        expect(summaries).toEqual([]);
        const row = await summaryOf(channel.id);
        if (kind === "soft") {
          expect(row?.summary).toBeNull();
          expect(row?.summaryAt).toBeNull();
        } else expect(row).toBeUndefined();
        expect(report.written).not.toContain(channel.id);
        const [item] = await database
          .select({ finishedAt: workItems.finishedAt })
          .from(workItems)
          .where(eq(workItems.key, channel.id));
        expect(item?.finishedAt).not.toBeNull();
      } finally {
        resume.resolve();
        await Promise.allSettled([work]);
        await notifications.end({ timeout: 1 });
      }
    },
  );

  test("a soft-deleted conversation is dropped the same way", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, channel.id));

    await summariseClaimedChannels(options({}));

    const [item] = await database
      .select({ finishedAt: workItems.finishedAt })
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    expect(item?.finishedAt).not.toBeNull();
    expect((await summaryOf(channel.id))?.summary).toBeNull();
  });

  test("stays inside the NOTIFY payload limit on a crowded channel", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    // The title is short and fixed; the term that grows is the member list the payload carries, so
    // that is the term the test grows. `pg_notify` refuses a payload over 8000 bytes outright, and
    // it refuses it inside the transaction that writes the name.
    const crowd = [];
    for (let index = 0; index < 40; index += 1) {
      const member = await createUser();
      crowd.push(member.id);
      await database
        .insert(channelMemberships)
        .values({ channelId: channel.id, userId: member.id });
    }

    // Escouade (#1859) : à plusieurs, le modèle ne nomme plus la conversation (`apercu.ts`) ; le nom donné
    // par la personne part dans le même avis, à tous les membres.
    expect(await store.rename(owner, channel.id, "Travel receipt rules")).toBe(
      "Travel receipt rules",
    );
    // Recorded rather than merely survived: this is the number that says how much room is left, and
    // it is what a later change adding a field to the event has to be measured against.
    const payload = JSON.stringify({
      channelId: channel.id,
      memberIds: [owner.id, ...crowd],
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      summary: "Travel receipt rules",
    });
    expect(payload.length).toBeLessThan(8000);
  });

  test("a model that fails leaves the work to be tried again", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    await summariseClaimedChannels(
      options({
        title: async () => {
          throw new Error("the model is unreachable");
        },
      }),
    );

    expect((await summaryOf(channel.id))?.summary).toBeNull();
    const [item] = await database
      .select({ attempts: workItems.attempts, error: workItems.lastError })
      .from(workItems)
      .where(eq(workItems.key, channel.id));
    expect(item?.attempts).toBe(1);
    expect(item?.error).toContain("the model is unreachable");
  });

  test("flattens and shortens whatever the model answers with", async () => {
    const owner = await createUser();
    const channel = await createUsedChannel(owner);
    await offer(channel.id);

    await summariseClaimedChannels(
      options({ title: titler('  "Travel\nreceipt   rules"  ') }),
    );

    // The quotes a model wraps a title in, the newline, and the run of spaces all go: a roster row
    // is one line of plain text.
    expect((await summaryOf(channel.id))?.summary).toBe("Travel receipt rules");
  });
});
