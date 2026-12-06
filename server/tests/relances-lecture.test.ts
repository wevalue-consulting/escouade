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

describe("une lecture arrêtée (Stop) n'est pas relancée (#350)", () => {
  test("une réponse passagère, l'appel arrêté pendant la lecture : un seul essai, la réponse rendue telle quelle", async () => {
    const stop = new AbortController();
    let lectures = 0;
    const passagere = { text: "The request timed out.", isError: true };
    const reponse = await withReadRetries(
      async () => {
        lectures++;
        stop.abort();
        return passagere;
      },
      sansAttente,
      stop.signal,
    );
    expect(lectures).toBe(1);
    expect(reponse).toBe(passagere);
  });

  test("une erreur passagère, l'appel arrêté pendant la lecture : un seul essai, l'erreur rendue telle quelle", async () => {
    const stop = new AbortController();
    let lectures = 0;
    const panne = Object.assign(new Error("socket hang up"), {
      code: "ECONNRESET",
    });
    await expect(
      withReadRetries(
        async () => {
          lectures++;
          stop.abort();
          throw panne;
        },
        sansAttente,
        stop.signal,
      ),
    ).rejects.toBe(panne);
    expect(lectures).toBe(1);
    // Elle n'a pas été essayée trois fois, et ne le dit pas.
    expect(panne.message).toBe("socket hang up");
  });

  test("l'appel arrêté pendant l'attente : l'attente est abrégée, et rien n'est relancé", async () => {
    const stop = new AbortController();
    let lectures = 0;
    const reponse = await withReadRetries(
      async () => {
        lectures++;
        return { text: "429 Too Many Requests", isError: true };
      },
      // Une attente qui ne finirait jamais : seul l'arrêt de l'appel en sort.
      () => {
        stop.abort();
        return new Promise(() => {});
      },
      stop.signal,
    );
    expect(lectures).toBe(1);
    expect(reponse.text).toBe("429 Too Many Requests");
  });

  test("sans arrêt, le signal ne change rien : trois essais", async () => {
    const stop = new AbortController();
    let lectures = 0;
    await withReadRetries(
      async () => {
        lectures++;
        return { text: "The request timed out.", isError: true };
      },
      sansAttente,
      stop.signal,
    );
    expect(lectures).toBe(3);
  });
});
