// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { canonicalKey, readKey } from "./touches";

/**
 * Escouade (#998) : le nom d'une touche tel que la porte des validations la lit, celui que voient les
 * règles d'action et le registre.
 */
const NOMS: readonly (readonly [string, string])[] = [
  ["Enter", "Enter"],
  ["NumpadEnter", "Enter"],
  ["\n", "Enter"],
  ["\r", "Enter"],
  [" ", "Space"],
  ["Space", "Space"],
  ["ControlLeft+Enter", "Control+Enter"],
  ["ctrl+Enter", "Control+Enter"],
  ["ControlOrMeta+Enter", "Control+Enter"],
  ["Cmd+\n", "Meta+Enter"],
  ["Option+Space", "Alt+Space"],
  ["ShiftRight+Enter", "Shift+Enter"],
  // Les touches tenues dans un seul ordre, chacune une fois.
  ["Shift+Alt+Meta+Control+k", "Control+Meta+Alt+Shift+k"],
  ["Control+Ctrl+Enter", "Control+Enter"],
  // Une touche ordinaire garde son nom, sa casse et le signe plus.
  ["a", "a"],
  ["Shift+A", "Shift+A"],
  ["Shift++", "Shift++"],
  ["+", "+"],
  ["Tab", "Tab"],
  ["ControlLeft", "Control"],
  ["", ""],
  // Une combinaison illisible garde l'ordre de ses parties.
  ["Tab+NumpadEnter", "Tab+Enter"],
  ["Enter+a", "Enter+a"],
  ["a+ControlLeft+\n", "a+Control+Enter"],
  [" +a", "Space+a"],
  ["++", "++"],
];

describe("le nom d'une touche, tel que la porte la lit (#998)", () => {
  test.each(NOMS.map(([key, name]) => [key, name]))("%j : %j", (key, name) => {
    expect(canonicalKey(key)).toBe(name);
    // Une ligne du registre se relit comme elle a été écrite.
    expect(canonicalKey(name)).toBe(name);
    expect(readKey(name).unreadable).toBe(readKey(key).unreadable);
    expect(readKey(name).held).toEqual(readKey(key).held);
  });
});
