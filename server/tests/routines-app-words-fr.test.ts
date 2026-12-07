// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { ROUTINES_TOOLS_FR } from "@openbot/shared/tool-name-fr";
import { listTools } from "../src/plugins/builtin-routines";
import { catalogueEntry } from "../src/plugins/catalogue";
import { ALWAYS_ON_APP } from "../src/plugins/personal-defaults";

/**
 * Escouade (#196) : une carte de validation disait « Create routine sur Routines ». L'interface met
 * en mots le nom de l'outil de l'application du produit (`approvalParts`, `shared/tool-name.ts`) ;
 * en français, elle les prend à `ROUTINES_TOOLS_FR`. Un outil ajouté à l'application sans ses mots
 * français ramènerait l'anglais sur la carte : ce test le refuse.
 */
describe("les actions de l'application Tâches programmées en français", () => {
  test("chaque outil que l'application sert a ses mots français", async () => {
    const served = (await listTools()).map((tool) => tool.name);
    expect(served.length).toBeGreaterThan(0);
    expect(served.filter((name) => !ROUTINES_TOOLS_FR.has(name))).toEqual([]);
  });

  test("chaque outil qui demande une validation a sa phrase française", () => {
    const writes = catalogueEntry(ALWAYS_ON_APP)?.writeTools ?? [];
    expect(writes).toContain("create_routine");
    for (const tool of writes) {
      const phrase = approvalPhrase(
        { toolRef: `${ALWAYS_ON_APP}/${tool}`, scope: ALWAYS_ON_APP },
        "fr",
      );
      const words = ROUTINES_TOOLS_FR.get(tool) ?? tool;
      expect(phrase).toBe(words.charAt(0).toLowerCase() + words.slice(1));
    }
  });
});
