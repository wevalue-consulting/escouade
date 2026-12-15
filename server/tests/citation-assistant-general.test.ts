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
import path from "node:path";
import { LLMock } from "@copilotkit/aimock";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { loadSkillTool } from "../src/agents/methodes";
import type { RegisteredAgent, RuntimeModel } from "../src/copilot";
import { registeredAgentFromRow } from "../src/copilot";
import { type SelectableSkill, selectTools } from "../src/plugins/selection";
import { loadTenantPackage } from "../src/tenant-package";

/**
 * Escouade (#1505) : l'Assistant général tient `cite-open-data` et en lit lui-même les règles
 * (`load_skills`). Sur la première instance, l'application « Données ouvertes » est accordée à lui
 * seul. Sur une instance neuve, le paquet n'accorde aucun outil (spec 29, question 3) : la méthode
 * lue lui dit alors de consulter le collègue qui tient les outils (Veille, Documentation), ou de dire
 * quelle application manque, au lieu de « suis-la toi-même ».
 */

const SERVICE_PUBLIC = path.resolve(
  import.meta.dir,
  "../../examples/service-public",
);

async function paquet() {
  return loadTenantPackage(SERVICE_PUBLIC);
}

async function citation(): Promise<SelectableSkill> {
  const competence = (await paquet()).skills.find(
    ({ slug }) => slug === "cite-open-data",
  );
  if (!competence) throw new Error("cite-open-data manque au paquet");
  return {
    slug: competence.slug,
    title: competence.title,
    summary: competence.summary ?? "",
    tools: competence.tools,
    ...(competence.instructions
      ? { instructions: competence.instructions }
      : {}),
  };
}

const SEUL = "Suis-la toi-même pour cette demande";
const CONSULTE = "Tu ne tiens aucun des outils qu'elle nomme";

describe("cite-open-data, dans le paquet par défaut", () => {
  test("l'Assistant général la tient et la lit lui-même ; il peut consulter Veille et Documentation", async () => {
    const { agents } = await paquet();
    const assistant = agents.find(({ id }) => id === "general-assistant");
    expect(assistant?.skills).toContain("cite-open-data");
    expect(assistant?.configuration.loadSkills).toBe(true);
    expect(assistant?.canAsk).toEqual(
      expect.arrayContaining(["veille", "knowledge"]),
    );
    // Veille et Documentation la tiennent toujours, et ne consultent personne : la phrase sur la
    // consultation ne change pas leurs règles.
    for (const id of ["veille", "knowledge"]) {
      const collegue = agents.find((agent) => agent.id === id);
      expect({
        id,
        tient: collegue?.skills.includes("cite-open-data"),
      }).toEqual({ id, tient: true });
      expect({ id, consulte: collegue?.canAsk ?? [] }).toEqual({
        id,
        consulte: [],
      });
    }
  });

  test("sans les outils, ses consignes mènent à consulter avant de dire ce qui manque", async () => {
    const texte = String((await citation()).instructions);
    const consulte = texte.indexOf(
      "Si tu n'as pas ces outils, consulte le collègue qui les tient si tu peux en consulter un.",
    );
    expect(consulte).toBeGreaterThan(-1);
    expect(texte.indexOf("dis-le et dis ce que tu as cherché")).toBeGreaterThan(
      consulte,
    );
  });

  test("choisir une autre méthode ne retire du tour que les outils des données ouvertes", async () => {
    // Revue de la PR 1378 : une compétence qui déclare des outils fait entrer le collègue dans la
    // sélection au-delà de 12 outils accordés. cite-open-data ne déclare que ceux de l'application.
    const { agents, skills } = await paquet();
    const assistant = agents.find(({ id }) => id === "general-assistant");
    const tenues: SelectableSkill[] = skills
      .filter(({ slug }) => assistant?.skills.includes(slug))
      .map((skill) => ({
        slug: skill.slug,
        title: skill.title,
        summary: skill.summary ?? "",
        tools: skill.tools,
      }));
    const declares = tenues.flatMap(({ tools }) => tools);
    expect(declares.length).toBeGreaterThan(0);
    expect(declares.every((ref) => ref.startsWith("donnees-ouvertes/"))).toBe(
      true,
    );
    const courants = [
      "messagerie/search_mail",
      "messagerie/read_mail",
      "messagerie/create_draft",
      "agenda/find_free_slots",
      "lasuite-docs/list_recent_documents",
    ].map((ref) => ({ ref }));
    const accordes = [...courants, ...declares.map((ref) => ({ ref }))];
    expect(accordes.length).toBeGreaterThan(12);
    const choix = await selectTools({
      tools: accordes,
      skills: tenues,
      text: "Faites le compte rendu de la réunion de lundi.",
      choose: () => JSON.stringify({ skills: ["compte-rendu-reunion"] }),
    });
    expect(choix.reason).toBe("selected");
    expect(choix.offered.map(({ ref }) => ref)).toEqual(
      courants.map(({ ref }) => ref),
    );
  });
});

