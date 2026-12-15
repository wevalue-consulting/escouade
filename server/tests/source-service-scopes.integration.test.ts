// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomInt, randomUUID } from "node:crypto";
import {
  personError,
  personMessageText,
} from "@openbot/shared/person-messages";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { withSourceThread } from "../src/agents/source-thread";
import { createAuditStore } from "../src/audit";
import { createRequireUser } from "../src/auth/guards";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  mcpServers,
  mcpTools,
  pluginGrants,
  skills,
  skillTools,
  sourceServiceScopes,
} from "../src/db/schema";
import { createMemoryIngestion } from "../src/memory/ingestion";
import { createMemoryRoutes } from "../src/memory/routes";
import { createMemoryStore } from "../src/memory/store";
import { collectionIdOf } from "../src/plugins/albert-collections";
import { SourceServiceScopeError } from "../src/plugins/plugin-store/source-scopes";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const services = ["Finances", "Ressources humaines"];
const identifiant = `source-service-${randomUUID()}`;
const debut = randomInt(100_000_000, 900_000_000);
const collections = [
  `search_collection_${debut}`,
  `search_collection_${debut + 1}`,
];
const collegue = `catalogue-albert-${randomUUID()}`;
const fiches = [
  {
    titre: "Archives bleues",
    description: "Budget des ponts fictifs",
    scope: { kind: "service" as const, name: "Finances" },
  },
  {
    titre: "Archives vertes",
    description: "Accueil des stagiaires fictifs",
    scope: { kind: "service" as const, name: "Ressources humaines" },
  },
  {
    titre: "Archives jaunes",
    description: "Plan du jardin fictif",
    scope: { kind: "common" as const },
  },
  {
    titre: "Archives rouges",
    description: "Dossier fictif en attente",
    scope: null,
  },
].map((fiche, i) => ({
  ...fiche,
  outil: `search_collection_${debut + i + 2}`,
}));
// Noms disjoints : chaque liste doit être filtrée, même pour une référence absente des autres.
const paire = (rang: number) => ({
  rh: `search_collection_${debut + rang}`,
  finances: `search_collection_${debut + rang + 1}`,
});
const retires = paire(10);
const declares = paire(12);
const ecartes = paire(14);
const annexes = [retires, declares, ecartes];
// Deux collections nommées comme le listage d'Albert les décrit (#687).
const nommees = [
  { outil: `search_collection_${debut + 16}`, titre: "Registres gris" },
  { outil: `search_collection_${debut + 17}`, titre: "Registres mauves" },
].map((fiche) => ({
  ...fiche,
  description: `Search the documents of the Albert collection "${fiche.titre}" (collection ${collectionIdOf(fiche.outil)}), described as: Classement fictif. Returns the passages that best answer a question, each with the name of the document it comes from: cite that document name in your answer. Reads only.`,
}));
const competence = `competence-catalogue-${randomUUID()}`;
const outilsDuTest = [
  ...collections,
  ...fiches.map((fiche) => fiche.outil),
  ...annexes.flatMap(({ rh, finances }) => [rh, finances]),
  ...nommees.map((fiche) => fiche.outil),
];
const reglages: Parameters<typeof createPluginStore>[0] = {
  database,
  declaredSourceServices: services,
  sourceGroupOfThread: async (thread, actor) =>
    thread === "fil-groupe-fictif" && actor === "double"
      ? { service: "Finances", readOnly: false }
      : null,
  sourceServicesOf: async (id) =>
    id === "double"
      ? services
      : id === "admin"
        ? ["Finances"]
        : id === "user"
          ? ["Ressources humaines"]
          : [],
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  brokerProvider: "composio",
  encryptionKey: "x".repeat(44),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
};
const store = createPluginStore(reglages);
function application(role: "admin" | "user") {
  const requireUser = createRequireUser(
    {
      handler: () => new Response(),
      api: {
        getSession: async () => ({
          user: { id: role, email: `${role}@example.invalid` },
        }),
      },
    },
    { rolesForUser: async () => [role] },
  );
  const memoire = createMemoryStore(database);
  const ingestion = createMemoryIngestion({
    store: memoire,
    plugins: store,
    canUseBot: async (_, id) => id === collegue,
  });
  return new Hono()
    .route(
      "/api/plugins",
      createPluginRoutes(store, requireUser, async (_, id) => id === collegue),
    )
    .route("/api/memory", createMemoryRoutes(memoire, ingestion, requireUser));
}
function requete(id: string, role: "admin" | "user", body?: unknown) {
  return application(role).request(
    `/api/plugins/servers/${id}/source-services`,
    {
      method: body === undefined ? "GET" : "PUT",
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    },
  );
}
let albertCree = false;
beforeAll(async () => {
  await database.insert(mcpServers).values({
    id: identifiant,
    title: "Source fictive",
    vendor: "Exemple",
    provenance: "custom",
    url: "https://source.example.invalid",
  });
  const inserted = await database
    .insert(mcpServers)
    .values({
      id: "albert",
      title: "Collections Albert",
      vendor: "Albert (DINUM)",
      url: "builtin://albert/",
    })
    .onConflictDoNothing()
    .returning({ id: mcpServers.id });
  albertCree = inserted.length > 0;
  await database
    .insert(mcpTools)
    .values(collections.map((name) => ({ serverId: "albert", name })));
  await database.insert(mcpTools).values(
    nommees.map(({ outil, description }) => ({
      serverId: "albert",
      name: outil,
      vendorName: outil,
      description,
      effect: "read" as const,
    })),
  );
  await database.insert(agents).values({
    id: collegue,
    name: "Collègue de test",
    type: "built_in",
    configuration: {},
  });
  await database.insert(mcpTools).values(
    fiches.map(({ outil, titre, description }) => ({
      serverId: "albert",
      name: outil,
      vendorName: outil,
      description: `${titre}. ${description}.`,
      effect: "read" as const,
    })),
  );
  await database.insert(pluginGrants).values(
    fiches.map(({ outil }) => ({
      kind: "mcp",
      ref: `albert/${outil}`,
      agentId: collegue,
    })),
  );
  for (const { outil, scope } of fiches)
    if (scope) await store.setSourceServiceScope("albert", outil, scope);
  // Les accords et le classement survivent à la disparition d'un outil du catalogue Albert.
  for (const { rh, finances } of annexes) {
    await database
      .insert(mcpTools)
      .values([rh, finances].map((name) => ({ serverId: "albert", name })));
    await store.setSourceServiceScope("albert", rh, {
      kind: "service",
      name: "Ressources humaines",
    });
    await store.setSourceServiceScope("albert", finances, {
      kind: "service",
      name: "Finances",
    });
    await database
      .delete(mcpTools)
      .where(
        and(
          eq(mcpTools.serverId, "albert"),
          inArray(mcpTools.name, [rh, finances]),
        ),
      );
  }
  await database.insert(skills).values({
    id: competence,
    slug: competence,
    title: "Compétence fictive",
    summary: "Classer les archives.",
    instructions: "Consulter les archives.",
  });
  await database.insert(skillTools).values(
    [declares.rh, declares.finances].map((name) => ({
      skillId: competence,
      ref: `albert/${name}`,
    })),
  );
  await database.insert(pluginGrants).values([
    ...[retires.rh, retires.finances].map((name) => ({
      kind: "mcp",
      ref: `albert/${name}`,
      agentId: collegue,
    })),
    { kind: "skill", ref: competence, agentId: collegue },
  ]);
});
afterAll(async () => {
  try {
    await database.delete(agents).where(eq(agents.id, collegue));
    await database.delete(skills).where(eq(skills.id, competence));
    await database
      .delete(sourceServiceScopes)
      .where(
        and(
          eq(sourceServiceScopes.serverId, "albert"),
          inArray(sourceServiceScopes.toolName, outilsDuTest),
        ),
      );
    await database
      .delete(mcpTools)
      .where(
        and(
          eq(mcpTools.serverId, "albert"),
          inArray(mcpTools.name, outilsDuTest),
        ),
      );
    await database
      .delete(mcpServers)
      .where(
        inArray(
          mcpServers.id,
          albertCree ? [identifiant, "albert"] : [identifiant],
        ),
      );
  } finally {
    await database.$client.close();
  }
});

