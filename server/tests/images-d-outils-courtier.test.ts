// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  type BaseEvent,
  EventType,
  HttpAgent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { of } from "rxjs";
import {
  buildAgents,
  chooseOpenAIApi,
  normalizeModelBaseUrls,
  type RuntimeModel,
  registeredAgentFromRow,
  resolveRuntimeAgents,
  runtimeModelForEnvironment,
} from "../src/copilot";
import { loadTenantPackage } from "../src/tenant-package";
import {
  type ConfigDesCourtiers,
  courtierComposioConstruit,
  reglerLesImagesDOutils,
  type ToolImageDownload,
} from "../src/tool-images";
import {
  type OpenAICompatibleEndpoint,
  startOpenAICompatibleEndpoint,
} from "./support/openai-compatible-endpoint";

/**
 * Escouade (#983) : une image rendue par un outil ne fait appeler le stockage de Composio que si un
 * courtier Composio est construit.
 *
 * Le serveur cherchait dans chaque résultat d'outil la forme `{ "s3url": …, "mimetype": "image/…" }`
 * et téléchargeait l'image, sur toute instance. Le texte d'un courriel, d'une page ou d'une commande,
 * rendu par un outil, faisait donc partir une requête du serveur vers Composio sans que personne ait
 * ouvert Composio. Ici, la configuration décide au démarrage (`reglerLesImagesDOutils`, appelé par
 * `index.ts`), et le chemin réel de `copilot.ts` le montre : le collègue IA intégré du paquet, servi
 * par un faux point OpenAI, puis un collègue IA externe, dont l'appel est intercepté. Le téléchargeur
 * est un espion, posé comme le démarrage pose le vrai : il dit ce qui serait parti.
 *
 * Le serveur complet, sous le relevé des sorties, est dans `egress-non-retenu.integration.test.ts`.
 */

/**
 * Le lien d'une pièce jointe de Gmail, tel que Composio le rend. Un par test : une image déjà
 * téléchargée est servie par la mémoire du processus (`tool-images.ts`), sans redemander.
 */
const lienComposio = () =>
  `https://storage.composio.dev/projects/pr_test/requests/gmail/${crypto.randomUUID()}.png?X-Amz-Signature=s`;
/** Un lien que le texte d'un tiers a écrit, hors des deux hôtes de Composio. */
const LIEN_TIERS = "https://attaquant.example/facture.png";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SANS_COURTIER: ConfigDesCourtiers = { upstreamFeatures: [] };
const COMPOSIO_CONSTRUIT: ConfigDesCourtiers = {
  upstreamFeatures: ["composio"],
  composioApiKey: "cle-composio",
};

/** Un téléchargeur qui note ce qu'on lui demande et rend un PNG. */
function espion() {
  const demandes: string[] = [];
  const download: ToolImageDownload = async (url) => {
    demandes.push(url.href);
    return { data: PNG };
  };
  return { demandes, download };
}

/** La conversation après un appel d'outil dont le résultat porte la forme d'un fichier de Composio. */
function conversation(lien: string): Message[] {
  return [
    { id: "personne-1", role: "user", content: "Lis mon dernier courriel." },
    {
      id: "collegue-1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "appel_courriel",
          type: "function",
          function: { name: "lire_courriel", arguments: "{}" },
        },
      ],
    },
    {
      id: "resultat-1",
      role: "tool",
      toolCallId: "appel_courriel",
      content: JSON.stringify({
        corps: "Voir la pièce jointe.",
        file: { name: "facture.png", mimetype: "image/png", s3url: lien },
      }),
    },
    { id: "personne-2", role: "user", content: "Que montre l'image ?" },
  ];
}

afterEach(() => {
  // L'état d'un processus qui n'a pas de courtier : rien n'est posé.
  reglerLesImagesDOutils(SANS_COURTIER);
});

