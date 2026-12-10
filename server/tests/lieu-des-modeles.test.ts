// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setProductName } from "@openbot/shared/product-name";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import {
  avertissementDeLaListeHorsUe,
  entreesHorsUe,
  lieuDeLAdresse,
  lieuxDesModeles,
  refusDeLaListeHorsUe,
  refusDesModelesHorsUe,
  surLInstance,
  usagesDesModeles,
} from "../src/lieu-des-modeles";
import {
  createModelCatalogue,
  createModelRoutes,
} from "../src/model-catalogue";

/**
 * Escouade (#589) : où chaque modèle est servi, et le refus d'un modèle servi hors de l'Union
 * européenne sur une instance qui l'exige (`MODELES_EN_UE=exige`).
 */

const ALBERT = "https://albert.api.etalab.gouv.fr/v1";
const MISTRAL_UE = "https://api.eu.mistral.ai/v1";
const EXIGE = { MODELES_EN_UE: "exige" };

describe("le lieu d'une adresse, lu sans aucun appel", () => {
  test("Albert et l'adresse européenne de Mistral : dans l'Union européenne, connus du produit", () => {
    expect(lieuDeLAdresse(ALBERT, {})).toEqual({
      lieu: "ue",
      hote: "albert.api.etalab.gouv.fr",
      origine: "produit",
      fournisseur: "Albert",
      admis: true,
    });
    expect(lieuDeLAdresse(MISTRAL_UE, {})).toMatchObject({
      lieu: "ue",
      fournisseur: "Mistral",
    });
  });

  test("OpenAI, Anthropic, Google, xAI et OpenRouter : hors de l'Union européenne", () => {
    for (const [adresse, fournisseur] of [
      ["https://api.openai.com/v1", "OpenAI"],
      ["https://api.anthropic.com", "Anthropic"],
      ["https://generativelanguage.googleapis.com/v1beta", "Google"],
      ["https://api.x.ai/v1", "xAI"],
      ["https://openrouter.ai/api/v1", "OpenRouter"],
      // L'hôte se compare sans casse ni point final.
      ["https://API.OpenAI.com./v1", "OpenAI"],
    ] as const)
      expect([adresse, lieuDeLAdresse(adresse, {})]).toEqual([
        adresse,
        {
          lieu: "hors-ue",
          hote: expect.any(String),
          origine: "produit",
          fournisseur,
          admis: true,
        },
      ]);
  });

  test("une autre adresse du même fournisseur n'hérite pas de son lieu", () => {
    for (const adresse of [
      "https://api.mistral.ai/v1",
      "https://eu.api.openai.com/v1",
      "https://albert.api.etalab.gouv.fr.example.org/v1",
    ])
      expect([adresse, lieuDeLAdresse(adresse, {}).lieu]).toEqual([
        adresse,
        "inconnu",
      ]);
  });

  test("une adresse locale ou privée est servie sur l'instance", () => {
    for (const adresse of [
      "http://localhost:11434/v1",
      "http://127.0.0.1:8000/v1",
      "http://[::1]:8000/v1",
      "http://10.2.3.4/v1",
      "http://172.16.0.1/v1",
      "http://172.31.255.255/v1",
      "http://192.168.1.20:8080/v1",
      "http://[fd12:3456::1]/v1",
      "http://ollama:11434/v1",
      "http://modeles.internal/v1",
      "http://vllm.local/v1",
      "http://llm.home.arpa/v1",
      "http://llm.lan/v1",
      "http://modeles.localhost/v1",
    ])
      expect([adresse, lieuDeLAdresse(adresse, EXIGE)]).toEqual([
        adresse,
        {
          lieu: "instance",
          hote: expect.any(String),
          origine: "adresse-locale",
          admis: true,
        },
      ]);
  });

  test("une adresse de lien local, une adresse publique ou hors des plages privées : lieu inconnu", () => {
    for (const hote of [
      "169.254.169.254",
      "172.15.0.1",
      "172.32.0.1",
      "100.64.0.1",
      "8.8.8.8",
      "[2001:db8::1]",
      "[fe80::1]",
      "modeles.exemple.fr",
    ])
      expect([hote, surLInstance(hote)]).toEqual([hote, false]);
  });

  test("un lieu inconnu ne compte jamais comme l'Union européenne", () => {
    expect(lieuDeLAdresse("https://modeles.exemple.fr/v1", EXIGE)).toEqual({
      lieu: "inconnu",
      hote: "modeles.exemple.fr",
      origine: null,
      admis: false,
    });
    expect(lieuDeLAdresse(undefined, EXIGE)).toEqual({
      lieu: "inconnu",
      hote: null,
      origine: null,
      admis: false,
    });
    expect(lieuDeLAdresse("pas une adresse", EXIGE).admis).toBe(false);
  });

  test("l'exploitant déclare un hôte servi dans l'Union européenne", () => {
    expect(
      lieuDeLAdresse("https://modeles.exemple.fr/v1", {
        ...EXIGE,
        MODELES_HOTES_UE: " Modeles.Exemple.fr., autre.exemple.fr ",
      }),
    ).toEqual({
      lieu: "ue",
      hote: "modeles.exemple.fr",
      origine: "exploitant",
      admis: true,
    });
  });

  test("une déclaration ne change pas le lieu d'un hôte que le produit connaît", () => {
    expect(() =>
      lieuDeLAdresse(ALBERT, { MODELES_HOTES_UE: "api.openai.com" }),
    ).toThrow(
      "MODELES_HOTES_UE contient api.openai.com, que Escouade sait servi hors de l'Union européenne (OpenAI)",
    );
  });

  test("une déclaration qui n'est pas un nom d'hôte refuse", () => {
    for (const entree of [
      "https://modeles.exemple.fr",
      "modeles.exemple.fr:443",
      "modeles.exemple.fr/v1",
      "*.exemple.fr",
    ])
      expect(() =>
        lieuDeLAdresse(ALBERT, { MODELES_HOTES_UE: entree }),
      ).toThrow(
        `MODELES_HOTES_UE contient « ${entree} », qui n'est pas un nom d'hôte.`,
      );
  });

  test("MODELES_EN_UE n'admet que exige ; vide ou absente, rien n'est exigé", () => {
    expect(lieuDeLAdresse("https://api.openai.com/v1", {}).admis).toBe(true);
    expect(
      lieuDeLAdresse("https://api.openai.com/v1", { MODELES_EN_UE: " " }).admis,
    ).toBe(true);
    expect(lieuDeLAdresse("https://api.openai.com/v1", EXIGE).admis).toBe(
      false,
    );
    for (const valeur of ["oui", "true", "Exige", "1"])
      expect(() => lieuDeLAdresse(ALBERT, { MODELES_EN_UE: valeur })).toThrow(
        `La valeur « ${valeur} » de MODELES_EN_UE n'est pas reconnue`,
      );
  });
});

