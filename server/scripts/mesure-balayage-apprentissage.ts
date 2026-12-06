// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mesure du balayage de l'apprentissage avec de l'historique (#143).
 *
 *   TEST_DATABASE_URL=postgres://…/openbot_test_x bun server/scripts/mesure-balayage-apprentissage.ts
 *
 * Sème, sur une base de TEST migrée, des personnes à l'apprentissage actif et leurs conversations
 * terminées : la plupart déjà analysées (l'état d'une instance qui tourne depuis des semaines), une
 * sur cinq trop courte pour l'être, et deux prêtes par personne. Puis chronomètre `balayer`, ce que
 * chaque passe du balayage lance (`offrirConversations`), et compte les conversations qu'elle lit.
 * Efface ensuite tout ce qu'il a semé, par son préfixe.
 *
 * Refuse une adresse dont la base ne contient pas « test » : il écrit des milliers de lignes.
 *
 * Réglages par variables : `PERSONNES` (10), `CONVERSATIONS` (liste, conversations par personne :
 * « 10,100,500 »), `MESSAGES` (30 par conversation, la moitié de la personne), `PASSES` (5),
 * `GARDER=1` (laisse les données semées et affiche leur préfixe, pour lire les plans des requêtes).
 */
import { randomUUID } from "node:crypto";
import { inArray, like, sql } from "drizzle-orm";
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

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL est requise.");
const nomBase = new URL(url).pathname.slice(1);
if (!nomBase.includes("test"))
  throw new Error(
    `La base « ${nomBase} » ne ressemble pas à une base de test : mesure refusée.`,
  );

const entier = (nom: string, defaut: number) => {
  const valeur = Number(process.env[nom] ?? defaut);
  return Number.isInteger(valeur) && valeur >= 0 ? valeur : defaut;
};
const PERSONNES = entier("PERSONNES", 10);
const MESSAGES = entier("MESSAGES", 30);
const PASSES = entier("PASSES", 5);
const PALIERS = (process.env.CONVERSATIONS ?? "10,100,500")
  .split(",")
  .map((n) => Number(n.trim()))
  .filter((n) => Number.isInteger(n) && n >= 0);

const database = createDatabase(url, { max: 4 });
const config: ApprentissageConfig = {
  ...DEFAUTS,
  actif: true,
  analysesParPersonne: 100_000,
  analysesParInstance: 1_000_000,
};
const magasin = creerMagasin(database, createAuditStore(database), config);
const prefixe = `mesure_${randomUUID().slice(0, 8)}`;
const agentId = `${prefixe}_agent`;
const personnes = Array.from(
  { length: PERSONNES },
  (_, i) => `${prefixe}_p${i}`,
);
const JOUR = 24 * 60 * 60_000;

function messagesDe(fil: string) {
  return Array.from({ length: MESSAGES }, (_, n) => ({
    id: `${fil}-${n}`,
    role: n % 2 === 0 ? "user" : "assistant",
    content: `Message ${n} : je prépare un atelier de cadrage avec une équipe et je veux une méthode claire, avec un objectif, des participants et des questions précises pour la séance de la semaine prochaine.`,
  }));
}

/**
 * Les conversations par personne, de `depuis` à `jusqua` (exclu), étalées sur les jours d'activité.
 * Les `pretes` premières attendent leur analyse. Une sur cinq est courte (un message de la personne),
 * jamais analysable, comme une question posée en passant. Les autres sont déjà analysées, quatre
 * heures après leur dernier message, comme le fait le balayage.
 */