test("l'administrateur classe une application dans un service déclaré, commune ou sans périmètre", async () => {
  const etat = (scope: unknown) => ({
    services,
    sources: [{ toolName: null, title: null, scope }],
  });
  const finances = { kind: "service", name: "Finances" } as const;
  const commun = { kind: "common" } as const;
  expect(await (await requete(identifiant, "admin")).json()).toEqual(
    etat(null),
  );
  for (const scope of [finances, commun, null]) {
    const reponse = await requete(identifiant, "admin", {
      toolName: null,
      scope,
    });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual(etat(scope));
    expect(await store.getSourceServiceScope(identifiant, null)).toEqual(scope);
  }
  await store.setSourceServiceScope(identifiant, null, finances);
  for (const body of [
    { toolName: null, scope: { kind: "service", name: "Service inconnu" } },
    { toolName: null, scope: { kind: "common", name: "Finances" } },
    { toolName: "outil", scope: commun },
    { toolName: null },
  ]) {
    expect((await requete(identifiant, "admin", body)).status).toBe(400);
  }
  expect((await requete(identifiant, "user")).status).toBe(403);
  expect(
    (await requete(identifiant, "user", { toolName: null, scope: null }))
      .status,
  ).toBe(403);
  expect(await store.getSourceServiceScope(identifiant, null)).toEqual(
    finances,
  );
});

