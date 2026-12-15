// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { Database } from "../src/db/client";

test("deux homonymes de la même installation gardent leur numéro quel que soit l'ordre SQL (#1055)", async () => {
  const commun = {
    name: "Veille",
    catalogueEntryId: "equipe",
    catalogueVersion: 1,
    installId: "installation",
    installation: 123,
    visibility: "public",
    hiddenAt: null,
    deletedAt: null,
    configuration: {},
    type: "built_in",
  };
  const a = { ...commun, id: "agent_a" };
  const b = { ...commun, id: "agent_b" };
  // Seul l'ordre des lignes de la jointure change entre les deux lectures.
  for (const lignes of [
    [a, b],
    [b, a],
  ]) {
    const requete = {
      from: () => requete,
      innerJoin: () => requete,
      leftJoin: () => requete,
      where: () => [...lignes],
    };
    const db = { select: () => requete } as unknown as Database;
    const profils = await createAgentProfileStore(db, undefined).list({
      id: "personne",
      role: "user",
    });
    expect(profils.map((p) => p.id)).toEqual(lignes.map((p) => p.id));
    expect(
      Object.fromEntries(profils.map((p) => [p.id, p.rangCatalogue])),
    ).toEqual({
      agent_a: 1,
      agent_b: 2,
    });
  }
});
