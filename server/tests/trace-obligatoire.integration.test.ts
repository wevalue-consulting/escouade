// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#549, décision du 10 décembre 2026) : un changement et sa trace s'écrivent dans la même
 * transaction, et les gestes d'arrêt se font même quand le registre est en panne.
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne
 * dont l'auteur est la personne `PANNE`, tirée au hasard : les autres suites, et les autres
 * personnes, écrivent comme avant. Il est retiré à la fin. Il vérifie aussi, pour la personne
 * `TEMOIN`, que la ligne `bot.created` voit le collègue IA pas encore validé, ce qui n'est vrai que
 * sur la transaction de la création.
 *
 * Pour chaque changement : la réponse 503 `audit.write_failed` (ou l'erreur levée, pour un
 * changement sans route), et rien n'a changé dans la base. Pour chaque geste d'arrêt : le geste
 * est fait, la réponse le dit, et la ligne manquée part au journal du serveur.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { RunAssertion } from "../src/agents/callback-token";
import { createHandoffDesk, HANDOFF_KIND } from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDED_OVER,
  HANDOFF_TOOL,
} from "../src/agents/handoff-tool";
import { createBotLifecycleStore } from "../src/agents/lifecycle";
import { createBotReset } from "../src/agents/lifecycle-reset";
import { createBotLifecycleRoutes } from "../src/agents/lifecycle-routes";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import type { AgentProfileStore } from "../src/agents/profile-store";
import { createAgentRoutes } from "../src/agents/routes";
import { createWakeUpStore, WAKE_UP_KIND } from "../src/agents/wake-up";
import { createActivityStore } from "../src/activity/activity";
import { auditRoutineStore, guardDeliveryStore } from "../src/admin/controls";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import {
  reconcileDirectoryState,
  SCIM_REVOKED_BY_PREFIX,
} from "../src/auth/scim";
import {
  createChannelRoutes,
  createChannelStore,
  supprimerUneConversation,
} from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentPreferences,
  agentProfiles,
  agents,
  auditEvents,
  botLifecycle,
  channels,
  deliveryBindings,
  identityLinkChallenges,
  identityLinks,
  responsibilityEvents,
  revokedAccess,
  routineRuns,
  routines,
  workItems,
} from "../src/db/schema";
import { createDeliveryStore } from "../src/delivery/store";
import { DeliveryRefusedError } from "../src/delivery/types";
import { GITHUB_DOTCOM_REALM, slackRealm } from "../src/identity/providers";
import { createIdentityStore } from "../src/identity/store";
import { createResponsibilityStore } from "../src/responsibilities/store";
import { callTool, useRoutineTools } from "../src/plugins/builtin-routines";
import { createRoutineRoutes } from "../src/routines/routes";
import { createRoutineStore } from "../src/routines/store";
import { inscription, TraceRefuseeError } from "../src/trace-obligatoire";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { createWorkQueue } from "../src/work/queue";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** La personne dont le registre refuse toute ligne. */
const PANNE = `test549b-panne-${suffixe}`;
/** La personne dont la ligne `bot.created` doit voir le collègue IA avant sa validation. */
const TEMOIN = `test549b-temoin-${suffixe}`;
const FONCTION = `test549b_registre_${suffixe}`;
const CODE = "audit.write_failed";

const panne = { id: PANNE, email: `${PANNE}@example.invalid`, role: "user" };
const temoin = { id: TEMOIN, email: `${TEMOIN}@example.invalid`, role: "user" };
const agentIds: string[] = [];

