// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { approvalEffectOf, intentOf } from "../src/computer/gateway";
import {
  type ActionPolicy,
  evaluateActionPolicy,
} from "../src/computer/policy";
import { contextFromAuditPayload } from "../src/computer/policy-dry-run";

/**
 * Escouade (#998) : les règles d'action et le registre voient la touche et l'intention que lit la
 * porte des validations (`readKey`, `shared/touches.ts`). Une combinaison illisible a son intention,
 * `unreadable_key`, et une règle sur `activate` ou sur `type` l'arrête aussi. La passerelle entière :
 * `touche-envoi-focus.test.ts` ; le filtre du registre : `audit-payload-filters.integration.test.ts`.
 */

const ILLISIBLES = [
  "Enter+a",
  "Tab+Enter",
  "AltGraph+Enter",
  "a+b",
  "Enter+",
  "++Enter",
];

/** L'action telle qu'une ligne du registre la rejuge : la passerelle lie les mêmes champs. */
const presse = (key: string, more: Record<string, unknown> = {}) => {
  const context = contextFromAuditPayload({
    action: "computer_key",
    bot: "b",
    key,
    ...more,
  });
  if (!context) throw new Error("ligne sans action");
  return context;
};
const politique = (
  deny: string[],
  allow: string[] = ["true"],
): ActionPolicy => ({ mode: "enforce", deny, allow });
const passe = (policy: ActionPolicy, key: string) =>
  evaluateActionPolicy(policy, presse(key)).allowed;

describe("l'intention d'une touche", () => {
  test("une combinaison illisible a la sienne, et change quelque chose", () => {
    for (const key of ILLISIBLES)
      expect([key, intentOf("computer_key", key)]).toEqual([
        key,
        "unreadable_key",
      ]);
    expect(approvalEffectOf("unreadable_key")).toBe("write");
  });

  test("Entrée et Espace activent, sous chaque nom tenu", () => {
    for (const key of [
      "Enter",
      "\n",
      "NumpadEnter",
      " ",
      "ControlLeft+Enter",
      "ShiftRight+Space",
      "Cmd+\r",
    ])
      expect([key, intentOf("computer_key", key)]).toEqual([key, "activate"]);
    for (const key of ["a", "Tab", "Shift++", "Control+c", "ControlLeft"])
      expect([key, intentOf("computer_key", key)]).toEqual([key, "type"]);
    expect(intentOf("computer_type", undefined)).toBe("type");
  });
});

describe("une règle sur le nom de la touche", () => {
  test("écrite pour le nom simple, elle voit tous les noms", () => {
    const policy = politique(['key == "Control+Enter"']);
    for (const key of [
      "Control+Enter",
      "ControlLeft+Enter",
      "ctrl+Enter",
      "ControlOrMeta+\n",
    ])
      expect([key, passe(policy, key)]).toEqual([key, false]);
    for (const key of ["Enter", "Meta+Enter", "Control+a"])
      expect([key, passe(policy, key)]).toEqual([key, true]);
  });

  test("écrite avant pour le nom de l'appel, elle tient toujours", () => {
    expect(
      passe(politique(['key == "ControlLeft+Enter"']), "ControlLeft+Enter"),
    ).toBe(false);
    expect(passe(politique(['key == "NumpadEnter"']), "NumpadEnter")).toBe(
      false,
    );
  });

  test("une exception de la règle `allow` ne s'évite pas par un autre nom", () => {
    const policy = politique([], ['key != "Control+Enter"']);
    expect(passe(policy, "ControlLeft+Enter")).toBe(false);
    expect(passe(policy, "Control+a")).toBe(true);
  });
});

describe("une combinaison illisible devant les règles", () => {
  test("une règle qui la nomme l'arrête, et elle seule", () => {
    const policy = politique(['intent == "unreadable_key"']);
    for (const key of ILLISIBLES)
      expect([key, passe(policy, key)]).toEqual([key, false]);
    for (const key of ["Enter", "a", "ControlLeft+Enter"])
      expect([key, passe(policy, key)]).toEqual([key, true]);
  });

  test("une règle qui refuse d'activer ou de taper l'arrête aussi, sans arrêter le reste", () => {
    for (const intent of ["activate", "type"]) {
      const policy = politique([`intent == "${intent}"`]);
      for (const key of ILLISIBLES)
        expect([intent, key, passe(policy, key)]).toEqual([intent, key, false]);
    }
    expect(passe(politique(['intent == "navigate"']), "Tab+Enter")).toBe(true);
  });

  test("elle passe seulement si les règles la laissent passer sous chaque lecture", () => {
    expect(passe(politique([], ['intent == "type"']), "Enter+a")).toBe(false);
    expect(
      passe(politique([], ['intent == "unreadable_key"']), "Enter+a"),
    ).toBe(false);
    expect(
      passe(
        politique([], ['intent in ["type", "activate", "unreadable_key"]']),
        "Enter+a",
      ),
    ).toBe(true);
  });

  test("à l'essai (`dry-run`), elle est comptée refusée et part quand même", () => {
    expect(
      evaluateActionPolicy(
        { ...politique(['intent == "activate"']), mode: "dry-run" },
        presse("Tab+Enter"),
      ),
    ).toMatchObject({ allowed: false, forward: true });
  });
});

describe("une ligne du registre se rejuge comme la passerelle a jugé", () => {
  test("une ligne d'avant #998 garde la touche de l'appel, une ligne d'après porte les deux noms", () => {
    const avant = presse("ControlLeft+Enter");
    const apres = presse("Control+Enter", { keyAsCalled: "ControlLeft+Enter" });
    expect(avant).toEqual(apres);
    expect(avant).toMatchObject({
      intent: "activate",
      key: "Control+Enter",
      keyAsCalled: "ControlLeft+Enter",
    });
  });

  test("le nom de l'appel n'est pas un champ qu'une règle peut nommer", () => {
    // Un `deny` qui nomme un champ inconnu refuse : il ne passe pas pour une règle qui s'applique.
    expect(passe(politique(['keyAsCalled == "x"']), "ControlLeft+Enter")).toBe(
      false,
    );
    expect(
      passe(politique([], ['keyAsCalled != "x"']), "ControlLeft+Enter"),
    ).toBe(false);
  });
});
