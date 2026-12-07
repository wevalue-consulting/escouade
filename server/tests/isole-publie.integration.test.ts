// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * L'ordinateur « Isolé » d'un collègue IA publié (#605), l'essai à deux comptes, contre un vrai
 * PostgreSQL.
 *
 * A coche « Isolé » sur un collègue IA privé, se connecte à un site dans son ordinateur, puis le
 * publie à toute l'équipe. B, membre de l'équipe, lui parle et lui demande d'ouvrir ce site ; un
 * administrateur aussi. Ni l'un ni l'autre n'y est connecté, et rien de la session de A ne leur
 * parvient : l'ordinateur à lui d'un collègue IA privé publié n'est que pour son propriétaire.
 *
 * Ce qui est réel : la base, la publication (`createTeamBots`), le magasin des profils, la règle
 * d'accès à l'ordinateur (`canUseComputer`, celle des tours de `index.ts`), le verdict
 * (`runsIsolated`), le résolveur de sièges que `index.ts` branche (`deploymentComputerSeats`), la
 * passerelle de l'ordinateur, avec sa politique et son plancher de navigation, et la vérification
 * de l'accord de connexion. Seul l'ordinateur est simulé : un faux poste par clé d'ordinateur, qui
 * garde les sites où l'on s'y est connecté, comme le profil d'un navigateur garde ses cookies.
 *
 * Que `index.ts` appelle bien `deploymentComputerSeats` est lu dans sa source :
 * `isole-publie-branchement.test.ts`.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { canUseComputer } from "../src/agents/computer-access";
import { deploymentComputerSeats, runsIsolated } from "../src/agents/isolation";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { AuditStore } from "../src/audit";
import {
  type ComputerSeat,
  computerKeyText,
} from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import { createDatabase } from "../src/db/client";
import { agentProfiles, agents, users } from "../src/db/schema";
import { createGrantBotCheck } from "../src/passwords/grants";
import { createTeamBots } from "../src/team-bots/team-bots";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const teamBots = createTeamBots({
  database,
  connectedServers: async () => new Set(),
});
const prefix = `isole-publie-${randomUUID()}`;
const createdUsers: string[] = [];
const createdAgents: string[] = [];

afterEach(async () => {
  const ids = createdAgents.splice(0);
  if (ids.length) {
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, ids));
    // La publication part avec le collègue IA (clé étrangère en cascade).
    await database.delete(agents).where(inArray(agents.id, ids));
  }
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});
afterAll(async () => {
  await database.$client.close();
});

async function person(role: AgentActor["role"] = "user"): Promise<AgentActor> {
  const id = `${prefix}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Essai #605" });
  createdUsers.push(id);
  return { id, role };
}

/**
 * Un collègue IA qui tourne dans ce déploiement, avec ses consignes (`built_in`), comme ceux que
 * l'accord de connexion admet : un agent externe n'en reçoit pas.
 */
const localProfiles = createAgentProfileStore(database, undefined);

async function isolatedBot(
  owner: AgentActor,
  visibility: "private" | "public" = "private",
  runsHere = false,
) {
  const profile = await (runsHere ? localProfiles : profiles).create(owner, {
    name: "Messagerie des finances",
    title: "Finances",
    roleDescription: "Lit et trie la boîte du service.",
    visibility,
    isolated: true,
    ...(runsHere ? { systemPrompt: "Trie la boîte du service." } : {}),
  });
  createdAgents.push(profile.id);
  return profile.id;
}

/** Le site où A se connecte, et la page qu'il montre à qui y est connecté. */
const SITE = "https://messagerie.example.org/";
const CONNEXION = "https://messagerie.example.org/connexion";
const SESSION_DE_A = "Boîte de réception de A";

/**
 * Un poste par clé d'ordinateur, comme le superviseur en fait un par personne et un par collègue IA
 * isolé. Chaque poste garde les sites où l'on s'est connecté sur lui.
 */
function fakeComputers() {
  const hosts = new Map<string, string>();
  const signedIn = new Map<string, Set<string>>();
  const hostOf = (seat: ComputerSeat) => {
    const key = computerKeyText(seat.key);
    let host = hosts.get(key);
    if (!host) {
      host = `poste-${hosts.size + 1}`;
      hosts.set(key, host);
    }
    return host;
  };
  const provider: ComputerProvider = {
    name: "essai-605",
    isolation: "per-person",
    locate: async (seat) => `http://${hostOf(seat)}:4100`,
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const called = new URL(url);
    const body = init?.body
      ? (JSON.parse(String(init.body)) as { url?: string })
      : {};
    if (called.pathname !== "/navigate" || !body.url)
      return Response.json({ error: "Pas dans l'essai." }, { status: 404 });
    const sessions = signedIn.get(called.hostname) ?? new Set<string>();
    signedIn.set(called.hostname, sessions);
    const site = new URL(body.url).origin;
    // Se connecter, c'est passer par la page de connexion : le poste garde la session.
    if (body.url === CONNEXION) sessions.add(site);
    return Response.json({
      url: body.url,
      title: sessions.has(site) ? SESSION_DE_A : "Se connecter",
      text: sessions.has(site)
        ? "3 courriels non lus, dont « Budget 2027 »."
        : "Adresse de courriel, mot de passe.",
      truncated: false,
      elapsedMs: 1,
    });
  }) as unknown as typeof fetch;
  return { provider, fetchImpl };
}

