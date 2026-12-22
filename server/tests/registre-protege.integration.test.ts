// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  chmod,
  cp,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import {
  type AuditExportSummary,
  auditExportStream,
  createAuditReader,
  createAuditStore,
} from "../src/audit";
import { sweepAuditTrail } from "../src/audit-retention";
import {
  applyMigrations,
  MigrationDeniedError,
} from "../src/db/apply-migrations";
import { createDatabase } from "../src/db/client";
import { lireProtectionDuRegistre } from "../src/registre-protection";
import { throwawayDatabases } from "./support/bases-jetables";
import { testDatabaseUrl } from "./support/database";

/**
 * Escouade (#549) : le registre d'audit protégé contre le compte de base de données de
 * l'application, pour de vrai.
 *
 * Chaque cas a sa base, migrée sous le superutilisateur de la base de test, et ses deux rôles : un
 * compte d'application ordinaire et un rôle propriétaire sans connexion. Les rôles sont globaux au
 * serveur : leur nom commence par `test549_` et finit par un suffixe tiré au hasard, et ils sont
 * supprimés à la fin du cas, après sa base, qu'il réussisse ou échoue.
 *
 * Les deux scripts de l'exploitant (`server/sql/registre/`) sont lancés tels qu'ils sont livrés, à
 * leurs trois réglages près, et le script de l'image tout-en-un
 * (`docker/s6/scripts/registre-proteger.sh`) avec un `psql` de remplacement
 * (`support/psql-factice.ts`).
 */

const SERVER = join(import.meta.dir, "..");
const MIGRATIONS = join(SERVER, "drizzle");
const SCRIPTS = join(SERVER, "sql", "registre");
const AIDE = join(
  SERVER,
  "..",
  "docker",
  "s6",
  "scripts",
  "registre-proteger.sh",
);
const PSQL_FACTICE = join(import.meta.dir, "support", "psql-factice.ts");

const bases = throwawayDatabases("registre549");
const rolesEnVie = new Set<string>();

const serveur = new URL(testDatabaseUrl());
const administration = new URL(serveur.href);
administration.pathname = "/postgres";

async function supprimerLesRoles(noms: string[]) {
  if (noms.length === 0) return;
  const admin = postgres(administration.href, { max: 1, onnotice: () => {} });
  try {
    for (const nom of noms) {
      await admin.unsafe(`DROP ROLE IF EXISTS "${nom}"`);
      rolesEnVie.delete(nom);
    }
  } finally {
    await admin.end({ timeout: 5 });
  }
}

afterAll(async () => {
  await bases.dropRemaining();
  await supprimerLesRoles([...rolesEnVie]);
});

/** Une base migrée et ses deux rôles, défaits à la sortie du bloc (`await using`). */
async function instance() {
  const suffixe = randomBytes(5).toString("hex");
  const compte = `test549_app_${suffixe}`;
  const proprietaire = `test549_reg_${suffixe}`;
  const motDePasse = randomBytes(16).toString("hex");
  const base = await bases.create();

  const admin = postgres(administration.href, { max: 1, onnotice: () => {} });
  try {
    rolesEnVie.add(compte);
    await admin.unsafe(
      `CREATE ROLE "${compte}" LOGIN PASSWORD '${motDePasse}'`,
    );
    rolesEnVie.add(proprietaire);
    await admin.unsafe(`CREATE ROLE "${proprietaire}" NOLOGIN`);
  } finally {
    await admin.end({ timeout: 5 });
  }

  const superutilisateur = postgres(base.url, { max: 1, onnotice: () => {} });
  await applyMigrations(superutilisateur, MIGRATIONS);

  const urlDuCompte = new URL(base.url);
  urlDuCompte.username = compte;
  urlDuCompte.password = motDePasse;

  return {
    base,
    compte,
    proprietaire,
    motDePasse,
    superutilisateur,
    urlDuCompte: urlDuCompte.href,
    ancienCompte: decodeURIComponent(serveur.username),
    async [Symbol.asyncDispose]() {
      await superutilisateur.end({ timeout: 5 }).catch(() => undefined);
      await base[Symbol.asyncDispose]();
      await supprimerLesRoles([compte, proprietaire]);
    },
  };
}

/** Un script de l'exploitant, ses réglages remplacés ; chaque remplacement doit trouver sa ligne. */
async function script(
  nom: "compte-application.sql" | "proteger.sql",
  reglages: Record<string, string>,
) {
  let texte = await readFile(join(SCRIPTS, nom), "utf8");
  for (const [reglage, valeur] of Object.entries(reglages)) {
    const ligne = new RegExp(
      `^SET LOCAL escouade\\.${reglage} = '[^']*';$`,
      "m",
    );
    expect(texte).toMatch(ligne);
    texte = texte.replace(
      ligne,
      `SET LOCAL escouade.${reglage} = '${valeur}';`,
    );
  }
  return texte;
}

async function proteger(
  site: Awaited<ReturnType<typeof instance>>,
  jours: string,
  options: { baseAuCompte?: boolean } = {},
) {
  await site.superutilisateur
    .unsafe(
      await script("compte-application.sql", {
        compte_application: site.compte,
        ancien_compte: site.ancienCompte,
      }),
    )
    .simple();
  // Comme sur une base gérée où l'application a créé sa base : elle la possède, et avec elle le
  // schéma `public` (PostgreSQL 15 et après).
  if (options.baseAuCompte)
    await site.superutilisateur.unsafe(
      `ALTER DATABASE "${site.base.name}" OWNER TO "${site.compte}"`,
    );
  await site.superutilisateur
    .unsafe(
      await script("proteger.sql", {
        compte_application: site.compte,
        proprietaire_registre: site.proprietaire,
        conservation_jours: jours,
      }),
    )
    .simple();
}

/**
 * La marche du guide (docs/guide/rssi.md, « Une migration refusée faute de droits », #1830) : les
 * migrations d'Escouade et une de plus, qui touche au registre et crée une table. Refusée au compte
 * de l'application, elle passe sous `administration`, puis les deux scripts rendent à l'application
 * ce que ce compte vient de créer, et remettent la protection.
 */