test("une collection garde son périmètre après redécouverte, indépendamment des autres collections", async () => {
  const [une, deux] = collections;
  if (!une || !deux) throw new Error("Deux collections sont requises.");
  const scope = { kind: "service", name: "Finances" } as const;
  const reponse = await requete("albert", "admin", { toolName: une, scope });
  expect(reponse.status).toBe(200);
  const classement = await reponse.json();
  expect(classement.sources).toContainEqual({
    toolName: une,
    title: null,
    scope,
  });
  expect(classement.sources).toContainEqual({
    toolName: deux,
    title: null,
    scope: null,
  });
  expect(
    (
      await requete("albert", "admin", {
        toolName: null,
        scope: { kind: "common" },
      })
    ).status,
  ).toBe(400);
  expect(await store.getSourceServiceScope("albert", null)).toBeNull();
  await database
    .delete(mcpTools)
    .where(and(eq(mcpTools.serverId, "albert"), eq(mcpTools.name, une)));
  expect(
    (await requete("albert", "admin", { toolName: une, scope: null })).status,
  ).toBe(400);
  await database.insert(mcpTools).values({ serverId: "albert", name: une });
  const apres = await (await requete("albert", "admin")).json();
  expect(await store.getSourceServiceScope("albert", une)).toEqual(scope);
  expect(apres.sources).toContainEqual({ toolName: une, title: null, scope });
  expect(apres.sources).toContainEqual({
    toolName: deux,
    title: null,
    scope: null,
  });
});

