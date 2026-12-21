// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1788) : un modèle injecté, et le tour d'un collègue du paquet, pour lire à l'octet ce qui
 * part au modèle. Rien ne sort : le modèle répond sur la boucle locale.
 */
import { expect } from "bun:test";
import { LLMock } from "@copilotkit/aimock";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { createActorAgentResolver } from "../../src/agents/agent-resolver";
import type { RuntimeModel } from "../../src/copilot";
import { toolNameFor } from "../../src/plugins/plugin-store/model";
import { collegueDuPaquet } from "./visas-fictifs";

export const MODELE_INJECTE: RuntimeModel = {
  provider: "openai",
  defaultModel: "gpt-5.5",
};

/** Ce qui part au modèle, noté derrière un relais, et un modèle injecté qui répond. */
export function modeleInjecte() {
  const llm = new LLMock({ host: "127.0.0.1", port: 0 });
  const requetes: string[] = [];
  const original = process.env.OPENAI_BASE_URL;
  let relais: ReturnType<typeof Bun.serve> | undefined;
  return {
    llm,
    requetes,
    async ouvrir() {
      const amont = await llm.start();
      relais = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = await request.text();
          if (body) requetes.push(body);
          const url = new URL(request.url);
          const headers = new Headers(request.headers);
          headers.delete("host");
          return fetch(`${amont}${url.pathname}${url.search}`, {
            method: request.method,
            headers,
            ...(body ? { body } : {}),
          });
        },
      });
      process.env.OPENAI_BASE_URL = `http://127.0.0.1:${relais.port}`;
    },
    async fermer() {
      if (original === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = original;
      relais?.stop(true);
      await llm.stop();
    },
  };
}

/** Des outils accordés dont seule la référence compte : ce tour ne les appelle pas. */
export const outilsInertes = (refs: readonly string[]): GrantedTool[] =>
  refs.map((ref) => ({
    name: toolNameFor(ref),
    ref,
    description: `Outil ${ref}.`,
    parameters: z.object({}),
    execute: async () => "rien",
  }));

/**
 * Un tour d'un collègue du paquet : ce que lit la première passe de sélection, et ce qui part au
 * modèle. `sans` : une compétence qu'on lui retire. `choix` : ce que la première passe répond.
 */
export async function tourDuPaquet(
  modele: ReturnType<typeof modeleInjecte>,
  options: {
    collegue: string;
    accordes: GrantedTool[];
    message: string;
    choix?: readonly string[];
    sans?: string;
  },
): Promise<{ premierePasse: string[]; parti: string | undefined }> {
  const { agent, competences } = await collegueDuPaquet(options.collegue);
  const tenues = competences.filter(({ slug }) => slug !== options.sans);
  expect(tenues).toHaveLength(competences.length - (options.sans ? 1 : 0));
  modele.requetes.length = 0;
  const premierePasse: string[] = [];
  const joue = (
    await createActorAgentResolver({
      loadAgents: async () => [agent],
      model: MODELE_INJECTE,
      resolveModelApiKey: async () => "cle-inventee",
      loadToolsForActor: () => async () => options.accordes,
      selectionForActor: () => ({
        loadSkills: async () => tenues,
        choose: async (prompt) => {
          premierePasse.push(prompt);
          return JSON.stringify({ skills: options.choix ?? [] });
        },
      }),
    }).resolveAgentForActor(
      { id: "personne-fictive", role: "user" },
      options.collegue,
    )
  ).clone();
  joue.setMessages([{ id: "m0", role: "user", content: options.message }]);
  await joue.runAgent();
  expect(modele.requetes).toHaveLength(1);
  return { premierePasse, parti: modele.requetes[0] };
}
