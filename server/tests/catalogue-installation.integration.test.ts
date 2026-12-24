// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, isNull, like, or, sql } from "drizzle-orm";
import {
  cataloguePourAccueil,
  installationsVisibles,
} from "../src/accueil/catalogue";
import { createAccueil } from "../src/accueil/propositions";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createApp } from "../src/app";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { ApprovalCandidate } from "../src/approvals/types";
import { createAuditReader } from "../src/audit";
import {
  CATALOGUE_LIVRE,
  type Catalogue,
  chargerCatalogue,
} from "../src/catalogue/fiches";
import {
  CATALOGUE_GRANT,
  type CatalogueRefus,
  type CatalogueService,
  createCatalogueService,
  FICHES_EN_ATTENTE,
} from "../src/catalogue/installation";
import { retirerInstallation } from "../src/catalogue/retrait";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  approvalTeamRules,
  auditEvents,
  catalogueInstalls,
  deploymentPackages,
  mcpServers,
  mcpTools,
  pluginGrants,
  skills,
} from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import {
  type LoadedTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/*
 * Escouade (#97, spec 02 §2) : l'installation d'une fiche du catalogue, contre de vraies tables.
 *
 * Une fiche d'essai à deux collègues, écrite dans un dossier jetable et lue par le vrai lecteur des
 * fiches : la coordination peut solliciter la rédaction et laisse à la personne la préparation d'un
 * brouillon ; la rédaction cherche sur le web (SearXNG, branché pour l'essai), crée des documents
 * des brouillons de courriel (messagerie non branchée) sur validation, et reçoit une compétence de la fiche. Les règles passent
 * par le vrai magasin des validations, et la vraie barrière les applique.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const ADMIN = {
  id: `catalogue-admin-${suite}`,
  email: `catalogue-admin-${suite}@example.test`,
  name: "Administratrice d'essai",
  image: null,
};
const PERSONNE = `catalogue-personne-${suite}`;
const COMPETENCE = `essai-synthese-${suite}`;
const FICHE = "essai-equipe";
const store = createApprovalStore(database);
const approvals = createApprovalService(store);
const profils = createAgentProfileStore(database, undefined);
const createTeamRules = store.policy?.createTeamRules;
if (!createTeamRules)
  throw new Error("Le magasin des validations n'écrit pas de règles d'équipe.");

let dossier = "";
let catalogue: Catalogue;
let service: CatalogueService;
const tenantIds: string[] = [];
const paquetIds: string[] = [];
const environnement = {
  SEARXNG_URL: process.env.SEARXNG_URL,
  MESSAGERIE_IMAP_URL: process.env.MESSAGERIE_IMAP_URL,
};
let searxngAvant: typeof mcpServers.$inferSelect | undefined;
let outilsAvant: (typeof mcpTools.$inferSelect)[] = [];

const FICHE_EQUIPE = `id: ${FICHE}
version: 2
description:
  name: Équipe d'essai
  avatar_seed: tete-05
  summary:
    - Une équipe d'essai pour les tests de l'installation.
  reads:
    - Les résultats de la recherche sur le web public.
  after_approval:
    - Préparer un brouillon de courriel.
agents:
  - id: coordination
    name: Coordination d'essai ${suite}
    title: Coordination de l'essai
    role_description: Répartit le travail de l'essai.
    type: built-in
    system_prompt: Tu coordonnes l'essai.
    can_ask: [redaction]
    action_rules:
      - tool_ref: messagerie/create_draft
        behaviour: hand_off
  - id: redaction
    name: Rédaction d'essai ${suite}
    title: Rédaction de l'essai
    role_description: Rédige les documents de l'essai.
    avatar_seed: tete-06
    type: built-in
    system_prompt: Tu rédiges pour l'essai.
    skills: [${COMPETENCE}]
    applications:
      - type: searxng
        tools: [web_search]
      - type: messagerie
        tools: [create_draft]
    action_rules:
      - tool_ref: messagerie/create_draft
        behaviour: ask
    starter_suggestions:
      - title: Chercher un texte
        message: Cherchez le dernier texte publié sur la commande publique et résumez-le.
        tools: [searxng/web_search]
      - title: Résumer un texte joint
        message: Je vais joindre un texte publié à mon prochain message. Résumez-le en une page.
        tools: []
skills:
  - slug: ${COMPETENCE}
    title: Synthèse d'essai
    summary: Fait une synthèse d'essai.
    instructions: Écris une synthèse courte.
`;

/** Une fiche qui élargirait : écartée au chargement, montrée à l'écran avec sa raison. */
const FICHE_ECARTEE = `id: essai-ecartee
version: 1
description:
  name: Fiche écartée d'essai
  avatar_seed: tete-07
  summary:
    - Une fiche qui autorise une écriture sans validation.
  reads: []
  after_approval: []
agents:
  - id: large
    name: Large
    title: Large
    role_description: Écrit sans demander.
    type: built-in
    system_prompt: Tu écris.
    action_rules:
      - tool_ref: messagerie/create_draft
        behaviour: allow
`;

beforeAll(async () => {
  await database.insert(users).values([
    { id: ADMIN.id, email: ADMIN.email },
    { id: PERSONNE, email: `${PERSONNE}@example.test` },
  ]);
  dossier = await mkdtemp(join(tmpdir(), "catalogue-97-"));
  await writeFile(join(dossier, `${FICHE}.yaml`), FICHE_EQUIPE);
  await writeFile(join(dossier, "essai-ecartee.yaml"), FICHE_ECARTEE);
  catalogue = await chargerCatalogue(dossier, () => {});
  service = createCatalogueService({
    database,
    catalogue,
    paquet: [],
    reglesDEquipe: { createTeamRules: createTeamRules.bind(store.policy) },
  });

  // SearXNG branché : la ligne du déploiement, son outil, et son adresse. La messagerie ne l'est pas.
  process.env.SEARXNG_URL = "http://searxng.test:8080";
  delete process.env.MESSAGERIE_IMAP_URL;
  [searxngAvant] = await database
    .select()
    .from(mcpServers)
    .where(eq(mcpServers.id, "searxng"));
  outilsAvant = await database
    .select()
    .from(mcpTools)
    .where(eq(mcpTools.serverId, "searxng"));
  await database.delete(mcpServers).where(eq(mcpServers.id, "searxng"));
  await database.insert(mcpServers).values({
    id: "searxng",
    title: "SearXNG",
    vendor: "SearXNG",
    url: "builtin://searxng",
    provenance: "first-party",
  });
  await database.insert(mcpTools).values({
    serverId: "searxng",
    name: "web_search",
    vendorName: "web_search",
    inputSchema: {},
    effect: "read",
  });
});

afterAll(async () => {
  // Celles de la fiche d'essai, et toute autre que l'administratrice de l'essai aurait faite.
  const installes = await database
    .select({ agentId: catalogueInstalls.agentId })
    .from(catalogueInstalls)
    .where(
      or(
        eq(catalogueInstalls.entryId, FICHE),
        eq(catalogueInstalls.installedBy, ADMIN.id),
      ),
    );
  const crees = await database
    .select({ id: agents.id })
    .from(agents)
    .where(like(agents.name, `%d'essai ${suite}`));
  const ids = [
    ...new Set([
      ...installes.map(({ agentId }) => agentId),
      ...crees.map(({ id }) => id),
    ]),
  ];
  if (ids.length) {
    await database
      .delete(approvalTeamRules)
      .where(inArray(approvalTeamRules.botId, ids));
    await database
      .delete(pluginGrants)
      .where(inArray(pluginGrants.agentId, ids));
    await database.delete(agents).where(inArray(agents.id, ids));
  }
  if (paquetIds.length)
    await database.delete(agents).where(inArray(agents.id, paquetIds));
  if (tenantIds.length)
    await database
      .delete(deploymentPackages)
      .where(inArray(deploymentPackages.tenantId, tenantIds));
  await database.delete(skills).where(eq(skills.slug, COMPETENCE));
  await database.delete(workItems).where(
    and(
      eq(workItems.kind, "approval.resume"),
      inArray(
        workItems.key,
        (await store.list(PERSONNE)).map((request) => request.id),
      ),
    ),
  );
  await database.delete(mcpServers).where(eq(mcpServers.id, "searxng"));
  if (searxngAvant) {
    await database.insert(mcpServers).values(searxngAvant);
    if (outilsAvant.length) await database.insert(mcpTools).values(outilsAvant);
  }
  for (const [cle, valeur] of Object.entries(environnement))
    if (valeur === undefined) delete process.env[cle];
    else process.env[cle] = valeur;
  // Une règle que l'administratrice d'essai aurait laissée sans collègue (sous un mutant du banc).
  await database
    .delete(approvalTeamRules)
    .where(eq(approvalTeamRules.createdBy, ADMIN.id));
  // Les lignes du registre restent : elles ne nomment que les identifiants jetables de cet essai.
  await database.delete(users).where(inArray(users.id, [ADMIN.id, PERSONNE]));
  await rm(dossier, { recursive: true, force: true });
  await database.$client.close();
});

/** L'application, avec la session d'une administratrice ou d'une personne sans rôle. */
function appFor(roles: string[], avec: CatalogueService = service) {
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = loadConfig(testEnvironment());
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({
        user: roles.includes("admin")
          ? ADMIN
          : {
              id: PERSONNE,
              email: `${PERSONNE}@example.test`,
              name: "Personne",
              image: null,
            },
      }),
    },
  } as unknown as Parameters<typeof createApp>[1];
  args[2] = { rolesForUser: async () => roles } as unknown as Parameters<
    typeof createApp
  >[2];
  args[3] = createAuditReader(database);
  args[9] = profils;
  args[33] = { catalogue: avec } as unknown as Parameters<typeof createApp>[33];
  return createApp(...args);
}

