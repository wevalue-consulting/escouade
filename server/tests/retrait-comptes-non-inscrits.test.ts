// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  RetirementNotRecordedError,
  retireOwnedAccounts,
} from "../src/identity/retire";

/**
 * #559 : le retrait des comptes d'une personne (`retireOwnedAccounts`) fait toutes ses parties, puis
 * lève le premier échec. Quand le retrait de ses connecteurs est allé au bout avec des inscriptions
 * manquées au registre (`notRecorded`, #522), ce nombre se perdait avec l'échec d'une autre partie.
 * Il part désormais avec l'échec, que la route des personnes dit comme tel.
 */

/** Ce que lève `run`, ou rien. */
async function thrownBy(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("#559 : le nombre que le registre a manqué part avec l'échec d'une autre partie", () => {
  test("les comptes reliés échouent : l'échec part avec le nombre, et le nomme", async () => {
    const failure = new Error("vault down");
    const error = await thrownBy(() =>
      retireOwnedAccounts({
        plugins: async () => ({ retired: 2, notRecorded: 1 }),
        identities: async () => {
          throw failure;
        },
      }),
    );

    expect(error).toBeInstanceOf(RetirementNotRecordedError);
    expect((error as RetirementNotRecordedError).notRecorded).toBe(1);
    expect((error as Error).cause).toBe(failure);
    // Le retrait par l'annuaire écrit `String(error)` au journal du serveur : l'échec et le nombre.
    expect(String(error)).toContain("vault down");
    expect(String(error)).toContain("1 of the connector retirements");
  });

  test("les Recorders échouent aussi : les deux échecs partent ensemble, avec le nombre", async () => {
    const identities = new Error("vault down");
    const recorders = new Error("recorder unreachable");
    const error = await thrownBy(() =>
      retireOwnedAccounts({
        plugins: async () => ({ retired: 3, notRecorded: 2 }),
        identities: async () => {
          throw identities;
        },
        recorders: async () => {
          throw recorders;
        },
      }),
    );

    expect(error).toBeInstanceOf(RetirementNotRecordedError);
    expect((error as RetirementNotRecordedError).notRecorded).toBe(2);
    const cause = (error as Error).cause;
    expect(cause).toBeInstanceOf(AggregateError);
    expect((cause as AggregateError).errors).toEqual([identities, recorders]);
    expect(String(error)).toContain("vault down");
    expect(String(error)).toContain("recorder unreachable");
  });

  test("un registre qui n'a rien manqué : l'échec part tel quel, comme avant", async () => {
    const failure = new Error("vault down");
    const error = await thrownBy(() =>
      retireOwnedAccounts({
        plugins: async () => ({ retired: 2 }),
        identities: async () => {
          throw failure;
        },
      }),
    );

    expect(error).toBe(failure);
  });

  test("le message ne porte ni la requête ni ses valeurs d'un échec de la base", async () => {
    // La forme que drizzle donne à un échec de requête : `query` et `params` sur l'erreur.
    const failure = Object.assign(
      new Error(
        "Failed query: update identity_links set credential_id = $1\nparams: secret-credential-id",
      ),
      {
        query: "update identity_links set credential_id = $1",
        params: ["secret-credential-id"],
      },
    );
    const error = await thrownBy(() =>
      retireOwnedAccounts({
        plugins: async () => ({ retired: 1, notRecorded: 1 }),
        identities: async () => {
          throw failure;
        },
      }),
    );

    expect(error).toBeInstanceOf(RetirementNotRecordedError);
    expect(String(error)).not.toContain("secret-credential-id");
    expect(String(error)).not.toContain("update identity_links");
  });
});