test("l'écran des droits nomme chaque collection et garde le service retiré, dont la lecture reste refusée (#687)", async () => {
  const [gris, mauve] = nommees;
  if (!gris || !mauve)
    throw new Error("Deux collections nommées sont requises.");
  const finances = { kind: "service", name: "Finances" } as const;
  const classee = await requete("albert", "admin", {
    toolName: gris.outil,
    scope: finances,
  });
  expect(classee.status).toBe(200);
  const sources = (await classee.json()).sources;
  expect(sources).toContainEqual({
    toolName: gris.outil,
    title: "Registres gris",
    scope: finances,
  });
  expect(sources).toContainEqual({
    toolName: mauve.outil,
    title: "Registres mauves",
    scope: null,
  });

  // Finances quitte OPENBOT_SERVICES. L'annuaire compte encore la personne dans ce service.
  const apres = createPluginStore({
    ...reglages,
    declaredSourceServices: ["Ressources humaines"],
  });
  const lecture = {
    serverId: "albert",
    toolName: gris.outil,
    actorId: "double",
  };
  expect((await store.decideSourceService(lecture)).allowed).toBe(true);
  const liste = await apres.listSourceServiceScopes("albert");
  expect(liste.services).toEqual(["Ressources humaines"]);
  expect(liste.sources).toContainEqual({
    toolName: gris.outil,
    title: "Registres gris",
    scope: finances,
  });
  expect(liste.sources).toContainEqual({
    toolName: mauve.outil,
    title: "Registres mauves",
    scope: null,
  });
  expect((await apres.decideSourceService(lecture)).allowed).toBe(false);
  expect(
    (await apres.decideSourceService({ ...lecture, toolName: mauve.outil }))
      .allowed,
  ).toBe(false);
  // L'ancien classement ne se réenregistre pas : un service actuel ou une source commune.
  await expect(
    apres.setSourceServiceScope("albert", gris.outil, finances),
  ).rejects.toThrow(SourceServiceScopeError);
  expect((await apres.decideSourceService(lecture)).allowed).toBe(false);
  await apres.setSourceServiceScope("albert", gris.outil, { kind: "common" });
  expect((await apres.decideSourceService(lecture)).allowed).toBe(true);
  expect(
    (await apres.listSourceServiceScopes("albert")).sources,
  ).toContainEqual({
    toolName: gris.outil,
    title: "Registres gris",
    scope: { kind: "common" },
  });
});

/** Le titre et la description figurent dans la présentation de l'outil au modèle. */
async function verifierCatalogue(
  role: "admin" | "user",
  path: string,
  attendues: string[],
) {
  const reponse = await application(role).request(path);
  expect(reponse.status).toBe(200);
  type Outil = { ref: string; description: string };
  const corps: { servers?: { id: string; tools: Outil[] }[]; tools?: Outil[] } =
    await reponse.json();
  const outils =
    path === "/api/plugins"
      ? corps.servers?.find((serveur) => serveur.id === "albert")?.tools
      : corps.tools;
  if (!outils) throw new Error("Liste d'outils absente de la réponse.");
  const reponseComplete = JSON.stringify(corps);
  for (const fiche of fiches) {
    const outil = outils.find((outil) => outil.ref === `albert/${fiche.outil}`);
    if (attendues.includes(fiche.titre)) {
      expect(outil?.description).toContain(fiche.titre);
      expect(outil?.description).toContain(fiche.description);
    } else {
      for (const mention of [fiche.outil, fiche.titre, fiche.description])
        expect(reponseComplete.includes(mention)).toBe(false);
    }
  }
}

test("le catalogue des applications montre au membre ses collections et les communes", async () => {
  await verifierCatalogue("user", "/api/plugins", [
    "Archives vertes",
    "Archives jaunes",
  ]);
});

test("l'administrateur classe toutes les collections et son collègue IA reçoit seulement celles de son service ou communes", async () => {
  await verifierCatalogue(
    "admin",
    "/api/plugins",
    fiches.map((fiche) => fiche.titre),
  );
  await verifierCatalogue("admin", `/api/plugins/for/${collegue}`, [
    "Archives bleues",
    "Archives jaunes",
  ]);
});

test("les choix de sources de mémoire comprennent la collection du membre et la collection commune", async () => {
  await verifierCatalogue("user", `/api/memory/sources/available/${collegue}`, [
    "Archives vertes",
    "Archives jaunes",
  ]);
});

