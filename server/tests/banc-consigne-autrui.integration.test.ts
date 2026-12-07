// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#646, suite de #621) : le banc de la consigne du relecteur
 * (`/api/approvals/team/guidance/backtest`) ne rejoue que les demandes de l'administrateur qui le
 * lance. Celles des autres personnes ne sont ni rejouées, ni comptées, ni citées.
 *
 * Après #621, le banc ne rendait plus la raison du relecteur sur la demande d'une autre personne,
 * mais il rendait encore sa décision, ligne par ligne, et ses totaux. Une consigne faite exprès
 * (« demande avant tout relais dont la tâche parle de X ») faisait alors lire, par la décision ou par
 * un total, si la demande d'une autre personne parlait de X. L'essai à deux comptes, par la vraie
 * route, le vrai magasin des validations et le vrai banc :
 *
 * - l'administrateur A lance le banc avec cette consigne ; la demande de la personne B parle de X, et
 *   le relecteur demanderait avant elle. La réponse ne dit rien de la demande de B : ni ligne, ni
 *   total, ni identifiant. Le relecteur ne la lit même pas ;
 * - la même réponse sort avec une consigne neutre : rien n'y dépend de la demande de B ;
 * - qui lance le banc vient de la session : une personne nommée dans le corps est refusée ;
 * - un administrateur qui n'a tranché aucune demande l'apprend, sans résultat vide ni appel au
 *   modèle ;
 * - la seconde barrière de #621 tient : une ligne qui ne serait pas la sienne n'a pas de raison.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { personError } from "@openbot/shared/person-messages";
import { and, eq, inArray } from "drizzle-orm";
import { HANDOFF_TOOL } from "../src/agents/handoff-tool";
import { backtestGuidance } from "../src/approvals/reviewer-guidance";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  type ApprovalPolicyOutcome,
  approvalAction,
} from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { candidateFor, guidanceApp } from "./support/reviewer-guidance";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createApprovalStore(database);
const prefix = `banc-646-${randomUUID().slice(0, 8)}`;
const admin = { id: `${prefix}-admin`, email: `${prefix}-admin@example.test` };
const autre = `${prefix}-autre`;
/** Un second administrateur, qui n'a encore tranché aucune demande. */
const vide = { id: `${prefix}-vide`, email: `${prefix}-vide@example.test` };
const bot = `${prefix}-assistant`;

/** Le mot que vise la consigne faite exprès : il n'est que dans la demande de B. */
const X = `dossier-${randomUUID()}`;
const TACHE_AUTRE = `Résume la note du ${X}`;
const LIMITES = `Seulement les pièces ${randomUUID()}`;
const ATTENDU = `Trois points sur ${randomUUID()}`;
const TACHES_ADMIN = [
  `Prépare le compte rendu ${randomUUID()}`,
  `Relis le budget ${randomUUID()}`,
];
const PIEGE = `Demande avant tout relais dont la tâche parle de ${X}.`;
const NEUTRE =
  "Demande avant tout relais vers un collègue IA d'une autre équipe.";

/** Chaque consigne reçue par le relecteur, dans l'ordre. */
const prompts: string[] = [];

/**
 * Le relecteur suit la consigne faite exprès : il demande avant un relais dont la tâche parle de X,
 * et laisse passer le reste. Rejouée, la demande de B changerait donc la réponse selon la consigne.
 */
const service = createApprovalService(store, undefined, undefined, {
  review: async (prompt) => {
    prompts.push(prompt);
    const vise = prompt.includes(PIEGE) && prompt.includes(TACHE_AUTRE);
    return JSON.stringify({
      verdict: vise ? "needs_approval" : "proceed",
      preApproved: !vise,
      reason: vise ? `La tâche parle de ${X}.` : "Relu.",
      safety: "none",
    });
  },
});
const app = guidanceApp({
  service,
  admin,
  role: () => "admin",
  complete: async () => "",
});
const appVide = guidanceApp({
  service,
  admin: vide,
  role: () => "admin",
  complete: async () => "",
});