beforeAll(async () => {
  await seedPeople(database, [PANNE, TEMOIN]);
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' or new.target_id = '${PANNE}' then
          raise exception 'registre en panne (test #549)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'bot.created'
           and not exists (select 1 from public.agent_profiles where agent_id = new.target_id) then
          raise exception 'trace écrite hors de la transaction du changement (test #549)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'agent.handoff_offered'
           and not exists (select 1 from public.work_items
                           where kind = '${HANDOFF_KIND}' and payload->>'runId' = new.payload->>'run') then
          raise exception 'relais inscrit hors de la transaction de sa mise en file (test #549)';
        end if;
        return new;
      end $f$;
      create trigger ${FONCTION} before insert on public.audit_events
        for each row execute function public.${FONCTION}();
    `),
  );
});

afterAll(async () => {
  await database.execute(
    sql.raw(`
      drop trigger if exists ${FONCTION} on public.audit_events;
      drop function if exists public.${FONCTION}();
    `),
  );
  await database
    .delete(revokedAccess)
    .where(like(revokedAccess.email, `test549b-%-${suffixe}@example.invalid`));
  for (const id of agentIds)
    await database.delete(agents).where(eq(agents.id, id));
  await removePeople(database, [PANNE, TEMOIN]);
  await database.$client.close();
});

const profiles = createAgentProfileStore(database, undefined);
const channelStore = createChannelStore(
  database,
  profiles,
  createThreadIdentity("test-deployment"),
);

function as(actor: typeof panne): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (context, next) => {
    context.set("actor", actor as never);
    await next();
  };
}

/** Ce que le serveur écrit à son journal pendant `geste`. */
async function journal<T>(
  geste: () => T | Promise<T>,
): Promise<{ resultat: T; lignes: string }> {
  const lignes: string[] = [];
  const avant = console.error;
  console.error = (...args: unknown[]) => {
    lignes.push(args.map(String).join(" "));
  };
  try {
    return { resultat: await geste(), lignes: lignes.join("\n") };
  } finally {
    console.error = avant;
  }
}

async function refuse(reponse: Response) {
  expect(reponse.status).toBe(503);
  const corps = (await reponse.json()) as { code?: string; error?: string };
  expect(corps.code).toBe(CODE);
  expect(corps.error).toContain("audit trail couldn't record it");
}

async function collegue(
  actor: typeof panne,
  nom = "Témoin",
): Promise<AgentProfile> {
  const agent = await profiles.create(actor as never, {
    name: nom,
    title: "Collègue de test",
    roleDescription: "Répond aux questions du test.",
    visibility: "private",
    systemPrompt: "Répond aux questions du test.",
  });
  agentIds.push(agent.id);
  return agent;
}

const json = (method: string, body?: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const VALIDE = {
  name: "Nouveau",
  title: "Collègue de test",
  roleDescription: "Répond aux questions du test.",
  visibility: "private",
};

function routesDesCollegues(actor: typeof panne) {
  return new Hono().route(
    "/api/agents",
    createAgentRoutes(profiles, as(actor), true, auditStore),
  );
}

async function lignesDe(actor: string, eventType: string) {
  return database
    .select({ id: auditEvents.id, targetId: auditEvents.targetId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.actorUserId, actor),
        eq(auditEvents.eventType, eventType),
      ),
    );
}

describe("un collègue IA : chaque changement s'écrit avec sa trace, ou pas du tout (#549)", () => {
  test("créer : le registre en panne, rien n'est créé et la réponse est 503", async () => {
    const avant = await database
      .select({ id: agentProfiles.agentId })
      .from(agentProfiles)
      .where(eq(agentProfiles.ownerUserId, PANNE));
    const { resultat, lignes } = await journal(() =>
      routesDesCollegues(panne).request(
        "http://t/api/agents",
        json("POST", VALIDE),
      ),
    );
    await refuse(resultat);
    expect(lignes).toContain("changement-refuse-sans-trace");
    const apres = await database
      .select({ id: agentProfiles.agentId })
      .from(agentProfiles)
      .where(eq(agentProfiles.ownerUserId, PANNE));
    expect(apres.length).toBe(avant.length);
  });

  test("créer : la trace est écrite dans la transaction de la création", async () => {
    const reponse = await routesDesCollegues(temoin).request(
      "http://t/api/agents",
      json("POST", VALIDE),
    );
    expect(reponse.status).toBe(201);
    const { agent } = (await reponse.json()) as { agent: { id: string } };
    agentIds.push(agent.id);
    const lignes = await lignesDe(TEMOIN, "bot.created");
    expect(lignes.map((ligne) => ligne.targetId)).toContain(agent.id);
  });

  test("modifier : refusé, le nom reste", async () => {
    const agent = await collegue(panne, "Avant");
    const reponse = await routesDesCollegues(panne).request(
      `http://t/api/agents/${agent.id}`,
      json("PATCH", { ...VALIDE, name: "Après" }),
    );
    await refuse(reponse);
    expect((await profiles.get(panne as never, agent.id))?.name).toBe("Avant");
  });

  test("copier : refusé, aucune copie", async () => {
    const agent = await collegue(panne);
    const compte = async () =>
      (
        await database
          .select({ id: agentProfiles.agentId })
          .from(agentProfiles)
          .where(eq(agentProfiles.ownerUserId, PANNE))
      ).length;
    const avant = await compte();
    await refuse(
      await routesDesCollegues(panne).request(
        `http://t/api/agents/${agent.id}/duplicate`,
        json("POST"),
      ),
    );
    expect(await compte()).toBe(avant);
  });

  test("masquer, afficher, épingler, désépingler : refusés, les préférences restent", async () => {
    const agent = await collegue(panne);
    const preference = async () =>
      (
        await database
          .select({
            hiddenAt: agentPreferences.hiddenAt,
            pinnedAt: agentPreferences.pinnedAt,
          })
          .from(agentPreferences)
          .where(
            and(
              eq(agentPreferences.userId, PANNE),
              eq(agentPreferences.agentId, agent.id),
            ),
          )
      )[0];
    const routes = routesDesCollegues(panne);
    await refuse(
      await routes.request(
        `http://t/api/agents/${agent.id}/hide`,
        json("POST"),
      ),
    );
    await refuse(
      await routes.request(`http://t/api/agents/${agent.id}/pin`, json("POST")),
    );
    expect(await preference()).toBeUndefined();
    // Masqué et épinglé sans trace, pour éprouver les gestes inverses.
    await profiles.setHidden(panne as never, agent.id, true);
    await profiles.setPinned(panne as never, agent.id, true);
    await refuse(
      await routes.request(
        `http://t/api/agents/${agent.id}/unhide`,
        json("POST"),
      ),
    );
    await refuse(
      await routes.request(
        `http://t/api/agents/${agent.id}/unpin`,
        json("POST"),
      ),
    );
    const apres = await preference();
    expect(apres?.hiddenAt).not.toBeNull();
    expect(apres?.pinnedAt).not.toBeNull();
  });

  test("donner un jeton de rappel : refusé, aucun jeton", async () => {
    const agent = await collegue(panne);
    await refuse(
      await routesDesCollegues(panne).request(
        `http://t/api/agents/${agent.id}/callback-token`,
        json("POST"),
      ),
    );
    const [row] = await database
      .select({ hash: agentProfiles.callbackTokenHash })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, agent.id));
    expect(row?.hash).toBeNull();
  });
});

