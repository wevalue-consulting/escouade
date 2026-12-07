// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#587) : le retrait à la lecture, quand la base ne répond pas, ou qu'il n'y a rien à
 * relire.
 *
 * `registre-anciens-partages.integration.test.ts` tient la règle sur la vraie base et la vraie route.
 * Ici, sur une base simulée : une lecture des profils qui échoue est un doute, et la tâche est
 * retirée ; une page sans aucun texte de partage ne lit pas la base ; une ligne d'un autre type
 * passe telle quelle, même avec un champ du même nom ; la décision de la porte sur un relais se
 * relit sans la base, par sa marque.
 */
import { describe, expect, test } from "bun:test";
import type { AuditEvent } from "../src/audit";
import { withoutPrivateShareText } from "../src/audit-partage-prive";
import type { Database } from "../src/db/client";

function ligne(
  eventType: string,
  payload: Record<string, unknown>,
): AuditEvent {
  return {
    id: crypto.randomUUID(),
    actorUserId: "personne-1",
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType: "agent",
    targetId: typeof payload.to === "string" ? payload.to : null,
    payload,
    createdAt: new Date().toISOString(),
  };
}

/** Une base dont chaque lecture échoue, et qui compte les lectures. */
function baseEnPanne() {
  const lectures = { n: 0 };
  const database = {
    select: () => {
      lectures.n += 1;
      throw new Error("base injoignable");
    },
  } as unknown as Database;
  return { database, lectures };
}

describe("le retrait à la lecture, hors de la base (#587)", () => {
  test("les profils ne se lisent pas : la tâche d'un relais du bureau est retirée", async () => {
    const { database, lectures } = baseEnPanne();
    const relais = ligne("agent.handoff_offered", {
      bot: "assistant",
      to: "research",
      run: "run-1",
      task: "La note confidentielle",
    });

    const [lu] = await withoutPrivateShareText(database, [relais]);

    expect(lectures.n).toBe(1);
    expect(lu?.payload).toEqual({
      bot: "assistant",
      to: "research",
      run: "run-1",
      withheld: ["task"],
    });
  });

  test("une page sans texte de partage ne lit pas la base et passe telle quelle", async () => {
    const { database, lectures } = baseEnPanne();
    const page = [
      ligne("agent.handoff_offered", {
        bot: "assistant",
        to: "research",
        characters: 40,
      }),
      ligne("agent.escalated", { bot: "assistant", reached: "the group" }),
      // Un autre type, avec un champ du même nom : rien à voir avec un partage privé.
      ligne("agent.handoff_refused", {
        bot: "assistant",
        task: "un champ d'un autre type",
      }),
    ];

    const lu = await withoutPrivateShareText(database, page);

    expect(lectures.n).toBe(0);
    expect(lu).toEqual(page);
  });

  test("une question ou un relais de groupe ne lisent pas la base : la marque de #560 décide seule", async () => {
    const { database, lectures } = baseEnPanne();
    const page = [
      ligne("agent.escalated", {
        bot: "assistant",
        question: "Faut-il envoyer ?",
        reached: "the group",
      }),
      ligne("agent.handoff_offered", {
        bot: "assistant",
        to: "research",
        task: "La réponse relayée",
        group: "groupe-1",
      }),
    ];

    const lu = await withoutPrivateShareText(database, page);

    expect(lectures.n).toBe(0);
    expect(lu.map((event) => event.payload.withheld)).toEqual([
      ["question", "reached"],
      ["task"],
    ]);
  });

  test("la décision de la porte sur un relais ne lit pas la base : la marque de #586 décide seule", async () => {
    const { database, lectures } = baseEnPanne();
    const outcome = {
      behaviour: "ask",
      source: "auto_review",
      reason: "Il demande de résumer la note confidentielle.",
      review: {
        verdict: "needs_approval",
        preApproved: false,
        reason: "Il demande de résumer la note confidentielle.",
      },
    };
    const page = [
      ligne("approval.evaluated", { tool: "bot/message_bot", outcome }),
      ligne("approval.evaluated", {
        tool: "bot/message_bot",
        outcome,
        ownerOnly: true,
      }),
    ];

    const lu = await withoutPrivateShareText(database, page);

    expect(lectures.n).toBe(0);
    expect(lu.map((event) => event.payload.withheld)).toEqual([
      ["outcome.reason", "outcome.review.reason"],
      undefined,
    ]);
    expect(lu[1]).toEqual(page[1] as AuditEvent);
  });
});
