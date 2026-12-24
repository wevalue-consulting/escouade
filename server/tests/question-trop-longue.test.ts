// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#610) : une question de groupe trop longue, et la limite de la carte dite au modèle.
 *
 * Une question `ask_person` que d'autres personnes que le propriétaire liraient, dans une
 * conversation de groupe, passe avec son pourquoi et ses décisions (`parts`) par le partage privé,
 * dont la carte en montre 2 000 caractères ensemble. Au-delà, elle est refusée avant la carte (#217).
 * Le refus lui disait de l'envoyer « en plusieurs messages », phrase écrite pour une réponse de
 * groupe (#232) : chaque morceau serait une question à part, et la même question reposée dans le
 * même run avec d'autres décisions ne les ferait pas partir. Le schéma des `parts`, lui, en accepte
 * bien plus, et le modèle ne connaissait pas la limite.
 *
 * Ce que ces tests tiennent :
 * - une question de groupe d'un caractère de plus que la carte reçoit un refus qui lui est propre :
 *   la limite, et la reposer plus courte, en une fois, sans jamais parler de « plusieurs messages ».
 *   Aucune carte, la route ne reçoit rien, et le registre garde le refus ;
 * - témoin : la même question, à la limite exacte, attend l'accord du propriétaire sur sa carte ;
 * - la description de l'outil donne au modèle cette limite, celle de la carte, telle que l'outil
 *   offert au run la porte.
 *
 * Réels : les outils (`createCoordinationTools`), le contrôle du partage privé
 * (`createPrivateShareCheck`) et le texte des décisions (`partsText`). Simulés : le magasin des
 * validations, le registre, la route d'une question, et `questionAudience`, qui dit que la question
 * serait lue d'une autre personne du groupe, depuis la conversation privée du collègue IA.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAssertion } from "../src/agents/callback-token";
import {
  ESCALATE_TOOL,
  type EscalationRoute,
  partsText,
  type QuestionPart,
} from "../src/agents/escalation";
import { createCoordinationTools } from "../src/agents/handoff-tool";
import {
  APPROVAL_PREVIEW_CHARS,
  type ApprovalContinuation,
  type ApprovalRecord,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import {
  createPrivateShareCheck,
  QUESTION_CHARS_TOLD,
  QUESTION_TOO_LONG,
} from "../src/proactive/private-share";

const PROPRIETAIRE = "proprietaire";
/** Une autre personne du groupe : elle lirait la question et ses décisions. */
const AUTRE = "autre";
const QUESTION = "Quand envoyer le courrier ?";
const WHY = "Il faut choisir le moment.";

/** Le magasin des validations, simulé : il garde les cartes ouvertes, toutes en attente. */
function magasin() {
  const cartes: { args: { preview?: unknown } }[] = [];
  return {
    cartes,
    store: {
      rules: async () => [],
      list: async () => [],
      open: async (action: never) => {
        cartes.push(action);
        return { id: "carte-1", status: "pending" } as ApprovalRecord;
      },
      policy: {
        teamSettings: async () => ({
          enforceAutoReview: false,
          customRulesEnabled: true,
          hostCommandsCap: "ask" as const,
          actionKinds: {},
        }),
        teamRules: async () => [],
        recordDecision: async () => {},
      } as never,
    },
  };
}

/** Les outils d'un run, avec ce que la route a reçu, les cartes ouvertes et les lignes écrites. */
function outils() {
  const { store, cartes } = magasin();
  const posees: Parameters<EscalationRoute>[0][] = [];
  const lignes: AuditEventInput[] = [];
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
    auditStore: {
      insert: async (ligne) => {
        lignes.push(ligne);
      },
    },
    authoriseRun: async () => true,
    privateShare: {
      check: createPrivateShareCheck({ approvals: store }),
      audienceFor: async () => null,
      questionAudience: async () => ({
        audience: {
          kind: "group",
          id: "groupe-1",
          recipientUserIds: [PROPRIETAIRE, AUTRE],
          label: "le groupe",
        },
        origin: { kind: "private_conversation" },
      }),
    },
  });
  return { coordination, posees, cartes, lignes };
}

function nouveauRun(): RunAssertion {
  return {
    actorId: PROPRIETAIRE,
    botId: "assistant",
    runId: randomUUID(),
    threadId: `fil-${randomUUID()}`,
    depth: 0,
  };
}

/** L'outil `ask_person` tel que le run le reçoit. */
async function outilDeQuestion(
  coordination: ReturnType<typeof outils>["coordination"],
  run: RunAssertion,
) {
  const tool = (await coordination.toolsForRun(run)).find(
    (candidate) => candidate.name === ESCALATE_TOOL,
  );
  if (!tool) throw new Error("la question n'est pas offerte à ce run");
  return tool;
}

/** La question, posée par le run dans le tour de la personne. */
async function poser(
  coordination: ReturnType<typeof outils>["coordination"],
  run: RunAssertion,
  args: Record<string, unknown>,
) {
  const tool = await outilDeQuestion(coordination, run);
  const continuation: ApprovalContinuation = {
    runId: run.runId,
    threadId: run.threadId as string,
    toolCallId: randomUUID(),
    toolName: ESCALATE_TOOL,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
  return withApprovalContext(continuation, () => tool.execute(args));
}

/**
 * Une question dont le texte contrôlé (la question, son pourquoi, puis chaque décision, comme
 * `asking` le joint) fait exactement `longueur` caractères. Chaque décision tient dans les limites
 * du schéma : c'est leur somme qui dépasse la carte.
 */
function questionDe(longueur: number) {
  const parts: QuestionPart[] = [];
  const texte = () => [QUESTION, WHY, ...partsText(parts)].join("\n\n");
  while (texte().length < longueur) {
    const header = `Point ${parts.length + 1}`;
    const reste = longueur - texte().length - "\n\n".length - header.length;
    parts.push({ header, question: "x".repeat(Math.min(500, reste - 1)) });
  }
  if (texte().length !== longueur)
    throw new Error(`question de ${texte().length} caractères`);
  return { question: QUESTION, why: WHY, parts };
}

describe("#610 : une question de groupe trop longue", () => {
  test("d'un caractère de plus que la carte : refusée avant elle, avec un refus propre à la question, qui ne parle pas de plusieurs messages", async () => {
    const { coordination, posees, cartes, lignes } = outils();
    const run = nouveauRun();

    const dit = await poser(
      coordination,
      run,
      questionDe(APPROVAL_PREVIEW_CHARS + 1),
    );

    expect(dit).toStartWith(
      "That was not put to anybody: Refused before asking the person: sharing private information with le groupe",
    );
    expect(dit).toEndWith(QUESTION_TOO_LONG);
    // La limite, et la reposer plus courte, une fois.
    expect(dit).toContain(
      `the question, its why and its decisions together come to ${QUESTION_CHARS_TOLD} characters or fewer`,
    );
    expect(dit).toContain("ask it again, once and shorter");
    // Jamais l'invitation à la découper, écrite pour une réponse de groupe.
    expect(dit).not.toContain("several");
    expect(dit).not.toContain("messages");
    expect(dit).not.toContain("one part after another");
    // Rien n'est posé, aucune carte ne s'ouvre, et le registre garde le refus.
    expect(posees).toEqual([]);
    expect(cartes).toEqual([]);
    expect(
      lignes.map((ligne) => [ligne.eventType, ligne.payload?.reason]),
    ).toEqual([["agent.escalation_refused", "private_share_not_shown_whole"]]);
  });

  test("témoin : à la limite exacte de la carte, elle attend l'accord du propriétaire, qui la lit en entier", async () => {
    const { coordination, posees, cartes } = outils();
    const run = nouveauRun();

    const dit = await poser(
      coordination,
      run,
      questionDe(APPROVAL_PREVIEW_CHARS),
    );

    expect(dit).toStartWith("That was not put to anybody yet:");
    expect(posees).toEqual([]);
    expect(cartes).toHaveLength(1);
    expect(cartes[0]?.args.preview).toBe(
      [
        QUESTION,
        WHY,
        ...partsText(questionDe(APPROVAL_PREVIEW_CHARS).parts),
      ].join("\n\n"),
    );
  });
});

describe("#610 : la limite de la carte, dite au modèle", () => {
  test("la description de l'outil offert au run la donne, pour la question, son pourquoi et ses décisions ensemble", async () => {
    const { coordination } = outils();
    const tool = await outilDeQuestion(coordination, nouveauRun());

    expect(APPROVAL_PREVIEW_CHARS).toBe(2000);
    expect(tool.description).toContain(
      "Keep the question, its why and its decisions to 1800 characters or fewer in all",
    );
    expect(tool.description).toContain(
      "a longer question can be refused before anybody sees it",
    );
  });
});

/*
 * Escouade (#883) : des arguments que l'outil refuse n'ouvrent pas de carte. Le contrôle du partage ne
 * lisait alors que la question et son pourquoi ; le propriétaire autorisait une question que l'outil
 * refusait ensuite, et le collègue IA ne l'apprenait qu'après l'attente.
 */
describe("#883 : une question de groupe que l'outil refuse", () => {
  const decision = { header: "Envoi", question: "Quel moment ?" };
  test.each<[string, Record<string, unknown>]>([
    ["sept décisions", { parts: Array(7).fill(decision) }],
    [
      "un titre trop long",
      { parts: [{ ...decision, header: "x".repeat(41) }] },
    ],
    ["une décision vide", { parts: [{ ...decision, question: " " }] }],
    [
      "une réponse proposée trop longue",
      { parts: [{ ...decision, options: ["x".repeat(121)] }] },
    ],
    ["une question vide, avec un pourquoi", { question: "  " }],
  ])("%s : refusée tout de suite, sans carte", async (_nom, champs) => {
    const { coordination, posees, cartes } = outils();
    const dit = await poser(coordination, nouveauRun(), {
      question: QUESTION,
      why: WHY,
      ...champs,
    });
    expect(dit).toBe(
      "That was not put to anybody: say what you need a person to answer.",
    );
    expect(cartes).toEqual([]);
    expect(posees).toEqual([]);
  });

  test("la limite annoncée tient sur la carte, mise en forme comprise", async () => {
    // Le plus de mise en forme possible : six décisions de six réponses.
    const parts: QuestionPart[] = Array.from({ length: 6 }, (_, i) => ({
      header: `D${i}`,
      question: "Quoi ?",
      options: Array.from({ length: 6 }, (_, j) => `r${j}`),
    }));
    const compte = [
      WHY,
      ...parts.flatMap((p) => [p.header, p.question, ...(p.options ?? [])]),
    ].join("").length;
    const { coordination, cartes } = outils();
    const dit = await poser(coordination, nouveauRun(), {
      question: "x".repeat(QUESTION_CHARS_TOLD - compte),
      why: WHY,
      parts,
    });
    expect(dit).toStartWith("That was not put to anybody yet:");
    expect(cartes).toHaveLength(1);
  });
});
