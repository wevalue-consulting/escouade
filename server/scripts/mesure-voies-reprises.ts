// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mesure des voies de la boucle de reprise des validations (#385, point 3 ; commitée par #397).
 *
 *   TEST_DATABASE_URL=postgres://…/openbot_test_x bun server/scripts/mesure-voies-reprises.ts
 *
 * La boucle du serveur (`repeatApprovalResumes`, une passe 2 s après la fin de la précédente dans
 * chaque voie), contre PostgreSQL, avec la file, les demandes et le service réels. Seul le tour
 * repris est simulé : il dure ce que le cas lui donne, puis rend une réponse vide. Trois cas :
 * - A : la reprise d'Alice prend 5 s (le modèle), trois autres personnes derrière elle ;
 * - B : douze personnes décident en même temps, tour instantané ;
 * - C : le coût d'une reprise sans modèle, passages enchaînés sans attente.
 *
 * Ne compte pas l'attente de la réponse lisible (`transcriptHolds`, 10 s au plus en production).
 * Jamais lancé par `bun test` ni par la CI : un script, à lancer à la main. Ce qu'il sème (des
 * personnes, leurs demandes et leurs reprises) est effacé à la fin, par son préfixe.
 *
 * Refuse une adresse dont la base ne contient pas « test ». Réglage par variable : `VOIES` (par
 * défaut `RESUME_LANES`), par exemple `VOIES=1` pour la boucle unique d'avant #385.
 *
 * Mesuré pour la PR 395 (Mac de développement, PostgreSQL en conteneur) :
 *
 * | Cas | une voie | quatre voies |
 * |---|---|---|
 * | A | Alice 7,0 s, Bruno 9,0 s, Carla 11,1 s, Dora 13,1 s | Alice 7,0 s, les trois autres 2,0 s |
 * | B | la première à 2,0 s, la dernière à 24,2 s | la dernière à 6,1 s |
 * | C | 4,3 ms | 4,8 ms |
 */
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray } from "drizzle-orm";
import {
  createApprovalResumeTick,
  RESUME_LANES,
  repeatApprovalResumes,
} from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import type { ChannelStore } from "../src/channels/routes";
import { createDatabase } from "../src/db/client";
import { users, workItems } from "../src/db/schema";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createWorkQueue } from "../src/work/queue";

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL est requise.");
const nomBase = new URL(url).pathname.slice(1);
if (!nomBase.includes("test"))
  throw new Error(
    `La base « ${nomBase} » ne ressemble pas à une base de test : mesure refusée.`,
  );

const voiesDemandees = Number(process.env.VOIES ?? RESUME_LANES);
const VOIES =
  Number.isInteger(voiesDemandees) && voiesDemandees >= 1
    ? voiesDemandees
    : RESUME_LANES;

const database = createDatabase(url, { max: 4 });
const store = createApprovalStore(database);
const service = createApprovalService(store);
const queue = createWorkQueue(database);
const prefixe = `mesure_voies_${randomUUID().slice(0, 8)}`;
const personnes: string[] = [];
const demandes: string[] = [];
/** Combien de temps le tour repris de chaque demande dure, et quand il a fini. */
const dureeDe = new Map<string, number>();
const finDe = new Map<string, number>();

const runner: TurnRunner = async (input) => {
  const id = (input.continuation?.messageId ?? "").replace(/^approval:/, "");
  const duree = dureeDe.get(id) ?? 0;
  if (duree) await Bun.sleep(duree);
  finDe.set(id, performance.now());
  return { replyText: "" };
};

const passage = () =>
  createApprovalResumeTick({
    recordDeadlineLine: async () => {},
    approvalQueue: queue,
    approvalOwner: prefixe,
    approvalService: service,
    executeApprovedAction: async () => "Envoyé.",
    database,
    auditStore: createAuditStore(database),
    // Lu seulement pour une responsabilité en attente, ce que ces demandes ne sont pas.
    responsibilityStore: {} as ResponsibilityStore,
    groupConversations: {
      continueWaiting: (_demande, tour) => tour(),
      closeWaiting: async () => false,
    },
    approvalContinuationRunner: runner,
    // Aucune de ces conversations n'a de canal : rien n'y est écrit.
    channelStore: {} as ChannelStore,
    actorFor: async (id) => ({ id, role: "user" }),
    sourceForCoordinationRun: async () => null,
    notify: async () => undefined,
    // Escouade (#645) : personne n'est écartée dans cette mesure.
    ecart: async () => null,
  });

