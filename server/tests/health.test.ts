import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

const app = createApp(
  loadConfig({
    // Escouade : les interfaces générées sont fermées par défaut ; ce test les ouvre pour lire ce
    // que le navigateur reçoit quand elles le sont.
    ...testEnvironment({ OPENBOT_GENERATIVE_UI: "true" }),
  }),
);

describe("health endpoint", () => {
  test("reports the server as healthy", async () => {
    const response = await app.request("http://openbot.local/health");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });
});

describe("runtime capabilities", () => {
  test("annonce les services sans donner leurs noms", async () => {
    const configured = createApp({
      ...loadConfig(testEnvironment()),
      services: ["Finances de test"],
    });
    const response = await configured.request("/api/capabilities");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body).servicesEnabled).toBe(true);
    expect(body).not.toContain("Finances de test");
  });

  test("reports transcription without exposing its endpoint, model, or key", async () => {
    const configured = createApp(
      loadConfig(
        testEnvironment({
          TRANSCRIPTION_PROVIDER: "openai-compatible",
          TRANSCRIPTION_BASE_URL: "https://speech.private.example/v1",
          TRANSCRIPTION_MODEL: "private-speech-model",
          TRANSCRIPTION_API_KEY: "private-speech-key",
        }),
      ),
    );
    const response = await configured.request("/api/capabilities");
    const body = await response.text();
    expect(JSON.parse(body).transcription).toBe(true);
    expect(body).not.toContain("private");
  });
  test("reports the runtime without exposing configuration secrets", async () => {
    const response = await app.request("http://openbot.local/api/capabilities");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      mode: "postgres",
      servicesEnabled: false,
      durableHistory: true,
      // Opened above (Escouade: off by default). The browser reads this to decide whether to offer
      // the tool that generates an interface, so it has to be here and not only in the runtime.
      generativeUi: true,
      // Escouade (#490) : l'interface en HTML a son propre interrupteur, que le précédent n'ouvre pas.
      generativeHtml: false,
      // Escouade (#1041) : les composants du banc d'essai, fermés dans les conversations.
      sandboxedComponents: false,
      // Off: this deployment has an identity provider, so it is not somebody's local trial.
      localEvaluation: false,
      // Which product this is. The app trims its screens for the personal edition.
      edition: "team",
      transcription: false,
      // Escouade (#108) : l'OCR des PDF scannés, coupé sans les variables OCR_*.
      pdfOcr: false,
      // Escouade (#110): on when nothing is written, as upstream; sovereign-defaults.ts writes false
      // before the server reads it (see sovereign-defaults.test.ts).
      browserDictation: true,
      voice: false,
      // Escouade (#206) : les fonctions non retenues rouvertes par OPENBOT_UPSTREAM_FEATURES, par
      // leur clé ; aucune ici.
      upstreamFeatures: [],
      // Names only. The sign-in screen reads this to know which buttons to draw.
      authProviders: ["google"],
      // A boolean, not a list: naming the registered providers would tell anybody who loads the
      // sign-in page which companies use this deployment.
      ssoConfigured: false,
      ssoRequired: false,
    });
  });

  // This endpoint has no authentication, so a projection bug here publishes deployment secrets to
  // anyone who asks.
  test("never serves the deployment's credentials", async () => {
    const response = await app.request("http://openbot.local/api/capabilities");
    const body = await response.text();
    const parsed = (await new Response(body).json()) as Record<string, unknown>;

    expect(body).not.toContain("managed-agent-token");
    // The settings object itself must not be projected, whatever it happens to hold today.
    expect(Object.keys(parsed)).toEqual([
      "mode",
      "servicesEnabled",
      "durableHistory",
      "generativeUi",
      "generativeHtml",
      "sandboxedComponents",
      "localEvaluation",
      "edition",
      "transcription",
      "pdfOcr",
      "browserDictation",
      "voice",
      "upstreamFeatures",
      "authProviders",
      "ssoConfigured",
      "ssoRequired",
    ]);
    // The provider list is names, never the clients and secrets behind them.
    expect(body).not.toContain("google-client-secret");
  });

  /*
   * The answer has to reach the browser, not just the runtime.
   *
   * The app offers the model the tool that generates an interface, and it decides whether to from
   * this field. The two halves disagreeing is the one configuration this capability must not be able
   * to end up in: runtime-only means the tool is never offered, browser-only means a Bot writes a
   * whole interface that nothing renders.
   */
  test("reports generated interfaces as off when the deployment opts out", async () => {
    const disabled = createApp(
      loadConfig(testEnvironment({ OPENBOT_GENERATIVE_UI: "false" })),
    );

    const response = await disabled.request(
      "http://openbot.local/api/capabilities",
    );

    expect(response.status).toBe(200);
    expect((await response.json()).generativeUi).toBe(false);
  });

  // Escouade (#490) : l'interface écrite en HTML, annoncée au navigateur seulement quand l'exploitant
  // a ouvert les deux interrupteurs.
  test("annonce l'interface en HTML seulement avec son propre interrupteur", async () => {
    const annonce = async (environment: Record<string, string>) =>
      (
        await (
          await createApp(loadConfig(testEnvironment(environment))).request(
            "http://openbot.local/api/capabilities",
          )
        ).json()
      ).generativeHtml;
    expect(await annonce({ OPENBOT_GENERATIVE_UI: "true" })).toBe(false);
    expect(await annonce({ OPENBOT_GENERATIVE_UI_HTML: "true" })).toBe(false);
    expect(
      await annonce({
        OPENBOT_GENERATIVE_UI: "true",
        OPENBOT_GENERATIVE_UI_HTML: "true",
      }),
    ).toBe(true);
  });

  // Escouade (#1041) : les composants du banc d'essai, annoncés au navigateur seulement quand
  // l'exploitant les a ouverts, et sans les interfaces générées.
  test("annonce les composants du banc d'essai seulement avec leur interrupteur", async () => {
    const annonce = async (environment: Record<string, string>) =>
      (
        await (
          await createApp(loadConfig(testEnvironment(environment))).request(
            "http://openbot.local/api/capabilities",
          )
        ).json()
      ).sandboxedComponents;
    expect(await annonce({})).toBe(false);
    expect(
      await annonce({
        OPENBOT_GENERATIVE_UI: "true",
        OPENBOT_GENERATIVE_UI_HTML: "true",
      }),
    ).toBe(false);
    expect(await annonce({ OPENBOT_SANDBOXED_COMPONENTS: "true" })).toBe(true);
  });

  // Escouade (#108) : un booléen, jamais l'adresse, le modèle ni la clé de l'OCR.
  test("reports PDF OCR without exposing its endpoint, model, or key", async () => {
    const configured = createApp(
      loadConfig(
        testEnvironment({
          OCR_PROVIDER: "mistral",
          OCR_BASE_URL: "https://ocr.private.example/v1",
          OCR_MODEL: "private-ocr-model",
          OCR_API_KEY: "private-ocr-key",
        }),
      ),
    );
    const response = await configured.request("/api/capabilities");
    const body = await response.text();
    expect(JSON.parse(body).pdfOcr).toBe(true);
    expect(body).not.toContain("private");
  });

  // Escouade (#110): the composer shows no live microphone unless this says true.
  test("reports browser dictation as off when the deployment cuts it", async () => {
    const cut = createApp(
      loadConfig(testEnvironment({ OPENBOT_BROWSER_DICTATION: "false" })),
    );

    const response = await cut.request("http://openbot.local/api/capabilities");

    expect(response.status).toBe(200);
    expect((await response.json()).browserDictation).toBe(false);
  });

  // Escouade (#106) : la bannière d'hébergement de CopilotKit est retirée, et son champ avec. L'ancienne
  // variable, dans la configuration comme dans l'environnement du processus où l'amont la lisait,
  // ne le fait pas revenir.
  test("has no self-host banner, whatever the old variable says", async () => {
    const before = process.env.OPENBOT_SELF_HOST_BANNER;
    process.env.OPENBOT_SELF_HOST_BANNER = "true";
    try {
      const disabled = createApp(
        loadConfig(testEnvironment({ OPENBOT_SELF_HOST_BANNER: "true" })),
      );

      const response = await disabled.request(
        "http://openbot.local/api/capabilities",
      );

      expect(response.status).toBe(200);
      expect(await response.json()).not.toHaveProperty("selfHostBanner");
    } finally {
      if (before === undefined) delete process.env.OPENBOT_SELF_HOST_BANNER;
      else process.env.OPENBOT_SELF_HOST_BANNER = before;
    }
  });

  // One person running it for themselves is not somebody to offer help running it for a company.
  test("reports the personal edition, with no self-host banner", async () => {
    const personal = createApp(
      loadConfig(
        testEnvironment({
          GOOGLE_OAUTH_CLIENT_ID: undefined,
          GOOGLE_OAUTH_CLIENT_SECRET: undefined,
          BETTER_AUTH_SECRET: undefined,
          BETTER_AUTH_URL: undefined,
          INITIAL_ADMIN_EMAILS: undefined,
          OPENBOT_EDITION: "personal",
          OPENBOT_SINGLE_USER: "true",
          AGENT_COMPUTER_URL: "http://127.0.0.1:7000",
        }),
      ),
    );

    const body = await (
      await personal.request("http://openbot.local/api/capabilities")
    ).json();
    expect(body.edition).toBe("personal");
    expect(body).not.toHaveProperty("selfHostBanner");
  });
});

