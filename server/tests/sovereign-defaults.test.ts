// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Les réglages du fork souverain : ce qui est forcé, ce qui est fermé par défaut, et ce qui le rouvre.
 *
 * Chaque test part de `applySovereignDefaults` puis fait tourner le vrai consommateur de la variable,
 * avec un `fetch` qui note tout ce qui sort. Il échoue donc si la valeur par défaut disparaît comme
 * si le consommateur rouvre le flux de lui-même.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { configuredDeliveryProviders } from "../src/delivery/routes";
import { createModelCatalogue } from "../src/model-catalogue";
import { selectProviderWiring } from "../src/plugins/provider-wiring";
import { testEnvironment } from "./support/environment";

// Importer le module l'applique à process.env : on remet l'environnement des autres tests en état.
const before = { ...process.env };
const { applySovereignDefaults, CLOSED_BY_DEFAULT, FORCED } = await import(
  "../src/sovereign-defaults"
);
afterAll(() => {
  for (const name of [
    ...Object.keys(FORCED),
    ...Object.keys(CLOSED_BY_DEFAULT),
  ]) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  }
});

const MODELS_DEV = "https://models.dev/api.json";

/** Un réseau qui répond une liste vide partout et note chaque adresse demandée. */
function recorder() {
  const asked: string[] = [];
  const fetcher = (async (url: string | URL | Request) => {
    asked.push(String(url instanceof Request ? url.url : url));
    return Response.json({ data: [] });
  }) as typeof fetch;
  return { asked, fetcher };
}

function defaults(
  environment: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  applySovereignDefaults(environment);
  return environment;
}

describe("le module est chargé avant tout le reste du serveur", () => {
  /*
   * Ce que fait la production : importer le module, sans rien appeler. Dans un processus à part,
   * lancé hors du dépôt avec un environnement vide (sinon Bun chargerait un `.env` ou un
   * `bunfig.toml` de la machine), et qui imprime ce que l'import a laissé dans process.env.
   */
  test("l'importer applique les défauts à process.env", () => {
    const empty = mkdtempSync(join(tmpdir(), "escouade-defauts-"));
    try {
      const module = join(import.meta.dir, "../src/sovereign-defaults.ts");
      const child = Bun.spawnSync({
        cmd: [
          process.execPath,
          "-e",
          `await import(${JSON.stringify(module)}); console.log(JSON.stringify(process.env));`,
        ],
        cwd: empty,
        env: { PATH: process.env.PATH ?? "" },
      });
      expect(child.exitCode).toBe(0);
      const seen = JSON.parse(child.stdout.toString()) as Record<
        string,
        string
      >;
      for (const [name, value] of Object.entries({
        ...FORCED,
        ...CLOSED_BY_DEFAULT,
      }))
        expect(seen[name]).toBe(value);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("première importation de index.ts", () => {
    const source = readFileSync(`${import.meta.dir}/../src/index.ts`, "utf8");
    const first = source.match(/^import\s[^;]*;/m)?.[0];
    expect(first).toBe('import "./sovereign-defaults";');
  });

  test("production-entry.ts l'importe avant index.ts", () => {
    const source = readFileSync(
      `${import.meta.dir}/../src/production-entry.ts`,
      "utf8",
    );
    const defaultsAt = source.indexOf('import "./sovereign-defaults";');
    expect(defaultsAt).toBeGreaterThan(-1);
    expect(defaultsAt).toBeLessThan(source.indexOf('import("./index")'));
  });
});

describe("la télémétrie est forcée", () => {
  test("une valeur contraire est écrasée", () => {
    const environment = defaults({
      COPILOTKIT_TELEMETRY_DISABLED: "0",
      DO_NOT_TRACK: "0",
      OPENBOT_PRODUCT_TELEMETRY: "1",
    });
    expect(environment).toMatchObject({
      COPILOTKIT_TELEMETRY_DISABLED: "1",
      DO_NOT_TRACK: "1",
      OPENBOT_PRODUCT_TELEMETRY: "0",
    });
  });
});

describe("models.dev : fermé par défaut", () => {
  const listing = { OPENAI_BASE_URL: "https://passerelle.test/v1" };

  async function askedBy(environment: Record<string, string | undefined>) {
    const { asked, fetcher } = recorder();
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "modele-test" },
      apiKey: async () => "cle-test",
      environment,
      fetch: fetcher,
      log: () => {},
    });
    await catalogue.read();
    return asked;
  }

  test("rien n'est demandé à models.dev quand rien n'est écrit", async () => {
    const environment = defaults({ ...listing });
    expect(environment.OPENBOT_MODEL_CAPABILITIES_URL).toBe("off");
    expect(await askedBy(environment)).toEqual([
      "https://passerelle.test/v1/models",
    ]);
  });

  test("une ligne vide ne rouvre rien", async () => {
    const environment = defaults({
      ...listing,
      OPENBOT_MODEL_CAPABILITIES_URL: "  ",
    });
    expect(await askedBy(environment)).not.toContain(MODELS_DEV);
    expect(environment.OPENBOT_MODEL_CAPABILITIES_URL).toBe("off");
  });

  test("un miroir nommé par l'exploitant est lu", async () => {
    const environment = defaults({
      ...listing,
      OPENBOT_MODEL_CAPABILITIES_URL: "https://miroir.test/api.json",
    });
    expect(await askedBy(environment)).toContain(
      "https://miroir.test/api.json",
    );
  });
});

