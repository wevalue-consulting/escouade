// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, septième lot) : les cas que nomme le corps de #909, et le catalogue.
 *
 * - **Le code de liaison d'une messagerie** se dépense dans la transaction du lien : un refus du
 *   registre le laisse valable (avant, il était dépensé juste avant le lien, et perdu).
 * - **La réinitialisation d'un collègue IA** supprime les conversations de la personne dans la
 *   transaction de sa trace (`bot.reset`), qui ne compte plus que ce qui est fait ; la purge de leurs
 *   sous-fils suit la validation.
 * - **Les sorties du registre** (OpenTelemetry, enregistrement des actions) n'entendent une ligne
 *   écrite dans une transaction qu'une fois celle-ci validée, et jamais si elle est défaite.
 * - **Le catalogue** : installer une fiche, ou la mettre à jour, était déjà écrit avec sa trace dans
 *   sa transaction ; un refus du registre répond maintenant 503 `audit.write_failed` au lieu de 500.
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne de
 * `PANNE`, et la seule ligne `bot.created` du second collègue d'une fiche installée par
 * `PARTIELLE`. Pour `TEMOIN`, il vérifie que la ligne voit ce qu'elle nomme : le code de liaison
 * dépensé, les conversations supprimées, les collègues installés. Il est retiré à la fin.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createActivityStore } from "../src/activity/activity";
import { guardDeliveryStore } from "../src/admin/controls";
import { createBotLifecycleStore } from "../src/agents/lifecycle";
import { createBotReset } from "../src/agents/lifecycle-reset";
import { createBotLifecycleRoutes } from "../src/agents/lifecycle-routes";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import { createWakeUpStore } from "../src/agents/wake-up";
import {
  type AuditTapEvent,
  addAuditTap,
  createAuditStore,
} from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { chargerCatalogue } from "../src/catalogue/fiches";
import { createCatalogueAdmin } from "../src/catalogue/mise-a-jour";
import { catalogueRoutes } from "../src/catalogue/routes";
import {
  createChannelStore,
  supprimerPourLaReinitialisation,
} from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agents,
  catalogueInstalls,
  channels,
  deliveryBindings,
  deliveryChallenges,
} from "../src/db/schema";
import { createOpenTagTransport } from "../src/delivery/opentag";
import {
  createDeliveryRoutes,
  createDeliveryWebhookRoutes,
} from "../src/delivery/routes";
import { createDeliveryStore } from "../src/delivery/store";
import { DeliveryRefusedError } from "../src/delivery/types";
import { TraceRefuseeError } from "../src/trace-obligatoire";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** La personne dont le registre refuse toute ligne. */
const PANNE = `test909h-panne-${suffixe}`;
/** Le registre ne refuse que l'arrivée du second collègue d'une fiche. */
const PARTIELLE = `test909h-partielle-${suffixe}`;
/** La personne dont les lignes doivent voir ce qu'elles nomment. */
const TEMOIN = `test909h-temoin-${suffixe}`;
const PERSONNES = [PANNE, PARTIELLE, TEMOIN];
const FONCTION = `test909h_registre_${suffixe}`;
const SECRET = "s".repeat(48);
const FICHE = `essai-909h-${suffixe}`;
const REFUS_DU_CODE = "Ce code ne vaut plus (test #909).";
/** Le service déclaré pour la réinitialisation ; un ancien groupe d'un autre service est en lecture seule. */
const SERVICE = `service-909h-${suffixe}`;

const personne = (id: string) => ({
  id,
  email: `${id}@example.invalid`,
  role: "user",
});
const agentIds: string[] = [];
const profiles = createAgentProfileStore(database, undefined);
const channelStore = createChannelStore(
  database,
  profiles,
  createThreadIdentity("test-deployment"),
);
const deliveryStore = guardDeliveryStore(
  createDeliveryStore(database),
  auditStore,
  (message) => new DeliveryRefusedError(message),
);

/** Ce que les sorties du registre entendent pendant ce fichier, de ses personnes seulement. */
const entendues: AuditTapEvent[] = [];
let retirerLEcoute: (() => void) | undefined;
let racine = "";
let v1: ReturnType<typeof createCatalogueAdmin>;
let v2: ReturnType<typeof createCatalogueAdmin>;