async function semer(depuis: number, jusqua: number, pretes: number) {
  const parPersonne = MESSAGES - Math.floor(MESSAGES / 2);
  for (const personne of personnes) {
    const lot: {
      fil: string;
      quand: Date;
      sorte: "prete" | "courte" | "analysee";
    }[] = [];
    for (let i = depuis; i < jusqua; i++) {
      lot.push({
        fil: `${personne}_t${i}`,
        // Terminées il y a plus de quatre heures, une toutes les deux heures en remontant.
        quand: new Date(Date.now() - 5 * 60 * 60_000 - i * 2 * 60 * 60_000),
        sorte: i < pretes ? "prete" : i % 5 === 4 ? "courte" : "analysee",
      });
    }
    for (let debut = 0; debut < lot.length; debut += 200) {
      const tranche = lot.slice(debut, debut + 200);
      await database.insert(channels).values(
        tranche.map(({ fil }) => ({
          id: `${fil}_c`,
          name: fil,
          description: "",
        })),
      );
      await database.insert(channelMemberships).values(
        tranche.map(({ fil }) => ({
          channelId: `${fil}_c`,
          userId: personne,
        })),
      );
      await database.insert(channelThreads).values(
        tranche.map(({ fil }) => ({
          userId: personne,
          channelId: `${fil}_c`,
          threadId: fil,
        })),
      );
      await database.insert(localThreads).values(
        tranche.map(({ fil, quand, sorte }) => ({
          id: fil,
          ownerId: personne,
          agentId,
          messages:
            sorte === "courte" ? messagesDe(fil).slice(0, 2) : messagesDe(fil),
          createdAt: quand,
          updatedAt: quand,
        })),
      );
      const analysees = tranche.filter(({ sorte }) => sorte === "analysee");
      if (analysees.length)
        await database.insert(apprentissageAnalyses).values(
          analysees.map(({ fil, quand }) => ({
            threadId: fil,
            userId: personne,
            messagesPersonne: parPersonne,
            issue: "rien" as const,
            createdAt: new Date(quand.getTime() + 4 * 60 * 60_000 + 60_000),
          })),
        );
    }
  }
}

async function nettoyer() {
  await database
    .delete(localThreads)
    .where(like(localThreads.id, `${prefixe}_%`));
  await database.delete(channels).where(like(channels.id, `${prefixe}_%`));
  await database
    .delete(apprentissageReglages)
    .where(inArray(apprentissageReglages.userId, personnes));
  await database.delete(users).where(inArray(users.id, personnes));
  await database.delete(agents).where(sql`${agents.id} = ${agentId}`);
}

async function chronometrer() {
  const durees: number[] = [];
  let rendues = 0;
  let lues = 0;
  for (let i = 0; i < PASSES; i++) {
    const debut = performance.now();
    const passe = await magasin.balayer(10);
    rendues = passe.pretes.length;
    lues = Math.max(lues, passe.lues.length);
    durees.push(performance.now() - debut);
  }
  durees.sort((a, b) => a - b);
  return {
    medianeMs: Math.round(durees[Math.floor(durees.length / 2)] ?? 0),
    maxMs: Math.round(durees.at(-1) ?? 0),
    rendues,
    lues,
  };
}

try {
  await database
    .insert(users)
    .values(personnes.map((id) => ({ id, email: `${id}@exemple.test` })));
  await database.insert(agents).values({
    id: agentId,
    name: agentId,
    type: "built_in",
    configuration: {},
  });
  await database.insert(apprentissageReglages).values(
    personnes.map((userId) => ({
      userId,
      actif: true,
      actifDepuis: new Date(Date.now() - 90 * JOUR),
    })),
  );
  let semees = 0;
  for (const palier of PALIERS) {
    // Deux conversations prêtes par personne, le reste déjà analysé.
    await semer(semees, palier, Math.min(2, palier));
    semees = Math.max(semees, palier);
    // Toutes les tables semées : sans statistiques à jour, le planificateur peut croire les
    // liens de canaux presque vides et déplier les messages de toute la base. L'autoanalyse
    // le corrige en une minute sur une instance, mais une mesure lancée juste après le semis
    // lirait ce plan-là (mesuré : 8 s par passe au lieu de 20 ms, à 10 000 conversations).
    await database.execute(
      sql`ANALYZE users, agents, apprentissage_reglages, channels, channel_memberships, channel_threads, local_threads, apprentissage_analyses`,
    );
    const mesure = await chronometrer();
    console.log(
      JSON.stringify({
        type: "mesure-balayage-apprentissage",
        personnes: PERSONNES,
        conversationsParPersonne: palier,
        conversations: palier * PERSONNES,
        messagesParConversation: MESSAGES,
        ...mesure,
      }),
    );
  }
} finally {
  // `GARDER=1` laisse les données semées, pour lire les plans des requêtes ; à effacer ensuite.
  if (process.env.GARDER === "1") console.log(JSON.stringify({ prefixe }));
  else await nettoyer();
  await database.$client.end({ timeout: 5 });
}
