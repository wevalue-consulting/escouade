// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#390) : le rechiffrement de ce qui reste en version 1, contre une vraie base.
 *
 * Chaque test pose ses valeurs dans un schéma à lui, dont les tables sont des copies de celles du
 * serveur (`like … including all`), et le script s'y connecte par `search_path` : les comptes du bilan
 * sont exacts, quelles que soient les lignes que d'autres suites laissent dans `public`. Les valeurs de
 * version 1 sont écrites par l'ancien code (`legacyEnvelope`, recopié dans `tests/support`), jamais
 * par celui qu'on vérifie. Elles se relisent ensuite par les chemins de lecture du serveur.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
  encryptSsoConfig,
  ssoConfigPlace,
} from "../src/auth/encrypt-sso-config";
import {
  createCredentialStore,
  credentialPlace,
  decryptCredentialForUse,
  decryptSecret,
  envelopeVersion,
  sealCredential,
} from "../src/credentials";
import { createDatabase, type Database } from "../src/db/client";
import {
  credentials,
  recorderConnectCodes,
  recorderConnections,
  savedLogins,
  ssoProviders,
} from "../src/db/schema";
import { savedLoginPlace } from "../src/passwords/service";
import {
  type Bilan,
  LectureRefuseeError,
  PLACES_DU_RECHIFFREMENT,
  type PlaceDuRechiffrement,
  rechiffrerLaVersion1,
  sourcesDuRechiffrement,
} from "../src/rechiffrement-v1";
import { organizationSessionPlace } from "../src/recorder/wiring";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { legacyEnvelope } from "./support/enveloppe-v1";

const CLE = Buffer.alloc(32, 7).toString("base64");
const AUTRE_CLE = Buffer.alloc(32, 8).toString("base64");
/** Une clé sous laquelle rien de ce que pose ce fichier n'a été chiffré. */
const CLE_ETRANGERE = Buffer.alloc(32, 9).toString("base64");
const SERVER = join(import.meta.dir, "..");
const SCRIPT = join(SERVER, "scripts", "rechiffrer-v1.ts");

const TABLES = [
  "credentials",
  "sso_providers",
  "saved_logins",
  "recorder_connect_codes",
  "recorder_connections",
] as const;

const SCHEMA = `rechiffrement_v1_${randomUUID().replaceAll("-", "")}`;
const admin = createDatabase(testDatabaseUrl(), TEST_POOL);
let database: Database;

/** L'adresse de la base de test, ses tables lues dans le schéma de ce fichier. */
function adresseDuSchema(): string {
  const url = new URL(testDatabaseUrl());
  url.searchParams.set("search_path", SCHEMA);
  return url.toString();
}

beforeAll(async () => {
  await admin.execute(sql.raw(`create schema "${SCHEMA}"`));
  for (const table of TABLES) {
    await admin.execute(
      sql.raw(
        `create table "${SCHEMA}"."${table}" (like public."${table}" including all)`,
      ),
    );
  }
  database = createDatabase(adresseDuSchema(), TEST_POOL);
});

beforeEach(async () => {
  await admin.execute(
    sql.raw(
      `truncate ${TABLES.map((table) => `"${SCHEMA}"."${table}"`).join(", ")}`,
    ),
  );
});

afterAll(async () => {
  await database.$client.close();
  await admin.execute(sql.raw(`drop schema "${SCHEMA}" cascade`));
  await admin.$client.close();
});

const unique = () => randomUUID().slice(0, 8);

/** Ce que le passage doit relire à l'identique, et les places de chaque valeur. */
type Jeu = Awaited<ReturnType<typeof poserLaVersion1>>;

/**
 * Une valeur de version 1 dans chaque table et champ, une ligne révoquée du coffre, une valeur déjà
 * en version 2, et deux valeurs que le serveur ne lit pas : une enveloppe d'une autre clé dans le
 * coffre, un jeton recopié dans la configuration d'un fournisseur SSO.
 */