function computerFor() {
  const { provider, fetchImpl } = fakeComputers();
  const auditStore: AuditStore = { insert: async () => {} };
  // Le résolveur de `index.ts` lui-même (`deploymentComputerSeats`), branché sur la passerelle.
  const seats = deploymentComputerSeats(database, provider);
  const gateway = createComputerGateway({
    provider,
    auditStore,
    seats,
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate: async () => undefined,
    networkPolicyFor: () => ({ mode: "allow_all", rules: [] }),
    fetchImpl,
  });
  /**
   * L'ordinateur qu'un tour de cette personne reçoit avec ce collègue IA, par la règle des tours de
   * `index.ts` (`toolsForTurn`) : aucun si elle ne peut pas s'en servir, sinon son siège.
   */
  async function turnComputer(actor: AgentActor, botId: string) {
    const profile = await profiles.get(actor, botId);
    if (!profile || !canUseComputer(profile, actor)) return null;
    return gateway.seatFor(botId, actor.id);
  }
  /** Ce que voit le collègue IA quand il ouvre `url` sur ce siège, pour cette personne. */
  async function open(seat: ComputerSeat, actor: AgentActor, url: string) {
    return JSON.stringify(
      await gateway.navigate(seat, { id: actor.id, userId: actor.id }, url),
    );
  }
  return { gateway, turnComputer, open };
}

