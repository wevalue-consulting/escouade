// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { join } from "node:path";
import { evaluateBoundaryRules } from "../src/computer/policy";
import { extractOfficeText } from "../src/documents/office-text";

const guide = join(import.meta.dir, "../../docs/guide");

test("le dossier remis à l'agent contient les passages à citer et le modèle à remplir", async () => {
  const sources = {
    "avis.docx": [
      "Séance",
      "12 mars 2026",
      "CU-FICTIF-08",
      "Objet",
      "sièges usés",
    ],
    "devis.docx": [
      "Offre",
      "DEV-FICTIF-14",
      "Prix",
      "3 840 euros TTC",
      "reste à convenir",
    ],
    "modele.docx": ["[Objet du projet]", "[Coller le texte du projet ici]"],
  };
  for (const [file, passages] of Object.entries(sources)) {
    const bytes = await Bun.file(
      join(guide, "exemples/deliberation", file),
    ).bytes();
    const result = await extractOfficeText(bytes);
    if (!result.ok) throw new Error(file + " : " + result.reason);
    for (const passage of passages)
      expect(result.value.text).toContain(passage);
  }
});

test("la règle publiée refuse l'action du rédacteur et garde les droits de l'autre collègue", async () => {
  const manual = await Bun.file(join(guide, "administrateurs.md")).text();
  const section = manual.split(
    "### Limiter un collègue au brouillon de délibération",
  )[1];
  const rule = section?.match(/```text\n([^\n]+)\n```/)?.[1];
  if (!rule) throw new Error("Règle de brouillon absente du guide");
  const redacteur = "agent_00000000-0000-4000-8000-000000000001";
  const autre = "agent_00000000-0000-4000-8000-000000000002";
  const refus = rule.replace("agent_<uuid>", redacteur);
  for (const id of [redacteur, autre]) {
    const decision = evaluateBoundaryRules(
      { mode: "enforce", deny: [refus], allow: ["true"] },
      {
        tool: { name: "computer_click" },
        bot: { id },
        actor: { id: "agent-fictif" },
        page: { url: "", host: "" },
        initiator: { kind: "person", id: "" },
      },
    );
    expect(decision.forward).toBe(id !== redacteur);
  }
});
