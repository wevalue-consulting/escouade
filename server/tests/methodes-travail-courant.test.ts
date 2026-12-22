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
import {
  type AgentResolutionContext,
  createActorAgentResolver,
} from "../src/agents/agent-resolver";
import { consultationInitiator } from "../src/agents/consultation";
import {
  consignesDesMethodes,
  LOAD_SKILL,
  loadSkillTool,
  methodesLisibles,
} from "../src/agents/methodes";
import { alwaysAsks } from "../src/approvals/always-ask";
import { PERSON_INITIATOR } from "../src/audit";
import type { RegisteredAgent, RuntimeModel } from "../src/copilot";
import { registeredAgentFromRow } from "../src/copilot";
import type { SelectableSkill } from "../src/plugins/selection";
import { loadTenantPackage, parseAgents } from "../src/tenant-package";

/**
 * Le travail courant de l'Assistant général (#1347, décision D12) : cinq méthodes livrées dans
 * `examples/service-public/skills.yaml`, qu'il lit lui-même avec `load_skill` quand une demande s'y
 * rapporte (`agents/methodes.ts`), sans que la personne tape `/`.
 *
 * Ce que ce fichier tient :
 * - aucune méthode ne fait partir quoi que ce soit sans la carte de validation : chaque outil
 *   qu'elle nomme est une lecture relue de son application, ou une écriture que la règle
 *   `alwaysAsks` soumet à la personne à chaque fois, carte fermée ;
 * - `load_skill` ne rend que le texte d'une compétence que le collègue tient déjà ;
 * - la liste et l'outil ne partent au modèle que pour un collègue que son paquet déclare avec
 *   `load_skills: true`, et jamais quand il est consulté par un autre.
 */

const SERVICE_PUBLIC = path.resolve(
  import.meta.dir,
  "../../examples/service-public",
);

const METHODES = [
  "compte-rendu-reunion",
  "preparer-reunion",
  "trier-messagerie",
  "proposer-creneau",
  "relancer",
];

describe("les méthodes du travail courant, dans le paquet par défaut", () => {
  test("l'Assistant général les tient, et les lit lui-même", async () => {
    const paquet = await loadTenantPackage(SERVICE_PUBLIC);
    const assistant = paquet.agents.find(
      ({ id }) => id === "general-assistant",
    );
    // Et la citation d'une donnée publique, qu'il partage avec Veille et Documentation (#1505,
    // `citation-assistant-general.test.ts`).
    expect(assistant?.skills).toEqual([...METHODES, "cite-open-data"]);
    expect(assistant?.configuration.loadSkills).toBe(true);
    // Lui seul : un autre collègue du paquet ne lit rien de lui-même.
    expect(
      paquet.agents
        .filter(({ configuration }) => configuration.loadSkills === true)
        .map(({ id }) => id),
    ).toEqual(["general-assistant"]);
    for (const slug of METHODES) {
      const skill = paquet.skills.find((s) => s.slug === slug);
      expect({ slug, titre: Boolean(skill?.title) }).toEqual({
        slug,
        titre: true,
      });
      expect(skill?.summary?.length ?? 0).toBeGreaterThan(20);
      expect(skill?.instructions?.length ?? 0).toBeGreaterThan(200);
    }
  });

  test("la ligne du tri de la messagerie ne parle pas d'écrire une réponse : une réponse à rédiger n'est pas un tri (#1846)", async () => {
    // Le modèle choisit une méthode sur cette seule ligne. « Rédige des brouillons de réponse » la lui
    // faisait lire pour un courriel collé dans la demande, et peser longuement si elle s'appliquait.
    const paquet = await loadTenantPackage(SERVICE_PUBLIC);
    const tri = paquet.skills.find((s) => s.slug === "trier-messagerie");
    expect(tri?.summary).toMatch(/dans la messagerie/);
    expect(tri?.summary).not.toMatch(/brouillon|rédige|réponse/i);
    // La méthode, elle, prépare toujours les réponses de ce qu'elle a trié.
    expect(tri?.instructions).toMatch(/brouillon de réponse/);
  });

  test("aucune méthode du travail courant ne déclare d'outil : en choisir une ne retire du tour ni la messagerie, ni l'agenda, ni Docs", async () => {
    // Revue de la PR 1378 : un outil déclaré par une compétence tenue fait entrer le collègue dans
    // la sélection (`narrowing` de `buildAgent`, au-delà de 12 outils accordés). Choisir la seule
    // méthode du compte rendu y retirait du tour la lecture de la messagerie, de l'agenda et de Docs.
    // La méthode nomme l'application dans son texte ; ses droits disent ce qu'il peut appeler.
    // `cite-open-data` (#1505) déclare les seuls outils des données ouvertes : voir
    // `citation-assistant-general.test.ts`.
    const paquet = await loadTenantPackage(SERVICE_PUBLIC);
    for (const slug of METHODES)
      expect({
        slug,
        outils: paquet.skills.find((s) => s.slug === slug)?.tools,
      }).toEqual({ slug, outils: [] });
  });

  test("quoi que dise la méthode, ce qui envoie, partage ou invite passe toujours par la carte fermée", () => {
    // Le modèle peut appeler tout outil qu'il tient, pas seulement ceux que la méthode nomme : la
    // garantie est la règle `alwaysAsks`, qui ne dépend ni de la méthode ni de la personne.
    // `create_draft` et `move_mail` restent sous la règle ordinaire : ils n'envoient ni n'invitent.
    for (const ref of [
      "messagerie/send_mail",
      "agenda/create_invitation",
      "agenda/create_reminder",
      "lasuite-docs/create_document",
      "grist/add_records",
      "grist/update_records",
    ])
      expect({ ref, regle: alwaysAsks({ toolRef: ref }) }).toEqual({
        ref,
        regle: expect.objectContaining({ behaviour: "ask", closed: true }),
      });
  });

  test("chaque méthode qui touche à un envoi dit qu'il passe par la carte, ou qu'elle n'envoie rien", async () => {
    const paquet = await loadTenantPackage(SERVICE_PUBLIC);
    for (const slug of METHODES) {
      const texte = String(
        paquet.skills.find((s) => s.slug === slug)?.instructions,
      );
      expect({
        slug,
        dit: /n'envoies rien|sans dépôt ni envoi|rien ne part sans son accord|carte de validation/.test(
          texte,
        ),
      }).toEqual({ slug, dit: true });
    }
  });
});

