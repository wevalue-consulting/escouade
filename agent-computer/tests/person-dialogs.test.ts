// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/** Escouade (#1970) : à quel écran part l'avis d'une boîte de dialogue, et quand il s'oublie. Sans navigateur. */
import { describe, expect, test } from "bun:test";
import { MAX_DIALOGS } from "../src/dialogs";
import {
  createPersonDialogs,
  type PersonDialogsMessage,
} from "../src/person-dialogs";

function banc() {
  const etat = { main: "alice" as string | undefined, ouvert: true };
  const partis: [string, PersonDialogsMessage][] = [];
  const dialogs = createPersonDialogs<string>({
    hold: () => etat.main,
    send: (screen, message) => {
      if (etat.ouvert) partis.push([screen, message]);
      return etat.ouvert;
    },
    groupedMs: 5,
  });
  const ouvre = (text: string) => dialogs.opened("confirm", text)("cancelled");
  return { etat, partis, dialogs, ouvre, attend: () => Bun.sleep(25) };
}
const boite = (text: string, answer = "cancelled") => ({
  kind: "confirm",
  text,
  answer,
});

describe("l'avis d'une boîte de dialogue, pour la personne qui a la main", () => {
  test("il part à l'écran qui a agi, une fois ; avant, il attend", async () => {
    const { dialogs, ouvre, partis, attend } = banc();
    ouvre("Envoyer ?");
    await attend();
    expect(partis).toEqual([]);
    dialogs.acted("écran");
    await attend();
    dialogs.acted("écran");
    await attend();
    expect(partis).toEqual([
      ["écran", { type: "page-dialogs", dialogs: [boite("Envoyer ?")] }],
    ] as never);
    ouvre("Encore ?");
    await attend();
    expect(partis).toHaveLength(2);
  });

  test("la main change : ni l'avis ni l'écran d'avant ne servent à la suivante", async () => {
    const { etat, dialogs, ouvre, partis, attend } = banc();
    dialogs.acted("écran d'alice");
    ouvre("Pour Alice ?");
    etat.main = "bob";
    await attend();
    ouvre("Pour Bob ?");
    await attend();
    expect(partis).toEqual([]);
    dialogs.acted("écran de bob");
    await attend();
    expect(partis).toMatchObject([
      ["écran de bob", { dialogs: [boite("Pour Bob ?")] }],
    ]);
    // Répondue après que la main a été rendue : plus personne à qui la dire.
    const settled = dialogs.opened("confirm", "Trop tard ?");
    etat.main = undefined;
    settled("cancelled");
    ouvre("Au collègue IA ?");
    await attend();
    expect(partis).toHaveLength(1);
  });

  test("un écran parti : l'avis est gardé pour le suivant de la même personne", async () => {
    const { etat, dialogs, ouvre, partis, attend } = banc();
    dialogs.acted("fermé");
    etat.ouvert = false;
    ouvre("Envoyer ?");
    await attend();
    etat.ouvert = true;
    dialogs.acted("rouvert");
    await attend();
    expect(partis).toMatchObject([
      ["rouvert", { dialogs: [boite("Envoyer ?")] }],
    ]);
  });

  test("en boucle : un message, borné ; une réponse qui échoue se dit", async () => {
    const { dialogs, ouvre, partis, attend } = banc();
    dialogs.acted("écran");
    dialogs.opened("confirm", "Bloquée ?")("failed");
    for (let tour = 0; tour < 200; tour++) ouvre(`n${tour % 10}`);
    await attend();
    expect(partis).toHaveLength(1);
    expect(partis[0]?.[1].dialogs).toHaveLength(MAX_DIALOGS);
    expect(partis[0]?.[1].dialogs[0]).toMatchObject(
      boite("Bloquée ?", "failed"),
    );
    expect(partis[0]?.[1].moreDialogs).toBe(true);
  });

  test("la réponse d'un geste ne dit que les boîtes ouvertes pendant lui", () => {
    const { dialogs, ouvre } = banc();
    ouvre("Avant ?");
    dialogs.gestureStarts();
    expect(dialogs.gestureReport()).toEqual({});
    ouvre("Pendant ?");
    expect(dialogs.gestureReport()).toEqual({
      dialogs: [boite("Pendant ?")],
    } as never);
    expect(dialogs.gestureReport()).toEqual({});
  });
});
