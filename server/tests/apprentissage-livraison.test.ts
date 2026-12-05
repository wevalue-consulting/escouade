// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { HttpAgent, type RunAgentInput } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { of } from "rxjs";
import { z } from "zod";
import {
  type ActorAgentResolverDependencies,
  type AgentResolutionContext,
  createActorAgentResolver,
} from "../src/agents/agent-resolver";
import {
  estUnRunDeLaPersonne,
  fusionnerCompetences,
} from "../src/apprentissage/livraison";
import {
  DEPLOYMENT_INITIATOR,
  handoffInitiator,
  PERSON_INITIATOR,
} from "../src/audit";
import type { RegisteredAgent, RuntimeModel } from "../src/copilot";
import type { SelectableSkill } from "../src/plugins/selection";
import { proactiveInitiator } from "../src/proactive/initiator";

/**
 * La livraison par personne (#61, `docs/souverainete/apprentissage.md`, section 8) : la compétence
 * apprise d'une personne sert dans SES runs, avec tous ses collègues IA intégrés, quand elle la choisit
 * par `/`. Jamais dans le run d'une autre personne, ni dans un relais, une tâche programmée, un point
 * de suivi, un objectif, un run du serveur ou un sous-agent ; jamais vers un collègue IA sur un agent
 * externe.
 *
 * Construit par le résolveur des collègues IA (`agents/agent-resolver.ts`), le passage de toutes les
 * surfaces, et lu sur ce qui part au modèle (un faux, derrière un relais qui note chaque requête),
 * comme `picked-skill.test.ts`.
 */

const P = "user_livraison_p";
const Q = "user_livraison_q";
const MARQUE = "METHODE-APPRISE-7731";
const MARQUE_COLLEGUE = "METHODE-DU-COLLEGUE-4410";

const APPRISE: SelectableSkill = {
  slug: "cadrage-atelier",
  title: "Cadrage d'atelier",
  summary: "Prépare un atelier de cadrage.",
  instructions: `Fixe l'objectif, liste les participants, prépare trois questions. Termine par ${MARQUE}.`,
  tools: [],
};

const ada: RegisteredAgent = {
  id: "livraison-ada",
  name: "Ada",
  type: "built_in",
  systemPrompt: "Tu réponds en une phrase.",
};
const grace: RegisteredAgent = {
  id: "livraison-grace",
  name: "Grace",
  type: "built_in",
  systemPrompt: "Tu réponds en une phrase.",
};
const externe: RegisteredAgent = {
  id: "livraison-externe",
  name: "Externe",
  type: "remote_ag_ui",
  endpoint: "http://agent-externe.test:4206",
  standingMessage: {
    id: "standing-role:livraison-externe",
    role: "system",
    content: "You are Externe.",
  },
};

const model: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };

/** Les lectures des compétences apprises, par personne : qui a été lu, et quand. */
const lectures: string[] = [];

function resolveur(
  options: {
    /** Les compétences que chaque collègue IA tient de ses accords. */
    tenues?: Record<string, SelectableSkill[]>;
    apprises?: (actorId: string) => Promise<readonly SelectableSkill[]>;
    plus?: Partial<ActorAgentResolverDependencies>;
  } = {},
) {
  return createActorAgentResolver({
    loadAgents: async () => [ada, grace, externe],
    model,
    resolveModelApiKey: async () => "synthetic-key",
    selectionForActor: () => ({
      loadSkills: async (botId) => options.tenues?.[botId] ?? [],
      choose: async () => null,
    }),
    loadPersonalSkillsForActor: (actorId) => async () => {
      lectures.push(actorId);
      if (options.apprises) return await options.apprises(actorId);
      return actorId === P ? [APPRISE] : [];
    },
    ...options.plus,
  });
}

const demande = (texte = `/${APPRISE.slug} prépare l'atelier de lundi`) => [
  { id: "q", role: "user" as const, content: texte },
];

