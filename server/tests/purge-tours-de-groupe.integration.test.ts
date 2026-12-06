// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, like, or, type SQL, sql } from "drizzle-orm";
import {
  GROUP_TURN_KIND,
  GROUP_TURN_RETENTION_MS,
  purgeSettledGroupTurns,
  submitGroupTurn,
} from "../src/channels/group";
import { createDatabase } from "../src/db/client";
import { channels, users, workItems } from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#410) : les tours de groupe (`group.turn`) n'étaient jamais purgés. Ceux qui sont finis,
 * ou arrêtés à leurs deux essais, partent sept jours plus tard ; les autres restent. Purger un tour ne
 * rejoue rien : le même envoi au groupe se garde par son message de groupe, qui reste avec la
 * conversation. Les dates sont posées par la base, qui est l'horloge de la purge.
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const queue = createWorkQueue(database);
const suite = randomUUID().slice(0, 8);
const qui = `tg-personne-${suite}`;
const canal = `tg-canal-${suite}`;
const cle = (nom: string) => `tg-${nom}-${suite}`;

const jours = GROUP_TURN_RETENTION_MS / (24 * 60 * 60_000);
const ilYA = (nombre: number) => sql`now() - make_interval(days => ${nombre})`;
const ancien = ilYA(jours + 1);
const recent = ilYA(jours - 1);

async function poser(
  kind: string,
  nom: string,
  ligne: { attempts: number; finishedAt: SQL | null; updatedAt: SQL },
) {
  await database.insert(workItems).values({
    kind,
    key: cle(nom),
    payload: {
      ownerUserId: qui,
      channelId: canal,
      messageId: cle(nom),
      agentIds: [`tg-bot-${suite}`],
      text: "Bonjour à tous.",
    },
    createdAt: ligne.updatedAt,
    ...ligne,
  });
}

/** Ce qui reste des lignes de ce fichier, `genre:nom`. */
async function restent(): Promise<string[]> {
  const lignes = await database
    .select({ kind: workItems.kind, key: workItems.key })
    .from(workItems)
    .where(like(workItems.key, `tg-%-${suite}`));
  return lignes
    .map(
      (ligne) =>
        `${ligne.kind}:${ligne.key.slice("tg-".length, -(suite.length + 1))}`,
    )
    .sort();
}

afterAll(async () => {
  await database
    .delete(workItems)
    .where(
      or(
        like(workItems.key, `tg-%-${suite}`),
        like(workItems.key, `tg-%-${suite}>%`),
      ),
    );
  // Les messages de groupe partent avec la conversation.
  await database.delete(channels).where(eq(channels.id, canal));
  await database.delete(users).where(eq(users.id, qui));
  await database.$client.end({ timeout: 5 });
});

describe("#410 : les tours de groupe réglés quittent la file", () => {
  test("finis ou arrêtés depuis plus de sept jours ; pas les autres", async () => {
    // Fini depuis plus de sept jours, et depuis moins.
    await poser(GROUP_TURN_KIND, "fini", {
      attempts: 1,
      finishedAt: ancien,
      updatedAt: ancien,
    });
    await poser(GROUP_TURN_KIND, "finiRecent", {
      attempts: 1,
      finishedAt: recent,
      updatedAt: recent,
    });
    // Arrêté à ses deux essais, depuis plus de sept jours, et depuis moins.
    await poser(GROUP_TURN_KIND, "arrete", {
      attempts: 2,
      finishedAt: null,
      updatedAt: ancien,
    });
    await poser(GROUP_TURN_KIND, "arreteRecent", {
      attempts: 2,
      finishedAt: null,
      updatedAt: recent,
    });
    // À un seul essai, pas fini : la boucle le reprendra. Il reste, même ancien.
    await poser(GROUP_TURN_KIND, "enCours", {
      attempts: 1,
      finishedAt: null,
      updatedAt: ancien,
    });
    // Un autre genre, fini depuis longtemps : pas de cette purge.
    await poser("tg.autre", "autre", {
      attempts: 1,
      finishedAt: ancien,
      updatedAt: ancien,
    });

    expect(await purgeSettledGroupTurns(queue)).toBeGreaterThanOrEqual(2);

    expect(await restent()).toEqual(
      [
        `${GROUP_TURN_KIND}:finiRecent`,
        `${GROUP_TURN_KIND}:arreteRecent`,
        `${GROUP_TURN_KIND}:enCours`,
        "tg.autre:autre",
      ].sort(),
    );
  });

  test("un tour purgé ne se rejoue pas : le même envoi au groupe ne remet rien en file", async () => {
    await database
      .insert(users)
      .values({ id: qui, email: `${qui}@exemple.test` });
    await database
      .insert(channels)
      .values({ id: canal, name: canal, description: "" });
    const tour = {
      ownerUserId: qui,
      channelId: canal,
      messageId: cle("envoi"),
      agentIds: [`tg-bot-${suite}`],
      text: "Qui prend la réunion de mardi ?",
    };
    await database.transaction((tx) => submitGroupTurn(tx, tour));
    // Le tour a tourné il y a plus de sept jours.
    await database
      .update(workItems)
      .set({ attempts: 1, finishedAt: ancien, updatedAt: ancien })
      .where(
        and(
          eq(workItems.kind, GROUP_TURN_KIND),
          eq(workItems.key, cle("envoi")),
        ),
      );

    await purgeSettledGroupTurns(queue);
    expect(await restent()).not.toContain(`${GROUP_TURN_KIND}:envoi`);

    // Le même envoi refait (un nouvel essai du navigateur) : son message de groupe est là, rien
    // n'est remis en file, et aucun collègue IA ne répond une seconde fois.
    await database.transaction((tx) => submitGroupTurn(tx, tour));
    expect(await restent()).not.toContain(`${GROUP_TURN_KIND}:envoi`);
  });
});