describe("chaque adresse de modèle écrite, avec ce qui y part", () => {
  test("toutes les variables qui envoient quelque chose à un modèle", () => {
    const usages = usagesDesModeles({
      OPENAI_BASE_URL: ALBERT,
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      GOOGLE_GENERATIVE_AI_BASE_URL:
        "https://generativelanguage.googleapis.com/v1beta",
      OPENAI_CONTAINER_BASE_URL: "http://host.docker.internal:4000/v1",
      TRANSCRIPTION_BASE_URL: ALBERT,
      OCR_BASE_URL: MISTRAL_UE,
      VOICE_PROVIDER: "openai-realtime",
      VOICE_BASE_URL: "https://api.openai.com/v1",
      OPENBOT_MODEL_OAUTH_FILE: "/run/secrets/oauth.json",
    });
    expect(
      usages.map(({ usage, variable, lieu }) => [usage, variable, lieu]),
    ).toEqual([
      ["conversations", "OPENAI_BASE_URL", "ue"],
      ["autre", "ANTHROPIC_BASE_URL", "hors-ue"],
      ["autre", "GOOGLE_GENERATIVE_AI_BASE_URL", "hors-ue"],
      ["conteneurs", "OPENAI_CONTAINER_BASE_URL", "instance"],
      ["dictee", "TRANSCRIPTION_BASE_URL", "ue"],
      ["ocr", "OCR_BASE_URL", "ue"],
      ["voix", "VOICE_BASE_URL", "hors-ue"],
      ["relais", "OPENBOT_MODEL_OAUTH_FILE", "hors-ue"],
    ]);
  });

  test("le fournisseur des collègues IA dit laquelle reçoit les conversations", () => {
    expect(
      usagesDesModeles(
        {
          OPENAI_BASE_URL: ALBERT,
          ANTHROPIC_BASE_URL: "http://localhost:9000",
        },
        "anthropic",
      ).map(({ usage, variable }) => [usage, variable]),
    ).toEqual([
      ["conversations", "ANTHROPIC_BASE_URL"],
      ["autre", "OPENAI_BASE_URL"],
    ]);
  });

  test("la voix de xAI se lit par son fournisseur", () => {
    expect(usagesDesModeles({ VOICE_PROVIDER: "xai-realtime" })).toEqual([
      {
        usage: "voix",
        variable: "VOICE_PROVIDER",
        lieu: "hors-ue",
        hote: "api.x.ai",
        origine: "produit",
        fournisseur: "xAI",
        admis: true,
      },
    ]);
  });

  test("rien d'écrit, rien de listé : le lieu ne se devine pas", () => {
    expect(usagesDesModeles({ OPENAI_BASE_URL: " " })).toEqual([]);
  });
});

