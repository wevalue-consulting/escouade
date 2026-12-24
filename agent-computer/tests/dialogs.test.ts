// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/** Escouade (#1970) : toute boîte de dialogue reçoit sa réponse, et ce qu'on en garde est borné. Sans navigateur. */
import { describe, expect, test } from "bun:test";
import { createDialogs, dialogText, MAX_DIALOGS } from "../src/dialogs";

/** Un faux contexte de navigateur, qui ouvre une boîte à la demande. */
function banc(botIsDriving?: () => boolean) {
  let listener: ((dialog: never) => void) | undefined;
  let ecoutes = 0;
  const reponses: string[] = [];
  const dialogs = createDialogs(botIsDriving ? { botIsDriving } : {});
  const context = {
    on: (event: string, heard: typeof listener) => {
      expect(event).toBe("dialog");
      ecoutes++;
      listener = heard;
    },
  } as never;
  dialogs.watch(context);
  dialogs.watch(context);
  expect(ecoutes).toBe(1);
  return {
    dialogs,
    reponses,
    ouvre: (type: string, message = "", echec = false) => {
      const repond = (sens: string) => async () => {
        reponses.push(`${type} ${sens}`);
        if (echec) throw new Error("Target closed");
      };
      listener?.({
        type: () => type,
        message: () => message,
        accept: repond("accepté"),
        dismiss: repond("annulé"),
      } as never);
    },
  };
}

describe("les boîtes de dialogue d'un collègue IA", () => {
  test("la réponse est celle de Playwright sans écouteur, un genre inconnu compris, et se dit une fois", () => {
    const { dialogs, reponses, ouvre } = banc();
    expect(dialogs.report()).toEqual({});
    for (const type of ["alert", "confirm", "prompt", "beforeunload", "autre"])
      ouvre(type, type);
    expect(reponses).toEqual([
      "alert annulé",
      "confirm annulé",
      "prompt annulé",
      "beforeunload accepté",
      "autre annulé",
    ]);
    expect(dialogs.report()).toEqual({
      dialogs: [
        { kind: "alert", text: "alert", answer: "closed" },
        { kind: "confirm", text: "confirm", answer: "cancelled" },
        { kind: "prompt", text: "prompt", answer: "cancelled" },
        { kind: "beforeunload", text: "beforeunload", answer: "left" },
        { kind: "confirm", text: "autre", answer: "cancelled" },
      ],
    });
    expect(dialogs.report()).toEqual({});
  });

  test("en boucle : chacune reçoit sa réponse, et cinq différentes au plus sont gardées", () => {
    const { dialogs, reponses, ouvre } = banc();
    for (let tour = 0; tour < 200; tour++) ouvre("confirm", `n${tour % 10}`);
    expect(reponses).toHaveLength(200);
    const dit = dialogs.report();
    expect(dit.dialogs).toHaveLength(MAX_DIALOGS);
    expect(dit.dialogs?.[0]?.times).toBe(20);
    expect(dit.moreDialogs).toBe(true);
    ouvre("confirm", "après");
    expect(dialogs.report()).not.toHaveProperty("moreDialogs");
  });

  test("la personne aux commandes : la boîte reçoit sa réponse, sans être dite au collègue IA", () => {
    const { dialogs, reponses, ouvre } = banc(() => false);
    ouvre("confirm", "Supprimer ?");
    expect(reponses).toEqual(["confirm annulé"]);
    expect(dialogs.report()).toEqual({});
  });

  test("une réponse qui échoue ne casse rien, et se dit", async () => {
    const { dialogs, ouvre } = banc();
    ouvre("confirm", "Envoyer ?", true);
    await Bun.sleep(1);
    expect(dialogs.report().dialogs).toEqual([
      { kind: "confirm", text: "Envoyer ?", answer: "failed" },
    ]);
  });

  test("le texte tient sur une ligne, sans caractère invisible, et il est borné", () => {
    expect(dialogText(" Envoyer\n\u202e \u0000? ")).toBe("Envoyer ?");
    expect(dialogText("é".repeat(1_000_000))).toBe(`${"é".repeat(500)}…`);
    expect(dialogText("😀".repeat(600)).isWellFormed()).toBe(true);
  });
});
