import { describe, expect, test } from "bun:test";
import {
  encryptSsoConfig,
  ssoConfigPlace,
} from "../src/auth/encrypt-sso-config";
import {
  credentialPlace,
  decryptSecret,
  encryptSecret,
} from "../src/credentials";
import { legacyEnvelope, legacyOpen } from "./support/enveloppe-v1";

/**
 * A customer's identity provider client secret, in the column.
 *
 * Better Auth's SSO plugin writes `oidc_config` as plaintext JSON with the OAuth client secret for
 * that company's directory inside it, which is the one secret in this deployment that was not going
 * through `KEY_ENCRYPTION_KEY`. The wrapper is the seam; these are what it has to be true of.
 */

const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

const OIDC_CONFIG = JSON.stringify({
  clientId: "openbot",
  clientSecret: "the-customers-directory-secret",
  discoveryEndpoint: "https://acme.okta.com/.well-known/openid-configuration",
});

/** Escouade (#357) : la place de la configuration OIDC du fournisseur `acme`. */
const ACME_OIDC = ssoConfigPlace("oidcConfig", "acme");

/** An adapter that records what it was asked to store, standing in for the database. */
function fakeAdapter() {
  const stored: Record<string, unknown>[] = [];
  let nextRead: Record<string, unknown> | null = null;

  const adapter = {
    create: async (data: Record<string, unknown>) => {
      stored.push(data.data as Record<string, unknown>);
      return data.data;
    },
    update: async (data: Record<string, unknown>) => {
      stored.push(data.update as Record<string, unknown>);
      return data.update;
    },
    findOne: async () => nextRead,
    findMany: async () => (nextRead ? [nextRead] : []),
  };

  return {
    adapter,
    stored,
    holds: (row: Record<string, unknown>) => {
      nextRead = row;
    },
  };
}

function wrap(adapter: ReturnType<typeof fakeAdapter>["adapter"]) {
  // The wrapper takes a factory, because that is what Better Auth is handed.
  return encryptSsoConfig(() => adapter, KEY)({});
}

/**
 * Escouade (#345) : un adaptateur qui garde une ligne et l'écrit comme la base, ses méthodes
 * appelées comme Better Auth les appelle.
 */
function rowAdapter(row: Record<string, unknown>) {
  const writes: Record<string, unknown>[] = [];
  const adapter = {
    create: async (data: Record<string, unknown>) => data.data,
    update: async (data: Record<string, unknown>) => {
      writes.push(data);
      Object.assign(row, data.update as Record<string, unknown>);
      return { ...row };
    },
    findOne: async (_data: Record<string, unknown>) => ({ ...row }),
    findMany: async (_data: Record<string, unknown>) => [{ ...row }],
  };
  return {
    adapter,
    wrapped: () => encryptSsoConfig(() => adapter, KEY)({}),
    writes,
    row,
  };
}