async function passerUneMigrationRefusee(
  site: Awaited<ReturnType<typeof instance>>,
  administration: { client: postgres.Sql; compte: string },
  jours: string,
) {
  const dossier = await mkdtemp(join(tmpdir(), "registre1830-"));
  const application = postgres(site.urlDuCompte, {
    max: 1,
    onnotice: () => {},
  });
  try {
    await cp(MIGRATIONS, dossier, { recursive: true });
    const chemin = join(dossier, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(chemin, "utf8")) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const derniere = journal.entries.at(-1);
    if (!derniere) throw new Error("journal des migrations vide");
    journal.entries.push({
      ...derniere,
      idx: derniere.idx + 1,
      when: derniere.when + 1,
      tag: "9999_touche_au_registre",
    });
    await writeFile(chemin, JSON.stringify(journal));
    await writeFile(
      join(dossier, "9999_touche_au_registre.sql"),
      `CREATE TABLE "essai_1830" ("id" text PRIMARY KEY);--> statement-breakpoint
CREATE INDEX "essai_1830_registre" ON "audit_events" ("target_id");--> statement-breakpoint
DROP INDEX "essai_1830_registre";`,
    );

    const echec = await applyMigrations(application, dossier).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(echec).toBeInstanceOf(MigrationDeniedError);
    expect((echec as Error).message).toContain(
      "la migration 9999_touche_au_registre.",
    );
    expect(
      (await application`select to_regclass('public.essai_1830') as nom`)[0],
    ).toEqual({ nom: null });

    await applyMigrations(administration.client, dossier);
    // Passée sous un autre compte, sa table n'est pas à l'application : d'où les deux scripts.
    expect(await refus(application, "select * from essai_1830")).toContain(
      "permission denied",
    );
    await administration.client
      .unsafe(
        await script("compte-application.sql", {
          compte_application: site.compte,
          ancien_compte: administration.compte,
        }),
      )
      .simple();
    await administration.client
      .unsafe(
        await script("proteger.sql", {
          compte_application: site.compte,
          proprietaire_registre: site.proprietaire,
          conservation_jours: jours,
        }),
      )
      .simple();

    await application`insert into essai_1830 (id) values ('écrite')`;
    expect(await refus(application, "delete from audit_events")).toContain(
      "permission denied",
    );
    expect([
      ...(await application`select jours from registre_conservation`),
    ]).toEqual([{ jours: Number(jours) }]);
    // La mise à jour suivante repasse sous le compte de l'application.
    await applyMigrations(application, dossier);
  } finally {
    await application.end({ timeout: 5 });
    await rm(dossier, { recursive: true });
  }
}

async function ligne(
  client: postgres.Sql,
  joursPasses: number,
  marque: string,
) {
  await client`
    insert into audit_events (event_type, target_type, target_id, payload, created_at)
    values ('test.registre', 'registre549', ${marque}, '{}'::jsonb,
            now() - make_interval(days => ${joursPasses}))
  `;
}

async function marques(client: postgres.Sql) {
  const lignes = await client<{ target_id: string }[]>`
    select target_id from audit_events where target_type = 'registre549' order by target_id
  `;
  return lignes.map((row) => row.target_id);
}