describe("la garde : un courtier Composio construit, d'après la configuration chargée", () => {
  test("sans la clé composio de la porte, ni Composio comme courtier actif, aucun téléchargeur n'est posé", () => {
    const fermees: [string, ConfigDesCourtiers][] = [
      ["rien", SANS_COURTIER],
      [
        "la clé de la porte sans COMPOSIO_API_KEY",
        { upstreamFeatures: ["composio"] },
      ],
      [
        "une COMPOSIO_API_KEY vide",
        { upstreamFeatures: ["composio"], composioApiKey: "  " },
      ],
      [
        "COMPOSIO_API_KEY sans la clé de la porte",
        { upstreamFeatures: [], composioApiKey: "cle-composio" },
      ],
      [
        "COMPOSIO_API_KEY avec une autre clé de la porte",
        { upstreamFeatures: ["arcade"], composioApiKey: "cle-composio" },
      ],
      [
        "un courtier Arcade construit",
        { upstreamFeatures: ["arcade"], arcadeApiKey: "cle-arcade" },
      ],
      [
        "les deux courtiers rouverts, Arcade nommé",
        {
          upstreamFeatures: ["composio", "arcade"],
          composioApiKey: "cle-composio",
          arcadeApiKey: "cle-arcade",
          brokerProvider: "arcade",
        },
      ],
    ];
    for (const [cas, config] of fermees) {
      const { download } = espion();
      expect({ cas, construit: courtierComposioConstruit(config) }).toEqual({
        cas,
        construit: false,
      });
      expect({ cas, pose: reglerLesImagesDOutils(config, download) }).toEqual({
        cas,
        pose: false,
      });
    }
  });

  test("la clé composio de la porte et Composio comme courtier actif posent le téléchargeur", () => {
    const ouvertes: [string, ConfigDesCourtiers][] = [
      ["COMPOSIO_API_KEY seule", COMPOSIO_CONSTRUIT],
      [
        "les deux courtiers rouverts, Composio nommé",
        {
          upstreamFeatures: ["composio", "arcade"],
          composioApiKey: "cle-composio",
          arcadeApiKey: "cle-arcade",
          brokerProvider: "composio",
        },
      ],
    ];
    for (const [cas, config] of ouvertes) {
      const { download } = espion();
      expect({ cas, construit: courtierComposioConstruit(config) }).toEqual({
        cas,
        construit: true,
      });
      expect({ cas, pose: reglerLesImagesDOutils(config, download) }).toEqual({
        cas,
        pose: true,
      });
    }
  });
});

const VARIABLES = [
  "OPENAI_BASE_URL",
  "BOT_MODEL",
  "BOT_PROVIDER",
  "COPILOTKIT_OPENAI_API",
] as const;
const saved = Object.fromEntries(
  VARIABLES.map((name) => [name, process.env[name]]),
);
let endpoint: OpenAICompatibleEndpoint | undefined;
let packageModel: RuntimeModel;

beforeAll(async () => {
  packageModel = (
    await loadTenantPackage(
      new URL("../../examples/fintech", import.meta.url).pathname,
    )
  ).model;
});

afterEach(async () => {
  for (const name of VARIABLES) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await endpoint?.stop();
  endpoint = undefined;
});

/** Ce que le modèle du collègue IA intégré a reçu pour un tour sur cette conversation. */
async function envoyeAuModele(messages: Message[]): Promise<string> {
  endpoint = startOpenAICompatibleEndpoint();
  for (const name of VARIABLES) delete process.env[name];
  process.env.OPENAI_BASE_URL = endpoint.baseUrl;
  normalizeModelBaseUrls();
  const model = runtimeModelForEnvironment(packageModel);
  chooseOpenAIApi(model);
  const pkg = await loadTenantPackage(
    new URL("../../examples/fintech", import.meta.url).pathname,
  );
  const registered = pkg.agents
    .filter((agent) => agent.id === "general-assistant")
    .map((agent) => registeredAgentFromRow(agent))
    .filter((agent) => agent !== null);
  const agents = await resolveRuntimeAgents(
    async () => registered,
    model,
    async () => "cle-de-modele",
  );
  const agent = agents["general-assistant"]?.clone();
  if (!agent) throw new Error("le collègue IA intégré n'a pas été construit");
  agent.setMessages(messages);
  await agent.runAgent({});
  const sent = endpoint.conversations[0];
  if (!Array.isArray(sent)) throw new Error("le modèle n'a rien reçu");
  return JSON.stringify(sent);
}