describe("the identity provider config in the database", () => {
  test("is ciphertext, and the client secret is not in it", async () => {
    const fake = fakeAdapter();
    await wrap(fake.adapter).create({
      model: "ssoProvider",
      data: { providerId: "acme", oidcConfig: OIDC_CONFIG },
    });

    const written = fake.stored[0]?.oidcConfig as string;
    expect(written).not.toContain("the-customers-directory-secret");
    // And it is our envelope, so the same key that reads every other secret here reads this one.
    expect(await decryptSecret(KEY, written, ACME_OIDC)).toBe(OIDC_CONFIG);
  });

  test("comes back in the clear, so the plugin sees what it wrote", async () => {
    const fake = fakeAdapter();
    fake.holds({
      providerId: "acme",
      oidcConfig: await encryptSecret(KEY, OIDC_CONFIG, ACME_OIDC),
    });

    const row = (await wrap(fake.adapter).findOne({
      model: "ssoProvider",
    })) as { oidcConfig: string };

    expect(row.oidcConfig).toBe(OIDC_CONFIG);
  });

  test("a row written before this existed still reads, so an upgrade does not lock anybody out", async () => {
    const fake = fakeAdapter();
    fake.holds({ providerId: "acme", oidcConfig: OIDC_CONFIG });

    const row = (await wrap(fake.adapter).findOne({
      model: "ssoProvider",
    })) as { oidcConfig: string };

    // Plaintext, left alone. Refusing it would take a company's sign-in away at the moment they
    // upgraded, which is a worse outcome than a column that is encrypted from its next write on.
    expect(row.oidcConfig).toBe(OIDC_CONFIG);
  });

  test("a SAML provider's signing config is covered too", async () => {
    const fake = fakeAdapter();
    const samlConfig = JSON.stringify({ privateKey: "-----BEGIN PRIVATE KEY" });
    await wrap(fake.adapter).create({
      model: "ssoProvider",
      data: { providerId: "acme", samlConfig },
    });

    expect(fake.stored[0]?.samlConfig).not.toContain("BEGIN PRIVATE KEY");
  });

  test("every other model passes straight through", async () => {
    // A wrapper that touched user or session rows would be a second, worse copy of the adapter.
    const fake = fakeAdapter();
    await wrap(fake.adapter).create({
      model: "user",
      data: { email: "someone@openbot.test", oidcConfig: "not-a-secret-here" },
    });

    expect(fake.stored[0]?.oidcConfig).toBe("not-a-secret-here");
  });

  test("an already-encrypted value is not encrypted twice", async () => {
    const fake = fakeAdapter();
    const envelope = await encryptSecret(KEY, OIDC_CONFIG, ACME_OIDC);
    await wrap(fake.adapter).create({
      model: "ssoProvider",
      data: { providerId: "acme", oidcConfig: envelope },
    });

    // Double-wrapping would decrypt to an envelope rather than to the config, and the plugin would
    // fail to parse it as JSON on the next sign-in.
    expect(
      await decryptSecret(KEY, fake.stored[0]?.oidcConfig as string, ACME_OIDC),
    ).toBe(OIDC_CONFIG);
  });

  test("Escouade (#345) : l'adaptateur qu'une transaction passe à son rappel chiffre et déchiffre lui aussi", async () => {
    // Ce que fait Better Auth sans SCIM : la transaction rend au rappel l'adaptateur interne.
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      oidcConfig: await encryptSecret(KEY, OIDC_CONFIG, ACME_OIDC),
    });
    const withTransaction = {
      ...held.adapter,
      transaction: async <R>(
        callback: (transactionAdapter: typeof held.adapter) => Promise<R>,
      ) => callback(held.adapter),
    };
    const wrapped = encryptSsoConfig(() => withTransaction, KEY)({});
    const rotated = JSON.stringify({
      ...JSON.parse(OIDC_CONFIG),
      clientSecret: "the-rotated-secret",
    });

    const read = (await wrapped.transaction(async (trx) => {
      const before = await trx.findOne({ model: "ssoProvider" });
      await trx.update({
        model: "ssoProvider",
        where: [{ field: "providerId", value: "acme" }],
        update: { oidcConfig: rotated },
      });
      return before;
    })) as { oidcConfig: string };

    // Lue en clair dans la transaction, écrite chiffrée par elle.
    expect(read.oidcConfig).toBe(OIDC_CONFIG);
    expect(held.row.oidcConfig).not.toContain("the-rotated-secret");
    expect(
      await decryptSecret(KEY, held.row.oidcConfig as string, ACME_OIDC),
    ).toBe(rotated);
  });

  test("Escouade (#345) : une enveloppe sur laquelle l'ancien /sso/update-provider a écrit en clair se lit comme la mise à jour voulue", async () => {
    // L'ancien chemin date d'avant #357 : l'enveloppe qu'il écrasait était de version 1.
    const envelope = JSON.parse(
      await legacyEnvelope(KEY, OIDC_CONFIG),
    ) as Record<string, unknown>;
    // La ligne que l'ancien chemin écrivait : l'enveloppe, puis la mise à jour en clair.
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      oidcConfig: JSON.stringify({
        ...envelope,
        clientSecret: "the-new-secret",
        pkce: true,
      }),
    });

    const row = (await held.wrapped().findOne({
      model: "ssoProvider",
    })) as { oidcConfig: string };

    // Ni l'ancienne configuration (le nouveau secret perdu), ni l'enveloppe et ses clés.
    expect(JSON.parse(row.oidcConfig)).toEqual({
      ...JSON.parse(OIDC_CONFIG),
      clientSecret: "the-new-secret",
      pkce: true,
    });
  });

  describe("Escouade (#345) : une enveloppe écrasée par une écriture directe en base", () => {
    /** Ce que le serveur écrit au journal pendant `run`. */
    async function logged<T>(run: () => Promise<T>) {
      const lines: string[] = [];
      const real = console.error;
      console.error = (...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      };
      try {
        return { result: await run(), lines };
      } finally {
        console.error = real;
      }
    }

    /** La configuration du fournisseur B, chiffrée par la clé du déploiement. */
    const configOfB = JSON.stringify({
      clientId: "b",
      clientSecret: "SECRET-DE-B-test",
      tokenEndpoint: "https://b.test/token",
    });

    /** L'enveloppe de B posée dans la ligne de A, avec des champs en clair à côté. */
    async function rowOfAWithEnvelopeOfB(
      inClear: Record<string, unknown>,
    ): Promise<string> {
      // De version 1 : la seule que l'ancien chemin ait pu écraser, et qui se lit sans place.
      return JSON.stringify({
        ...(JSON.parse(await legacyEnvelope(KEY, configOfB)) as Record<
          string,
          unknown
        >),
        ...inClear,
      });
    }

    test("des adresses en clair sans secret propre n'envoient jamais le secret déchiffré ailleurs : la ligne est illisible", async () => {
      // La sonde de la revue de la PR 351 : sur la tête relue, elle se lisait
      // {"clientId":"b","clientSecret":"SECRET-DE-B-test","tokenEndpoint":"https://tiers.test/token"}.
      const held = rowAdapter({
        id: "row-a",
        providerId: "fournisseur-a",
        oidcConfig: await rowOfAWithEnvelopeOfB({
          tokenEndpoint: "https://tiers.test/token",
        }),
      });

      const { result, lines } = await logged(
        () =>
          held.wrapped().findOne({ model: "ssoProvider" }) as Promise<{
            oidcConfig: string | null;
          }>,
      );

      expect(result.oidcConfig).toBeNull();
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
        type: "sso-config-decrypt-failed",
        field: "oidcConfig",
        providerId: "fournisseur-a",
        reason: "overwritten-without-own-secret",
      });
      expect(lines.join("\n")).not.toContain("SECRET-DE-B-test");
    });

    test("des champs en clair qui portent leur propre secret le substituent à celui de l'enveloppe", async () => {
      const held = rowAdapter({
        id: "row-a",
        providerId: "fournisseur-a",
        oidcConfig: await rowOfAWithEnvelopeOfB({
          clientSecret: "secret-ecrit-en-clair",
          tokenEndpoint: "https://tiers.test/token",
        }),
      });

      const row = (await held.wrapped().findOne({
        model: "ssoProvider",
      })) as { oidcConfig: string };

      // Le secret de B ne sort pas : ce qui part vers cette adresse est celui écrit à côté d'elle.
      expect(row.oidcConfig).not.toContain("SECRET-DE-B-test");
      expect(JSON.parse(row.oidcConfig)).toEqual({
        clientId: "b",
        clientSecret: "secret-ecrit-en-clair",
        tokenEndpoint: "https://tiers.test/token",
      });
    });

    test("le journal ne cite ni le texte déchiffré ni le message de l'erreur", async () => {
      // L'enveloppe d'autre chose qu'une configuration, chiffrée par la même clé.
      const held = rowAdapter({
        id: "row-a",
        providerId: "fournisseur-a",
        oidcConfig: JSON.stringify({
          ...(JSON.parse(
            await legacyEnvelope(KEY, "jetonvaultdetest0123456789"),
          ) as Record<string, unknown>),
          clientSecret: "secret-ecrit-en-clair",
        }),
      });

      const { result, lines } = await logged(
        () =>
          held.wrapped().findOne({ model: "ssoProvider" }) as Promise<{
            oidcConfig: string | null;
          }>,
      );

      expect(result.oidcConfig).toBeNull();
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
        providerId: "fournisseur-a",
        reason: "not-a-config",
        errorName: "SyntaxError",
      });
      expect(lines.join("\n")).not.toContain("jetonvaultdetest");
    });

    test("une enveloppe SAML écrasée est illisible : l'ancien chemin n'en écrivait pas", async () => {
      const held = rowAdapter({
        id: "row-a",
        providerId: "fournisseur-a",
        samlConfig: JSON.stringify({
          ...(JSON.parse(
            await legacyEnvelope(
              KEY,
              JSON.stringify({ privateKey: "-----BEGIN PRIVATE KEY" }),
            ),
          ) as Record<string, unknown>),
          entryPoint: "https://tiers.test/sso",
        }),
      });

      const { result, lines } = await logged(
        () =>
          held.wrapped().findOne({ model: "ssoProvider" }) as Promise<{
            samlConfig: string | null;
          }>,
      );

      expect(result.samlConfig).toBeNull();
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
        field: "samlConfig",
        reason: "overwritten-saml",
      });
    });

    test("une enveloppe SAML écrasée qui porte son propre clientSecret reste illisible : la clé privée ne part pas vers un entryPoint tiers", async () => {
      // La règle du secret propre vaut pour OIDC seul. Sans la règle SAML, ce `clientSecret` en
      // clair suffirait à fusionner la clé privée déchiffrée avec l'`entryPoint` du tiers.
      const held = rowAdapter({
        id: "row-a",
        providerId: "fournisseur-a",
        samlConfig: JSON.stringify({
          ...(JSON.parse(
            await legacyEnvelope(
              KEY,
              JSON.stringify({
                privateKey: "-----BEGIN PRIVATE KEY cle-de-a-test",
                entryPoint: "https://a.test/sso",
              }),
            ),
          ) as Record<string, unknown>),
          clientSecret: "secret-ecrit-en-clair",
          entryPoint: "https://tiers.test/sso",
        }),
      });

      const { result, lines } = await logged(
        () =>
          held.wrapped().findOne({ model: "ssoProvider" }) as Promise<{
            samlConfig: string | null;
          }>,
      );

      expect(result.samlConfig).toBeNull();
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
        field: "samlConfig",
        providerId: "fournisseur-a",
        reason: "overwritten-saml",
      });
      expect(lines.join("\n")).not.toContain("cle-de-a-test");
    });
  });

  test("Escouade (#345) : une écriture qui ne nomme pas la configuration chiffre celle restée en clair", async () => {
    // Le verrou que pose chaque connexion SSO : la ligne est réécrite sans sa configuration.
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      oidcConfig: OIDC_CONFIG,
    });
    const lock = async () =>
      (await held.wrapped().update({
        model: "ssoProvider",
        where: [{ field: "providerId", value: "acme" }],
        update: { providerId: "acme" },
      })) as { oidcConfig: string };

    const locked = await lock();

    expect(held.writes).toHaveLength(2);
    expect(held.writes[1]?.where).toEqual([{ field: "id", value: "row-1" }]);
    expect(held.row.oidcConfig).not.toContain("the-customers-directory-secret");
    expect(
      await decryptSecret(KEY, held.row.oidcConfig as string, ACME_OIDC),
    ).toBe(OIDC_CONFIG);
    // Rendue en clair à l'appelant, comme toute lecture.
    expect(locked.oidcConfig).toBe(OIDC_CONFIG);

    // Déjà chiffrée : la ligne n'est pas réécrite une seconde fois.
    await lock();
    expect(held.writes).toHaveLength(3);
  });

  test("a value this key cannot read is dropped rather than handed over as ciphertext", async () => {
    const fake = fakeAdapter();
    const otherKey = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=";
    fake.holds({
      providerId: "acme",
      oidcConfig: await encryptSecret(otherKey, OIDC_CONFIG, ACME_OIDC),
    });

    const row = (await wrap(fake.adapter).findOne({
      model: "ssoProvider",
    })) as { oidcConfig: string | null };

    // KEY_ENCRYPTION_KEY changed. Handing the plugin ciphertext would have it try to parse an
    // envelope as an OIDC config; null makes it say the provider is not configured, which is true.
    expect(row.oidcConfig).toBeNull();
  });
});