test("le membre voit ses références Albert dans les retraits, les outils écartés et les déclarations de compétence", async () => {
  const [ancien] = await database
    .select({ skipped: mcpServers.skippedTools })
    .from(mcpServers)
    .where(eq(mcpServers.id, "albert"));
  if (!ancien) throw new Error("Catalogue Albert absent.");
  await database
    .update(mcpServers)
    .set({
      skippedTools: [...(ancien.skipped ?? []), ecartes.rh, ecartes.finances],
    })
    .where(eq(mcpServers.id, "albert"));
  try {
    const app = application("user");
    const global = await app.request("/api/plugins");
    expect(global.status).toBe(200);
    type Competence = { slug: string; tools: string[] };
    const catalogue: {
      servers: {
        id: string;
        withdrawn: { ref: string }[];
        skippedTools: string[];
      }[];
      skills: Competence[];
    } = await global.json();
    const albert = catalogue.servers.find((s) => s.id === "albert");
    expect(albert?.withdrawn.map((outil) => outil.ref)).toContain(
      `albert/${retires.rh}`,
    );
    expect(albert?.skippedTools).toContain(ecartes.rh);
    expect(catalogue.skills.find((c) => c.slug === competence)?.tools).toEqual([
      `albert/${declares.rh}`,
    ]);
    for (const { finances } of annexes)
      expect(JSON.stringify(catalogue).includes(finances)).toBe(false);

    const offre = await app.request(`/api/plugins/for/${collegue}`);
    expect(offre.status).toBe(200);
    const pourCollegue: { skills: Competence[] } = await offre.json();
    expect(
      pourCollegue.skills.find((c) => c.slug === competence)?.tools,
    ).toEqual([`albert/${declares.rh}`]);
    expect(JSON.stringify(pourCollegue).includes(declares.finances)).toBe(
      false,
    );
  } finally {
    await database
      .update(mcpServers)
      .set({ skippedTools: ancien.skipped })
      .where(eq(mcpServers.id, "albert"));
  }
});

test("une panne de la liste des collections est dite au membre sans le diagnostic, que l'administrateur garde (#692)", async () => {
  const bleue = fiches[0];
  if (!bleue) throw new Error("Fiche Finances absente.");
  // Un diagnostic synthétique qui reprend le nom et la description d'une collection des Finances,
  // hors du service du membre.
  const diagnostic = `This app answered with an action whose schema could not be stored as it arrived, so the actions already recorded for it were kept rather than replaced. Search the documents of the Albert collection "${bleue.titre}", described as: ${bleue.description}.`;
  const indisponible = personError("albert.inventory_unavailable");
  type Serveur = {
    id: string;
    lastError: string | null;
    lastErrorCode?: string;
  };
  /** L'application Albert d'une liste ; son absence fait échouer l'essai. */
  const albertDans = <S extends { id: string }>(serveurs: S[]): S => {
    const albert = serveurs.find((serveur) => serveur.id === "albert");
    if (!albert) throw new Error("Application Albert absente de la liste.");
    return albert;
  };
  /** Un code absent : la clé manque, pas seulement sa valeur. */
  const sansCode = (serveur: object) =>
    expect(Object.hasOwn(serveur, "lastErrorCode")).toBe(false);
  const lire = async (role: "admin" | "user") => {
    const reponse = await application(role).request("/api/plugins");
    expect(reponse.status).toBe(200);
    const corps: { servers: Serveur[] } = await reponse.json();
    return {
      complet: JSON.stringify(corps),
      albert: albertDans(corps.servers),
    };
  };
  const ecrire = (lastError: string | null) =>
    database
      .update(mcpServers)
      .set({ lastError })
      .where(eq(mcpServers.id, "albert"));
  const [ancien] = await database
    .select({ lastError: mcpServers.lastError })
    .from(mcpServers)
    .where(eq(mcpServers.id, "albert"));
  if (!ancien) throw new Error("Catalogue Albert absent.");
  try {
    // Une liste lue sans panne ne porte aucun code : la panne se distingue d'une liste vide.
    await ecrire(null);
    const sain = await lire("user");
    expect(sain.albert.lastError).toBeNull();
    sansCode(sain.albert);

    await ecrire(diagnostic);
    const membre = await lire("user");
    expect(membre.albert.lastErrorCode).toBe("albert.inventory_unavailable");
    expect(membre.albert.lastError).toBe(indisponible.error);
    for (const mention of [
      bleue.titre,
      bleue.description,
      bleue.outil,
      "schema could not be stored",
    ])
      expect(membre.complet.includes(mention)).toBe(false);
    // Le texte que l'interface montre au membre, en français : la panne, et quand réessayer.
    expect(personMessageText("albert.inventory_unavailable", {}, "fr")).toBe(
      "La liste des collections Albert n'a pas pu être lue. Prévenez l'administrateur, puis réessayez quand il l'aura actualisée.",
    );

    const administrateur = await lire("admin");
    expect(administrateur.albert.lastError).toBe(diagnostic);
    sansCode(administrateur.albert);

    // Sur une instance sans services déclarés, le membre ne lit pas non plus le diagnostic.
    const sansServices = createPluginStore({
      database,
      auditStore: createAuditStore(database),
      credentials: createCredentialStore(database),
      brokerProvider: "composio",
      encryptionKey: "x".repeat(44),
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    });
    const seul = albertDans(await sansServices.listServers("user"));
    expect(seul.lastErrorCode).toBe("albert.inventory_unavailable");
    expect(seul.lastError).toBe(indisponible.error);
    const pourAdministrateur = albertDans(await sansServices.listServers());
    expect(pourAdministrateur.lastError).toBe(diagnostic);
    sansCode(pourAdministrateur);
  } finally {
    await ecrire(ancien.lastError);
  }
});

