// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import type { ComputerSeat } from "../src/computer/computer-key";
import {
  preparerDepotSurOrdinateur,
  saveDownloadedFile,
} from "../src/plugins/fichier-ordinateur";

type Options = Parameters<typeof preparerDepotSurOrdinateur>[0];
const demande = {
  actorId: "camille",
  botId: "budget",
  initiator: { kind: "routine" as const, id: "mensuel" },
};
const siege: ComputerSeat = {
  key: { kind: "person", personId: "camille" },
  botId: "budget",
};
const recu = { path: "import-exemple.csv", size: 0, sha256: "exemple" };

function poste(changements: Partial<Options> = {}) {
  const depots: unknown[][] = [];
  const options: Options = {
    gateway: {
      seatFor: async () => siege,
      saveFileToComputer: async (...args) => {
        depots.push(args);
        return recu;
      },
    },
    isolation: "per-person",
    singleUser: false,
    actorFor: async (id) => ({ id, role: "user" }),
    profileFor: async () => ({ ownerUserId: "camille", visibility: "private" }),
    ...changements,
  };
  return { options, depots, preparer: preparerDepotSurOrdinateur(options) };
}

test("un dépôt de tâche programmée utilise le siège et l'initiateur de la personne", async () => {
  const { preparer, depots } = poste();
  const sauver = await preparer(demande);
  const bytes = Uint8Array.of(0, 255, 1);
  expect(await sauver("budget.csv", bytes)).toEqual(recu);
  expect(depots).toEqual([
    [
      siege,
      { id: "camille", userId: "camille", initiator: demande.initiator },
      "budget.csv",
      bytes,
    ],
  ]);
});

test("l'absence de poste, le poste partagé et le droit retiré arrêtent le dépôt", async () => {
  await expect(poste({ gateway: undefined }).preparer(demande)).rejects.toThrow(
    "Aucun ordinateur",
  );
  await expect(
    poste({ isolation: "shared" }).preparer(demande),
  ).rejects.toThrow("réservé");
  const { options } = poste();
  const autreSiege = poste({
    gateway: {
      ...options.gateway!,
      seatFor: async () => ({
        botId: "budget",
        key: { kind: "bot", botId: "budget" },
      }),
    },
  });
  await expect(autreSiege.preparer(demande)).rejects.toThrow("réservé");
  let autorise = false;
  const { preparer, depots } = poste({
    profileFor: async () =>
      autorise ? { ownerUserId: "camille", visibility: "private" } : null,
  });
  await expect(preparer(demande)).rejects.toThrow("ne peut pas utiliser");
  autorise = true;
  const sauver = await preparer(demande);
  autorise = false;
  await expect(sauver("budget.csv", Uint8Array.of(1))).rejects.toThrow(
    "ne peut pas utiliser",
  );
  expect(depots).toBeEmpty();
});

test("une réponse partielle ne produit ni fichier ni empreinte", async () => {
  let depots = 0;
  const connexion = {
    saveFileToComputer: async () => {
      depots++;
      return recu;
    },
  };
  for (const response of [
    new Response("abc", { status: 206 }),
    new Response("abc", { headers: { "content-range": "bytes 0-2/9" } }),
    new Response("abc", { headers: { "content-length": "9" } }),
  ]) {
    expect(
      await saveDownloadedFile(connexion, "budget.csv", response),
    ).toMatchObject({
      isError: true,
      text: expect.stringContaining("incomplet"),
    });
  }
  expect(depots).toBe(0);
  expect(
    (
      await saveDownloadedFile(
        connexion,
        "budget.csv",
        new Response(new Uint8Array(0)),
      )
    ).isError,
  ).toBe(false);
  expect(depots).toBe(1);
});