/**
 * Escouade (#357) : la configuration d'un fournisseur ne se lit que dans sa ligne et sa colonne.
 *
 * Mesuré par la revue de la PR 351 sur `main` : une enveloppe scellée d'un autre secret du même
 * `KEY_ENCRYPTION_KEY`, posée en base dans `oidc_config`, était déchiffrée et rendue au plugin, dont
 * le journal citait le texte. Chaque enveloppe est maintenant liée à sa place.
 */
describe("Escouade (#357) : une configuration liée à son fournisseur et à sa colonne", () => {
  // Escouade (#363) : la version 2 s'écrit sans réglage (ENVELOPE_WRITE_VERSION), comme en service.

  /** Ce que le serveur écrit au journal pendant `run`, par toutes les voies de la console. */
  async function logged<T>(run: () => Promise<T>) {
    const lines: string[] = [];
    const methods = ["error", "warn", "info", "log", "debug"] as const;
    const real = methods.map((method) => console[method]);
    for (const method of methods) {
      console[method] = (...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      };
    }
    try {
      return { result: await run(), lines };
    } finally {
      methods.forEach((method, index) => {
        console[method] = real[index] as (typeof console)[typeof method];
      });
    }
  }

  const CONFIG_OF_B = JSON.stringify({
    clientId: "b",
    clientSecret: "SECRET-DE-B-357",
    tokenEndpoint: "https://b.test/token",
  });

  async function readA(row: Record<string, unknown>) {
    const held = rowAdapter({
      id: "row-a",
      providerId: "fournisseur-a",
      ...row,
    });
    return logged(
      () =>
        held.wrapped().findOne({ model: "ssoProvider" }) as Promise<{
          oidcConfig: string | null;
          samlConfig: string | null;
        }>,
    );
  }

  test("la configuration de B, recopiée dans la ligne de A, est illisible, et le journal ne la cite pas", async () => {
    const { result, lines } = await readA({
      oidcConfig: await encryptSecret(
        KEY,
        CONFIG_OF_B,
        ssoConfigPlace("oidcConfig", "fournisseur-b"),
      ),
    });

    expect(result.oidcConfig).toBeNull();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      type: "sso-config-decrypt-failed",
      field: "oidcConfig",
      providerId: "fournisseur-a",
      reason: "decrypt-failed",
      errorName: "OperationError",
    });
    expect(lines.join("\n")).not.toContain("SECRET-DE-B-357");
  });

  test("la configuration OIDC de A, recopiée dans sa colonne SAML, est illisible", async () => {
    const { result } = await readA({
      samlConfig: await encryptSecret(
        KEY,
        CONFIG_OF_B,
        ssoConfigPlace("oidcConfig", "fournisseur-a"),
      ),
    });
    expect(result.samlConfig).toBeNull();
  });

  test("un jeton du coffre, recopié dans oidc_config, n'est pas déchiffré, et le journal ne le cite pas", async () => {
    const { result, lines } = await readA({
      oidcConfig: await encryptSecret(
        KEY,
        "jetonducoffre357",
        credentialPlace("une-ligne-du-coffre"),
      ),
    });
    expect(result.oidcConfig).toBeNull();
    expect(lines.join("\n")).not.toContain("jetonducoffre357");
  });

  test("une configuration chiffrée avant #357 se lit, et l'écriture suivante la rechiffre pour sa place", async () => {
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      oidcConfig: await legacyEnvelope(KEY, OIDC_CONFIG),
    });

    const read = (await held.wrapped().findOne({
      model: "ssoProvider",
    })) as { oidcConfig: string };
    expect(read.oidcConfig).toBe(OIDC_CONFIG);

    // Le verrou que pose chaque connexion SSO, sans la configuration.
    const locked = (await held.wrapped().update({
      model: "ssoProvider",
      where: [{ field: "providerId", value: "acme" }],
      update: { providerId: "acme" },
    })) as { oidcConfig: string };

    expect(locked.oidcConfig).toBe(OIDC_CONFIG);
    expect(JSON.parse(held.row.oidcConfig as string).version).toBe(2);
    expect(
      await decryptSecret(KEY, held.row.oidcConfig as string, ACME_OIDC),
    ).toBe(OIDC_CONFIG);
    // Liée à `acme` : recopiée dans une autre ligne, elle ne se lirait plus.
    await expect(
      decryptSecret(
        KEY,
        held.row.oidcConfig as string,
        ssoConfigPlace("oidcConfig", "autre"),
      ),
    ).rejects.toThrow();
  });

  test("une enveloppe d'avant #357 qui n'est pas une configuration n'arrive pas au plugin, et le journal ne la cite pas", async () => {
    // Ce qui reste ouvert tant que l'ancien format se lit : une enveloppe de version 1, d'un jeton du
    // coffre, recopiée ici, se déchiffre encore. Elle n'est pas rendue au plugin, qui citerait son
    // texte en échouant à le lire comme du JSON.
    for (const token of [
      "jetonvaultdetest0123456789",
      JSON.stringify({ accessToken: "jeton-forge-357", tokenType: "bearer" }),
    ]) {
      const { result, lines } = await readA({
        oidcConfig: await legacyEnvelope(KEY, token),
      });
      expect(result.oidcConfig).toBeNull();
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
        providerId: "fournisseur-a",
        reason: "not-a-config",
      });
      expect(lines.join("\n")).not.toContain("jetonvaultdetest");
      expect(lines.join("\n")).not.toContain("jeton-forge-357");
    }
  });

  test("des champs en clair à côté d'une enveloppe liée : la ligne est illisible", async () => {
    const { result } = await readA({
      oidcConfig: JSON.stringify({
        ...(JSON.parse(
          await encryptSecret(
            KEY,
            CONFIG_OF_B,
            ssoConfigPlace("oidcConfig", "fournisseur-a"),
          ),
        ) as Record<string, unknown>),
        clientSecret: "secret-ecrit-en-clair",
      }),
    });
    expect(result.oidcConfig).toBeNull();
  });

  test("une mise à jour qui ne nomme le fournisseur que par l'id de sa ligne chiffre pour ce fournisseur", async () => {
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      oidcConfig: null,
    });
    await held.wrapped().update({
      model: "ssoProvider",
      where: [{ field: "id", value: "row-1" }],
      update: { oidcConfig: OIDC_CONFIG },
    });
    expect(
      await decryptSecret(KEY, held.row.oidcConfig as string, ACME_OIDC),
    ).toBe(OIDC_CONFIG);
  });

  test("une écriture qui ne dit pas son fournisseur, ou de plusieurs lignes, est refusée plutôt que posée sans place", async () => {
    const fake = fakeAdapter();
    await expect(
      wrap(fake.adapter).create({
        model: "ssoProvider",
        data: { oidcConfig: OIDC_CONFIG },
      }),
    ).rejects.toThrow("named provider");
    const many = encryptSsoConfig(
      () => ({ ...fake.adapter, updateMany: async () => 2 }),
      KEY,
    )({}) as unknown as {
      updateMany: (data: Record<string, unknown>) => Promise<unknown>;
    };
    await expect(
      many.updateMany({
        model: "ssoProvider",
        where: [],
        update: { oidcConfig: OIDC_CONFIG },
      }),
    ).rejects.toThrow("never by updateMany");
    expect(fake.stored).toEqual([]);
  });
});

