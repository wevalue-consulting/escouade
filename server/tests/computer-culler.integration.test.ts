import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import * as culler from "../src/work/culler";
import { lastUsedByComputer, runningComputers } from "../src/work/culler";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * When a computer was last used, which is what the stop of inactive computers (admin/controls.ts)
 * decides on.
 *
 * Escouade (#321) : ces cas vérifiaient le culler qui mettait en veille les ordinateurs inutilisés,
 * retiré faute d'appelant depuis le retrait du Sandbox (#303). Ce qu'ils prouvaient au passage vaut
 * toujours pour l'arrêt des ordinateurs inactifs, qui lit les deux mêmes fonctions : un ordinateur
 * se compte par ordinateur et non par collègue IA, et une ligne d'avant les ordinateurs par personne
 * compte pour l'ordinateur du Bot. Ils portent donc maintenant sur ces deux fonctions.
 *
 * The interesting cases are the ones where the answer must NOT say idle: a person's computer one of
 * whose Bots is busy. Stopping it takes a person's session away mid-task, and that is easy to get
 * wrong in a way no error ever reports.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const botOf = (name: string) => `cull-${suite}-${name}`;

afterAll(async () => {
  await database.$client.end({ timeout: 5 });
});

const now = new Date("2026-08-24T12:00:00Z");
const minutesAgo = (minutes: number) =>
  new Date(now.getTime() - minutes * 60_000);

const ran = (botId: string, when: Date) => ({
  eventType: "computer.action_allowed",
  targetType: "computer",
  targetId: botId,
  payload: { bot: botId, action: "computer_navigate" },
  createdAt: when,
});

describe("when each computer was last used", () => {
  /*
   * One computer per person, which every Bot of theirs runs on.
   *
   * Grouped by Bot, a person's computer would read as idle under the Bot they are using because a
   * different Bot of theirs had gone quiet. Each row names the computer it ran on.
   */
  test("a person's computer was last used when the busiest of their Bots was", async () => {
    const person = `person:${botOf("ada")}`;
    await database.insert(auditEvents).values([
      {
        ...ran(botOf("ada-quiet"), minutesAgo(90)),
        payload: { bot: botOf("ada-quiet"), computer: person, action: "x" },
      },
      {
        ...ran(botOf("ada-busy"), minutesAgo(1)),
        payload: { bot: botOf("ada-busy"), computer: person, action: "x" },
      },
    ]);

    const used = await lastUsedByComputer(database, [person]);

    expect(used.get(person)?.toISOString()).toBe(minutesAgo(1).toISOString());
  });

  test("a row from before computers were per person counts for that Bot's own computer", async () => {
    const botId = botOf("legacy");
    // As every row did then: the Bot, and no computer.
    await database.insert(auditEvents).values(ran(botId, minutesAgo(45)));

    const used = await lastUsedByComputer(database, [`bot:${botId}`]);

    expect(used.get(`bot:${botId}`)?.toISOString()).toBe(
      minutesAgo(45).toISOString(),
    );
  });

  test("a computer nothing is known about has no answer, rather than a guess", async () => {
    const silent = `person:${botOf("silent")}`;

    expect((await lastUsedByComputer(database, [silent])).has(silent)).toBe(
      false,
    );
    expect((await lastUsedByComputer(database, [])).size).toBe(0);
  });
});

describe("the running computers", () => {
  test("a person's seats on the shared computer are one computer, up since the earliest start", () => {
    const personId = botOf("bo");
    const seat = (botId: string, status: string, startedAt?: string) => ({
      key: { kind: "person" as const, personId },
      botId,
      status,
      ...(startedAt ? { startedAt } : {}),
    });

    expect(
      runningComputers([
        seat("one", "running", "2026-08-24T10:00:00.000Z"),
        seat("two", "running", "2026-08-24T09:00:00.000Z"),
        seat("three", "stopped", "2026-08-24T08:00:00.000Z"),
        {
          key: { kind: "bot", botId: botOf("off") },
          status: "stopped",
        },
      ]),
    ).toEqual([
      {
        key: { kind: "person", personId },
        computer: `person:${personId}`,
        startedAt: "2026-08-24T09:00:00.000Z",
      },
    ]);
  });
});

// #321 : les deux moitiés du culler n'avaient plus d'appelant hors de leur test. Elles ne reviennent
// pas sans qu'on le voie.
test("the culler's two halves are gone: only what the inactive stop reads is left", () => {
  expect(Object.keys(culler).sort()).toEqual([
    "lastUsedByComputer",
    "runningComputers",
  ]);
});