/** Une personne qui refuse une demande : sa reprise est due au rang donné, devant les autres. */
async function decision(nom: string, rang: number, dureeMs = 0) {
  const personne = `${prefixe}_${nom}`;
  await database
    .insert(users)
    .values({ id: personne, email: `${personne}@exemple.test` });
  personnes.push(personne);
  const demande = await store.open(
    approvalAction({
      actorId: personne,
      botId: `${prefixe}_bot`,
      toolRef: "mail/send",
      effect: "send",
      scope: "*",
      args: {},
      continuation: {
        runId: randomUUID(),
        threadId: `${prefixe}_fil_${randomUUID()}`,
        toolCallId: randomUUID(),
        toolName: "mail_send",
        args: {},
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
    }),
  );
  demandes.push(demande.id);
  await store.decide(personne, demande.id, "deny");
  // Due bien avant toute reprise qu'une autre suite aurait laissée, dans l'ordre des rangs.
  await database
    .update(workItems)
    .set({ runAt: new Date(Date.UTC(1990, 0, 1) + rang) })
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, demande.id)),
    );
  dureeDe.set(demande.id, dureeMs);
  return demande.id;
}

async function attendreToutes(ids: string[], limiteMs = 60_000) {
  const debut = performance.now();
  while (ids.some((id) => !finDe.has(id))) {
    if (performance.now() - debut > limiteMs)
      throw new Error(`Pas toutes reprises en ${limiteMs / 1000} s.`);
    await Bun.sleep(20);
  }
}

/** Les secondes écoulées depuis `debut` quand le tour de chaque demande a fini. */
const secondes = (ids: string[], debut: number) =>
  ids.map((id) =>
    Number((((finDe.get(id) ?? Number.NaN) - debut) / 1000).toFixed(2)),
  );

async function casA() {
  const ids = [
    await decision("alice", 0, 5_000),
    await decision("bruno", 1),
    await decision("carla", 2),
    await decision("dora", 3),
  ];
  const debut = performance.now();
  const boucle = repeatApprovalResumes(passage(), { lanes: VOIES });
  try {
    await attendreToutes(ids);
  } finally {
    boucle.stop();
  }
  const [alice, bruno, carla, dora] = secondes(ids, debut);
  return { alice, bruno, carla, dora };
}

async function casB() {
  const ids: string[] = [];
  for (let i = 0; i < 12; i += 1) ids.push(await decision(`b${i}`, 100 + i));
  const debut = performance.now();
  const boucle = repeatApprovalResumes(passage(), { lanes: VOIES });
  try {
    await attendreToutes(ids);
  } finally {
    boucle.stop();
  }
  const fins = secondes(ids, debut);
  return { premiere: Math.min(...fins), derniere: Math.max(...fins) };
}

async function casC() {
  const ids: string[] = [];
  for (let i = 0; i < 20; i += 1) ids.push(await decision(`c${i}`, 200 + i));
  const un = passage();
  const debut = performance.now();
  for (let i = 0; i < ids.length; i += 1) await un();
  const total = performance.now() - debut;
  if (ids.some((id) => !finDe.has(id)))
    throw new Error("Un passage n'a pas repris sa décision.");
  return { msParReprise: Number((total / ids.length).toFixed(1)) };
}

async function nettoyer() {
  if (demandes.length)
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, demandes),
        ),
      );
  // Leurs demandes partent avec elles.
  if (personnes.length)
    await database.delete(users).where(inArray(users.id, personnes));
}

try {
  for (const [cas, mesurer] of [
    ["A", casA],
    ["B", casB],
    ["C", casC],
  ] as const) {
    const mesure = await mesurer();
    console.log(
      JSON.stringify({
        type: "mesure-voies-reprises",
        voies: VOIES,
        cas,
        ...mesure,
      }),
    );
  }
} finally {
  await nettoyer();
  await database.$client.end({ timeout: 5 });
}