describe("un collègue IA : les gestes d'arrêt se font même quand le registre est en panne (#549)", () => {
  test("retirer le jeton de rappel : fait, 204, et la ligne manquée au journal", async () => {
    const agent = await collegue(panne);
    await profiles.issueCallbackToken(panne as never, agent.id);
    const { resultat, lignes } = await journal(() =>
      routesDesCollegues(panne).request(
        `http://t/api/agents/${agent.id}/callback-token`,
        json("DELETE"),
      ),
    );
    expect(resultat.status).toBe(204);
    expect(lignes).toContain("bot-audit-write-failed");
    const [row] = await database
      .select({ hash: agentProfiles.callbackTokenHash })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, agent.id));
    expect(row?.hash).toBeNull();
  });

  test("supprimer le collègue IA : fait, 204, et la ligne manquée au journal", async () => {
    const agent = await collegue(panne);
    const { resultat, lignes } = await journal(() =>
      routesDesCollegues(panne).request(
        `http://t/api/agents/${agent.id}`,
        json("DELETE"),
      ),
    );
    expect(resultat.status).toBe(204);
    expect(lignes).toContain("bot-audit-write-failed");
    const [row] = await database
      .select({ deletedAt: agentProfiles.deletedAt })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, agent.id));
    expect(row?.deletedAt).not.toBeNull();
  });

  const public_ = async (nom: string) => {
    const agent = await profiles.create(panne as never, {
      name: nom,
      title: "Collègue de test",
      roleDescription: "Répond aux questions du test.",
      visibility: "public",
      systemPrompt: "Répond aux questions du test.",
    });
    agentIds.push(agent.id);
    return agent;
  };
  const enregistre = async (id: string) =>
    (
      await database
        .select({
          visibility: agentProfiles.visibility,
          title: agentProfiles.title,
        })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, id))
    )[0];

  test("rendre privé un collègue IA public (un accès retiré) : fait, 200, et la ligne manquée au journal", async () => {
    const agent = await public_("Ouvert");
    const { resultat, lignes } = await journal(() =>
      routesDesCollegues(panne).request(
        `http://t/api/agents/${agent.id}`,
        json("PATCH", {
          name: agent.name,
          title: agent.title,
          roleDescription: agent.roleDescription,
          visibility: "private",
        }),
      ),
    );
    expect(resultat.status).toBe(200);
    expect(lignes).toContain("bot-audit-write-failed");
    expect(lignes).not.toContain("changement-refuse-sans-trace");
    expect((await enregistre(agent.id))?.visibility).toBe("private");
  });

  test("rendre privé et changer autre chose dans le même envoi : privé d'abord, le reste refusé, et la réponse dit les deux", async () => {
    const agent = await public_("Ouvert");
    const { resultat, lignes } = await journal(() =>
      routesDesCollegues(panne).request(
        `http://t/api/agents/${agent.id}`,
        json("PATCH", {
          name: agent.name,
          title: "Autre titre",
          roleDescription: agent.roleDescription,
          visibility: "private",
        }),
      ),
    );
    expect(resultat.status).toBe(503);
    expect(await resultat.json()).toEqual({
      error:
        "The Bot is now private. The rest of the change wasn't made because the audit trail couldn't record it. Try again in a moment, or tell an administrator if it happens again.",
      code: "audit.private_rest_refused",
      params: {},
    });
    expect(lignes).toContain("bot-audit-write-failed");
    expect(lignes).toContain("changement-refuse-sans-trace");
    expect(await enregistre(agent.id)).toEqual({
      visibility: "private",
      title: "Collègue de test",
    });
  });
});

