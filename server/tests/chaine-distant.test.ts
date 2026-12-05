// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HttpAgent, type RunAgentInput } from "@ag-ui/client";
import { EMPTY } from "rxjs";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { mintRunAssertion } from "../src/agents/callback-token";
import { CHAINE_PROP } from "../src/agents/chaine";
import { createAgentFetch } from "../src/agents/endpoint";
import { createApp } from "../src/app";
import { dansLaChaine } from "../src/audit";
import { loadConfig } from "../src/config";
import { standingRoleMessage } from "../src/copilot";
import type { PluginStore } from "../src/plugins/store";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#155) : la chaîne d'un collègue IA distant, sans base. L'assertion signée de son run
 * porte la chaîne que la porte a posée ; un appel d'outil qu'il fait par `/api/agent-tools/call`
 * écrit sous cette chaîne ; un refus de composer son adresse la nomme.
 */

describe("un collègue IA distant", () => {
  test("son assertion est signée avec la chaîne des forwardedProps du run", async () => {
    const signees: (string | undefined)[] = [];
    const remote = spyOn(HttpAgent.prototype, "run").mockImplementation(
      () => EMPTY,
    );
    try {
      const custom = {
        id: "custom",
        name: "Custom",
        roleDescription: "Aider.",
        title: "Agent externe",
      };
      const resolver = createActorAgentResolver({
        loadAgents: async () => [
          {
            ...custom,
            type: "remote_ag_ui" as const,
            endpoint: "https://custom.test/ag-ui",
            standingMessage: standingRoleMessage(custom),
          },
        ],
        model: { provider: "openai", defaultModel: "unused" },
        resolveModelApiKey: async () => "synthetic-key",
        signRunForActor:
          () => (_botId, _runId, _threadId, _previous, chaine) => {
            signees.push(chaine);
            return "assertion-signee";
          },
      });
      const agent = await resolver.resolveAgentForActor(
        { id: "personne", role: "user" },
        "custom",
      );
      const chaine = randomUUID();
      agent.messages = [{ id: "q", role: "user", content: "Bonjour" }];
      await agent.runAgent({ forwardedProps: { [CHAINE_PROP]: chaine } });
      expect(signees).toEqual([chaine]);
      const envoye = remote.mock.calls[0]?.[0] as RunAgentInput | undefined;
      expect(envoye?.forwardedProps).toMatchObject({
        openbotRun: "assertion-signee",
      });
    } finally {
      remote.mockRestore();
    }
  });

  test("un appel d'outil par /api/agent-tools/call écrit sous la chaîne de l'assertion", async () => {
    const config = loadConfig(
      testEnvironment({ AGENT_TOOL_TOKEN: "jeton-du-deploiement" }),
    );
    const ecrites: Record<string, unknown>[] = [];
    // Le magasin d'outils, réduit à l'entrée qu'il écrirait : `dansLaChaine` est ce qu'y applique le registre.
    const pluginStore = {
      brokerProvider: "composio" as const,
      callTool: async () => {
        ecrites.push(dansLaChaine({ tool: "lire" }));
        return { text: "ok" };
      },
    } as unknown as PluginStore;
    const app = createApp(
      config,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      pluginStore,
    );
    const chaine = randomUUID();
    const reponse = await app.request(
      "http://openbot.local/api/agent-tools/call",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openbot-agent-token": "jeton-du-deploiement",
        },
        body: JSON.stringify({
          name: "mcp__linear__LINEAR_LIST_ISSUES",
          args: {},
          run: mintRunAssertion(
            { botId: "custom", actorId: "personne", runId: "run-1", chaine },
            config.keyEncryptionKey,
          ),
        }),
      },
    );
    expect(reponse.status).toBe(200);
    expect(ecrites).toEqual([{ tool: "lire", chaine }]);
  });

  test("un refus de composer son adresse nomme la chaîne que porte le corps du run", async () => {
    const refus: { address: string; chaine?: string }[] = [];
    const appels: string[] = [];
    const composer = createAgentFetch({
      fetchImpl: (async (url: string) => {
        appels.push(url);
        return new Response("non");
      }) as never,
      onRefusal: (refusal) => refus.push(refusal),
    });
    const chaine = randomUUID();
    await expect(
      composer("http://169.254.169.254/latest/meta-data/", {
        method: "POST",
        body: JSON.stringify({ forwardedProps: { [CHAINE_PROP]: chaine } }),
      }),
    ).rejects.toThrow();
    // Un corps sans chaîne, ou qui n'est pas du JSON, n'en nomme aucune.
    await expect(
      composer("http://169.254.169.254/latest/meta-data/", {
        method: "POST",
        body: "pas du JSON",
      }),
    ).rejects.toThrow();
    expect(appels).toEqual([]);
    expect(refus.map((un) => un.chaine ?? null)).toEqual([chaine, null]);
  });
});