describe("interfaces générées : fermées par défaut", () => {
  const generativeUi = (overrides: Record<string, string | undefined>) =>
    loadConfig(defaults(testEnvironment(overrides))).generativeUi;

  test("éteintes quand rien n'est écrit", () => {
    expect(generativeUi({})).toBe(false);
  });

  test("une ligne vide ne les rallume pas", () => {
    expect(generativeUi({ OPENBOT_GENERATIVE_UI: "" })).toBe(false);
  });

  test("allumées par l'exploitant qui écrit true", () => {
    expect(generativeUi({ OPENBOT_GENERATIVE_UI: "true" })).toBe(true);
  });

  test("une valeur mal écrite les laisse éteintes", () => {
    for (const value of ["off", "FALSE", "False", "no", "1", "oui"])
      expect(generativeUi({ OPENBOT_GENERATIVE_UI: value })).toBe(false);
  });
});

describe("dictée du navigateur : fermée par défaut (#110)", () => {
  const browserDictation = (overrides: Record<string, string | undefined>) =>
    loadConfig(defaults(testEnvironment(overrides))).browserDictation;

  /** Ce que le navigateur lit pour décider d'afficher le micro « live ». */
  async function announced(overrides: Record<string, string | undefined>) {
    const app = createApp(loadConfig(defaults(testEnvironment(overrides))));
    const response = await app.request("http://openbot.local/api/capabilities");
    return ((await response.json()) as { browserDictation?: unknown })
      .browserDictation;
  }

  test("coupée quand rien n'est écrit, et annoncée coupée au navigateur", async () => {
    expect(browserDictation({})).toBe(false);
    expect(await announced({})).toBe(false);
  });

  test("une ligne vide ne la rouvre pas", async () => {
    expect(browserDictation({ OPENBOT_BROWSER_DICTATION: "" })).toBe(false);
    expect(browserDictation({ OPENBOT_BROWSER_DICTATION: "  " })).toBe(false);
    expect(await announced({ OPENBOT_BROWSER_DICTATION: "" })).toBe(false);
  });

  test("ouverte par l'exploitant qui écrit true, et annoncée ouverte", async () => {
    expect(browserDictation({ OPENBOT_BROWSER_DICTATION: "true" })).toBe(true);
    expect(await announced({ OPENBOT_BROWSER_DICTATION: "true" })).toBe(true);
  });

  test("une valeur mal écrite refuse le démarrage au lieu de rouvrir ou de couper en silence", () => {
    for (const value of ["off", "FALSE", "True", "no", "1", "0", "oui"])
      expect(() =>
        browserDictation({ OPENBOT_BROWSER_DICTATION: value }),
      ).toThrow("OPENBOT_BROWSER_DICTATION must be true or false");
  });

  test("hors profil souverain, sans variable, elle reste ouverte comme dans l'amont", () => {
    expect(loadConfig(testEnvironment({})).browserDictation).toBe(true);
    expect(
      loadConfig(testEnvironment({ OPENBOT_BROWSER_DICTATION: "false" }))
        .browserDictation,
    ).toBe(false);
  });
});

