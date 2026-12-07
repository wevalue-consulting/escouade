// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  createEcartDeLaPersonne,
  etatDeLAction,
  SansRole,
} from "../src/people/ecart";
import type { Person } from "../src/people/store";

/**
 * Escouade (#645) : la vérification de la personne, sans base. L'essai à deux comptes, avec la base,
 * est dans `cloisonnement-deux-services.integration.test.ts` ; ici, chaque réponse et la panne.
 */
const PERSONNE: Person = {
  id: "u1",
  email: "u1@example.test",
  name: null,
  image: null,
  role: "user",
  providers: [],
  lastSignedInAt: null,
  revoked: false,
  configuredAdmin: false,
};

function verification(options: {
  person?: Person | undefined;
  actorFor?: () => Promise<never> | Promise<{ id: string; role: "user" }>;
}) {
  const lus: string[] = [];
  const ecart = createEcartDeLaPersonne({
    people: {
      find: async (userId) => {
        lus.push(`find:${userId}`);
        return "person" in options ? options.person : PERSONNE;
      },
    },
    actorFor: async (userId) => {
      lus.push(`actorFor:${userId}`);
      return options.actorFor
        ? options.actorFor()
        : { id: userId, role: "user" };
    },
  });
  return { ecart, lus };
}

describe("#645 : la vérification de la personne", () => {
  test("une personne présente, avec un rôle : rien ne l'écarte, et les deux lectures sont faites", async () => {
    const { ecart, lus } = verification({});
    expect(await ecart("u1")).toBeNull();
    expect(lus).toEqual(["find:u1", "actorFor:u1"]);
  });

  test("une personne retirée est écartée, sans lire son rôle", async () => {
    const { ecart, lus } = verification({
      person: { ...PERSONNE, revoked: true },
    });
    expect(await ecart("u1")).toBe("person_removed");
    expect(lus).toEqual(["find:u1"]);
  });

  test("une personne absente est écartée", async () => {
    const { ecart } = verification({ person: undefined });
    expect(await ecart("u1")).toBe("person_removed");
  });

  test("une personne sans rôle est écartée", async () => {
    const { ecart } = verification({
      actorFor: async () => {
        throw new SansRole("A routine requires an authorized owner.");
      },
    });
    expect(await ecart("u1")).toBe("no_role");
  });

  // Revue de la PR 662 : lue comme « pas de rôle », une panne clôturait pour de bon une décision.
  test("une panne de la lecture du rôle n'est pas une réponse : elle remonte", async () => {
    const { ecart } = verification({
      actorFor: async () => {
        throw new Error("la base ne répond pas");
      },
    });
    await expect(ecart("u1")).rejects.toThrow("la base ne répond pas");
  });

  test("ce qu'est devenue l'action validée, lu sur la demande", () => {
    const consommee = new Date();
    expect(etatDeLAction({ consumedAt: null, result: null })).toBe("pas-faite");
    expect(
      etatDeLAction({
        consumedAt: null,
        result: { content: "Not done: refused.", error: "Not done: refused." },
      }),
    ).toBe("pas-faite");
    expect(
      etatDeLAction({ consumedAt: consommee, result: { content: "Envoyé." } }),
    ).toBe("faite");
    expect(etatDeLAction({ consumedAt: consommee, result: null })).toBe(
      "peut-etre",
    );
    expect(
      etatDeLAction({
        consumedAt: consommee,
        result: { content: "timeout", error: "timeout" },
      }),
    ).toBe("peut-etre");
  });
});