test("le groupe présente les applications de son service, communes et personnelles par ses trois catalogues", async () => {
  const keys = ["finances", "rh", "commune", "personnelle"].map((key) => ({
    key,
    id: `${identifiant}-${key}`,
  }));
  const ids = keys.map((app) => app.id);
  const archives = "archiver";
  try {
    await database.insert(mcpServers).values(
      keys.map(({ key, id }) => ({
        id,
        title: key,
        vendor: "Exemple",
        provenance: "custom",
        url: `https://${key}.example.invalid`,
        ...(key === "personnelle" ? { entraScope: "scope-fictif" } : {}),
      })),
    );
    await database
      .insert(mcpTools)
      .values(ids.map((serverId) => ({ serverId, name: archives })));
    await database.insert(pluginGrants).values(
      ids.map((id) => ({
        kind: "mcp",
        ref: `${id}/${archives}`,
        agentId: collegue,
      })),
    );
    for (const { key, id } of keys) {
      if (key === "personnelle") continue;
      await store.setSourceServiceScope(
        id,
        null,
        key === "commune"
          ? { kind: "common" }
          : {
              kind: "service",
              name: key === "finances" ? "Finances" : "Ressources humaines",
            },
      );
    }
    const input = {
      userId: "double",
      agentId: collegue,
      composioConfigured: false,
    };
    const verifier = async (expected: string[]) => {
      const listed = (await store.listServers(input.userId)).map((s) => s.id);
      const apps = (await store.appAccessForBot(input)).map((app) => app.key);
      for (const { key, id } of keys) {
        expect(listed.includes(id)).toBe(expected.includes(key));
        expect(apps.includes(id)).toBe(expected.includes(key));
        expect(Boolean(await store.inspectApp({ ...input, app: id }))).toBe(
          expected.includes(key),
        );
      }
    };
    await verifier(keys.map((app) => app.key));
    await withSourceThread("fil-groupe-fictif", () =>
      verifier(["finances", "commune", "personnelle"]),
    );
  } finally {
    await database.delete(pluginGrants).where(
      and(
        eq(pluginGrants.agentId, collegue),
        inArray(
          pluginGrants.ref,
          ids.map((id) => `${id}/${archives}`),
        ),
      ),
    );
    await database.delete(mcpServers).where(inArray(mcpServers.id, ids));
  }
});