async function poserLaVersion1() {
  const n = unique();
  const clairs = {
    vivante: `cle-de-modele-${n}`,
    revoquee: `ancien-jeton-${n}`,
    dejaLiee: `deja-liee-${n}`,
    autreCle: `sous-une-autre-cle-${n}`,
    oidc: JSON.stringify({
      clientId: `client-${n}`,
      clientSecret: `secret-oidc-${n}`,
      discoveryEndpoint:
        "https://idp.example.test/.well-known/openid-configuration",
    }),
    saml: JSON.stringify({
      entryPoint: "https://idp.example.test/saml",
      cert: `certificat-${n}`,
    }),
    ecraseeAvant: JSON.stringify({
      clientId: `client-ecrase-${n}`,
      clientSecret: `ancien-secret-ecrase-${n}`,
      discoveryEndpoint:
        "https://idp.example.test/.well-known/openid-configuration",
    }),
    ecraseeEnClair: `nouveau-secret-ecrase-${n}`,
    jetonRecopie: `jeton-recopie-${n}`,
    motDePasse: `mot-de-passe-${n}`,
    sessionCode: `session-du-code-${n}`,
    sessionConnexion: `session-de-la-connexion-${n}`,
  };

  const ids = {
    vivante: randomUUID(),
    revoquee: randomUUID(),
    autreCle: randomUUID(),
  };
  const dejaLiee = await sealCredential(CLE, clairs.dejaLiee);
  const coffre = {
    kind: "model" as const,
    provider: "openai",
    metadata: {},
  };
  await database.insert(credentials).values([
    {
      ...coffre,
      id: ids.vivante,
      keyId: `vivante-${n}`,
      encryptedValue: await legacyEnvelope(CLE, clairs.vivante),
    },
    {
      ...coffre,
      id: ids.revoquee,
      keyId: `vivante-${n}`,
      encryptedValue: await legacyEnvelope(CLE, clairs.revoquee),
      revokedAt: new Date(),
    },
    {
      ...coffre,
      id: dejaLiee.id,
      keyId: `deja-liee-${n}`,
      encryptedValue: dejaLiee.encryptedValue,
    },
    {
      ...coffre,
      id: ids.autreCle,
      keyId: `autre-cle-${n}`,
      encryptedValue: await legacyEnvelope(AUTRE_CLE, clairs.autreCle),
    },
  ]);

  // L'enveloppe que l'ancien `/sso/update-provider` écrasait : la mise à jour en clair à côté.
  const ecrasee = JSON.stringify({
    ...JSON.parse(await legacyEnvelope(CLE, clairs.ecraseeAvant)),
    clientId: `client-ecrase-${n}`,
    clientSecret: clairs.ecraseeEnClair,
  });
  const fournisseurs = {
    oidc: `oidc-${n}`,
    saml: `saml-${n}`,
    ecrasee: `ecrasee-${n}`,
    recopie: `recopie-${n}`,
  };
  const fournisseur = (providerId: string) => ({
    id: `sso-${providerId}`,
    issuer: "https://idp.example.test",
    providerId,
    domain: `${providerId}.example.test`,
  });
  await database.insert(ssoProviders).values([
    {
      ...fournisseur(fournisseurs.oidc),
      oidcConfig: await legacyEnvelope(CLE, clairs.oidc),
    },
    {
      ...fournisseur(fournisseurs.saml),
      samlConfig: await legacyEnvelope(CLE, clairs.saml),
    },
    { ...fournisseur(fournisseurs.ecrasee), oidcConfig: ecrasee },
    {
      ...fournisseur(fournisseurs.recopie),
      oidcConfig: await legacyEnvelope(CLE, clairs.jetonRecopie),
    },
  ]);

  const login = {
    id: `login-${n}`,
    ownerUserId: `personne-${n}`,
    origin: "https://site.example.test",
    username: `agent-${n}`,
  };
  await database.insert(savedLogins).values({
    ...login,
    encryptedPassword: await legacyEnvelope(CLE, clairs.motDePasse),
  });

  const recorder = {
    userId: `personne-recorder-${n}`,
    codeHash: `empreinte-${n}`,
    connexion: `connexion-${n}`,
  };
  await database.insert(recorderConnectCodes).values({
    codeHash: recorder.codeHash,
    userId: recorder.userId,
    via: "web",
    organizationSession: await legacyEnvelope(CLE, clairs.sessionCode),
    expiresAt: new Date(Date.now() + 60_000),
  });
  await database.insert(recorderConnections).values({
    id: recorder.connexion,
    userId: recorder.userId,
    tokenHash: `jeton-${n}`,
    label: "Recorder",
    via: "web",
    extensionId: "extension",
    installId: `installation-${n}`,
    organizationSession: await legacyEnvelope(CLE, clairs.sessionConnexion),
  });

  return { clairs, ids, dejaLiee, fournisseurs, login, recorder, ecrasee };
}