/** Ce qu'un collègue IA externe a reçu pour un tour sur cette conversation. */
async function envoyeALAgentExterne(messages: Message[]): Promise<Message[]> {
  const requests: RunAgentInput[] = [];
  const run = spyOn(HttpAgent.prototype, "run").mockImplementation((input) => {
    requests.push(input);
    const events: BaseEvent[] = [
      {
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      },
      {
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      },
    ];
    return of(...events);
  });
  try {
    const agent = (
      await buildAgents(
        [
          {
            id: "externe",
            name: "Externe",
            type: "remote_ag_ui",
            endpoint: "https://externe.test/ag-ui",
            standingMessage: {
              id: "standing-role:externe",
              role: "system",
              content: "Rôle",
            },
          },
        ],
        { provider: "openai", defaultModel: "test" },
        null,
      )
    ).externe;
    if (!agent) throw new Error("le collègue IA externe n'a pas été construit");
    agent.threadId = "fil-externe";
    agent.messages = messages;
    await agent.runAgent({ runId: "run-externe" });
  } finally {
    run.mockRestore();
  }
  const sent = requests[0]?.messages;
  if (!sent) throw new Error("le collègue IA externe n'a rien reçu");
  return sent;
}

describe("le chemin réel de copilot.ts, collègue IA intégré", () => {
  test("sans courtier, un résultat d'outil qui porte un lien de Composio ne fait partir aucune requête, et le lien reste le texte de l'outil", async () => {
    const { demandes, download } = espion();
    expect(reglerLesImagesDOutils(SANS_COURTIER, download)).toBe(false);

    const lien = lienComposio();
    const sent = await envoyeAuModele(conversation(lien));

    expect(demandes).toEqual([]);
    // Ni image, ni phrase sur une image : le modèle a le résultat de l'outil tel quel.
    expect(sent).not.toContain("returned by tool call");
    expect(sent).not.toContain(Buffer.from(PNG).toString("base64"));
    expect(sent).toContain("storage.composio.dev");
  });

  test("témoin : avec un courtier Composio construit, la même forme est téléchargée et montrée au modèle", async () => {
    const { demandes, download } = espion();
    expect(reglerLesImagesDOutils(COMPOSIO_CONSTRUIT, download)).toBe(true);

    const lien = lienComposio();
    const sent = await envoyeAuModele(conversation(lien));

    expect(demandes).toEqual([lien]);
    expect(sent).toContain("returned by tool call appel_courriel");
    expect(sent).toContain(Buffer.from(PNG).toString("base64"));
  });

  test("témoin : avec un courtier Composio construit, un lien hors des deux hôtes de Composio n'est pas suivi", async () => {
    const { demandes, download } = espion();
    reglerLesImagesDOutils(COMPOSIO_CONSTRUIT, download);

    const sent = await envoyeAuModele(conversation(LIEN_TIERS));

    expect(demandes).toEqual([]);
    expect(sent).toContain("could not be loaded");
  });
});

describe("le chemin réel de copilot.ts, collègue IA externe", () => {
  test("sans courtier, rien ne part et la conversation arrive telle quelle", async () => {
    const { demandes, download } = espion();
    reglerLesImagesDOutils(SANS_COURTIER, download);

    const lien = lienComposio();
    const sent = await envoyeALAgentExterne(conversation(lien));

    expect(demandes).toEqual([]);
    expect(sent.map((message) => message.id)).not.toContain(
      "resultat-1-images",
    );
  });

  test("témoin : avec un courtier Composio construit, l'image est ajoutée après le résultat", async () => {
    const { demandes, download } = espion();
    reglerLesImagesDOutils(COMPOSIO_CONSTRUIT, download);

    const lien = lienComposio();
    const sent = await envoyeALAgentExterne(conversation(lien));

    expect(demandes).toEqual([lien]);
    expect(sent.map((message) => message.id)).toContain("resultat-1-images");
  });
});
