// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";
import { sealIdToken, type TokenContext } from "../src/auth/id-token";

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
