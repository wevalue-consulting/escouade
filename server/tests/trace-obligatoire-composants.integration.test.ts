// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, sixième lot) : les composants d'interface et ceux du Banc d'essai suivent la
 * règle de #549 (`server/src/trace-obligatoire.ts`).
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne
 * dont l'auteur est la personne `PANNE` (par son identifiant, ou par son adresse dans
 * `payload.actor`, seule à nommer l'auteur d'une ligne du Banc d'essai), et la seule ligne
 * `component.function_called` de la personne `PARTIELLE` : les autres suites, et les autres
 * personnes, écrivent comme avant. Il vérifie aussi, pour la personne `TEMOIN`, que la ligne d'un
 * changement voit le changement qu'elle nomme : elle s'écrit après lui. Qu'elle soit sur la même
 * transaction, c'est le refus de `PANNE` qui le prouve : il défait le changement. Il est retiré à
 * la fin.
 *
 * Tout passe par `createApp`, avec les vrais magasins : une route qui ne serait plus montée ferait
 * échouer ce fichier (leçon du quatrième lot).
 *
 * - **Changements** (accorder un composant à un collègue IA, lui donner une fonction de données, le
 *   publier, enregistrer son brouillon, l'arrivée d'un composant par le catalogue, la description
 *   qui suit la version, les fonctions que l'édition personnelle donne, enregistrer et publier un
 *   composant du Banc d'essai) : 503 `audit.write_failed`, et rien n'a changé dans la base.
 * - **Gestes d'arrêt** (retirer un composant à un collègue IA, lui retirer une fonction, dépublier,
 *   supprimer un composant du Banc d'essai) : faits, la réponse compte la ligne manquée
 *   (`notRecorded`), et le journal du serveur la garde sans la requête.
 * - **Emplois** (choix du pilotage) : un refus reste un refus ; une lecture qui a échoué reste un
 *   502 ; une lecture réussie ne rend pas ses données sans sa ligne (503), et un refus du registre
 *   ne s'inscrit pas comme une lecture échouée.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { createApp } from "../src/app";
import { auditSink, createAuditStore } from "../src/audit";
import { createHeadlessComponentTools } from "../src/components/headless";
import { createSandboxedStore } from "../src/components/sandboxed";
import {
  type ComponentStore,
  createComponentStore,
} from "../src/components/store";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  componentExclusions,
  componentFunctions,
  components,
  sandboxedComponents,
} from "../src/db/schema";
import { setEdition } from "../src/edition";
import { inscriptions, TraceRefuseeError } from "../src/trace-obligatoire";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const componentStore = createComponentStore(database);
const sandboxedStore = createSandboxedStore(database, auditStore);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** La personne dont le registre refuse toute ligne. */
const PANNE = `test909f-panne-${suffixe}`;
/** La personne dont le registre ne refuse que la ligne d'une lecture réussie. */
const PARTIELLE = `test909f-partielle-${suffixe}`;
/** La personne dont les lignes doivent voir le changement qu'elles nomment. */
const TEMOIN = `test909f-temoin-${suffixe}`;
const PERSONNES = [PANNE, PARTIELLE, TEMOIN];
const FONCTION = `test909f_registre_${suffixe}`;
const BOT = `test909f-bot-${suffixe}`;
/** Le brouillon que le témoin enregistre : la ligne doit le voir écrit. */
const BROUILLON = `Brouillon du témoin ${suffixe}`;
/** Un composant de la version, que la description suivie et l'édition personnelle touchent. */
const RAPPORT = "showActivityReport";
const CODE = "audit.write_failed";

