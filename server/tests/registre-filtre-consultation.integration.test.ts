// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#711) : le filtre « Lancé par › Une consultation entre collègues IA » du registre, sur la
 * vraie base, avec `TEST_DATABASE_URL`.
 *
 * L'écran envoie `initiatorKind=consultation` à `GET /api/admin/audit-events`, pour le tableau
 * (`auditEventsQueryOptions`) comme pour l'export CSV (`auditExportUrl`). Ces tests passent par la
 * vraie route de `createApp` et le vrai lecteur du registre, branché comme dans `index.ts`
 * (`createAuditReader(database, { servicesEnabled })`), et tiennent deux choses :
 *
 * - le filtre trouve les lignes lancées par une consultation, et elles seules, en JSON et en CSV ;
 * - il ne fait rien lire qu'un administrateur ne lisait déjà : chaque ligne qu'il trouve est,
 *   champ pour champ, celle que la liste sans filtre rend, et le lecteur en retire le même texte.
 *   Sur une instance à services, le texte d'une question (#771) et celui d'un relais (#631) restent
 *   retirés, même marqués `ownerOnly`.
 *
 * Les lignes de question et de relais sont posées à la main, avec l'initiateur d'une consultation :
 * un spécialiste consulté ne fait que lire, mais le filtre ne choisit pas ce que le lecteur retire, et
 * ces lignes le montrent. Le registre est en ajout seul : rien n'est nettoyé, chaque passage prend
 * son propre collègue IA.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { consultationInitiator } from "../src/agents/consultation";
import { createApp } from "../src/app";
import {
  type AuditEvent,
  type AuditEventInput,
  createAuditReader,
  createAuditStore,
  PERSON_INITIATOR,
} from "../src/audit";
import { loadConfig, loadServerConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createAuditStore(database);

// Le pool fermé à la fin du fichier (`database-pool-closing.test.ts`).
afterAll(async () => {
  await database.$client.end({ timeout: 5 });
});

const ADMIN = "admin-711";
/** Le tour du collègue IA qui consulte : l'identifiant d'initiateur des lignes de la consultation. */
const TOUR_DU_CHEF = `run-chef-${randomUUID()}`;

/** Ce qu'une personne a confié à ses collègues IA, que la question et le relais reprennent. */
const SECRET = `note de reclassement ${randomUUID()}`;

/** Les lignes d'un collègue IA de ce passage, chacune nommée, dans l'ordre où elles sont écrites. */
async function lignes() {
  const bot = `relecture-711-${randomUUID()}`;
  const consultation = consultationInitiator(TOUR_DU_CHEF, PERSON_INITIATOR);
  const ecrites = {
    personne: {
      eventType: "mcp.call_succeeded",
      targetType: "mcp_tool",
      targetId: "grist/list_records",
      actorUserId: "camille",
      payload: { bot, server: "grist", tool: "list_records", effect: "read" },
    },
    relais: {
      eventType: "mcp.call_succeeded",
      targetType: "mcp_tool",
      targetId: "grist/add_records",
      actorUserId: "camille",
      initiator: { kind: "handoff", id: "accueil" },
      payload: { bot, server: "grist", tool: "add_records", effect: "write" },
    },
    // Le spécialiste consulté relit la note : la ligne que la consultation écrit vraiment.
    lecture: {
      eventType: "mcp.call_succeeded",
      targetType: "mcp_tool",
      targetId: "grist/list_records",
      actorUserId: "camille",
      initiator: consultation,
      payload: { bot, server: "grist", tool: "list_records", effect: "read" },
    },
    // Une question que seule la personne lisait, gardée par la règle de #560, avec sa marque.
    questionMarquee: {
      eventType: "agent.escalated",
      targetType: "agent",
      targetId: bot,
      actorUserId: "camille",
      initiator: consultation,
      payload: {
        bot,
        run: randomUUID(),
        question: `Faut-il transmettre la ${SECRET} ?`,
        why: `La ${SECRET} n'est pas signée.`,
        reached: "the person in this conversation",
        ownerOnly: true,
      },
    },
    // Une question écrite avant la marque : son texte n'est jamais rendu.
    questionAncienne: {
      eventType: "agent.escalated",
      targetType: "agent",
      targetId: bot,
      actorUserId: "camille",
      initiator: consultation,
      payload: {
        bot,
        run: randomUUID(),
        question: `Faut-il classer la ${SECRET} ?`,
        reached: "the person in this conversation",
      },
    },
    // Un relais du bureau vers un collègue IA privé de la même personne, gardé avec sa marque.
    relaisConfie: {
      eventType: "agent.handoff_offered",
      targetType: "agent",
      targetId: `archives-${randomUUID()}`,
      actorUserId: "camille",
      initiator: consultation,
      payload: { bot, task: `Archiver la ${SECRET}.`, ownerOnly: true },
    },
  } satisfies Record<string, AuditEventInput>;
  for (const ligne of Object.values(ecrites))
    await store.insert(ligne as AuditEventInput);
  return { bot, ecrites };
}

/** La session de l'administrateur, pour `createApp`. */
const auth = {
  handler: () => new Response(null, { status: 204 }),
  api: {
    getSession: async () => ({
      user: {
        id: ADMIN,
        name: ADMIN,
        email: `${ADMIN}@example.test`,
        groups: ["Finances"],
      },
    }),
  },
} as never;

/** L'API du registre, lue par l'administrateur, sur une instance avec ou sans services. */
function registre(services: boolean) {
  const config = services
    ? loadServerConfig(
        testEnvironment({ OPENBOT_SERVICES: "Finances,Ressources humaines" }),
      )
    : loadConfig(testEnvironment());
  // Comme `index.ts` : une instance qui déclare des services.
  const servicesEnabled = Boolean(
    (config as { services?: unknown[] }).services?.length,
  );
  expect(servicesEnabled).toBe(services);
  const app = createApp(
    config,
    auth,
    { rolesForUser: async () => ["admin"] } as never,
    createAuditReader(database, { servicesEnabled }),
  );
  return {
    json: async (search: string) => {
      const response = await app.request(
        `http://openbot.test/api/admin/audit-events?${search}&limit=100`,
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { events: AuditEvent[] }).events;
    },
    csv: async (search: string) => {
      const response = await app.request(
        `http://openbot.test/api/admin/audit-events?format=csv&${search}`,
      );
      expect(response.status).toBe(200);
      return (await response.text()).trimEnd().split("\n");
    },
  };
}

/**
 * L'identifiant de chaque ligne écrite, par son nom, lu dans la liste sans filtre : son type, sa
 * cible, son origine et, pour une question, son run. Une seule ligne doit répondre à chaque nom.
 */
function parNom(
  events: AuditEvent[],
  ecrites: Record<string, AuditEventInput>,
): Record<string, string> {
  const noms: Record<string, string> = {};
  for (const [nom, ecrite] of Object.entries(ecrites)) {
    const trouvees = events.filter(
      (event) =>
        event.eventType === ecrite.eventType &&
        event.targetId === ecrite.targetId &&
        event.initiatorKind === (ecrite.initiator?.kind ?? "person") &&
        event.payload.run === ecrite.payload.run,
    );
    expect([nom, trouvees.length]).toEqual([nom, 1]);
    noms[nom] = (trouvees[0] as AuditEvent).id;
  }
  return noms;
}

const DE_LA_CONSULTATION = [
  "lecture",
  "questionMarquee",
  "questionAncienne",
  "relaisConfie",
];

describe("le filtre Lancé par › consultation, par la route du registre (#711)", () => {
  test("il trouve les lignes lancées par une consultation, et elles seules, en JSON comme en CSV", async () => {
    const { bot, ecrites } = await lignes();
    const api = registre(false);

    const toutes = await api.json(`bot=${bot}`);
    expect(toutes).toHaveLength(Object.keys(ecrites).length);
    const ids = parNom(toutes, ecrites);

    const trouvees = await api.json(`initiatorKind=consultation&bot=${bot}`);
    expect(trouvees.map((event) => event.id).sort()).toEqual(
      DE_LA_CONSULTATION.map((nom) => ids[nom]).sort(),
    );
    for (const event of trouvees) {
      expect(event.initiatorKind).toBe("consultation");
      expect(event.initiatorId).toBe(TOUR_DU_CHEF);
    }

    // L'export du même filtre : l'en-tête, puis ces lignes-là.
    const [entete, ...fichier] = await api.csv(
      `initiatorKind=consultation&bot=${bot}`,
    );
    expect(entete).toStartWith("id,createdAt,eventType");
    expect(fichier.map((ligne) => ligne.split(",")[0]).sort()).toEqual(
      DE_LA_CONSULTATION.map((nom) => ids[nom]).sort(),
    );
    for (const ligne of fichier) expect(ligne).toContain(",consultation,");

    // Avec une autre origine, l'une ou l'autre : le relais s'ajoute, la personne reste dehors.
    const avecLeRelais = await api.json(
      `initiatorKind=handoff,consultation&bot=${bot}`,
    );
    expect(avecLeRelais.map((event) => event.id).sort()).toEqual(
      [...DE_LA_CONSULTATION, "relais"].map((nom) => ids[nom]).sort(),
    );
  });

  for (const services of [true, false]) {
    test(`${services ? "sur une instance à services" : "témoin sans services"} : il ne fait rien lire de plus que la liste sans filtre`, async () => {
      const { bot, ecrites } = await lignes();
      const api = registre(services);

      const toutes = await api.json(`bot=${bot}`);
      const ids = parNom(toutes, ecrites);
      const trouvees = await api.json(`initiatorKind=consultation&bot=${bot}`);
      expect(trouvees).toHaveLength(DE_LA_CONSULTATION.length);
      // Chaque ligne trouvée est, champ pour champ, celle de la liste sans filtre.
      for (const event of trouvees)
        expect(event).toEqual(
          toutes.find((autre) => autre.id === event.id) as AuditEvent,
        );

      // L'export filtré n'a aucune ligne que l'export sans filtre n'a pas.
      const [, ...fichier] = await api.csv(
        `initiatorKind=consultation&bot=${bot}`,
      );
      const [, ...entier] = await api.csv(`bot=${bot}`);
      expect(fichier).toHaveLength(DE_LA_CONSULTATION.length);
      for (const ligne of fichier) expect(entier).toContain(ligne);

      const lue = (nom: string) =>
        trouvees.find((event) => event.id === ids[nom]) as AuditEvent;
      // Une question écrite avant la marque perd son texte, avec ou sans services (#587).
      expect(lue("questionAncienne").payload.withheld).toEqual([
        "question",
        "reached",
      ]);
      if (services) {
        // Le texte confié n'est rendu ni par l'API, ni par l'export, même marqué (#631, #771).
        expect(JSON.stringify(trouvees)).not.toContain(SECRET);
        expect(fichier.join("\n")).not.toContain(SECRET);
        expect(lue("questionMarquee").payload.withheld).toEqual([
          "question",
          "why",
          "reached",
        ]);
        expect(lue("relaisConfie").payload.withheld).toEqual(["task"]);
      } else {
        // Témoin : la marque de #560 garde la question et le relais de sa seule personne.
        expect(lue("questionMarquee").payload.question).toBe(
          `Faut-il transmettre la ${SECRET} ?`,
        );
        expect(lue("relaisConfie").payload.task).toBe(`Archiver la ${SECRET}.`);
      }
    });
  }
});