const lire = (roles: string[], avec?: CatalogueService) =>
  appFor(roles, avec).request("http://localhost:3001/api/admin/catalogue");

const installer = (
  roles: string[],
  id: string,
  body: unknown,
  avec?: CatalogueService,
) =>
  appFor(roles, avec).request(
    `http://localhost:3001/api/admin/catalogue/${id}/install`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3001",
      },
      body: JSON.stringify(body),
    },
  );

const installationsDe = (entryId: string) =>
  database
    .select()
    .from(catalogueInstalls)
    .where(eq(catalogueInstalls.entryId, entryId));

/** Ce qu'une installation de la fiche d'essai écrit, compté : rien tant qu'aucune n'a réussi. */
async function rienDEcrit() {
  const [regles, collegues, origines, competences, registre] =
    await Promise.all([
      database
        .select({ id: approvalTeamRules.id })
        .from(approvalTeamRules)
        .where(
          and(
            eq(approvalTeamRules.createdBy, ADMIN.id),
            isNull(approvalTeamRules.revokedAt),
          ),
        ),
      database
        .select({ id: agents.id })
        .from(agents)
        .where(like(agents.name, `%d'essai ${suite}`)),
      installationsDe(FICHE),
      database
        .select({ slug: skills.slug })
        .from(skills)
        .where(eq(skills.slug, COMPETENCE)),
      database
        .select({ type: auditEvents.eventType })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.actorUserId, ADMIN.id),
            inArray(auditEvents.eventType, [
              "approval.rule_changed",
              "bot.created",
            ]),
          ),
        ),
    ]);
  return {
    regles: regles.length,
    collegues: collegues.length,
    origines: origines.length,
    competences: competences.length,
    registre: registre.length,
  };
}
const RIEN = {
  regles: 0,
  collegues: 0,
  origines: 0,
  competences: 0,
  registre: 0,
};