describe("load_skills, dans un paquet", () => {
  const agent = (plus: Record<string, unknown>) => ({
    id: "ada",
    name: "Ada",
    title: "Essai",
    role_description: "Essai.",
    type: "built-in",
    system_prompt: "Tu réponds en une phrase.",
    ...plus,
  });

  test("true le pose sur la configuration, false ou absent n'y met rien", () => {
    const [oui] = parseAgents(
      [agent({ load_skills: true })],
      "test",
      new Set(),
    );
    expect(oui?.configuration.loadSkills).toBe(true);
    const [non] = parseAgents(
      [agent({ load_skills: false })],
      "test",
      new Set(),
    );
    expect(non?.configuration).not.toHaveProperty("loadSkills");
    const [absent] = parseAgents([agent({})], "test", new Set());
    expect(absent?.configuration).not.toHaveProperty("loadSkills");
  });

  test("autre chose qu'un booléen, ou un collègue distant : le paquet est refusé", () => {
    expect(() =>
      parseAgents([agent({ load_skills: "oui" })], "test", new Set()),
    ).toThrow("load_skills must be true or false");
    expect(() =>
      parseAgents(
        [
          {
            id: "distant",
            name: "Distant",
            title: "Essai",
            role_description: "Essai.",
            type: "remote-ag-ui",
            endpoint: "http://distant.test:4206",
            load_skills: true,
          },
        ],
        "test",
        new Set(),
      ),
    ).toThrow("load_skills is only for a built-in Bot");
  });
});

const model: RuntimeModel = { provider: "openai", defaultModel: "gpt-5.5" };

const COMPTE_RENDU: SelectableSkill = {
  slug: "compte-rendu-reunion",
  title: "Compte rendu de réunion",
  summary: "Rédige le compte rendu d'une réunion à partir de notes.",
  instructions: "Distingue décisions et actions. METHODE-CR-5521.",
  tools: [],
};
const SANS_METHODE: SelectableSkill = {
  slug: "outils-seuls",
  title: "Outils seuls",
  summary: "Déclare des outils, sans méthode.",
  tools: ["drive/lire"],
};

describe("l'outil load_skill", () => {
  test("rend la méthode d'une compétence tenue, telle que `/` la donnerait", async () => {
    const outil = loadSkillTool([COMPTE_RENDU]);
    expect(outil.name).toBe(LOAD_SKILL);
    expect(outil.ref).toBe("openbot/load_skill");
    const rendu = String(
      await outil.execute({ skill: " /compte-rendu-reunion " }, {} as never),
    );
    expect(rendu).toContain("Méthode « Compte rendu de réunion »");
    // Une méthode se suit seul : l'essai TC-1347 a vu l'Assistant général consulter Subventions au
    // milieu d'un tri de messagerie.
    expect(rendu).toContain(
      "Suis-la toi-même pour cette demande, avec tes propres outils, sans consulter d'autre collègue :",
    );
    expect(rendu).toContain("METHODE-CR-5521");
  });

  test("refuse un nom qu'il ne tient pas, et donne ceux qu'il tient", async () => {
    const rendu = String(
      await loadSkillTool([COMPTE_RENDU]).execute(
        { skill: "bot-creator" },
        {} as never,
      ),
    );
    expect(rendu).toBe(
      "Aucune compétence « bot-creator » parmi les tiennes. Tes compétences : compte-rendu-reunion.",
    );
    expect(rendu).not.toContain("METHODE-CR-5521");
  });

  test("seules les compétences qui ont une méthode sont lisibles, une ligne chacune", () => {
    const lisibles = methodesLisibles([COMPTE_RENDU, SANS_METHODE]);
    expect(lisibles.map(({ slug }) => slug)).toEqual(["compte-rendu-reunion"]);
    expect(consignesDesMethodes(lisibles)).toBe(
      [
        "Tes méthodes de travail, à lire avec load_skill :",
        "- compte-rendu-reunion : Compte rendu de réunion. Rédige le compte rendu d'une réunion à partir de notes.",
        "",
        "Quand une demande se rapporte à l'une d'elles, lis-la avec load_skill avant de répondre, puis suis-la. Si la demande donne déjà sa propre méthode, suis celle de la demande sans en lire d'autre.",
      ].join("\n"),
    );
  });
});

