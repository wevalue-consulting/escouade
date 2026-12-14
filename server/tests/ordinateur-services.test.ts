// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { canUseComputer } from "../src/agents/computer-access";
import { isolationState } from "../src/agents/isolation";

const titulaire = { id: "titulaire", role: "user" } as const;
const collegue = { id: "collegue", role: "user" } as const;
const admin = { id: "administration", role: "admin" } as const;
const prive = {
  ownerUserId: titulaire.id,
  visibility: "private",
  isolated: true,
};
const publie = { ...prive, published: true };
const publicIsole = { ...prive, visibility: "public" };

describe("le poste d'un collègue IA sur une instance à services", () => {
  test("le poste isolé privé appartient à la personne qui a créé le collègue IA", () => {
    expect(canUseComputer(prive, titulaire, true)).toBe(true);
    expect(canUseComputer(prive, admin, true)).toBe(false);
    expect(canUseComputer(prive, collegue, true)).toBe(false);
    expect(isolationState(prive, true, true, true).isolationActive).toBe(true);
  });

  test("public ou publié, le collègue coché travaille sur le poste de chaque personne admise", () => {
    for (const profile of [publicIsole, publie]) {
      for (const personne of [titulaire, collegue, admin]) {
        expect(canUseComputer(profile, personne, true)).toBe(true);
      }
      expect(isolationState(profile, true, true, true)).toEqual({
        isolationActive: false,
        isolationOffReason: "services",
      });
      expect(profile.isolated).toBe(true);
    }
    expect(canUseComputer(null, collegue, true)).toBe(false);
  });

  test("l'instance historique garde ses droits et l'interrupteur du propriétaire", () => {
    expect(canUseComputer(prive, admin)).toBe(true);
    expect(canUseComputer(publie, collegue)).toBe(false);
    expect(isolationState(publicIsole, true, true)).toEqual({
      isolationActive: true,
      isolationOffReason: null,
    });
    expect(isolationState(prive, true, false).isolationOffReason).toBe("admin");
  });
});
