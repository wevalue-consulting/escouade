// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { transientAnswer, withReadRetries } from "../src/plugins/transient";

/**
 * Les relances d'une lecture (`plugins/transient.ts`) : une réponse d'erreur dont les mots disent une
 * panne passagère est relancée, une réponse marquée `definitive` jamais, quoi que dise son texte
 * (#111 : un refus de lecture de PDF nomme le fichier, et « timeout.pdf » faisait lire trois fois).
 */

const sansAttente = async () => {};

describe("les relances d'une lecture", () => {
  test("une réponse d'erreur qui dit « timeout » est relancée, jusqu'à trois fois", async () => {
    let lectures = 0;
    const reponse = await withReadRetries(async () => {
      lectures++;
      return { text: "The request timed out.", isError: true };
    }, sansAttente);
    expect(lectures).toBe(3);
    expect(reponse.isError).toBe(true);
  });

  test("un refus définitif n'est jamais relancé, même s'il dit « timeout »", async () => {
    let lectures = 0;
    const refus = {
      text: "Escouade n'a pas lu « timeout.pdf » : ce PDF est protégé par un mot de passe.",
      isError: true,
      definitive: true as const,
    };
    expect(
      await withReadRetries(async () => {
        lectures++;
        return refus;
      }, sansAttente),
    ).toBe(refus);
    expect(lectures).toBe(1);
    expect(transientAnswer(refus)).toBe(false);
    expect(transientAnswer({ ...refus, definitive: undefined })).toBe(true);
  });
});