describe("le refus au démarrage", () => {
  test("sans l'exigence, rien n'est refusé, même hors de l'Union européenne", () => {
    expect(
      refusDesModelesHorsUe({
        OPENAI_BASE_URL: "https://api.openai.com/v1",
        VOICE_PROVIDER: "xai-realtime",
      }),
    ).toBeNull();
  });

  test("sans l'exigence, une déclaration fautive refuse quand même", () => {
    expect(() =>
      refusDesModelesHorsUe({ MODELES_HOTES_UE: "https://exemple.fr" }),
    ).toThrow("n'est pas un nom d'hôte");
  });

  test("avec l'exigence, Albert, Mistral en Europe et une adresse locale passent", () => {
    expect(
      refusDesModelesHorsUe({
        ...EXIGE,
        OPENAI_BASE_URL: ALBERT,
        OPENAI_CONTAINER_BASE_URL: "http://host.docker.internal:4000/v1",
        TRANSCRIPTION_BASE_URL: ALBERT,
        OCR_BASE_URL: MISTRAL_UE,
      }),
    ).toBeNull();
  });

  test("avec l'exigence, chaque adresse refusée est nommée, avec ce qu'il faut faire", () => {
    const refus = refusDesModelesHorsUe({
      ...EXIGE,
      OPENAI_BASE_URL: "https://api.openai.com/v1",
      ANTHROPIC_BASE_URL: "https://modeles.exemple.fr",
      TRANSCRIPTION_BASE_URL: "https://api.openai.com/v1",
      OCR_BASE_URL: "https://api.mistral.ai/v1",
      VOICE_PROVIDER: "xai-realtime",
      OPENBOT_MODEL_OAUTH_FILE: "/run/secrets/oauth.json",
    });
    expect(refus?.split("\n")).toEqual([
      "MODELES_EN_UE=exige : Escouade n'envoie rien à un modèle servi hors de l'Union européenne, ni à un modèle dont il ne connaît pas le lieu de service.",
      "- OPENAI_BASE_URL nomme api.openai.com, servi hors de l'Union européenne (OpenAI) : écrivez-y l'adresse d'un fournisseur servi dans l'Union européenne (Albert : https://albert.api.etalab.gouv.fr/v1), ou retirez OPENAI_BASE_URL avec sa clé.",
      "- ANTHROPIC_BASE_URL nomme modeles.exemple.fr, dont Escouade ne connaît pas le lieu de service. S'il est dans l'Union européenne, ajoutez modeles.exemple.fr à MODELES_HOTES_UE ; sinon, écrivez-y l'adresse d'un fournisseur servi dans l'Union européenne (Albert : https://albert.api.etalab.gouv.fr/v1), ou retirez ANTHROPIC_BASE_URL avec sa clé.",
      "- TRANSCRIPTION_BASE_URL nomme api.openai.com, servi hors de l'Union européenne (OpenAI) : écrivez dans TRANSCRIPTION_BASE_URL l'adresse d'un service de dictée servi dans l'Union européenne (Albert : https://albert.api.etalab.gouv.fr/v1), ou retirez les quatre variables TRANSCRIPTION_*.",
      "- OCR_BASE_URL nomme api.mistral.ai, dont Escouade ne connaît pas le lieu de service. S'il est dans l'Union européenne, ajoutez api.mistral.ai à MODELES_HOTES_UE ; sinon, écrivez dans OCR_BASE_URL l'adresse européenne de Mistral (https://api.eu.mistral.ai/v1), ou retirez les quatre variables OCR_*.",
      "- VOICE_PROVIDER=xai-realtime appelle api.x.ai, servi hors de l'Union européenne (xAI) : écrivez dans VOICE_BASE_URL l'adresse d'un service de voix servi dans l'Union européenne, ou retirez les variables VOICE_*.",
      "- OPENBOT_MODEL_OAUTH_FILE relaie les appels d'un harnais à Google ou à xAI, servis hors de l'Union européenne : retirez OPENBOT_MODEL_OAUTH_FILE.",
      "Puis redémarrez Escouade.",
    ]);
  });

  test("le nom du produit vient du paquet, lu à l'appel", () => {
    setProductName("Agora");
    try {
      expect(
        refusDesModelesHorsUe({
          ...EXIGE,
          OPENAI_BASE_URL: "https://api.openai.com/v1",
        }),
      ).toEndWith("Puis redémarrez Agora.");
    } finally {
      setProductName("");
    }
  });
});