/** Chaque valeur chiffrée du schéma, par sa place et sa ligne. */
async function instantane(): Promise<Record<string, string | null>> {
  const valeurs: Record<string, string | null> = {};
  for (const ligne of await database.select().from(credentials))
    valeurs[`credentials/${ligne.id}`] = ligne.encryptedValue;
  for (const ligne of await database.select().from(ssoProviders)) {
    valeurs[`oidc/${ligne.providerId}`] = ligne.oidcConfig;
    valeurs[`saml/${ligne.providerId}`] = ligne.samlConfig;
  }
  for (const ligne of await database.select().from(savedLogins))
    valeurs[`login/${ligne.id}`] = ligne.encryptedPassword;
  for (const ligne of await database.select().from(recorderConnectCodes))
    valeurs[`code/${ligne.codeHash}`] = ligne.organizationSession;
  for (const ligne of await database.select().from(recorderConnections))
    valeurs[`connexion/${ligne.id}`] = ligne.organizationSession;
  return valeurs;
}

function comptes(
  partiels: Partial<
    Record<
      PlaceDuRechiffrement,
      Partial<Bilan["comptes"][PlaceDuRechiffrement]>
    >
  >,
): Bilan["comptes"] {
  return Object.fromEntries(
    PLACES_DU_RECHIFFREMENT.map((place) => [
      place,
      {
        reecrites: 0,
        version2: 0,
        autres: 0,
        illisibles: 0,
        echecs: 0,
        changees: 0,
        ...partiels[place],
      },
    ]),
  ) as Bilan["comptes"];
}

/** Ce que le premier passage doit dire du jeu posé par `poserLaVersion1`. */
const PREMIER_PASSAGE = comptes({
  "credentials.encrypted_value": { reecrites: 1, version2: 1, illisibles: 1 },
  "credentials.encrypted_value (lignes révoquées)": { reecrites: 1 },
  "sso_providers.oidc_config": { reecrites: 2, illisibles: 1 },
  "sso_providers.saml_config": { reecrites: 1 },
  "saved_logins.encrypted_password": { reecrites: 1 },
  "recorder_connect_codes.organization_session": { reecrites: 1 },
  "recorder_connections.organization_session": { reecrites: 1 },
});

function signalementsAttendus(jeu: Jeu) {
  return [
    {
      place: "credentials.encrypted_value",
      ligne: `id=${jeu.ids.autreCle}`,
      raison: "decrypt-failed",
    },
    {
      place: "sso_providers.oidc_config",
      ligne: `provider_id=${jeu.fournisseurs.recopie}`,
      raison: "not-a-config",
    },
  ];
}

/** La configuration d'un fournisseur, lue comme le serveur la lit : par l'adaptateur enveloppé. */
async function configurationLue(providerId: string) {
  const [ligne] = await database
    .select()
    .from(ssoProviders)
    .where(sql`${ssoProviders.providerId} = ${providerId}`);
  const factice = async (_data: unknown) => ligne;
  const adaptateur = encryptSsoConfig(
    () => ({
      create: factice,
      update: factice,
      findOne: factice,
      findMany: async () => [ligne],
    }),
    CLE,
  )({});
  return (await adaptateur.findOne({ model: "ssoProvider" } as never)) as {
    oidcConfig: string | null;
    samlConfig: string | null;
  };
}

async function valeur(cle: string): Promise<string> {
  const lue = (await instantane())[cle];
  if (typeof lue !== "string") throw new Error(`${cle} : pas de valeur`);
  return lue;
}

