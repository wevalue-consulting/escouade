// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { parseAgentInput } from "../src/agents/routes";

test("la consigne copiée du guide tient dans le champ du collègue IA", async () => {
  const guide = await Bun.file(
    new URL("../../docs/guide/preparation-budgetaire.md", import.meta.url),
  ).text();
  const bloc =
    /^## Consigne à copier pour la direction des finances\n\n```text\n([\s\S]+?)^```$/m.exec(
      guide,
    );
  if (!bloc) throw new Error("Bloc de consigne introuvable dans le guide.");
  const consigne = bloc[1];
  // maxLength du dialogue de création compte les unités UTF-16, sauts de ligne compris.
  expect(consigne.length).toBeLessThanOrEqual(1000);
  const profil = parseAgentInput({
    name: "Préparation budgétaire",
    title: "",
    roleDescription: consigne,
    visibility: "private",
  });
  expect(profil).toMatchObject({
    ok: true,
    value: { roleDescription: consigne.trimEnd() },
  });
});
