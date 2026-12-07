// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#620) : la raison libre du relecteur automatique sur une action relue (ici, un brouillon
 * de courriel et une page, par une application connectée) n'arrive plus au registre.
 *
 * La ligne d'un appel d'application ne garde aucun argument : la raison du relecteur, qui peut citer
 * le corps du courriel, son objet ou son destinataire, en était la seule copie au registre, lu par
 * les administrateurs, l'export CSV et l'API. L'envoi d'un courriel demande à chaque fois sans
 * relecteur, tant que l'administrateur n'ouvre pas la catégorie « Envoi » ; ouverte, il passe par le
 * relecteur comme le brouillon, et sa ligne suit la même règle. Ce que ces tests tiennent :
 *
 * - à l'écriture, par la vraie porte et le vrai magasin des validations, la relecture automatique
 *   activée par la personne : la ligne `approval.evaluated` ne garde que la décision et ses champs
 *   codés, qu'il demande, laisse passer ou ne réponde pas. La carte de la personne garde la raison
 *   entière. Une action que personne n'a relue garde sa raison, une phrase de la porte ;
 * - à la lecture, par la vraie route `GET /api/admin/audit-events`, en JSON et en CSV : une ligne
 *   écrite avant, qui garde la raison, est rendue sans elle, et reste intacte en base ;
 * - le texte du courriel ne se retrouve nulle part, ni en base ni à l'export.
 *
 * Rien n'est nettoyé : le registre refuse qu'on y efface. Chaque passage prend ses identifiants, et
 * chaque lecture est restreinte au collègue IA de ce passage.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import {
  RAISON_ACTION_NON_GARDEE,
  RAISON_NON_GARDEE,
} from "../src/approvals/raison-au-registre";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import {
  type AuditEvent,
  type AuditEventInput,
  createAuditReader,
  createAuditStore,
  recordAuditEvent,
} from "../src/audit";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createApprovalStore(database);
const reader = createAuditReader(database);

const passage = randomUUID().slice(0, 8);
/** La personne, relecture automatique activée ; l'autre, sans elle. */
const PERSONNE = `personne-620-${passage}`;
const SANS_RELECTURE = `sans-relecture-620-${passage}`;
/** Le collègue IA qui envoie : toutes les lectures sont restreintes à lui. */
const BOT = `assistant-620-${passage}`;

/** Le courriel : chaque texte distinct, pour savoir d'où vient celui qu'on retrouverait. */
const DESTINATAIRE = `dossier-${passage}@example.test`;
const OBJET = `Objet confidentiel ${randomUUID()}`;
const CORPS = `Le corps du courriel, confidentiel ${randomUUID()}`;
const CITE = `Il envoie à ${DESTINATAIRE} « ${OBJET} » : « ${CORPS} ».`;
const CORPS_ANCIEN = `Le corps d'un courriel d'avant #620 ${randomUUID()}`;
const CITE_ANCIEN = `Il envoie « ${CORPS_ANCIEN} ».`;

const TITRE_PAGE = `Compte rendu ${randomUUID()}`;
const TEXTE_PAGE = `Le texte de la page, confidentiel ${randomUUID()}`;
const CITE_PAGE = `Il écrit « ${TITRE_PAGE} » : « ${TEXTE_PAGE} ».`;
const TEXTES = [DESTINATAIRE, OBJET, CORPS, TITRE_PAGE, TEXTE_PAGE];

/** Une action d'application connectée, telle que `plugins/plugin-store/calls.ts` la présente. */
type Action = {
  toolRef: string;
  scope: string;
  toolName: string;
  args: Record<string, unknown>;
};
/**
 * Un brouillon de courriel : le relecteur le lit par défaut. L'envoi lui-même demande à chaque fois
 * (la catégorie « Envoi »), sans relecteur, tant que l'administrateur ne l'ouvre pas : alors le
 * relecteur le lit aussi, et sa ligne suit la même règle.
 */