describe("le rechiffrement de la version 1 (#390)", () => {
  test("une base qui a des valeurs de version 1 dans chaque table en sort en version 2, chacune relue à l'identique à sa place", async () => {
    const jeu = await poserLaVersion1();
    const avant = await instantane();

    // Des paquets de deux lignes : le coffre et les fournisseurs en ont quatre chacun.
    const bilan = await rechiffrerLaVersion1(database, CLE, {
      taillePaquet: 2,
    });

    expect(bilan.comptes).toEqual(PREMIER_PASSAGE);
    expect(bilan.signalements).toHaveLength(2);
    expect(bilan.signalements).toEqual(
      expect.arrayContaining(signalementsAttendus(jeu)),
    );

    const apres = await instantane();
    // Ce qui ne se lit pas, et ce qui était déjà lié, reste tel quel.
    expect(apres[`credentials/${jeu.ids.autreCle}`]).toBe(
      avant[`credentials/${jeu.ids.autreCle}`],
    );
    expect(apres[`oidc/${jeu.fournisseurs.recopie}`]).toBe(
      avant[`oidc/${jeu.fournisseurs.recopie}`],
    );
    expect(apres[`credentials/${jeu.dejaLiee.id}`]).toBe(
      jeu.dejaLiee.encryptedValue,
    );
    // Tout le reste est en version 2.
    const relues = Object.entries(apres).filter(
      ([cle, lue]) =>
        lue !== null &&
        cle !== `credentials/${jeu.ids.autreCle}` &&
        cle !== `oidc/${jeu.fournisseurs.recopie}`,
    );
    expect(relues).toHaveLength(9);
    for (const [cle, lue] of relues) {
      expect({ cle, version: envelopeVersion(lue as string) }).toEqual({
        cle,
        version: 2,
      });
    }

    // Le coffre, par la lecture du serveur ; la ligne révoquée, à sa place.
    const coffre = createCredentialStore(database);
    expect(await decryptCredentialForUse(CLE, coffre, jeu.ids.vivante)).toBe(
      jeu.clairs.vivante,
    );
    const revoquee = await valeur(`credentials/${jeu.ids.revoquee}`);
    expect(
      await decryptSecret(CLE, revoquee, credentialPlace(jeu.ids.revoquee)),
    ).toBe(jeu.clairs.revoquee);
    // Liée à sa ligne : recopiée dans la ligne vivante de la même clé, elle ne se lit plus.
    await expect(
      decryptSecret(CLE, revoquee, credentialPlace(jeu.ids.vivante)),
    ).rejects.toThrow();

    // Les configurations SSO, par l'adaptateur du serveur.
    expect((await configurationLue(jeu.fournisseurs.oidc)).oidcConfig).toBe(
      jeu.clairs.oidc,
    );
    expect((await configurationLue(jeu.fournisseurs.saml)).samlConfig).toBe(
      jeu.clairs.saml,
    );
    // L'enveloppe écrasée se lit comme la mise à jour qu'elle portait, son propre secret compris.
    expect(
      JSON.parse(
        (await configurationLue(jeu.fournisseurs.ecrasee)).oidcConfig ?? "",
      ),
    ).toEqual({
      ...JSON.parse(jeu.clairs.ecraseeAvant),
      clientSecret: jeu.clairs.ecraseeEnClair,
    });
    // Liée à son fournisseur et à sa colonne.
    await expect(
      decryptSecret(
        CLE,
        await valeur(`oidc/${jeu.fournisseurs.oidc}`),
        ssoConfigPlace("oidcConfig", jeu.fournisseurs.saml),
      ),
    ).rejects.toThrow();
    await expect(
      decryptSecret(
        CLE,
        await valeur(`saml/${jeu.fournisseurs.saml}`),
        ssoConfigPlace("oidcConfig", jeu.fournisseurs.saml),
      ),
    ).rejects.toThrow();

    // Le mot de passe, à la clé unique de sa ligne.
    const place = savedLoginPlace(
      jeu.login.ownerUserId,
      jeu.login.origin,
      jeu.login.username,
    );
    const motDePasse = await valeur(`login/${jeu.login.id}`);
    expect(await decryptSecret(CLE, motDePasse, place)).toBe(
      jeu.clairs.motDePasse,
    );
    await expect(
      decryptSecret(CLE, motDePasse, {
        ...place,
        row: [jeu.login.ownerUserId, jeu.login.origin, "quelqu-un-d-autre"],
      }),
    ).rejects.toThrow();

    // Les deux sessions du Recorder, à la personne.
    for (const [cle, clair] of [
      [`code/${jeu.recorder.codeHash}`, jeu.clairs.sessionCode],
      [`connexion/${jeu.recorder.connexion}`, jeu.clairs.sessionConnexion],
    ] as const) {
      const session = await valeur(cle);
      expect(
        await decryptSecret(
          CLE,
          session,
          organizationSessionPlace(jeu.recorder.userId),
        ),
      ).toBe(clair);
      await expect(
        decryptSecret(CLE, session, organizationSessionPlace("une-autre")),
      ).rejects.toThrow();
    }
  });

  test("une seconde passe ne change rien", async () => {
    const jeu = await poserLaVersion1();
    await rechiffrerLaVersion1(database, CLE);
    const apresLaPremiere = await instantane();

    const seconde = await rechiffrerLaVersion1(database, CLE, {
      taillePaquet: 2,
    });

    expect(seconde.comptes).toEqual(
      comptes({
        "credentials.encrypted_value": { version2: 2, illisibles: 1 },
        "credentials.encrypted_value (lignes révoquées)": { version2: 1 },
        "sso_providers.oidc_config": { version2: 2, illisibles: 1 },
        "sso_providers.saml_config": { version2: 1 },
        "saved_logins.encrypted_password": { version2: 1 },
        "recorder_connect_codes.organization_session": { version2: 1 },
        "recorder_connections.organization_session": { version2: 1 },
      }),
    );
    expect(seconde.signalements).toEqual(
      expect.arrayContaining(signalementsAttendus(jeu)),
    );
    expect(await instantane()).toEqual(apresLaPremiere);
  });

  test("à l'essai, chaque valeur est comptée comme elle le serait, et rien n'est écrit", async () => {
    const jeu = await poserLaVersion1();
    const avant = await instantane();

    const bilan = await rechiffrerLaVersion1(database, CLE, { essai: true });

    expect(bilan.essai).toBe(true);
    expect(bilan.comptes).toEqual(PREMIER_PASSAGE);
    expect(bilan.signalements).toEqual(
      expect.arrayContaining(signalementsAttendus(jeu)),
    );
    expect(await instantane()).toEqual(avant);
  });

  test("sous une autre clé, rien ne se lit et rien n'est écrit", async () => {
    await poserLaVersion1();
    const avant = await instantane();

    const bilan = await rechiffrerLaVersion1(database, CLE_ETRANGERE);

    expect(
      Object.values(bilan.comptes).reduce(
        (total, compte) => total + compte.reecrites,
        0,
      ),
    ).toBe(0);
    // Les dix valeurs de version 1, chacune signalée.
    expect(bilan.signalements.map((signalement) => signalement.raison)).toEqual(
      Array(10).fill("decrypt-failed"),
    );
    expect(await instantane()).toEqual(avant);
  });

  test("une valeur n'est écrite que si sa colonne garde encore celle qui a été lue", async () => {
    await poserLaVersion1();
    const avant = await instantane();
    let essayees = 0;

    for (const source of sourcesDuRechiffrement(database)) {
      for (const ligne of await source.paquet(null, 10)) {
        for (const lue of ligne.valeurs) {
          if (lue.valeur === null) continue;
          essayees += 1;
          expect({
            place: lue.place,
            ecrite: await lue.ecrire(`autre-${lue.valeur}`, "remplacee"),
          }).toEqual({ place: lue.place, ecrite: false });
        }
      }
    }

    expect(essayees).toBe(11);
    expect(await instantane()).toEqual(avant);
  });

  test("une écriture refusée par la base est signalée par sa place et son code, et le passage continue", async () => {
    const jeu = await poserLaVersion1();
    await admin.execute(
      sql.raw(`
        create function "${SCHEMA}".refuser() returns trigger language plpgsql as $$
        begin raise exception 'écriture refusée par le test'; end $$;
        create trigger refuser before update on "${SCHEMA}".saved_logins
          for each row execute function "${SCHEMA}".refuser();
      `),
    );
    const avant = await valeur(`login/${jeu.login.id}`);
    try {
      const bilan = await rechiffrerLaVersion1(database, CLE);

      expect(bilan.comptes["saved_logins.encrypted_password"]).toMatchObject({
        reecrites: 0,
        echecs: 1,
      });
      expect(bilan.signalements).toContainEqual({
        place: "saved_logins.encrypted_password",
        ligne: `id=${jeu.login.id}`,
        raison: "write-failed P0001",
      });
      // La table d'après est passée quand même.
      expect(
        bilan.comptes["recorder_connections.organization_session"].reecrites,
      ).toBe(1);
      expect(await valeur(`login/${jeu.login.id}`)).toBe(avant);
    } finally {
      await admin.execute(
        sql.raw(`drop function "${SCHEMA}".refuser() cascade`),
      );
    }
  });

  test("une table qui ne se lit pas arrête le passage, nommée avec son code seul ; ce qui est réécrit l'est", async () => {
    const jeu = await poserLaVersion1();
    await admin.execute(
      sql.raw(
        `alter table "${SCHEMA}".recorder_connections rename to recorder_connections_ailleurs`,
      ),
    );
    try {
      const passage = rechiffrerLaVersion1(database, CLE);
      await expect(passage).rejects.toBeInstanceOf(LectureRefuseeError);
      await expect(passage).rejects.toThrow(
        "La lecture de recorder_connections a échoué (42P01).",
      );
      const [vivante] = await database
        .select({ valeur: credentials.encryptedValue })
        .from(credentials)
        .where(sql`${credentials.id} = ${jeu.ids.vivante}`);
      expect(envelopeVersion(vivante?.valeur ?? "")).toBe(2);
    } finally {
      await admin.execute(
        sql.raw(
          `alter table "${SCHEMA}".recorder_connections_ailleurs rename to recorder_connections`,
        ),
      );
    }
  });
});