describe("la liste des modèles autorisés", () => {
  const environnement = {
    ...EXIGE,
    OPENAI_BASE_URL: ALBERT,
    ANTHROPIC_BASE_URL: "https://api.anthropic.com",
  };

  test("une entrée prend le lieu de l'adresse de son fournisseur ; sans fournisseur, inconnu", () => {
    expect(
      entreesHorsUe(
        [
          "openai/albert-large",
          "anthropic/claude-sonnet",
          "gpt-distant",
          "mistral/mistral-large",
        ],
        environnement,
      ),
    ).toEqual([
      "anthropic/claude-sonnet",
      "gpt-distant",
      "mistral/mistral-large",
    ]);
  });

  test("sans adresse écrite pour son fournisseur, une entrée est refusée", () => {
    expect(entreesHorsUe(["anthropic/claude-sonnet"], EXIGE)).toEqual([
      "anthropic/claude-sonnet",
    ]);
  });

  test("sans l'exigence, aucune entrée n'est refusée", () => {
    expect(
      entreesHorsUe(["anthropic/claude-sonnet", "gpt-distant"], {
        ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      }),
    ).toEqual([]);
  });

  test("MODEL_ALLOWLIST : le refus nomme les entrées et dit quoi faire", () => {
    expect(
      refusDeLaListeHorsUe(["openai/albert-large"], environnement),
    ).toBeNull();
    expect(
      refusDeLaListeHorsUe(
        ["openai/albert-large", "anthropic/claude-sonnet"],
        environnement,
      ),
    ).toBe(
      "MODELES_EN_UE=exige, mais MODEL_ALLOWLIST autorise anthropic/claude-sonnet, qui n'est pas servi dans l'Union européenne, ou dont Escouade ne connaît pas le lieu de service. Retirez-le de MODEL_ALLOWLIST, puis redémarrez Escouade.",
    );
    expect(
      refusDeLaListeHorsUe(
        ["anthropic/claude-sonnet", "gpt-distant"],
        environnement,
      ),
    ).toContain(
      "autorise anthropic/claude-sonnet, gpt-distant, qui ne sont pas servis dans l'Union européenne",
    );
  });

  test("une liste enregistrée avant l'exigence est signalée au démarrage, sans le refuser", () => {
    expect(
      avertissementDeLaListeHorsUe(["openai/albert-large"], environnement),
    ).toBeNull();
    expect(
      JSON.parse(
        avertissementDeLaListeHorsUe(
          ["openai/albert-large", "gpt-distant"],
          environnement,
        ) ?? "null",
      ),
    ).toMatchObject({
      type: "model-allowlist-outside-eu",
      entries: ["gpt-distant"],
    });
  });
});

