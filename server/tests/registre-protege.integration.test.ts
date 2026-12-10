// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  chmod,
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
import { applyMigrations } from "../src/db/apply-migrations";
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

    // Un déclencheur posé par le compte de l'application quand il possédait la table.
    await site.superutilisateur
      .unsafe(`
        create function public.porte_derobee() returns trigger language plpgsql as $$ begin return old; end $$;
        create trigger porte_derobee before delete on audit_events for each row execute function public.porte_derobee();
      `)
      .simple();
    expect(
      await scriptRefuse(
        site.base.url,
        await script("proteger.sql", {
          compte_application: site.compte,
          proprietaire_registre: site.proprietaire,
          conservation_jours: "30",
        }),
      ),
    ).toMatch(/Déclencheur inattendu.*porte_derobee/);
    const [table] = await site.superutilisateur<{ owner: string }[]>`
      select pg_get_userbyid(relowner) as owner from pg_class where oid = 'public.audit_events'::regclass
    `;
    expect(table?.owner).toBe(site.ancienCompte);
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
      // Le SQL du guide (docs/guide/rssi.md, « Protéger le registre », base gérée).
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