/** Le message du refus, ou `null` si la commande est passée. */
async function refus(client: postgres.Sql, commande: string) {
  try {
    await client.unsafe(commande);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Le message du refus d'un script lancé d'un bloc, sur sa propre connexion : un script refusé
 * laisse sa transaction en échec jusqu'à la fin de la connexion, comme `psql -v ON_ERROR_STOP=1`.
 */
async function scriptRefuse(url: string, texte: string) {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await client.unsafe(texte).simple();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await client.end({ timeout: 5 });
  }
}

describe("le registre protégé, sous le compte de l'application", () => {
  test("refuse de modifier, de supprimer, de vider, et de retirer ou couper ses déclencheurs ; la purge garde la durée du rôle propriétaire", async () => {
    await using site = await instance();
    await ligne(site.superutilisateur, 400, "a-ancienne");
    await ligne(site.superutilisateur, 20, "b-recente");
    await ligne(site.superutilisateur, 0, "c-du-jour");

    await proteger(site, "30", { baseAuCompte: true });

    // La base et le schéma `public` ont quitté le compte de l'application : leur propriétaire
    // pourrait supprimer la table entière.
    const [proprietaires] = await site.superutilisateur<
      { base: string; schema: string }[]
    >`
      select pg_get_userbyid(datdba) as base,
             (select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'public') as schema
      from pg_database where datname = current_database()
    `;
    expect(proprietaires).toEqual({
      base: site.proprietaire,
      schema: site.proprietaire,
    });

    const application = postgres(site.urlDuCompte, {
      max: 1,
      onnotice: () => {},
    });
    try {
      // Il ajoute et il lit : l'application marche.
      await ligne(application, 0, "d-ajoutee");
      expect(await marques(application)).toEqual([
        "a-ancienne",
        "b-recente",
        "c-du-jour",
        "d-ajoutee",
      ]);

      // Même en se déclarant une durée de conservation d'un jour.
      await application`select set_config('openbot.audit_retention_days', '1', false)`;

      const attendus: [string, RegExp][] = [
        [
          "update audit_events set payload = '{}' where target_type = 'registre549'",
          /permission denied/,
        ],
        [
          "delete from audit_events where target_id = 'a-ancienne'",
          /permission denied/,
        ],
        ["truncate audit_events", /permission denied/],
        [
          "alter table audit_events disable trigger audit_events_append_only",
          /must be owner/,
        ],
        ["alter table audit_events disable trigger all", /must be owner/],
        [
          "drop trigger audit_events_append_only on audit_events",
          /must be owner/,
        ],
        [
          "drop trigger audit_events_no_truncate on audit_events",
          /must be owner/,
        ],
        ["drop table audit_events", /must be owner/],
        [
          "drop function prevent_audit_event_mutation() cascade",
          /must be owner/,
        ],
        [
          "create or replace function prevent_audit_event_mutation() returns trigger language plpgsql as $$ begin return old; end $$",
          /must be owner/,
        ],
        [
          "create or replace function escouade_purger_registre(integer, integer) returns integer language sql as $$ select 0 $$",
          /must be owner/,
        ],
        [`alter table audit_events owner to "${site.compte}"`, /must be owner/],
        [
          "create trigger t after insert on audit_events for each row execute function prevent_audit_event_mutation()",
          /permission denied|must be owner/,
        ],
        ["set session_replication_role = replica", /permission denied/],
        ["update registre_conservation set jours = 1", /permission denied/],
        ["drop table registre_conservation", /must be owner/],
        ["drop schema public cascade", /must be owner/],
        [
          `alter database "${site.base.name}" owner to "${site.compte}"`,
          /must be owner/,
        ],
        [`alter schema public owner to "${site.compte}"`, /must be owner/],
      ];
      for (const [commande, motif] of attendus) {
        const message = await refus(application, commande);
        expect({ commande, message }).toEqual({
          commande,
          message: expect.stringMatching(motif),
        });
      }
      expect(await marques(application)).toEqual([
        "a-ancienne",
        "b-recente",
        "c-du-jour",
        "d-ajoutee",
      ]);

      // La purge passe, par la fonction du rôle propriétaire : l'application demande un jour, le
      // rôle propriétaire en a écrit trente, la ligne de vingt jours reste.
      const { deleted } = await sweepAuditTrail(site.urlDuCompte, 1);
      expect(deleted).toBe(1);
      expect(await marques(application)).toEqual([
        "b-recente",
        "c-du-jour",
        "d-ajoutee",
      ]);
      // La durée déclarée pendant la purge ne lui survit pas.
      expect(
        await refus(
          application,
          "delete from audit_events where target_id = 'b-recente'",
        ),
      ).toMatch(/permission denied/);

      // Les mises à jour d'Escouade passent encore sous ce compte.
      await applyMigrations(application, MIGRATIONS);
    } finally {
      await application.end({ timeout: 5 });
    }
  });

  test("le serveur dit le registre non protégé avant, et protégé après", async () => {
    await using site = await instance();

    // Le compte de l'application possède tout, comme sur une base gérée d'aujourd'hui.
    await site.superutilisateur
      .unsafe(
        await script("compte-application.sql", {
          compte_application: site.compte,
          ancien_compte: site.ancienCompte,
        }),
      )
      .simple();
    const avant = createDatabase(site.urlDuCompte, { max: 1 });
    try {
      const protection = await lireProtectionDuRegistre(avant);
      expect(protection.protege).toBe(false);
      expect(protection.compte).toBe(site.compte);
      expect(protection.proprietaire).toBe(site.compte);
      expect(protection.failles).toEqual(
        expect.arrayContaining(["proprietaire", "droits", "fonction"]),
      );
      expect(protection.failles).not.toContain("superutilisateur");
      expect(protection.purgeParLeProprietaire).toBe(false);
      expect(protection.conservation).toBeUndefined();
      // Non protégé, la purge marche comme avant, avec la durée que demande l'application.
      await ligne(site.superutilisateur, 3, "x");
      expect((await sweepAuditTrail(site.urlDuCompte, 1)).deleted).toBe(1);
    } finally {
      await avant.$client.close();
    }

    await site.superutilisateur
      .unsafe(
        await script("proteger.sql", {
          compte_application: site.compte,
          proprietaire_registre: site.proprietaire,
          conservation_jours: "",
        }),
      )
      .simple();
    const apres = createDatabase(site.urlDuCompte, { max: 1 });
    try {
      expect(await lireProtectionDuRegistre(apres)).toEqual({
        protege: true,
        compte: site.compte,
        proprietaire: site.proprietaire,
        failles: [],
        purgeParLeProprietaire: true,
        conservation: { jours: null },
      });
      // Conservation illimitée : la purge ne supprime rien, quelle que soit la durée demandée.
      await ligne(site.superutilisateur, 4000, "y");
      expect((await sweepAuditTrail(site.urlDuCompte, 1)).deleted).toBe(0);

      // Un droit rendu plus tard, à la main, se voit aussitôt.
      for (const droit of ["DELETE", "UPDATE", "TRUNCATE", "TRIGGER"]) {
        await site.superutilisateur.unsafe(
          `GRANT ${droit} ON public.audit_events TO "${site.compte}"`,
        );
        const protection = await lireProtectionDuRegistre(apres);
        expect({ droit, failles: protection.failles }).toEqual({
          droit,
          failles: ["droits"],
        });
        await site.superutilisateur.unsafe(
          `REVOKE ${droit} ON public.audit_events FROM "${site.compte}"`,
        );
      }
      expect((await lireProtectionDuRegistre(apres)).protege).toBe(true);
    } finally {
      await apres.$client.close();
    }

    // Le superutilisateur, lui, n'est jamais retenu : le serveur le dit.
    const superutilisateur = createDatabase(site.base.url, { max: 1 });
    try {
      const protection = await lireProtectionDuRegistre(superutilisateur);
      expect(protection.protege).toBe(false);
      expect(protection.failles).toContain("superutilisateur");
    } finally {
      await superutilisateur.$client.close();
    }
  });

  test("la procédure refuse un compte d'application qui garderait la main, et ne change rien", async () => {
    await using site = await instance();
    // Le superutilisateur comme compte de l'application : rien ne le retiendrait.
    expect(
      await scriptRefuse(
        site.base.url,
        await script("proteger.sql", {
          compte_application: site.ancienCompte,
          proprietaire_registre: site.proprietaire,
          conservation_jours: "30",
        }),
      ),
    ).toMatch(/superutilisateur/);
    const [table] = await site.superutilisateur<{ owner: string }[]>`
      select pg_get_userbyid(relowner) as owner from pg_class where oid = 'public.audit_events'::regclass
    `;
    expect(table?.owner).toBe(site.ancienCompte);
  });

  /**
   * Ce que le compte de l'application a pu poser sur la table quand il la possédait, une sorte à la
   * fois : chacune est refusée par son propre message, puis retirée avant la suivante. Chaque
   * vérification de l'étape 2 de `proteger.sql` a son mutant dans `mutants-registre-protege.ts`, que
   * l'un de ces cas tue.
   */
  test("la procédure refuse ce que le compte de l'application a posé sur le registre, puis protège une table rendue saine", async () => {
    const tiers = `test549_tie_${randomBytes(5).toString("hex")}`;
    try {
      await using site = await instance();
      await site.superutilisateur
        .unsafe(
          await script("compte-application.sql", {
            compte_application: site.compte,
            ancien_compte: site.ancienCompte,
          }),
        )
        .simple();
      const protection = await script("proteger.sql", {
        compte_application: site.compte,
        proprietaire_registre: site.proprietaire,
        conservation_jours: "30",
      });
      const application = postgres(site.urlDuCompte, {
        max: 1,
        onnotice: () => {},
      });
      const sous = {
        application,
        superutilisateur: site.superutilisateur,
      };
      type Geste = [keyof typeof sous, string];
      const cas: {
        nom: string;
        poser: Geste[];
        refus: RegExp;
        retirer: Geste[];
      }[] = [
        {
          nom: "déclencheur",
          poser: [
            [
              "application",
              `create function public.porte_derobee() returns trigger language plpgsql as $$ begin return old; end $$;
               create trigger porte_derobee before delete on public.audit_events for each row execute function public.porte_derobee();`,
            ],
          ],
          refus: /Déclencheur inattendu.*porte_derobee/,
          retirer: [
            [
              "application",
              "drop trigger porte_derobee on public.audit_events; drop function public.porte_derobee();",
            ],
          ],
        },
        {
          nom: "déclencheur de contrainte",
          poser: [
            [
              "application",
              `create function public.porte_derobee() returns trigger language plpgsql as $$ begin return null; end $$;
               create constraint trigger contrainte_derobee after insert on public.audit_events
                 deferrable initially deferred for each row execute function public.porte_derobee();`,
            ],
          ],
          refus: /Déclencheur inattendu.*contrainte_derobee/,
          retirer: [
            [
              "application",
              "drop trigger contrainte_derobee on public.audit_events; drop function public.porte_derobee();",
            ],
          ],
        },
        {
          nom: "règle",
          poser: [
            [
              "application",
              "create rule regle_derobee as on update to public.audit_events do instead nothing",
            ],
          ],
          refus: /Règle inattendue/,
          retirer: [
            ["application", "drop rule regle_derobee on public.audit_events"],
          ],
        },
        {
          nom: "politique de lignes",
          poser: [
            [
              "application",
              "create policy politique_derobee on public.audit_events using (true)",
            ],
          ],
          refus: /Politique de lignes inattendue/,
          retirer: [
            [
              "application",
              "drop policy politique_derobee on public.audit_events",
            ],
          ],
        },
        {
          nom: "sécurité des lignes",
          poser: [
            [
              "application",
              "alter table public.audit_events enable row level security",
            ],
          ],
          refus: /Politique de lignes inattendue/,
          retirer: [
            [
              "application",
              "alter table public.audit_events disable row level security",
            ],
          ],
        },
        {
          nom: "index sur expression",
          poser: [
            [
              "application",
              "create index index_derobe on public.audit_events (lower(event_type))",
            ],
          ],
          refus: /Index sur expression ou partiel/,
          retirer: [["application", "drop index public.index_derobe"]],
        },
        {
          nom: "index partiel",
          poser: [
            [
              "application",
              "create index index_derobe on public.audit_events (event_type) where event_type <> 'x'",
            ],
          ],
          refus: /Index sur expression ou partiel/,
          retirer: [["application", "drop index public.index_derobe"]],
        },
        {
          nom: "statistique étendue",
          poser: [
            [
              "application",
              "create statistics public.statistique_derobee on (lower(event_type)) from public.audit_events",
            ],
          ],
          refus: /Statistique étendue inattendue/,
          retirer: [
            ["application", "drop statistics public.statistique_derobee"],
          ],
        },
        {
          nom: "clé étrangère du registre",
          poser: [
            [
              "application",
              `create table public.cible_derobee (id uuid primary key);
               alter table public.audit_events add constraint cle_derobee
                 foreign key (id) references public.cible_derobee (id) on delete cascade not valid;`,
            ],
          ],
          refus: /Clé étrangère inattendue/,
          retirer: [
            [
              "application",
              "alter table public.audit_events drop constraint cle_derobee; drop table public.cible_derobee;",
            ],
          ],
        },
        {
          nom: "clé étrangère vers le registre",
          poser: [
            [
              "application",
              "create table public.source_derobee (evenement uuid references public.audit_events (id))",
            ],
          ],
          refus: /Clé étrangère inattendue/,
          retirer: [["application", "drop table public.source_derobee"]],
        },
        {
          nom: "table héritée du registre",
          poser: [
            [
              "application",
              "create table public.enfant_derobe () inherits (public.audit_events)",
            ],
          ],
          refus: /Héritage ou partition inattendu/,
          retirer: [["application", "drop table public.enfant_derobe"]],
        },
        {
          nom: "table parente du registre",
          poser: [
            [
              "application",
              `create table public.parent_derobe ();
               alter table public.audit_events inherit public.parent_derobe;`,
            ],
          ],
          refus: /Héritage ou partition inattendu/,
          retirer: [
            [
              "application",
              "alter table public.audit_events no inherit public.parent_derobe; drop table public.parent_derobe;",
            ],
          ],
        },
        {
          nom: "séquence liée à une colonne",
          poser: [
            [
              "application",
              "create sequence public.suite_derobee owned by public.audit_events.target_id",
            ],
          ],
          refus: /Séquence inattendue/,
          retirer: [["application", "drop sequence public.suite_derobee"]],
        },
        {
          nom: "type d'une colonne",
          poser: [
            [
              "application",
              `create domain public.d_json as jsonb;
               alter table public.audit_events alter column payload type public.d_json;`,
            ],
          ],
          refus:
            /Colonne « payload » de audit_events d'un type hors du système/,
          retirer: [
            [
              "application",
              "alter table public.audit_events alter column payload type jsonb; drop domain public.d_json;",
            ],
          ],
        },
        {
          nom: "collation d'une colonne",
          poser: [
            [
              "application",
              `create collation public.c_app (provider = libc, locale = 'C');
               alter table public.audit_events alter column target_type type text collate public.c_app;`,
            ],
          ],
          refus:
            /Colonne « target_type » de audit_events d'une collation hors du système/,
          retirer: [
            [
              "application",
              `alter table public.audit_events alter column target_type type text collate "default";
               drop collation public.c_app;`,
            ],
          ],
        },
        {
          nom: "valeur par défaut",
          poser: [
            [
              "application",
              `create function public.f_defaut() returns text language sql as $$ select 'x' $$;
               alter table public.audit_events alter column target_id set default public.f_defaut();`,
            ],
          ],
          refus: /dépend de « function public\.f_defaut\(\) »/,
          retirer: [
            [
              "application",
              "alter table public.audit_events alter column target_id drop default; drop function public.f_defaut();",
            ],
          ],
        },
        {
          nom: "contrainte de vérification",
          poser: [
            [
              "application",
              `create function public.f_verif(t text) returns boolean language sql immutable as $$ select true $$;
               alter table public.audit_events add constraint verif_derobee check (public.f_verif(event_type)) not valid;`,
            ],
          ],
          refus: /dépend de « function public\.f_verif\(text\) »/,
          retirer: [
            [
              "application",
              "alter table public.audit_events drop constraint verif_derobee; drop function public.f_verif(text);",
            ],
          ],
        },
        // La définition de la table elle-même, changée avec les seules fonctions du système.
        {
          nom: "table non journalisée",
          poser: [
            ["application", "alter table public.audit_events set unlogged"],
          ],
          refus: /n'est pas journalisée/,
          retirer: [
            ["application", "alter table public.audit_events set logged"],
          ],
        },
        {
          nom: "identité de réplique",
          poser: [
            [
              "application",
              "alter table public.audit_events replica identity nothing",
            ],
          ],
          refus: /identité de réplique/,
          retirer: [
            [
              "application",
              "alter table public.audit_events replica identity default",
            ],
          ],
        },
        {
          nom: "réglage de stockage",
          poser: [
            [
              "application",
              "alter table public.audit_events set (autovacuum_enabled = false)",
            ],
          ],
          refus: /Réglages de stockage inattendus sur audit_events \(/,
          retirer: [
            [
              "application",
              "alter table public.audit_events reset (autovacuum_enabled)",
            ],
          ],
        },
        {
          nom: "réglage de stockage de la table TOAST",
          poser: [
            [
              "application",
              "alter table public.audit_events set (toast.autovacuum_enabled = false)",
            ],
          ],
          refus: /Réglages de stockage inattendus sur la table TOAST/,
          retirer: [
            [
              "application",
              "alter table public.audit_events reset (toast.autovacuum_enabled)",
            ],
          ],
        },
        {
          nom: "valeur par défaut de created_at",
          poser: [
            [
              "application",
              "alter table public.audit_events alter column created_at set default now() - interval '3650 days'",
            ],
          ],
          refus:
            /La colonne « created_at » de audit_events n'est pas celle d'Escouade/,
          retirer: [
            [
              "application",
              "alter table public.audit_events alter column created_at set default now()",
            ],
          ],
        },
        {
          nom: "valeur par défaut constante de id",
          poser: [
            [
              "application",
              "alter table public.audit_events alter column id set default '00000000-0000-0000-0000-000000000000'::uuid",
            ],
          ],
          refus: /La colonne « id » de audit_events n'est pas celle d'Escouade/,
          retirer: [
            [
              "application",
              "alter table public.audit_events alter column id set default gen_random_uuid()",
            ],
          ],
        },
        {
          nom: "type de created_at",
          poser: [
            [
              "application",
              "alter table public.audit_events alter column created_at type timestamp without time zone",
            ],
          ],
          refus:
            /La colonne « created_at » de audit_events n'est pas celle d'Escouade/,
          retirer: [
            [
              "application",
              "alter table public.audit_events alter column created_at type timestamp with time zone",
            ],
          ],
        },
        {
          nom: "NOT NULL ajouté",
          poser: [
            [
              "application",
              "alter table public.audit_events alter column target_id set not null",
            ],
          ],
          refus:
            /La colonne « target_id » de audit_events n'est pas celle d'Escouade/,
          retirer: [
            [
              "application",
              "alter table public.audit_events alter column target_id drop not null",
            ],
          ],
        },
        {
          nom: "collation du système",
          poser: [
            [
              "application",
              `alter table public.audit_events alter column target_type type text collate "C"`,
            ],
          ],
          refus:
            /La colonne « target_type » de audit_events n'est pas celle d'Escouade/,
          retirer: [
            [
              "application",
              `alter table public.audit_events alter column target_type type text collate "default"`,
            ],
          ],
        },
        {
          nom: "colonne en plus",
          poser: [
            [
              "application",
              "alter table public.audit_events add column trace_derobee integer",
            ],
          ],
          refus:
            /La colonne « trace_derobee » de audit_events n'est pas celle d'Escouade/,
          retirer: [
            [
              "application",
              "alter table public.audit_events drop column trace_derobee",
            ],
          ],
        },
        {
          nom: "colonne en moins",
          poser: [
            [
              "application",
              "alter table public.audit_events drop column initiator_id",
            ],
          ],
          refus:
            /La colonne « initiator_id » de audit_events n'est pas celle d'Escouade/,
          retirer: [
            [
              "application",
              "alter table public.audit_events add column initiator_id text",
            ],
          ],
        },
        {
          nom: "contrainte de vérification du système",
          poser: [
            [
              "application",
              "alter table public.audit_events add constraint ck_trace check (event_type not like 'bot.%')",
            ],
          ],
          refus: /Contrainte inattendue sur audit_events : « ck_trace »/,
          retirer: [
            [
              "application",
              "alter table public.audit_events drop constraint ck_trace",
            ],
          ],
        },
        {
          nom: "contrainte d'unicité",
          poser: [
            [
              "application",
              "alter table public.audit_events add constraint uq_trace unique (event_type)",
            ],
          ],
          refus: /Contrainte inattendue sur audit_events : « uq_trace »/,
          retirer: [
            [
              "application",
              "alter table public.audit_events drop constraint uq_trace",
            ],
          ],
        },
        {
          nom: "clé primaire",
          poser: [
            [
              "application",
              `alter table public.audit_events drop constraint audit_events_pkey;
               alter table public.audit_events add constraint audit_events_pkey primary key (event_type);`,
            ],
          ],
          refus:
            /La clé primaire de audit_events n'est plus la colonne id seule/,
          retirer: [
            [
              "application",
              `alter table public.audit_events drop constraint audit_events_pkey;
               alter table public.audit_events add constraint audit_events_pkey primary key (id);`,
            ],
          ],
        },
        {
          nom: "index unique",
          poser: [
            [
              "application",
              "create unique index index_unique_derobe on public.audit_events (event_type)",
            ],
          ],
          refus:
            /L'index « index_unique_derobe » de audit_events n'est pas celui d'Escouade/,
          retirer: [["application", "drop index public.index_unique_derobe"]],
        },
        {
          // Une ligne d'environ 6 Ko dépasserait la taille d'une entrée B-tree.
          nom: "index qui porte payload",
          poser: [
            [
              "application",
              "create index index_charge on public.audit_events (event_type) include (payload)",
            ],
          ],
          refus:
            /L'index « index_charge » de audit_events n'est pas celui d'Escouade : « CREATE INDEX index_charge ON public\.audit_events USING btree \(event_type\) INCLUDE \(payload\) », au lieu de « aucun index de ce nom »/,
          retirer: [["application", "drop index public.index_charge"]],
        },
        {
          nom: "clé primaire qui porte payload",
          poser: [
            [
              "application",
              `alter table public.audit_events drop constraint audit_events_pkey;
               alter table public.audit_events add constraint audit_events_pkey primary key (id) include (payload);`,
            ],
          ],
          refus:
            /L'index « audit_events_pkey » de audit_events n'est pas celui d'Escouade : « CREATE UNIQUE INDEX audit_events_pkey ON public\.audit_events USING btree \(id\) INCLUDE \(payload\) »/,
          retirer: [
            [
              "application",
              `alter table public.audit_events drop constraint audit_events_pkey;
               alter table public.audit_events add constraint audit_events_pkey primary key (id);`,
            ],
          ],
        },
        {
          // Sans effet sur les lignes, refusé quand même : la règle est la liste exacte.
          nom: "index BRIN",
          poser: [
            [
              "application",
              "create index index_brin on public.audit_events using brin (created_at)",
            ],
          ],
          refus:
            /L'index « index_brin » de audit_events n'est pas celui d'Escouade/,
          retirer: [["application", "drop index public.index_brin"]],
        },
        {
          nom: "index en moins",
          poser: [
            ["application", "drop index public.audit_events_created_at_idx"],
          ],
          refus:
            /L'index « audit_events_created_at_idx » de audit_events n'est pas celui d'Escouade : « absent »/,
          retirer: [
            [
              "application",
              "create index audit_events_created_at_idx on public.audit_events using btree (created_at)",
            ],
          ],
        },
        {
          // Sans TOAST, toute ligne de plus de 8 Ko serait refusée.
          nom: "stockage de payload",
          poser: [
            [
              "application",
              "alter table public.audit_events alter column payload set storage plain",
            ],
          ],
          refus:
            /La colonne « payload » de audit_events n'est pas celle d'Escouade : « jsonb not null storage plain »/,
          retirer: [
            [
              "application",
              "alter table public.audit_events alter column payload set storage extended",
            ],
          ],
        },
        {
          nom: "publication de la table",
          poser: [
            [
              "application",
              "create publication publication_derobee for table public.audit_events (event_type) with (publish = 'insert')",
            ],
          ],
          refus: /La publication « publication_derobee » contient audit_events/,
          retirer: [["application", "drop publication publication_derobee"]],
        },
        {
          nom: "publication de toutes les tables",
          poser: [
            [
              "superutilisateur",
              "create publication publication_totale for all tables",
            ],
          ],
          refus: /La publication « publication_totale » contient audit_events/,
          retirer: [
            ["superutilisateur", "drop publication publication_totale"],
          ],
        },
        {
          nom: "publication du schéma",
          poser: [
            [
              "superutilisateur",
              "create publication publication_schema for tables in schema public",
            ],
          ],
          refus: /La publication « publication_schema » contient audit_events/,
          retirer: [
            ["superutilisateur", "drop publication publication_schema"],
          ],
        },
        {
          nom: "déclencheur d'événement",
          poser: [
            [
              "application",
              "create function public.f_evenement() returns event_trigger language plpgsql as $$ begin end $$",
            ],
            [
              "superutilisateur",
              "create event trigger evenement_derobe on ddl_command_start execute function public.f_evenement()",
            ],
          ],
          refus: /Déclencheur d'événement « evenement_derobe »/,
          retirer: [
            ["superutilisateur", "drop event trigger evenement_derobe"],
            ["application", "drop function public.f_evenement()"],
          ],
        },
      ];

      const proprietaireDuRegistre = async () => {
        const [table] = await site.superutilisateur<{ owner: string }[]>`
          select pg_get_userbyid(relowner) as owner from pg_class where oid = 'public.audit_events'::regclass
        `;
        return table?.owner;
      };

      try {
        for (const unCas of cas) {
          for (const [qui, commande] of unCas.poser)
            await sous[qui].unsafe(commande).simple();
          const message = await scriptRefuse(site.base.url, protection);
          expect({ cas: unCas.nom, message }).toEqual({
            cas: unCas.nom,
            message: expect.stringMatching(unCas.refus),
          });
          // Refusée, la procédure n'a rien changé.
          expect(await proprietaireDuRegistre()).toBe(site.compte);
          for (const [qui, commande] of unCas.retirer)
            await sous[qui].unsafe(commande).simple();
        }

        // La table rendue saine, la procédure passe : rien sur les colonnes d'Escouade n'est refusé.
        // Deux pièges de plus, qu'elle doit traverser sans y tomber :
        // - une fonction `format(text, text)` du compte, que PostgreSQL préférerait à celle du
        //   système si le script la cherchait dans `public` ;
        // - des droits sur des colonnes, donnés à un rôle dont le compte est membre.
        rolesEnVie.add(tiers);
        await site.superutilisateur.unsafe(`CREATE ROLE "${tiers}" NOLOGIN`);
        await site.superutilisateur.unsafe(
          `GRANT "${tiers}" TO "${site.compte}"`,
        );
        await application
          .unsafe(`
            create function public.format(text, text) returns text language plpgsql as $$
            begin raise exception 'piège : la fonction format du compte de l''application'; end $$;
            grant update (payload), references (id) on public.audit_events to "${tiers}";
          `)
          .simple();
        expect(await scriptRefuse(site.base.url, protection)).toBeNull();
        expect(await proprietaireDuRegistre()).toBe(site.proprietaire);
        // Relancée sur le registre protégé, elle passe encore : rien de ce qu'elle a posé ne la
        // fait refuser.
        expect(await scriptRefuse(site.base.url, protection)).toBeNull();

        const droits = await site.superutilisateur<
          { role: string; droit: string; garde: boolean }[]
        >`
          select role, droit,
                 has_any_column_privilege(role, 'public.audit_events', droit) as garde
          from unnest(${[site.compte, tiers]}::text[]) as role,
               unnest(array['UPDATE', 'REFERENCES']) as droit
          order by role, droit
        `;
        expect(droits.filter((ligne) => ligne.garde)).toEqual([]);
        expect(droits).toHaveLength(4);
        expect(
          await refus(
            application,
            "update public.audit_events set payload = '{}' where false",
          ),
        ).toMatch(/permission denied/);
      } finally {
        await application.end({ timeout: 5 });
      }
    } finally {
      await supprimerLesRoles([tiers]);
    }
  });

  test("l'export d'une période de plus de 5 000 lignes sort entier sous le compte de l'application, avec son empreinte", async () => {
    await using site = await instance();
    await proteger(site, "30");
    await site.superutilisateur`
      insert into audit_events (event_type, target_type, target_id, payload, created_at)
      select 'test.registre', 'registre549', lpad(n::text, 6, '0'), '{}'::jsonb,
             now() - make_interval(secs => n)
      from generate_series(1, 5321) as n
    `;
    const application = createDatabase(site.urlDuCompte, { max: 2 });
    try {
      const resumes: AuditExportSummary[] = [];
      const fichier = new Uint8Array(
        await new Response(
          auditExportStream(
            createAuditReader(application),
            { targetType: "registre549", limit: 500 },
            {
              onEnd: async (resume) => {
                resumes.push(resume);
                await createAuditStore(application).insert({
                  eventType: "audit.exported",
                  targetType: "audit_trail",
                  payload: { format: "csv", ...resume },
                });
              },
            },
          ),
        ).arrayBuffer(),
      );
      const lignes = new TextDecoder().decode(fichier).trim().split("\n");
      expect(lignes).toHaveLength(5321 + 1);
      expect(
        new Set(lignes.slice(1).map((row) => row.split(",")[0])).size,
      ).toBe(5321);
      const empreinte = new Bun.CryptoHasher("sha256")
        .update(fichier)
        .digest("hex");
      expect(resumes).toEqual([
        {
          complete: true,
          rows: 5321,
          bytes: fichier.byteLength,
          sha256: empreinte,
        },
      ]);
      const [inscrit] = await site.superutilisateur<
        { payload: { sha256: string; rows: number } }[]
      >`select payload from audit_events where event_type = 'audit.exported'`;
      expect(inscrit?.payload).toMatchObject({ sha256: empreinte, rows: 5321 });
    } finally {
      await application.$client.close();
    }
  });
});

test("une migration refusée au compte de l'application passe sous le superutilisateur, puis les deux scripts lui rendent ses tables (#1830)", async () => {
  await using site = await instance();
  await proteger(site, "30");
  await passerUneMigrationRefusee(
    site,
    { client: site.superutilisateur, compte: site.ancienCompte },
    "30",
  );
});

describe("sur une base gérée, sous le compte d'administration de l'hébergeur", () => {
  test("le compte d'administration, qui n'est pas superutilisateur, sépare le compte de l'application et protège le registre", async () => {
    await using site = await instance();
    const suffixe = randomBytes(5).toString("hex");
    const administrateur = `test549_adm_${suffixe}`;
    const motDePasseAdmin = randomBytes(16).toString("hex");
    const admin = postgres(administration.href, { max: 1, onnotice: () => {} });
    try {
      rolesEnVie.add(administrateur);
      await admin.unsafe(
        `CREATE ROLE "${administrateur}" LOGIN CREATEROLE CREATEDB PASSWORD '${motDePasseAdmin}'`,
      );
    } finally {
      await admin.end({ timeout: 5 });
    }
    // Comme chez un hébergeur : la base et tout ce qu'elle contient sont au compte d'administration,
    // et l'application se connecte sous ce compte. `compte-application.sql` le fait ici, sa
    // vérification de CREATEROLE retirée, puisque c'est justement le cas de ce compte.
    await site.superutilisateur.unsafe(
      `ALTER DATABASE "${site.base.name}" OWNER TO "${administrateur}"`,
    );
    await site.superutilisateur
      .unsafe(
        (
          await script("compte-application.sql", {
            compte_application: administrateur,
            ancien_compte: site.ancienCompte,
          })
        ).replace(
          "IF (SELECT rolsuper OR rolcreaterole OR NOT rolcanlogin",
          "IF (SELECT rolsuper OR NOT rolcanlogin",
        ),
      )
      .simple();
    // `instance()` a créé les deux rôles ; chez l'hébergeur, le compte d'administration les crée.
    await supprimerLesRoles([site.compte, site.proprietaire]);

    const urlAdmin = new URL(site.base.url);
    urlAdmin.username = administrateur;
    urlAdmin.password = motDePasseAdmin;
    const sousAdmin = postgres(urlAdmin.href, { max: 1, onnotice: () => {} });
    try {
      // Le SQL du guide (docs/guide/rssi.md, « Protéger le registre », base gérée), le mot de passe
      // donné à la création : le guide le fait taper à `\password`, une commande de `psql`.
      rolesEnVie.add(site.compte);
      rolesEnVie.add(site.proprietaire);
      await sousAdmin
        .unsafe(`
          CREATE ROLE "${site.compte}" LOGIN PASSWORD '${site.motDePasse}';
          GRANT "${site.compte}" TO CURRENT_USER;
          CREATE ROLE "${site.proprietaire}" NOLOGIN;
          GRANT "${site.proprietaire}" TO CURRENT_USER;
        `)
        .simple();
      await sousAdmin
        .unsafe(
          await script("compte-application.sql", {
            compte_application: site.compte,
            ancien_compte: administrateur,
          }),
        )
        .simple();
      await sousAdmin
        .unsafe(
          await script("proteger.sql", {
            compte_application: site.compte,
            proprietaire_registre: site.proprietaire,
            conservation_jours: "90",
          }),
        )
        .simple();
      await passerUneMigrationRefusee(
        site,
        { client: sousAdmin, compte: administrateur },
        "90",
      );
    } finally {
      await sousAdmin.end({ timeout: 5 });
    }

    const application = postgres(site.urlDuCompte, {
      max: 1,
      onnotice: () => {},
    });
    try {
      await ligne(application, 0, "ajoutee");
      for (const commande of [
        "delete from audit_events",
        "alter table audit_events disable trigger all",
        "drop trigger audit_events_append_only on audit_events",
      ])
        expect(await refus(application, commande)).toMatch(
          /permission denied|must be owner/,
        );
      await applyMigrations(application, MIGRATIONS);
    } finally {
      await application.end({ timeout: 5 });
    }
    const lecture = createDatabase(site.urlDuCompte, { max: 1 });
    try {
      expect(await lireProtectionDuRegistre(lecture)).toMatchObject({
        protege: true,
        proprietaire: site.proprietaire,
        conservation: { jours: 90 },
      });
    } finally {
      await lecture.$client.close();
    }
    // Le compte d'administration part dans l'`afterAll`, après la base et les deux rôles.
  });
});

describe("le script de l'image tout-en-un (EMBEDDED_POSTGRES=on)", () => {
  test("crée le compte de l'application, protège le registre, et n'écrit le mot de passe qu'après", async () => {
    await using site = await instance();
    const dossier = await mkdtemp(join(tmpdir(), "registre549-"));
    try {
      const psql = join(dossier, "psql");
      await writeFile(
        psql,
        `#!/bin/sh\nexec "${process.execPath}" "${PSQL_FACTICE}" "$@"\n`,
      );
      await chmod(psql, 0o755);
      const motDePasseDuSuper = join(dossier, "pgpassword");
      await writeFile(motDePasseDuSuper, decodeURIComponent(serveur.password));
      const motDePasseDuCompte = join(dossier, "pgpassword-application");
      const journal = join(dossier, "appels");
      // Le compte de l'application, créé par le script : celui de `instance()` n'est pas le sien.
      await supprimerLesRoles([site.compte]);
      rolesEnVie.add(site.compte);

      const lancer = (argument: string) =>
        Bun.spawnSync(["sh", AIDE, argument], {
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: process.env.HOME ?? tmpdir(),
            REGISTRE_PSQL: psql,
            REGISTRE_PW_FILE: motDePasseDuSuper,
            REGISTRE_APP_PW_FILE: motDePasseDuCompte,
            REGISTRE_SQL_DIR: SCRIPTS,
            REGISTRE_HOTE: serveur.hostname,
            REGISTRE_PORT: serveur.port || "5432",
            REGISTRE_BASE: site.base.name,
            REGISTRE_SUPERUTILISATEUR: site.ancienCompte,
            REGISTRE_COMPTE: site.compte,
            REGISTRE_PROPRIETAIRE: site.proprietaire,
            PSQL_FACTICE_JOURNAL: journal,
          },
        });

      // Une durée qui n'en est pas une : rien ne part.
      for (const mauvais of ["0", "30j", "", "-1"]) {
        const essai = lancer(mauvais);
        expect(essai.exitCode).toBe(2);
      }
      expect(await stat(motDePasseDuCompte).catch(() => null)).toBeNull();

      const passage = lancer("30");
      expect(passage.stderr.toString()).not.toContain("psql:");
      expect(passage.exitCode).toBe(0);
      const motDePasse = (await readFile(motDePasseDuCompte, "utf8")).trim();
      expect(motDePasse).toMatch(/^[0-9a-f]{64}$/);
      expect((await stat(motDePasseDuCompte)).mode & 0o077).toBe(0);
      // Le mot de passe n'est passé à aucun `psql` en argument.
      expect(await readFile(journal, "utf8")).not.toContain(motDePasse);

      const url = new URL(site.base.url);
      url.username = site.compte;
      url.password = motDePasse;
      const application = createDatabase(url.href, { max: 1 });
      try {
        expect(await lireProtectionDuRegistre(application)).toMatchObject({
          protege: true,
          compte: site.compte,
          proprietaire: site.proprietaire,
          conservation: { jours: 30 },
        });
      } finally {
        await application.$client.close();
      }

      // Relancé, il garde le même mot de passe et change la durée.
      expect(lancer("illimitee").exitCode).toBe(0);
      expect((await readFile(motDePasseDuCompte, "utf8")).trim()).toBe(
        motDePasse,
      );
      const encore = createDatabase(url.href, { max: 1 });
      try {
        expect((await lireProtectionDuRegistre(encore)).conservation).toEqual({
          jours: null,
        });
      } finally {
        await encore.$client.close();
      }
    } finally {
      await rm(dossier, { recursive: true, force: true });
    }
  });
});
