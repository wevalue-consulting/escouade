// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import { createAgentRoutes } from "../src/agents/routes";
import {
  NOT_TEAM_LEAD,
  type TeamLead,
  TeamLeadRefusedError,
  type TeamLeadWrite,
  teamLeadChange,
  teamLeadOf,
} from "../src/agents/team-lead";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";

/*
 * Escouade (#81) : le marqueur de chef d'équipe vu par la page d'un collègue IA, sans base.
 *
 * Les règles de `team-lead.ts` (qui est chef d'équipe, ce que l'écran peut changer), puis la route
 * `PUT /api/agents/:id/team-lead` et ce que `GET /api/agents/:id/handoff` en dit. Le chemin réel,
 * avec Postgres et la synchronisation du paquet, est dans `chef-equipe-marqueur-sync.test.ts`.
 */

describe("qui est chef d'équipe", () => {
  test("un collègue intégré marqué l'est, et l'écran peut retirer un marqueur qu'il a posé", () => {
    expect(
      teamLeadOf("built_in", { systemPrompt: "Aide.", teamLead: true }),
    ).toEqual({
      on: true,
      fromPackage: false,
      alsoByAdmin: false,
      markable: true,
    });
  });

  test("un collègue intégré sans marqueur ne l'est pas, mais peut l'être", () => {
    expect(teamLeadOf("built_in", { systemPrompt: "Aide." })).toEqual({
      ...NOT_TEAM_LEAD,
      markable: true,
    });
    // `teamLead: false`, qu'un ancien geste aurait pu laisser, ne fait pas un chef d'équipe.
    expect(teamLeadOf("built_in", { teamLead: false }).on).toBe(false);
  });

  test("un collègue distant ne l'est jamais, même avec un marqueur laissé dans sa configuration", () => {
    for (const type of ["remote_ag_ui", "remote_mastra"]) {
      expect(
        teamLeadOf(type, { endpoint: "http://distant", teamLead: true }),
      ).toEqual(NOT_TEAM_LEAD);
    }
  });

  test("seul un marqueur au nom du paquet vient du paquet ; au crédit d'un administrateur, c'est le sien", () => {
    expect(
      teamLeadOf("built_in", { teamLead: true, teamLeadFromPackage: true }),
    ).toEqual({
      on: true,
      fromPackage: true,
      alsoByAdmin: false,
      markable: true,
    });
    // `false` : un administrateur l'avait posé avant que le paquet le déclare (#80). Le crédit lui
    // reste, comme pour un droit `bot` : l'écran garde l'interrupteur, et dit que le paquet le
    // déclare aussi.
    expect(
      teamLeadOf("built_in", { teamLead: true, teamLeadFromPackage: false }),
    ).toEqual({
      on: true,
      fromPackage: false,
      alsoByAdmin: true,
      markable: true,
    });
  });

  test("une configuration enregistrée en chaîne JSON se lit comme un objet", () => {
    expect(teamLeadOf("built_in", JSON.stringify({ teamLead: true })).on).toBe(
      true,
    );
    expect(teamLeadOf("built_in", "pas du JSON")).toEqual({
      ...NOT_TEAM_LEAD,
      markable: true,
    });
  });
});

