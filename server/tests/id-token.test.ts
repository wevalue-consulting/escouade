// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";
import {
  encryptSsoConfig,
  ssoConfigPlace,
} from "../src/auth/encrypt-sso-config";
import {
  decryptIdTokensOnRead,
  sealIdToken,
  type TokenContext,
} from "../src/auth/id-token";
import { encryptSecret } from "../src/credentials";

/**
 * Escouade (#345, point 2) : un id_token n'est jamais chiffré deux fois.
 *
 * `sealIdToken` tourne dans les hooks `account.create.before` et `account.update.before` de Better
 * Auth (#324). Une écriture qui lui repasserait un id_token déjà chiffré le ferait chiffrer une
 * seconde fois, et la déconnexion ProConnect enverrait alors un chiffré en `id_token_hint`. Seule la
 * garde `isPlainIdToken` l'en empêche : un JWT a toujours des points, ce que chiffre Better Auth
 * (hexadécimal, ou `$ba$<version>$<hexadécimal>`) n'en a jamais.
 */

/** Le contexte de Better Auth, réduit à ce que lisent ses fonctions de jetons. */
const context = {
  options: { account: { encryptOAuthTokens: true } },
  secretConfig: "a-long-enough-local-development-auth-secret",
} as unknown as TokenContext;

/** Un contexte qui ne doit pas être demandé : rien n'est à chiffrer. */
const untouched = async (): Promise<TokenContext> => {
  throw new Error("sealIdToken a voulu chiffrer un id_token déjà chiffré");
};

const JWT = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhZ2VudCJ9.c2lnbmF0dXJl";

describe("sealIdToken : jamais chiffré deux fois (#345)", () => {
  test("un id_token en clair est chiffré, et se relit", async () => {
    const sealed = await sealIdToken({ idToken: JWT }, async () => context);
    expect(sealed?.idToken).not.toContain(".");
    expect(await decryptOAuthToken(sealed?.idToken as string, context)).toBe(
      JWT,
    );
  });

  test("un id_token déjà chiffré par Better Auth n'est pas rechiffré", async () => {
    const once = await setTokenUtil(JWT, context);
    expect(once).not.toContain(".");
    expect(await sealIdToken({ idToken: once }, untouched)).toBeUndefined();
  });

  test("la forme versionnée de Better Auth ($ba$…) n'est pas rechiffrée non plus", async () => {
    expect(
      await sealIdToken({ idToken: "$ba$1$0a1b2c3d4e5f" }, untouched),
    ).toBeUndefined();
  });

  test("une écriture sans id_token est laissée telle quelle", async () => {
    expect(await sealIdToken({ idToken: null }, untouched)).toBeUndefined();
    expect(await sealIdToken({}, untouched)).toBeUndefined();
  });
});

/**
 * Escouade (#357, point 5 de l'issue) : un id_token lu dans une transaction est rendu en clair.
 *
 * `runWithTransaction` range comme adaptateur courant celui que la transaction passe à son rappel,
 * et ce qui lit les comptes par lui (`getCurrentAdapter`) lisait l'id_token chiffré : le rappel
 * recevait l'adaptateur sans la lecture en clair, comme pour la configuration SSO avant #345.
 */
describe("decryptIdTokensOnRead : la transaction aussi (#357)", () => {
  type Row = Record<string, unknown>;
  type Data = { model: string };

  type MemoryAdapter = {
    create: (data: { data: Row }) => Promise<Row>;
    update: (data: { update: Row }) => Promise<Row>;
    findOne: (data: Data) => Promise<Row | null>;
    findMany: (data: Data) => Promise<Row[]>;
    transaction: <R>(
      callback: (transactionAdapter: MemoryAdapter) => Promise<R>,
    ) => Promise<R>;
  };

  /** Un adaptateur qui garde une ligne par modèle ; sa transaction passe l'adaptateur lui-même. */
  function memoryAdapter(rows: Record<string, Row>): MemoryAdapter {
    const adapter: MemoryAdapter = {
      create: async (data: { data: Row }) => data.data,
      update: async (data: { update: Row }) => data.update,
      findOne: async (data: Data) =>
        rows[data.model] ? { ...rows[data.model] } : null,
      findMany: async (data: Data) =>
        rows[data.model] ? [{ ...rows[data.model] }] : [],
      transaction: async (callback) => callback(adapter),
    };
    return adapter;
  }

  test("un id_token lu dans une transaction est rendu en clair", async () => {
    const inner = memoryAdapter({
      account: { id: "compte-1", idToken: await setTokenUtil(JWT, context) },
    });
    const wrapped = decryptIdTokensOnRead(
      () => inner,
      async () => context,
    )({});

    const [one, many] = await wrapped.transaction(async (trx) => [
      (await trx.findOne({ model: "account" })) as Row,
      (await trx.findMany({ model: "account" })) as Row[],
    ]);

    expect(one?.idToken).toBe(JWT);
    expect((many as Row[])[0]?.idToken).toBe(JWT);
  });

  test("composé autour d'encryptSsoConfig comme dans auth/index.ts, l'adaptateur de la transaction a les deux lectures", async () => {
    const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    const config = JSON.stringify({ clientId: "c", clientSecret: "s-357" });
    const inner = memoryAdapter({
      account: { id: "compte-1", idToken: await setTokenUtil(JWT, context) },
      ssoProvider: {
        id: "ligne-1",
        providerId: "acme",
        oidcConfig: await encryptSecret(
          KEY,
          config,
          ssoConfigPlace("oidcConfig", "acme"),
        ),
      },
    });
    const wrapped = decryptIdTokensOnRead(
      encryptSsoConfig(() => inner, KEY),
      async () => context,
    )({});

    const [account, provider] = await wrapped.transaction(async (trx) => [
      (await trx.findOne({ model: "account" })) as Row,
      (await trx.findOne({ model: "ssoProvider" })) as Row,
    ]);

    expect(account?.idToken).toBe(JWT);
    expect(provider?.oidcConfig).toBe(config);
  });
});
