// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  closingSession,
  followProviderLogout,
  logoutAddressOrigin,
  noteClosingSession,
  noteSignInProvider,
  proconnectOrigin,
  providerLogoutDecision,
  signInProviderFor,
  signInProviderOf,
} from "../src/auth/sign-in-provider";

/**
 * Le fournisseur d'une session, et la déconnexion qui en dépend (#324, point 1). Le parcours complet,
 * contre Postgres et un faux ProConnect, est dans `proconnect-parcours.integration.test.ts`.
 */

const ORIGIN = "https://fca.integ01.dev-agentconnect.fr";
const LOGOUT = `${ORIGIN}/api/v2/session/end?id_token_hint=jeton&state=etat`;

describe("le fournisseur retenu pour une session (#324)", () => {
  test("OAuth : l'identifiant du fournisseur ; SSO : préfixé par sa méthode", () => {
    expect(
      signInProviderOf({
        method: "oauth",
        oauth: { providerId: "proconnect" },
      }),
    ).toBe("proconnect");
    expect(
      signInProviderOf({ method: "oauth", oauth: { providerId: "okta" } }),
    ).toBe("okta");
    // Un fournisseur SSO enregistré sous le nom `proconnect` ne passe pas pour ProConnect.
    expect(
      signInProviderOf({
        method: "sso-oidc",
        sso: { providerId: "proconnect" },
      }),
    ).toBe("sso-oidc:proconnect");
    expect(
      signInProviderOf({ method: "sso-saml", sso: { providerId: "acme" } }),
    ).toBe("sso-saml:acme");
    // SCIM n'ouvre pas de session ; une source incomplète ne retient rien.
    expect(signInProviderOf({ method: "scim" })).toBeUndefined();
    expect(signInProviderOf({ method: "oauth" })).toBeUndefined();
    expect(signInProviderOf({ method: "sso-oidc" })).toBeUndefined();
  });

  test("retenu pour la requête qui l'a vu, et pour elle seule", () => {
    const first = { context: {} };
    const second = { context: {} };
    noteSignInProvider(
      { method: "oauth", oauth: { providerId: "proconnect" } },
      first,
    );
    noteSignInProvider(
      { method: "oauth", oauth: { providerId: "okta" } },
      second,
    );
    expect(signInProviderFor(first)).toBe("proconnect");
    expect(signInProviderFor(second)).toBe("okta");
    expect(signInProviderFor({ context: {} })).toBeUndefined();
    expect(signInProviderFor(undefined)).toBeUndefined();

    const closing = { context: {} };
    noteClosingSession(closing, { signInProvider: "okta" });
    expect(closingSession(closing)).toEqual({ signInProvider: "okta" });
    expect(closingSession(first)).toBeUndefined();
  });

  test("l'origine de ProConnect est celle de sa découverte", () => {
    expect(proconnectOrigin("fca.integ01.dev-agentconnect.fr")).toBe(ORIGIN);
    expect(proconnectOrigin(undefined)).toBeUndefined();
    expect(proconnectOrigin("")).toBeUndefined();
  });
});

describe("suivre ou non l'adresse de déconnexion (#324)", () => {
  const follow = (
    signInProvider: string | null | undefined,
    url = LOGOUT,
    origin = ORIGIN,
  ) =>
    followProviderLogout({
      session: { signInProvider },
      url,
      proconnectOrigin: origin,
    });

  test("une session ouverte par ProConnect part chez ProConnect", () => {
    expect(follow("proconnect")).toBe(true);
  });

  test("une session ouverte par un autre fournisseur ne part pas, même si la personne a un compte ProConnect", () => {
    for (const provider of [
      "okta",
      "google",
      "microsoft",
      "sso-oidc:proconnect",
      "sso-saml:acme",
      "",
    ])
      expect({ provider, follow: follow(provider) }).toEqual({
        provider,
        follow: false,
      });
  });

  test("une session à la colonne vide (ouverte avant la migration) fait comme avant : elle part chez ProConnect", () => {
    expect(follow(null)).toBe(true);
    expect(follow(undefined)).toBe(true);
  });

  test("une adresse hors de ProConnect n'est jamais suivie, quelle que soit la session", () => {
    for (const provider of ["proconnect", null])
      for (const url of [
        "https://accounts.google.com/logout",
        "https://fca.integ01.dev-agentconnect.fr.ailleurs.test/api/v2/session/end",
        "http://fca.integ01.dev-agentconnect.fr/api/v2/session/end",
        "pas une adresse",
      ])
        expect({ provider, url, follow: follow(provider, url) }).toEqual({
          provider,
          url,
          follow: false,
        });
  });

  test("sans ProConnect configuré, ou sans session lue avant la déconnexion, pas de départ", () => {
    expect(
      followProviderLogout({
        session: { signInProvider: "proconnect" },
        url: LOGOUT,
        proconnectOrigin: undefined,
      }),
    ).toBe(false);
    expect(
      followProviderLogout({
        session: undefined,
        url: LOGOUT,
        proconnectOrigin: ORIGIN,
      }),
    ).toBe(false);
  });
});

describe("la raison d'une adresse de déconnexion écartée (#324)", () => {
  const decide = (
    session: { signInProvider?: string | null } | undefined,
    url = LOGOUT,
  ) => providerLogoutDecision({ session, url, proconnectOrigin: ORIGIN });

  test("chaque cas a sa raison ; seule une adresse hors de ProConnect, pour une session qui devait y partir, est une anomalie", () => {
    expect(decide({ signInProvider: "proconnect" })).toBe("follow");
    expect(decide({ signInProvider: null })).toBe("follow");
    expect(decide(undefined)).toBe("unknown-session");
    // Une session Okta est écartée pour son fournisseur, même quand l'adresse est hors de ProConnect.
    expect(decide({ signInProvider: "okta" })).toBe("other-provider");
    expect(
      decide({ signInProvider: "okta" }, "https://ailleurs.test/fin"),
    ).toBe("other-provider");
    expect(
      decide({ signInProvider: "proconnect" }, "https://ailleurs.test/fin"),
    ).toBe("outside-proconnect");
    expect(decide({ signInProvider: null }, "pas une adresse")).toBe(
      "outside-proconnect",
    );
    expect(
      providerLogoutDecision({
        session: { signInProvider: "proconnect" },
        url: LOGOUT,
        proconnectOrigin: undefined,
      }),
    ).toBe("outside-proconnect");
  });

  test("le journal ne reçoit que l'origine de l'adresse, jamais l'id_token", () => {
    expect(logoutAddressOrigin(LOGOUT)).toBe(ORIGIN);
    expect(logoutAddressOrigin(LOGOUT)).not.toContain("jeton");
    expect(logoutAddressOrigin("pas une adresse")).toBe("(adresse illisible)");
  });
});