describe("ce que l'écran peut changer", () => {
  test("marquer pose teamLead sans toucher au reste ni écrire teamLeadFromPackage", () => {
    expect(teamLeadChange("built_in", { systemPrompt: "Aide." }, true)).toEqual(
      {
        configuration: { systemPrompt: "Aide.", teamLead: true },
      },
    );
  });

  test("démarquer retire la clé posée à l'écran", () => {
    expect(
      teamLeadChange(
        "built_in",
        { systemPrompt: "Aide.", teamLead: true },
        false,
      ),
    ).toEqual({ configuration: { systemPrompt: "Aide." } });
  });

  test("une chaîne JSON est réécrite en objet", () => {
    expect(
      teamLeadChange(
        "built_in",
        JSON.stringify({ systemPrompt: "Aide." }),
        true,
      ),
    ).toEqual({ configuration: { systemPrompt: "Aide.", teamLead: true } });
  });

  test("un collègue distant ne peut être ni marqué ni démarqué", () => {
    expect(
      teamLeadChange("remote_ag_ui", { endpoint: "http://d" }, true),
    ).toEqual({
      refused: "remote",
    });
    expect(
      teamLeadChange(
        "remote_mastra",
        { endpoint: "http://d", teamLead: true },
        false,
      ),
    ).toEqual({ refused: "remote" });
  });

  test("un marqueur au nom du paquet ne se retire pas à l'écran", () => {
    expect(
      teamLeadChange(
        "built_in",
        { teamLead: true, teamLeadFromPackage: true },
        false,
      ),
    ).toEqual({ refused: "from_package" });
  });

  test("un marqueur au crédit d'un administrateur se retire à l'écran, même si le paquet le déclare aussi", () => {
    // La mention reste : le paquet le déclare toujours, et `declaredTeamLead` ne la lit plus sans
    // `teamLead`. Au démarrage suivant, il le redonne à son nom.
    expect(
      teamLeadChange(
        "built_in",
        { systemPrompt: "Aide.", teamLead: true, teamLeadFromPackage: false },
        false,
      ),
    ).toEqual({
      configuration: { systemPrompt: "Aide.", teamLeadFromPackage: false },
    });
  });

  test("un geste qui ne change rien n'écrit rien", () => {
    expect(teamLeadChange("built_in", { teamLead: true }, true)).toEqual({
      unchanged: true,
    });
    expect(teamLeadChange("built_in", {}, false)).toEqual({ unchanged: true });
    // Marquer un chef que le paquet déclare : il l'est déjà.
    expect(
      teamLeadChange(
        "built_in",
        { teamLead: true, teamLeadFromPackage: true },
        true,
      ),
    ).toEqual({ unchanged: true });
  });
});