/** Les droits marqués du catalogue, sur tout le déploiement d'essai. */
const accordesDuCatalogue = async () =>
  (
    await database
      .select({ agentId: pluginGrants.agentId })
      .from(pluginGrants)
      .where(eq(pluginGrants.grantedBy, CATALOGUE_GRANT))
  ).length;

async function plan() {
  const fiche = (await service.ecran()).fiches.find(({ id }) => id === FICHE);
  if (!fiche) throw new Error("La fiche d'essai n'est pas montrée.");
  return fiche.plan;
}

function candidat(botId: string): ApprovalCandidate {
  const toolCallId = randomUUID();
  const args = { title: "Note" };
  return {
    actorId: PERSONNE,
    botId,
    toolRef: "messagerie/create_draft",
    effect: "write",
    scope: "messagerie",
    args,
    continuation: {
      runId: randomUUID(),
      threadId: `catalogue-${suite}-${toolCallId}`,
      toolCallId,
      toolName: "messagerie/create_draft",
      args,
      messages: [],
      state: {},
      context: [],
      forwardedProps: {},
      initiator: { kind: "person" },
    },
  };
}

const suspend = (promise: Promise<unknown>) =>
  promise.then(
    () => false,
    (error: unknown) => error instanceof HeadlessToolSuspension,
  );

/** La première installation de la fiche d'essai, faite par la route, et ce qu'elle a écrit. */
let premiere: {
  installId: string;
  coordination: string;
  redaction: string;
  regles: string[];
};

describe("les fiches livrées", () => {
  test("l'écran ne montre que Veille : les deux fiches de Grist attendent leurs cas d'évaluation (#93)", async () => {
    const livre = await chargerCatalogue(CATALOGUE_LIVRE, () => {});
    // Les deux fiches sont bien dans le catalogue livré, lues sans faute : c'est l'écran qui les tait.
    expect(livre.fiches.map(({ id }) => id).sort()).toEqual([
      "equipe-subventions",
      "suivi-subventions",
      "veille",
    ]);
    expect(Object.keys(FICHES_EN_ATTENTE).sort()).toEqual([
      "equipe-subventions",
      "suivi-subventions",
    ]);
    const livree = createCatalogueService({
      database,
      catalogue: livre,
      paquet: [],
      reglesDEquipe: { createTeamRules: createTeamRules.bind(store.policy) },
    });
    const reponse = await lire(["admin"], livree);
    expect(reponse.status).toBe(200);
    const ecran = (await reponse.json()) as {
      fiches: { id: string }[];
      ecartees: { id: string | null }[];
    };
    expect(ecran.fiches.map(({ id }) => id)).toEqual(["veille"]);
    expect(ecran.ecartees).toEqual([]);

    for (const id of ["suivi-subventions", "equipe-subventions"]) {
      const refus = await installer(
        ["admin"],
        id,
        { version: 1, droits: [] },
        livree,
      );
      expect(refus.status).toBe(404);
      expect(await refus.json()).toMatchObject({
        code: "catalogue.entry_unknown",
      });
      expect(await installationsDe(id)).toEqual([]);
    }
  });
});

