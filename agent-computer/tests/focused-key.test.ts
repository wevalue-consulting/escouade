// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#815) : une touche sans ref que le serveur a jugée sur l'élément qui avait le focus n'est
 * pressée que si cet élément l'a toujours. La règle, sans navigateur ; `touche-focus-computer.test.ts`
 * la joue dans un vrai Chromium.
 */
import { describe, expect, test } from "bun:test";
import { FOCUS_MOVED, focusedRefOf, holdsFocus } from "../src/focused-key";

/** Un élément et son document, tels que `holdsFocus` les lit dans la page. */
function element(options: { active: boolean; documentHasFocus: boolean }) {
  const node = {} as { ownerDocument: unknown };
  node.ownerDocument = {
    activeElement: options.active ? node : {},
    hasFocus: () => options.documentHasFocus,
  };
  return node as unknown as Element;
}

describe("the element a refless key was judged on (#815)", () => {
  test("only a key without a ref carries one", () => {
    expect(focusedRefOf({ focused: "e4" })).toBe("e4");
    expect(focusedRefOf({ focused: "e4", ref: "e2" })).toBeUndefined();
    expect(focusedRefOf({ focused: "e4", ref: "" })).toBe("e4");
    expect(focusedRefOf({})).toBeUndefined();
    expect(focusedRefOf({ focused: "" })).toBeUndefined();
    expect(focusedRefOf({ focused: 4 })).toBeUndefined();
  });

  test("it still has focus only when it is its document's active element and the document has focus", () => {
    expect(holdsFocus(element({ active: true, documentHasFocus: true }))).toBe(
      true,
    );
    expect(holdsFocus(element({ active: false, documentHasFocus: true }))).toBe(
      false,
    );
    // Focus in another frame or another window: the element was active, and the key would not
    // reach it.
    expect(holdsFocus(element({ active: true, documentHasFocus: false }))).toBe(
      false,
    );
  });

  test("the refusal tells the Bot what to do next", () => {
    expect(FOCUS_MOVED).toContain("Take a new snapshot");
  });
});