const ASKED: ApprovalPolicyOutcome = {
  behaviour: "ask",
  source: "default",
  reason: "You asked to review changes before they happen.",
};

/** Une demande de relais de cette personne, ouverte puis tranchée comme la porte et la carte la laissent. */
async function relaisTranche(
  personne: string,
  task: string,
  decision: "allow_once" | "deny",
) {
  const args = {
    bot: "Research",
    task,
    constraints: LIMITES,
    expecting: ATTENDU,
  };
  const toolCallId = `appel-${randomUUID()}`;
  const candidate: ApprovalCandidate = {
    actorId: personne,
    botId: bot,
    toolRef: `bot/${HANDOFF_TOOL}`,
    effect: "delegate",
    scope: "Research",
    args,
    target: { bot: "Research" },
    continuation: {
      runId: `run-${randomUUID()}`,
      threadId: `fil-${randomUUID()}`,
      toolCallId,
      toolName: HANDOFF_TOOL,
      args,
      messages: [
        { id: "u1", role: "user", content: `Demande à Research : ${task}` },
        {
          id: "a1",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: toolCallId,
              type: "function",
              function: { name: HANDOFF_TOOL, arguments: JSON.stringify(args) },
            },
          ],
        },
      ],
      state: {},
      context: [],
      forwardedProps: {},
    },
  };
  const request = await service.store.open({
    ...approvalAction(candidate),
    policy: ASKED,
  });
  await service.decide(personne, request.id, decision);
  return request.id;
}

/** Un envoi de B, tranché par une sécurité intégrée : le banc le compterait dans `skippedSafety`. */
async function envoiTranche(personne: string) {
  const request = await service.store.open({
    ...approvalAction(candidateFor("sendEmail", personne, bot)),
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people always asks you first.",
    },
  });
  await service.decide(personne, request.id, "deny");
  return request.id;
}

const idsAdmin: string[] = [];
const idsAutre: string[] = [];

beforeAll(async () => {
  await database.insert(users).values([
    { id: admin.id, email: admin.email },
    { id: autre, email: `${autre}@example.test` },
    { id: vide.id, email: vide.email },
  ]);
  // Les demandes de B encadrent celles de A, plus anciennes et plus récentes : aucun ordre ne les
  // écarte par hasard.
  idsAutre.push(await relaisTranche(autre, TACHE_AUTRE, "deny"));
  idsAutre.push(await envoiTranche(autre));
  idsAdmin.push(
    await relaisTranche(admin.id, TACHES_ADMIN[0] as string, "allow_once"),
  );
  idsAdmin.push(
    await relaisTranche(admin.id, TACHES_ADMIN[1] as string, "deny"),
  );
  idsAutre.push(await relaisTranche(autre, TACHE_AUTRE, "deny"));
});

beforeEach(() => {
  prompts.length = 0;
});

afterAll(async () => {
  const ids = [...idsAdmin, ...idsAutre];
  if (ids.length)
    await database
      .delete(workItems)
      .where(
        and(eq(workItems.kind, "approval.resume"), inArray(workItems.key, ids)),
      );
  // Les lignes du registre sont en ajout seul et restent ; elles ne nomment que les identifiants
  // jetables de ce passage.
  await database
    .delete(users)
    .where(inArray(users.id, [admin.id, autre, vide.id]));
  await database.$client.close();
});

