// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BaseEvent, RunAgentInput } from "@ag-ui/client";
import { type GrantedTool, parametersFor } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { buildAgents, type RuntimeModel } from "../src/copilot";
import { listTools as outilsRoutines } from "../src/plugins/builtin-routines";
import { listTools as outilsAgenda } from "../src/plugins/caldav";
import { toolNameFor } from "../src/plugins/plugin-store/model";
import { checkInOfferTools } from "../src/proactive/offer-tool";
import { providerSchemaFaults } from "./support/provider-schema-rules";

/**
 * Escouade (#1704) : le modèle reçoit la description de chaque paramètre d'un outil du serveur.
 *
 * TROUVÉ EN MESURANT #1044. Le corps envoyé au modèle portait les descriptions des outils du
 * navigateur, et aucune de celles des outils du serveur : ni des outils intégrés, ni des Routines,
 * ni des applications. `create_routine.title` dit « never make one up », et `start` de l'agenda
 * donne son format : rien de cela n'arrivait. Le schéma d'un outil du serveur est un schéma zod 4
 * (`parametersFor`, ou écrit à la main). Le SDK du runtime le convertissait en JSON Schema avec sa
 * propre copie de zod (3.25, son `zod/v4`), qui ne lit pas les descriptions que zod 4 tient dans
 * son registre : elles tombaient, avec les bornes (`maxLength`…).
 *
 * LE CHEMIN EST CELUI D'UN TOUR. `buildAgents`, le collègue IA intégré, le runtime, le SDK et son
 * fournisseur OpenAI en Chat Completions, contre une sonde HTTP locale qui garde le corps de chaque
 * requête. Un outil de chaque famille, avec son schéma de production :
 * - intégré : `offer_check_in` (`proactive/offer-tool.ts`), écrit en zod ;
 * - Routines : les outils de `builtin-routines.ts`, lus par `parametersFor` comme le magasin les lit ;
 * - application : l'agenda (`caldav.ts`), de même ;
 * - navigateur : un outil d'AG-UI arrivé avec la demande, déjà en JSON Schema.
 *
 * LA VALIDATION RESTE. Le premier pas appelle `offer_check_in` avec un sujet vide : le SDK le refuse
 * avant toute exécution (#251), comme avant.
 */

const MODELE: RuntimeModel = {
  provider: "openai",
  defaultModel: "modele-sonde",
};

type Corps = {
  tools?: {
    type: string;
    function: { name: string; description?: string; parameters: unknown };
  }[];
  messages: { role: string; content?: unknown; tool_call_id?: string }[];
};

