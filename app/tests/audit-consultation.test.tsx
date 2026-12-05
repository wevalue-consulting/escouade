// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type AuditEvent, startedByText } from "@/components/audit/audit-cells";

/*
 * Escouade (#82) : une ligne du registre écrite par le tour d'un spécialiste consulté par son chef
 * d'équipe. Son identifiant d'initiateur est celui du tour du chef, pas un collègue IA : la ligne dit
 * qui l'a lancée sans chercher un nom à cet identifiant.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const ligne = (over: Partial<AuditEvent>): AuditEvent =>
  ({
    id: "e1",
    actorUserId: null,
    initiatorKind: "person",
    initiatorId: null,
    eventType: "mcp.call_rejected",
    targetType: "mcp_tool",
    targetId: "notion/notion-update-page",
    payload: { bot: "subventions", refusal: "consultation_not_a_read" },
    createdAt: "2026-12-05T10:00:00Z",
    ...over,
  }) as AuditEvent;

test("une ligne lancée par une consultation le dit, sans nommer l'identifiant du tour", () => {
  const nomme: string[] = [];
  const texte = startedByText(
    ligne({ initiatorKind: "consultation", initiatorId: "run-du-chef" }),
    (id) => {
      nomme.push(id);
      return id;
    },
  );
  expect(texte).toBe("Consulted by a team lead");
  expect(nomme).toEqual([]);
});
