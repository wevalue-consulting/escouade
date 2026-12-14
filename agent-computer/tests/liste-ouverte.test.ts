// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#835, relevé par la revue de la PR 833) : Entrée sur une liste déroulante native ouverte
 * devient Échap, sous tous les noms qu'elle a (`keyForOpenList`, dropdown-list.ts).
 *
 * Entrée sur la liste ouverte valide l'option qu'elle surligne, et remet le choix que le collègue IA
 * vient de taper à l'ancienne valeur. Seule la touche exacte `"Enter"` devenait Échap : `\n` et `\r`,
 * que Playwright presse comme Entrée, et `NumpadEnter` passaient telles quelles. La règle, sans
 * navigateur ; `headed-browser.test.ts` la joue dans un vrai Chromium.
 */
import { describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { ENTER_NAMES } from "../../shared/touches";
import { keyForOpenList } from "../src/dropdown-list";

/** Une page dont la liste déroulante est ouverte ou non, et ce qu'on lui a demandé. */
function page(open: boolean) {
  const asked = { frames: 0, element: 0 };
  const target = {
    frames: () => {
      asked.frames += 1;
      return [{ evaluate: async () => open }];
    },
  } as unknown as Page;
  const element = {
    evaluate: async () => {
      asked.element += 1;
      return open;
    },
  } as unknown as Locator;
  return { target, element, asked };
}

const ENTREES = ["Enter", "NumpadEnter", "\n", "\r"];

describe("Entrée sur une liste déroulante ouverte (#835)", () => {
  test.each(ENTREES)(
    "« %j » sur la page, la liste ouverte : Échap, qui garde le choix",
    async (key) => {
      const { target } = page(true);
      expect(await keyForOpenList(target, key)).toBe("Escape");
    },
  );

  test.each(ENTREES)(
    "« %j » sur la liste elle-même, ouverte : Échap",
    async (key) => {
      const { target, element } = page(true);
      expect(await keyForOpenList(target, key, element)).toBe("Escape");
    },
  );

  test.each(ENTREES)(
    "« %j », la liste fermée : la touche telle quelle",
    async (key) => {
      const { target, element } = page(false);
      expect(await keyForOpenList(target, key)).toBe(key);
      expect(await keyForOpenList(target, key, element)).toBe(key);
    },
  );

  test("une autre touche part telle quelle, sans que la page soit interrogée", async () => {
    for (const key of [
      "ArrowDown",
      "Escape",
      "Tab",
      "a",
      "Shift+Enter",
      "Control+Enter",
      "enter",
    ]) {
      const { target, element, asked } = page(true);
      expect(await keyForOpenList(target, key)).toBe(key);
      expect(await keyForOpenList(target, key, element)).toBe(key);
      expect(asked).toEqual({ frames: 0, element: 0 });
    }
  });

  // Escouade (#978) : les noms d'Entrée sont ceux que lit la porte des validations
  // (`shared/touches.ts`), et une touche tenue sous un autre nom passe telle quelle, comme sous son
  // nom simple.
  test("une touche tenue sous un autre nom passe telle quelle, comme sous son nom simple (#978)", async () => {
    for (const key of [
      "ShiftLeft+Enter",
      "ShiftRight+\n",
      "ControlLeft+Enter",
      "ControlOrMeta+NumpadEnter",
      "MetaRight+\r",
      "AltLeft+Enter",
      "Enter+a",
    ]) {
      const { target, element, asked } = page(true);
      expect(await keyForOpenList(target, key)).toBe(key);
      expect(await keyForOpenList(target, key, element)).toBe(key);
      expect(asked).toEqual({ frames: 0, element: 0 });
    }
  });

  test("Entrée se lit sous les noms de `shared/touches.ts`, ceux de la porte des validations (#978)", async () => {
    for (const key of ENTER_NAMES) {
      const { target } = page(true);
      expect(await keyForOpenList(target, key)).toBe("Escape");
    }
    expect([...ENTER_NAMES].sort()).toEqual([...ENTREES].sort());
  });
});
