// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { LLMock } from "@copilotkit/aimock";
import { QUEUED_MESSAGE_NOTICE } from "@openbot/shared/run-notices";
import type {
  MessageARemettre,
  RemiseEntreDeuxPas,
} from "@openbot/toolkit/copilotkit/remise";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  type AgentResolutionContext,
  createActorAgentResolver,
  recoitLesMessagesDuTour,
} from "../src/agents/agent-resolver";
import { consultationInitiator } from "../src/agents/consultation";
import { handoffInitiator, PERSON_INITIATOR } from "../src/audit";
import type { RegisteredAgent, RuntimeModel } from "../src/copilot";

/**
 * Escouade (#428, spec 14 §2) : quels runs reçoivent, entre deux pas, ce que la personne écrit pendant
 * le tour. Construits par le résolveur des collègues IA (`agents/agent-resolver.ts`), le passage de
 * toutes les surfaces, et lus sur ce qui part au modèle (un faux, derrière un relais qui note chaque
 * requête), comme `apprentissage-livraison.test.ts`.
 *
 * Un tour de l'onglet, une tâche programmée, la reprise après une validation (initiateur « person »)
 * et un relais qui revient reçoivent le message. Un sous-agent et un spécialiste consulté, jamais :
 * le message va au collègue IA de la conversation.
 */

const P = "user_remise_p";
const ada: RegisteredAgent = {
  id: "remise-ada",
  name: "Ada",
  type: "built_in",
  systemPrompt: "Tu réponds en une phrase.",
};
const model: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };
const MARS: MessageARemettre = {
  id: "file-mars",
  text: "MESSAGE-REMIS-5521 : le fichier de mars.",
};
const lire: GrantedTool = {
  ref: "drive/lire",
  name: "mcp__drive__lire",
  description: "Lire un document.",
  parameters: z.object({}),
  execute: async () => "lu",
};

/** Ce que la file a vu : qui a été demandé, dans quel fil, et ce qui a été pris. */
const vu = {
  personnes: [] as string[],
  fils: [] as string[],
  pris: [] as string[][],
};

function file(): RemiseEntreDeuxPas {
  let restant = [MARS];
  return {
    aRemettre: async (threadId) => {
      vu.fils.push(threadId);
      return restant;
    },
    prendre: async (_threadId, ids) => {
      vu.pris.push([...ids]);
      restant = [];
      return ids;
    },
    remis: async () => {},
    rendre: async () => {},
  };
}

function resolveur() {
  return createActorAgentResolver({
    loadAgents: async () => [ada],
    model,
    resolveModelApiKey: async () => "synthetic-key",
    loadToolsForActor: () => async () => [lire],
    remiseForActor: (actorId) => {
      vu.personnes.push(actorId);
      return file();
    },
  });
}

describe("les runs qui reçoivent les messages du tour", () => {
  const llm = new LLMock();
  const wire: string[] = [];
  let relais: ReturnType<typeof Bun.serve> | undefined;
  const original = process.env.OPENAI_BASE_URL;

  beforeAll(async () => {
    const amont = await llm.start();
    relais = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = await request.text();
        if (body) wire.push(body);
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
    llm.onMessage(/.*/, { content: "Répondu." });
  });

  afterAll(async () => {
    if (original === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = original;
    relais?.stop(true);
    await llm.stop();
  });

  beforeEach(() => {
    wire.length = 0;
    vu.personnes.length = 0;
    vu.fils.length = 0;
    vu.pris.length = 0;
  });

  /** Ce qui est parti au modèle pour un run de P, dans le fil `conversation`. */
  async function envoye(contexte?: AgentResolutionContext) {
    const agent = (
      await resolveur().resolveAgentForActor(
        { id: P, role: "user" },
        ada.id,
        contexte,
      )
    ).clone();
    agent.threadId = "conversation";
    agent.setMessages([{ id: "q", role: "user", content: "Lis le fichier." }]);
    await agent.runAgent();
    return wire.join("\n");
  }

  test.each([
    ["un tour de l'onglet", undefined],
    ["une tâche programmée", { initiator: { kind: "routine", id: "r" } }],
    [
      "un tour repris après une validation, ou une réponse à une question",
      { initiator: PERSON_INITIATOR },
    ],
    [
      "un relais qui revient",
      { initiator: handoffInitiator("autre-bot", PERSON_INITIATOR) },
    ],
  ] as const)(
    "%s : le message est remis, dans le fil de la personne",
    async (_nom, contexte) => {
      const envoi = await envoye(
        contexte as AgentResolutionContext | undefined,
      );
      expect(vu.personnes).toEqual([P]);
      expect(vu.fils[0]).toBe("conversation");
      expect(vu.pris).toEqual([[MARS.id]]);
      expect(envoi).toContain("MESSAGE-REMIS-5521");
      expect(envoi).toContain(
        JSON.stringify(QUEUED_MESSAGE_NOTICE).slice(1, 40),
      );
    },
  );

  test.each([
    ["un sous-agent", { initiator: PERSON_INITIATOR, subagent: true }],
    ["un sous-agent du navigateur", { subagent: true }],
    [
      "un spécialiste consulté",
      { initiator: consultationInitiator("tour-du-chef", PERSON_INITIATOR) },
    ],
  ] as const)(
    "%s : rien n'est remis, la file n'est pas lue",
    async (_nom, contexte) => {
      const envoi = await envoye(contexte as AgentResolutionContext);
      expect(vu.personnes).toEqual([]);
      expect(vu.fils).toEqual([]);
      expect(envoi).not.toContain("MESSAGE-REMIS-5521");
      expect(envoi).not.toContain(
        JSON.stringify(QUEUED_MESSAGE_NOTICE).slice(1, 40),
      );
    },
  );
});

describe("recoitLesMessagesDuTour", () => {
  test.each([
    ["navigateur (aucun initiateur)", undefined, true],
    ["initiateur « person »", { initiator: PERSON_INITIATOR }, true],
    ["tâche programmée", { initiator: { kind: "routine", id: "r" } }, true],
    ["relais", { initiator: handoffInitiator("b", PERSON_INITIATOR) }, true],
    [
      "sous-agent d'un run de la personne",
      { initiator: PERSON_INITIATOR, subagent: true },
      false,
    ],
    [
      "consultation",
      { initiator: consultationInitiator("c", PERSON_INITIATOR) },
      false,
    ],
  ] as const)("%s : %p", (_nom, contexte, attendu) => {
    expect(
      recoitLesMessagesDuTour(contexte as AgentResolutionContext | undefined),
    ).toBe(attendu);
  });
});