const courriel = (id: string) => `${id}@example.invalid`;
const noms = new Set<string>();
/** Un composant à ce fichier : `custom_` pour ceux du Banc d'essai, comme `sandboxedNameFor`. */
const nom = (etiquette: string) => {
  const name = `test909f_${etiquette}_${suffixe}`;
  noms.add(name);
  return name;
};

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  await database
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "remote_ag_ui", configuration: {} })
    .onConflictDoNothing();
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' or new.payload->>'actor' = '${courriel(PANNE)}' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${PARTIELLE}'
           and new.event_type = 'component.function_called' then
          raise exception 'registre en panne pour les lectures (test #909)';
        end if;
        if (new.actor_user_id = '${TEMOIN}' or new.payload->>'actor' = '${courriel(TEMOIN)}')
           and not (case new.event_type
             when 'component.granted' then not exists (
               select 1 from public.component_exclusions
               where component_name = new.target_id and agent_id = new.payload->>'bot')
             when 'component.function_granted' then coalesce((
               select bool_and(exists (
                 select 1 from public.component_functions
                 where component_name = new.target_id and function_name = f))
               from jsonb_array_elements_text(coalesce(
                 new.payload->'functions', jsonb_build_array(new.payload->>'function'))) as f),
               false)
             when 'component.published' then exists (
                 select 1 from public.components where name = new.target_id and published)
               and (new.payload->>'kind' is distinct from 'sandboxed' or exists (
                 select 1 from public.sandboxed_components
                 where name = new.target_id and published))
             when 'component.draft_saved' then exists (
                 select 1 from public.components
                 where name = new.target_id and draft_description = '${BROUILLON}')
               and (new.payload->>'kind' is distinct from 'sandboxed' or exists (
                 select 1 from public.sandboxed_components
                 where name = new.target_id and draft_description = '${BROUILLON}'))
             when 'component.description_updated' then exists (
               select 1 from public.components
               where name = new.target_id and published_description = draft_description)
             else true
           end) then
          raise exception 'trace écrite hors de la transaction du changement (test #909)';
        end if;
        return new;
      end $f$;
      create trigger ${FONCTION} before insert on public.audit_events
        for each row execute function public.${FONCTION}();
    `),
  );
});

afterAll(async () => {
  setEdition("team");
  await database.execute(
    sql.raw(`
      drop trigger if exists ${FONCTION} on public.audit_events;
      drop function if exists public.${FONCTION}();
    `),
  );
  const tous = [...noms];
  if (tous.length > 0) {
    await database
      .delete(sandboxedComponents)
      .where(inArray(sandboxedComponents.name, tous));
    await database.delete(components).where(inArray(components.name, tous));
  }
  await database.delete(components).where(eq(components.name, RAPPORT));
  await database.delete(agents).where(eq(agents.id, BOT));
  await removePeople(database, PERSONNES);
  await database.$client.end({ timeout: 5 });
});

/** L'app d'OpenBot, connectée sous `qui` par un faux témoin de session, avec les vrais magasins. */
function appFor(qui: string, magasin: ComponentStore = componentStore) {
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = loadConfig(testEnvironment());
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({
        user: { id: qui, email: courriel(qui), name: qui },
      }),
    },
  } as never;
  args[2] = { rolesForUser: async () => ["admin" as const] };
  args[12] = auditStore;
  args[13] = magasin;
  args[15] = sandboxedStore;
  const app = createApp(...args);
  return async (
    path: string,
    method: string,
    body?: unknown,
  ): Promise<Response> =>
    app.request(`http://escouade.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

/** Ce que le serveur écrit à son journal pendant `geste`. */
async function journal<T>(
  geste: () => Promise<T>,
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

/** Un geste d'arrêt fait registre en panne : la ligne manquée au journal, sans la requête. */
function sansLaRequete(lignes: string) {
  expect(lignes).toContain("component-audit-write-failed");
  expect(lignes.toLowerCase()).not.toContain("insert into");
  expect(lignes).not.toContain(courriel(PANNE));
}

/** Un composant compilé, comme le catalogue l'écrit, publié ou non. */
async function compile(name: string, published = true) {
  await database.insert(components).values({
    name,
    title: "Une carte de test",
    kind: "card",
    draftDescription: "Dessinée par la version.",
    publishedDescription: published ? "Dessinée par la version." : null,
    published,
    publishedAt: published ? new Date() : null,
    updatedBy: "the build",
  });
}

async function composant(name: string) {
  const [ligne] = await database
    .select()
    .from(components)
    .where(eq(components.name, name));
  return ligne;
}

async function source(name: string) {
  const [ligne] = await database
    .select()
    .from(sandboxedComponents)
    .where(eq(sandboxedComponents.name, name));
  return ligne;
}

async function retenu(name: string) {
  const lignes = await database
    .select()
    .from(componentExclusions)
    .where(
      and(
        eq(componentExclusions.componentName, name),
        eq(componentExclusions.agentId, BOT),
      ),
    );
  return lignes.length > 0;
}

async function fonctions(name: string) {
  const lignes = await database
    .select({ functionName: componentFunctions.functionName })
    .from(componentFunctions)
    .where(eq(componentFunctions.componentName, name));
  return lignes.map((ligne) => ligne.functionName).sort();
}

async function lignes(eventType: string, targetId: string, qui: string) {
  return database
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, eventType),
        eq(auditEvents.targetId, targetId),
        or(
          eq(auditEvents.actorUserId, qui),
          sql`${auditEvents.payload}->>'actor' = ${courriel(qui)}`,
        ),
      ),
    );
}