function morceau(delta: Record<string, unknown>, fin: string | null = null) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-sonde",
    object: "chat.completion.chunk",
    created: 0,
    model: MODELE.defaultModel,
    choices: [{ index: 0, delta, finish_reason: fin }],
  })}\n\n`;
}

/** Le chemin et la description de chaque nœud décrit d'un schéma JSON. */
function descriptions(schema: unknown, chemin = "$"): Map<string, string> {
  const trouvees = new Map<string, string>();
  const visiter = (noeud: unknown, ici: string) => {
    if (Array.isArray(noeud)) {
      noeud.forEach((valeur, index) => {
        visiter(valeur, `${ici}[${index}]`);
      });
      return;
    }
    if (typeof noeud !== "object" || noeud === null) return;
    for (const [cle, valeur] of Object.entries(noeud)) {
      if (cle === "description" && typeof valeur === "string")
        trouvees.set(ici, valeur);
      else visiter(valeur, `${ici}.${cle}`);
    }
  };
  visiter(schema, chemin);
  return trouvees;
}

const corps: Corps[] = [];
let executions = 0;
let sonde: ReturnType<typeof Bun.serve>;
const avant = {
  base: process.env.OPENAI_BASE_URL,
  api: process.env.COPILOTKIT_OPENAI_API,
};

/** Les outils du serveur offerts au collègue IA, comme le magasin et le runtime les construisent. */
async function outilsDuServeur(): Promise<GrantedTool[]> {
  const [offre] = checkInOfferTools({
    ownerUserId: "personne-1704",
    agentId: "assistant-1704",
    allowed: async () => true,
    list: async () => [],
  });
  if (!offre) throw new Error("offer_check_in manque.");
  const depuisLeMagasin = (
    serveur: string,
    outils: { name: string; description?: string; inputSchema: unknown }[],
  ): GrantedTool[] =>
    outils.map((outil) => {
      const ref = `${serveur}/${outil.name}`;
      return {
        name: toolNameFor(ref),
        ref,
        searchable: true as const,
        description: outil.description ?? "",
        parameters: parametersFor(outil.inputSchema as Record<string, unknown>),
        execute: async () => "Rien.",
      };
    });
  return [
    {
      ...offre,
      execute: async (args, execution) => {
        executions++;
        return offre.execute(args, execution);
      },
    },
    ...depuisLeMagasin("routines", await outilsRoutines()),
    ...depuisLeMagasin("agenda", await outilsAgenda()),
  ];
}

/** Un outil du navigateur, tel qu'AG-UI le porte dans la demande. */
const OUTIL_DU_NAVIGATEUR = {
  name: "showNotice",
  description: "Show a short notice to the person.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "A short heading, a few words." },
    },
    required: ["title"],
  },
};

let outils: GrantedTool[] = [];

beforeAll(async () => {
  sonde = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(requete) {
      const chemin = new URL(requete.url).pathname;
      if (requete.method !== "POST" || chemin !== "/v1/chat/completions")
        return new Response(null, { status: 404 });
      corps.push((await requete.json()) as Corps);
      const flux =
        corps.length === 1
          ? morceau({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "appel-1704",
                  type: "function",
                  function: {
                    name: "offer_check_in",
                    arguments: JSON.stringify({ subject: "  " }),
                  },
                },
              ],
            }) + morceau({}, "tool_calls")
          : morceau({ role: "assistant", content: "C'est noté." }) +
            morceau({}, "stop");
      return new Response(`${flux}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${sonde.port}/v1`;
  process.env.COPILOTKIT_OPENAI_API = "chat";
  outils = await outilsDuServeur();
  const agents = await buildAgents(
    [
      {
        id: "assistant-1704",
        name: "Assistant",
        type: "built_in",
        systemPrompt: "Aider la personne.",
      },
    ],
    MODELE,
    "cle-de-test",
    undefined,
    async () => outils,
  );
  const agent = agents["assistant-1704"]?.clone();
  if (!agent) throw new Error("Le collègue IA n'a pas été construit.");
  const input: RunAgentInput = {
    threadId: "fil-1704",
    runId: "tour-1704",
    messages: [
      { id: "q", role: "user", content: "Surveille le compte rendu." },
    ],
    tools: [OUTIL_DU_NAVIGATEUR],
    context: [],
    state: {},
    forwardedProps: {},
  };
  const evenements: BaseEvent[] = [];
  await new Promise<void>((resolve, reject) =>
    agent.run(input).subscribe({
      next: (evenement: BaseEvent) => evenements.push(evenement),
      error: reject,
      complete: resolve,
    }),
  );
  if (String(evenements.at(-1)?.type) !== "RUN_FINISHED")
    throw new Error(
      `Le tour n'a pas fini : ${JSON.stringify(evenements.at(-1))}`,
    );
});

afterAll(async () => {
  if (avant.base === undefined) delete process.env.OPENAI_BASE_URL;
  else process.env.OPENAI_BASE_URL = avant.base;
  if (avant.api === undefined) delete process.env.COPILOTKIT_OPENAI_API;
  else process.env.COPILOTKIT_OPENAI_API = avant.api;
  await sonde?.stop(true);
});

