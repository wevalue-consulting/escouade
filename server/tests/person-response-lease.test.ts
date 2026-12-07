// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import { PERSON_RESPONSE_LEASE_MS } from "../src/approvals/person-response-sweep";

/*
 * Escouade (#435) : la boucle des réponses prend pour coupée une reprise dont le bail a passé alors
 * qu'elle est encore prise, et ne la refait jamais : la personne l'apprend. Cela ne tient que si un
 * tour encore en cours ne peut pas dépasser ce bail, que la boucle ne renouvelle pas. Sinon, la
 * personne lirait qu'il a été coupé, puis sa réponse.
 */
describe("le bail d'une réponse reprise", () => {
  test("vaut au moins le double de l'échéance d'un tour, délai d'arrêt compris", () => {
    expect(PERSON_RESPONSE_LEASE_MS).toBeGreaterThanOrEqual(
      2 * TURN_LIMITS.turnTimeoutMs,
    );
    expect(PERSON_RESPONSE_LEASE_MS).toBeGreaterThan(
      TURN_LIMITS.turnTimeoutMs + TURN_LIMITS.abortGraceMs,
    );
  });
});
