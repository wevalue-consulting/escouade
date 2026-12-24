// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { PlanModel } from "../src/agents/plan-model";
import {
  aucunTelechargement,
  NOTE_FICHIER_PAR_ADRESSE,
  newInlineBudget,
  resolveAttachmentParts,
  type StoredAttachment,
  TELECHARGEMENT_REFUSE,
} from "../src/channels/attachment-parts";
import {
  builtInAgentConfiguration,
  chooseOpenAIApi,
  normalizeModelBaseUrls,
  type RuntimeModel,
  registeredAgentFromRow,
  resolveRuntimeAgents,
  runtimeModelForEnvironment,
} from "../src/copilot";
import { loadTenantPackage } from "../src/tenant-package";
import {
  type OpenAICompatibleEndpoint,
  startOpenAICompatibleEndpoint,
} from "./support/openai-compatible-endpoint";
import { planDeTest } from "./support/plan";

/**
 * Escouade (#1008) : un fichier désigné par une adresse, dans le message d'une personne, n'est ni
 * téléchargé par le serveur ni confié au fournisseur du modèle.
 *
 * - Le premier verrou, `resolveAttachmentParts` : chaque forme sous laquelle CopilotKit ou l'AI SDK
 *   lisent une adresse devient une note, et le reste du message ne bouge pas.
 * - Le deuxième, `aucunTelechargement`, le téléchargeur de chaque collègue IA intégré : il refuse
 *   toute adresse, même celle que le fournisseur prendrait, et un collègue IA construit sans chargeur
 *   de pièces jointes (donc sans le premier verrou) échoue au lieu d'envoyer l'adresse.
 *
 * Le serveur complet, par la route de conversation, est dans
 * `egress-fichiers-par-adresse.integration.test.ts`.
 */

const URL_PUBLIQUE = "https://images.exemple.test/photo.png";

/** Chaque forme qui désigne un fichier par une adresse. */
const PAR_ADRESSE: Record<string, unknown> = {
  "image, source url": {
    type: "image",
    source: { type: "url", value: URL_PUBLIQUE },
  },
  "audio, source url": {
    type: "audio",
    source: { type: "url", value: URL_PUBLIQUE, mimeType: "audio/wav" },
  },
  "video, source url": {
    type: "video",
    source: { type: "url", value: URL_PUBLIQUE, mimeType: "video/mp4" },
  },
  "document, source url": {
    type: "document",
    source: { type: "url", value: URL_PUBLIQUE, mimeType: "application/pdf" },
  },
  "document, source url relative qui n'est pas une pièce jointe": {
    type: "document",
    source: { type: "url", value: "/api/autre/x", mimeType: "application/pdf" },
  },
  "image, source data portant une adresse": {
    type: "image",
    source: { type: "data", value: URL_PUBLIQUE, mimeType: "image/png" },
  },
  "image, source data portant une adresse interne": {
    type: "image",
    source: {
      type: "data",
      value: "http://169.254.169.254/latest/meta-data/",
      mimeType: "image/png",
    },
  },
  "binary, url": { type: "binary", mimeType: "image/png", url: URL_PUBLIQUE },
  "binary, data portant une adresse": {
    type: "binary",
    mimeType: "application/pdf",
    data: URL_PUBLIQUE,
  },
  // Escouade (#1018) : l'AI SDK lit comme une adresse tout ce que `URL` accepte, pas seulement
  // `http(s)://` en tête de la valeur. Pour un collègue IA externe, ce verrou est le seul.
  ...Object.fromEntries(
    [
      "ftp://fichiers.exemple.test/photo.png",
      "file:///etc/hostname",
      `  ${URL_PUBLIQUE}  `,
    ].flatMap((value) => [
      [
        `document, source data portant « ${value} »`,
        {
          type: "document",
          source: { type: "data", value, mimeType: "application/pdf" },
        },
      ],
      [
        `binary, data portant « ${value} »`,
        { type: "binary", mimeType: "application/pdf", data: value },
      ],
    ]),
  ),
};

