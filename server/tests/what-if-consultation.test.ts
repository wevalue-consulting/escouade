// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  EMPTY_WHAT_IF_ACTION,
  WHAT_IF_INITIATORS,
  type WhatIfVocabulary,
} from "@openbot/shared/what-if";
import type { AuditEvent } from "../src/audit";
import { factsFromAction, factsFromAuditRow } from "../src/what-if";
import { checkAction } from "../src/what-if-check";

/*
 * Escouade (#150) : « Et si… ? » et « Pourquoi ? » ne comptent plus l'action d'un spécialiste consulté
 * par un chef d'équipe comme celle de la personne. La ligne du registre porte l'initiateur
 * `consultation` dans ses colonnes ; l'écran le garde, la règle le juge avec lui, et la réponse dit
 * que la lecture seule d'une consultation n'est pas rejouée ici.
 */

const VOCABULAIRE: WhatIfVocabulary = {
  bots: [{ id: "subventions", name: "Subventions", owner: null }],
  people: [{ id: "user-1", name: "Camille", email: "camille@example.org" }],
  groups: [],
  apps: [
    {
      id: "notion",
      name: "Notion",
      tools: [{ name: "search", effect: "read", destructive: false }],
    },
  ],
};

const LECTURE: AuditEvent = {
  id: "lecture-consultee",
  actorUserId: "user-1",
  initiatorKind: "consultation",
  initiatorId: "run-du-chef",
  eventType: "mcp.call_succeeded",
  targetType: "mcp_tool",
  targetId: "notion/search",
  createdAt: "2026-08-01T00:00:00.000Z",
  payload: {
    actor: "user-1",
    bot: "subventions",
    server: "notion",
    tool: "search",
    effect: "read",
    attempt: "a-1",
    decision: { allowed: true, mode: "enforce", rule: "true" },
  },
};

const LECTURE_SEULE =
  "That a Bot a team lead consults only reads. Anything else, and anything on its computer, is refused before these controls.";

describe("une ligne écrite pendant une consultation", () => {
  test("se lit comme une consultation, pas comme la personne", () => {
    expect(WHAT_IF_INITIATORS).toContain("consultation");
    const lue = factsFromAuditRow(LECTURE, VOCABULAIRE);
    expect(lue?.action.initiator).toBe("consultation");
    expect(lue?.facts).toMatchObject({
      surface: "app",
      initiator: { kind: "consultation", id: "run-du-chef" },
    });
  });

  test("est jugée par la règle comme une consultation, et la réponse dit ce qu'elle ne rejoue pas", async () => {
    const lue = factsFromAuditRow(LECTURE, VOCABULAIRE);
    if (!lue) throw new Error("La ligne n'a pas été lue.");
    const resultat = await checkAction(
      lue.facts,
      {
        policy: () => ({
          mode: "enforce",
          deny: ['initiator.kind == "person"'],
          allow: ["true"],
        }),
        enterprise: () => null,
        grant: async () => ({ allowed: true }),
      },
      { bot: "Subventions", person: "Camille", app: "Notion" },
    );
    expect(resultat.outcome).toBe("allowed");
    expect(resultat.notChecked).toContain(LECTURE_SEULE);
  });

  test("une action sur l'ordinateur pour une consultation porte la même mise en garde", async () => {
    const faits = factsFromAction(
      {
        ...EMPTY_WHAT_IF_ACTION,
        bot: "subventions",
        person: "user-1",
        initiator: "consultation",
        surface: "computer",
        intent: "navigate",
        host: "www.example.org",
      },
      VOCABULAIRE,
    );
    expect(faits.surface).toBe("computer");
    const resultat = await checkAction(
      faits,
      {
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
        enterprise: () => null,
        grant: async () => ({ allowed: true }),
      },
      { bot: "Subventions", person: "Camille" },
    );
    expect(resultat.notChecked).toContain(LECTURE_SEULE);
  });

  test("une action de la personne ne porte pas cette mise en garde", async () => {
    const personne: AuditEvent = {
      ...LECTURE,
      initiatorKind: "person",
      initiatorId: null,
    };
    const lue = factsFromAuditRow(personne, VOCABULAIRE);
    if (!lue) throw new Error("La ligne n'a pas été lue.");
    expect(lue.action.initiator).toBe("person");
    const resultat = await checkAction(
      lue.facts,
      {
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
        enterprise: () => null,
        grant: async () => ({ allowed: true }),
      },
      { bot: "Subventions", person: "Camille", app: "Notion" },
    );
    expect(resultat.notChecked).not.toContain(LECTURE_SEULE);
  });
});
