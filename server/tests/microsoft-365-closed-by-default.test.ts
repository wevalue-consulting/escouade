// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade : Microsoft 365 et Notion dans les défauts fermés du déploiement (#34).
 *
 * #34 ferme les flux sortants par deux portes : `sovereign-defaults.ts`, qui écrit ce que
 * l'exploitant n'a pas écrit, et `catalogueOffered`, dont `closedEntryRefusal` arrête l'appel d'un
 * outil et la relecture des outils avant le coffre. Ces deux chemins sont aussi les seuls qui
 * demandent un jeton à Entra ou à Notion (`connectionTokenFor`), et les seuls qui appellent Graph ou
 * SharePoint (le transport `microsoft-graph`).
 *
 * Restent le consentement et son retour, qui parlent au fournisseur sans passer par ces deux
 * chemins. Aucune entrée que #34 fermait ne passait par OAuth. Depuis #205, Google Drive et Notion,
 * qui y passent, sont fermés tant que l'exploitant ne les nomme pas dans `OPENBOT_CATALOGUE_APPS` :
 * le consentement et son retour ont alors leur propre porte (`catalogueAppRefusal`), tenue par
 * `applications-ouvertes-par-l-exploitant.test.ts`. Le premier test vérifie qu'aucune autre entrée
 * fermée ne passe par OAuth, et échouera le jour où ce ne sera plus vrai.
 *
 * Microsoft 365, lui, est fermé par l'annuaire : tant que l'exploitant n'en nomme aucun, aucune
 * adresse Entra n'existe, et se connecter est refusé avant tout appel.
 */
import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  CATALOGUE,
  type CatalogueEntry,
  catalogueAppRefusal,
  catalogueEntry,
  catalogueOffered,
  closedEntryRefusal,
  oauthEndpointsFor,
} from "../src/plugins/catalogue";
import { createPluginRoutes } from "../src/plugins/routes";
import { applySovereignDefaults } from "../src/sovereign-defaults";

const GUID = "8f3c1a2b-4d5e-4f60-9a7b-0c1d2e3f4a5b";
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const DIRECTORY_VARIABLES = [
  "MICROSOFT_365_TENANT_ID",
  "MICROSOFT_OAUTH_TENANT_ID",
] as const;

/** L'environnement d'un déploiement où l'exploitant a écrit `written`, après les défauts. */
function deployment(
  written: Record<string, string> = {},
): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = { ...written };
  applySovereignDefaults(environment);
  return environment;
}

const entryOf = (key: string): CatalogueEntry => {
  const entry = catalogueEntry(key);
  if (!entry) throw new Error(`${key} is not in the catalogue`);
  return entry;
};

const microsoft365 = () => {
  const { auth } = entryOf("microsoft-365");
  if (auth.kind !== "user-oauth")
    throw new Error("microsoft-365 is not a user-oauth entry");
  return auth;
};

describe("Microsoft 365 et Notion, par les portes de #34", () => {
  test("les seules entrées fermées par défaut qui passent par OAuth sont Google Drive et Notion, et leur consentement est fermé avec elles (#205)", () => {
    const environment = deployment();
    const closed = CATALOGUE.filter(
      (entry) => !catalogueOffered(entry, environment),
    );
    // Sans entrée fermée, ce test ne vérifierait rien.
    expect(closed.length).toBeGreaterThan(0);
    const closedOAuth = closed.filter(
      (entry) => entry.auth.kind === "user-oauth",
    );
    expect(closedOAuth.map((entry) => entry.key).sort()).toEqual([
      "google-drive",
      "notion",
    ]);
    // La porte du consentement et de son retour : une phrase, donc un refus.
    for (const entry of closedOAuth)
      expect(catalogueAppRefusal(entry, environment)).toContain(
        "OPENBOT_CATALOGUE_APPS",
      );
  });

  test("Microsoft 365 reste sur décision d'un administrateur : offert, jamais refusé comme fermé", () => {
    const environment = deployment();
    const entry = entryOf("microsoft-365");
    expect(catalogueOffered(entry, environment)).toBe(true);
    expect(closedEntryRefusal(entry, environment)).toBeNull();
  });

  test("Notion, nommé par l'exploitant, reste ensuite sur décision d'un administrateur (#205)", () => {
    const environment = deployment({ OPENBOT_CATALOGUE_APPS: "notion" });
    const entry = entryOf("notion");
    expect(catalogueOffered(entry, environment)).toBe(true);
    expect(closedEntryRefusal(entry, environment)).toBeNull();
  });

  test("les défauts souverains n'écrivent aucun annuaire Microsoft à la place de l'exploitant", () => {
    const environment = deployment();
    expect(
      DIRECTORY_VARIABLES.filter((name) => Object.hasOwn(environment, name)),
    ).toEqual([]);
  });

  test("Microsoft 365 : sans annuaire écrit, ou avec une ligne vide, aucune adresse Entra", () => {
    const lines: Record<string, string>[] = [
      {},
      { MICROSOFT_365_TENANT_ID: "" },
      { MICROSOFT_365_TENANT_ID: "   " },
      { MICROSOFT_OAUTH_TENANT_ID: "" },
    ];
    for (const written of lines) {
      expect({
        written,
        endpoints: oauthEndpointsFor(microsoft365(), deployment(written)),
      }).toEqual({ written, endpoints: null });
    }
  });

  test("Microsoft 365 : l'annuaire écrit par l'exploitant ouvre Entra, et rien d'autre", () => {
    expect(
      oauthEndpointsFor(
        microsoft365(),
        deployment({ MICROSOFT_365_TENANT_ID: GUID }),
      ),
    ).toEqual({
      authorizationUrl: `https://login.microsoftonline.com/${GUID}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${GUID}/oauth2/v2.0/token`,
    });
  });
});