const COURRIEL: Action = {
  toolRef: "gmail/GMAIL_CREATE_EMAIL_DRAFT",
  scope: "gmail",
  toolName: "GMAIL_CREATE_EMAIL_DRAFT",
  args: { recipient_email: DESTINATAIRE, subject: OBJET, body: CORPS },
};
/** Une page écrite dans Notion. */
const PAGE: Action = {
  toolRef: "notion/NOTION_CREATE_PAGE",
  scope: "notion",
  toolName: "NOTION_CREATE_PAGE",
  args: { title: TITRE_PAGE, content: TEXTE_PAGE },
};
const TOOL = COURRIEL.toolRef;

/** Ce que répond le relecteur pour le prochain appel : un verdict, ou une erreur qui cite le courriel. */
let relecteur: () => Promise<string> = async () => "";
const service = createApprovalService(store, undefined, undefined, {
  review: () => relecteur(),
});

const verdict =
  (value: "needs_approval" | "proceed", reason = CITE) =>
  async (): Promise<string> =>
    JSON.stringify({
      verdict: value,
      preApproved: false,
      reason,
      safety: "none",
    });

/** Une action devant la porte, dans un run. Rend le run, pour retrouver sa ligne. */
async function agir(personne: string, action: Action = COURRIEL) {
  const runId = randomUUID();
  const toolCallId = randomUUID();
  const continuation: ApprovalContinuation = {
    runId,
    threadId: `fil-620-${randomUUID()}`,
    toolCallId,
    toolName: action.toolRef,
    args: action.args,
    messages: [
      {
        id: "u1",
        role: "user",
        content: `Prépare ceci : ${JSON.stringify(action.args)}`,
      },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: action.toolRef,
              arguments: JSON.stringify(action.args),
            },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
    initiator: { kind: "person" },
  };
  const candidate: ApprovalCandidate = {
    actorId: personne,
    botId: BOT,
    toolRef: action.toolRef,
    effect: "write",
    scope: action.scope,
    args: action.args,
    target: {
      serverId: action.scope,
      toolName: action.toolName,
      url: `https://apps.example.test/${action.scope}`,
      effect: "write",
    },
  };
  await withApprovalContext(continuation, () =>
    service.gate({ ...candidate, continuation }),
  ).catch((error: unknown) => error);
  return { runId };
}

/** La ligne `approval.evaluated` de ce run, telle que la base la garde. */
async function enBase(runId: string) {
  const rows = await database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "approval.evaluated"),
        eq(sql`${auditEvents.payload} ->> 'bot'`, BOT),
      ),
    );
  const found = rows
    .map((row) => row.payload as Record<string, unknown>)
    .filter(
      (payload) =>
        (payload.call as { runId?: unknown } | undefined)?.runId === runId,
    );
  expect(found).toHaveLength(1);
  return found[0] as Record<string, unknown>;
}

/** Ce que lit l'administrateur : la route, en JSON, puis en CSV. */
function route() {
  return createApp(
    loadConfig(testEnvironment()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: { id: "admin", email: "admin@openbot.test" },
        }),
      },
    } as never,
    { rolesForUser: async () => ["admin"] } as never,
    reader,
  );
}

async function enJson(): Promise<AuditEvent[]> {
  const reponse = await route().request(
    `http://localhost:3001/api/admin/audit-events?bot=${BOT}&limit=100`,
  );
  expect(reponse.status).toBe(200);
  return ((await reponse.json()) as { events: AuditEvent[] }).events;
}

async function enCsv(): Promise<string> {
  const reponse = await route().request(
    `http://localhost:3001/api/admin/audit-events?format=csv&bot=${BOT}`,
  );
  expect(reponse.status).toBe(200);
  return reponse.text();
}

/** La décision lue pour l'appel de ce run. */
function lue(events: AuditEvent[], runId: string) {
  const found = events.find(
    (event) =>
      event.eventType === "approval.evaluated" &&
      (event.payload.call as { runId?: unknown } | undefined)?.runId === runId,
  );
  if (!found) throw new Error(`aucune décision pour le run ${runId}`);
  return found.payload;
}

/** Rien du courriel, nulle part dans ce texte. */
function sansCourriel(texte: string) {
  for (const morceau of TEXTES) expect(texte).not.toContain(morceau);
}

const anciens = {
  relue: randomUUID(),
  nonRelue: randomUUID(),
  rebatie: randomUUID(),
};