describe("load_skill rend cite-open-data selon les outils du tour", () => {
  test("avec un outil de l'application : la suivre soi-même", async () => {
    const rendu = String(
      await loadSkillTool(
        [await citation()],
        new Set(["donnees-ouvertes/search_datasets"]),
      ).execute({ skill: "cite-open-data" }, {} as never),
    );
    expect(rendu).toContain(SEUL);
    expect(rendu).not.toContain(CONSULTE);
    expect(rendu).toContain("« Source : »");
  });

  test("sans aucun : consulter le collègue qui les tient, ou dire l'application qui manque", async () => {
    const rendu = String(
      await loadSkillTool(
        [await citation()],
        new Set(["agenda/find_free_slots"]),
      ).execute({ skill: "cite-open-data" }, {} as never),
    );
    expect(rendu).not.toContain(SEUL);
    expect(rendu).not.toContain("sans consulter d'autre collègue");
    expect(rendu).toContain(
      "Tu ne tiens aucun des outils qu'elle nomme (application donnees-ouvertes)",
    );
    expect(rendu).toContain(CONSULTE);
    expect(rendu).toContain("dis quelle application manque");
    expect(rendu).toContain(
      "Ne réponds pas seulement que tu n'as pas ces outils",
    );
    // Les règles de citation viennent quand même, pour citer la réponse du collègue consulté.
    expect(rendu).toContain("« Source : »");
  });

  test("une méthode qui ne nomme aucun outil se suit seul, quels que soient les outils du tour", async () => {
    const rendu = String(
      await loadSkillTool(
        [
          {
            slug: "compte-rendu-reunion",
            title: "Compte rendu de réunion",
            instructions: "Distingue décisions et actions.",
            tools: [],
          },
        ],
        new Set(),
      ).execute({ skill: "compte-rendu-reunion" }, {} as never),
    );
    expect(rendu).toContain(SEUL);
  });
});

const model: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };

describe("load_skill de cite-open-data appelé par le modèle, de bout en bout", () => {
  const assistant = registeredAgentFromRow({
    id: "citation-assistant",
    name: "Assistant général",
    title: "",
    type: "built_in",
    roleDescription: "",
    configuration: {
      systemPrompt: "Tu réponds en une phrase.",
      loadSkills: true,
    },
  }) as RegisteredAgent;
  const chercher: GrantedTool = {
    name: "search_datasets",
    ref: "donnees-ouvertes/search_datasets",
    description: "Cherche un jeu de données publiques.",
    parameters: z.object({}),
    execute: async () => "rien",
  };
  const llm = new LLMock({ host: "127.0.0.1", port: 0 });
  const requetes: string[] = [];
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
    llm.on({ predicate: () => true }, () => {
      pas++;
      return pas === 1
        ? {
            toolCalls: [
              {
                name: "load_skill",
                arguments: JSON.stringify({ skill: "cite-open-data" }),
              },
            ],
          }
        : { content: "Réponse." };
    });
  });

  afterAll(async () => {
    if (original === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = original;
    relais?.stop(true);
    await llm.stop();
  });

  beforeEach(() => {
    requetes.length = 0;
    pas = 0;
  });

  async function tour(outils: GrantedTool[]) {
    const competence = await citation();
    const agent = (
      await createActorAgentResolver({
        loadAgents: async () => [assistant],
        model,
        resolveModelApiKey: async () => "synthetic-key",
        loadToolsForActor: () => async () => outils,
        selectionForActor: () => ({
          loadSkills: async () => [competence],
          choose: async () => null,
        }),
      }).resolveAgentForActor(
        { id: "user_citation", role: "user" },
        assistant.id,
      )
    ).clone();
    agent.setMessages([
      {
        id: "q",
        role: "user",
        content: "Combien d'habitants compte la commune de Rennes ?",
      },
    ]);
    await agent.runAgent();
    expect(requetes).toHaveLength(2);
    // La liste porte la compétence, la méthode ne part qu'à la lecture.
    expect(requetes[0]).toContain("cite-open-data : Citer une donnée publique");
    expect(requetes[0]).not.toContain("« Source : »");
    return String(requetes[1]);
  }

  test("avec l'application accordée, il reçoit les consignes et les suit lui-même", async () => {
    const lu = await tour([chercher]);
    expect(lu).toContain(
      "Méthode « Citer une donnée publique » (cite-open-data)",
    );
    expect(lu).toContain(SEUL);
    expect(lu).toContain("« Source : »");
    expect(lu).toContain("Ne donne jamais un tel chiffre de mémoire");
  });

  test("sans l'application, il reçoit les consignes et l'invitation à consulter, pas un refus", async () => {
    const lu = await tour([]);
    expect(lu).toContain(
      "Méthode « Citer une donnée publique » (cite-open-data)",
    );
    expect(lu).not.toContain(SEUL);
    expect(lu).toContain(CONSULTE);
    expect(lu).toContain("« Source : »");
  });
});
