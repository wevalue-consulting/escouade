// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { createActivityStore } from "../src/activity/activity";
import {
  createWakeUpRunner,
  createWakeUpStore,
  WAKE_UP_KIND,
  WAKE_UP_MAX_PER_DAY,
  WakeUpRefusedError,
} from "../src/agents/wake-up";
import { createDatabase } from "../src/db/client";
import { workItems } from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#385) : un réveil qui a tourné, contre une vraie PostgreSQL.
 *
 * `settle` écrit l'issue d'un réveil sur sa ligne. Il passait l'issue en paramètre typé `jsonb`,
 * que le pilote encode une seconde fois : `payload || "{…}"` faisait du `payload` un tableau, sans
 * `ownerUserId` à sa racine. Le réveil sortait alors de tout ce qui le cherche par sa personne :
 * la liste des suivis (Activité), et le compte du jour qui tient le plafond de
 * `WAKE_UP_MAX_PER_DAY`. Une personne dont les réveils tournaient pouvait en programmer sans fin.
 *
 * Réel : la file, le magasin des réveils, la boucle qui les lance, la vue Activité. Simulé : le
 * tour du collègue IA et son canal.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const personne = `rv-personne-${suite}`;
const bot = `rv-bot-${suite}`;

/**
 * Un jour ancien pour le magasin : les réveils de ce fichier sont dus en 2001, avant tout ce qu'un
 * autre fichier laisserait dans la même base. La boucle prend le plus ancien d'abord : c'est donc
 * bien le sien qu'elle lance. Le compte du jour, lui, lit la date d'écriture de la ligne, posée par
 * la base : aujourd'hui.
 */
const autrefois = new Date(Date.UTC(2001, 0, 1));
const reveils = createWakeUpStore(database, { now: () => autrefois });
const lances: string[] = [];
const boucle = createWakeUpRunner({
  queue: createWorkQueue(database),
  store: reveils,
  owner: `rv-replica-${suite}`,
  actorFor: async (id) => ({ id, role: "user" }) as never,
  channels: {
    get: async () => null,
    direct: async () =>
      ({ id: `rv-canal-${suite}`, threadId: `rv-fil-${suite}` }) as never,
    recordActivity: async () => undefined,
  },
  runTurn: async ({ routineId }) => {
    lances.push(routineId);
    return { replyText: "Le build est passé." };
  },
  // Escouade (#663) : personne n'est écartée ici.
  ecart: async () => null,
});

let rang = 0;
/** Programme un réveil, dû cinq minutes après `autrefois` (plus une milliseconde par rang). */
function programmer() {
  rang += 1;
  return reveils.schedule({
    ownerUserId: personne,
    agentId: bot,
    reason: `Revoir le build (${rang}).`,
    dueAt: new Date(autrefois.getTime() + 5 * 60_000 + rang),
  });
}

afterAll(async () => {
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, WAKE_UP_KIND),
        like(workItems.key, `wake:${JSON.stringify([personne, bot])}:%`),
      ),
    );
  await database.$client.end({ timeout: 5 });
});

describe("un réveil qui a tourné", () => {
  test("garde son contenu : il reste dans la liste des suivis, avec son issue", async () => {
    const programme = await programmer();

    expect(await boucle.sweep()).toEqual({ ran: [programme.id], skipped: [] });
    expect(lances).toEqual([`follow-up:${programme.id}`]);

    // Le contenu est toujours un objet, celui d'avant, avec l'issue ajoutée à côté.
    const [ligne] = await database
      .select({
        forme: sql<string>`jsonb_typeof(${workItems.payload})`,
        payload: workItems.payload,
      })
      .from(workItems)
      .where(
        and(eq(workItems.kind, WAKE_UP_KIND), eq(workItems.key, programme.id)),
      );
    expect(ligne?.forme).toBe("object");
    expect(ligne?.payload).toMatchObject({
      ownerUserId: personne,
      agentId: bot,
      reason: programme.reason,
      outcome: { status: "succeeded" },
    });

    // Le magasin le rend, fini, avec son issue.
    const liste = await reveils.list(personne, bot);
    expect(
      liste.map(({ id, state, outcome }) => ({ id, state, outcome })),
    ).toEqual([
      {
        id: programme.id,
        state: "done",
        outcome: { status: "succeeded", at: expect.any(String) },
      },
    ]);

    // Et la vue Activité le montre parmi les suivis terminés, avec son issue.
    const { completed } = await createActivityStore(database).forBot(
      personne,
      bot,
    );
    expect(
      completed
        .filter((item) => item.kind === "follow_up")
        .map(({ id, status, title }) => ({ id, status, title })),
    ).toEqual([
      { id: programme.id, status: "succeeded", title: programme.reason },
    ]);
  });

  test(`compte dans le plafond du jour : pas plus de WAKE_UP_MAX_PER_DAY (${WAKE_UP_MAX_PER_DAY}), même s'ils ont tous tourné`, async () => {
    const dejaLances = (await reveils.list(personne, bot)).length;
    // Un à la fois : chacun tourne avant le suivant, et le plafond d'attente ne joue pas.
    for (let fait = dejaLances; fait < WAKE_UP_MAX_PER_DAY; fait += 1) {
      const programme = await programmer();
      expect((await boucle.sweep()).ran).toEqual([programme.id]);
    }
    // Le jour est plein : le suivant est refusé, et rien n'est écrit.
    await expect(programmer()).rejects.toBeInstanceOf(WakeUpRefusedError);
    const tous = await reveils.list(personne, bot);
    expect(tous).toHaveLength(WAKE_UP_MAX_PER_DAY);
    expect(tous.every((reveil) => reveil.state === "done")).toBe(true);
  });
});