/** Un composant du Banc d'essai, enregistré par la route, en brouillon. */
async function enregistrer(qui: string, slug: string) {
  return appFor(qui)("/api/sandboxed", "POST", {
    slug,
    title: "Une carte du Banc d'essai",
    description: BROUILLON,
    html: "<p>Bonjour</p>",
  });
}

describe("changements : avec leur trace, ou pas du tout", () => {
  test("accorder un composant à un collègue IA, registre en panne : 503, et il reste retenu", async () => {
    const name = nom("accord_panne");
    await compile(name);
    await database
      .insert(componentExclusions)
      .values({ componentName: name, agentId: BOT, withheldBy: "test" });

    await refuse(
      await appFor(PANNE)(`/api/components/${name}/grants`, "POST", {
        agentId: BOT,
      }),
    );
    expect(await retenu(name)).toBeTrue();
  });

  test("accorder un composant, registre en marche : la ligne voit l'accord", async () => {
    const name = nom("accord_temoin");
    await compile(name);
    await database
      .insert(componentExclusions)
      .values({ componentName: name, agentId: BOT, withheldBy: "test" });

    const reponse = await appFor(TEMOIN)(
      `/api/components/${name}/grants`,
      "POST",
      { agentId: BOT },
    );
    expect(reponse.status).toBe(200);
    expect(await retenu(name)).toBeFalse();
    expect(await lignes("component.granted", name, TEMOIN)).toHaveLength(1);
  });

  test("donner une fonction de données, registre en panne : 503, et le composant ne la lit pas", async () => {
    const name = nom("fonction_panne");
    await compile(name);

    await refuse(
      await appFor(PANNE)(`/api/components/${name}/functions`, "POST", {
        function: "botActivity",
      }),
    );
    expect(await fonctions(name)).toEqual([]);
  });

  test("donner une fonction de données, registre en marche : la ligne voit la fonction donnée", async () => {
    const name = nom("fonction_temoin");
    await compile(name);

    const reponse = await appFor(TEMOIN)(
      `/api/components/${name}/functions`,
      "POST",
      { function: "botActivity" },
    );
    expect(reponse.status).toBe(200);
    expect(await fonctions(name)).toEqual(["botActivity"]);
    expect(
      await lignes("component.function_granted", name, TEMOIN),
    ).toHaveLength(1);
  });

  test("publier un composant, registre en panne : 503, et aucun collègue IA ne le reçoit", async () => {
    const name = nom("publier_panne");
    await compile(name, false);

    await refuse(
      await appFor(PANNE)(`/api/components/${name}/publication`, "POST", {
        published: true,
      }),
    );
    expect((await composant(name))?.published).toBeFalse();
  });

  test("publier un composant, registre en marche : la ligne le voit publié", async () => {
    const name = nom("publier_temoin");
    await compile(name, false);

    const reponse = await appFor(TEMOIN)(
      `/api/components/${name}/publication`,
      "POST",
      { published: true },
    );
    expect(reponse.status).toBe(200);
    expect((await composant(name))?.published).toBeTrue();
    expect(await lignes("component.published", name, TEMOIN)).toHaveLength(1);
  });

  test("enregistrer le brouillon d'une description, registre en panne : 503, et le brouillon reste", async () => {
    const name = nom("brouillon_panne");
    await compile(name);

    await refuse(
      await appFor(PANNE)(`/api/components/${name}/draft`, "PUT", {
        description: BROUILLON,
      }),
    );
    expect((await composant(name))?.draftDescription).toBe(
      "Dessinée par la version.",
    );
  });

  test("enregistrer le brouillon, registre en marche : la ligne voit le brouillon écrit", async () => {
    const name = nom("brouillon_temoin");
    await compile(name);

    const reponse = await appFor(TEMOIN)(
      `/api/components/${name}/draft`,
      "PUT",
      { description: BROUILLON },
    );
    expect(reponse.status).toBe(200);
    expect(await lignes("component.draft_saved", name, TEMOIN)).toHaveLength(1);
  });

  test("un composant qui arrive par le catalogue, registre en panne : 503, et il n'est pas publié", async () => {
    const name = nom("arrivee_panne");
    await refuse(
      await appFor(PANNE)("/api/components/catalogue", "PUT", {
        components: [
          {
            name,
            title: "Une arrivée",
            kind: "card",
            description: "Arrivée avec la version.",
          },
        ],
      }),
    );
    expect(await composant(name)).toBeUndefined();
  });

  test("un composant qui arrive par le catalogue, registre en marche : la ligne le voit publié", async () => {
    const name = nom("arrivee_temoin");
    const reponse = await appFor(TEMOIN)("/api/components/catalogue", "PUT", {
      components: [
        {
          name,
          title: "Une arrivée",
          kind: "card",
          description: "Arrivée avec la version.",
        },
      ],
    });
    expect(reponse.status).toBe(200);
    expect((await composant(name))?.published).toBeTrue();
    expect(await lignes("component.published", name, TEMOIN)).toHaveLength(1);
  });

  describe("la description qui suit la version", () => {
    /** Le rapport tel qu'une version plus ancienne l'a écrit, que personne ici n'a touché. */
    async function ancien() {
      await database.delete(components).where(eq(components.name, RAPPORT));
      await database.insert(components).values({
        name: RAPPORT,
        title: "Activity report",
        kind: "card",
        draftDescription: "Une description d'une version plus ancienne.",
        publishedDescription: "Une description d'une version plus ancienne.",
        published: true,
        publishedAt: new Date(),
        updatedBy: "the build",
      });
    }

    test("registre en panne : 503, et la description reste celle d'avant", async () => {
      await ancien();
      await refuse(
        await appFor(PANNE)("/api/components/catalogue", "PUT", {
          components: [],
        }),
      );
      expect((await composant(RAPPORT))?.publishedDescription).toBe(
        "Une description d'une version plus ancienne.",
      );
    });

    test("registre en marche : la ligne voit la description suivie", async () => {
      await ancien();
      const reponse = await appFor(TEMOIN)("/api/components/catalogue", "PUT", {
        components: [],
      });
      expect(reponse.status).toBe(200);
      expect((await composant(RAPPORT))?.publishedDescription).not.toBe(
        "Une description d'une version plus ancienne.",
      );
      expect(
        await lignes("component.description_updated", RAPPORT, TEMOIN),
      ).toHaveLength(1);
    });

    test("dans le magasin, la ligne refusée défait la description", async () => {
      const name = nom("suivie_magasin");
      await compile(name);
      await expect(
        componentStore.followBuild(
          [{ name, title: "Une carte", description: "La nouvelle." }],
          inscriptions(auditStore, (suivis: string[]) =>
            suivis.map((targetId) => ({
              eventType: "component.description_updated" as const,
              targetType: "component",
              targetId,
              actorUserId: PANNE,
              payload: {},
            })),
          ),
        ),
      ).rejects.toBeInstanceOf(TraceRefuseeError);
      expect((await composant(name))?.publishedDescription).toBe(
        "Dessinée par la version.",
      );
    });
  });

  describe("les fonctions que l'édition personnelle donne", () => {
    const ANNONCE = {
      components: [
        {
          name: RAPPORT,
          title: "Activity report",
          kind: "card",
          description: "Show what this deployment has actually been doing.",
        },
      ],
    };

    /** Le rapport touché ici par quelqu'un : la description suivie ne le change pas. */
    async function touche() {
      await database.delete(components).where(eq(components.name, RAPPORT));
      await database.insert(components).values({
        name: RAPPORT,
        title: "Activity report",
        kind: "card",
        draftDescription: "Écrite ici.",
        publishedDescription: "Écrite ici.",
        published: true,
        publishedAt: new Date(),
        updatedBy: "admin@example.invalid",
      });
    }

    test("registre en panne : 503, et le rapport ne lit rien", async () => {
      await touche();
      setEdition("personal");
      try {
        await refuse(
          await appFor(PANNE)("/api/components/catalogue", "PUT", ANNONCE),
        );
      } finally {
        setEdition("team");
      }
      expect(await fonctions(RAPPORT)).toEqual([]);
    });

    test("registre en marche : la ligne voit les fonctions données", async () => {
      await touche();
      setEdition("personal");
      try {
        const reponse = await appFor(TEMOIN)(
          "/api/components/catalogue",
          "PUT",
          ANNONCE,
        );
        expect(reponse.status).toBe(200);
      } finally {
        setEdition("team");
      }
      expect(await fonctions(RAPPORT)).toEqual([
        "botActivity",
        "recentRefusals",
      ]);
      expect(
        await lignes("component.function_granted", RAPPORT, TEMOIN),
      ).toHaveLength(1);
    });

    test("dans le magasin, la ligne refusée défait les fonctions données", async () => {
      const name = nom("fonctions_magasin");
      await compile(name);
      await expect(
        componentStore.grantFunctions(
          name,
          ["botActivity"],
          "test",
          inscriptions(auditStore, (donnees: string[]) => [
            {
              eventType: "component.function_granted" as const,
              targetType: "component",
              targetId: name,
              actorUserId: PANNE,
              payload: { functions: donnees },
            },
          ]),
        ),
      ).rejects.toBeInstanceOf(TraceRefuseeError);
      expect(await fonctions(name)).toEqual([]);
    });
  });

  test("enregistrer un composant du Banc d'essai, registre en panne : 503, et il n'existe nulle part", async () => {
    const slug = `t909f_enreg_panne_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);

    await refuse(await enregistrer(PANNE, slug));
    expect(await source(name)).toBeUndefined();
    expect(await composant(name)).toBeUndefined();
  });

  test("enregistrer un composant du Banc d'essai, registre en marche : la ligne voit les deux lignes", async () => {
    const slug = `t909f_enreg_temoin_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);

    expect((await enregistrer(TEMOIN, slug)).status).toBe(200);
    expect(await lignes("component.draft_saved", name, TEMOIN)).toHaveLength(1);
  });

  test("publier un composant du Banc d'essai, registre en panne : 503, et aucune des deux moitiés n'est publiée", async () => {
    const slug = `t909f_pub_panne_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);
    expect((await enregistrer(TEMOIN, slug)).status).toBe(200);

    await refuse(await appFor(PANNE)(`/api/sandboxed/${name}/publish`, "POST"));
    expect((await source(name))?.published).toBeFalse();
    expect((await composant(name))?.published).toBeFalse();
  });

  test("publier un composant du Banc d'essai par l'interrupteur commun, registre en panne : 503", async () => {
    const slug = `t909f_inter_panne_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);
    expect((await enregistrer(TEMOIN, slug)).status).toBe(200);

    await refuse(
      await appFor(PANNE)(`/api/components/${name}/publication`, "POST", {
        published: true,
      }),
    );
    expect((await source(name))?.published).toBeFalse();
    expect((await composant(name))?.published).toBeFalse();
  });

  test("publier un composant du Banc d'essai, registre en marche : la ligne voit les deux moitiés publiées", async () => {
    const slug = `t909f_pub_temoin_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);
    expect((await enregistrer(TEMOIN, slug)).status).toBe(200);

    const reponse = await appFor(TEMOIN)(
      `/api/sandboxed/${name}/publish`,
      "POST",
    );
    expect(reponse.status).toBe(200);
    expect(await lignes("component.published", name, TEMOIN)).toHaveLength(1);
  });
});

describe("gestes d'arrêt : faits même registre en panne", () => {
  test("retirer un composant à un collègue IA : fait, et la ligne manquée comptée", async () => {
    const name = nom("retrait_panne");
    await compile(name);

    const { resultat, lignes: journalDuServeur } = await journal(async () => {
      const reponse = await appFor(PANNE)(
        `/api/components/${name}/grants/${BOT}`,
        "DELETE",
      );
      return { status: reponse.status, corps: await reponse.json() };
    });
    expect(resultat).toEqual({
      status: 200,
      corps: { revoked: true, notRecorded: 1 },
    });
    expect(await retenu(name)).toBeTrue();
    sansLaRequete(journalDuServeur);
  });

  test("registre en marche, la réponse ne compte rien", async () => {
    const name = nom("retrait_temoin");
    await compile(name);

    const reponse = await appFor(TEMOIN)(
      `/api/components/${name}/grants/${BOT}`,
      "DELETE",
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ revoked: true });
    expect(await lignes("component.revoked", name, TEMOIN)).toHaveLength(1);
  });

  test("retirer une fonction de données : faite, et la ligne manquée comptée", async () => {
    const name = nom("fonction_retrait");
    await compile(name);
    await database.insert(componentFunctions).values({
      componentName: name,
      functionName: "botActivity",
      grantedBy: "test",
    });

    const { resultat, lignes: journalDuServeur } = await journal(async () => {
      const reponse = await appFor(PANNE)(
        `/api/components/${name}/functions/botActivity`,
        "DELETE",
      );
      return { status: reponse.status, corps: await reponse.json() };
    });
    expect(resultat).toEqual({
      status: 200,
      corps: { revoked: true, notRecorded: 1 },
    });
    expect(await fonctions(name)).toEqual([]);
    sansLaRequete(journalDuServeur);
  });

  test("dépublier un composant : fait, et la ligne manquée comptée", async () => {
    const name = nom("depublier_panne");
    await compile(name);

    const { resultat, lignes: journalDuServeur } = await journal(async () => {
      const reponse = await appFor(PANNE)(
        `/api/components/${name}/publication`,
        "POST",
        { published: false },
      );
      return { status: reponse.status, corps: await reponse.json() };
    });
    expect(resultat).toEqual({
      status: 200,
      corps: { published: false, notRecorded: 1 },
    });
    expect((await composant(name))?.published).toBeFalse();
    sansLaRequete(journalDuServeur);
  });

  test("dépublier un composant du Banc d'essai : les deux moitiés dépubliées, la ligne manquée comptée", async () => {
    const slug = `t909f_depub_panne_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);
    expect((await enregistrer(TEMOIN, slug)).status).toBe(200);
    expect(
      (await appFor(TEMOIN)(`/api/sandboxed/${name}/publish`, "POST")).status,
    ).toBe(200);

    const { resultat, lignes: journalDuServeur } = await journal(async () => {
      const reponse = await appFor(PANNE)(
        `/api/components/${name}/publication`,
        "POST",
        { published: false },
      );
      return { status: reponse.status, corps: await reponse.json() };
    });
    expect(resultat).toEqual({
      status: 200,
      corps: { published: false, notRecorded: 1 },
    });
    expect((await source(name))?.published).toBeFalse();
    expect((await composant(name))?.published).toBeFalse();
    sansLaRequete(journalDuServeur);
  });

  test("supprimer un composant du Banc d'essai : supprimé, et la ligne manquée comptée", async () => {
    const slug = `t909f_suppr_panne_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);
    expect((await enregistrer(TEMOIN, slug)).status).toBe(200);

    const { resultat, lignes: journalDuServeur } = await journal(async () => {
      const reponse = await appFor(PANNE)(`/api/sandboxed/${name}`, "DELETE");
      return { status: reponse.status, corps: await reponse.json() };
    });
    expect(resultat).toEqual({
      status: 200,
      corps: { ok: true, notRecorded: 1 },
    });
    expect(await source(name)).toBeUndefined();
    expect(await composant(name)).toBeUndefined();
    sansLaRequete(journalDuServeur);
  });
});

describe("emplois d'un composant (choix du pilotage)", () => {
  test("un composant refusé reste refusé, registre en panne", async () => {
    const name = nom("refus_decision");
    await compile(name, false);

    const { resultat, lignes: journalDuServeur } = await journal(async () => {
      const reponse = await appFor(PANNE)(
        `/api/components/${name}/decision`,
        "POST",
        { agentId: BOT },
      );
      return { status: reponse.status, corps: await reponse.json() };
    });
    expect(resultat.status).toBe(200);
    expect(resultat.corps).toMatchObject({ allowed: false });
    sansLaRequete(journalDuServeur);
  });

  test("une fonction refusée à la décision reste refusée, registre en panne", async () => {
    const name = nom("refus_fonction");
    await compile(name);

    const reponse = await appFor(PANNE)(
      `/api/components/${name}/decision`,
      "POST",
      { agentId: BOT, functions: ["botActivity"] },
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({ allowed: false });
  });

  test("une lecture refusée reste refusée, registre en panne", async () => {
    const name = nom("refus_lecture");
    await compile(name);

    const reponse = await appFor(PANNE)(
      `/api/components/${name}/call`,
      "POST",
      {
        agentId: BOT,
        function: "botActivity",
      },
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({ allowed: false });
  });

  test("une lecture réussie ne rend pas ses données sans sa ligne", async () => {
    const name = nom("lecture_panne");
    await compile(name);
    await database.insert(componentFunctions).values({
      componentName: name,
      functionName: "botActivity",
      grantedBy: "test",
    });

    const reponse = await appFor(PANNE)(
      `/api/components/${name}/call`,
      "POST",
      {
        agentId: BOT,
        function: "botActivity",
      },
    );
    expect(reponse.status).toBe(503);
    const corps = (await reponse.json()) as Record<string, unknown>;
    // Une lecture n'est pas un changement : le code le dit, dans la langue de la personne.
    expect(corps.code).toBe("audit.read_not_recorded");
    expect(corps.error).toContain("audit trail couldn't record reading it");
    expect(corps).not.toHaveProperty("data");
  });

  test("le refus du registre n'est pas inscrit comme une lecture échouée", async () => {
    const name = nom("lecture_partielle");
    await compile(name);
    await database.insert(componentFunctions).values({
      componentName: name,
      functionName: "botActivity",
      grantedBy: "test",
    });

    const reponse = await appFor(PARTIELLE)(
      `/api/components/${name}/call`,
      "POST",
      { agentId: BOT, function: "botActivity" },
    );
    expect(reponse.status).toBe(503);
    expect(await lignes("component.function_failed", name, PARTIELLE)).toEqual(
      [],
    );
  });

  test("une lecture qui a échoué reste un 502, registre en panne", async () => {
    const name = nom("lecture_echouee");
    await compile(name);
    await database.insert(componentFunctions).values({
      componentName: name,
      functionName: "botActivity",
      grantedBy: "test",
    });
    const casse: ComponentStore = {
      ...componentStore,
      callFunction: async () => {
        throw new Error("lecture cassée (test #909)");
      },
    };

    const reponse = await appFor(PANNE, casse)(
      `/api/components/${name}/call`,
      "POST",
      { agentId: BOT, function: "botActivity" },
    );
    expect(reponse.status).toBe(502);
    expect(await reponse.json()).toMatchObject({ allowed: true });
  });

  test("dans un tour sans navigateur, un composant refusé reste refusé, registre en panne", async () => {
    const name = nom("refus_sans_navigateur");
    await compile(name, false);
    const [outil] = await createHeadlessComponentTools({
      store: componentStore,
      botId: BOT,
      ownerUserId: PANNE,
      initiator: { kind: "routine", id: `routine-${suffixe}` },
      audit: auditSink(auditStore),
      specs: [
        {
          name,
          title: "Une carte de test",
          buildDescription: "Dessinée par la version.",
          parameters: z.object({}),
          confirmation: "Dessinée.",
        },
      ],
    });

    const { resultat, lignes: journalDuServeur } = await journal(async () =>
      String(
        await outil?.execute(
          {},
          { toolCallId: "refus", signal: new AbortController().signal },
        ),
      ),
    );
    expect(resultat).toContain("Une carte de test");
    expect(resultat).not.toBe("Dessinée.");
    sansLaRequete(journalDuServeur);
  });
});

describe("septième lot (#909)", () => {
  const SENTINELLE = `valeur-d-une-personne-${suffixe}`;
  const lectureCassee = (erreur: Error): ComponentStore => ({
    ...componentStore,
    callFunction: async () => {
      throw erreur;
    },
  });
  const payloadDeLEchec = async (name: string) => {
    const [ligne] = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "component.function_failed"),
          eq(auditEvents.targetId, name),
        ),
      );
    return ligne?.payload;
  };
  const lire = async (etiquette: string, erreur: Error) => {
    const name = nom(etiquette);
    await compile(name);
    await database.insert(componentFunctions).values({
      componentName: name,
      functionName: "botActivity",
      grantedBy: "test",
    });
    const reponse = await appFor(TEMOIN, lectureCassee(erreur))(
      `/api/components/${name}/call`,
      "POST",
      { agentId: BOT, function: "botActivity" },
    );
    expect(reponse.status).toBe(502);
    return payloadDeLEchec(name);
  };

  test("une requête qui échoue : la ligne garde sa classe et son code SQLSTATE, ni la requête ni ses valeurs", async () => {
    const payload = await lire(
      "echec_requete",
      Object.assign(
        new Error(
          `Failed query: select * from people where id = $1\nparams: ${SENTINELLE}`,
        ),
        {
          query: "select * from people where id = $1",
          params: [SENTINELLE],
          cause: Object.assign(
            new Error(`invalid input syntax for type uuid: "${SENTINELLE}"`),
            { errno: "22P02" },
          ),
        },
      ),
    );
    expect(payload).toMatchObject({
      failure: "The read failed.",
      errorClass: "QueryFailure",
      sqlState: "22P02",
    });
    expect(JSON.stringify(payload)).not.toContain(SENTINELLE);
    expect(JSON.stringify(payload)).not.toContain("select");
  });

  test("une autre erreur : la ligne garde sa classe, jamais son texte", async () => {
    const payload = await lire(
      "echec_autre",
      new TypeError(`lecture cassée pour ${SENTINELLE}`),
    );
    expect(payload).toMatchObject({
      failure: "The read failed.",
      errorClass: "TypeError",
    });
    expect(JSON.stringify(payload)).not.toContain(SENTINELLE);
  });

  test("publier au Banc d'essai un composant sans description : refusé, 409, et sa phrase", async () => {
    const slug = `t909g_sans_description_${suffixe}`;
    const name = `custom_${slug}`;
    noms.add(name);
    const enregistre = await appFor(PARTIELLE)("/api/sandboxed", "POST", {
      slug,
      title: "Une carte sans description",
      html: "<p>Bonjour</p>",
    });
    expect(enregistre.status).toBe(200);
    const reponse = await appFor(PARTIELLE)(
      `/api/sandboxed/${name}/publish`,
      "POST",
    );
    expect(reponse.status).toBe(409);
    const refus = {
      code: "component.publish_needs_description",
      error: `${name} needs a description before it can be published.`,
      params: {},
    };
    expect(await reponse.json()).toEqual(refus);
    // Le même refus par l'interrupteur « Publié » de Composants d'interface (#2184).
    const parLInterrupteur = await appFor(PARTIELLE)(
      `/api/components/${name}/publication`,
      "POST",
      { published: true },
    );
    expect(parLInterrupteur.status).toBe(409);
    expect(await parLInterrupteur.json()).toEqual(refus);
    expect((await source(name))?.published).toBeFalse();
  });

  test("une description vide ou un composant disparu : le refus porte son code (#2184)", async () => {
    const name = nom("brouillon_vide");
    await compile(name);
    const vide = await appFor(TEMOIN)(`/api/components/${name}/draft`, "PUT", {
      description: "  ",
    });
    expect(vide.status).toBe(400);
    expect(await vide.json()).toMatchObject({
      code: "component.description_required",
    });
    const absent = await appFor(TEMOIN)("/api/components/absent/draft", "PUT", {
      description: "Texte",
    });
    expect(absent.status).toBe(404);
    expect(await absent.json()).toMatchObject({ code: "component.not_found" });
  });
});
