// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, like, sql } from "drizzle-orm";
import { type ApprentissageConfig, DEFAUTS } from "../src/apprentissage/config";
import { creerMagasin } from "../src/apprentissage/store";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import {
  agents,
  apprentissageAnalyses,
  apprentissageReglages,
  channelMemberships,
  channels,
  channelThreads,
  localThreads,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Le balayage de l'apprentissage, borné (#143) : chaque passe lit au plus sa fenêtre, reprend où la
 * précédente s'est arrêtée, et saute par un index les conversations analysées depuis leur dernier
 * message. La fenêtre ne fait que réduire ce que la règle d'éligibilité lit : la règle décide.
 *
 * LA FENÊTRE EST GLOBALE à la base : des conversations d'autres fichiers de test peuvent la remplir.
 * Aucun cas ne suppose donc que les siennes sont dans la première fenêtre ; chacun tourne jusqu'à un
 * plafond tiré du nombre de conversations que la fenêtre peut lire.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suite = randomUUID().slice(0, 8);
const P = `user_balayage_${suite}`;
const AGENT = `agent_balayage_${suite}`;
const HEURE = 60 * 60_000;
const ilYA = (ms: number) => new Date(Date.now() - ms);

const config: ApprentissageConfig = {
  ...DEFAUTS,
  actif: true,
  inactiviteMs: HEURE,
  analysesParPersonne: 100_000,
  analysesParInstance: 1_000_000,
  propositionsEnAttente: 100_000,
};

/** Une petite fenêtre, pour que les conversations de ce fichier en demandent plusieurs. */
const TAILLE = 3;
const PRETES = Array.from({ length: 7 }, (_, i) => `thread_bal_${i}_${suite}`);
const REPRISE = `thread_bal_reprise_${suite}`;
const INCHANGEE = `thread_bal_inchangee_${suite}`;
const REPRISE_RAPIDE = `thread_bal_reprise_rapide_${suite}`;
const REPRISE_PENDANT_L_APPEL = `thread_bal_reprise_appel_${suite}`;

function messages(fil: string, dePersonne: number) {
  return Array.from({ length: dePersonne * 2 - 1 }, (_, n) => ({
    id: `${fil}-${n}`,
    role: n % 2 === 0 ? "user" : "assistant",
    content: `Message ${n} de ${fil}.`,
  }));
}

async function conversation(fil: string, dePersonne: number, quand: Date) {
  const channelId = `channel_${fil}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: fil, description: "" });
  await database.insert(channelMemberships).values({ channelId, userId: P });
  await database
    .insert(channelThreads)
    .values({ userId: P, channelId, threadId: fil });
  await database.insert(localThreads).values({
    id: fil,
    ownerId: P,
    agentId: AGENT,
    messages: messages(fil, dePersonne),
    createdAt: quand,
    updatedAt: quand,
  });
}

async function analysee(fil: string, messagesPersonne: number, quand: Date) {
  await database.insert(apprentissageAnalyses).values({
    threadId: fil,
    userId: P,
    messagesPersonne,
    issue: "rien",
    createdAt: quand,
  });
}

/**
 * Combien de passes suffisent pour que la fenêtre ait parcouru toute la base, et une de plus pour
 * repartir du début. Compté sur un ensemble plus large que celui de la fenêtre (toute conversation
 * d'une personne à l'apprentissage actif) : le plafond n'en est que plus sûr.
 */
async function passesPourUnTour(): Promise<number> {
  const [row] = (await database.execute(sql`
    SELECT count(*)::int AS n FROM local_threads f
    JOIN apprentissage_reglages rf ON rf.user_id = f.owner_id AND rf.actif
  `)) as { n: number }[];
  return Math.ceil((row?.n ?? 0) / TAILLE) + 2;
}

beforeAll(async () => {
  await database.insert(users).values({ id: P, email: `${P}@exemple.test` });
  await database
    .insert(agents)
    .values({ id: AGENT, name: AGENT, type: "built_in", configuration: {} });
  await database
    .insert(apprentissageReglages)
    .values({ userId: P, actif: true, actifDepuis: ilYA(48 * HEURE) });
  // Sept conversations prêtes, terminées il y a trois heures, à quelques secondes d'écart.
  for (const [i, fil] of PRETES.entries())
    await conversation(fil, 3, ilYA(3 * HEURE - i * 1_000));
  // Analysée il y a quatre heures à trois messages, reprise depuis : quatre messages, il y a deux heures.
  await conversation(REPRISE, 4, ilYA(2 * HEURE));
  await analysee(REPRISE, 3, ilYA(4 * HEURE));
  // Analysée deux heures après son dernier message : rien n'a changé depuis.
  await conversation(INCHANGEE, 3, ilYA(10 * HEURE));
  await analysee(INCHANGEE, 3, ilYA(8 * HEURE));
  // Analysée il y a deux heures et demie à trois messages, reprise une demi-heure plus tard, moins
  // d'un délai après l'analyse : six messages, il y a deux heures.
  await conversation(REPRISE_RAPIDE, 6, ilYA(2 * HEURE));
  await analysee(REPRISE_RAPIDE, 3, ilYA(2.5 * HEURE));
  // Reprise pendant l'appel au modèle : l'analyse a lu trois messages, la personne en a écrit trois
  // de plus pendant l'appel, le dernier il y a 2 h 10, et l'analyse est notée il y a 1 h 40, à trois
  // messages : APRÈS le dernier message, mais moins d'un délai après lui.
  await conversation(REPRISE_PENDANT_L_APPEL, 6, ilYA(2 * HEURE + 10 * 60_000));
  await analysee(REPRISE_PENDANT_L_APPEL, 3, ilYA(HEURE + 40 * 60_000));
});

afterAll(async () => {
  await database
    .delete(localThreads)
    .where(
      inArray(localThreads.id, [
        ...PRETES,
        REPRISE,
        INCHANGEE,
        REPRISE_RAPIDE,
        REPRISE_PENDANT_L_APPEL,
      ]),
    );
  await database
    .delete(channels)
    .where(like(channels.id, `channel_thread_bal_%${suite}`));
  await database
    .delete(apprentissageReglages)
    .where(eq(apprentissageReglages.userId, P));
  await database.delete(agents).where(eq(agents.id, AGENT));
  await database.delete(users).where(eq(users.id, P));
  await database.$client.close();
});

describe("le balayage borné de l'apprentissage", () => {
  test("une passe ne lit pas plus que sa fenêtre, le curseur atteint les suivantes et repart du début", async () => {
    const magasin = creerMagasin(database, auditStore, config);
    const passes = 2 * (await passesPourUnTour());
    const offertes = new Map<string, number>();
    for (let i = 0; i < passes; i++) {
      const { pretes, lues } = await magasin.balayer(100, TAILLE);
      expect(lues.length).toBeLessThanOrEqual(TAILLE);
      // La règle ne lit que la fenêtre : rien de rendu n'est hors d'elle.
      for (const conversation of pretes)
        expect(lues).toContain(conversation.threadId);
      for (const conversation of pretes)
        if (conversation.userId === P)
          offertes.set(
            conversation.threadId,
            (offertes.get(conversation.threadId) ?? 0) + 1,
          );
    }
    // Les sept, plus que la fenêtre n'en tient, et chacune au moins deux fois : le curseur avance
    // au-delà de la première fenêtre, puis repart du début.
    for (const fil of PRETES)
      expect(offertes.get(fil) ?? 0).toBeGreaterThanOrEqual(2);
  });

  test("la limite de la passe coupe la liste sans sauter les suivantes", async () => {
    const magasin = creerMagasin(database, auditStore, config);
    const passes = 2 * (await passesPourUnTour()) + PRETES.length;
    const offertes = new Set<string>();
    for (let i = 0; i < passes && offertes.size < PRETES.length; i++) {
      const { pretes } = await magasin.balayer(1, TAILLE);
      expect(pretes.length).toBeLessThanOrEqual(1);
      for (const conversation of pretes)
        if (conversation.userId === P) offertes.add(conversation.threadId);
    }
    expect([...offertes].sort()).toEqual([...PRETES].sort());
  });

  test("une conversation analysée depuis son dernier message n'est pas lue", async () => {
    const magasin = creerMagasin(database, auditStore, config);
    const passes = 2 * (await passesPourUnTour());
    for (let i = 0; i < passes; i++)
      expect((await magasin.balayer(100, TAILLE)).lues).not.toContain(
        INCHANGEE,
      );
  });

  test("une conversation reprise depuis son analyse est lue, et la règle décide", async () => {
    const passes = 2 * (await passesPourUnTour());
    const balayerJusquA = async () => {
      const magasin = creerMagasin(database, auditStore, config);
      let lue = false;
      let offerte = false;
      for (let i = 0; i < passes; i++) {
        const { pretes, lues } = await magasin.balayer(100, TAILLE);
        lue ||= lues.includes(REPRISE);
        offerte ||= pretes.some(
          (conversation) => conversation.threadId === REPRISE,
        );
      }
      return { lue, offerte };
    };

    // Un seul message de plus depuis l'analyse : lue, mais pas offerte.
    expect(await balayerJusquA()).toEqual({ lue: true, offerte: false });

    // Trois de plus : un nouvel état, offert.
    await database
      .update(localThreads)
      .set({ messages: messages(REPRISE, 6) })
      .where(eq(localThreads.id, REPRISE));
    expect(await balayerJusquA()).toEqual({ lue: true, offerte: true });
  });

  test("une conversation reprise moins d'un délai après son analyse est lue et offerte", async () => {
    // Le pré-filtre ne saute que les analyses notées plus d'un délai APRÈS le dernier message.
    // Celle-ci est notée avant : elle n'a pas lu la reprise.
    const magasin = creerMagasin(database, auditStore, config);
    const passes = 2 * (await passesPourUnTour());
    let lue = false;
    let offerte = false;
    for (let i = 0; i < passes; i++) {
      const { pretes, lues } = await magasin.balayer(100, TAILLE);
      lue ||= lues.includes(REPRISE_RAPIDE);
      offerte ||= pretes.some(
        (conversation) => conversation.threadId === REPRISE_RAPIDE,
      );
    }
    expect({ lue, offerte }).toEqual({ lue: true, offerte: true });
  });

  test("une conversation reprise pendant l'appel au modèle, analyse notée moins d'un délai après son dernier message, est lue et offerte", async () => {
    // Le pré-filtre ne saute que les analyses notées PLUS D'UN DÉLAI après le dernier message.
    // Celle-ci l'est 30 minutes après, pour un délai d'une heure : elle a lu la conversation avant
    // la reprise. Sans la borne `+ inactivité`, elle serait sautée jusqu'à la prochaine écriture
    // (revue de la PR 291).
    const magasin = creerMagasin(database, auditStore, config);
    const passes = 2 * (await passesPourUnTour());
    let lue = false;
    let offerte = false;
    for (let i = 0; i < passes; i++) {
      const { pretes, lues } = await magasin.balayer(100, TAILLE);
      lue ||= lues.includes(REPRISE_PENDANT_L_APPEL);
      offerte ||= pretes.some(
        (conversation) => conversation.threadId === REPRISE_PENDANT_L_APPEL,
      );
    }
    expect({ lue, offerte }).toEqual({ lue: true, offerte: true });
  });
});