/** Le schéma d'un outil tel que le premier pas l'a envoyé au modèle. */
function envoye(nom: string): unknown {
  const outil = corps[0]?.tools?.find((t) => t.function.name === nom);
  if (!outil) throw new Error(`${nom} n'a pas été envoyé au modèle.`);
  return outil.function.parameters;
}

/** Le schéma que le zod qui a créé les paramètres en tire, au format que le SDK demande. */
function selonSonZod(outil: GrantedTool): unknown {
  return z.toJSONSchema(outil.parameters, { target: "draft-7", io: "input" });
}

describe("les descriptions des paramètres arrivent au modèle (#1704)", () => {
  test("deux requêtes : l'appel refusé, puis la réponse", () => {
    expect(corps).toHaveLength(2);
  });

  test("outil intégré : offer_check_in garde ses trois descriptions, et ses bornes", () => {
    const schema = envoye("offer_check_in") as {
      properties: Record<string, { description?: string; maxLength?: number }>;
    };
    expect(schema.properties.subject?.description).toStartWith(
      "What to watch, in a few words the person would use",
    );
    expect(schema.properties.subject?.maxLength).toBe(120);
    expect(schema.properties.focus?.description).toStartWith(
      "What to look for there",
    );
    expect(schema.properties.link?.description).toBe(
      "The page's web address, when it has one.",
    );
  });

  test("Routines : le titre d'une routine dit de ne jamais en inventer un", async () => {
    const source = (await outilsRoutines()).find(
      (outil) => outil.name === "create_routine",
    );
    if (!source) throw new Error("create_routine manque.");
    const titre = (
      source.inputSchema as {
        properties: Record<string, { description: string }>;
      }
    ).properties.title?.description;
    expect(titre).toContain("never make one up");
    expect(
      (
        envoye("mcp__routines__create_routine") as {
          properties: Record<string, { description?: string }>;
        }
      ).properties.title?.description,
    ).toBe(titre);
  });

  test("application : l'agenda dit le format d'une date", () => {
    const schema = envoye("mcp__agenda__list_events") as {
      properties: Record<string, { description?: string }>;
    };
    expect(schema.properties.start?.description).toContain(
      "ISO 8601 with a UTC offset",
    );
    expect(schema.properties.end?.description).toContain(
      "at most 62 days after start",
    );
  });

  test("navigateur : l'outil venu de la demande garde la sienne, comme avant", () => {
    expect(
      (
        envoye("showNotice") as {
          properties: Record<string, { description?: string }>;
        }
      ).properties.title?.description,
    ).toBe("A short heading, a few words.");
  });

  test("chaque outil du serveur porte toutes les descriptions que son zod écrit", () => {
    for (const outil of outils) {
      const attendues = descriptions(selonSonZod(outil));
      expect({
        outil: outil.name,
        descriptions: descriptions(envoye(outil.name)),
      }).toEqual({ outil: outil.name, descriptions: attendues });
    }
    // Pas un test vide : chacune des trois familles du serveur en déclare.
    const familles = new Set(
      outils
        .filter((outil) => descriptions(selonSonZod(outil)).size > 0)
        .map((outil) => outil.ref.split("/")[0]),
    );
    expect([...familles].sort()).toEqual(["agenda", "check-ins", "routines"]);
  });

  test("ce qui est envoyé suit les règles des fournisseurs", () => {
    for (const outil of corps[0]?.tools ?? [])
      expect({
        outil: outil.function.name,
        fautes: providerSchemaFaults(outil.function.parameters),
      }).toEqual({ outil: outil.function.name, fautes: [] });
  });

  test("un appel invalide est toujours refusé par la validation, sans exécution", () => {
    expect(executions).toBe(0);
    const resultat = corps[1]?.messages.find(
      (message) =>
        message.role === "tool" && message.tool_call_id === "appel-1704",
    );
    expect(JSON.stringify(resultat?.content)).toContain(
      "Invalid input for tool offer_check_in",
    );
  });
});