describe("se connecter à Microsoft 365, par la vraie route", () => {
  function signedIn(): MiddlewareHandler<{ Variables: AppVariables }> {
    return async (context, next) => {
      context.set("actor", {
        id: "user-1",
        email: "person@openbot.test",
        role: "user",
      } as never);
      await next();
    };
  }

  function routes() {
    const store = {
      brokerProvider: "composio" as const,
      serverAddress: async () => undefined,
      // Le client qu'un administrateur a collé : la route ne le demande à personne d'autre.
      oauthClientFor: async () => ({ clientId: "client-1", clientSecret: "" }),
      ensureOAuthClient: async () => ({
        clientId: "client-1",
        clientSecret: "",
      }),
      recordConnection: async () => ({ replacedGrant: null }),
      discoverToolsOnConnect: async () => null,
    };
    return new Hono().route(
      "/api/plugins",
      createPluginRoutes(store as never, signedIn(), async () => true, {
        publicUrl: "https://openbot.example",
        appUrl: "https://app.example",
        encryptionKey: KEY,
        personHasAccess: async () => true,
      }),
    );
  }

  /** Lance `run` avec cet annuaire écrit, et note chaque adresse que le serveur demande. */
  async function withDirectory<T>(
    written: Record<string, string>,
    run: (asked: string[]) => Promise<T>,
  ): Promise<T> {
    const saved = Object.fromEntries(
      DIRECTORY_VARIABLES.map((name) => [name, process.env[name]]),
    );
    for (const name of DIRECTORY_VARIABLES) delete process.env[name];
    Object.assign(process.env, written);
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      asked.push(String(input instanceof Request ? input.url : input));
      return new Response("{}", { status: 500 });
    }) as unknown as typeof fetch;
    try {
      return await run(asked);
    } finally {
      globalThis.fetch = realFetch;
      for (const name of DIRECTORY_VARIABLES) {
        const value = saved[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }

  for (const [label, written] of [
    ["sans annuaire", {}],
    ["avec une ligne vide", { MICROSOFT_365_TENANT_ID: "" }],
  ] as const) {
    test(`${label} : refusé, sans cookie, et rien ne part vers Microsoft`, async () => {
      await withDirectory(written, async (asked) => {
        const response = await routes().request(
          "http://t/api/plugins/servers/microsoft-365/connect",
          { method: "POST" },
        );
        expect(response.status).toBe(409);
        expect(((await response.json()) as { error: string }).error).toContain(
          "isn't set up yet",
        );
        expect(response.headers.get("set-cookie")).toBeNull();
        expect(asked).toEqual([]);
      });
    });
  }

  test("avec l'annuaire écrit : la page de consentement de cet annuaire, et aucun appel du serveur", async () => {
    await withDirectory({ MICROSOFT_365_TENANT_ID: GUID }, async (asked) => {
      const response = await routes().request(
        "http://t/api/plugins/servers/microsoft-365/connect",
        { method: "POST" },
      );
      expect(response.status).toBe(200);
      const { authorizationUrl } = (await response.json()) as {
        authorizationUrl: string;
      };
      const consent = new URL(authorizationUrl);
      expect(`${consent.origin}${consent.pathname}`).toBe(
        `https://login.microsoftonline.com/${GUID}/oauth2/v2.0/authorize`,
      );
      expect(asked).toEqual([]);
    });
  });
});
