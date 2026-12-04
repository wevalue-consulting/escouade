// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { type GrantedPlugins, pluginKeys } from "@/lib/plugins/queries";
import {
  useAnyBotSkillCommands,
  useSkillCommands,
} from "@/lib/plugins/skill-commands";

/**
 * Le menu `/` avec les compétences apprises de la personne qui lit (#61) : le serveur les donne à
 * part, dans `apprises` de `GET /api/plugins/for/:agentId`, pour un collègue IA intégré seulement. Le
 * menu les ajoute après celles du collègue ; à commande égale, celle du collègue reste.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const tenue = {
  slug: "compte-rendu",
  title: "Compte rendu",
  summary: "Le compte rendu d'une réunion",
  instructions: "Résume.",
};
const apprise = {
  slug: "cadrage-atelier",
  title: "Cadrage d'atelier",
  summary: "Prépare un atelier de cadrage",
};

function wrapper(reponses: Record<string, GrantedPlugins>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  for (const [agentId, reponse] of Object.entries(reponses))
    client.setQueryData(pluginKeys.forAgent(agentId), reponse);
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe("le menu `/` d'un collègue IA", () => {
  test("ses compétences, puis les compétences apprises de la personne", () => {
    const { result } = renderHook(() => useSkillCommands("ada"), {
      wrapper: wrapper({
        ada: { tools: [], skills: [tenue], apprises: [apprise] },
      }),
    });
    expect(result.current.map((commande) => commande.id)).toEqual([
      "compte-rendu",
      "cadrage-atelier",
    ]);
    expect(result.current[1]).toEqual({
      id: "cadrage-atelier",
      name: "Cadrage d'atelier",
      description: "Prépare un atelier de cadrage",
      kind: "chip",
    });
  });

  test("à commande égale, celle du collègue IA reste seule", () => {
    const { result } = renderHook(() => useSkillCommands("ada"), {
      wrapper: wrapper({
        ada: {
          tools: [],
          skills: [tenue],
          apprises: [{ ...apprise, slug: "compte-rendu", title: "Apprise" }],
        },
      }),
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.name).toBe("Compte rendu");
  });

  test("sans champ `apprises` (collègue sur un agent externe, ou rien d'appris) : ses compétences seules", () => {
    const { result } = renderHook(() => useSkillCommands("ext"), {
      wrapper: wrapper({ ext: { tools: [], skills: [tenue] } }),
    });
    expect(result.current.map((commande) => commande.id)).toEqual([
      "compte-rendu",
    ]);
  });
});

describe("le menu `/` de l'accueil", () => {
  test("une compétence apprise est offerte une fois, par les collègues IA qui la reçoivent", () => {
    const { result } = renderHook(
      () => useAnyBotSkillCommands(["ada", "grace", "ext"]),
      {
        wrapper: wrapper({
          ada: { tools: [], skills: [], apprises: [apprise] },
          grace: { tools: [], skills: [tenue], apprises: [apprise] },
          ext: { tools: [], skills: [] },
        }),
      },
    );
    expect(result.current.commands.map((commande) => commande.id)).toEqual([
      "cadrage-atelier",
      "compte-rendu",
    ]);
    expect(result.current.botsFor("cadrage-atelier")).toEqual(["ada", "grace"]);
  });
});