describe("l'écran et le plan", () => {
  test("un non-administrateur ne lit pas le catalogue et n'installe rien", async () => {
    expect((await lire(["user"])).status).toBe(403);
    const { version, droits } = await plan();
    const refus = await installer(["user"], FICHE, { version, droits });
    expect(refus.status).toBe(403);
    expect(await refus.json()).toMatchObject({ code: "auth.admin_only" });
    expect(await installationsDe(FICHE)).toEqual([]);
  });

  test("le plan dit chaque droit, l'application absente et ses outils manquants, chaque règle", async () => {
    const ecran = await service.ecran();
    expect(ecran.ecartees.map(({ id }) => id)).toEqual(["essai-ecartee"]);
    const fiche = ecran.fiches.find(({ id }) => id === FICHE);
    expect(fiche?.applications).toEqual([
      { type: "searxng", title: "SearXNG", branchee: true },
      { type: "messagerie", title: expect.any(String), branchee: false },
    ]);
    expect(fiche?.propositions).toEqual([
      {
        agent: `Rédaction d'essai ${suite}`,
        title: "Résumer un texte joint",
        message: expect.stringContaining("Résumez-le"),
      },
    ]);
    // La proposition qui demande la recherche est écartée, et l'écran en dit la raison.
    expect(fiche?.propositionsEcartees).toEqual([
      {
        agent: `Rédaction d'essai ${suite}`,
        title: "Chercher un texte",
        raison: expect.any(String),
      },
    ]);
    const { membres, droits } = await plan();
    expect(droits.sort()).toEqual(
      [
        "coordination bot redaction",
        "redaction mcp searxng/web_search",
        `redaction skill ${COMPETENCE}`,
      ].sort(),
    );
    const redaction = membres.find(({ key }) => key === "redaction");
    expect(redaction?.applications).toEqual([
      {
        type: "searxng",
        title: "SearXNG",
        branchee: true,
        accordes: ["searxng/web_search"],
        manquants: [],
      },
      {
        type: "messagerie",
        title: expect.any(String),
        branchee: false,
        accordes: [],
        manquants: ["messagerie/create_draft"],
      },
    ]);
    expect(redaction?.regles).toEqual([
      {
        toolRef: "messagerie/create_draft",
        effect: "*",
        scope: "*",
        behaviour: "ask",
      },
    ]);
    const coordination = membres.find(({ key }) => key === "coordination");
    expect(coordination?.peutSolliciter).toEqual([
      { key: "redaction", name: `Rédaction d'essai ${suite}` },
    ]);
    expect(coordination?.avatarSeed).toBe("tete-05");
    expect(coordination?.regles.map(({ behaviour }) => behaviour)).toEqual([
      "hand_off",
    ]);
  });

  test("une application qui ne vient pas du catalogue des applications n'est pas branchée : ses outils ne sont pas accordés", async () => {
    // La même ligne, mais ajoutée comme un serveur tapé à la main, et non depuis le catalogue.
    await database
      .update(mcpServers)
      .set({ provenance: "custom" })
      .where(eq(mcpServers.id, "searxng"));
    try {
      const { membres, droits } = await plan();
      expect(
        membres.find(({ key }) => key === "redaction")?.applications[0],
      ).toEqual({
        type: "searxng",
        title: "SearXNG",
        branchee: false,
        accordes: [],
        manquants: ["searxng/web_search"],
      });
      expect(droits.filter((d) => d.includes(" mcp "))).toEqual([]);
    } finally {
      await database
        .update(mcpServers)
        .set({ provenance: "first-party" })
        .where(eq(mcpServers.id, "searxng"));
    }
  });

  test("une fiche dont une règle élargirait est écartée seule : l'écran s'affiche, elle ne s'installe pas", async () => {
    const modele = catalogue.fiches.find(({ id }) => id === FICHE);
    if (!modele) throw new Error("La fiche d'essai manque.");
    // Construite à la main : le chargement l'aurait écartée, l'écran le fait aussi.
    const fautive = {
      ...modele,
      id: "essai-fautive",
      file: "essai-fautive.yaml",
      agents: modele.agents.map((membre) =>
        membre.key === "redaction"
          ? {
              ...membre,
              actionRules: membre.actionRules.map((regle) => ({
                ...regle,
                behaviour: "allow" as unknown as "ask",
              })),
            }
          : membre,
      ),
    };
    const avecFautive = createCatalogueService({
      database,
      catalogue: { ...catalogue, fiches: [...catalogue.fiches, fautive] },
      paquet: [],
      reglesDEquipe: { createTeamRules: createTeamRules.bind(store.policy) },
    });
    const reponse = await lire(["admin"], avecFautive);
    expect(reponse.status).toBe(200);
    const ecran = (await reponse.json()) as {
      fiches: { id: string }[];
      ecartees: { file: string; id: string | null; raison: string }[];
    };
    expect(ecran.fiches.map(({ id }) => id)).toEqual([FICHE]);
    expect(ecran.ecartees).toContainEqual({
      file: "essai-fautive.yaml",
      id: "essai-fautive",
      raison: `Fiche écartée : la règle 1 de « Rédaction d'essai ${suite} » autorise messagerie/create_draft sans validation. Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même.`,
    });
    const { droits } = await plan();
    const refus = await installer(
      ["admin"],
      "essai-fautive",
      { version: fautive.version, droits },
      avecFautive,
    );
    expect(refus.status).toBe(404);
    expect(await refus.json()).toMatchObject({
      code: "catalogue.entry_unknown",
    });
    expect(await installationsDe("essai-fautive")).toEqual([]);
  });
});