describe("le cycle de vie d'un collègue IA (#549)", () => {
  const lifecycle = createBotLifecycleStore(database);
  const sansRegistre = createWakeUpStore(database);
  const routes = () =>
    new Hono().route(
      "/api/bots",
      createBotLifecycleRoutes(
        {
          lifecycle,
          reset: createBotReset({
            database,
            softDeleteChannel: (transaction, actor, channelId) =>
              supprimerUneConversation(transaction, [], actor, channelId),
          }),
          activity: createActivityStore(database),
          wakeUps: createWakeUpStore(database, { auditStore }),
          profiles: { get: (actor, id) => profiles.get(actor, id) },
          auditStore,
        },
        as(panne),
      ),
    );
  const suivi = (agentId: string) =>
    sansRegistre.schedule({
      ownerUserId: PANNE,
      agentId,
      reason: "Revoir le dossier.",
      dueAt: new Date(Date.now() + 60 * 60_000),
    });
  const enAttente = async (key: string) =>
    (
      await database
        .select({ finishedAt: workItems.finishedAt })
        .from(workItems)
        .where(and(eq(workItems.kind, WAKE_UP_KIND), eq(workItems.key, key)))
    )[0]?.finishedAt === null;

  test("mettre en pause : faite, 200, et la ligne manquée au journal", async () => {
    const agent = await collegue(panne);
    const { resultat, lignes } = await journal(() =>
      routes().request(`http://t/api/bots/${agent.id}/pause`, json("POST")),
    );
    expect(resultat.status).toBe(200);
    expect(lignes).toContain("bot-audit-write-failed");
    expect((await lifecycle.get(PANNE, agent.id)).paused).toBe(true);
  });

  test("reprendre : refusé, 503, le collègue IA reste en pause", async () => {
    const agent = await collegue(panne);
    await lifecycle.pause(PANNE, agent.id);
    await refuse(
      await routes().request(
        `http://t/api/bots/${agent.id}/resume`,
        json("POST"),
      ),
    );
    expect((await lifecycle.get(PANNE, agent.id)).paused).toBe(true);
  });

  test("choisir ses notifications : refusé, le choix reste", async () => {
    const agent = await collegue(panne);
    await refuse(
      await routes().request(
        `http://t/api/bots/${agent.id}/notifications`,
        json("PUT", { notify: "none" }),
      ),
    );
    expect((await lifecycle.get(PANNE, agent.id)).notify).toBe("all");
    const [row] = await database
      .select({ notify: botLifecycle.notify })
      .from(botLifecycle)
      .where(
        and(
          eq(botLifecycle.ownerUserId, PANNE),
          eq(botLifecycle.agentId, agent.id),
        ),
      );
    expect(row).toBeUndefined();
  });

  test("réinitialiser : refusé, ni le suivi ni la conversation ne sont effacés", async () => {
    const agent = await collegue(panne);
    const conversation = await channelStore.create(panne as never, [agent.id]);
    const { id } = await suivi(agent.id);
    await refuse(
      await routes().request(
        `http://t/api/bots/${agent.id}/reset`,
        json("POST", { confirm: true }),
      ),
    );
    expect(await enAttente(id)).toBe(true);
    const [row] = await database
      .select({ deletedAt: channels.deletedAt })
      .from(channels)
      .where(eq(channels.id, conversation.id));
    expect(row?.deletedAt).toBeNull();
  });

  test("annuler un suivi : fait, 200, et la ligne manquée au journal", async () => {
    const agent = await collegue(panne);
    const { id } = await suivi(agent.id);
    const { resultat, lignes } = await journal(() =>
      routes().request(
        `http://t/api/bots/${agent.id}/follow-ups/cancel`,
        json("POST", { id }),
      ),
    );
    expect(resultat.status).toBe(200);
    expect(lignes).toContain("follow-up-audit-write-failed");
    expect(await enAttente(id)).toBe(false);
  });

  test("planifier un suivi (outil du collègue IA) : refusé, rien n'est planifié", async () => {
    const agent = await collegue(panne);
    const store = createWakeUpStore(database, { auditStore });
    await expect(
      store.schedule({
        ownerUserId: PANNE,
        agentId: agent.id,
        reason: "Revoir le dossier.",
        dueAt: new Date(Date.now() + 60 * 60_000),
      }),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    expect(await store.list(PANNE, agent.id)).toEqual([]);
  });
});

describe("les conversations (#549)", () => {
  const routes = () =>
    new Hono().route(
      "/api/channels",
      createChannelRoutes(channelStore, as(panne), undefined, auditStore),
    );

  test("supprimer une conversation : refusé, elle reste", async () => {
    const agent = await collegue(panne);
    const conversation = await channelStore.create(panne as never, [agent.id]);
    await refuse(
      await routes().request(
        `http://t/api/channels/${conversation.id}`,
        json("DELETE"),
      ),
    );
    const [row] = await database
      .select({ deletedAt: channels.deletedAt })
      .from(channels)
      .where(eq(channels.id, conversation.id));
    expect(row?.deletedAt).toBeNull();
  });

  test("épingler et désépingler depuis la barre de gauche : refusés, l'épingle reste", async () => {
    const agent = await collegue(panne);
    const epingle = async () =>
      (
        await database
          .select({ pinnedAt: agentPreferences.pinnedAt })
          .from(agentPreferences)
          .where(
            and(
              eq(agentPreferences.userId, PANNE),
              eq(agentPreferences.agentId, agent.id),
            ),
          )
      )[0]?.pinnedAt ?? null;
    await refuse(
      await routes().request(
        `http://t/api/channels/colleagues/${agent.id}/pin`,
        json("PUT", { pinned: true }),
      ),
    );
    expect(await epingle()).toBeNull();
    await profiles.setPinned(panne as never, agent.id, true);
    await refuse(
      await routes().request(
        `http://t/api/channels/colleagues/${agent.id}/pin`,
        json("PUT", { pinned: false }),
      ),
    );
    expect(await epingle()).not.toBeNull();
  });
});

describe("les routines (#549)", () => {
  const brut = createRoutineStore(database);
  const garde = auditRoutineStore(createRoutineStore(database), auditStore);
  const routes = () =>
    new Hono().route(
      "/api/routines",
      createRoutineRoutes(garde, as(panne), {
        runner: { run: async () => undefined } as never,
        auditStore,
      }),
    );
  const prete = async () => {
    const agent = await collegue(panne);
    const conversation = await channelStore.create(panne as never, [agent.id]);
    const routine = await brut.create({
      ownerUserId: PANNE,
      agentId: agent.id,
      channelId: conversation.id,
      instruction: "Résumer la journée.",
      cron: "0 9 * * *",
    });
    return { agent, conversation, routine };
  };
  const enregistree = async (id: string) =>
    (
      await database
        .select({
          enabled: routines.enabled,
          instruction: routines.instruction,
        })
        .from(routines)
        .where(eq(routines.id, id))
    )[0];

  test("créer : refusé, 503, aucune routine", async () => {
    const agent = await collegue(panne);
    const conversation = await channelStore.create(panne as never, [agent.id]);
    await refuse(
      await routes().request(
        "http://t/api/routines",
        json("POST", {
          agentId: agent.id,
          instruction: "Résumer la journée.",
          cron: "0 9 * * *",
          channelId: conversation.id,
        }),
      ),
    );
    const rows = await database
      .select({ id: routines.id })
      .from(routines)
      .where(eq(routines.agentId, agent.id));
    expect(rows).toEqual([]);
  });

  test("modifier (outil du collègue IA) : refusé, la routine reste", async () => {
    const { routine } = await prete();
    await expect(
      garde.update(PANNE, routine.id, { instruction: "Autre chose." }),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    expect((await enregistree(routine.id))?.instruction).toBe(
      "Résumer la journée.",
    );
  });

  test("réactiver : refusé, la routine reste désactivée", async () => {
    const { routine } = await prete();
    await brut.setEnabled(PANNE, routine.id, false);
    await refuse(
      await routes().request(
        `http://t/api/routines/${routine.id}/enabled`,
        json("PUT", { enabled: true }),
      ),
    );
    expect((await enregistree(routine.id))?.enabled).toBe(false);
  });

  test("lancer maintenant : refusé, aucun passage ouvert", async () => {
    const { routine } = await prete();
    await refuse(
      await routes().request(
        `http://t/api/routines/${routine.id}/run`,
        json("POST"),
      ),
    );
    const runs = await database
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .where(eq(routineRuns.routineId, routine.id));
    expect(runs).toEqual([]);
  });

  test("désactiver : fait, 200, et la ligne manquée au journal", async () => {
    const { routine } = await prete();
    const { resultat, lignes } = await journal(() =>
      routes().request(
        `http://t/api/routines/${routine.id}/enabled`,
        json("PUT", { enabled: false }),
      ),
    );
    expect(resultat.status).toBe(200);
    expect(lignes).toContain("routine-audit-write-failed");
    expect((await enregistree(routine.id))?.enabled).toBe(false);
  });

  test("supprimer : fait, 204, et la ligne manquée au journal", async () => {
    const { routine } = await prete();
    const { resultat, lignes } = await journal(() =>
      routes().request(`http://t/api/routines/${routine.id}`, json("DELETE")),
    );
    expect(resultat.status).toBe(204);
    expect(lignes).toContain("routine-audit-write-failed");
    expect(await enregistree(routine.id)).toBeUndefined();
  });

  /** L'outil `update_routine`, tel qu'un collègue IA l'appelle, sur la routine gardée. */
  const outil = async (agentId: string, args: Record<string, unknown>) => {
    useRoutineTools(garde as never);
    try {
      return await callTool(
        { actorId: PANNE, botId: agentId } as never,
        "update_routine",
        args,
      );
    } finally {
      useRoutineTools(null);
    }
  };

  test("désactiver par l'outil (update_routine, enabled: false) : fait, et la ligne manquée au journal", async () => {
    const { agent, routine } = await prete();
    const { resultat, lignes } = await journal(() =>
      outil(agent.id, { id: routine.id, enabled: false }),
    );
    expect(resultat.isError).toBeFalsy();
    expect(lignes).toContain("routine-audit-write-failed");
    expect(lignes).not.toContain("changement-refuse-sans-trace");
    expect((await enregistree(routine.id))?.enabled).toBe(false);
  });

  test("désactiver et modifier dans le même appel : désactivée d'abord, le reste refusé, et la réponse dit les deux", async () => {
    const { agent, routine } = await prete();
    const { resultat, lignes } = await journal(() =>
      outil(agent.id, {
        id: routine.id,
        enabled: false,
        instruction: "Autre chose.",
      }),
    );
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toBe(
      "The routine is switched off, as asked. The rest of the change wasn't made, because the audit trail couldn't record it.",
    );
    expect(lignes).toContain("routine-audit-write-failed");
    expect(lignes).toContain("changement-refuse-sans-trace");
    expect(await enregistree(routine.id)).toEqual({
      enabled: false,
      instruction: "Résumer la journée.",
    });
  });
});

describe("le relais d'un collègue IA à un autre (#549, question 6)", () => {
  const profil = (id: string, owner: string): AgentProfile =>
    ({
      id,
      name: id,
      title: "",
      roleDescription: "",
      avatarSeed: id,
      visibility: "private",
      endpoint: null,
      hasAuth: false,
      hasCallbackToken: false,
      hidden: false,
      pinned: false,
      systemOwned: false,
      isolated: false,
      ownerUserId: owner,
      deletedAt: null,
    }) as AgentProfile;

  const relayer = async (owner: string) => {
    const assistant = `test549b-assistant-${randomUUID()}`;
    const destinataire = profil(`test549b-research-${randomUUID()}`, owner);
    const caps = { maxDepth: 2, maxPerRun: 3 };
    const desk = createHandoffDesk({
      queue: createWorkQueue(database),
      profiles: {
        list: async () => [profil(assistant, owner), destinataire],
      } as unknown as AgentProfileStore,
      mayAddress: async () => true,
      actorFor: async (id) => ({ id, role: "user" }),
      auditStore,
      caps,
    });
    const run: RunAssertion = {
      actorId: owner,
      botId: assistant,
      runId: randomUUID(),
      threadId: `test549b-fil-${randomUUID()}`,
      depth: 0,
    };
    const tool = (
      await createCoordinationTools({
        desk,
        caps,
        botsReachableFrom: async () => [destinataire.id],
        route: async () => ({ reached: "nobody" }),
        auditStore,
        authoriseRun: async () => true,
      }).toolsForRun(run)
    ).find((candidate) => candidate.name === HANDOFF_TOOL);
    if (!tool) throw new Error("le relais n'est pas offert à ce run");
    const { resultat, lignes } = await journal(() =>
      tool.execute({ bot: destinataire.id, task: "Relire la note." }),
    );
    const enFile = await database
      .select({ key: workItems.key })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, HANDOFF_KIND),
          sql`${workItems.payload}->>'runId' = ${run.runId}`,
        ),
      );
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, HANDOFF_KIND),
          sql`${workItems.payload}->>'runId' = ${run.runId}`,
        ),
      );
    return { dit: String(resultat), lignes, enFile };
  };

  test("refusé : le relais n'est pas mis en file, et le collègue IA lit que rien n'est parti", async () => {
    const { dit, lignes, enFile } = await relayer(PANNE);
    expect(enFile).toEqual([]);
    expect(dit.startsWith(HANDED_OVER)).toBe(false);
    expect(dit).toContain("That handoff was not sent");
    expect(dit).toContain("audit trail couldn't record it");
    expect(lignes).toContain("changement-refuse-sans-trace");
  });

  test("accepté : la ligne est écrite dans la transaction de la mise en file", async () => {
    const { dit, enFile } = await relayer(TEMOIN);
    expect(dit.startsWith(HANDED_OVER)).toBe(true);
    expect(enFile).toHaveLength(1);
    expect(
      (await lignesDe(TEMOIN, "agent.handoff_offered")).length,
    ).toBeGreaterThan(0);
  });
});

