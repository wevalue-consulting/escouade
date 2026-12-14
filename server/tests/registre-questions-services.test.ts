// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#771) : sur une instance à services, le texte d'une question qu'un collègue IA pose à une
 * personne (`ask_person`) n'entre pas au registre, et le lecteur du registre le retire des lignes qui
 * l'ont gardé.
 *
 * La règle des relais (#631, `texteDuRelaisAuRegistre`), appliquée aux questions
 * (`texteDeLaQuestionAuRegistre`) : une question que seule la personne de la conversation lit gardait
 * son texte sous la règle de #560, avec la marque `ownerOnly`, même sur une instance à services.
 * L'administrateur d'une telle instance garde le registre, mais ne lit plus ce qu'une personne confie
 * à ses propres collègues IA (spec 17, question 12) : la ligne ne garde que la longueur.
 *
 * Ce que ces tests tiennent, chaque fois avec le témoin sans services, qui garde le comportement
 * d'avant :
 * - la règle elle-même ;
 * - l'outil des questions n'écrit que la longueur, pour une question posée comme pour une route qui
 *   tombe, et sans la marque ;
 * - les outils de coordination passent l'instance à services à l'outil des questions ;
 * - le lecteur retire le texte d'une question déjà écrite, même marquée.
 *
 * `cloisonnement-deux-services.integration.test.ts` (#771) tient l'ensemble sur la vraie base, avec
 * deux comptes et deux services, par la vraie route du registre, en JSON et en CSV.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAssertion } from "../src/agents/callback-token";
import {
  ESCALATE_TOOL,
  type EscalationRoute,
  escalationTool,
} from "../src/agents/escalation";
import type { HandoffDesk } from "../src/agents/handoff";
import { createCoordinationTools } from "../src/agents/handoff-tool";
import { texteDeLaQuestionAuRegistre } from "../src/agents/meme-personne";
import type { AuditEvent, AuditEventInput, AuditStore } from "../src/audit";
import { withoutPrivateShareText } from "../src/audit-partage-prive";
import type { Database } from "../src/db/client";
import type { CheckPrivateShare } from "../src/proactive/private-share";

const PERSONNE = "personne-771";
/** Ce que la question reprend de ce que la personne a confié à son collègue IA. */
const SECRET = `le dossier ${randomUUID()}`;
const QUESTION = `Faut-il clore ${SECRET} ?`;
const POURQUOI = `Deux pièces manquent à ${SECRET}.`;
const DECISION = {
  header: "Clôture",
  question: `Clore ${SECRET} ?`,
  options: ["Oui", "Non"],
};
/** Ce que la route lève, et qui cite la question. */
const PANNE = `La file a refusé « ${QUESTION} »`;

function registre() {
  const lignes: AuditEventInput[] = [];
  const store: AuditStore = {
    insert: async (event) => {
      lignes.push(event);
    },
  };
  return { lignes, store };
}

function run(): RunAssertion {
  return {
    botId: "assistant",
    actorId: PERSONNE,
    runId: `run-${randomUUID()}`,
    threadId: `fil-${randomUUID()}`,
    depth: 0,
  };
}

const joint: EscalationRoute = async () => ({
  reached: "the person in this conversation",
});
const tombe: EscalationRoute = async () => {
  throw new Error(PANNE);
};

/** La question posée à sa seule personne, par l'outil réel ; la ligne qu'il écrit. */
async function poser(
  route: EscalationRoute,
  servicesEnabled?: boolean,
): Promise<AuditEventInput> {
  const { lignes, store } = registre();
  const tool = escalationTool({
    from: run(),
    route,
    auditStore: store,
    ...(servicesEnabled === undefined ? {} : { servicesEnabled }),
  });
  await tool.execute({
    question: QUESTION,
    why: POURQUOI,
    parts: [DECISION],
  });
  expect(lignes).toHaveLength(1);
  return lignes[0] as AuditEventInput;
}

describe("la règle du texte d'une question au registre (#771)", () => {
  test("sur une instance à services, jamais ; sans services, la règle de #560", () => {
    // Sur une instance à services : ni lue de sa seule personne, ni lue d'autres.
    expect(texteDeLaQuestionAuRegistre(true, true)).toBe(false);
    expect(texteDeLaQuestionAuRegistre(false, true)).toBe(false);
    // Sans services : seule la question que sa seule personne lit garde son texte (#560).
    expect(texteDeLaQuestionAuRegistre(true, false)).toBe(true);
    expect(texteDeLaQuestionAuRegistre(false, false)).toBe(false);
  });
});

describe("l'outil des questions, sur une instance à services (#771)", () => {
  test("une question à sa seule personne : la longueur, sans le texte ni la marque", async () => {
    const ligne = await poser(joint, true);

    expect(ligne.eventType).toBe("agent.escalated");
    expect(JSON.stringify(ligne)).not.toContain(SECRET);
    expect(ligne.payload).toEqual({
      bot: "assistant",
      run: expect.any(String),
      reached: "the person in this conversation",
      // La question, son pourquoi et sa décision, comptés comme pour une question lue d'autres.
      characters: [
        QUESTION,
        POURQUOI,
        `${DECISION.header}\n${DECISION.question}\n- Oui\n- Non`,
      ].join("\n\n").length,
    });
  });

  test("une route qui tombe : ni la question, ni ce qu'elle a levé", async () => {
    const ligne = await poser(tombe, true);

    expect(ligne.eventType).toBe("agent.escalation_failed");
    expect(JSON.stringify(ligne)).not.toContain(SECRET);
    expect(ligne.payload).not.toHaveProperty("failure");
    expect(ligne.payload).not.toHaveProperty("ownerOnly");
    expect(ligne.payload).toHaveProperty("characters");
    expect(ligne.payload).toHaveProperty("reason");
  });

  test("témoin sans services : la question et son pourquoi, avec la marque (#560, #587)", async () => {
    for (const servicesEnabled of [false, undefined]) {
      const ligne = await poser(joint, servicesEnabled);
      expect(ligne.payload).toMatchObject({
        question: QUESTION,
        why: POURQUOI,
        ownerOnly: true,
      });
      expect(ligne.payload).not.toHaveProperty("characters");

      const panne = await poser(tombe, servicesEnabled);
      expect(panne.payload).toMatchObject({
        question: QUESTION,
        failure: PANNE,
        ownerOnly: true,
      });
    }
  });
});

describe("les outils de coordination passent l'instance à services à l'outil des questions (#771)", () => {
  /** `ask_person` tel que les outils de coordination l'offrent au run, sans conversation partagée. */
  async function ligneDe(servicesEnabled?: boolean) {
    const { lignes, store } = registre();
    const coordination = createCoordinationTools({
      desk: {
        send: async () => ({ ok: false, refusal: "Aucun relais." }),
      } as unknown as HandoffDesk,
      caps: { maxDepth: 2, maxPerRun: 3 },
      botsReachableFrom: async () => [],
      route: joint,
      auditStore: store,
      authoriseRun: async () => true,
      // Comme `coordination-wiring.ts` : seule la personne de la conversation la lit.
      privateShare: {
        check: (async () => {
          throw new Error("une question à sa seule personne ne passe pas ici");
        }) as CheckPrivateShare,
        audienceFor: async () => null,
        questionAudience: async () => null,
      },
      ...(servicesEnabled === undefined ? {} : { servicesEnabled }),
    });
    const tool = (await coordination.toolsForRun(run())).find(
      (candidate) => candidate.name === ESCALATE_TOOL,
    );
    if (!tool) throw new Error("la question n'est pas offerte à ce run");
    await tool.execute({ question: QUESTION, why: POURQUOI });
    expect(lignes).toHaveLength(1);
    return lignes[0] as AuditEventInput;
  }

  test("sur une instance à services, la ligne ne garde que la longueur", async () => {
    const ligne = await ligneDe(true);

    expect(JSON.stringify(ligne)).not.toContain(SECRET);
    expect(ligne.payload).toHaveProperty("characters");
    expect(ligne.payload).not.toHaveProperty("ownerOnly");
  });

  test("témoin sans services : la question gardée, avec la marque", async () => {
    for (const servicesEnabled of [false, undefined]) {
      const ligne = await ligneDe(servicesEnabled);
      expect(ligne.payload).toMatchObject({
        question: QUESTION,
        ownerOnly: true,
      });
    }
  });
});

function ligne(
  eventType: string,
  payload: Record<string, unknown>,
): AuditEvent {
  return {
    id: randomUUID(),
    actorUserId: PERSONNE,
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType: "agent",
    targetId: "assistant",
    payload,
    createdAt: new Date().toISOString(),
  };
}

/** Une base qui compte ses lectures : une question n'a aucun profil à relire. */
function base() {
  const lectures = { n: 0 };
  const database = {
    select: () => {
      lectures.n += 1;
      return { from: () => ({ where: async () => [] }) };
    },
  } as unknown as Database;
  return { database, lectures };
}

/** Les lignes d'une question que sa seule personne lisait, écrites avant #771, avec leur texte. */
function anciennes() {
  return {
    posee: ligne("agent.escalated", {
      bot: "assistant",
      run: "run-1",
      question: QUESTION,
      why: POURQUOI,
      reached: "the person in this conversation",
      ownerOnly: true,
    }),
    tombee: ligne("agent.escalation_failed", {
      bot: "assistant",
      run: "run-2",
      question: QUESTION,
      reason: "That did not reach anybody.",
      failure: PANNE,
      ownerOnly: true,
    }),
    // Écrite depuis #771 : la longueur seule, rien à retirer.
    longueur: ligne("agent.escalated", {
      bot: "assistant",
      run: "run-3",
      reached: "the person in this conversation",
      characters: 42,
    }),
  };
}

describe("le lecteur du registre, sur une instance à services (#771)", () => {
  test("une question marquée perd son texte, qui a été joint et ce que la route a levé", async () => {
    const { database, lectures } = base();
    const { posee, tombee } = anciennes();

    const lues = await withoutPrivateShareText(database, [posee, tombee], {
      servicesEnabled: true,
    });

    expect(lectures.n).toBe(0);
    expect(JSON.stringify(lues)).not.toContain(SECRET);
    expect(lues.map((lue) => lue.payload)).toEqual([
      {
        bot: "assistant",
        run: "run-1",
        ownerOnly: true,
        withheld: ["question", "why", "reached"],
      },
      {
        bot: "assistant",
        run: "run-2",
        reason: "That did not reach anybody.",
        ownerOnly: true,
        withheld: ["question", "failure"],
      },
    ]);
    // L'ordre et le nombre des lignes ne changent pas.
    expect(lues.map((lue) => lue.id)).toEqual([posee.id, tombee.id]);
  });

  test("une ligne qui n'a que la longueur passe telle quelle", async () => {
    const { database } = base();
    const { longueur } = anciennes();

    const [lue] = await withoutPrivateShareText(database, [longueur], {
      servicesEnabled: true,
    });

    expect(lue).toEqual(longueur);
  });

  test("témoin sans services : une question marquée garde son texte, comme depuis #587", async () => {
    const { database } = base();
    const lignes = Object.values(anciennes());

    for (const options of [{ servicesEnabled: false }, undefined]) {
      const lues = await withoutPrivateShareText(database, lignes, options);
      expect(lues).toEqual(lignes);
    }
  });

  test("témoin sans services : sans la marque, la question perd son texte (#587)", async () => {
    const { database } = base();
    const { posee } = anciennes();
    const { ownerOnly: _marque, ...sansMarque } = posee.payload;

    const [lue] = await withoutPrivateShareText(database, [
      { ...posee, payload: sansMarque },
    ]);

    expect(JSON.stringify(lue)).not.toContain(SECRET);
    expect(lue?.payload.withheld).toEqual(["question", "why", "reached"]);
  });
});