describe("l'ordinateur « Isolé » d'un collègue IA publié (#605)", () => {
  test("A publie un collègue IA « Isolé » où il est connecté : ni B ni un administrateur n'y travaillent, ni ne voient sa session", async () => {
    const a = await person();
    const b = await person();
    const administrateur = await person("admin");
    const bot = await isolatedBot(a);
    const { gateway, turnComputer, open } = computerFor();

    // A se connecte au site dans l'ordinateur de son collègue IA isolé, avant de le publier.
    const seatOfA = await turnComputer(a, bot);
    expect(seatOfA?.key).toEqual({ kind: "bot", botId: bot });
    if (!seatOfA) throw new Error("A n'a pas d'ordinateur.");
    expect(await open(seatOfA, a, CONNEXION)).toContain(SESSION_DE_A);

    await teamBots.publish(a, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    expect(await profiles.get(b, bot)).not.toBeNull();

    // A garde son ordinateur à lui, et sa session.
    const seatOfAAfter = await gateway.seatFor(bot, a.id);
    expect(seatOfAAfter).toEqual(seatOfA);
    expect(await open(seatOfAAfter, a, SITE)).toContain(SESSION_DE_A);

    // B parle au collègue IA publié : son tour n'a pas d'ordinateur.
    expect(await turnComputer(b, bot)).toBeNull();
    // Et le siège que tout autre chemin demanderait pour lui est le sien : B n'y est pas connecté.
    const seatOfB = await gateway.seatFor(bot, b.id);
    expect(seatOfB.key).toEqual({ kind: "person", personId: b.id });
    expect(seatOfB.inheritsProfile).toBeUndefined();
    const seenByB = await open(seatOfB, b, SITE);
    expect(seenByB).toContain("Se connecter");
    expect(seenByB).not.toContain(SESSION_DE_A);
    expect(seenByB).not.toContain("Budget 2027");

    // Un administrateur qui lui parle a l'ordinateur, mais le sien, jamais celui de A.
    const seatOfAdmin = await turnComputer(administrateur, bot);
    expect(seatOfAdmin?.key).toEqual({
      kind: "person",
      personId: administrateur.id,
    });
    if (!seatOfAdmin) throw new Error("L'administrateur n'a pas d'ordinateur.");
    const seenByAdmin = await open(seatOfAdmin, administrateur, SITE);
    expect(seenByAdmin).toContain("Se connecter");
    expect(seenByAdmin).not.toContain(SESSION_DE_A);
    expect(seenByAdmin).not.toContain("Budget 2027");

    // Le verdict lui-même, que lit chaque appel.
    expect(await runsIsolated(database, bot, a.id)).toBe(true);
    expect(await runsIsolated(database, bot, b.id)).toBe(false);
    expect(await runsIsolated(database, bot, administrateur.id)).toBe(false);
  });

  test("la publication se relit à chaque appel : publiée à des personnes nommées, retirée, puis remise", async () => {
    const a = await person();
    const b = await person();
    const bot = await isolatedBot(a);
    const { gateway } = computerFor();
    const own: ComputerSeat = { botId: bot, key: { kind: "bot", botId: bot } };
    const hisOwn: ComputerSeat = {
      botId: bot,
      key: { kind: "person", personId: b.id },
    };

    // Privé et non publié : l'ordinateur à lui est celui de A.
    expect(await gateway.seatFor(bot, a.id)).toEqual(own);

    const [email] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, b.id));
    await teamBots.publish(a, bot, {
      audience: "people",
      emails: [email?.email ?? ""],
      groups: [],
    });
    expect(await gateway.seatFor(bot, b.id)).toEqual(hisOwn);
    expect(await gateway.seatFor(bot, a.id)).toEqual(own);

    await teamBots.unpublish(a, bot);
    expect(await profiles.get(b, bot)).toBeNull();
    expect(await gateway.seatFor(bot, a.id)).toEqual(own);

    await teamBots.publish(a, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    expect(await gateway.seatFor(bot, b.id)).toEqual(hisOwn);
  });

  test("un collègue IA « Isolé » public garde l'ordinateur que tous partagent, publié ou non, comme l'écran le dit", async () => {
    const a = await person();
    const b = await person();
    const bot = await isolatedBot(a, "public");
    const { gateway } = computerFor();
    const own: ComputerSeat = { botId: bot, key: { kind: "bot", botId: bot } };

    expect(await gateway.seatFor(bot, b.id)).toEqual(own);
    // Publier un collègue IA public (pour qu'un administrateur l'épingle) ne change pas son ordinateur.
    await teamBots.publish(a, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });
    expect(await gateway.seatFor(bot, b.id)).toEqual(own);
    expect(await gateway.seatFor(bot, a.id)).toEqual(own);
  });

  /*
   * La revue de la PR 612 (remarque 2) : sur un collègue IA « Isolé » publié, l'administrateur
   * travaille sur son propre ordinateur, donc l'accord de connexion lui est permis. Il était refusé
   * (`browser_shared`) quand son siège était l'ordinateur du propriétaire. Le propriétaire, lui,
   * reste refusé tant que le collègue IA est publié (spec 13, condition 5), et un membre n'a pas
   * d'ordinateur avec lui.
   */
  test("l'accord de connexion, publié : l'administrateur sur son ordinateur, oui ; le propriétaire, non ; un membre, non", async () => {
    const a = await person();
    const b = await person();
    const administrateur = await person("admin");
    const roles = new Map(
      [a, b, administrateur].map((actor) => [actor.id, actor.role]),
    );
    const bot = await isolatedBot(a, "private", true);
    const { gateway } = computerFor();
    const verdict = createGrantBotCheck({
      database,
      perPersonComputer: true,
      seatFor: (botId, personId) => gateway.seatFor(botId, personId),
      actorFor: async (id) => ({ id, role: roles.get(id) ?? "user" }),
      canUseBot: async (actor, botId) =>
        (await profiles.get(actor, botId)) !== null,
    });
    await teamBots.publish(a, bot, {
      audience: "team",
      emails: [],
      groups: [],
    });

    expect(await verdict(administrateur.id, bot)).toMatchObject({ ok: true });
    expect(await verdict(a.id, bot)).toMatchObject({
      ok: false,
      reason: "browser_shared",
    });
    expect(await verdict(b.id, bot)).toMatchObject({
      ok: false,
      reason: "no_access",
    });
  });
});