describe("l'installation", () => {
  test("une confirmation qui ne couvre pas un droit, ou d'une autre version, n'écrit rien", async () => {
    const { version, droits } = await plan();
    // Chaque genre de droit compte : un outil, un collègue à solliciter, une compétence.
    for (const [genre, retire] of [
      ["mcp", "redaction mcp searxng/web_search"],
      ["bot", "coordination bot redaction"],
      ["skill", `redaction skill ${COMPETENCE}`],
    ] as const) {
      expect(droits).toContain(retire);
      const refus = await installer(["admin"], FICHE, {
        version,
        droits: droits.filter((d) => d !== retire),
      });
      expect({ genre, status: refus.status }).toEqual({ genre, status: 409 });
      expect(await refus.json()).toMatchObject({
        code: "catalogue.grants_changed",
      });
    }
    const ancienne = await installer(["admin"], FICHE, {
      version: version - 1,
      droits,
    });
    expect(ancienne.status).toBe(409);
    expect(await ancienne.json()).toMatchObject({
      code: "catalogue.entry_changed",
    });
    expect(
      (await installer(["admin"], FICHE, { version, droits: "tous" })).status,
    ).toBe(400);
    expect(await rienDEcrit()).toEqual(RIEN);
  });

  test("un échec juste après les règles ne laisse ni règle, ni collègue, ni droit, ni origine, ni ligne au registre", async () => {
    const accordesAvant = await accordesDuCatalogue();
    let ecrites = 0;
    // Le vrai magasin écrit les règles, dans la transaction qu'on lui passe, puis l'installation échoue.
    const echoue = createCatalogueService({
      database,
      catalogue,
      paquet: [],
      reglesDEquipe: {
        async createTeamRules(by, inputs, authoring, within) {
          const regles = await createTeamRules.call(
            store.policy,
            by,
            inputs,
            authoring,
            within,
          );
          ecrites = regles.length;
          throw new Error("échec d'essai, juste après les règles");
        },
      },
    });
    const { version, droits } = await plan();
    await expect(
      echoue.installer(FICHE, ADMIN, { version, droits }),
    ).rejects.toThrow("échec d'essai, juste après les règles");
    // Les deux règles ont bien été écrites avant l'échec, et l'échec les a emportées.
    expect(ecrites).toBe(2);
    expect(await rienDEcrit()).toEqual(RIEN);
    expect(await accordesDuCatalogue()).toBe(accordesAvant);
  });

  test("elle crée des collègues neufs, leurs droits marqués du catalogue, leur origine et leurs règles d'équipe, d'un seul geste", async () => {
    const { version, droits } = await plan();
    // Un droit de plus que le plan, la messagerie qui n'est pas branchée : il n'est pas accordé pour autant.
    const reponse = await installer(["admin"], FICHE, {
      version,
      droits: [...droits, "redaction mcp messagerie/create_draft"],
    });
    expect(reponse.status).toBe(201);
    const { installation } = (await reponse.json()) as {
      installation: {
        installId: string;
        collegues: { agentId: string; key: string; regles: string[] }[];
      };
    };
    const idDe = (key: string) =>
      installation.collegues.find((collegue) => collegue.key === key)
        ?.agentId as string;
    const coordination = idDe("coordination");
    const redaction = idDe("redaction");
    for (const id of [coordination, redaction]) {
      expect(id).toMatch(/^agent_[0-9a-f-]{36}$/);
    }

    const crees = await database
      .select({
        id: agents.id,
        name: agents.name,
        type: agents.type,
        packageId: agents.packageId,
        configuration: agents.configuration,
        owner: agentProfiles.ownerUserId,
        visibility: agentProfiles.visibility,
        avatarSeed: agentProfiles.avatarSeed,
        title: agentProfiles.title,
      })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(inArray(agents.id, [coordination, redaction]));
    expect(crees).toHaveLength(2);
    expect(crees.find(({ id }) => id === redaction)).toMatchObject({
      name: `Rédaction d'essai ${suite}`,
      type: "built_in",
      packageId: null,
      configuration: { systemPrompt: "Tu rédiges pour l'essai." },
      owner: null,
      visibility: "public",
      avatarSeed: "tete-06",
      title: "Rédaction de l'essai",
    });
    expect(crees.find(({ id }) => id === coordination)?.avatarSeed).toBe(
      "tete-05",
    );

    const accordes = await database
      .select()
      .from(pluginGrants)
      .where(inArray(pluginGrants.agentId, [coordination, redaction]));
    expect(
      accordes
        .map(({ kind, ref, agentId }) => `${agentId} ${kind} ${ref}`)
        .sort(),
    ).toEqual(
      [
        `${coordination} bot ${redaction}`,
        `${redaction} mcp searxng/web_search`,
        `${redaction} skill ${COMPETENCE}`,
      ].sort(),
    );
    for (const accorde of accordes) {
      expect(accorde.grantedBy).toBe(CATALOGUE_GRANT);
      expect(accorde.grantedAs).toBe("admin");
    }
    const [competence] = await database
      .select()
      .from(skills)
      .where(eq(skills.slug, COMPETENCE));
    expect(competence).toMatchObject({
      ownerUserId: null,
      origin: "yours",
      instructions: "Écris une synthèse courte.",
    });

    const regles = await database
      .select()
      .from(approvalTeamRules)
      .where(inArray(approvalTeamRules.botId, [coordination, redaction]));
    expect(
      regles
        .map(({ botId, toolRef, behaviour, createdBy, revokedAt }) => ({
          botId,
          toolRef,
          behaviour,
          createdBy,
          revokedAt,
        }))
        .sort((a, b) => a.behaviour.localeCompare(b.behaviour)),
    ).toEqual([
      {
        botId: redaction,
        toolRef: "messagerie/create_draft",
        behaviour: "ask",
        createdBy: ADMIN.id,
        revokedAt: null,
      },
      {
        botId: coordination,
        toolRef: "messagerie/create_draft",
        behaviour: "hand_off",
        createdBy: ADMIN.id,
        revokedAt: null,
      },
    ]);
    // Jamais une règle qui élargit.
    for (const regle of regles)
      expect(["ask", "hand_off"]).toContain(regle.behaviour);

    const origines = await installationsDe(FICHE);
    expect(origines).toHaveLength(2);
    for (const origine of origines) {
      expect(origine.installId).toBe(installation.installId);
      expect(origine.version).toBe(2);
      expect(origine.installedBy).toBe(ADMIN.id);
      const regle = regles.find(({ botId }) => botId === origine.agentId);
      expect(origine.ruleIds).toEqual(regle ? [regle.id] : []);
    }
    expect(origines.find(({ agentId }) => agentId === redaction)).toMatchObject(
      {
        memberKey: "redaction",
        shipped: {
          name: `Rédaction d'essai ${suite}`,
          systemPrompt: "Tu rédiges pour l'essai.",
          skills: [COMPETENCE],
          tools: ["searxng/web_search", "messagerie/create_draft"],
          actionRules: [
            {
              toolRef: "messagerie/create_draft",
              effect: "*",
              scope: "*",
              behaviour: "ask",
            },
          ],
          canAsk: [],
        },
      },
    );

    // Une seule ligne au registre pour les deux règles, au nom de l'administratrice.
    const changements = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "approval.rule_changed"),
          eq(auditEvents.actorUserId, ADMIN.id),
        ),
      );
    expect(changements).toHaveLength(1);
    const [changement] = changements;
    if (!changement) throw new Error("La ligne du registre manque.");
    const ajoutees = (
      changement.payload as { added: { id: string }[] }
    ).added.map(({ id }) => id);
    expect(ajoutees.sort()).toEqual(regles.map(({ id }) => id).sort());
    const creations = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "bot.created"),
          eq(auditEvents.actorUserId, ADMIN.id),
        ),
      );
    expect(creations.map(({ targetId }) => targetId).sort()).toEqual(
      [coordination, redaction].sort(),
    );
    expect(creations[0]?.payload).toMatchObject({
      via: "catalogue",
      entry: FICHE,
      version: 2,
      install: installation.installId,
    });

    const listes = (await service.ecran()).installations.filter(
      ({ installId }) => installId === installation.installId,
    );
    expect(listes.map(({ agentId }) => agentId).sort()).toEqual(
      [coordination, redaction].sort(),
    );
    expect(
      listes.every(({ entryName }) => entryName === "Équipe d'essai"),
    ).toBe(true);

    premiere = {
      installId: installation.installId,
      coordination,
      redaction,
      regles: regles.map(({ id }) => id),
    };
  });

  test("ses règles valent pour toute personne : une carte fermée, ou la personne le fait elle-même", async () => {
    const ecriture = candidat(premiere.redaction);
    expect(await suspend(approvals.gate(ecriture))).toBe(true);
    const cartes = (await store.list(PERSONNE)).filter(
      ({ action }) => action.toolCallId === ecriture.continuation?.toolCallId,
    );
    expect(cartes).toHaveLength(1);
    const carte = cartes[0];
    if (!carte) throw new Error("La carte manque.");
    expect(carte.action.policy).toMatchObject({
      behaviour: "ask",
      source: "team_rule",
      closed: true,
    });
    expect(premiere.regles).toContain(carte.action.policy?.ruleId as string);
    await expect(
      approvals.decide(PERSONNE, carte.id, "allow_always"),
    ).rejects.toThrow();
    await approvals.decide(PERSONNE, carte.id, "deny");

    const confiee = candidat(premiere.coordination);
    expect(await suspend(approvals.gate(confiee))).toBe(true);
    const [remise] = (await store.list(PERSONNE)).filter(
      ({ action }) => action.toolCallId === confiee.continuation?.toolCallId,
    );
    expect(remise?.action.policy).toMatchObject({
      behaviour: "hand_off",
      source: "team_rule",
    });
  });

  test("une seconde installation crée d'autres collègues ; la compétence au nom pris n'est plus donnée", async () => {
    const { version, droits, membres } = await plan();
    const competence = membres.find(({ key }) => key === "redaction")
      ?.competences[0];
    expect(competence).toMatchObject({ slug: COMPETENCE, prise: true });
    expect(droits).not.toContain(`redaction skill ${COMPETENCE}`);
    const faite = await service.installer(FICHE, ADMIN, { version, droits });
    const ids = faite.collegues.map(({ agentId }) => agentId);
    expect(ids).not.toContain(premiere.coordination);
    expect(ids).not.toContain(premiere.redaction);
    expect(faite.installId).not.toBe(premiere.installId);
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(
          and(
            inArray(pluginGrants.agentId, ids),
            eq(pluginGrants.kind, "skill"),
          ),
        ),
    ).toEqual([]);
    expect(await installationsDe(FICHE)).toHaveLength(4);
  });

  test("l'accueil reprend les deux installations visibles par leurs identifiants, sans créer de droits (#895)", async () => {
    const avant = await accordesDuCatalogue();
    const accueil = await createAccueil({
      paquet: [],
      collegues: (actor) => profils.list(actor),
      connexions: async () => new Set(),
      accesAuCoffre: async () => false,
      serveurs: async () => [],
      catalogue: cataloguePourAccueil({
        catalogue,
        installations: installationsVisibles(database),
        enPause: async () => false,
        equipes: {
          equipe: async () => {
            throw Error("Aucune délégation sur cette tâche.");
          },
        },
      }),
    }).pour({ id: PERSONNE, role: "user" });
    expect(accueil.collegues.filter((c) => c.catalogue)).toHaveLength(4);
    // #1055. Les deux membres de la même installation gardent le même numéro.
    for (const collegue of accueil.collegues.filter((c) => c.catalogue)) {
      const ancien = [premiere.redaction, premiere.coordination].includes(
        collegue.id,
      );
      expect(collegue.rangCatalogue).toBe(ancien ? 2 : 1);
    }
    expect(accueil.retenues).toHaveLength(2);
    expect(accueil.retenues.map((c) => c.agentId)).toContain(
      premiere.redaction,
    );
    expect(accueil.propositions).toHaveLength(1);
    expect(accueil.propositions[0]?.title).toBe("Résumer un texte joint");
    expect(accueil.propositions[0]?.agentId).not.toBe(premiere.redaction);
    expect(await accordesDuCatalogue()).toBe(avant);
  });

  test("le redémarrage laisse le collègue installé tel quel ; un collègue du paquet au même rôle démarre à côté", async () => {
    const tenantId = randomUUID();
    tenantIds.push(tenantId);
    const homonyme = `redaction-${suite}`;
    paquetIds.push(homonyme);
    const paquet: LoadedTenantPackage = {
      tenantId,
      formerTenantIds: [],
      productName: "Escouade",
      stylesheet: null,
      agents: [
        {
          id: homonyme,
          name: `Rédaction d'essai ${suite}`,
          title: "Rédaction de l'essai",
          roleDescription: "Rédige, depuis le paquet.",
          type: "built_in",
          configuration: { systemPrompt: "Tu rédiges, depuis le paquet." },
          skills: [],
        },
      ],
      omittedAgentIds: [],
      channels: [],
      model: {
        provider: "openai",
        credentialSecretRef: "openai-key",
        defaultModel: "gpt-5.6-terra",
      },
      knowledgeSources: [],
      skills: [],
      themeCss: "",
      sourcePath: `/test/${randomUUID()}`,
      checksum: randomUUID(),
    };
    const avant = await database
      .select()
      .from(pluginGrants)
      .where(eq(pluginGrants.agentId, premiere.redaction));
    await synchronizeTenantPackage(database, paquet);

    const [installe] = await database
      .select({ name: agents.name, configuration: agents.configuration })
      .from(agents)
      .where(eq(agents.id, premiere.redaction));
    expect(installe).toEqual({
      name: `Rédaction d'essai ${suite}`,
      configuration: { systemPrompt: "Tu rédiges pour l'essai." },
    });
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(eq(pluginGrants.agentId, premiere.redaction)),
    ).toEqual(avant);
    expect(
      (await installationsDe(FICHE)).map(({ agentId }) => agentId),
    ).toContain(premiere.redaction);
    const [venuDuPaquet] = await database
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, homonyme));
    expect(venuDuPaquet?.id).toBe(homonyme);

    // L'écran le signale à côté de la fiche : un collègue du paquet au même nom.
    const avecPaquet = createCatalogueService({
      database,
      catalogue,
      paquet: paquet.agents,
      reglesDEquipe: { createTeamRules: createTeamRules.bind(store.policy) },
    });
    const fiche = (await avecPaquet.ecran()).fiches.find(
      ({ id }) => id === FICHE,
    );
    expect(
      fiche?.plan.membres.find(({ key }) => key === "redaction")?.proches,
    ).toEqual([{ id: homonyme, name: `Rédaction d'essai ${suite}` }]);
  });

  test("seuls les homonymes visibles comptent dans le rang du catalogue (#1055)", async () => {
    const personne = { id: PERSONNE, role: "user" } as const;
    const app = appFor(["user"]);
    const paquet = `redaction-${suite}`;
    const seconde = (await installationsDe(FICHE)).filter(
      (ligne) => ligne.installId !== premiere.installId,
    );
    const redaction = seconde.find((c) => c.memberKey === "redaction")?.agentId;
    const coordination = seconde.find(
      (c) => c.memberKey === "coordination",
    )?.agentId;
    if (!redaction || !coordination)
      throw Error("Seconde installation absente.");

    type Profil = { id: string; rangCatalogue?: number };
    const ids = [
      paquet,
      premiere.redaction,
      premiere.coordination,
      redaction,
      coordination,
    ];
    function rangs(liste: Profil[]) {
      return Object.fromEntries(
        liste
          .filter((p) => ids.includes(p.id))
          .map((p) => [
            p.id,
            "rangCatalogue" in p ? p.rangCatalogue : "absent",
          ]),
      );
    }
    async function verifier(
      attendus: Record<string, number | "absent">,
      masques = false,
    ) {
      expect(rangs(await profils.list(personne, masques))).toEqual(attendus);
      const reponse = await app.request(
        `/api/agents${masques ? "?hidden=true" : ""}`,
      );
      expect(reponse.status).toBe(200);
      const { agents } = (await reponse.json()) as { agents: Profil[] };
      expect(rangs(agents)).toEqual(attendus);
      // Le numéro public ne donne pas les consignes réservées à l'administration.
      for (const p of agents) expect(p).not.toHaveProperty("catalogue");
    }

    await verifier({
      [paquet]: "absent",
      [redaction]: 1,
      [premiere.redaction]: 2,
      [coordination]: 1,
      [premiere.coordination]: 2,
    });
    await profils.setHidden(personne, redaction, true);
    try {
      await database
        .update(agentProfiles)
        .set({ visibility: "private", ownerUserId: ADMIN.id })
        .where(eq(agentProfiles.agentId, coordination));
      // Reste une rédaction face au paquet et une coordination sans homonyme.
      await verifier({
        [paquet]: "absent",
        [premiere.redaction]: 0,
        [premiere.coordination]: "absent",
      });
      await verifier({ [redaction]: "absent" }, true);
    } finally {
      await profils.setHidden(personne, redaction, false);
      await database
        .update(agentProfiles)
        .set({ visibility: "public", ownerUserId: null })
        .where(eq(agentProfiles.agentId, coordination));
    }
  });
});

