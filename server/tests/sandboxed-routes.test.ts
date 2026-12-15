import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createApp } from "../src/app";
import type { AppVariables } from "../src/auth/guards";
import { createSandboxedRoutes } from "../src/components/sandboxed-routes";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * A component's title is what a person picks it out of the grid by, and what a Bot is told the
 * component is called. A title of spaces leaves both with nothing to read, and the slug's own
 * pattern check cannot catch it: the two are separate fields.
 *
 * The sibling endpoints already refuse one. `POST /api/servers/custom` and `POST /api/skills` both
 * take the trimmed value or answer 400; this route was the third of that shape.
 */

const ADMIN = {
  id: "u1",
  email: "admin@openbot.test",
  role: "admin",
} as const;

/** Un composant publié, tel que le banc d'essai le rend aux conversations. */
const PUBLIE = {
  name: "custom_carte",
  html: '<img id="i">',
  css: "",
  jsFunctions: "document.getElementById('i').src = window.__args.adresse;",
  argumentSchema: { type: "object" },
};

function app(
  role: "admin" | "user" = "admin",
  options: { inConversations: boolean } = { inConversations: false },
) {
  const saved: Array<{ slug: string; title: string }> = [];

  const store = {
    list: async () => [],
    published: async () => [PUBLIE],
    save: async (input: { slug: string; title: string }) => {
      saved.push({ slug: input.slug, title: input.title });
      return { name: input.slug, title: input.title };
    },
  } as never;

  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", { ...ADMIN, role });
    await next();
  };

  return {
    saved,
    hono: new Hono().route(
      "/api/sandboxed",
      createSandboxedRoutes(store, requireUser, options),
    ),
  };
}

const post = (body: Record<string, unknown>) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("saving a sandboxed component", () => {
  test("refuses a title that is only whitespace", async () => {
    const { saved, hono } = app();

    const response = await hono.request(
      "http://t/api/sandboxed",
      post({ slug: "weather_card", title: "   " }),
    );

    expect(response.status).toBe(400);
    expect(saved).toHaveLength(0);
  });

  test("refuses a missing title, as it always did", async () => {
    const { saved, hono } = app();

    const response = await hono.request(
      "http://t/api/sandboxed",
      post({ slug: "weather_card" }),
    );

    expect(response.status).toBe(400);
    expect(saved).toHaveLength(0);
  });

  test("stores a padded title without its padding", async () => {
    const { saved, hono } = app();

    const response = await hono.request(
      "http://t/api/sandboxed",
      post({ slug: "weather_card", title: "  Weather card  " }),
    );

    expect(response.status).toBe(200);
    expect(saved).toEqual([{ slug: "weather_card", title: "Weather card" }]);
  });

  test("leaves an ordinary title alone", async () => {
    const { saved, hono } = app();

    await hono.request(
      "http://t/api/sandboxed",
      post({ slug: "weather_card", title: "Weather card" }),
    );

    expect(saved).toEqual([{ slug: "weather_card", title: "Weather card" }]);
  });
});

/**
 * #1041 : le code d'un composant du banc d'essai tourne dans le cadre du SDK, qui charge ce qu'il
 * demande, avec des arguments écrits par le modèle. Le navigateur ne propose et ne dessine que ce que
 * `/published` lui rend : fermé (le défaut, `OPENBOT_SANDBOXED_COMPONENTS`), rien.
 */
describe("les composants publiés du banc d'essai, rendus aux conversations (#1041)", () => {
  const publies = async (options: { inConversations: boolean }) => {
    const { hono } = app("user", options);
    const response = await hono.request("http://t/api/sandboxed/published");
    expect(response.status).toBe(200);
    return ((await response.json()) as { components: unknown[] }).components;
  };

  test("fermé, aucun composant n'est rendu, même publié", async () => {
    expect(await publies({ inConversations: false })).toEqual([]);
  });

  test("ouvert par l'exploitant, le composant publié est rendu", async () => {
    expect(await publies({ inConversations: true })).toEqual([PUBLIE]);
  });

  test("fermé, la liste du banc d'essai reste à l'administrateur", async () => {
    const { hono } = app("admin", { inConversations: false });
    const response = await hono.request("http://t/api/sandboxed");
    expect(response.status).toBe(200);
  });
});

/**
 * #1041 : le câblage. `createApp` passe l'interrupteur de l'exploitant aux routes, et rien d'autre ne
 * les ouvre. Une instance d'une personne, sans base : le magasin ne sait que rendre le composant.
 */
describe("createApp ferme les composants publiés sur OPENBOT_SANDBOXED_COMPONENTS (#1041)", () => {
  const publiesPar = async (environment: Record<string, string>) => {
    const args = new Array(createApp.length) as unknown as Parameters<
      typeof createApp
    >;
    args[0] = loadConfig(
      testEnvironment({
        GOOGLE_OAUTH_CLIENT_ID: undefined,
        GOOGLE_OAUTH_CLIENT_SECRET: undefined,
        BETTER_AUTH_SECRET: undefined,
        BETTER_AUTH_URL: undefined,
        INITIAL_ADMIN_EMAILS: undefined,
        OPENBOT_SINGLE_USER: "true",
        ...environment,
      }),
    );
    // Le 16e paramètre : le magasin du banc d'essai.
    args[15] = {
      list: async () => [],
      published: async () => [PUBLIE],
    } as never;
    const response = await createApp(...args).request(
      "http://127.0.0.1:3001/api/sandboxed/published",
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { components: unknown[] }).components;
  };

  test("rien d'écrit : aucun composant", async () => {
    expect(await publiesPar({})).toEqual([]);
  });

  test("les interfaces générées ouvertes n'en rendent pas davantage", async () => {
    expect(
      await publiesPar({
        OPENBOT_GENERATIVE_UI: "true",
        OPENBOT_GENERATIVE_UI_HTML: "true",
      }),
    ).toEqual([]);
  });

  test("OPENBOT_SANDBOXED_COMPONENTS=true : le composant publié", async () => {
    expect(await publiesPar({ OPENBOT_SANDBOXED_COMPONENTS: "true" })).toEqual([
      PUBLIE,
    ]);
  });
});