describe("la livraison par personne, sur ce qui part au modèle", () => {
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
    lectures.length = 0;
  });

  /** Ce qui est parti au modèle pour un run de `personne` sur `botId`. */
  async function envoye(
    personne: string,
    botId: string,
    contexte?: AgentResolutionContext,
    options: Parameters<typeof resolveur>[0] = {},
    texte?: string,
  ) {
    const agent = (
      await resolveur(options).resolveAgentForActor(
        { id: personne, role: "user" },
        botId,
        contexte,
      )
    ).clone();
    agent.setMessages(demande(texte));
    await agent.runAgent();
    return wire.join("\n");
  }

  test("P choisit sa compétence apprise : elle sert avec chacun de ses collègues IA intégrés", async () => {
    for (const bot of [ada, grace]) {
      wire.length = 0;
      const envoi = await envoye(P, bot.id);
      expect(envoi).toContain(MARQUE);
      expect(envoi).toContain("Cadrage d'atelier");
    }
    expect(lectures).toEqual([P, P]);
  });

  test("une tâche, une messagerie ou la reprise après une validation (initiateur « person ») : elle sert aussi", async () => {
    expect(await envoye(P, ada.id, { initiator: PERSON_INITIATOR })).toContain(
      MARQUE,
    );
  });

  test("le run de Q, même s'il tape la commande de P : rien de P ne part", async () => {
    const envoi = await envoye(Q, ada.id);
    expect(envoi).not.toContain(MARQUE);
    expect(envoi).not.toContain("picked the skill");
    expect(lectures).toEqual([Q]);
  });

  test("ni relais, ni tâche programmée, ni point de suivi, ni objectif, ni mémoire, ni run du serveur, ni sous-agent : rien n'est même lu", async () => {
    const contextes: [string, AgentResolutionContext][] = [
      ["relais", { initiator: handoffInitiator(grace.id, PERSON_INITIATOR) }],
      ["tâche programmée", { initiator: { kind: "routine", id: "r-1" } }],
      ["point de suivi", { initiator: proactiveInitiator("run-1") }],
      ["objectif", { initiator: { kind: "responsibility", id: "o-1" } }],
      ["mémoire", { initiator: { kind: "memory", id: "m-1" } }],
      ["run du serveur", { initiator: DEPLOYMENT_INITIATOR }],
      ["sous-agent", { initiator: PERSON_INITIATOR, subagent: true }],
    ];
    for (const [nom, contexte] of contextes) {
      wire.length = 0;
      const envoi = await envoye(P, ada.id, contexte);
      expect({ nom, livree: envoi.includes(MARQUE) }).toEqual({
        nom,
        livree: false,
      });
    }
    expect(lectures).toEqual([]);
  });

  test("à commande égale, c'est la compétence du collègue IA qui répond", async () => {
    const envoi = await envoye(P, ada.id, undefined, {
      tenues: {
        [ada.id]: [
          {
            ...APPRISE,
            title: "Celle du collègue",
            instructions: `Une autre méthode. ${MARQUE_COLLEGUE}`,
          },
        ],
      },
    });
    expect(envoi).toContain(MARQUE_COLLEGUE);
    expect(envoi).not.toContain(MARQUE);
  });

  test("une lecture qui échoue coûte le choix, jamais le run, et son erreur n'est pas écrite", async () => {
    const erreurs = spyOn(console, "error").mockImplementation(() => {});
    try {
      const envoi = await envoye(P, ada.id, undefined, {
        apprises: async () => {
          throw new Error(`base indisponible ${MARQUE}`);
        },
      });
      expect(envoi).not.toContain(MARQUE);
      expect(wire.length).toBeGreaterThan(0);
      const ecrit = JSON.stringify(erreurs.mock.calls);
      expect(ecrit).toContain("personal_skill_read_failed");
      expect(ecrit).not.toContain(MARQUE);
    } finally {
      erreurs.mockRestore();
    }
  });

  test("hors de la sélection des outils : sa commande ne part pas au modèle qui choisit, et sert quand même", async () => {
    const consignesDeChoix: string[] = [];
    const choisies: string[][] = [];
    const accorde: GrantedTool = {
      ref: "drive/lire",
      name: "mcp__drive__lire",
      description: "Lire un document.",
      parameters: z.object({}),
      execute: async () => "lu",
    };
    const envoi = await envoye(P, ada.id, undefined, {
      tenues: {},
      plus: {
        loadToolsForActor: () => async () => [accorde],
        selectionForActor: () => ({
          loadSkills: async () => [
            {
              slug: "lecture-drive",
              title: "Lecture Drive",
              summary: "Lit les documents.",
              tools: ["drive/lire"],
            },
          ],
          choose: async (consigne) => {
            consignesDeChoix.push(consigne);
            return JSON.stringify({
              skills: ["lecture-drive", APPRISE.slug],
            });
          },
          floor: 0,
          record: async (_botId, selection) => {
            choisies.push(selection.skills);
          },
        }),
      },
    });
    expect(consignesDeChoix).toHaveLength(1);
    // Le catalogue proposé au modèle qui choisit ; le message de la personne suit « Message: ».
    const catalogue = consignesDeChoix[0]?.split("Message:")[0] ?? "";
    expect(catalogue).toContain("lecture-drive");
    expect(catalogue).not.toContain(APPRISE.slug);
    expect(catalogue).not.toContain(APPRISE.title);
    expect(choisies).toEqual([["lecture-drive"]]);
    expect(envoi).toContain(MARQUE);
  });
});

