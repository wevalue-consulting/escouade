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
import type { Message } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import { REACT_TO_MESSAGE_TOOL } from "@openbot/shared/reactions";
import { QUEUED_MESSAGE_NOTICE_WITH_REACTION } from "@openbot/shared/run-notices";
import type { ReactionsDuCollegue } from "@openbot/toolkit/copilotkit/reactions";
import type {
  MessageARemettre,
  RemiseEntreDeuxPas,
} from "@openbot/toolkit/copilotkit/remise";
import { PASSAGE_PROP } from "@openbot/toolkit/etape-reprise";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import {
  type AgentResolutionContext,
  createActorAgentResolver,
} from "../src/agents/agent-resolver";
import { consultationInitiator } from "../src/agents/consultation";
import { handoffInitiator, PERSON_INITIATOR } from "../src/audit";
import type { RegisteredAgent, RuntimeModel } from "../src/copilot";

/**
 * Escouade (#429, spec 14 §4) : quels runs ont l'outil des réactions, et sur quel message il réagit.
 * Construits par le résolveur des collègues IA (`agents/agent-resolver.ts`), le passage de toutes
 * les surfaces, et lus sur ce qui part au modèle (un faux, derrière un relais qui note chaque
 * requête), comme `remise-entre-deux-pas.test.ts`.
 *
 * Les runs qui reçoivent les messages du tour (#428) ont l'outil ; un sous-agent et un spécialiste
 * consulté, non. Dans un run de la personne, faute de message remis, la réaction vise le message qui
 * a lancé le tour ; dans un autre (tâche programmée, relais), seulement un message remis.
 */

const P = "user_reactions_p";
const ada: RegisteredAgent = {
  id: "reactions-ada",
  name: "Ada",
  type: "built_in",
  systemPrompt: "Tu réponds en une phrase.",
};
const model: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };
const MARS: MessageARemettre = {
  id: "file-mars",
  text: "Le fichier de mars, plutôt.",
};
const lire: GrantedTool = {
  ref: "drive/lire",
  name: "mcp__drive__lire",
  description: "Lire un document.",
  parameters: z.object({}),
  execute: async () => "lu",
};

/** Ce que le serveur a vu : pour qui l'outil a été demandé, et ce qui a été posé. */
const vu = {
  demandes: [] as { actorId: string; surLeLanceur: boolean }[],
  collegues: [] as string[],
  posees: [] as { threadId: string; messageId: string; reaction: string }[],
};

function file(messages: MessageARemettre[]): RemiseEntreDeuxPas {
  let restant = [...messages];
  return {
    aRemettre: async () => restant,
    prendre: async (_threadId, ids) => {
      restant = [];
      return ids;
    },
    remis: async () => {},
    rendre: async () => {},
  };
}

function resolveur(remis: MessageARemettre[]) {
  return createActorAgentResolver({
    loadAgents: async () => [ada],
    model,
    resolveModelApiKey: async () => "synthetic-key",
    loadToolsForActor: () => async () => [lire],
    remiseForActor: () => file(remis),
    reactionsForActor: (actorId, options) => {
      vu.demandes.push({ actorId, surLeLanceur: options.surLeLanceur });
      return (agentId): ReactionsDuCollegue => {
        vu.collegues.push(agentId);
        return {
          surLeLanceur: options.surLeLanceur,
          poser: async (cible) => {
            vu.posees.push({ ...cible });
            return "posee";
          },
        };
      };
    },
  });
}