describe("sources de mémoire automatiques : coupées par défaut (#178)", () => {
  const sources = (overrides: Record<string, string | undefined>) =>
    loadConfig(defaults(testEnvironment(overrides))).memoryDefaults.sources;

  test("coupées quand rien n'est écrit", () => {
    const environment = defaults(testEnvironment({}));
    expect(environment.OPENBOT_MEMORY_SOURCE_DEFAULTS).toBe("false");
    expect(sources({})).toBe(false);
  });

  test("une ligne vide ne les rouvre pas", () => {
    expect(sources({ OPENBOT_MEMORY_SOURCE_DEFAULTS: "" })).toBe(false);
    expect(sources({ OPENBOT_MEMORY_SOURCE_DEFAULTS: "  " })).toBe(false);
  });

  test("ouvertes par l'exploitant qui écrit true ou 1", () => {
    expect(sources({ OPENBOT_MEMORY_SOURCE_DEFAULTS: "true" })).toBe(true);
    expect(sources({ OPENBOT_MEMORY_SOURCE_DEFAULTS: "1" })).toBe(true);
  });

  test("une valeur mal écrite refuse le démarrage au lieu de les rouvrir", () => {
    for (const value of ["off", "FALSE", "True", "no", "oui"])
      expect(() => sources({ OPENBOT_MEMORY_SOURCE_DEFAULTS: value })).toThrow(
        `La valeur “${value}” de OPENBOT_MEMORY_SOURCE_DEFAULTS n'est pas reconnue : les valeurs admises sont true, 1, false et 0.`,
      );
  });

  test("hors profil souverain, sans variable, elles restent ouvertes comme dans l'amont", () => {
    expect(loadConfig(testEnvironment({})).memoryDefaults.sources).toBe(true);
  });
});

describe("courtiers Composio et Arcade : ouverts seulement par leur clé", () => {
  function wiringFor(overrides: Record<string, string | undefined>) {
    const built: string[] = [];
    const config = loadConfig(defaults(testEnvironment(overrides)));
    const wiring = selectProviderWiring(config, {
      composio: () => {
        built.push("composio");
        return { actions: {}, broker: {} } as never;
      },
      arcade: () => {
        built.push("arcade");
        return { actions: {}, broker: {} } as never;
      },
    });
    return { wiring, built };
  }

  test("sans clé, aucun client n'est construit et aucun courtier n'est actif", () => {
    const { wiring, built } = wiringFor({});
    expect(wiring.provider).toBeNull();
    expect(built).toEqual([]);
  });

  test("des clés vides n'ouvrent rien", () => {
    const { wiring, built } = wiringFor({
      COMPOSIO_API_KEY: "",
      ARCADE_API_KEY: " ",
    });
    expect(wiring.provider).toBeNull();
    expect(built).toEqual([]);
  });

  test("la clé posée par l'exploitant ouvre son courtier, et lui seul", () => {
    const { wiring, built } = wiringFor({ ARCADE_API_KEY: "cle-arcade" });
    expect(wiring.provider).toBe("arcade");
    expect(built).toEqual(["arcade"]);
  });
});

describe("notifications mobiles (Expo) : fermées sans autorisation écrite", () => {
  const PROJECT = "0b6c3a0e-2a5e-4a4c-9d5a-2f3b8f0c1d2e";
  const providers = (env: Record<string, string | undefined>) =>
    configuredDeliveryProviders("https://escouade.test", env);

  test("EXPO_PROJECT_ID seul n'ouvre rien : ni transport, ni inscription d'appareil", () => {
    const configured = providers({ EXPO_PROJECT_ID: PROJECT });
    expect(configured.push).toBeUndefined();
    expect(configured.pushProjectId).toBeUndefined();
  });

  test("une autorisation autre que true n'ouvre rien", () => {
    for (const value of ["", "1", "yes", "TRUE"])
      expect(
        providers({ EXPO_PROJECT_ID: PROJECT, OPENBOT_EXPO_PUSH: value }).push,
      ).toBeUndefined();
  });

  test("OPENBOT_EXPO_PUSH=true les ouvre vers exp.host", () => {
    const configured = providers({
      EXPO_PROJECT_ID: PROJECT,
      OPENBOT_EXPO_PUSH: "true",
    });
    expect(configured.push).toBeDefined();
    expect(configured.pushProjectId).toBe(PROJECT);
  });
});

describe("le service computer du conteneur reçoit DO_NOT_TRACK", () => {
  test("écrit après les variables transmises, donc aucune ne le rouvre", () => {
    const run = readFileSync(
      `${import.meta.dir}/../../docker/s6/s6-rc.d/computer/run`,
      "utf8",
    );
    const exec = run.slice(run.indexOf("exec s6-setuidgid pwuser env -i"));
    const forwarded = exec.indexOf('"$@"');
    const forced = exec.indexOf("DO_NOT_TRACK=1");
    expect(forwarded).toBeGreaterThan(-1);
    expect(forced).toBeGreaterThan(forwarded);
    expect(forced).toBeLessThan(exec.indexOf("/usr/local/bin/bun"));
  });
});