describe("la liste et l'outil, sur ce qui part au modèle", () => {
  const avec = registeredAgentFromRow({
    id: "methodes-ada",
    name: "Ada",
    title: "",
    type: "built_in",
    roleDescription: "",
    configuration: {
      systemPrompt: "Tu réponds en une phrase.",
      loadSkills: true,
    },
  }) as RegisteredAgent;
  const sans: RegisteredAgent = {
    id: "methodes-grace",
    name: "Grace",
    type: "built_in",
    systemPrompt: "Tu réponds en une phrase.",
  };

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
  });

  async function envoye(botId: string, contexte?: AgentResolutionContext) {
    const agent = (
      await createActorAgentResolver({
        loadAgents: async () => [avec, sans],
        model,
        resolveModelApiKey: async () => "synthetic-key",
        selectionForActor: () => ({
          loadSkills: async () => [COMPTE_RENDU, SANS_METHODE],
          choose: async () => null,
        }),
      }).resolveAgentForActor(
        { id: "user_methodes", role: "user" },
        botId,
        contexte,
      )
    ).clone();
    agent.setMessages([
      {
        id: "q",
        role: "user",
        content: "Voici mes notes de la réunion de lundi.",
      },
    ]);
    await agent.runAgent();
    return wire.join("\n");
  }

  test("déclaré par son paquet : la liste et l'outil partent, pas la méthode elle-même", async () => {
    expect(avec).toHaveProperty("loadSkills", true);
    const envoi = await envoye(avec.id);
    expect(envoi).toContain("Tes méthodes de travail, à lire avec load_skill");
    expect(envoi).toContain("compte-rendu-reunion : Compte rendu de réunion");
    expect(envoi).toContain('"name":"load_skill"');
    // La méthode reste dans la compétence : elle ne part qu'à la lecture.
    expect(envoi).not.toContain("METHODE-CR-5521");
    expect(envoi).not.toContain("outils-seuls :");
  });

  test("sans load_skills : ni la liste, ni l'outil", async () => {
    const envoi = await envoye(sans.id);
    expect(wire.length).toBeGreaterThan(0);
    expect(envoi).not.toContain("Tes méthodes de travail");
    expect(envoi).not.toContain('"name":"load_skill"');
  });

  test("consulté par un autre collègue : ni la liste, ni l'outil", async () => {
    const envoi = await envoye(avec.id, {
      initiator: consultationInitiator("run-chef", PERSON_INITIATOR),
    });
    expect(wire.length).toBeGreaterThan(0);
    expect(envoi).not.toContain("Tes méthodes de travail");
    expect(envoi).not.toContain('"name":"load_skill"');
  });
});

describe("load_skill appelé par le modèle, de bout en bout", () => {
  const ada = registeredAgentFromRow({
    id: "methodes-bout-ada",
    name: "Ada",
    title: "",
    type: "built_in",
    roleDescription: "",
    configuration: {
      systemPrompt: "Tu réponds en une phrase.",
      loadSkills: true,
    },
  }) as RegisteredAgent;
  const llm = new LLMock({ host: "127.0.0.1", port: 0 });
  const requetes: string[] = [];
  let relais: ReturnType<typeof Bun.serve> | undefined;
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
    let pas = 0;
    llm.on({ predicate: () => true }, () => {
      pas++;
      return pas === 1
        ? {
            toolCalls: [
              {
                name: "load_skill",
                arguments: JSON.stringify({ skill: "compte-rendu-reunion" }),
              },
            ],
          }
        : { content: "Voici le compte rendu." };
    });
  });

  afterAll(async () => {
    if (original === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = original;
    relais?.stop(true);
    await llm.stop();
  });

  test("la méthode revient au modèle comme résultat d'outil, sans carte ni autre appel", async () => {
    const agent = (
      await createActorAgentResolver({
        loadAgents: async () => [ada],
        model,
        resolveModelApiKey: async () => "synthetic-key",
        selectionForActor: () => ({
          loadSkills: async () => [COMPTE_RENDU],
          choose: async () => null,
        }),
      }).resolveAgentForActor(
        { id: "user_methodes_bout", role: "user" },
        ada.id,
      )
    ).clone();
    agent.setMessages([
      { id: "q", role: "user", content: "Voici mes notes de lundi." },
    ]);
    await agent.runAgent();
    // Deux requêtes : l'appel de load_skill, puis la réponse, qui porte la méthode lue.
    expect(requetes).toHaveLength(2);
    expect(requetes[0]).not.toContain("METHODE-CR-5521");
    expect(requetes[1]).toContain("METHODE-CR-5521");
    expect(requetes[1]).toContain("Suis-la toi-même pour cette demande");
  });
});
