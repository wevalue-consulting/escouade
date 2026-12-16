// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { decritParSonZod } from "../src/copilotkit/descriptions-parametres";

/**
 * Escouade (#1704) : ce que `decritParSonZod` remplace, et ce qu'il laisse au SDK. Le chemin d'un
 * tour, jusqu'au corps envoyé au modèle, est tenu par `server/tests/descriptions-parametres.test.ts`.
 */

const parametres = () =>
  z
    .object({
      sujet: z.string().max(120).describe("Ce qu'il faut surveiller."),
    })
    .strict();

describe("decritParSonZod", () => {
  test("un schéma de ce zod : une copie dont la conversion garde les descriptions, l'original intact", () => {
    const original = parametres();
    const copie = decritParSonZod(original);
    expect(copie).not.toBe(original);
    expect(original._zod.toJSONSchema).toBeUndefined();
    const ecrit = copie._zod.toJSONSchema?.() as
      | { properties: Record<string, { description?: string }> }
      | undefined;
    expect(ecrit).toEqual(
      z.toJSONSchema(original, { target: "draft-7", io: "input" }),
    );
    expect(ecrit?.properties.sujet?.description).toBe(
      "Ce qu'il faut surveiller.",
    );
    // La même validation.
    expect(copie.safeParse({ sujet: "x".repeat(121) }).success).toBe(false);
    expect(copie.safeParse({ sujet: "Le compte rendu" }).success).toBe(true);
  });

  test("un schéma d'une autre copie de zod 4 (le zod/v4 de zod 3.25) est laissé au SDK", () => {
    const autre = parametres();
    Object.assign(autre._zod, {
      version: { major: 4, minor: 0, patch: 0 },
    });
    expect(decritParSonZod(autre)).toBe(autre);
  });

  test("ce qui n'est pas un schéma de zod 4 passe tel quel", () => {
    const json = { type: "object", properties: {} };
    expect(decritParSonZod(json)).toBe(json);
    expect(decritParSonZod(undefined)).toBeUndefined();
  });

  test("un schéma que zod ne sait pas écrire : la méthode ne rend rien, et le SDK convertit comme avant", () => {
    const copie = decritParSonZod(z.object({ quand: z.date() }));
    expect(copie._zod.toJSONSchema?.()).toBeUndefined();
  });
});