describe("authentication availability", () => {
  test("a single-person install answers Sign out as done, since it has no sign-in to end", async () => {
    // OpenBot Desktop: one person, no identity provider, no sessions. A page that still offers Sign
    // out must not be told "No identity provider is configured." for a button that cannot fail.
    const single = createApp(
      loadConfig(
        testEnvironment({
          OPENBOT_SINGLE_USER: "true",
          BETTER_AUTH_URL: undefined,
          BETTER_AUTH_SECRET: undefined,
          GOOGLE_OAUTH_CLIENT_ID: undefined,
          GOOGLE_OAUTH_CLIENT_SECRET: undefined,
          INITIAL_ADMIN_EMAILS: undefined,
        }),
      ),
    );
    const signOut = await single.request(
      "http://127.0.0.1:3001/api/auth/sign-out",
      { method: "POST" },
    );
    expect(signOut.status).toBe(200);
    await expect(signOut.json()).resolves.toEqual({ success: true });
    // Only Sign out: anything else that needs a provider still says there is none.
    const signIn = await single.request(
      "http://127.0.0.1:3001/api/auth/sign-in/social",
      { method: "POST" },
    );
    expect(signIn.status).toBe(503);
  });

  test("fails loudly when no identity provider has been configured", async () => {
    const response = await app.request(
      "http://openbot.local/api/auth/sign-in/social",
      { method: "POST" },
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "No identity provider is configured.",
    });
  });

  test("forwards auth requests to the configured Better Auth handler", async () => {
    const authenticatedApp = createApp(
      loadConfig({
        ...testEnvironment(),
      }),
      {
        handler: () => new Response("mounted", { status: 204 }),
      },
    );

    const response = await authenticatedApp.request(
      "http://openbot.local/api/auth/callback/google",
    );

    expect(response.status).toBe(204);
  });

  test("forwards logout requests to Better Auth", async () => {
    const authenticatedApp = createApp(
      loadConfig({
        ...testEnvironment(),
      }),
      {
        handler: () => new Response(null, { status: 204 }),
        api: {
          getSession: async () => null,
        },
      },
    );

    const response = await authenticatedApp.request(
      "http://openbot.local/api/auth/sign-out",
      { method: "POST" },
    );

    expect(response.status).toBe(204);
  });
});

