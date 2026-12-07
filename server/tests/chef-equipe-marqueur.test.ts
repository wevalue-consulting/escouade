// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import { createAgentRoutes } from "../src/agents/routes";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";

/**
 * Escouade (#81, spec 16) : la page d'un collègue IA et l'origine de ses droits `bot`. Le marqueur
 * de chef d'équipe est retiré : ni route pour l'écrire, ni `teamLead` dans la réponse. Le fichier
 * garde son nom, celui que cite le banc `mutants-chef-equipe.ts`.
 */

const admin = {
  id: "admin-1",
  email: "a@escouade.test",
  role: "admin",
} as const;

function profile(id: string): AgentProfile {
  return {
    id,
    name: "Chef",
    title: "Coordination",
    roleDescription: "Répartit.",
    avatarSeed: "tete-19",
    visibility: "public",
    ownerUserId: null,
    systemOwned: true,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
  };
}

type Team = NonNullable<
  NonNullable<Parameters<typeof createAgentRoutes>[5]>["team"]
>;

/** La route avec un faux magasin des profils, un faux registre et une fausse origine des droits. */
function appWith(
  options: {
    who?: { id: string; email: string; role: "admin" | "user" };
    team?: Partial<Team> | null;
    known?: boolean;
  } = {},
) {
  const reads: string[] = [];
  const events: AuditEventInput[] = [];
  const store = {
    async get(_actor: unknown, id: string) {
      reads.push(id);
      return options.known === false ? null : profile(id);
    },
  } as unknown as AgentProfileStore;
  const auditStore: AuditStore = {
    insert: async (event) => {
      events.push(event);
    },
  };
  const team: Team = {
    packageBotGrants: async () => [],
    ...(options.team ?? {}),
  };
  const asWho: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", options.who ?? admin);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createAgentRoutes(store, asWho, false, auditStore, new Set(), {
      enabled: true,
      reachableFrom: async () => ["courrier", "veille"],
      ...(options.team === null ? {} : { team }),
    }),
  );
  return { app, reads, events };
}

describe("le marqueur de chef d'équipe n'existe plus", () => {
  test("PUT /api/agents/:id/team-lead : la route n'existe plus, rien n'est lu ni inscrit", async () => {
    const { app, reads, events } = appWith();
    const response = await app.request("/chef-equipe/team-lead", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ teamLead: true }),
    });
    expect(response.status).toBe(404);
    expect(reads).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe("GET /api/agents/:id/handoff dit ce qui vient du paquet", () => {
  test("les droits du paquet sont dans la réponse, sans marqueur", async () => {
    const { app } = appWith({
      team: { packageBotGrants: async () => ["courrier"] },
    });
    const body = (await (await app.request("/chef-equipe/handoff")).json()) as {
      handoff: unknown;
    };
    expect(body.handoff).toEqual({
      enabled: true,
      canGrant: true,
      reachable: ["courrier", "veille"],
      grantable: false,
      fromPackage: ["courrier"],
    });
  });

  test("sans magasin des droits : rien du paquet", async () => {
    const { app } = appWith({ team: null });
    const body = (await (await app.request("/chef-equipe/handoff")).json()) as {
      handoff: Record<string, unknown>;
    };
    expect(body.handoff.fromPackage).toEqual([]);
    expect(body.handoff).not.toHaveProperty("teamLead");
  });
});
