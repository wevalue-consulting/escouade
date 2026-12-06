// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#364, revue de la PR 382) : `withdrawalRevocationAsSaid` quand le coffre ne se lit pas.
 *
 * Un 200 de Notion ne dit révoqué que le jeton du client d'aujourd'hui, et c'est le coffre qui le dit
 * (`grantIssuedToTodaysClient`). Si sa lecture échoue, le registre doit dire le doute
 * (`client_unverified`), pas « révoqué » : c'est le seul chemin où une régression le ferait dire à
 * tort, sans bruit. Le cas où la lecture réussit est éprouvé contre la base
 * (`revocation-retrait-google-notion.integration.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import type { Database } from "../src/db/client";
import { withdrawalRevocationAsSaid } from "../src/plugins/plugin-store/grant-client";

/** Une base dont chaque lecture échoue, et qui compte les lectures tentées. */
function unreadableVault(how: "rejects" | "throws") {
  let reads = 0;
  const failure = new Error("coffre injoignable");
  const query: Record<string, unknown> = {};
  for (const step of ["from", "where", "orderBy"]) query[step] = () => query;
  // La lecture de la ligne du jeton finit par `limit(1)` : c'est elle que la base refuse.
  query.limit = () => Promise.reject(failure);
  const database = {
    select: () => {
      reads += 1;
      if (how === "throws") throw failure;
      return query;
    },
  } as unknown as Database;
  return { database, reads: () => reads };
}

const ACCEPTED = { vendorRevocationRequested: true } as const;

describe("un 200 de Notion quand le coffre ne se lit pas", () => {
  for (const how of ["rejects", "throws"] as const) {
    test(`la lecture ${how === "rejects" ? "rejetée" : "qui lève"} vaut le doute : client_unverified, pas « révoqué »`, async () => {
      const vault = unreadableVault(how);
      const said = await withdrawalRevocationAsSaid(vault.database, {
        serverId: "notion",
        credentialId: "jeton-de-la-personne",
        revocation: ACCEPTED,
      });
      expect(said).toEqual({
        vendorRevocationRequested: false,
        revocationFailure: "client_unverified",
      });
      expect(vault.reads()).toBeGreaterThan(0);
    });
  }
});

describe("ce que le coffre n'a pas à dire", () => {
  test("le 200 d'un fournisseur qui ne répond pas 200 pour tout client est gardé, sans lecture", async () => {
    const vault = unreadableVault("rejects");
    const said = await withdrawalRevocationAsSaid(vault.database, {
      serverId: "google-drive",
      credentialId: "jeton-de-la-personne",
      revocation: ACCEPTED,
    });
    expect(said).toEqual(ACCEPTED);
    expect(vault.reads()).toBe(0);
  });

  test("une révocation refusée par Notion reste refusée, sans lecture", async () => {
    const vault = unreadableVault("rejects");
    const refused = {
      vendorRevocationRequested: false,
      revocationFailure: "status_400",
    } as const;
    const said = await withdrawalRevocationAsSaid(vault.database, {
      serverId: "notion",
      credentialId: "jeton-de-la-personne",
      revocation: refused,
    });
    expect(said).toEqual(refused);
    expect(vault.reads()).toBe(0);
  });
});