const ficheEnVersion = (version: number, consigne: string) => `id: ${FICHE}
version: ${version}
description:
  name: Fiche d'essai 909
  avatar_seed: tete-05
  summary:
    - Deux collègues pour l'essai du registre.
  reads: []
  after_approval: []
agents:
  - id: premier
    name: Premier 909h ${suffixe}
    title: Premier de l'essai
    role_description: Répond aux questions de l'essai.
    type: built-in
    system_prompt: ${consigne}
  - id: second
    name: Second 909h ${suffixe}
    title: Second de l'essai
    role_description: Répond aussi aux questions de l'essai.
    avatar_seed: tete-06
    type: built-in
    system_prompt: Tu réponds aussi pour l'essai.
`;

async function catalogueDe(nom: string, contenu: string) {
  const dossier = join(racine, nom);
  await mkdir(dossier);
  await writeFile(join(dossier, `${FICHE}.yaml`), contenu);
  return chargerCatalogue(dossier, () => {});
}

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${PARTIELLE}' and new.event_type = 'bot.created'
           and new.payload->>'member' = 'second' then
          raise exception 'registre en panne pour le second collègue (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'delivery.linked'
           and exists (select 1 from public.delivery_challenges
                       where owner_user_id = '${TEMOIN}' and consumed_at is null) then
          raise exception 'lien inscrit avant que son code ne soit dépensé (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'bot.reset'
           and exists (select 1 from public.channels c
                       join public.channel_agents a on a.channel_id = c.id
                       join public.channel_memberships m on m.channel_id = c.id
                       where a.agent_id = new.target_id and m.user_id = '${TEMOIN}'
                         and c.deleted_at is null) then
          raise exception 'réinitialisation inscrite avant la suppression de ses conversations (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'bot.created'
           and not exists (select 1 from public.agents where id = new.target_id) then
          raise exception 'arrivée inscrite hors de la transaction de l''installation (test #909)';
        end if;
        return new;
      end $f$;
      create trigger ${FONCTION} before insert on public.audit_events
        for each row execute function public.${FONCTION}();
    `),
  );
  retirerLEcoute = addAuditTap((event) => {
    if (
      PERSONNES.includes(event.actorUserId ?? "") ||
      String(event.payload.essai ?? "") === suffixe
    )
      entendues.push(event);
  });
  racine = await mkdtemp(join(tmpdir(), "trace-909h-"));
  const regles = {
    createTeamRules: async () => {
      throw new Error("Aucune règle dans la fiche de cet essai.");
    },
  } as never;
  v1 = createCatalogueAdmin({
    database,
    catalogue: await catalogueDe("v1", ficheEnVersion(1, "Tu réponds.")),
    paquet: [],
    reglesDEquipe: regles,
  });
  v2 = createCatalogueAdmin({
    database,
    catalogue: await catalogueDe(
      "v2",
      ficheEnVersion(2, "Tu réponds, en citant tes sources."),
    ),
    paquet: [],
    reglesDEquipe: regles,
  });
});

afterAll(async () => {
  retirerLEcoute?.();
  await database.execute(
    sql.raw(`
      drop trigger if exists ${FONCTION} on public.audit_events;
      drop function if exists public.${FONCTION}();
    `),
  );
  const installes = await database
    .select({ id: agents.id })
    .from(agents)
    .where(like(agents.name, `%909h ${suffixe}`));
  const ids = [...agentIds, ...installes.map(({ id }) => id)];
  if (ids.length) await database.delete(agents).where(inArray(agents.id, ids));
  await removePeople(database, PERSONNES);
  await rm(racine, { recursive: true, force: true });
  await database.$client.end({ timeout: 5 });
});

function as(
  actor: Record<string, unknown>,
): MiddlewareHandler<{ Variables: AppVariables }> {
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

async function collegue(qui: string): Promise<AgentProfile> {
  const agent = await profiles.create(personne(qui) as never, {
    name: "Témoin",
    title: "Collègue de test",
    roleDescription: "Répond aux questions du test.",
    visibility: "private",
    systemPrompt: "Répond aux questions du test.",
  });
  agentIds.push(agent.id);
  return agent;
}

/** Un collègue IA de `qui`, une conversation avec lui, et un code de liaison Slack pour elle. */
async function codeDeLiaison(qui: string) {
  const agent = await collegue(qui);
  const conversation = await channelStore.create(personne(qui) as never, [
    agent.id,
  ]);
  const scope = {
    ownerUserId: qui,
    channelId: conversation.id,
    agentId: agent.id,
    threadId: conversation.threadId,
  };
  const code = await deliveryStore.challenge(scope, "slack", null);
  return { scope, code };
}

const lienSlack = (scope: {
  ownerUserId: string;
  channelId: string;
  agentId: string;
  threadId: string;
}) => ({
  ...scope,
  transport: "slack" as const,
  realm: `T${suffixe}`,
  identity: `U${randomUUID().slice(0, 8)}`,
  address: "D0123456789",
});

const depense = async (code: string) => {
  const [row] = await database
    .select({ consumedAt: deliveryChallenges.consumedAt })
    .from(deliveryChallenges)
    .where(eq(deliveryChallenges.id, code));
  return row?.consumedAt !== null && row?.consumedAt !== undefined;
};

describe("le code de liaison d'une messagerie (#909)", () => {
  test("registre en panne : rien n'est relié, et le code reste valable", async () => {
    const { scope, code } = await codeDeLiaison(PANNE);
    const entree = lienSlack(scope);
    await expect(
      deliveryStore.bind(entree, undefined, {
        id: code,
        ownerUserId: PANNE,
        refus: REFUS_DU_CODE,
      }),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    expect(await depense(code)).toBe(false);
    expect(await deliveryStore.readChallenge(code)).not.toBeNull();
    const liens = await database
      .select({ id: deliveryBindings.id })
      .from(deliveryBindings)
      .where(eq(deliveryBindings.identity, entree.identity));
    expect(liens).toEqual([]);
  });

  /** Le message `link <code>` envoyé par Slack, par l'utilisateur Slack `utilisateur` ; la réponse. */
  async function parSlack(
    scope: { ownerUserId: string; channelId: string; threadId: string },
    code: string,
    utilisateur: string,
  ) {
    const routes = createDeliveryWebhookRoutes({
      router: {} as never,
      store: deliveryStore,
      scopeFor: async (ownerUserId, channelId, agentId) =>
        ownerUserId === scope.ownerUserId && channelId === scope.channelId
          ? { ownerUserId, channelId, agentId, threadId: scope.threadId }
          : null,
      slack: createOpenTagTransport({ secret: SECRET }),
    });
    const { resultat: reponse } = await journal(() =>
      routes.request("/opentag/agent", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${SECRET}`,
        },
        body: JSON.stringify({
          threadId: "opentag-thread",
          runId: "run-909h",
          state: {},
          tools: [],
          forwardedProps: {},
          context: [
            {
              description: "openbot.sender",
              value: JSON.stringify({
                user: `slack:T${suffixe}:${utilisateur}`,
                event: "Ev909",
                conversation: { id: "D0123456789", kind: "im" },
              }),
            },
          ],
          messages: [
            { id: "m1", role: "user", content: `<@UBOT> link ${code}` },
          ],
        }),
      }),
    );
    expect(reponse.status).toBe(200);
    return (await reponse.text())
      .split("\n\n")
      .filter((chunk) => chunk.startsWith("data: "))
      .map((chunk) => JSON.parse(chunk.slice(6)) as { delta?: string })
      .map((event) => event.delta ?? "")
      .join("");
  }

  test("registre en panne, par Slack : la réponse dit que le code marche encore", async () => {
    const { scope, code } = await codeDeLiaison(PANNE);
    const texte = await parSlack(scope, code, `U${randomUUID().slice(0, 8)}`);
    expect(texte).toContain("Your link code still works");
    expect(await depense(code)).toBe(false);
  });

  test("par Slack, une conversation qui a changé : rien n'est relié, et le code n'est pas dépensé, comme avant", async () => {
    const { scope, code } = await codeDeLiaison(TEMOIN);
    const texte = await parSlack(
      { ...scope, channelId: randomUUID() },
      code,
      `U${randomUUID().slice(0, 8)}`,
    );
    expect(texte).toContain("That conversation changed");
    expect(await depense(code)).toBe(false);
    await deliveryStore.consumeChallenge(code, TEMOIN);
  });

  test("par Slack, un lien refusé pour une autre raison que le registre dépense le code, comme avant", async () => {
    const utilisateur = `U${randomUUID().slice(0, 8)}`;
    const premier = await codeDeLiaison(PARTIELLE);
    expect(await parSlack(premier.scope, premier.code, utilisateur)).toContain(
      "Linked.",
    );
    // Le même compte Slack, déjà relié à une autre personne : refusé avant toute trace.
    const second = await codeDeLiaison(PANNE);
    expect(await parSlack(second.scope, second.code, utilisateur)).toContain(
      "already connected to another person",
    );
    expect(await depense(second.code)).toBe(true);
  });

  /** La vérification d'un numéro par SMS, que le fournisseur approuve. */
  async function confirmerUnSms(qui: string) {
    const agent = await collegue(qui);
    const conversation = await channelStore.create(personne(qui) as never, [
      agent.id,
    ]);
    const scope = {
      ownerUserId: qui,
      channelId: conversation.id,
      agentId: agent.id,
      threadId: conversation.threadId,
    };
    const numero = `+3361${Math.floor(Math.random() * 1e7)
      .toString()
      .padStart(7, "0")}`;
    const verification = await deliveryStore.challenge(scope, "sms", numero);
    const routes = createDeliveryRoutes({
      store: deliveryStore,
      router: {} as never,
      requireUser: as(personne(qui)),
      scopeFor: async (ownerUserId, channelId, agentId) =>
        ownerUserId === scope.ownerUserId && channelId === scope.channelId
          ? { ownerUserId, channelId, agentId, threadId: scope.threadId }
          : null,
      listConversations: async () => ({ channels: [], nextCursor: null }),
      history: async () => [],
      twilio: {
        config: { accountSid: `AC${suffixe}` },
        checkVerification: async () => true,
      } as never,
    });
    const { resultat: reponse } = await journal(() =>
      routes.request("http://t/sms/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challengeId: verification, code: "123456" }),
      }),
    );
    return { reponse, verification };
  }

  test("par SMS, registre en panne : 503, et la vérification n'est pas dépensée", async () => {
    const { reponse, verification } = await confirmerUnSms(PANNE);
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    expect(await depense(verification)).toBe(false);
  });

  test("par SMS, registre en marche : relié, et la vérification dépensée avec le lien", async () => {
    const { reponse, verification } = await confirmerUnSms(TEMOIN);
    expect(reponse.status).toBe(201);
    expect(await depense(verification)).toBe(true);
  });

  test("registre en marche : le code est dépensé dans la transaction du lien", async () => {
    const { scope, code } = await codeDeLiaison(TEMOIN);
    const lien = await deliveryStore.bind(lienSlack(scope), undefined, {
      id: code,
      ownerUserId: TEMOIN,
      refus: REFUS_DU_CODE,
    });
    expect(lien.id).toBeTruthy();
    expect(await depense(code)).toBe(true);
  });

  test("un code déjà dépensé : refusé avec sa phrase, et rien n'est relié", async () => {
    const { scope, code } = await codeDeLiaison(TEMOIN);
    await deliveryStore.consumeChallenge(code, TEMOIN);
    const entree = lienSlack(scope);
    await expect(
      deliveryStore.bind(entree, undefined, {
        id: code,
        ownerUserId: TEMOIN,
        refus: REFUS_DU_CODE,
      }),
    ).rejects.toThrow(REFUS_DU_CODE);
    const liens = await database
      .select({ id: deliveryBindings.id })
      .from(deliveryBindings)
      .where(eq(deliveryBindings.identity, entree.identity));
    expect(liens).toEqual([]);
  });
});

