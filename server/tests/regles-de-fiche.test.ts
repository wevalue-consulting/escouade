// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  COMPORTEMENTS_DE_FICHE,
  RegleDeFicheRefusee,
  regleDeFiche,
  reglesDeFiche,
} from "../src/approvals/regles-de-fiche";
import { RULE_BEHAVIOURS } from "../src/approvals/types";

/*
 * Escouade (#96, spec 02 §1) : la règle qui refuse un élargissement. Une règle de fiche ne peut que
 * demander une validation (`ask`) ou laisser la personne le faire (`hand_off`) ; tout autre
 * comportement, ou un champ qu'une règle de fiche n'a pas, la refuse. La fiche entière est alors
 * écartée (`catalogue-fiches.test.ts`).
 */

const SEULS_ADMIS =
  "Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même.";

function refus(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(RegleDeFicheRefusee);
    return (error as RegleDeFicheRefusee).raison;
  }
  throw new Error("la règle a été admise");
}

describe("ce qu'une règle de fiche peut faire", () => {
  test("ask et hand_off sont admis, effect et scope valent * quand ils manquent", () => {
    expect(
      regleDeFiche(
        { tool_ref: "grist/add_records", behaviour: "ask" },
        "la règle 1",
      ),
    ).toEqual({
      toolRef: "grist/add_records",
      effect: "*",
      scope: "*",
      behaviour: "ask",
    });
    expect(
      regleDeFiche(
        {
          tool_ref: " messagerie/* ",
          effect: "write",
          scope: "*@exemple.fr",
          behaviour: "hand_off",
        },
        "la règle 1",
      ),
    ).toEqual({
      toolRef: "messagerie/*",
      effect: "write",
      scope: "*@exemple.fr",
      behaviour: "hand_off",
    });
  });

  test("seuls ask et hand_off : chaque autre comportement d'une règle d'équipe est refusé", () => {
    expect([...COMPORTEMENTS_DE_FICHE]).toEqual(["ask", "hand_off"]);
    const elargissent = RULE_BEHAVIOURS.filter(
      (behaviour) => behaviour !== "ask" && behaviour !== "hand_off",
    );
    expect(elargissent).toEqual(["allow", "pre_approved"]);
    for (const behaviour of elargissent)
      expect(
        refus(() =>
          regleDeFiche(
            { tool_ref: "grist/add_records", behaviour },
            "la règle 2",
          ),
        ),
      ).toEndWith(SEULS_ADMIS);
  });

  test("allow : la raison est celle que l'écran Catalogue montre", () => {
    expect(
      refus(() =>
        regleDeFiche(
          { tool_ref: "grist/add_records", behaviour: "allow" },
          "la règle 2",
        ),
      ),
    ).toBe(
      "la règle 2 autorise grist/add_records sans validation. Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même.",
    );
  });

  test("pre_approved : refusé aussi, la raison dit quand il laisserait passer", () => {
    expect(
      refus(() =>
        regleDeFiche(
          { tool_ref: "grist/*", behaviour: "pre_approved" },
          "la règle 1",
        ),
      ),
    ).toBe(
      `la règle 1 autorise grist/* sans validation quand la personne l'a demandé dans la conversation. ${SEULS_ADMIS}`,
    );
  });

  test("une valeur à peu près juste est refusée, jamais lue au plus près", () => {
    for (const behaviour of [
      "ASK",
      " ask",
      "ask ",
      "Hand_off",
      "deny",
      true,
      1,
    ])
      expect(
        refus(() =>
          regleDeFiche(
            { tool_ref: "grist/add_records", behaviour },
            "la règle 1",
          ),
        ),
      ).toContain("que le format des fiches n'a pas (ask ou hand_off)");
    expect(
      refus(() =>
        regleDeFiche({ tool_ref: "grist/add_records" }, "la règle 1"),
      ),
    ).toBe(
      `la règle 1 ne dit pas ce qu'elle fait (behaviour : ask ou hand_off). ${SEULS_ADMIS}`,
    );
  });

  test("la raison montre la valeur telle que la fiche l'écrit : une liste reste une liste", () => {
    const raison = (behaviour: unknown) =>
      refus(() =>
        regleDeFiche(
          { tool_ref: "grist/add_records", behaviour },
          "la règle 1",
        ),
      );
    // `[ask]` en YAML : String(["ask"]) dirait « ask », la valeur admise, et la raison se contredirait.
    expect(raison(["ask"])).toBe(
      `la règle 1 a le comportement « ["ask"] », que le format des fiches n'a pas (ask ou hand_off). ${SEULS_ADMIS}`,
    );
    expect(raison({ ask: true })).toBe(
      `la règle 1 a le comportement « {"ask":true} », que le format des fiches n'a pas (ask ou hand_off). ${SEULS_ADMIS}`,
    );
    expect(raison("Hand_off")).toBe(
      `la règle 1 a le comportement « Hand_off », que le format des fiches n'a pas (ask ou hand_off). ${SEULS_ADMIS}`,
    );
    expect(raison(1)).toBe(
      `la règle 1 a le comportement « 1 », que le format des fiches n'a pas (ask ou hand_off). ${SEULS_ADMIS}`,
    );
  });
});

describe("la forme d'une règle de fiche", () => {
  test("un champ qu'une règle de fiche n'a pas est refusé et nommé : bot_id, account, kind", () => {
    for (const champ of ["bot_id", "botId", "account", "kind"])
      expect(
        refus(() =>
          regleDeFiche(
            { tool_ref: "grist/add_records", behaviour: "ask", [champ]: "*" },
            "la règle 1",
          ),
        ),
      ).toStartWith(`la règle 1 porte le champ « ${champ} »`);
  });

  test("tool_ref est exigé, non vide, de 300 caractères au plus ; effect et scope aussi quand ils sont donnés", () => {
    expect(
      refus(() => regleDeFiche({ behaviour: "ask" }, "la règle 1")),
    ).toContain("doit donner tool_ref");
    expect(
      refus(() =>
        regleDeFiche({ tool_ref: "  ", behaviour: "ask" }, "la règle 1"),
      ),
    ).toContain("doit donner tool_ref");
    expect(
      refus(() =>
        regleDeFiche(
          { tool_ref: `grist/${"a".repeat(300)}`, behaviour: "ask" },
          "la règle 1",
        ),
      ),
    ).toContain("de plus de 300 caractères");
    expect(
      refus(() =>
        regleDeFiche(
          { tool_ref: "grist/*", effect: "", behaviour: "ask" },
          "la règle 1",
        ),
      ),
    ).toContain("doit donner effect");
  });

  test("une règle qui n'est pas un objet, ou action_rules qui n'est pas une liste, est refusée", () => {
    expect(refus(() => regleDeFiche("ask", "la règle 1"))).toContain(
      "n'est pas une règle",
    );
    expect(refus(() => reglesDeFiche({ tool_ref: "x" }, null))).toBe(
      "action_rules doit être une liste de règles.",
    );
    expect(reglesDeFiche(undefined, null)).toEqual([]);
  });

  test("les règles sont numérotées dans leur liste, et nommées par leur collègue dans une équipe", () => {
    const regles = [
      { tool_ref: "grist/read_records", behaviour: "ask" },
      { tool_ref: "grist/add_records", behaviour: "allow" },
    ];
    expect(refus(() => reglesDeFiche(regles, null))).toStartWith(
      "la règle 2 autorise grist/add_records",
    );
    expect(
      refus(() => reglesDeFiche(regles, "Suivi des subventions")),
    ).toStartWith(
      "la règle 2 de « Suivi des subventions » autorise grist/add_records",
    );
  });
});
