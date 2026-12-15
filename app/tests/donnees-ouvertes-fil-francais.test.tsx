// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1537) : le deuxième temps de la démonstration (#1348), tel que le fil le dessine. Les
 * appels de l'Assistant général à Données ouvertes se replient en une ligne, et chaque étape dépliée
 * se lit en français, avec le nom de l'application à côté. Elle disait « Search datasets ».
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { setLocale } from "@/lib/i18n";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import {
  groupToolSteps,
  stepDetails,
  summarise,
} from "../src/components/channels/tool-activity";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => setLocale("en"));
afterAll(() => GlobalRegistrator.unregister());

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

const appel = (outil: string): ToolItem => ({
  kind: "tool",
  id: outil,
  toolCall: {
    id: outil,
    type: "function",
    function: {
      name: `mcp__donnees-ouvertes__${outil}`,
      arguments: "{}",
    },
  },
  result: '"Source : « Jeu », Producteur, Licence Ouverte"',
});

const TOUR = [
  "search_datasets",
  "get_dataset",
  "describe_table",
  "query_table",
  "count_table",
].map(appel);

test("dépliée, la ligne Utilisé Données ouvertes se lit en français", () => {
  setLocale("fr");
  const groupes = groupToolSteps(TOUR, () => false);
  expect(groupes).toHaveLength(1);
  const [groupe] = groupes;
  if (groupe?.kind !== "tools") throw new Error("un groupe attendu");
  const etapes = groupe.steps.map(stepDetails);
  expect(summarise(etapes)).toBe("Utilisé Données ouvertes");
  expect(etapes.map(({ label }) => label)).toEqual([
    "Rechercher des jeux de données",
    "Lire la fiche d'un jeu de données",
    "Décrire un tableau",
    "Lire un tableau",
    "Compter dans un tableau",
  ]);
  for (const etape of etapes) {
    expect(etape.kind).toBe("connector");
    expect(etape.detail).toBe("Données ouvertes");
  }
});

test("en anglais, les étapes gardent le nom de l'outil mis en mots", () => {
  setLocale("en");
  expect(TOUR.map((step) => stepDetails(step).label)).toEqual([
    "Search datasets",
    "Get dataset",
    "Describe table",
    "Query table",
    "Count table",
  ]);
});