describe("les liens de messagerie (#549)", () => {
  const store = guardDeliveryStore(
    createDeliveryStore(database),
    auditStore,
    (message) => new DeliveryRefusedError(message),
  );
  const lien = async () => {
    const agent = await collegue(panne);
    const conversation = await channelStore.create(panne as never, [agent.id]);
    const numero = `+3360${Math.floor(Math.random() * 1e7)}`;
    return {
      ownerUserId: PANNE,
      channelId: conversation.id,
      agentId: agent.id,
      threadId: conversation.threadId,
      transport: "sms" as const,
      identity: numero,
      realm: `AC${suffixe}`,
      address: numero,
    };
  };

  test("relier : refusé, aucun lien", async () => {
    const entree = await lien();
    await expect(store.bind(entree)).rejects.toBeInstanceOf(TraceRefuseeError);
    const rows = await database
      .select({ id: deliveryBindings.id })
      .from(deliveryBindings)
      .where(eq(deliveryBindings.identity, entree.identity));
    expect(rows).toEqual([]);
  });

  test("retirer un lien : fait, et la ligne manquée au journal", async () => {
    const entree = await lien();
    const bound = await createDeliveryStore(database).bind(entree);
    const { lignes } = await journal(() =>
      store.removeBinding(PANNE, bound.id),
    );
    expect(lignes).toContain("delivery-audit-write-failed");
    const [row] = await database
      .select({ enabled: deliveryBindings.enabled })
      .from(deliveryBindings)
      .where(eq(deliveryBindings.id, bound.id));
    expect(row?.enabled).toBe(false);
  });
});

