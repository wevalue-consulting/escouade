// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { listTools as messagerie } from "../src/plugins/messagerie";
import { listTools as outlook } from "../src/plugins/microsoft-graph";

/** #2172 : corriger un compte rendu déjà en brouillon en ajoute un second ; le collègue IA doit le dire. */
test("la description d'un brouillon dit au collègue IA que l'ancien reste, dans les deux connecteurs", async () => {
  for (const outils of [
    await messagerie({ url: "" }),
    await outlook({ url: "" }),
  ]) {
    const brouillon = outils.find((outil) => outil.name === "create_draft");
    expect(brouillon?.description).toContain(
      "no tool here can change or delete a draft that already exists",
    );
    expect(brouillon?.description).toContain("the old draft stays");
  }
});
