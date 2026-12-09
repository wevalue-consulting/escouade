// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#815) : une touche sans ref que le serveur a jugée sur l'élément qui avait le focus n'est
 * pressée que si cet élément l'a toujours. La règle, sans navigateur ; `touche-focus-computer.test.ts`
 * la joue dans un vrai Chromium.
 */
import { describe, expect, test } from "bun:test";
import { FOCUS_MOVED, focusedRefOf, holdsFocus } from "../src/focused-key";

/**
 * Un élément et son document, tels que `holdsFocus` les lit dans la page. `shadow` : l'élément est
 * dans la racine fantôme d'un composant web ; l'élément actif du document est alors l'hôte du
 * composant, et celui de la racine, l'élément de la racine qui a le focus.
 */
function element(options: {
  active: boolean;
  documentHasFocus: boolean;
  shadow?: boolean;
}) {
  const node = {} as { ownerDocument: unknown; getRootNode: () => unknown };
  const host = {};
  const ownerDocument = {
    activeElement: options.shadow ? host : options.active ? node : {},
    hasFocus: () => options.documentHasFocus,
  };
  const root = options.shadow
    ? { activeElement: options.active ? node : {}, host }
    : ownerDocument;
  node.ownerDocument = ownerDocument;
  node.getRootNode = () => root;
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

  test("in a web component, it is its shadow root's active element, not its document's, that says so (#834)", () => {
    // The document's active element is the component's host: a field inside it that holds the
    // focus would pass for having lost it, and the key its card allowed would be refused.
    expect(
      holdsFocus(
        element({ active: true, documentHasFocus: true, shadow: true }),
      ),
    ).toBe(true);
    expect(
      holdsFocus(
        element({ active: false, documentHasFocus: true, shadow: true }),
      ),
    ).toBe(false);
    expect(
      holdsFocus(
        element({ active: true, documentHasFocus: false, shadow: true }),
      ),
    ).toBe(false);
  });

  test("the refusal tells the Bot what to do next", () => {
    expect(FOCUS_MOVED).toContain("Take a new snapshot");
  });
});
