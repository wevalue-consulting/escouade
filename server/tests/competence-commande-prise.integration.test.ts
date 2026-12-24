// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { auditEvents, skills, users } from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#1909) : créer une compétence sous une commande déjà prise ne remplace jamais celle qui la
 * porte. Les vraies routes et le vrai magasin, contre Postgres.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: { readSecret: async () => null } as never,
  encryptionKey: "x".repeat(44),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

const suite = randomUUID().slice(0, 8);
const personne = `commande-personne-${suite}`;
const autre = `commande-autre-${suite}`;
const admin = `commande-admin-${suite}`;
const commande = `compte-rendu-${suite}`;

const envoyer = (
  id: string,
  role: "admin" | "user",
  body: Record<string, unknown>,
) =>
  createPluginRoutes(
    store,
    async (context, next) => {
      context.set("actor", {
        id,
        email: `${id}@example.test`,
        name: id,
        role,
      } as never);
      await next();
    },
    async () => true,
  ).request("/skills", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug: commande,
      title: "Compte rendu",
      summary: "",
      tools: [],
      ...body,
    }),
  });

const gardee = async () => {
  const lignes = await database
    .select({
      instructions: skills.instructions,
      ownerUserId: skills.ownerUserId,
    })
    .from(skills)
    .where(eq(skills.slug, commande));
  return lignes;
};

beforeAll(async () => {
  await database.insert(users).values(
    [personne, autre, admin].map((id) => ({
      id,
      email: `${id}@example.test`,
      name: id,
    })),
  );
});

beforeEach(async () => {
  await database.delete(skills).where(eq(skills.slug, commande));
  const creee = await envoyer(personne, "user", {
    instructions: "Le texte de la personne.",
    create: true,
  });
  expect(creee.status).toBe(200);
});

afterAll(async () => {
  await database.delete(skills).where(eq(skills.slug, commande));
  await database
    .delete(users)
    .where(inArray(users.id, [personne, autre, admin]));
  await database.$client.close();
});

const enregistrees = async () =>
  (
    await database
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, commande),
          sql`${auditEvents.payload}->>'change' = 'skill_installed'`,
        ),
      )
  ).length;

test("un administrateur, la même personne ou une autre : la création est refusée de la même façon, et rien ne change", async () => {
  const avant = await enregistrees();
  for (const [id, role, body] of [
    [admin, "admin", { global: true }],
    [admin, "admin", {}],
    [personne, "user", {}],
    [autre, "user", {}],
  ] as const) {
    const reponse = await envoyer(id, role, {
      ...body,
      instructions: "Un autre texte.",
      create: true,
    });
    expect({ id, status: reponse.status }).toEqual({ id, status: 409 });
    const refus = await reponse.text();
    expect(JSON.parse(refus)).toMatchObject({ code: "skill.command_taken" });
    // Ni à qui elle est, ni ce qu'elle dit.
    expect(refus).not.toContain(personne);
    expect(refus).not.toContain("Le texte de la personne.");
  }
  expect(await gardee()).toEqual([
    { instructions: "Le texte de la personne.", ownerUserId: personne },
  ]);
  // Un refus n'est pas un enregistrement : le registre n'en dit rien.
  expect(await enregistrees()).toBe(avant);
});

test("deux créations de la même commande au même instant : une seule passe, entière", async () => {
  await database.delete(skills).where(eq(skills.slug, commande));
  const reponses = await Promise.all(
    [personne, autre].map((id) =>
      envoyer(id, "user", { instructions: `Le texte de ${id}.`, create: true }),
    ),
  );
  expect(reponses.map(({ status }) => status).sort()).toEqual([200, 409]);
  const gagnante = reponses[0]?.status === 200 ? personne : autre;
  expect(await gardee()).toEqual([
    { instructions: `Le texte de ${gagnante}.`, ownerUserId: gagnante },
  ]);
});

test("sans `create`, enregistrer modifie toujours la compétence, et garde sa propriétaire", async () => {
  const reponse = await envoyer(personne, "user", {
    instructions: "Corrigé par la personne.",
  });
  expect(reponse.status).toBe(200);
  expect(await gardee()).toEqual([
    { instructions: "Corrigé par la personne.", ownerUserId: personne },
  ]);
  // La compétence d'une autre personne reste hors de portée.
  expect((await envoyer(autre, "user", { instructions: "Pris." })).status).toBe(
    403,
  );
});

test("`create` qui n'est pas un booléen est refusé avant toute écriture", async () => {
  const reponse = await envoyer(personne, "user", {
    instructions: "Un autre texte.",
    create: "oui",
  });
  expect(reponse.status).toBe(400);
  expect((await gardee())[0]?.instructions).toBe("Le texte de la personne.");
});