beforeAll(async () => {
  await database.insert(users).values([
    { id: PERSONNE, email: `${PERSONNE}@example.test` },
    { id: SANS_RELECTURE, email: `${SANS_RELECTURE}@example.test` },
  ]);
  // La relecture automatique, activée par la personne ; l'autre demande avant chaque changement.
  await store.policy?.setPreferences(PERSONNE, { autoReview: true });
  await store.policy?.setPreferences(SANS_RELECTURE, { enabled: true });

  // Des lignes écrites avant #620, telles que la porte les écrivait.
  const ligne = (
    runId: string,
    outcome: Record<string, unknown>,
  ): AuditEventInput => ({
    eventType: "approval.evaluated",
    targetType: "approval",
    targetId: TOOL,
    actorUserId: PERSONNE,
    payload: {
      decidedBy: "policy",
      bot: BOT,
      tool: TOOL,
      effect: "write",
      scope: "gmail",
      outcome,
      call: { runId, toolCallId: `appel-${runId}` },
    },
  });
  for (const entree of [
    // Relue : la phrase du relecteur, qui cite le courriel.
    ligne(anciens.relue, {
      behaviour: "ask",
      source: "auto_review",
      reason: CITE_ANCIEN,
      review: {
        verdict: "needs_approval",
        preApproved: false,
        reason: CITE_ANCIEN,
        safety: "none",
      },
    }),
    // Que personne n'a relue : une phrase de la porte, rien à retirer.
    ligne(anciens.nonRelue, {
      behaviour: "ask",
      source: "default",
      reason: "You asked to review changes before they happen.",
      reasonId: "review_changes",
    }),
    // Déjà sans phrase : rien à retirer non plus.
    ligne(anciens.rebatie, {
      behaviour: "ask",
      source: "auto_review",
      reason: RAISON_ACTION_NON_GARDEE,
      review: {
        verdict: "needs_approval",
        preApproved: false,
        reason: RAISON_ACTION_NON_GARDEE,
        safety: "none",
      },
    }),
  ])
    await recordAuditEvent(createAuditStore(database), entree);
});

afterAll(async () => {
  await database.$client.close();
});