const admin = {
  id: "admin-1",
  email: "a@escouade.test",
  role: "admin",
} as const;
const member = {
  id: "user-1",
  email: "m@escouade.test",
  role: "user",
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

/** La route avec un faux magasin des profils, un faux registre et un faux marqueur. */
function appWith(
  options: {
    who?: { id: string; email: string; role: "admin" | "user" };
    team?: Partial<Team> | null;
    known?: boolean;
  } = {},
) {
  const reads: string[] = [];
  const writes: [string, boolean][] = [];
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
    teamLeadOf: async () => ({ ...NOT_TEAM_LEAD, markable: true }),
    setTeamLead: async (agentId, on): Promise<TeamLeadWrite> => {
      writes.push([agentId, on]);
      return {
        changed: true,
        teamLead: {
          on,
          fromPackage: false,
          alsoByAdmin: false,
          markable: true,
        },
      };
    },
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
  return { app, reads, writes, events };
}

const put = (app: Hono<{ Variables: AppVariables }>, body: unknown) =>
  app.request("/chef-equipe/team-lead", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("PUT /api/agents/:id/team-lead", () => {
  test("un administrateur marque un collègue : écrit, puis inscrit au registre", async () => {
    const { app, writes, events } = appWith();
    const response = await put(app, { teamLead: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      teamLead: {
        on: true,
        fromPackage: false,
        alsoByAdmin: false,
        markable: true,
      },
    });
    expect(writes).toEqual([["chef-equipe", true]]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: "bot.team_lead_marked",
      targetType: "agent",
      targetId: "chef-equipe",
      actorUserId: "admin-1",
      payload: { bot: "chef-equipe", actor: "a@escouade.test" },
    });
  });

  test("retirer le marqueur est inscrit sous son propre nom", async () => {
    const { app, writes, events } = appWith();
    expect((await put(app, { teamLead: false })).status).toBe(200);
    expect(writes).toEqual([["chef-equipe", false]]);
    expect(events.map(({ eventType }) => eventType)).toEqual([
      "bot.team_lead_unmarked",
    ]);
  });

  test("un geste qui ne change rien n'écrit rien au registre", async () => {
    const { app, events } = appWith({
      team: {
        setTeamLead: async () => ({
          changed: false,
          teamLead: {
            on: true,
            fromPackage: false,
            alsoByAdmin: false,
            markable: true,
          },
        }),
      },
    });
    expect((await put(app, { teamLead: true })).status).toBe(200);
    expect(events).toEqual([]);
  });

  test("une personne qui n'est pas administratrice est refusée avant toute lecture", async () => {
    const { app, reads, writes, events } = appWith({ who: member });
    const response = await put(app, { teamLead: true });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Only an admin can do this.",
      code: "auth.admin_only",
      params: {},
    });
    // Ni « introuvable », ni « distant », ni « vient du paquet » : rien n'a été lu.
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
    expect(events).toEqual([]);
  });

  test("teamLead doit être un booléen", async () => {
    const { app, writes } = appWith();
    for (const body of [{}, { teamLead: "oui" }, { teamLead: 1 }, null]) {
      expect((await put(app, body)).status).toBe(400);
    }
    expect(writes).toEqual([]);
  });

  test("un collègue que l'administrateur ne trouve pas : introuvable, rien d'écrit", async () => {
    const { app, writes } = appWith({ known: false });
    expect((await put(app, { teamLead: true })).status).toBe(404);
    expect(writes).toEqual([]);
  });

  test("un collègue distant est refusé en 409, avec le motif, sans trace d'un changement", async () => {
    const { app, events } = appWith({
      team: {
        setTeamLead: async () => {
          throw new TeamLeadRefusedError("remote");
        },
      },
    });
    const response = await put(app, { teamLead: true });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      /*
       * Escouade (#151) : juste aussi pour un collègue créé dans l'interface d'un déploiement à
       * `MANAGED_AGENT_AG_UI_URL`, enregistré à l'adresse que le déploiement lui donne et dit
       * « Intégré » sur sa page : le refus ne parle plus seulement de « sa propre adresse ».
       */
      error:
        "This Bot can't be a team lead: it is linked to an address, its own or the one this deployment gives Bots created in the app. Only a Bot this server runs itself can be one.",
      refusal: "remote",
    });
    expect(events).toEqual([]);
  });

  test("un marqueur que le paquet déclare ne se retire pas : 409, avec le motif", async () => {
    const { app, events } = appWith({
      team: {
        setTeamLead: async () => {
          throw new TeamLeadRefusedError("from_package");
        },
      },
    });
    const response = await put(app, { teamLead: false });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { refusal: string; error: string };
    expect(body.refusal).toBe("from_package");
    expect(body.error).toContain("team_lead");
    expect(events).toEqual([]);
  });

  test("sans magasin des droits, aucun collègue n'est marquable", async () => {
    const { app } = appWith({ team: null });
    expect((await put(app, { teamLead: true })).status).toBe(404);
  });
});

describe("GET /api/agents/:id/handoff dit le marqueur et ce qui vient du paquet", () => {
  test("le marqueur et les droits du paquet sont dans la réponse", async () => {
    const lead: TeamLead = {
      on: true,
      fromPackage: true,
      alsoByAdmin: false,
      markable: true,
    };
    const { app } = appWith({
      team: {
        teamLeadOf: async () => lead,
        packageBotGrants: async () => ["courrier"],
      },
    });
    const body = (await (await app.request("/chef-equipe/handoff")).json()) as {
      handoff: unknown;
    };
    expect(body.handoff).toEqual({
      enabled: true,
      canGrant: true,
      reachable: ["courrier", "veille"],
      grantable: false,
      teamLead: lead,
      fromPackage: ["courrier"],
    });
  });

  test("sans magasin des droits : ni chef d'équipe, ni marquable, rien du paquet", async () => {
    const { app } = appWith({ team: null });
    const body = (await (await app.request("/chef-equipe/handoff")).json()) as {
      handoff: { teamLead: TeamLead; fromPackage: string[] };
    };
    expect(body.handoff.teamLead).toEqual(NOT_TEAM_LEAD);
    expect(body.handoff.fromPackage).toEqual([]);
  });
});
