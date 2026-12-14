// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#585) : les décisions d'une question (`parts`) passent par le partage privé, comme la
 * question et son pourquoi.
 *
 * Une question `ask_person` que d'autres personnes que le propriétaire liraient (une conversation de
 * groupe, un canal partagé) emporte sa conversation privée : elle attend son accord (#409), et la
 * carte qui ne la montrerait pas en entier la fait refuser avant elle (#217). Jusqu'ici, seuls la
 * question et son pourquoi étaient contrôlés. Ses décisions (titre, question, réponses proposées)
 * partaient pourtant avec elle vers le groupe, sans passer par ce contrôle ni par la carte : un
 * secret, ou un texte confié en privé, glissé dans une seule réponse proposée sortait sans que le
 * propriétaire l'ait vu.
 *
 * Ce que ces tests tiennent, pour chaque champ d'une décision (titre, question, réponse proposée) :
 * - un secret dans ce seul champ fait refuser la question avant la carte
 *   (`private_share_not_shown_whole`), même sous une règle « Agir sans demander » : aucune carte,
 *   la question n'est posée à personne, et le registre n'en garde rien ;
 * - un texte confié en privé dans ce seul champ est montré sur la carte du propriétaire, et la
 *   question attend son accord ; le registre n'en garde rien.
 * Et pour les décisions ensemble :
 * - des décisions qui, avec la question, dépassent ce que la carte montre font refuser la question,
 *   avec un refus qui demande de la reposer plus courte, jamais de la découper (#610) ;
 * - l'accord donné à une carte ne vaut que pour les décisions qu'elle montrait : une réponse
 *   proposée changée redemande, et la question inchangée part avec ses décisions.
 *
 * Réels : le magasin des validations, le contrôle du partage privé, le registre, et les outils par
 * `createCoordinationTools`. Simulés : la route de la question, qui garde ce qu'on lui pose, et
 * `questionAudience`, qui dit que la question serait lue d'une autre personne du groupe, depuis la
 * conversation privée du collègue IA (`private_conversation`, comme `coordination-wiring.ts` le dit
 * pour un groupe).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { PUT_TO } from "@openbot/shared/handoff-markers";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { RunAssertion } from "../src/agents/callback-token";
import {
  ESCALATE_TOOL,
  type EscalationRoute,
  type QuestionPart,
} from "../src/agents/escalation";
import { createCoordinationTools } from "../src/agents/handoff-tool";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_EFFECT,
  PRIVATE_SHARE_SEND_AGAIN,
  PRIVATE_SHARE_TOOL_REF,
  QUESTION_TOO_LONG,
} from "../src/proactive/private-share";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `question-parts-${randomUUID().slice(0, 8)}`;
const owner = `${prefix}-owner`;
/** Une autre personne du groupe : elle lirait la question et ses décisions. */
const other = `${prefix}-autre`;
const store = createApprovalStore(database);
const service = createApprovalService(store);

/** Ce que la route a reçu : rien tant que la question attend, ou qu'elle est refusée. */
let posees: Parameters<EscalationRoute>[0][] = [];
const coordination = createCoordinationTools({
  desk: {
    send: async () => {
      throw new Error("aucun relais ici");
    },
  },
  caps: { maxDepth: 2, maxPerRun: 3 },
  botsReachableFrom: async () => [],
  route: async (question) => {
    posees.push(question);
    return { reached: "the group" };
  },
  auditStore: createAuditStore(database),
  authoriseRun: async () => true,
  privateShare: {
    check: createPrivateShareCheck({ approvals: service.store }),
    audienceFor: async () => null,
    questionAudience: async () => ({
      audience: {
        kind: "group",
        id: `${prefix}-groupe`,
        recipientUserIds: [owner, other],
        label: "le groupe",
      },
      origin: { kind: "private_conversation" },
    }),
  },
});

/** La question et son pourquoi : rien à refuser, rien de confidentiel. */
const QUESTION = "Quand envoyer le courrier ?";
const WHY = "Il faut choisir le moment.";
/** Une décision ordinaire : rien à refuser, rien de confidentiel. */
const DECISION: QuestionPart = {
  header: "Envoi",
  question: "Quel moment ?",
  options: ["Ce soir", "Demain matin"],
};

/**
 * Ce qui ressemble à un jeton : l'aperçu de la carte le masquerait (`maskSecretsInText`), et il
 * partirait en clair. Assez court pour tenir dans un titre (40 caractères).
 */
const secret = () => `Bearer s3cr3t-${randomUUID().slice(0, 8)}`;

/**
 * Les trois champs d'une décision, chacun avec une valeur glissée dans ce seul champ, les autres
 * restant ceux de {@link DECISION}. La décision ainsi changée est la seconde de la question.
 */
const CHAMPS: [string, (valeur: string) => QuestionPart][] = [
  ["son titre", (valeur) => ({ ...DECISION, header: valeur })],
  ["sa question", (valeur) => ({ ...DECISION, question: valeur })],
  [
    "une seule de ses réponses proposées",
    (valeur) => ({ ...DECISION, options: ["Ce soir", valeur] }),
  ],
];

/** La question, avec une décision ordinaire puis celle que le test change. */
function avecDecision(part: QuestionPart) {
  return { question: QUESTION, why: WHY, parts: [DECISION, part] };
}

/** Un appel de `ask_person` dans cette conversation, tel que le run le porte. */
function appel(
  run: RunAssertion,
  args: Record<string, unknown>,
): ApprovalContinuation {
  const toolCallId = randomUUID();
  return {
    runId: run.runId,
    threadId: run.threadId as string,
    toolCallId,
    toolName: ESCALATE_TOOL,
    args,
    messages: [
      { id: "u1", role: "user", content: "Demande au groupe" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: ESCALATE_TOOL, arguments: JSON.stringify(args) },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** La question, telle qu'un run de ce collègue IA la pose, dans le tour de la personne. */
async function question(run: RunAssertion, args: Record<string, unknown>) {
  const continuation = appel(run, args);
  const tool = (await coordination.toolsForRun(run)).find(
    (candidate) => candidate.name === ESCALATE_TOOL,
  );
  if (!tool) throw new Error("la question n'est pas offerte à ce run");
  return withApprovalContext(continuation, () =>
    tool.execute(continuation.args),
  );
}

function nouveauRun(bot: string): RunAssertion {
  return {
    actorId: owner,
    botId: bot,
    runId: randomUUID(),
    threadId: `${prefix}-thread-${randomUUID()}`,
    depth: 0,
  };
}

/** Les cartes du partage privé ouvertes dans cette conversation, les plus anciennes d'abord. */
async function cartes(threadId: string) {
  return (await store.list(owner))
    .filter(
      (row) =>
        row.action.threadId === threadId &&
        row.action.toolRef === PRIVATE_SHARE_TOOL_REF,
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Ce que la carte montre au propriétaire : l'aperçu de ce qui partirait. */
function montre(carte: { action: { args: unknown } }) {
  const args = carte.action.args;
  const apercu =
    args && typeof args === "object" && "preview" in args
      ? args.preview
      : undefined;
  if (typeof apercu !== "string") throw new Error("la carte n'a pas d'aperçu");
  return apercu;
}

/** Les lignes de question refusée de ce collègue IA, les plus anciennes d'abord. */
async function refus(bot: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "agent.escalation_refused"),
        eq(auditEvents.targetId, bot),
      ),
    )
    .orderBy(asc(auditEvents.createdAt));
}

/** Aucun de ces textes au registre, ni dans la ligne gardée par une carte pour son refus. */
async function rienAuRegistre(bot: string, threadId: string, textes: string[]) {
  const lignes = await database
    .select()
    .from(auditEvents)
    .where(
      or(eq(auditEvents.actorUserId, owner), eq(auditEvents.targetId, bot)),
    );
  const declined = (await cartes(threadId)).map((row) => row.action.declined);
  const ecrit = JSON.stringify([lignes, declined]);
  for (const texte of textes) expect(ecrit).not.toContain(texte);
}

const REFUSEE_AVANT_LA_CARTE =
  "That was not put to anybody: Refused before asking the person: sharing private information with le groupe";
const EN_ATTENTE = "That was not put to anybody yet:";

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // Validations désactivées : le partage privé, lui, contrôle toujours.
  await store.setEnabled(owner, false);
});

afterAll(async () => {
  const ids = (await store.list(owner)).map((request) => request.id);
  if (ids.length)
    await database
      .delete(workItems)
      .where(
        and(eq(workItems.kind, "approval.resume"), inArray(workItems.key, ids)),
      );
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

describe("#585 : un secret dans une seule décision fait refuser la question avant la carte", () => {
  test.each(CHAMPS)(
    "dans %s : refusée, aucune carte, posée à personne, et rien au registre",
    async (_champ, decision) => {
      const bot = `${prefix}-secret-${randomUUID().slice(0, 6)}`;
      const run = nouveauRun(bot);
      const cache = secret();
      posees = [];

      await expect(
        question(run, avecDecision(decision(cache))),
      ).resolves.toStartWith(REFUSEE_AVANT_LA_CARTE);

      expect(await cartes(run.threadId as string)).toEqual([]);
      expect(posees).toEqual([]);
      expect((await refus(bot)).map((ligne) => ligne.payload)).toEqual([
        { bot, run: run.runId, reason: "private_share_not_shown_whole" },
      ]);
      await rienAuRegistre(bot, run.threadId as string, [cache]);
      // Témoin : la même question, sans le secret dans ce champ, n'est pas refusée.
      await expect(
        question(run, avecDecision(decision("Plus tard"))),
      ).resolves.toStartWith(EN_ATTENTE);
    },
  );

  test("même sous une règle « Agir sans demander » pour ce groupe, un secret dans une réponse proposée fait refuser la question", async () => {
    const bot = `${prefix}-regle`;
    const run = nouveauRun(bot);
    posees = [];
    // La portée du groupe, telle que la carte l'écrit.
    await expect(
      question(run, { question: QUESTION, why: WHY }),
    ).resolves.toStartWith(EN_ATTENTE);
    const [premiere] = await cartes(run.threadId as string);
    if (!premiere) throw new Error("le partage n'a pas été demandé");
    await service.createRule(owner, {
      botId: bot,
      toolRef: PRIVATE_SHARE_TOOL_REF,
      effect: PRIVATE_SHARE_EFFECT,
      scope: premiere.action.scope,
      behaviour: "allow",
    });

    const cache = secret();
    await expect(
      question(run, avecDecision({ ...DECISION, options: ["Ce soir", cache] })),
    ).resolves.toStartWith(REFUSEE_AVANT_LA_CARTE);
    expect(posees).toEqual([]);
    await rienAuRegistre(bot, run.threadId as string, [cache]);

    // Témoin : sans le secret, la règle la laisse partir, avec ses décisions, sans carte.
    await expect(
      question(
        run,
        avecDecision({ ...DECISION, options: ["Ce soir", "Lundi"] }),
      ),
    ).resolves.toStartWith(PUT_TO);
    expect(posees.map((posee) => posee.parts)).toEqual([
      [DECISION, { ...DECISION, options: ["Ce soir", "Lundi"] }],
    ]);
    expect(await cartes(run.threadId as string)).toHaveLength(1);
  });
});

describe("#585 : un texte confié en privé dans une seule décision est montré au propriétaire avant de partir", () => {
  test.each(CHAMPS)(
    "dans %s : la carte le montre, la question attend son accord, et rien au registre",
    async (_champ, decision) => {
      const bot = `${prefix}-prive-${randomUUID().slice(0, 6)}`;
      const run = nouveauRun(bot);
      // Confié en privé : un nom de dossier qu'aucun autre texte de la question ne porte.
      const confie = `Dossier ${randomUUID().slice(0, 8)}`;
      posees = [];

      await expect(
        question(run, avecDecision(decision(confie))),
      ).resolves.toStartWith(EN_ATTENTE);

      const [carte, ...autres] = await cartes(run.threadId as string);
      if (!carte) throw new Error("le partage n'a pas été demandé");
      expect(autres).toEqual([]);
      expect(carte.status).toBe("pending");
      // La carte montre la question, son pourquoi, et chaque décision : titre, question, réponses.
      const apercu = montre(carte);
      expect(apercu).toContain(confie);
      for (const texte of [QUESTION, WHY, DECISION.header, DECISION.question])
        expect(apercu).toContain(texte);
      expect(posees).toEqual([]);
      await rienAuRegistre(bot, run.threadId as string, [confie]);
    },
  );

  test("la carte montre les décisions telles que le groupe les lira : un bloc par décision, une ligne par réponse proposée", async () => {
    const bot = `${prefix}-forme`;
    const run = nouveauRun(bot);
    // Les espaces autour sont coupés, comme pour la route ; une liste vide part sans liste.
    await question(run, {
      question: QUESTION,
      why: WHY,
      parts: [
        {
          header: "  Envoi ",
          question: " Quel moment ? ",
          options: [" Ce soir"],
        },
        { header: "Ville", question: "Où ?", options: [] },
      ],
    });
    const [carte] = await cartes(run.threadId as string);
    if (!carte) throw new Error("le partage n'a pas été demandé");
    expect(montre(carte)).toBe(
      [QUESTION, WHY, "Envoi\nQuel moment ?\n- Ce soir", "Ville\nOù ?"].join(
        "\n\n",
      ),
    );
  });
});

describe("#585 : la carte ne montre pas tout, ou l'accord ne vaut que pour ce qu'elle montrait", () => {
  test("des décisions qui, avec la question, dépassent ce que la carte montre font refuser la question avant elle", async () => {
    const bot = `${prefix}-longue`;
    const run = nouveauRun(bot);
    posees = [];
    // Chacune tient dans sa limite (500 caractères) ; ensemble, elles dépassent les 2 000 de la carte.
    const longues = Array.from({ length: 5 }, (_, i) => ({
      header: `Point ${i + 1}`,
      question: `${"x".repeat(440)} ?`,
    }));

    const dit = await question(run, {
      question: QUESTION,
      why: WHY,
      parts: longues,
    });
    expect(dit).toStartWith(REFUSEE_AVANT_LA_CARTE);
    // Escouade (#610) : un refus propre à la question, qui donne la limite et demande de la reposer
    // plus courte, en une fois ; jamais l'invitation à la découper d'une réponse de groupe.
    expect(dit).toEndWith(QUESTION_TOO_LONG);
    expect(dit).not.toContain("several");
    expect(dit).not.toContain("messages");
    expect(await cartes(run.threadId as string)).toEqual([]);
    expect(posees).toEqual([]);
    expect((await refus(bot)).map((ligne) => ligne.payload)).toEqual([
      { bot, run: run.runId, reason: "private_share_not_shown_whole" },
    ]);
  });

  test("autorisée une fois : une réponse proposée changée redemande, et la question inchangée part avec ses décisions", async () => {
    const bot = `${prefix}-accord`;
    const run = nouveauRun(bot);
    posees = [];
    const vue = avecDecision({ ...DECISION, options: ["Ce soir", "Lundi"] });
    await expect(question(run, vue)).resolves.toStartWith(EN_ATTENTE);
    const [carte] = await cartes(run.threadId as string);
    if (!carte) throw new Error("le partage n'a pas été demandé");
    await service.decide(owner, carte.id, "allow_once");
    // Escouade (#458) : la reprise rend au collègue IA la consigne de renvoyer, qui rend l'accord
    // utilisable une fois (`approvals/execute.ts`).
    await store.saveResult(owner, carte.id, {
      content: PRIVATE_SHARE_SEND_AGAIN,
    });

    // Une réponse proposée que le propriétaire n'a pas vue : l'accord ne la couvre pas.
    const changee = `Mardi ${randomUUID().slice(0, 8)}`;
    await expect(
      question(
        run,
        avecDecision({ ...DECISION, options: ["Ce soir", changee] }),
      ),
    ).resolves.toStartWith(EN_ATTENTE);
    expect(posees).toEqual([]);
    const [, nouvelle, ...autres] = await cartes(run.threadId as string);
    expect(autres).toEqual([]);
    if (!nouvelle) throw new Error("la réponse changée n'a pas été redemandée");
    expect(montre(nouvelle)).toContain(changee);

    // Témoin : la question qu'il a vue part, avec les décisions qu'il a vues.
    await expect(question(run, vue)).resolves.toStartWith(PUT_TO);
    expect(posees.map((posee) => posee.parts)).toEqual([vue.parts]);
  });
});
