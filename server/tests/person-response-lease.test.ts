// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, setSystemTime, test } from "bun:test";
import { TURN_LIMITS } from "@openbot/toolkit/limits";
import {
  lanceurDesReprises,
  PERSON_RESPONSE_LEASE_MS,
} from "../src/approvals/person-response-sweep";

/*
 * Escouade (#435) : la boucle des réponses prend pour coupée une reprise dont le bail a passé alors
 * qu'elle est encore prise, et ne la refait jamais : la personne l'apprend. Cela ne tient que si un
 * tour encore en cours ne peut pas dépasser ce bail, que la boucle ne renouvelle pas. Sinon, la
 * personne lirait qu'il a été coupé, puis sa réponse.
 *
 * Escouade (#457) : le test d'avant comparait deux constantes, le bail et `TURN_LIMITS`, et ne
 * voyait pas le câblage : un lanceur des reprises qui aurait reçu une autre échéance dans
 * `index.ts` passait. Celui-ci lance un tour par le lanceur que la boucle exige
 * (`lanceurDesReprises`, le seul que son type accepte), et lit l'échéance que ce tour reçoit
 * vraiment : celle que `createTurnRunner` donne à la construction du collègue IA, son lancement plus
 * son délai.
 */

/** Ce qui arrête le tour une fois l'échéance lue : rien d'autre n'est à faire tourner. */
class EcheanceLue extends Error {}

describe("le bail d'une réponse reprise", () => {
  test("vaut au moins le double de l'échéance que le lanceur des reprises donne vraiment à un tour, délai d'arrêt compris", async () => {
    const echeances: (number | undefined)[] = [];
    const lancer = lanceurDesReprises({
      admission: async () => new AbortController().signal,
      intelligence: {
        getOrCreateThread: async () => undefined,
        getThreadMessages: async () => ({ messages: [] }),
        ɵacquireThreadLock: async () => undefined,
        ɵrenewThreadLock: async () => undefined,
        ɵcleanupThreadLock: async () => undefined,
      },
      runner: {
        run: () => {
          throw new Error("Le tour ne devait pas aller jusqu'au modèle.");
        },
        stop: async () => true,
      },
      buildAgentFor: async ({ echeance }) => {
        echeances.push(echeance);
        throw new EcheanceLue();
      },
    });

    // L'horloge arrêtée : l'échéance moins le lancement est exactement le délai que le tour reçoit.
    const lancement = Date.parse("2026-12-07T10:00:00Z");
    setSystemTime(new Date(lancement));
    const erreur = await lancer({
      ownerUserId: "personne",
      routineId: "approval",
      agentId: "collegue",
      threadId: "conversation",
      instruction: "",
    })
      .catch((caught: unknown) => caught)
      .finally(() => setSystemTime());

    expect(erreur).toBeInstanceOf(EcheanceLue);
    expect(echeances).toHaveLength(1);
    const echeance = echeances[0];
    if (echeance === undefined) throw new Error("Le tour n'a pas d'échéance.");
    const delai = echeance - lancement;
    expect(delai).toBeGreaterThan(0);
    expect(2 * delai).toBeLessThanOrEqual(PERSON_RESPONSE_LEASE_MS);
    // Le délai d'arrêt n'est pas passable au lanceur : c'est celui de `TURN_LIMITS`.
    expect(delai + TURN_LIMITS.abortGraceMs).toBeLessThan(
      PERSON_RESPONSE_LEASE_MS,
    );
  });
});
