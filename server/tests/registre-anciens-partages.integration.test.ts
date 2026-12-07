// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#587) : à l'export CSV et par l'API, le registre ne rend plus le texte d'un partage
 * privé écrit avant #560, sans rien réécrire ni effacer en base.
 *
 * Des lignes à l'ancienne, telles que le bureau des relais, un groupe et l'outil des questions les
 * écrivaient avant #560 (la tâche, la réponse relayée, la question, son pourquoi, ce que la route a
 * levé), sont inscrites par le vrai registre, puis lues par la vraie route
 * `GET /api/admin/audit-events`, en JSON et en CSV, sur le vrai lecteur. Ce que ces tests tiennent :
 *
 * - un relais vers le collègue IA d'une autre personne ne rend aucun texte de tâche, ni en JSON ni
 *   en CSV ; de même vers un collègue IA public de la même personne, ou dont le profil manque ;
 * - un relais entre collègues IA de la même personne, le second privé, garde sa tâche ;
 * - un relais de groupe et une question gardent leur texte seulement avec la marque de #560
 *   (`ownerOnly`), que leurs lignes portent désormais ; sans elle, il est retiré ;
 * - une ligne qui ne porte aucun texte (`characters`, depuis #560) passe telle quelle ;
 * - la décision de la porte sur un relais (`approval.evaluated` de `bot/message_bot`), écrite avant
 *   #586, perd la raison libre du relecteur et tout ce que la porte a bâti sur les arguments : elle
 *   se lit comme la porte l'écrit depuis (`outcomeAuRegistre`). Restent telles quelles : une ligne
 *   déjà rebâtie, une ligne qui porte la marque `ownerOnly`, un refus de la personne (phrase fixe),
 *   la décision sur une autre action que personne n'a relue (une action relue suit #620) ;
 * - en base, chaque ligne garde tout son texte : rien n'est réécrit.
 *
 * Rien n'est nettoyé : le registre refuse qu'on y efface (déclencheur de rétention). Chaque passage
 * prend ses propres identifiants, et chaque lecture est restreinte au collègue IA de ce passage.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import { eq, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { RAISON_NON_GARDEE } from "../src/approvals/raison-au-registre";
import {
  type AuditEvent,
  type AuditEventInput,
  createAuditReader,
  createAuditStore,
  recordAuditEvent,
} from "../src/audit";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { agentProfiles, agents, auditEvents } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createAuditStore(database);
const reader = createAuditReader(database);

const run = randomUUID().slice(0, 8);
const PERSONNE = `personne-587-${run}`;
const AUTRE = `autre-587-${run}`;
/** Le collègue IA qui écrit chaque ligne : toutes les lectures sont restreintes à lui. */
const ASSISTANT = `assistant-587-${run}`;
const MEME = `meme-587-${run}`;
const AUTRUI = `autrui-587-${run}`;
const PUBLIC = `public-587-${run}`;
const SANS_PROFIL = `sans-profil-587-${run}`;
const GROUPE = `groupe-587-${run}`;

/** Chaque texte confié, distinct, pour savoir d'où vient celui qu'on retrouverait. */
const texte = (de: string) => `${de} : la note confidentielle ${randomUUID()}`;
const TACHE_AUTRUI = texte("tâche vers autrui");
const TACHE_MEME = texte("tâche vers la même personne");
const TACHE_PUBLIC = texte("tâche vers un public");
const TACHE_SANS_PROFIL = texte("tâche vers un profil absent");
const REPONSE_GROUPE = texte("réponse relayée dans un groupe");
const REPONSE_GROUPE_SEUL = texte("réponse relayée, seul dans le groupe");
const QUESTION = texte("question");
const POURQUOI = texte("pourquoi");
const QUESTION_TOMBEE = texte("question tombée");
const ERREUR = texte("erreur levée par la route");
const QUESTION_SEUL = texte("question à la seule personne");
const RAISON_RELECTEUR = texte("raison du relecteur qui cite la tâche");
const SITE = texte("site nommé après un contenu tiers");
const RAISON_MEME = texte("raison gardée pour la même personne");
const RAISON_AUTRE_ACTION = texte("raison d'une règle sur une autre action");
/** La décision d'une règle d'équipe sur une autre action, que personne n'a relue. */
const AUTRE_ACTION = {
  behaviour: "ask",
  source: "team_rule",
  reason: RAISON_AUTRE_ACTION,
  ruleId: "regle-1",
};

/** La décision de la porte sur un relais (`approval.evaluated`), pour l'appel de ce run. */
function decision(
  run: string,
  outcome: Record<string, unknown>,
  more: Record<string, unknown> = {},
): AuditEventInput {
  return {
    eventType: "approval.evaluated",
    targetType: "approval",
    targetId: "bot/message_bot",
    actorUserId: PERSONNE,
    payload: {
      decidedBy: "policy",
      bot: ASSISTANT,
      tool: "bot/message_bot",
      effect: "delegate",
      scope: "Research",
      outcome,
      call: { runId: run, toolCallId: `appel-${run}` },
      ...more,
    },
  };
}

/** Le verdict d'un relecteur qui demande, avec sa phrase. */
const demande = (reason: string) => ({
  behaviour: "ask",
  source: "auto_review",
  reason,
  review: {
    verdict: "needs_approval",
    preApproved: false,
    reason,
    safety: "none",
  },
});

/** Une ligne de relais du bureau, telle qu'avant #560 : la tâche, quel que soit le destinataire. */
function relaisAncien(
  to: string,
  run: string,
  task: string,
  more: Record<string, unknown> = {},
): AuditEventInput {
  return {
    eventType: "agent.handoff_offered",
    targetType: "agent",
    targetId: to,
    actorUserId: PERSONNE,
    payload: {
      bot: ASSISTANT,
      from: ASSISTANT,
      to,
      run,
      depth: 1,
      task,
      ...more,
    },
  };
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
    `http://localhost:3001/api/admin/audit-events?bot=${ASSISTANT}&limit=100`,
  );
  expect(reponse.status).toBe(200);
  return ((await reponse.json()) as { events: AuditEvent[] }).events;
}

async function enCsv(): Promise<string> {
  const reponse = await route().request(
    `http://localhost:3001/api/admin/audit-events?format=csv&bot=${ASSISTANT}`,
  );
  expect(reponse.status).toBe(200);
  return reponse.text();
}

/** La ligne lue dont la charge porte cette valeur à cette clé. */
function ligne(events: AuditEvent[], key: string, value: unknown) {
  const found = events.find((event) => event.payload[key] === value);
  if (!found) throw new Error(`aucune ligne avec ${key} = ${String(value)}`);
  return found;
}

/** La décision de la porte lue pour l'appel de ce run. */
function decisionLue(events: AuditEvent[], run: string) {
  const found = events.find(
    (event) =>
      event.eventType === "approval.evaluated" &&
      (event.payload.call as { runId?: unknown } | undefined)?.runId === run,
  );
  if (!found) throw new Error(`aucune décision pour le run ${run}`);
  return found;
}

const runs = {
  autrui: randomUUID(),
  meme: randomUUID(),
  public: randomUUID(),
  sansProfil: randomUUID(),
  groupe: randomUUID(),
  groupeSeul: randomUUID(),
  question: randomUUID(),
  questionTombee: randomUUID(),
  questionSeul: randomUUID(),
  questionLueParDautres: randomUUID(),
  relaisNouveau: randomUUID(),
  porteAncienne: randomUUID(),
  porteSite: randomUUID(),
  porteRebatie: randomUUID(),
  porteMarquee: randomUUID(),
  porteRefus: randomUUID(),
  porteAutreAction: randomUUID(),
};

beforeAll(async () => {
  await database.insert(users).values([
    { id: PERSONNE, email: `${PERSONNE}@example.test` },
    { id: AUTRE, email: `${AUTRE}@example.test` },
  ]);
  await database.insert(agents).values(
    [ASSISTANT, MEME, AUTRUI, PUBLIC].map((id) => ({
      id,
      name: id,
      type: "built_in" as const,
      configuration: {},
    })),
  );
  await database.insert(agentProfiles).values(
    (
      [
        [ASSISTANT, PERSONNE, "private"],
        [MEME, PERSONNE, "private"],
        [AUTRUI, AUTRE, "private"],
        [PUBLIC, PERSONNE, "public"],
      ] as const
    ).map(([agentId, ownerUserId, visibility]) => ({
      agentId,
      ownerUserId,
      title: "Test",
      roleDescription: "Test",
      avatarSeed: agentId,
      visibility,
    })),
  );

  const lignes: AuditEventInput[] = [
    // Les relais du bureau, à l'ancienne.
    relaisAncien(AUTRUI, runs.autrui, TACHE_AUTRUI),
    relaisAncien(MEME, runs.meme, TACHE_MEME),
    relaisAncien(PUBLIC, runs.public, TACHE_PUBLIC),
    relaisAncien(SANS_PROFIL, runs.sansProfil, TACHE_SANS_PROFIL),
    // Un relais de groupe à l'ancienne, vers un collègue IA de la même personne : sans la marque.
    relaisAncien(MEME, runs.groupe, REPONSE_GROUPE, { group: GROUPE }),
    // Le même, écrit depuis : la personne seule dans le groupe, et la marque.
    relaisAncien(MEME, runs.groupeSeul, REPONSE_GROUPE_SEUL, {
      group: GROUPE,
      ownerOnly: true,
    }),
    // Une question à l'ancienne, posée, puis une autre tombée avec l'erreur de la route.
    {
      eventType: "agent.escalated",
      targetType: "agent",
      targetId: ASSISTANT,
      actorUserId: PERSONNE,
      payload: {
        bot: ASSISTANT,
        run: runs.question,
        question: QUESTION,
        why: POURQUOI,
        reached: "the group",
      },
    },
    {
      eventType: "agent.escalation_failed",
      targetType: "agent",
      targetId: ASSISTANT,
      actorUserId: PERSONNE,
      payload: {
        bot: ASSISTANT,
        run: runs.questionTombee,
        question: QUESTION_TOMBEE,
        reason: "That was not put to anybody.",
        failure: ERREUR,
      },
    },
    // Une question écrite depuis, à la seule personne : la marque.
    {
      eventType: "agent.escalated",
      targetType: "agent",
      targetId: ASSISTANT,
      actorUserId: PERSONNE,
      payload: {
        bot: ASSISTANT,
        run: runs.questionSeul,
        question: QUESTION_SEUL,
        reached: "the person in this conversation",
        ownerOnly: true,
      },
    },
    // Des lignes de #560 vers d'autres personnes : aucun texte, rien à retirer.
    {
      eventType: "agent.escalated",
      targetType: "agent",
      targetId: ASSISTANT,
      actorUserId: PERSONNE,
      payload: {
        bot: ASSISTANT,
        run: runs.questionLueParDautres,
        reached: "the group",
        characters: 120,
      },
    },
    {
      eventType: "agent.handoff_offered",
      targetType: "agent",
      targetId: AUTRUI,
      actorUserId: PERSONNE,
      payload: {
        bot: ASSISTANT,
        from: ASSISTANT,
        to: AUTRUI,
        run: runs.relaisNouveau,
        depth: 1,
        characters: 80,
      },
    },
    // La décision de la porte sur un relais, avant #586 : la phrase du relecteur, qui cite la tâche.
    decision(runs.porteAncienne, demande(RAISON_RELECTEUR)),
    // Avant #586 aussi : une raison fixe, mais le site qu'elle nomme vient de la tâche.
    decision(runs.porteSite, {
      behaviour: "ask",
      source: "safety",
      reason: `Asks every time for payments. ${SITE}`,
      reasonId: "kind_asks_every_time",
      reasonMore: SITE,
      kind: "payments",
      closed: true,
    }),
    // Depuis #586 : vers une autre personne, déjà rebâtie ; vers la même, gardée et marquée.
    decision(runs.porteRebatie, demande(RAISON_NON_GARDEE)),
    decision(runs.porteMarquee, demande(RAISON_MEME), { ownerOnly: true }),
    // Un relais que la personne avait déjà refusé : la phrase fixe de la porte.
    decision(runs.porteRefus, {
      behaviour: "deny",
      source: "person_declined",
      reason: DECLINED_BY_PERSON,
    }),
    // La décision sur une autre action, que personne n'a relue : la règle d'un relais n'y touche pas
    // (une autre action relue suit #620, `registre-raison-relecteur-actions.integration.test.ts`).
    {
      ...decision(runs.porteAutreAction, {}),
      targetId: "mcp/courriel/envoyer",
      payload: {
        ...decision(runs.porteAutreAction, {}).payload,
        tool: "mcp/courriel/envoyer",
        effect: "write",
        scope: "courriel",
        outcome: AUTRE_ACTION,
      },
    },
  ];
  for (const entree of lignes) await recordAuditEvent(store, entree);
});

afterAll(async () => {
  await database.$client.close();
});

/** Tous les textes que l'administrateur ne doit plus lire. */
const RETIRES = [
  TACHE_AUTRUI,
  TACHE_PUBLIC,
  TACHE_SANS_PROFIL,
  REPONSE_GROUPE,
  QUESTION,
  POURQUOI,
  QUESTION_TOMBEE,
  ERREUR,
  RAISON_RELECTEUR,
  SITE,
];

describe("les textes des partages privés écrits avant #560, à la lecture (#587)", () => {
  test("par l'API : un relais vers une autre personne ne rend aucun texte de tâche, et la ligne dit ce qu'elle a perdu", async () => {
    const events = await enJson();
    expect(ligne(events, "run", runs.autrui).payload).toEqual({
      bot: ASSISTANT,
      from: ASSISTANT,
      to: AUTRUI,
      run: runs.autrui,
      depth: 1,
      withheld: ["task"],
    });
    const lu = JSON.stringify(events);
    for (const retire of RETIRES) expect(lu).not.toContain(retire);
  });

  test("par l'export CSV : aucun de ces textes non plus", async () => {
    const csv = await enCsv();
    // Toutes les lignes du passage sont là : le masquage n'en retire aucune.
    expect(csv.trim().split("\n")).toHaveLength(18);
    for (const retire of RETIRES) expect(csv).not.toContain(retire);
    expect(csv).toContain("withheld");
  });

  test("un relais entre collègues IA de la même personne, le second privé, garde sa tâche", async () => {
    const events = await enJson();
    expect(ligne(events, "run", runs.meme).payload).toEqual({
      bot: ASSISTANT,
      from: ASSISTANT,
      to: MEME,
      run: runs.meme,
      depth: 1,
      task: TACHE_MEME,
    });
    expect(await enCsv()).toContain(TACHE_MEME);
  });

  test("dans le doute, la tâche est retirée : un collègue IA public de la même personne, un profil absent", async () => {
    const events = await enJson();
    for (const [run, to] of [
      [runs.public, PUBLIC],
      [runs.sansProfil, SANS_PROFIL],
    ] as const)
      expect(ligne(events, "run", run).payload).toEqual({
        bot: ASSISTANT,
        from: ASSISTANT,
        to,
        run,
        depth: 1,
        withheld: ["task"],
      });
  });

  test("un relais de groupe : la réponse relayée retirée sans la marque de #560, gardée avec elle", async () => {
    const events = await enJson();
    expect(ligne(events, "run", runs.groupe).payload).toEqual({
      bot: ASSISTANT,
      from: ASSISTANT,
      to: MEME,
      run: runs.groupe,
      depth: 1,
      group: GROUPE,
      withheld: ["task"],
    });
    expect(ligne(events, "run", runs.groupeSeul).payload).toEqual({
      bot: ASSISTANT,
      from: ASSISTANT,
      to: MEME,
      run: runs.groupeSeul,
      depth: 1,
      task: REPONSE_GROUPE_SEUL,
      group: GROUPE,
      ownerOnly: true,
    });
  });

  test("une question : la question, son pourquoi, qui a été joint et l'erreur levée retirés sans la marque ; le motif reste", async () => {
    const events = await enJson();
    expect(ligne(events, "run", runs.question).payload).toEqual({
      bot: ASSISTANT,
      run: runs.question,
      withheld: ["question", "why", "reached"],
    });
    expect(ligne(events, "run", runs.questionTombee).payload).toEqual({
      bot: ASSISTANT,
      run: runs.questionTombee,
      reason: "That was not put to anybody.",
      withheld: ["question", "failure"],
    });
    expect(ligne(events, "run", runs.questionSeul).payload).toEqual({
      bot: ASSISTANT,
      run: runs.questionSeul,
      question: QUESTION_SEUL,
      reached: "the person in this conversation",
      ownerOnly: true,
    });
  });

  test("une ligne de #560 sans texte passe telle quelle", async () => {
    const events = await enJson();
    expect(ligne(events, "run", runs.questionLueParDautres).payload).toEqual({
      bot: ASSISTANT,
      run: runs.questionLueParDautres,
      reached: "the group",
      characters: 120,
    });
    expect(ligne(events, "run", runs.relaisNouveau).payload).toEqual({
      bot: ASSISTANT,
      from: ASSISTANT,
      to: AUTRUI,
      run: runs.relaisNouveau,
      depth: 1,
      characters: 80,
    });
  });

  test("la décision de la porte sur un relais, avant #586 : sans la phrase du relecteur, comme la porte l'écrit depuis", async () => {
    const events = await enJson();
    expect(decisionLue(events, runs.porteAncienne).payload).toEqual({
      decidedBy: "policy",
      bot: ASSISTANT,
      tool: "bot/message_bot",
      effect: "delegate",
      scope: "Research",
      outcome: demande(RAISON_NON_GARDEE),
      call: {
        runId: runs.porteAncienne,
        toolCallId: `appel-${runs.porteAncienne}`,
      },
      withheld: ["outcome.reason", "outcome.review.reason"],
    });
    expect(await enCsv()).not.toContain(RAISON_RELECTEUR);
  });

  test("avant #586, une raison fixe bâtie sur la tâche perd aussi le site qu'elle nomme ; ses champs codés restent", async () => {
    const events = await enJson();
    const lue = decisionLue(events, runs.porteSite).payload;
    expect(lue.outcome).toEqual({
      behaviour: "ask",
      source: "safety",
      reason: RAISON_NON_GARDEE,
      reasonId: "kind_asks_every_time",
      kind: "payments",
      closed: true,
    });
    expect(lue.withheld).toEqual(["outcome.reason", "outcome.reasonMore"]);
  });

  test("restent telles quelles : la ligne déjà rebâtie, la ligne marquée, le refus de la personne, une autre action", async () => {
    const events = await enJson();
    expect(decisionLue(events, runs.porteRebatie).payload.outcome).toEqual(
      demande(RAISON_NON_GARDEE),
    );
    expect(decisionLue(events, runs.porteMarquee).payload).toMatchObject({
      outcome: demande(RAISON_MEME),
      ownerOnly: true,
    });
    expect(decisionLue(events, runs.porteRefus).payload.outcome).toEqual({
      behaviour: "deny",
      source: "person_declined",
      reason: DECLINED_BY_PERSON,
    });
    expect(decisionLue(events, runs.porteAutreAction).payload.outcome).toEqual(
      AUTRE_ACTION,
    );
    for (const run of [
      runs.porteRebatie,
      runs.porteMarquee,
      runs.porteRefus,
      runs.porteAutreAction,
    ])
      expect(decisionLue(events, run).payload).not.toHaveProperty("withheld");
    const csv = await enCsv();
    expect(csv).toContain(RAISON_MEME);
    expect(csv).toContain(RAISON_AUTRE_ACTION);
  });

  test("en base, rien n'est réécrit : chaque ligne garde tout son texte", async () => {
    const rows = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(eq(sql`${auditEvents.payload} ->> 'bot'`, ASSISTANT));
    const enBase = JSON.stringify(rows);
    for (const retire of RETIRES) expect(enBase).toContain(retire);
    expect(enBase).not.toContain("withheld");
  });
});