/** Ce qui n'en désigne pas : des octets, un envoi en cours, un fichier chez le fournisseur, du texte. */
const SANS_ADRESSE: Record<string, unknown> = {
  "image en base64": {
    type: "image",
    source: { type: "data", value: "iVBORw0KGgo=", mimeType: "image/png" },
  },
  "pièce en cours d'envoi, valeur vide": {
    type: "image",
    source: { type: "data", value: "", mimeType: "image/png" },
  },
  "source file": {
    type: "document",
    source: { type: "file", value: "file-abc", mimeType: "application/pdf" },
  },
  "binary en base64": {
    type: "binary",
    mimeType: "application/pdf",
    data: "JVBERi0xLjQ=",
  },
  "binary sans adresse ni octets": {
    type: "binary",
    mimeType: "image/png",
    id: "abc",
  },
  "texte qui cite une adresse": { type: "text", text: URL_PUBLIQUE },
  // CopilotKit ne lit que `text` d'une partie de texte : un champ `url` n'y désigne rien.
  "texte portant un champ url": {
    type: "text",
    text: "Bonjour",
    url: URL_PUBLIQUE,
  },
};

const nothingToLoad = async (): Promise<StoredAttachment | null> => {
  throw new Error("rien ne doit être lu");
};

describe("le premier verrou : chaque fichier désigné par une adresse devient une note (#1008)", () => {
  for (const [forme, part] of Object.entries(PAR_ADRESSE)) {
    test(forme, async () => {
      const texte = { type: "text", text: "Que montre ce fichier ?" };
      const resolu = await resolveAttachmentParts([texte, part], nothingToLoad);
      expect(resolu).toEqual([
        texte,
        { type: "text", text: NOTE_FICHIER_PAR_ADRESSE },
      ]);
      expect(JSON.stringify(resolu)).not.toContain("exemple.test");
      expect(JSON.stringify(resolu)).not.toContain("169.254");
      expect(JSON.stringify(resolu)).not.toContain("hostname");
    });
  }

  test("la note ne dit pas l'adresse", () => {
    expect(NOTE_FICHIER_PAR_ADRESSE).not.toMatch(/https?:/);
  });

  test("ce qui ne désigne pas d'adresse est rendu tel quel, par identité", async () => {
    for (const part of Object.values(SANS_ADRESSE)) {
      const content = [part];
      expect(await resolveAttachmentParts(content, nothingToLoad)).toBe(
        content,
      );
    }
  });

  test("une pièce jointe du déploiement est lue, la partie par adresse à côté devient une note, sans rien débiter", async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const lus: string[] = [];
    const budget = newInlineBudget(1_000);
    const resolu = await resolveAttachmentParts(
      [
        {
          type: "image",
          source: { type: "url", value: "/api/attachments/img1" },
        },
        PAR_ADRESSE["image, source url"],
      ],
      async (id) => {
        lus.push(id);
        return { mimeType: "image/png", name: "photo.png", bytes };
      },
      "fail",
      budget,
    );
    expect(lus).toEqual(["img1"]);
    expect(resolu).toEqual([
      {
        type: "image",
        source: {
          type: "data",
          value: bytes.toString("base64"),
          mimeType: "image/png",
        },
      },
      { type: "text", text: NOTE_FICHIER_PAR_ADRESSE },
    ]);
    expect(budget.remaining).toBe(1_000 - bytes.length);
  });

  test("dans l'historique comme dans le message demandé, la note remplace la partie sans faire échouer le tour", async () => {
    for (const onMissing of ["fail", "note"] as const)
      expect(
        await resolveAttachmentParts(
          [PAR_ADRESSE["document, source url"]],
          nothingToLoad,
          onMissing,
          newInlineBudget(0),
        ),
      ).toEqual([{ type: "text", text: NOTE_FICHIER_PAR_ADRESSE }]);
  });
});