/**
 * Who may register an identity provider.
 *
 * Better Auth's SSO plugin guards these with a session, which asks only that somebody is signed in.
 * That is the wrong bar: registering an IdP for a domain means anybody it vouches for can sign in,
 * so a plain user reaching it could mint themselves colleagues. These pin the gate in front of it.
 */
describe("identity provider registration", () => {
  function appFor(roles: ("admin" | "user")[], signedIn = true) {
    let reachedHandler = false;
    const app = createApp(
      loadConfig(testEnvironment()),
      {
        handler: () => {
          reachedHandler = true;
          return new Response(null, { status: 200 });
        },
        api: {
          getSession: async () =>
            signedIn ? { user: { id: "u1", email: "u1@openbot.test" } } : null,
        },
      } as never,
      { rolesForUser: async () => roles },
    );
    return { app, reached: () => reachedHandler };
  }

  const routes = [
    "/api/auth/sso/register",
    "/api/auth/sso/update-provider",
    "/api/auth/sso/delete-provider",
  ];

  test.each(routes)("refuses %s to a plain user", async (route) => {
    const { app, reached } = appFor(["user"]);

    const response = await app.request(`http://openbot.test${route}`, {
      method: "POST",
    });

    expect(response.status).toBe(403);
    // Refused in front of Better Auth, not by it: the plugin would have allowed this.
    expect(reached()).toBe(false);
  });

  test.each(routes)("refuses %s to somebody signed out", async (route) => {
    const { app, reached } = appFor([], false);

    const response = await app.request(`http://openbot.test${route}`, {
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(reached()).toBe(false);
  });

  test.each(routes)("lets an administrator through to %s", async (route) => {
    const { app, reached } = appFor(["admin"]);

    await app.request(`http://openbot.test${route}`, { method: "POST" });

    expect(reached()).toBe(true);
  });

  // Everything else under /api/auth is Better Auth's own business, including sign-in itself, which
  // by definition happens before anybody has a role.
  test("leaves the rest of the auth routes alone", async () => {
    const { app, reached } = appFor([], false);

    await app.request("http://openbot.test/api/auth/sign-in/social", {
      method: "POST",
    });

    expect(reached()).toBe(true);
  });
});
