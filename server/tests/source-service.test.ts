// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { grantedTools } from "../src/plugins/tools";
import { accessFor } from "../src/plugins/access";
import { catalogueEntry } from "../src/plugins/catalogue";
import type { SourceServiceScope } from "../src/plugins/plugin-store/source-scopes";
import {
  decideSourceService,
  sourceServiceKey,
} from "../src/plugins/source-service";

const bot = {
  provenance: "first-party",
  url: "builtin://albert",
  authScheme: null,
};
const access = accessFor(bot, catalogueEntry("albert"));
const input = {
  actorId: "personne",
  title: "Collections Albert",
  serverId: "albert",
  toolName: "search_collection_17",
  access,
};
const finances: SourceServiceScope = { kind: "service", name: "Finances" };

describe("le service d'une source à clé d'instance", () => {
  test("relit le service de la personne du tour et le classement de la collection", async () => {
    let membership = ["Finances", "Personnel"];
    const directory = {
      declared: ["Finances", "Personnel"],
      servicesOf: async (id: string) => {
        expect(id).toBe("personne");
        return membership;
      },
    };
    const getScope = async (serverId: string, tool: string | null) => {
      expect([serverId, tool]).toEqual(["albert", "search_collection_17"]);
      return finances;
    };
    expect(await decideSourceService(directory, getScope, input)).toEqual({
      allowed: true,
      scope: finances,
    });
    membership = ["Personnel"];
    expect(await decideSourceService(directory, getScope, input)).toEqual({
      allowed: false,
      reason:
        "Collections Albert appartient au service Finances, dont vous ne faites pas partie : rien n'a été lu.",
    });
  });

  test("le faux Albert ne reçoit aucun appel pour une administration hors du service", async () => {
    const appels: string[] = [];
    // Ce double garde le nom des opérations. Il ne contient aucun passage et ne fait aucune requête.
    const fauxAlbert = (outil: string) => appels.push(outil);
    const decision = await decideSourceService(
      {
        declared: ["Finances", "Personnel"],
        servicesOf: async () => ["Personnel"],
      },
      async () => finances,
      { ...input, actorId: "administration-fictive" },
    );
    if (decision.allowed) fauxAlbert(input.toolName);
    expect(appels).toEqual([]);
  });

  test("une source commune est accessible à une personne sans service, une source non classée reste fermée", async () => {
    const directory = { declared: ["Finances"], servicesOf: async () => [] };
    const common: SourceServiceScope = { kind: "common" };
    expect(
      await decideSourceService(directory, async () => common, input),
    ).toEqual({ allowed: true, scope: common });
    for (const scope of [null, { kind: "service", name: "Ancien" }] as const) {
      expect(
        (await decideSourceService(directory, async () => scope, input))
          .allowed,
      ).toBe(false);
    }
  });

  test("l'instance historique et le compte personnel ne demandent aucun classement", async () => {
    const unused = async (): Promise<never> => {
      throw new Error("Lecture de classement ou d'appartenance inattendue.");
    };
    expect(
      await decideSourceService(
        { declared: [], servicesOf: unused },
        unused,
        input,
      ),
    ).toEqual({ allowed: true, scope: null });
    const personal = accessFor(
      { ...bot, url: "https://drive.example.invalid" },
      catalogueEntry("google-drive"),
    );
    expect(
      await decideSourceService(
        { declared: ["Finances"], servicesOf: unused },
        unused,
        { ...input, access: personal },
      ),
    ).toEqual({ allowed: true, scope: null });
  });

  test("un jeton du déploiement et un compte partagé se classent par application", () => {
    const custom = accessFor(
      {
        provenance: "custom",
        url: "https://service.example.invalid",
        authScheme: null,
      },
      null,
    );
    expect(sourceServiceKey(custom, null, "lire")).toEqual({ toolName: null });
    const shared = accessFor(
      {
        provenance: "composio",
        url: "composio://essai",
        authScheme: "OAUTH2",
        accountMode: "shared",
      },
      null,
    );
    expect(sourceServiceKey(shared, "shared", "lire", "OAUTH2")).toEqual({
      toolName: null,
    });
    expect(sourceServiceKey(shared, "shared", "lire", "NO_AUTH")).toBeNull();
    const grist = accessFor(
      { ...bot, url: "builtin://grist" },
      catalogueEntry("grist"),
    );
    expect(sourceServiceKey(grist, null, "lire")).toBeNull();
  });
});

test("chaque lecture d'une source classée repasse au magasin, même avec les mêmes arguments", async () => {
  let passages = 0;
  const [lecture] = await grantedTools({
    botId: "collegue",
    actorId: "personne",
    store: {
      listForAgent: async () => ({
        tools: [
          {
            ref: "albert/search_collection_17",
            toolName: "recherche",
            description: "",
            inputSchema: { type: "object" },
            destructive: false,
            read: true,
          },
        ],
        skills: [],
      }),
      accountChoicesForServers: async () => new Map(),
      callTool: async () => ({
        text: `lecture ${++passages}`,
        isError: false,
        recheckSourceService: true,
      }),
    },
  });
  expect(await lecture!.execute({})).toContain("lecture 1");
  expect(await lecture!.execute({})).toContain("lecture 2");
});