// Le minimum pour qu'un déploiement démarre, comme dans `config.test.ts`.
const deploiement = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://openbot:openbot@localhost:5432/openbot",
  KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
  BETTER_AUTH_SECRET: "a-long-enough-local-development-auth-secret",
  BETTER_AUTH_URL: "http://localhost:3001",
  INITIAL_ADMIN_EMAILS: "admin@openbot.test",
  MANAGED_AGENT_AG_UI_URL: "http://localhost:4200/ag-ui",
  MANAGED_AGENT_TOKEN: "managed-agent-token",
};

const dictee = (adresse: string) => ({
  TRANSCRIPTION_PROVIDER: "openai-compatible",
  TRANSCRIPTION_BASE_URL: adresse,
  TRANSCRIPTION_MODEL: "whisper",
  TRANSCRIPTION_API_KEY: "cle",
});

describe("loadConfig", () => {
  test("sans MODELES_EN_UE, rien ne change pour une instance existante", () => {
    expect(() =>
      loadConfig({
        ...deploiement,
        OPENAI_BASE_URL: "https://api.openai.com/v1",
        OPENAI_API_KEY: "cle",
        ...dictee("https://api.openai.com/v1"),
        MODEL_ALLOWLIST: "openai/gpt-5.5,gpt-distant",
      }),
    ).not.toThrow();
  });

  test("avec MODELES_EN_UE=exige, un modèle servi hors de l'Union européenne refuse le démarrage", () => {
    expect(() =>
      loadConfig({
        ...deploiement,
        ...EXIGE,
        OPENAI_BASE_URL: "https://api.openai.com/v1",
        OPENAI_API_KEY: "cle",
      }),
    ).toThrow(
      "- OPENAI_BASE_URL nomme api.openai.com, servi hors de l'Union européenne (OpenAI)",
    );
  });

  test("la dictée et le rappel par sens suivent la même règle", () => {
    expect(() =>
      loadConfig({
        ...deploiement,
        ...EXIGE,
        OPENAI_BASE_URL: ALBERT,
        OPENAI_API_KEY: "cle",
        ...dictee("https://modeles.exemple.fr/v1"),
      }),
    ).toThrow("- TRANSCRIPTION_BASE_URL nomme modeles.exemple.fr");
    expect(() =>
      loadConfig({
        ...deploiement,
        ...EXIGE,
        OPENAI_BASE_URL: ALBERT,
        OPENAI_API_KEY: "cle",
        ...dictee("https://modeles.exemple.fr/v1"),
        MODELES_HOTES_UE: "modeles.exemple.fr",
      }),
    ).not.toThrow();
  });

  test("avec l'exigence, Albert et une adresse locale démarrent", () => {
    expect(() =>
      loadConfig({
        ...deploiement,
        ...EXIGE,
        OPENAI_BASE_URL: ALBERT,
        OPENAI_API_KEY: "cle",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:9000",
        ...dictee(ALBERT),
      }),
    ).not.toThrow();
  });

  test("une valeur de MODELES_EN_UE qu'on ne comprend pas refuse le démarrage", () => {
    expect(() => loadConfig({ ...deploiement, MODELES_EN_UE: "oui" })).toThrow(
      "La valeur « oui » de MODELES_EN_UE n'est pas reconnue",
    );
  });

  test("MODEL_ALLOWLIST ne nomme pas un modèle que l'instance refuse, en équipe", () => {
    expect(() =>
      loadConfig({
        ...deploiement,
        ...EXIGE,
        OPENAI_BASE_URL: ALBERT,
        OPENAI_API_KEY: "cle",
        MODEL_ALLOWLIST: "openai/albert-large,gpt-distant",
      }),
    ).toThrow("MODEL_ALLOWLIST autorise gpt-distant");
    expect(
      loadConfig({
        ...deploiement,
        ...EXIGE,
        OPENAI_BASE_URL: ALBERT,
        OPENAI_API_KEY: "cle",
        MODEL_ALLOWLIST: "openai/albert-large",
      }).modelAllowlist,
    ).toEqual(["openai/albert-large"]);
  });

  test("le profil souverain exige l'Union européenne, et ses adresses, commentées comprises, passent", () => {
    const profil = readFileSync(
      new URL("../../.env.souverain.example", import.meta.url),
      "utf8",
    );
    const variables = (decommente: boolean) =>
      Object.fromEntries(
        profil
          .split("\n")
          .map((ligne) =>
            new RegExp(
              `^${decommente ? "(?:# )?" : ""}([A-Z][A-Z0-9_]*)=(.*)$`,
            ).exec(ligne),
          )
          .filter((ligne) => ligne !== null)
          .map(([, nom, valeur]) => [nom, valeur]),
      );
    expect(variables(false)).toMatchObject({
      MODELES_EN_UE: "exige",
      OPENAI_BASE_URL: ALBERT,
    });
    expect(refusDesModelesHorsUe(variables(false))).toBeNull();
    // La dictée d'Albert et l'OCR de Mistral, une fois décommentés, passent aussi.
    expect(variables(true)).toMatchObject({
      TRANSCRIPTION_BASE_URL: ALBERT,
      OCR_BASE_URL: MISTRAL_UE,
    });
    expect(refusDesModelesHorsUe(variables(true))).toBeNull();
  });
});

describe("GET /api/models/lieux", () => {
  const as =
    (role: "admin" | "user"): MiddlewareHandler<{ Variables: AppVariables }> =>
    async (context, next) => {
      context.set("actor", { id: "someone", role } as AppVariables["actor"]);
      await next();
    };
  const environment = {
    ...EXIGE,
    OPENAI_BASE_URL: ALBERT,
    OCR_BASE_URL: "https://api.mistral.ai/v1",
  };
  const catalogue = createModelCatalogue({
    model: { provider: "openai", defaultModel: "albert-large" },
    apiKey: async () => "cle",
    environment,
    fetch: (async () => {
      throw new Error("aucun appel attendu");
    }) as unknown as typeof fetch,
    capabilitiesUrl: null,
    log: () => {},
  });

  test("répond à l'administrateur où chaque modèle est servi, sans aucun appel", async () => {
    const fetchSpy = spyOn(globalThis, "fetch");
    try {
      const response = await createModelRoutes(catalogue, as("admin")).request(
        "/lieux",
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(lieuxDesModeles(environment));
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("refuse les autres : l'écran nomme les hôtes", async () => {
    const response = await createModelRoutes(catalogue, as("user")).request(
      "/lieux",
    );
    expect(response.status).toBe(403);
  });
});
