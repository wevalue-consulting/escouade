// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { approvalFields } from "../src/delivery/opentag";

// Escouade (#2001) : la carte envoyée dans Slack ou Teams dit l'horaire en mots, comme celle de l'app.
test("dans Slack et Teams, la carte d'une tâche programmée dit quand elle se lancera", () => {
  expect(
    approvalFields(
      {
        instruction: "Résume mes courriels.",
        cron: "0 9 * * 1",
        title: "Point du lundi",
      },
      "routines/create_routine",
    ),
  ).toEqual([
    { label: "Name", value: "Point du lundi" },
    { label: "What to do", value: "Résume mes courriels." },
    { label: "When", value: "Mondays at 09:00" },
    { label: "Time zone", value: "Yours when known, otherwise UTC" },
  ]);
});