describe("les runs qui ont l'outil des réactions", () => {
  const llm = new LLMock();
  const wire: string[] = [];
  let relais: ReturnType<typeof Bun.serve> | undefined;
  let pas = 0;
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
    // Le premier pas réagit en même temps qu'il lit ; le second répond.
    llm.on({ predicate: () => true }, () => {
      pas += 1;
      return pas === 1
        ? {
            toolCalls: [
              {
                name: REACT_TO_MESSAGE_TOOL,
                arguments: JSON.stringify({ reaction: "on_it" }),
              },
              { name: "mcp__drive__lire", arguments: "{}" },
            ],
          }
        : { content: "Répondu." };
    });
  });

  afterAll(async () => {
    if (original === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = original;
    relais?.stop(true);
    await llm.stop();
  });

  beforeEach(() => {
    wire.length = 0;
    pas = 0;
    vu.demandes.length = 0;
    vu.collegues.length = 0;
    vu.posees.length = 0;
  });

  /** Ce qui est parti au modèle pour un run de P, dans le fil `conversation`. */
  async function envoye(
    contexte: AgentResolutionContext | undefined,
    remis: MessageARemettre[] = [],
    depuis: Message[] = [],
    forwardedProps?: unknown,
  ) {
    const agent = (
      await resolveur(remis).resolveAgentForActor(
        { id: P, role: "user" },
        ada.id,
        contexte,
      )
    ).clone();
    agent.threadId = "conversation";
    agent.setMessages([
      { id: "q", role: "user", content: "Lis le fichier." },
      ...depuis,
    ]);
    await agent.runAgent(forwardedProps ? { forwardedProps } : undefined);
    return wire.join("\n");
  }

  /** Les outils offerts au modèle à son premier pas. */
  const offerts = () =>
    (
      JSON.parse(wire[0] ?? "{}") as {
        tools?: { function?: { name?: string } }[];
      }
    ).tools?.map((tool) => tool.function?.name) ?? [];

  test.each([
    ["un tour de l'onglet", undefined, true],
    [
      "un tour repris après une validation, ou une réponse à une question",
      { initiator: PERSON_INITIATOR },
      true,
    ],
    [
      "une tâche programmée",
      { initiator: { kind: "routine", id: "r" } },
      false,
    ],
    [
      "un relais qui revient",
      { initiator: handoffInitiator("autre-bot", PERSON_INITIATOR) },
      false,
    ],
  ] as const)(
    "%s : l'outil est offert, pour ce collègue IA et cette personne",
    async (_nom, contexte, surLeLanceur) => {
      await envoye(contexte as AgentResolutionContext | undefined);
      expect(offerts()).toContain(REACT_TO_MESSAGE_TOOL);
      expect(vu.demandes).toEqual([{ actorId: P, surLeLanceur }]);
      expect(vu.collegues).toEqual([ada.id]);
      // Faute de message remis : sur le message qui a lancé le tour, si le tour est le sien.
      expect(vu.posees).toEqual(
        surLeLanceur
          ? [{ threadId: "conversation", messageId: "q", reaction: "on_it" }]
          : [],
      );
    },
  );

  test("une carte répondue après un autre message : la réaction vise la demande que le tour reprend", async () => {
    const depuis: Message[] = [
      { id: "a", role: "assistant", content: "Je demande votre accord." },
      { id: "autre", role: "user", content: "Quelle heure est-il ?" },
    ];
    const reprise = { initiator: PERSON_INITIATOR };
    await envoye(reprise, [], depuis, { [PASSAGE_PROP]: "q" });
    pas = 0;
    await envoye(reprise, [], depuis);
    expect(vu.posees.map(({ messageId }) => messageId)).toEqual(["q", "autre"]);
  });

  test("une tâche programmée réagit au message que la personne envoie pendant le tour, et la ligne de contexte l'y invite", async () => {
    const envoi = await envoye({ initiator: { kind: "routine", id: "r" } }, [
      MARS,
    ]);
    expect(vu.posees).toEqual([
      { threadId: "conversation", messageId: MARS.id, reaction: "on_it" },
    ]);
    expect(envoi).toContain(
      JSON.stringify(QUEUED_MESSAGE_NOTICE_WITH_REACTION).slice(1, -1),
    );
  });

  test.each([
    ["un sous-agent", { initiator: PERSON_INITIATOR, subagent: true }],
    ["un sous-agent du navigateur", { subagent: true }],
    [
      "un spécialiste consulté",
      { initiator: consultationInitiator("tour-du-chef", PERSON_INITIATOR) },
    ],
  ] as const)(
    "%s : l'outil n'est pas offert, et rien n'est posé",
    async (_nom, contexte) => {
      await envoye(contexte as AgentResolutionContext, [MARS]);
      expect(offerts()).toContain("mcp__drive__lire");
      expect(offerts()).not.toContain(REACT_TO_MESSAGE_TOOL);
      expect(vu.demandes).toEqual([]);
      expect(vu.posees).toEqual([]);
    },
  );
});