describe("un collègue IA sur un agent externe", () => {
  test("ne reçoit jamais une compétence apprise, même quand la construction en a lu pour un collègue intégré", async () => {
    const vus: RunAgentInput[] = [];
    const run = spyOn(HttpAgent.prototype, "run").mockImplementation(
      (input) => {
        vus.push(input);
        return of(
          { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
          {
            type: "RUN_FINISHED",
            threadId: input.threadId,
            runId: input.runId,
          },
        ) as never;
      },
    );
    lectures.length = 0;
    try {
      const agents = await resolveur().resolveAgentsForActor({
        id: P,
        role: "user",
      });
      // Lues une fois pour la construction, à cause des collègues intégrés.
      expect(lectures).toEqual([P]);
      const agent = agents[externe.id]?.clone();
      if (!agent) throw new Error("collègue externe absent");
      agent.setMessages(demande());
      await agent.runAgent();
    } finally {
      run.mockRestore();
    }
    const envoye = JSON.stringify(vus);
    expect(vus.length).toBeGreaterThan(0);
    expect(envoye).toContain("You are Externe.");
    expect(envoye).not.toContain(MARQUE);
  });
});

describe("estUnRunDeLaPersonne", () => {
  test.each([
    ["navigateur (aucun initiateur)", undefined, true],
    ["initiateur « person »", { initiator: PERSON_INITIATOR }, true],
    [
      "relais lancé par la personne",
      { initiator: handoffInitiator("b", PERSON_INITIATOR) },
      false,
    ],
    ["tâche programmée", { initiator: { kind: "routine", id: "r" } }, false],
    ["point de suivi", { initiator: proactiveInitiator("x") }, false],
    ["objectif", { initiator: { kind: "responsibility", id: "o" } }, false],
    ["mémoire", { initiator: { kind: "memory", id: "m" } }, false],
    ["run du serveur", { initiator: DEPLOYMENT_INITIATOR }, false],
    [
      "sous-agent d'un run de la personne",
      { initiator: PERSON_INITIATOR, subagent: true },
      false,
    ],
    ["sous-agent du navigateur", { subagent: true }, false],
  ] as const)("%s : %p", (_nom, contexte, attendu) => {
    expect(
      estUnRunDeLaPersonne(contexte as AgentResolutionContext | undefined),
    ).toBe(attendu);
  });
});

describe("fusionnerCompetences", () => {
  test("celles du collègue d'abord ; une apprise de même commande est écartée", () => {
    const tenue = { slug: "a", title: "du collègue" };
    expect(
      fusionnerCompetences(
        [tenue],
        [
          { slug: "a", title: "apprise" },
          { slug: "b", title: "apprise" },
        ],
      ),
    ).toEqual([tenue, { slug: "b", title: "apprise" }]);
  });
});