describe("la suppression d'un collègue installé", () => {
  test("le retrait n'écrit que dans la transaction qu'on lui donne", async () => {
    await expect(
      database.transaction(async (transaction) => {
        expect(
          await retirerInstallation(transaction, premiere.redaction, ADMIN.id),
        ).toHaveLength(1);
        throw new Error("annulée");
      }),
    ).rejects.toThrow("annulée");
    expect(
      (await installationsDe(FICHE)).map(({ agentId }) => agentId),
    ).toContain(premiere.redaction);
    const encore = await database
      .select({ revokedAt: approvalTeamRules.revokedAt })
      .from(approvalTeamRules)
      .where(eq(approvalTeamRules.botId, premiere.redaction));
    expect(encore).toEqual([{ revokedAt: null }]);
  });

  test("une suppression qui échoue à sa validation laisse l'origine et les règles : le retrait est dans sa transaction", async () => {
    /*
     * Un déclencheur différé fait échouer la validation de la suppression, après le retrait. Fait
     * dans la transaction de la suppression, le retrait est annulé avec elle ; fait à côté, il
     * resterait, sur un collègue qui n'est pas supprimé.
     */
    const faute = `catalogue_97_${suite}`;
    await database.execute(
      sql.raw(
        `CREATE FUNCTION ${faute}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.agent_id = '${premiere.redaction}' AND NEW.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'suppression annulée pour l''essai'; END IF; RETURN NEW; END $$`,
      ),
    );
    await database.execute(
      sql.raw(
        `CREATE CONSTRAINT TRIGGER ${faute} AFTER UPDATE ON agent_profiles DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${faute}()`,
      ),
    );
    try {
      await expect(
        profils.softDelete({ id: ADMIN.id, role: "admin" }, premiere.redaction),
      ).rejects.toThrow();
    } finally {
      await database.execute(
        sql.raw(`DROP TRIGGER ${faute} ON agent_profiles`),
      );
      await database.execute(sql.raw(`DROP FUNCTION ${faute}()`));
    }
    const [profil] = await database
      .select({ deletedAt: agentProfiles.deletedAt })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, premiere.redaction));
    expect(profil).toEqual({ deletedAt: null });
    expect(
      (await installationsDe(FICHE)).map(({ agentId }) => agentId),
    ).toContain(premiere.redaction);
    expect(
      await database
        .select({ revokedAt: approvalTeamRules.revokedAt })
        .from(approvalTeamRules)
        .where(eq(approvalTeamRules.botId, premiere.redaction)),
    ).toEqual([{ revokedAt: null }]);
  });

  test("elle retire son origine et révoque ses règles, avec la suppression, et laisse les autres", async () => {
    await profils.softDelete(
      { id: ADMIN.id, role: "admin" },
      premiere.redaction,
    );
    const origines = await installationsDe(FICHE);
    expect(origines.map(({ agentId }) => agentId)).not.toContain(
      premiere.redaction,
    );
    expect(origines.map(({ agentId }) => agentId)).toContain(
      premiere.coordination,
    );
    const regles = await database
      .select({
        id: approvalTeamRules.id,
        botId: approvalTeamRules.botId,
        revokedAt: approvalTeamRules.revokedAt,
      })
      .from(approvalTeamRules)
      .where(
        inArray(approvalTeamRules.botId, [
          premiere.redaction,
          premiere.coordination,
        ]),
      );
    expect(
      regles.find(({ botId }) => botId === premiere.redaction)?.revokedAt,
    ).not.toBeNull();
    expect(
      regles.find(({ botId }) => botId === premiere.coordination)?.revokedAt,
    ).toBeNull();
    const revocations = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "approval.rule_changed"),
          eq(auditEvents.actorUserId, ADMIN.id),
          sql`${auditEvents.payload}->>'change' = 'revoked'`,
        ),
      );
    expect(revocations).toHaveLength(1);
    expect(revocations[0]?.payload).toMatchObject({
      bot: premiere.redaction,
      via: "catalogue",
      entry: FICHE,
      revoked: regles
        .filter(({ botId }) => botId === premiere.redaction)
        .map(({ id }) => id),
    });
    // L'écran ne le liste plus parmi les collègues installés.
    expect(
      (await service.ecran()).installations.map(({ agentId }) => agentId),
    ).not.toContain(premiere.redaction);
    // Supprimer un collègue qui ne vient pas du catalogue ne touche à aucune règle.
    expect(
      await database.transaction((transaction) =>
        retirerInstallation(transaction, `agent_${randomUUID()}`, ADMIN.id),
      ),
    ).toEqual([]);
  });
});

describe("l'édition personnelle", () => {
  test("refuse l'installation : ses règles n'y vaudraient rien", async () => {
    const { setEdition, currentEdition } = await import("../src/edition");
    const avant = currentEdition();
    setEdition("personal");
    try {
      const { version, droits } = await plan();
      await expect(
        service.installer(FICHE, ADMIN, { version, droits }),
      ).rejects.toMatchObject({
        code: "catalogue.team_edition_only",
      } satisfies Partial<CatalogueRefus>);
    } finally {
      setEdition(avant);
    }
  });
});