describe("la réinitialisation d'un collègue IA (#909)", () => {
  const purges: string[] = [];
  const routes = (qui: string) =>
    new Hono().route(
      "/api/bots",
      createBotLifecycleRoutes(
        {
          lifecycle: createBotLifecycleStore(database),
          reset: createBotReset({
            database,
            softDeleteChannel: (transaction, actor, channelId) =>
              supprimerPourLaReinitialisation(
                transaction,
                [SERVICE],
                actor,
                channelId,
              ),
            afterDeleted: async (channelId) => void purges.push(channelId),
          }),
          activity: createActivityStore(database),
          wakeUps: createWakeUpStore(database, { auditStore }),
          profiles: { get: (actor, id) => profiles.get(actor, id) },
          auditStore,
        },
        as(personne(qui)),
      ),
    );
  const reinitialiser = (qui: string, agentId: string) =>
    routes(qui).request(`http://t/api/bots/${agentId}/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
  const supprimee = async (channelId: string) => {
    const [row] = await database
      .select({ deletedAt: channels.deletedAt })
      .from(channels)
      .where(eq(channels.id, channelId));
    return row?.deletedAt !== null;
  };

  test("registre en marche : la ligne compte les conversations supprimées avec elle, puis leurs sous-fils sont purgés", async () => {
    const agent = await collegue(TEMOIN);
    const conversation = await channelStore.create(personne(TEMOIN) as never, [
      agent.id,
    ]);
    purges.length = 0;
    const reponse = await reinitialiser(TEMOIN, agent.id);
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      deleted: { conversations: 1 },
    });
    expect(await supprimee(conversation.id)).toBe(true);
    expect(purges).toEqual([conversation.id]);
  });

  test("registre en panne : 503, la conversation reste, et rien n'est purgé", async () => {
    const agent = await collegue(PANNE);
    const conversation = await channelStore.create(personne(PANNE) as never, [
      agent.id,
    ]);
    purges.length = 0;
    const { resultat: reponse } = await journal(() =>
      reinitialiser(PANNE, agent.id),
    );
    expect(reponse.status).toBe(503);
    expect(await supprimee(conversation.id)).toBe(false);
    expect(purges).toEqual([]);
  });

  test("une conversation en lecture seule reste, n'est pas comptée, et la réinitialisation se fait", async () => {
    const agent = await collegue(PARTIELLE);
    const ouverte = await channelStore.create(personne(PARTIELLE) as never, [
      agent.id,
    ]);
    const figee = await channelStore.create(personne(PARTIELLE) as never, [
      agent.id,
    ]);
    // Un ancien groupe d'un service retiré : la personne ne peut plus le modifier.
    await database
      .update(channels)
      .set({ service: `retire-909h-${suffixe}` })
      .where(eq(channels.id, figee.id));
    purges.length = 0;
    const reponse = await reinitialiser(PARTIELLE, agent.id);
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      deleted: { conversations: 1 },
    });
    expect(await supprimee(ouverte.id)).toBe(true);
    expect(await supprimee(figee.id)).toBe(false);
    expect(purges).toEqual([ouverte.id]);
  });
});

describe("les sorties du registre, après la validation (#909)", () => {
  const ligne = (nom: string) => ({
    eventType: "configuration.changed" as const,
    targetType: "test",
    targetId: `${nom}-${suffixe}`,
    payload: { essai: suffixe },
  });
  const entendue = (nom: string) =>
    entendues.some((event) => event.targetId === `${nom}-${suffixe}`);

  test("une ligne d'une transaction défaite n'est jamais entendue", async () => {
    await expect(
      database.transaction(async (transaction) => {
        await auditStore.dans?.(transaction).insert(ligne("defaite"));
        throw new Error("défaite (test #909)");
      }),
    ).rejects.toThrow("défaite (test #909)");
    expect(entendue("defaite")).toBe(false);
  });

  test("une ligne d'une transaction validée est entendue après la validation, pas avant", async () => {
    let avantLaValidation: boolean | undefined;
    await database.transaction(async (transaction) => {
      await auditStore.dans?.(transaction).insert(ligne("validee"));
      avantLaValidation = entendue("validee");
    });
    expect(avantLaValidation).toBe(false);
    expect(entendue("validee")).toBe(true);
  });

  test("un point de sauvegarde défait perd sa ligne, la transaction validée garde la sienne", async () => {
    await database.transaction(async (transaction) => {
      await auditStore.dans?.(transaction).insert(ligne("externe"));
      await transaction
        .transaction(async (imbriquee) => {
          await createAuditStore(imbriquee as never).insert(ligne("imbriquee"));
          throw new Error("point de sauvegarde défait (test #909)");
        })
        .catch(() => undefined);
    });
    expect(entendue("externe")).toBe(true);
    expect(entendue("imbriquee")).toBe(false);
  });

  test("un point de sauvegarde validé est entendu avec la transaction qui le contient", async () => {
    let avantLaValidation: boolean | undefined;
    await database.transaction(async (transaction) => {
      await transaction.transaction(async (imbriquee) => {
        await createAuditStore(imbriquee as never).insert(
          ligne("sauvegarde-validee"),
        );
      });
      avantLaValidation = entendue("sauvegarde-validee");
    });
    expect(avantLaValidation).toBe(false);
    expect(entendue("sauvegarde-validee")).toBe(true);
  });

  test("une ligne hors de toute transaction est entendue tout de suite", async () => {
    await auditStore.insert(ligne("seule"));
    expect(entendue("seule")).toBe(true);
  });
});

describe("le catalogue (#909)", () => {
  const app = (qui: string) =>
    new Hono().route(
      "/api/admin/catalogue",
      catalogueRoutes(
        as({ ...personne(qui), role: "admin" }),
        // La mise à jour lit la version 2 ; l'installation, la version 1.
        { ...v2, installer: v1.installer } as never,
      ),
    );
  const installer = (qui: string) =>
    app(qui).request(`http://t/api/admin/catalogue/${FICHE}/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1, droits: [] }),
    });
  const installations = (qui: string) =>
    database
      .select({ agentId: catalogueInstalls.agentId })
      .from(catalogueInstalls)
      .where(
        and(
          eq(catalogueInstalls.entryId, FICHE),
          eq(catalogueInstalls.installedBy, qui),
        ),
      );

  test("installer, registre en panne : 503 audit.write_failed, et rien n'est installé", async () => {
    const { resultat: reponse } = await journal(() => installer(PANNE));
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    expect(await installations(PANNE)).toEqual([]);
  });

  test("le second collègue refusé : rien n'est installé, et la ligne du premier n'est pas entendue", async () => {
    const { resultat: reponse } = await journal(() => installer(PARTIELLE));
    expect(reponse.status).toBe(503);
    expect(await installations(PARTIELLE)).toEqual([]);
    expect(
      entendues.filter(
        (event) =>
          event.actorUserId === PARTIELLE && event.eventType === "bot.created",
      ),
    ).toEqual([]);
  });

  test("installer, registre en marche : 201, les lignes voient les collègues, et sont entendues", async () => {
    const reponse = await installer(TEMOIN);
    expect(reponse.status).toBe(201);
    expect(await installations(TEMOIN)).toHaveLength(2);
    expect(
      entendues.filter(
        (event) =>
          event.actorUserId === TEMOIN && event.eventType === "bot.created",
      ),
    ).toHaveLength(2);
  });

  test("mettre à jour, registre en panne : 503 audit.write_failed, et rien ne change", async () => {
    const faite = await v1.installer(
      FICHE,
      { id: TEMOIN, email: `${TEMOIN}@example.invalid` },
      { version: 1, droits: [] },
    );
    const differentiel = await v2.differentiel(faite.installId);
    if (!differentiel) throw new Error("Pas de mise à jour proposée.");
    const { resultat: reponse } = await journal(() =>
      app(PANNE).request(
        `http://t/api/admin/catalogue/installations/${faite.installId}/mise-a-jour`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            version: 2,
            empreinte: differentiel.empreinte,
            choix: [],
            droits: [],
          }),
        },
      ),
    );
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    const versions = await database
      .select({ version: catalogueInstalls.version })
      .from(catalogueInstalls)
      .where(eq(catalogueInstalls.installId, faite.installId));
    expect(versions.map(({ version }) => version)).toEqual([1, 1]);
  });
});