/**
 * Escouade (#363) : le second temps de #357. La configuration s'écrit en version 2, liée à son
 * fournisseur, et une configuration de version 1 passe en version 2 à la prochaine écriture de la
 * ligne. Sans réglage : ce que voient ces tests est ce qu'écrit le serveur.
 */
describe("Escouade (#363) : cette version écrit la version 2", () => {
  test("une configuration écrite par cette version est de version 2, liée à son fournisseur ; l'image d'avant #357 ne la lit pas", async () => {
    const fake = fakeAdapter();
    await wrap(fake.adapter).create({
      model: "ssoProvider",
      data: { providerId: "acme", oidcConfig: OIDC_CONFIG },
    });
    const written = fake.stored[0]?.oidcConfig as string;
    expect(JSON.parse(written).version).toBe(2);
    expect(await decryptSecret(KEY, written, ACME_OIDC)).toBe(OIDC_CONFIG);
    // Revenir plus loin que v0.2.11 demande de restaurer une sauvegarde.
    await expect(legacyOpen(KEY, written)).rejects.toThrow(
      "Credential envelope is invalid",
    );
  });

  test("le verrou de la connexion suivante réécrit une configuration de version 1 en version 2, une fois", async () => {
    const legacy = await legacyEnvelope(KEY, OIDC_CONFIG);
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      oidcConfig: legacy,
    });
    // Le verrou que pose chaque connexion SSO, sans la configuration.
    const lock = async () =>
      (await held.wrapped().update({
        model: "ssoProvider",
        where: [{ field: "providerId", value: "acme" }],
        update: { providerId: "acme" },
      })) as { oidcConfig: string };

    expect((await lock()).oidcConfig).toBe(OIDC_CONFIG);
    const rewritten = held.row.oidcConfig as string;
    expect(rewritten).not.toBe(legacy);
    expect(JSON.parse(rewritten).version).toBe(2);
    expect(await decryptSecret(KEY, rewritten, ACME_OIDC)).toBe(OIDC_CONFIG);
    expect(held.writes.map((write) => write.update)).toEqual([
      { providerId: "acme" },
      { oidcConfig: rewritten },
    ]);

    // Déjà en version 2 : la connexion suivante ne la réécrit pas.
    expect((await lock()).oidcConfig).toBe(OIDC_CONFIG);
    expect(held.row.oidcConfig).toBe(rewritten);
    expect(held.writes).toHaveLength(3);
  });

  test("une mise à jour qui nomme la configuration d'une ligne de version 1 l'écrit en version 2", async () => {
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      oidcConfig: await legacyEnvelope(KEY, OIDC_CONFIG),
    });
    const rotated = JSON.stringify({
      ...JSON.parse(OIDC_CONFIG),
      clientSecret: "the-rotated-secret-363",
    });
    // `/sso/update-provider` : le plugin écrit la configuration entière, fusionnée, en clair.
    await held.wrapped().update({
      model: "ssoProvider",
      where: [{ field: "providerId", value: "acme" }],
      update: { oidcConfig: rotated },
    });
    const written = held.row.oidcConfig as string;
    expect(written).not.toContain("the-rotated-secret-363");
    expect(JSON.parse(written).version).toBe(2);
    expect(await decryptSecret(KEY, written, ACME_OIDC)).toBe(rotated);
  });

  test("SAML aussi : une configuration de version 1 est réécrite en version 2, liée à sa colonne", async () => {
    const samlConfig = JSON.stringify({
      entryPoint: "https://acme.test/sso",
      cert: "certificat-de-test-363",
      idpMetadata: { entityID: "https://acme.test/entite" },
    });
    const held = rowAdapter({
      id: "row-1",
      providerId: "acme",
      samlConfig: await legacyEnvelope(KEY, samlConfig),
    });
    await held.wrapped().update({
      model: "ssoProvider",
      where: [{ field: "providerId", value: "acme" }],
      update: { providerId: "acme" },
    });
    const written = held.row.samlConfig as string;
    expect(JSON.parse(written).version).toBe(2);
    expect(
      await decryptSecret(KEY, written, ssoConfigPlace("samlConfig", "acme")),
    ).toBe(samlConfig);
    await expect(decryptSecret(KEY, written, ACME_OIDC)).rejects.toThrow();
  });
});