/**
 * La requête de comptage du guide du RSSI (« Les valeurs chiffrées et leur place »), telle qu'elle y
 * est écrite, lancée sur le schéma de ce fichier : place, format, nombre.
 */
async function comptesDuGuide(): Promise<[string, string, number][]> {
  const guide = readFileSync(
    join(SERVER, "..", "docs", "guide", "rssi.md"),
    "utf8",
  );
  const section = guide.indexOf(
    "**Compter les enveloppes de chaque format, sans afficher de valeur.**",
  );
  const debut = guide.indexOf("```sql\n", section) + "```sql\n".length;
  const requete = guide.slice(debut, guide.indexOf("```", debut));
  expect(section).toBeGreaterThan(0);
  const lignes = (await database.execute(sql.raw(requete))) as unknown as {
    place: string;
    format: string;
    count: string | number;
  }[];
  return [...lignes].map((ligne) => [
    ligne.place,
    ligne.format,
    Number(ligne.count),
  ]);
}

/** Le script lancé comme l'exploitant le lance, sur le schéma de ce fichier. */
function lancer(
  cle: string,
  options: string[] = [],
): { status: number | null; sortie: string } {
  const run = spawnSync(process.execPath, [SCRIPT, ...options], {
    cwd: SERVER,
    encoding: "utf8",
    env: {
      ...process.env,
      DATABASE_URL: adresseDuSchema(),
      KEY_ENCRYPTION_KEY: cle,
    },
    timeout: 60_000,
  });
  return { status: run.status, sortie: `${run.stdout}${run.stderr}` };
}

