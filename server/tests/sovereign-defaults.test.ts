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
import {
  avertissementsDeLaFermeture,
  CLES_DES_FONCTIONS_NON_RETENUES,
  clesRouvertes,
  FONCTIONS_NON_RETENUES,
  fermerLesFonctionsNonRetenues,
  fonctionDeLaVariable,
  VARIABLES_DU_BUREAU_ET_DU_MOBILE,
} from "../src/fonctions-non-retenues";
import { createModelCatalogue } from "../src/model-catalogue";
import { selectProviderWiring } from "../src/plugins/provider-wiring";
import { inboundEmailConfigFromEnv } from "../src/responsibilities/email";
import { webBotAuthFromEnv } from "../src/web-bot-auth";
import { testEnvironment } from "./support/environment";
import {
  toutesLesVariablesNonRetenues,
  VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES,
  VARIABLES_PAR_FONCTION,
} from "./support/fonctions-non-retenues";

// Importer le module l'applique à process.env : on remet l'environnement des autres tests en état.
// La porte des fonctions non retenues (#206) en retire aussi des variables : on les remet.
const before = { ...process.env };
const { applySovereignDefaults, CLOSED_BY_DEFAULT, FORCED } = await import(
  "../src/sovereign-defaults"
);
afterAll(() => {
  for (const name of [
    ...Object.keys(FORCED),
    ...Object.keys(CLOSED_BY_DEFAULT),
    ...Object.keys(before),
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

/**
 * Le profil souverain entier, tel que l'import du module l'applique : les défauts, puis la porte des
 * fonctions non retenues (#206).
 */
function profil(
  environment: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  applySovereignDefaults(environment);
  fermerLesFonctionsNonRetenues(environment);
  return environment;
}

/**
 * Le module importé dans un processus à part, lancé hors du dépôt avec `environment` et rien d'autre
 * (sinon Bun chargerait un `.env` ou un `bunfig.toml` de la machine) : ce que l'import a laissé dans
 * process.env, et ce qu'il a écrit sur la sortie d'erreur.
 */
function importerDans(environment: Record<string, string>) {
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
      env: { PATH: process.env.PATH ?? "", ...environment },
    });
    return {
      exitCode: child.exitCode,
      seen:
        child.exitCode === 0
          ? (JSON.parse(child.stdout.toString()) as Record<string, string>)
          : {},
      stderr: child.stderr.toString(),
    };
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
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

  test("l'importer retire les variables des fonctions non retenues, et le dit par leur nom seul (#206)", () => {
    const posees = {
      ...toutesLesVariablesNonRetenues(),
      ...VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES,
    };
    const { exitCode, seen, stderr } = importerDans({
      ...posees,
      OPENAI_API_KEY: "cle-des-modeles",
    });
    expect(exitCode).toBe(0);
    expect(Object.keys(posees).filter((name) => name in seen)).toEqual([]);
    expect(seen.OPENAI_API_KEY).toBe("cle-des-modeles");
    const avertissements = stderr
      .split("\n")
      .filter((ligne) => ligne.trim() !== "")
      .map(
        (ligne) => JSON.parse(ligne) as { type: string; variables: string[] },
      );
    expect(
      avertissements.map(({ type, variables }) => ({ type, variables })),
    ).toEqual([
      {
        type: "variables-non-retenues-ignorees",
        variables: Object.keys(toutesLesVariablesNonRetenues()).sort(),
      },
      {
        type: "variables-bureau-mobile-ignorees",
        variables: Object.keys(VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES).sort(),
      },
    ]);
    // Les noms seulement, jamais les valeurs.
    expect(stderr).not.toContain("factice");
    expect(stderr).not.toContain("example.com");
  });

  test("une clé inconnue de OPENBOT_UPSTREAM_FEATURES refuse le démarrage, avec son message (#206)", () => {
    const { exitCode, stderr } = importerDans({
      OPENBOT_UPSTREAM_FEATURES: "composio, slack",
      COMPOSIO_API_KEY: "cle-composio-factice",
    });
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain(
      "La fonction “slack” de OPENBOT_UPSTREAM_FEATURES n'existe pas. Clés admises : composio, arcade, opentag, twilio, inbound-email, voice, web-bot-auth, personal-edition.",
    );
  });

  test("première importation de index.ts", () => {
    const source = readFileSync(`${import.meta.dir}/../src/index.ts`, "utf8");
    const first = source.match(/^import\s[^;]*;/m)?.[0];
    expect(first).toBe('import "./sovereign-defaults";');
  });

  // Escouade (#994) : en premier, comme dans index.ts, avant `eventsource` lui-même ; et `eventsource`
  // reste chargé avant index.ts, pour le transport SSE du SDK MCP.
  test("production-entry.ts l'importe en premier, avant eventsource et index.ts (#994)", () => {
    const source = readFileSync(
      `${import.meta.dir}/../src/production-entry.ts`,
      "utf8",
    );
    const imports = [...source.matchAll(/^import\s[^;]*;/gm)].map(
      (found) => found[0],
    );
    expect(imports).toEqual([
      'import "./sovereign-defaults";',
      'import "eventsource";',
    ]);
    expect(source.indexOf('import "eventsource";')).toBeLessThan(
      source.indexOf('await import("./index");'),
    );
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

/*
 * #490 : l'interface écrite en HTML a son propre interrupteur, fermé par défaut, que celui des
 * interfaces A2UI n'ouvre pas. Ce que le navigateur en lit (`/api/capabilities`), et ce que le runtime
 * annonce (`openGenerativeUIEnabled`) sont tenus par `health.test.ts` et `copilot.test.ts`.
 */
describe("interfaces générées en HTML : fermées par défaut (#490)", () => {
  const generativeHtml = (overrides: Record<string, string | undefined>) =>
    loadConfig(defaults(testEnvironment(overrides))).generativeHtml;

  test("éteintes quand rien n'est écrit, et `false` écrit", () => {
    expect(generativeHtml({})).toBe(false);
    expect(defaults(testEnvironment({})).OPENBOT_GENERATIVE_UI_HTML).toBe(
      "false",
    );
  });

  test("les interfaces A2UI ouvertes ne les ouvrent pas", () => {
    expect(generativeHtml({ OPENBOT_GENERATIVE_UI: "true" })).toBe(false);
  });

  test("une ligne vide ne les rallume pas", () => {
    expect(
      generativeHtml({
        OPENBOT_GENERATIVE_UI: "true",
        OPENBOT_GENERATIVE_UI_HTML: "",
      }),
    ).toBe(false);
  });

  test("allumées par l'exploitant qui écrit true, avec les interfaces A2UI", () => {
    expect(
      generativeHtml({
        OPENBOT_GENERATIVE_UI: "true",
        OPENBOT_GENERATIVE_UI_HTML: "true",
      }),
    ).toBe(true);
    expect(generativeHtml({ OPENBOT_GENERATIVE_UI_HTML: "true" })).toBe(false);
  });
});

/*
 * #1041 : les composants du banc d'essai dans les conversations, fermés par défaut. Ce que le
 * navigateur en lit (`/api/capabilities`) est tenu par `health.test.ts`, ce que `/published` rend par
 * `sandboxed-routes.test.ts`.
 */
describe("composants du banc d'essai : fermés par défaut (#1041)", () => {
  const sandboxedComponents = (overrides: Record<string, string | undefined>) =>
    loadConfig(defaults(testEnvironment(overrides))).sandboxedComponents;

  test("fermés quand rien n'est écrit, et `false` écrit", () => {
    expect(sandboxedComponents({})).toBe(false);
    expect(defaults(testEnvironment({})).OPENBOT_SANDBOXED_COMPONENTS).toBe(
      "false",
    );
  });

  test("une ligne vide ne les rouvre pas", () => {
    expect(sandboxedComponents({ OPENBOT_SANDBOXED_COMPONENTS: "" })).toBe(
      false,
    );
    expect(sandboxedComponents({ OPENBOT_SANDBOXED_COMPONENTS: "  " })).toBe(
      false,
    );
  });

  test("ouverts par l'exploitant qui écrit true", () => {
    expect(sandboxedComponents({ OPENBOT_SANDBOXED_COMPONENTS: "true" })).toBe(
      true,
    );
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

describe("courtiers Composio et Arcade : ouverts seulement par la porte et leur clé (#206)", () => {
  function wiringFor(overrides: Record<string, string | undefined>) {
    const built: string[] = [];
    const config = loadConfig(profil(testEnvironment(overrides)));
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

  test("la clé seule n'ouvre plus rien : la porte la retire", () => {
    for (const overrides of [
      { COMPOSIO_API_KEY: "cle-composio" },
      { ARCADE_API_KEY: "cle-arcade" },
      { ARCADE_API_KEY: "cle-arcade", OPENBOT_BROKER_PROVIDER: "arcade" },
      // Une autre fonction rouverte ne rouvre pas les courtiers.
      { COMPOSIO_API_KEY: "cle-composio", OPENBOT_UPSTREAM_FEATURES: "voice" },
    ]) {
      const { wiring, built } = wiringFor(overrides);
      expect({ overrides, provider: wiring.provider, built }).toEqual({
        overrides,
        provider: null,
        built: [],
      });
    }
  });

  test("la clé de la porte et la clé posée par l'exploitant ouvrent son courtier, et lui seul", () => {
    const { wiring, built } = wiringFor({
      ARCADE_API_KEY: "cle-arcade",
      COMPOSIO_API_KEY: "cle-composio",
      OPENBOT_UPSTREAM_FEATURES: "arcade",
    });
    expect(wiring.provider).toBe("arcade");
    expect(built).toEqual(["arcade"]);
  });

  test("OPENBOT_BROKER_PROVIDER qui nomme un courtier fermé est retiré, et ne fait pas refuser le démarrage", () => {
    const { wiring, built } = wiringFor({
      ARCADE_API_KEY: "cle-arcade",
      OPENBOT_BROKER_PROVIDER: "composio",
      OPENBOT_UPSTREAM_FEATURES: "arcade",
    });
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

  test("OPENBOT_EXPO_PUSH=true les ouvre vers exp.host, pour le consommateur seul", () => {
    const configured = providers({
      EXPO_PROJECT_ID: PROJECT,
      OPENBOT_EXPO_PUSH: "true",
    });
    expect(configured.push).toBeDefined();
    expect(configured.pushProjectId).toBe(PROJECT);
  });

  test("sous le profil souverain, rien ne les ouvre : la porte retire ces variables, quelles que soient les clés (#206)", () => {
    for (const porte of [
      undefined,
      CLES_DES_FONCTIONS_NON_RETENUES.join(","),
    ]) {
      const configured = providers(
        profil({
          EXPO_PROJECT_ID: PROJECT,
          EXPO_ACCESS_TOKEN: "jeton-expo",
          OPENBOT_EXPO_PUSH: "true",
          ...(porte ? { OPENBOT_UPSTREAM_FEATURES: porte } : {}),
        }),
      );
      expect(configured.push).toBeUndefined();
      expect(configured.pushProjectId).toBeUndefined();
    }
  });
});

describe("fonctions non retenues : une seule porte, OPENBOT_UPSTREAM_FEATURES (#206)", () => {
  const toutes = toutesLesVariablesNonRetenues();
  const bureau = VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES;

  /** Les variables non retenues et du bureau qui restent après la porte, triées. */
  function restantes(porte?: string): string[] {
    const environment: Record<string, string | undefined> = {
      ...toutes,
      ...bureau,
      OPENAI_API_KEY: "cle-des-modeles",
      ...(porte === undefined ? {} : { OPENBOT_UPSTREAM_FEATURES: porte }),
    };
    fermerLesFonctionsNonRetenues(environment);
    expect(environment.OPENAI_API_KEY).toBe("cle-des-modeles");
    expect(environment.OPENBOT_UPSTREAM_FEATURES).toBe(porte);
    return Object.keys(environment)
      .filter(
        (name) =>
          name !== "OPENAI_API_KEY" && name !== "OPENBOT_UPSTREAM_FEATURES",
      )
      .sort();
  }

  test("chaque règle de la table a au moins une variable dans le relevé des tests", () => {
    for (const cle of CLES_DES_FONCTIONS_NON_RETENUES) {
      const { variables, quandElleVaut } = FONCTIONS_NON_RETENUES[cle];
      const relevees = VARIABLES_PAR_FONCTION[cle];
      for (const variable of variables)
        expect({
          cle,
          variable,
          relevee: Object.keys(relevees).some((name) =>
            variable.endsWith("_")
              ? name.startsWith(variable)
              : name === variable,
          ),
        }).toEqual({ cle, variable, relevee: true });
      // Une variable partagée ne peut valoir qu'une fonction à la fois dans le relevé : ses règles
      // sont tenues par « une variable partagée n'est retirée que… », plus bas.
      for (const variable of Object.keys(quandElleVaut ?? {}))
        expect(["OPENBOT_BROKER_PROVIDER", "OPENBOT_EDITION"]).toContain(
          variable,
        );
      for (const [name, valeur] of Object.entries(relevees))
        expect({ name, cle: fonctionDeLaVariable(name, valeur) }).toEqual({
          name,
          cle,
        });
    }
    expect(Object.keys(bureau).sort()).toEqual(
      [...VARIABLES_DU_BUREAU_ET_DU_MOBILE].sort(),
    );
  });

  test("sans OPENBOT_UPSTREAM_FEATURES, toutes sont retirées, et rien d'autre", () => {
    expect(restantes()).toEqual([]);
    expect(restantes("")).toEqual([]);
    expect(restantes(" , ")).toEqual([]);
  });

  for (const cle of CLES_DES_FONCTIONS_NON_RETENUES)
    test(`${cle} rouvre ses variables, et elles seules`, () => {
      expect(restantes(cle)).toEqual(
        Object.keys(VARIABLES_PAR_FONCTION[cle]).sort(),
      );
    });

  test("toutes les clés à la fois rouvrent toutes les fonctions, et aucune ne rouvre le bureau ni le mobile", () => {
    expect(restantes(CLES_DES_FONCTIONS_NON_RETENUES.join(","))).toEqual(
      Object.keys(toutes).sort(),
    );
  });

  test("les clés se séparent par des virgules ou des espaces, dans l'ordre de la table", () => {
    expect(
      clesRouvertes({
        OPENBOT_UPSTREAM_FEATURES: " voice,composio  web-bot-auth ,voice\n",
      }),
    ).toEqual(["composio", "voice", "web-bot-auth"]);
    expect(clesRouvertes({})).toEqual([]);
  });

  test("une clé inconnue refuse le démarrage avec son message, avant de rien retirer", () => {
    for (const ecrite of [
      "slack",
      "COMPOSIO",
      "Voice",
      "web_bot_auth",
      "toString",
      "constructor",
      "composio;arcade",
    ]) {
      const environment: Record<string, string | undefined> = {
        OPENBOT_UPSTREAM_FEATURES: `composio,${ecrite}`,
        VOICE_PROVIDER: "xai-realtime",
      };
      expect(() => fermerLesFonctionsNonRetenues(environment)).toThrow(
        `La fonction “${ecrite}” de OPENBOT_UPSTREAM_FEATURES n'existe pas. Clés admises : composio, arcade, opentag, twilio, inbound-email, voice, web-bot-auth, personal-edition.`,
      );
      expect(environment.VOICE_PROVIDER).toBe("xai-realtime");
    }
    expect(() =>
      loadConfig(testEnvironment({ OPENBOT_UPSTREAM_FEATURES: "sms" })),
    ).toThrow("La fonction “sms” de OPENBOT_UPSTREAM_FEATURES n'existe pas.");
  });

  test("une variable partagée n'est retirée que quand sa valeur nomme une fonction fermée", () => {
    const apres = (written: Record<string, string>) => {
      const environment: Record<string, string | undefined> = { ...written };
      fermerLesFonctionsNonRetenues(environment);
      return environment;
    };
    expect(apres({ OPENBOT_EDITION: "team" })).toEqual({
      OPENBOT_EDITION: "team",
    });
    expect(apres({ OPENBOT_EDITION: " personal " })).toEqual({});
    expect(
      apres({
        OPENBOT_EDITION: "personal",
        OPENBOT_UPSTREAM_FEATURES: "personal-edition",
      }).OPENBOT_EDITION,
    ).toBe("personal");
    // Une faute de frappe reste : `config.ts` la refuse, comme avant.
    expect(apres({ OPENBOT_BROKER_PROVIDER: "composoi" })).toEqual({
      OPENBOT_BROKER_PROVIDER: "composoi",
    });
    expect(
      apres({
        OPENBOT_BROKER_PROVIDER: "arcade",
        OPENBOT_UPSTREAM_FEATURES: "composio",
      }).OPENBOT_BROKER_PROVIDER,
    ).toBeUndefined();
    expect(
      apres({
        OPENBOT_BROKER_PROVIDER: "composio",
        OPENBOT_UPSTREAM_FEATURES: "composio",
      }).OPENBOT_BROKER_PROVIDER,
    ).toBe("composio");
    expect(
      apres({
        OPENBOT_BROKER_PROVIDER: "arcade",
        OPENBOT_UPSTREAM_FEATURES: "arcade",
      }).OPENBOT_BROKER_PROVIDER,
    ).toBe("arcade");
    expect(apres({ OPENBOT_BROKER_PROVIDER: "arcade" })).toEqual({});
  });

  test("une variable vide est retirée sans être nommée", () => {
    const environment: Record<string, string | undefined> = {
      COMPOSIO_API_KEY: "",
      VOICE_PROVIDER: "  ",
      EXPO_PROJECT_ID: "",
      OPENTAG_URL: "https://opentag.example.com",
    };
    const fermeture = fermerLesFonctionsNonRetenues(environment);
    expect(environment).toEqual({});
    expect(fermeture).toEqual({
      rouvertes: [],
      variablesNonRetenues: ["OPENTAG_URL"],
      fonctionsFermees: ["opentag"],
      variablesDuBureauEtDuMobile: [],
    });
  });

  test("les avertissements nomment les variables et les clés qui les rouvrent, jamais une valeur", () => {
    const fermeture = fermerLesFonctionsNonRetenues({
      COMPOSIO_API_KEY: "cle-composio-factice",
      OPENTAG_URL: "https://opentag.example.com",
      CLAUDE_CODE_OAUTH_TOKEN: "jeton-factice",
      EXPO_PROJECT_ID: "0b6c3a0e-2a5e-4a4c-9d5a-2f3b8f0c1d2e",
    });
    expect(avertissementsDeLaFermeture(fermeture)).toEqual([
      {
        type: "variables-non-retenues-ignorees",
        variables: ["COMPOSIO_API_KEY", "OPENTAG_URL"],
        fonctions: ["composio", "opentag"],
        message:
          "Variables ignorées : COMPOSIO_API_KEY, OPENTAG_URL. Ces fonctions ne sont pas prises en charge. OPENBOT_UPSTREAM_FEATURES les rouvre, sans prise en charge (voir docs/configuration.md).",
      },
      {
        type: "variables-bureau-mobile-ignorees",
        variables: ["CLAUDE_CODE_OAUTH_TOKEN", "EXPO_PROJECT_ID"],
        message:
          "Variables ignorées : CLAUDE_CODE_OAUTH_TOKEN, EXPO_PROJECT_ID. Elles servent l'application de bureau ou l'application mobile, qui ne sont pas livrées.",
      },
    ]);
    expect(
      avertissementsDeLaFermeture(fermerLesFonctionsNonRetenues({})),
    ).toEqual([]);
  });

  describe("le vrai consommateur de chaque fonction n'ouvre rien sans sa clé, et s'ouvre avec", () => {
    test("Slack et Teams par OpenTag, SMS par Twilio", () => {
      const {
        SLACK_BOT_TOKEN: _a,
        SLACK_CLIENT_ID: _b,
        SLACK_CLIENT_SECRET: _c,
        SLACK_TEAM_ID: _d,
        SLACK_SIGNING_SECRET: _e,
        ...opentag
      } = VARIABLES_PAR_FONCTION.opentag;
      const written = { ...opentag, ...VARIABLES_PAR_FONCTION.twilio };
      const ferme = configuredDeliveryProviders(
        "https://escouade.test",
        profil({ ...written }),
      );
      expect(ferme.slack).toBeUndefined();
      expect(ferme.teams).toBeUndefined();
      expect(ferme.sms).toBeUndefined();
      const ouvert = configuredDeliveryProviders(
        "https://escouade.test",
        profil({ ...written, OPENBOT_UPSTREAM_FEATURES: "opentag,twilio" }),
      );
      expect(ouvert.slack).toBeDefined();
      expect(ouvert.sms).toBeDefined();
    });

    test("l'ancien Slack direct ne fait plus refuser le démarrage sans la clé d'OpenTag", () => {
      const slack = { SLACK_BOT_TOKEN: "jeton-slack" };
      expect(() =>
        configuredDeliveryProviders(
          "https://escouade.test",
          profil({ ...slack }),
        ),
      ).not.toThrow();
      expect(() =>
        configuredDeliveryProviders(
          "https://escouade.test",
          profil({ ...slack, OPENBOT_UPSTREAM_FEATURES: "opentag" }),
        ),
      ).toThrow("Direct Slack delivery was replaced by the OpenTag pairing.");
    });

    test("courriel entrant par Amazon SES", () => {
      const written = VARIABLES_PAR_FONCTION["inbound-email"];
      expect(inboundEmailConfigFromEnv(profil({ ...written }))).toBeNull();
      expect(
        inboundEmailConfigFromEnv(
          profil({ ...written, OPENBOT_UPSTREAM_FEATURES: "inbound-email" }),
        ),
      ).toEqual({
        domain: "courriel.example.com",
        topicArns: ["arn:aws:sns:eu-west-3:000000000000:escouade-factice"],
      });
    });

    test("voix en direct", () => {
      const written = VARIABLES_PAR_FONCTION.voice;
      expect(
        loadConfig(profil(testEnvironment(written))).voice,
      ).toBeUndefined();
      expect(
        loadConfig(
          profil(
            testEnvironment({ ...written, OPENBOT_UPSTREAM_FEATURES: "voice" }),
          ),
        ).voice,
      ).toBeDefined();
    });

    test("Web Bot Auth", () => {
      const options = {
        publicUrl: "https://escouade.example.fr",
        keyEncryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      };
      expect(webBotAuthFromEnv(profil({ WEB_BOT_AUTH: "on" }), options)).toBe(
        undefined,
      );
      expect(
        webBotAuthFromEnv(
          profil({
            WEB_BOT_AUTH: "on",
            OPENBOT_UPSTREAM_FEATURES: "web-bot-auth",
          }),
          options,
        )?.agent,
      ).toBe("https://escouade.example.fr");
    });

    test("édition personnelle", () => {
      const personal = { OPENBOT_EDITION: "personal" };
      expect(loadConfig(profil(testEnvironment(personal))).edition).toBe(
        "team",
      );
      // Rouverte, elle est lue : ses exigences refusent cet environnement d'équipe.
      expect(() =>
        loadConfig(
          profil(
            testEnvironment({
              ...personal,
              OPENBOT_UPSTREAM_FEATURES: "personal-edition",
            }),
          ),
        ),
      ).toThrow("OPENBOT_EDITION=personal");
    });

    test("/api/capabilities annonce les clés rouvertes, et rien d'autre", async () => {
      async function annoncees(written: Record<string, string>) {
        const app = createApp(loadConfig(profil(testEnvironment(written))));
        const response = await app.request(
          "http://openbot.local/api/capabilities",
        );
        const body = await response.text();
        expect(body).not.toContain("factice");
        return (JSON.parse(body) as { upstreamFeatures?: unknown })
          .upstreamFeatures;
      }
      expect(await annoncees({})).toEqual([]);
      expect(
        await annoncees({
          ...VARIABLES_PAR_FONCTION.voice,
          OPENBOT_UPSTREAM_FEATURES: "voice composio",
        }),
      ).toEqual(["composio", "voice"]);
    });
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
