// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { type Coequipier, consignesDuChef } from "../src/agents/equipe";
import { builtInAgentConfiguration } from "../src/copilot";

/*
 * Escouade (#82, spec 16) : la section `consultation` du prompt d'un collègue intégré qui a au moins
 * un droit `bot` (question 7). Juste après son rôle (ce qu'il fait) et avant les consignes de la
 * personne : elle dit qui il peut consulter et comment (spec 01, §1). La liste est celle du tour, lue
 * avec son outil `run_subagent` ; le chemin réel, du droit `bot` au prompt que reçoit le modèle, est
 * dans `consultation.integration.test.ts`. Le fichier garde son nom, celui que citent les bancs.
 */

const chef = {
  id: "chef-equipe",
  name: "Chef d'équipe",
  type: "built_in" as const,
  systemPrompt: "Tu réponds en français.",
};
const model = { provider: "openai" as const, defaultModel: "gpt-5.6-terra" };
const NOW = new Date("2026-12-05T09:00:00Z");
const EQUIPE: Coequipier[] = [
  {
    id: "subventions",
    name: "Subventions",
    role: "Instruit les demandes de subvention.",
    distant: false,
    enPause: false,
  },
  { id: "veille", name: "Veille", role: "", distant: false, enPause: false },
];

const sectionsOf = (prompt: string) =>
  [...prompt.matchAll(/^<([a-z_]+)>$/gm)].map((match) => match[1]);
const sectionOf = (prompt: string, tag: string) =>
  prompt.match(new RegExp(`^<${tag}>\\n([\\s\\S]*?)\\n</${tag}>$`, "m"))?.[1];

const promptWith = (equipe?: readonly Coequipier[]) => {
  const configuration = builtInAgentConfiguration(
    chef,
    model,
    "openai-secret",
    [],
    undefined,
    [],
    "Vouvoie toujours.",
    undefined,
    new Set(),
    NOW,
    undefined,
    undefined,
    undefined,
    equipe ? { equipe } : {},
  );
  return String((configuration as { prompt?: unknown }).prompt);
};

describe("la section consultation", () => {
  test("se place juste après le rôle et avant les consignes de la personne", () => {
    const sections = sectionsOf(promptWith(EQUIPE));
    const role = sections.indexOf("role");
    expect(role).toBeGreaterThan(-1);
    expect(sections[role + 1]).toBe("consultation");
    expect(sections).not.toContain("team_lead");
    expect(sections[role + 2]).toBe("person_instructions");
  });

  test("porte les consignes de la spec, avec l'équipe du tour", () => {
    expect(sectionOf(promptWith(EQUIPE), "consultation")).toBe(
      consignesDuChef(EQUIPE),
    );
    // Spec 16, §1 : les trois premières lignes, au mot près ; la méthode ne change pas.
    expect(consignesDuChef(EQUIPE)).toStartWith(
      "Tu peux consulter ces collègues IA :\n- Subventions (subventions) : Instruit les demandes de subvention.\n- Veille (veille)\n\nQuand il manque à la demande un fait ou un document que l'un d'eux peut trouver :\n1. Découpe-la en questions, une par collègue concerné.\n",
    );
    expect(consignesDuChef(EQUIPE)).not.toContain("chef d'équipe");
    expect(consignesDuChef(EQUIPE)).not.toContain("ton équipe");
  });

  test("sans collègue consultable, il garde la section : il sait qu'il peut consulter", () => {
    expect(sectionOf(promptWith([]), "consultation")).toBe(consignesDuChef([]));
    // Escouade (#150) : et que personne n'est consultable, plutôt qu'une liste vide.
    expect(sectionOf(promptWith([]), "consultation")).toStartWith(
      "Aucun des collègues IA que tu peux consulter n'est disponible pour l'instant.\n\nQuand il manque à la demande un fait ou un document que l'un d'eux peut trouver :",
    );
  });

  test("un collègue qui ne peut consulter personne n'a pas la section", () => {
    const prompt = promptWith();
    expect(sectionsOf(prompt)).not.toContain("consultation");
    expect(prompt).not.toContain("Tu peux consulter ces collègues IA");
  });
});