/** Les morceaux d'une enveloppe qui ne doivent jamais sortir : son vecteur et son texte chiffré. */
function morceaux(valeur: string | null): string[] {
  if (!valeur) return [];
  try {
    const { iv, ciphertext } = JSON.parse(valeur);
    return [iv, ciphertext].filter(
      (morceau): morceau is string => typeof morceau === "string",
    );
  } catch {
    return [valeur];
  }
}

describe("le script de rechiffrement (#390)", () => {
  test("sa sortie dit les comptes et les places, et ne contient ni valeur, ni enveloppe, ni clé", async () => {
    const jeu = await poserLaVersion1();
    // Une écriture refusée aussi : le message du pilote porterait l'instruction et ses valeurs.
    await admin.execute(
      sql.raw(`
        create function "${SCHEMA}".refuser() returns trigger language plpgsql as $$
        begin raise exception 'écriture refusée par le test'; end $$;
        create trigger refuser before update on "${SCHEMA}".saved_logins
          for each row execute function "${SCHEMA}".refuser();
      `),
    );
    const avant = Object.values(await instantane());
    let premier: { status: number | null; sortie: string };
    let essai: { status: number | null; sortie: string };
    try {
      essai = lancer(CLE, ["--essai"]);
      premier = lancer(CLE);
    } finally {
      await admin.execute(
        sql.raw(`drop function "${SCHEMA}".refuser() cascade`),
      );
    }
    const apres = Object.values(await instantane());

    expect(essai.status).toBe(1);
    expect(essai.sortie).toContain("à l'essai : rien n'est écrit");
    expect(essai.sortie).toContain(
      "saved_logins.encrypted_password : 1 à réécrire en version 2, 0 déjà en version 2\n",
    );

    expect(premier.status).toBe(1);
    expect(premier.sortie).toContain(
      "credentials.encrypted_value : 1 réécrite en version 2, 1 déjà en version 2, 1 illisible\n",
    );
    expect(premier.sortie).toContain(
      "credentials.encrypted_value (lignes révoquées) : 1 réécrite en version 2, 0 déjà en version 2\n",
    );
    expect(premier.sortie).toContain(
      "sso_providers.oidc_config : 2 réécrites en version 2, 0 déjà en version 2, 1 illisible\n",
    );
    expect(premier.sortie).toContain(
      "saved_logins.encrypted_password : 0 réécrite en version 2, 0 déjà en version 2, 1 échec d'écriture\n",
    );
    expect(premier.sortie).toContain(
      `Laissée en version 1 : credentials.encrypted_value, id=${jeu.ids.autreCle} (decrypt-failed).\n`,
    );
    expect(premier.sortie).toContain(
      `Laissée en version 1 : sso_providers.oidc_config, provider_id=${jeu.fournisseurs.recopie} (not-a-config).\n`,
    );
    expect(premier.sortie).toContain(
      `Laissée en version 1 : saved_logins.encrypted_password, id=${jeu.login.id} (write-failed P0001).\n`,
    );
    expect(premier.sortie).toContain(
      "Total : 7 réécrites, 2 illisibles, 1 échec d'écriture, 0 changée entre-temps.\n",
    );

    const secrets = [
      CLE,
      AUTRE_CLE,
      CLE_ETRANGERE,
      ...Object.values(jeu.clairs),
      jeu.ecrasee,
      ...[...avant, ...apres].flatMap(morceaux),
    ];
    // Le contrôle lui-même : chaque secret est assez long pour ne pas se trouver par hasard.
    expect(secrets.every((secret) => secret.length >= 12)).toBe(true);
    for (const sortie of [essai.sortie, premier.sortie]) {
      for (const secret of secrets) {
        expect({ secret, cite: sortie.includes(secret) }).toEqual({
          secret,
          cite: false,
        });
      }
    }
  });

  test("relancé sans rien d'illisible, il sort avec 0, puis ne réécrit plus rien", async () => {
    const jeu = await poserLaVersion1();
    await database
      .delete(credentials)
      .where(sql`${credentials.id} = ${jeu.ids.autreCle}`);
    await database
      .delete(ssoProviders)
      .where(sql`${ssoProviders.providerId} = ${jeu.fournisseurs.recopie}`);

    const avant = await comptesDuGuide();
    const premier = lancer(CLE);
    const second = lancer(CLE);

    expect(premier).toMatchObject({ status: 0 });
    expect(premier.sortie).toContain(
      "Total : 8 réécrites, 0 illisible, 0 échec d'écriture, 0 changée entre-temps.\n",
    );
    expect(second).toMatchObject({ status: 0 });
    expect(second.sortie).toContain(
      "Total : 0 réécrite, 0 illisible, 0 échec d'écriture, 0 changée entre-temps.\n",
    );

    // La requête du guide compte la ligne révoquée et le code du Recorder, puis plus de version 1.
    expect(avant).toContainEqual([
      "credentials.encrypted_value (lignes révoquées)",
      "version 1, sans place",
      1,
    ]);
    expect(avant).toContainEqual([
      "recorder_connect_codes.organization_session",
      "version 1, sans place",
      1,
    ]);
    expect(
      (await comptesDuGuide()).filter(([, format]) => format !== "(vide)"),
    ).toEqual([
      ["credentials.encrypted_value", "version 2, liée à sa place", 2],
      [
        "credentials.encrypted_value (lignes révoquées)",
        "version 2, liée à sa place",
        1,
      ],
      [
        "recorder_connect_codes.organization_session",
        "version 2, liée à sa place",
        1,
      ],
      [
        "recorder_connections.organization_session",
        "version 2, liée à sa place",
        1,
      ],
      ["saved_logins.encrypted_password", "version 2, liée à sa place", 1],
      ["sso_providers.oidc_config", "version 2, liée à sa place", 2],
      ["sso_providers.saml_config", "version 2, liée à sa place", 1],
    ]);
  });

  test("une clé qui n'a pas la forme de celle du serveur est refusée sans être citée", () => {
    const cle = `pas-une-cle-${randomUUID()}`;
    const refus = lancer(cle);

    expect(refus.status).toBe(2);
    expect(refus.sortie).toContain(
      "KEY_ENCRYPTION_KEY doit être la clé du serveur",
    );
    expect(refus.sortie).not.toContain(cle);
  });

  test("une option inconnue est refusée", () => {
    expect(lancer(CLE, ["--tout"])).toEqual({
      status: 2,
      sortie: "Usage : rechiffrer-v1.ts [--essai]\n",
    });
  });
});