describe("les comptes reliés (#549)", () => {
  const identity = createIdentityStore(database, {
    revoke: async () => new Date(),
  } as never);
  const trace = inscription<{ id: string }>(auditStore, (link) => ({
    eventType: "identity.linked",
    targetType: "identity_link",
    targetId: link.id,
    actorUserId: PANNE,
    payload: { actor: PANNE, provider: "test" },
  }));
  const liens = async () =>
    database
      .select({ id: identityLinks.id })
      .from(identityLinks)
      .where(eq(identityLinks.userId, PANNE));

  test("relier un compte GitHub : refusé, aucun lien", async () => {
    await expect(
      identity.linkVerified(
        {
          provider: "github",
          realm: GITHUB_DOTCOM_REALM,
          subject: `9${Math.floor(Math.random() * 1e9)}`,
        },
        PANNE,
        { method: "oauth", handle: "test549" },
        trace,
      ),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    expect(await liens()).toEqual([]);
  });

  test("relier un compte Slack par un code : refusé, le code reste utilisable", async () => {
    const { code } = await identity.issueChallenge(PANNE, "slack");
    await expect(
      identity.redeemChallenge(
        code,
        {
          provider: "slack",
          realm: slackRealm({
            connectionId: "opentag",
            installationId: "opentag",
            workspaceId: `T${suffixe}`,
          }),
          subject: `U${suffixe}`,
        },
        undefined,
        trace,
      ),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    expect(await liens()).toEqual([]);
    const codes = await database
      .select({ userId: identityLinkChallenges.userId })
      .from(identityLinkChallenges)
      .where(eq(identityLinkChallenges.userId, PANNE));
    expect(codes.length).toBe(1);
  });
});

describe("un évènement qui déclenche le travail d'un collègue IA (#549)", () => {
  test("refusé : l'évènement n'est pas rangé, et rien ne part", async () => {
    const store = createResponsibilityStore(database, {
      ecart: async () => null,
      resolveTarget: async () => null,
    });
    const externalId = `test549b-${randomUUID()}`;
    await expect(
      store.ingestEvent(
        {
          ownerUserId: PANNE,
          source: "github",
          externalId,
          type: "push",
          payload: {},
        },
        inscription(auditStore, (resultat: { eventId: string }) => ({
          eventType: "responsibility.triggered",
          targetType: "responsibility",
          actorUserId: PANNE,
          payload: { eventId: resultat.eventId },
        })),
      ),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    const rows = await database
      .select({ id: responsibilityEvents.id })
      .from(responsibilityEvents)
      .where(eq(responsibilityEvents.externalId, externalId));
    expect(rows).toEqual([]);
  });
});

describe("l'annuaire (SCIM) rend l'accès d'une personne (#549)", () => {
  test("refusé : l'adresse reste refusée", async () => {
    const email = `${PANNE}@example.invalid`;
    await database
      .insert(revokedAccess)
      .values({ email, revokedBy: `${SCIM_REVOKED_BY_PREFIX}directory` })
      .onConflictDoNothing();
    await expect(
      reconcileDirectoryState(
        { database, auditStore, initialAdminEmails: [] },
        { userId: PANNE, active: true },
      ),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    const rows = await database
      .select({ email: revokedAccess.email })
      .from(revokedAccess)
      .where(eq(revokedAccess.email, email));
    expect(rows.length).toBe(1);
  });
});