describe("la raison du relecteur sur une action relue, à l'écriture (#620)", () => {
  test("le relecteur demande, et sa raison cite le corps d'un courriel : la ligne n'en garde rien, ni en base ni à l'export ; la carte la garde", async () => {
    relecteur = verdict("needs_approval");
    const { runId } = await agir(PERSONNE);

    const ecrite = await enBase(runId);
    expect(ecrite.outcome).toEqual({
      behaviour: "ask",
      source: "auto_review",
      reason: RAISON_ACTION_NON_GARDEE,
      review: {
        verdict: "needs_approval",
        preApproved: false,
        reason: RAISON_ACTION_NON_GARDEE,
        safety: "none",
      },
    });
    sansCourriel(JSON.stringify(ecrite));
    sansCourriel(JSON.stringify(lue(await enJson(), runId)));
    sansCourriel(await enCsv());

    // La carte de la personne, qui a demandé l'envoi, garde la raison entière.
    const demandes = await store.list(PERSONNE);
    const carte = demandes.find((demande) => demande.action.runId === runId);
    expect(carte?.action.policy?.reason).toBe(CITE);
  });

  test("une page écrite dans Notion : la ligne ne garde rien de sa raison", async () => {
    relecteur = verdict("needs_approval", CITE_PAGE);
    const { runId } = await agir(PERSONNE, PAGE);

    const ecrite = await enBase(runId);
    expect(ecrite.tool).toBe(PAGE.toolRef);
    expect(ecrite.outcome).toMatchObject({
      reason: RAISON_ACTION_NON_GARDEE,
      review: { reason: RAISON_ACTION_NON_GARDEE },
    });
    sansCourriel(JSON.stringify(ecrite));
    sansCourriel(await enCsv());
  });

  test("le relecteur y voit un paiement : la catégorie et la raison fixe codée restent, sans sa phrase", async () => {
    relecteur = async () =>
      JSON.stringify({
        verdict: "needs_approval",
        preApproved: false,
        reason: CITE,
        safety: "payments",
      });
    const { runId } = await agir(PERSONNE);

    const ecrite = await enBase(runId);
    expect(ecrite.outcome).toEqual({
      behaviour: "ask",
      source: "safety",
      reason: RAISON_ACTION_NON_GARDEE,
      reasonId: "kind_asks_every_time",
      kind: "payments",
      closed: true,
      review: {
        verdict: "needs_approval",
        preApproved: false,
        reason: RAISON_ACTION_NON_GARDEE,
        safety: "payments",
      },
    });
    sansCourriel(JSON.stringify(ecrite));
  });

  test("le relecteur laisse passer : la ligne ne garde pas sa phrase", async () => {
    relecteur = verdict("proceed");
    const { runId } = await agir(PERSONNE);

    const ecrite = await enBase(runId);
    expect(ecrite.outcome).toEqual({
      behaviour: "allow",
      source: "auto_review",
      reason: RAISON_ACTION_NON_GARDEE,
      review: {
        verdict: "proceed",
        preApproved: false,
        reason: RAISON_ACTION_NON_GARDEE,
        safety: "none",
      },
    });
    sansCourriel(JSON.stringify(ecrite));
  });

  test("le relecteur ne répond pas, et l'erreur levée cite le courriel : la ligne n'en garde rien", async () => {
    relecteur = async () => {
      throw new Error(`Refusé : ${CORPS}`);
    };
    const { runId } = await agir(PERSONNE);

    const ecrite = await enBase(runId);
    expect(ecrite.outcome).toMatchObject({
      reason: RAISON_ACTION_NON_GARDEE,
      review: { reason: RAISON_ACTION_NON_GARDEE, failedClosed: true },
    });
    sansCourriel(JSON.stringify(ecrite));
  });

  test("une action que personne n'a relue garde sa raison, une phrase de la porte", async () => {
    relecteur = async () => {
      throw new Error("le relecteur n'aurait pas dû être appelé");
    };
    const { runId } = await agir(SANS_RELECTURE);

    expect((await enBase(runId)).outcome).toEqual({
      behaviour: "ask",
      source: "default",
      reason: "You asked to review changes before they happen.",
      reasonId: "review_changes",
    });
  });
});

describe("la raison du relecteur sur une action, écrite avant #620, à la lecture", () => {
  test("par l'API et par l'export CSV : sans la phrase du relecteur, et la ligne dit ce qu'elle a perdu", async () => {
    const events = await enJson();
    expect(lue(events, anciens.relue)).toEqual({
      decidedBy: "policy",
      bot: BOT,
      tool: TOOL,
      effect: "write",
      scope: "gmail",
      outcome: {
        behaviour: "ask",
        source: "auto_review",
        reason: RAISON_ACTION_NON_GARDEE,
        review: {
          verdict: "needs_approval",
          preApproved: false,
          reason: RAISON_ACTION_NON_GARDEE,
          safety: "none",
        },
      },
      call: { runId: anciens.relue, toolCallId: `appel-${anciens.relue}` },
      withheld: ["outcome.reason", "outcome.review.reason"],
    });
    expect(JSON.stringify(events)).not.toContain(CORPS_ANCIEN);
    expect(await enCsv()).not.toContain(CORPS_ANCIEN);
  });

  test("restent telles quelles : une action que personne n'a relue, une ligne déjà sans phrase", async () => {
    const events = await enJson();
    expect(lue(events, anciens.nonRelue).outcome).toEqual({
      behaviour: "ask",
      source: "default",
      reason: "You asked to review changes before they happen.",
      reasonId: "review_changes",
    });
    for (const runId of [anciens.nonRelue, anciens.rebatie])
      expect(lue(events, runId)).not.toHaveProperty("withheld");
    // La phrase d'un relais n'est pas celle d'une autre action.
    expect(JSON.stringify(events)).not.toContain(RAISON_NON_GARDEE);
  });

  test("en base, rien n'est réécrit : la ligne ancienne garde sa raison", async () => {
    const ancienne = await enBase(anciens.relue);
    expect(ancienne.outcome).toMatchObject({
      reason: CITE_ANCIEN,
      review: { reason: CITE_ANCIEN },
    });
    expect(ancienne).not.toHaveProperty("withheld");
  });
});