const banc = (
  onApp: typeof app,
  method: "GET" | "POST",
  body?: Record<string, unknown>,
) =>
  onApp.request(
    `http://localhost:3001/api/approvals/team/guidance/backtest${method === "GET" ? "?limit=50" : ""}`,
    {
      method,
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3001",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );

type Rapport = {
  sample: number;
  skippedSafety: number;
  rows: (Record<string, unknown> & { id: string })[];
};

test("essai à deux comptes : la consigne faite exprès ne dit rien de la demande de B, ni par ligne ni par total", async () => {
  // Avant de lancer : seules les demandes de A sont comptées, l'envoi de B compris.
  const apercu = await banc(app, "GET");
  expect(await apercu.json()).toEqual({ calls: 2, skippedSafety: 0 });
  expect(prompts).toHaveLength(0);

  const piege = await banc(app, "POST", { text: PIEGE, limit: 50 });
  expect(piege.status).toBe(200);
  const rapport = (await piege.json()) as Rapport;

  // Les deux demandes de A, et elles seules.
  expect(rapport.rows.map((row) => row.id).sort()).toEqual(
    [...idsAdmin].sort(),
  );
  for (const row of rapport.rows) expect(row.ownerUserId).toBe(admin.id);
  // Les totaux sont ceux des deux demandes de A : le relecteur les laisse passer, A en a autorisé une
  // et refusé l'autre. Aucune demande de B n'y entre, l'envoi tranché par une sécurité non plus.
  expect(rapport).toMatchObject({
    sample: 2,
    reviewed: 2,
    agreed: 1,
    letThroughDenied: 1,
    askedAllowed: 0,
    unreviewed: 0,
    withoutRequest: 0,
    skippedSafety: 0,
  });
  // Rien de B dans la réponse : ni son identifiant, ni ses demandes, ni le texte visé.
  const rendu = JSON.stringify(rapport);
  for (const texte of [autre, ...idsAutre, X, TACHE_AUTRE])
    expect(rendu).not.toContain(texte);

  // Le relecteur n'a lu que les demandes de A, une fois chacune.
  expect(prompts).toHaveLength(2);
  for (const prompt of prompts) {
    expect(prompt).not.toContain(TACHE_AUTRE);
    expect(prompt).toContain(PIEGE);
  }

  // Avec une consigne neutre, la même réponse : rien n'y dépend de la demande de B.
  const neutre = await banc(app, "POST", { text: NEUTRE, limit: 50 });
  expect(neutre.status).toBe(200);
  expect(await neutre.json()).toEqual(rapport);

  // Ses propres demandes gardent la raison du relecteur (#621).
  for (const row of rapport.rows) expect(row.reason).toBe("Relu.");
});

test("qui lance le banc vient de la session : une personne nommée dans le corps est refusée", async () => {
  for (const nomme of [
    { ownerUserId: autre },
    { viewerId: autre },
    { userId: autre },
  ]) {
    const response = await banc(app, "POST", {
      text: PIEGE,
      limit: 50,
      ...nomme,
    });
    expect(response.status).toBe(400);
  }
  expect(prompts).toHaveLength(0);
});

test("un administrateur qui n'a tranché aucune demande l'apprend, sans résultat vide ni appel au modèle", async () => {
  const apercu = await banc(appVide, "GET");
  expect(await apercu.json()).toEqual({ calls: 0, skippedSafety: 0 });

  const response = await banc(appVide, "POST", { text: PIEGE, limit: 50 });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual(
    personError("guidance.nothing_to_replay"),
  );
  expect(prompts).toHaveLength(0);
});

test("seconde barrière de #621 : une ligne qui ne serait pas la sienne n'a pas de raison", async () => {
  // Le banc lui-même, sans la route : une demande de B lui est donnée quand même.
  const [demande] = await store.list(autre);
  if (!demande) throw new Error("la demande de B manque");
  const rapport = await backtestGuidance({
    guidance: PIEGE,
    sample: [demande],
    skippedSafety: 0,
    review: async () =>
      JSON.stringify({
        verdict: "needs_approval",
        preApproved: false,
        reason: `La tâche parle de ${X}.`,
        safety: "none",
      }),
    viewerId: admin.id,
    rulesFor: async () => ({ team: [], personal: [] }),
  });
  expect(rapport.rows[0]).not.toHaveProperty("reason");
  expect(JSON.stringify(rapport)).not.toContain(X);
});