describe("le deuxième verrou : le téléchargeur des collègues IA intégrés refuse toute adresse (#1008)", () => {
  test("sans adresse, l'AI SDK l'appelle quand même à chaque pas : une liste vide rend une liste vide", async () => {
    expect(await aucunTelechargement([])).toEqual([]);
  });

  test("une adresse que le serveur téléchargerait est refusée", async () => {
    await expect(
      aucunTelechargement([
        { url: new URL(URL_PUBLIQUE), isUrlSupportedByModel: false },
      ]),
    ).rejects.toThrow(TELECHARGEMENT_REFUSE);
  });

  test("une adresse que le fournisseur prendrait est refusée aussi : elle ne lui est pas confiée", async () => {
    await expect(
      aucunTelechargement([
        {
          url: new URL("http://169.254.169.254/latest/meta-data/"),
          isUrlSupportedByModel: true,
        },
      ]),
    ).rejects.toThrow(TELECHARGEMENT_REFUSE);
  });

  test("un collègue IA sur un modèle de plan le porte aussi (#1018)", () => {
    const model = {
      provider: "anthropic",
      defaultModel: "claude-sonnet-4-5",
    } as const;
    const plan = new PlanModel(
      planDeTest("claude", "http://harnais.exemple.test"),
      "general-assistant",
      { threadId: "fil-1" },
    );
    const configuration = builtInAgentConfiguration(
      {
        id: "general-assistant",
        name: "General Assistant",
        type: "built_in",
        systemPrompt: "Be helpful.",
      },
      model,
      null,
      [],
      undefined,
      [],
      undefined,
      plan,
    ) as { model?: unknown; urlDownload?: unknown };
    // C'est bien le chemin du plan.
    expect(configuration.model).toBe(plan);
    expect(configuration.urlDownload).toBe(aucunTelechargement);
  });

  test("le refus ne dit pas l'adresse", () => {
    expect(TELECHARGEMENT_REFUSE).not.toMatch(/https?:/);
  });

  test("chaque configuration d'un collègue IA intégré le porte", () => {
    const configuration = builtInAgentConfiguration(
      {
        id: "general-assistant",
        name: "General Assistant",
        type: "built_in",
        systemPrompt: "Be helpful.",
      },
      { provider: "openai", defaultModel: "gpt-5.6-terra" },
      "openai-secret",
      [],
      undefined,
      [],
      undefined,
      undefined,
      new Set(),
      new Date("2026-12-10T15:44:00Z"),
    );
    expect(configuration).toMatchObject({
      urlDownload: aucunTelechargement,
    });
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

/**
 * Le collègue IA du paquet d'exemple construit comme le serveur le construit, mais sans chargeur de
 * pièces jointes : le premier verrou ne passe pas, seul le deuxième tient.
 */
async function sansPremierVerrou(api: "responses" | "chat") {
  endpoint = startOpenAICompatibleEndpoint({
    responsesApi: api === "responses",
  });
  for (const name of VARIABLES) delete process.env[name];
  process.env.OPENAI_BASE_URL = endpoint.baseUrl;
  process.env.COPILOTKIT_OPENAI_API = api;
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
    async () => "synthetic-model-key",
  );
  const agent = agents["general-assistant"]?.clone();
  if (!agent) throw new Error("aucun collègue IA construit");
  return agent;
}

describe("sans le premier verrou, le deuxième fait échouer le tour avant le fournisseur (#1008)", () => {
  for (const api of ["responses", "chat"] as const)
    for (const forme of [
      "image, source url",
      "document, source url",
      "image, source data portant une adresse interne",
    ])
      test(`${api}, ${forme}`, async () => {
        const agent = await sansPremierVerrou(api);
        agent.setMessages([
          {
            id: "personne-1",
            role: "user",
            content: [
              { type: "text", text: "Que montre ce fichier ?" },
              PAR_ADRESSE[forme],
            ],
          } as Message,
        ]);
        // Le runtime écrit l'échec dans le journal du serveur : sans l'adresse.
        const journal = spyOn(console, "error").mockImplementation(() => {});
        try {
          await expect(agent.runAgent()).rejects.toThrow(TELECHARGEMENT_REFUSE);
          const ecrit = JSON.stringify(
            journal.mock.calls.map((call) => call.map(String)),
          );
          expect(ecrit).not.toContain("exemple.test");
          expect(ecrit).not.toContain("169.254");
        } finally {
          journal.mockRestore();
        }
        expect(endpoint?.requests).toEqual([]);
      });
});
