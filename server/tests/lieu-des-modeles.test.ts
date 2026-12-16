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

  const LOCALES = [
    "http://localhost:11434/v1",
    "http://127.0.0.1:8000/v1",
    "http://[::1]:8000/v1",
    "http://10.2.3.4/v1",
    "http://172.16.0.1/v1",
    "http://172.31.255.255/v1",
    "http://192.168.1.20:8080/v1",
    "http://[fd12:3456::1]/v1",
    "http://ollama:11434/v1",
    "http://host.docker.internal:4000/v1",
    "http://modeles.internal/v1",
    "http://vllm.local/v1",
    "http://llm.home.arpa/v1",
    "http://llm.lan/v1",
    "http://modeles.localhost/v1",
  ];

  test("une adresse locale ou privée est servie sur l'instance", () => {
    for (const adresse of LOCALES)
      expect([adresse, lieuDeLAdresse(adresse, {})]).toEqual([
        adresse,
        {
          lieu: "instance",
          hote: expect.any(String),
          origine: "adresse-locale",
          admis: true,
        },
      ]);
  });

  /*
   * Une passerelle sur l'hôte (LiteLLM sur `host.docker.internal:4000`, qui relaie vers
   * `api.openai.com`), un nom sans point résolu par le DNS du déploiement, un service Kubernetes
   * `ExternalName` : rien dans l'adresse ne dit où va ce qu'elle reçoit. Avec l'exigence, seul
   * l'exploitant peut l'attester, en la déclarant.
   */
  test("avec l'exigence, une adresse locale ou privée n'est admise que déclarée", () => {
    for (const adresse of LOCALES)
      expect([adresse, lieuDeLAdresse(adresse, EXIGE)]).toEqual([
        adresse,
        {
          lieu: "instance",
          hote: expect.any(String),
          origine: "adresse-locale",
          admis: false,
        },
      ]);
    const hotes = LOCALES.map((adresse) => new URL(adresse).hostname);
    for (const adresse of LOCALES)
      expect([
        adresse,
        lieuDeLAdresse(adresse, {
          ...EXIGE,
          MODELES_HOTES_UE: hotes.join(","),
        }),
      ]).toEqual([
        adresse,
        {
          lieu: "instance",
          hote: expect.any(String),
          origine: "exploitant",
          admis: true,
        },
      ]);
    // Déclarer un autre hôte ne suffit pas.
    expect(
      lieuDeLAdresse("http://host.docker.internal:4000/v1", {
        ...EXIGE,
        MODELES_HOTES_UE: "ollama",
      }).admis,
    ).toBe(false);
  });

  test("une adresse IPv6 se déclare avec ou sans crochets", () => {
    for (const declaration of ["fd12:3456::1", "[FD12:3456:0::1]"])
      expect(
        lieuDeLAdresse("http://[fd12:3456::1]:8000/v1", {
          ...EXIGE,
          MODELES_HOTES_UE: declaration,
        }),
      ).toEqual({
        lieu: "instance",
        hote: "[fd12:3456::1]",
        origine: "exploitant",
        admis: true,
      });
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
      // Un domaine interne au milieu du nom n'en est pas la fin.
      "api.local.exemple.com",
      "modeles.internal.exemple.fr",
      "llm.lan.exemple.org",
      "modeles.localhost.exemple.fr",
      "llm.home.arpa.exemple.net",
    ])
      expect([hote, surLInstance(hote)]).toEqual([hote, false]);
    for (const adresse of [
      "https://api.local.exemple.com/v1",
      "https://modeles.internal.exemple.fr/v1",
    ])
      expect([adresse, lieuDeLAdresse(adresse, EXIGE)]).toEqual([
        adresse,
        {
          lieu: "inconnu",
          hote: new URL(adresse).hostname,
          origine: null,
          admis: false,
        },
      ]);
  });

  test("un domaine interne se compare sur une frontière d'étiquette : .local, pas local", () => {
    for (const domaine of [
      "internal",
      "local",
      "localhost",
      "home.arpa",
      "lan",
    ]) {
      expect([domaine, surLInstance(`modeles.${domaine}`)]).toEqual([
        domaine,
        true,
      ]);
      // Le même suffixe, collé à l'étiquette qui le précède : un nom public quelconque.
      expect([domaine, surLInstance(`modeles.exemple${domaine}`)]).toEqual([
        domaine,
        false,
      ]);
    }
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
      "MODELES_HOTES_UE contient api.openai.com, qu'Escouade sait servi hors de l'Union européenne (OpenAI)",
    );
  });

  // #760 : « que » devant le nom du produit suit la règle commune (#557).
  test("le refus élide « que » devant le nom du produit comme la règle commune", () => {
    const refus = () =>
      lieuDeLAdresse(ALBERT, { MODELES_HOTES_UE: "api.openai.com" });
    try {
      for (const [nom, attendu] of [
        ["Agora", "contient api.openai.com, qu'Agora sait servi"],
        ["Hublot", "contient api.openai.com, que Hublot sait servi"],
        ["Brigade", "contient api.openai.com, que Brigade sait servi"],
      ] as const) {
        setProductName(nom);
        expect(refus).toThrow(attendu);
      }
    } finally {
      setProductName("");
    }
  });

  test("une déclaration qui n'est pas un nom d'hôte refuse", () => {
    for (const entree of [
      "https://modeles.exemple.fr",
      "modeles.exemple.fr:443",
      "modeles.exemple.fr/v1",
      "*.exemple.fr",
      "[fd12::1]:8000",
      "fd12::1::2",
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

  test("avec l'exigence, Albert, Mistral en Europe et une adresse locale déclarée passent", () => {
    expect(
      refusDesModelesHorsUe({
        ...EXIGE,
        MODELES_HOTES_UE: "host.docker.internal",
        OPENAI_BASE_URL: ALBERT,
        OPENAI_CONTAINER_BASE_URL: "http://host.docker.internal:4000/v1",
        TRANSCRIPTION_BASE_URL: ALBERT,
        OCR_BASE_URL: MISTRAL_UE,
      }),
    ).toBeNull();
  });

  test("avec l'exigence, une adresse locale ou privée non déclarée refuse, et dit comment l'attester", () => {
    expect(
      refusDesModelesHorsUe({
        ...EXIGE,
        OPENAI_BASE_URL: "http://host.docker.internal:4000/v1",
        OCR_BASE_URL: MISTRAL_UE,
      })?.split("\n"),
    ).toEqual([
      "MODELES_EN_UE=exige : Escouade n'envoie rien à un modèle servi hors de l'Union européenne, ni à un modèle dont il ne connaît pas le lieu de service, ni à une adresse locale ou privée que MODELES_HOTES_UE ne déclare pas.",
      "- OPENAI_BASE_URL nomme host.docker.internal, une adresse locale ou privée : Escouade ne voit pas si elle relaie plus loin, vers une passerelle ou un fournisseur. Si rien n'en sort hors de l'Union européenne, ajoutez host.docker.internal à MODELES_HOTES_UE ; sinon, écrivez-y l'adresse d'un fournisseur servi dans l'Union européenne (Albert : https://albert.api.etalab.gouv.fr/v1), ou retirez OPENAI_BASE_URL avec sa clé.",
      "Puis redémarrez Escouade.",
    ]);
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
      "MODELES_EN_UE=exige : Escouade n'envoie rien à un modèle servi hors de l'Union européenne, ni à un modèle dont il ne connaît pas le lieu de service, ni à une adresse locale ou privée que MODELES_HOTES_UE ne déclare pas.",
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

  // Escouade (#1064) : ce que dit le guide des administrateurs (« Régler la dictée », Voxtral).
  test("avec l'exigence, la dictée chez Mistral passe à son adresse européenne, pas à sa mondiale", () => {
    const base = {
      ...deploiement,
      ...EXIGE,
      OPENAI_BASE_URL: ALBERT,
      OPENAI_API_KEY: "cle",
    };
    expect(() => loadConfig({ ...base, ...dictee(MISTRAL_UE) })).not.toThrow();
    expect(() =>
      loadConfig({ ...base, ...dictee("https://api.mistral.ai/v1") }),
    ).toThrow(
      "- TRANSCRIPTION_BASE_URL nomme api.mistral.ai, dont Escouade ne connaît pas le lieu de service.",
    );
  });

  test("avec l'exigence, Albert et une adresse locale déclarée démarrent", () => {
    expect(() =>
      loadConfig({
        ...deploiement,
        ...EXIGE,
        MODELES_HOTES_UE: "127.0.0.1",
        OPENAI_BASE_URL: ALBERT,
        OPENAI_API_KEY: "cle",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:9000",
        ...dictee(ALBERT),
      }),
    ).not.toThrow();
  });

  test("avec l'exigence, une adresse privée non déclarée refuse le démarrage", () => {
    expect(() =>
      loadConfig({
        ...deploiement,
        ...EXIGE,
        OPENAI_BASE_URL: "http://10.0.0.5:4000/v1",
        OPENAI_API_KEY: "cle",
      }),
    ).toThrow(
      "- OPENAI_BASE_URL nomme 10.0.0.5, une adresse locale ou privée : Escouade ne voit pas si elle relaie plus loin",
    );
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

/*
 * Escouade (#589, revues) : l'inventaire des adresses que le serveur lit, dans `server/src` et
 * `shared` (tests exceptés). Il échoue tant qu'une de ces lectures n'est ni lue par la règle du lieu
 * de service, ni listée ici hors de son champ avec sa raison :
 *
 * - un nom de variable `*_URL` (donc `*_BASE_URL`) écrit en toutes lettres
 *   (`process.env.OPENBOT_MODELES_INTERNE_BASE_URL`, `"OCR_BASE_URL"`) ;
 * - un nom construit dont la fin `_URL` est écrite dans le code, en majuscules ou non : après une
 *   interpolation de gabarit (`OPENBOT_MODELES_${nom}_BASE_URL`, la forme que propose la spec 24),
 *   ou en morceau à coller entre guillemets (`"_BASE_URL"`, `'_url'`), qu'il serve à une
 *   concaténation, à `process.env[cle]` ou à un filtre sur les noms (`endsWith("_BASE_URL")`). Un nom
 *   construit ne se résout pas sans lancer le code : il est listé par son fichier et son morceau, et
 *   la raison dit s'il passe par la règle.
 *
 * Un point d'accès de modèle ajouté plus tard sous l'une de ces formes fait donc échouer ce test tant
 * qu'il ne passe pas par `usagesDesModeles` : il ne contourne pas l'exigence en silence. Le témoin
 * plus bas le prouve. Ce que l'inventaire ne voit pas, et que le guide du RSSI dit : un nom pris tout
 * entier hors du code (lu d'un fichier ou de la base), et un nom d'une autre forme (`*_ENDPOINT`).
 */
describe("l'inventaire des adresses que lit le serveur", () => {
  const HORS_DU_CHAMP: Readonly<Record<string, string>> = {
    // Escouade elle-même et sa base.
    DATABASE_URL: "la base du déploiement",
    OPENBOT_PUBLIC_URL: "l'adresse publique d'Escouade",
    OPENBOT_APP_URL: "l'adresse de l'application",
    BETTER_AUTH_URL: "l'adresse de la connexion d'Escouade",
    DELIVERY_PUBLIC_URL: "l'adresse publique des livraisons",
    // Des services qui ne sont pas des modèles.
    SEARXNG_URL:
      "la recherche web, pas un modèle (ligne SearXNG du guide RSSI)",
    OPENTAG_URL: "la livraison par OpenTag, pas un modèle",
    AGENT_URL: "OpenTag, cité en commentaire",
    MESSAGERIE_SMTP_URL: "la messagerie, pas un modèle",
    MESSAGERIE_IMAP_URL: "la messagerie, pas un modèle",
    AGENDA_CALDAV_URL: "l'agenda (CalDAV), pas un modèle",
    OPENBOT_ORGANIZATION_AUTH_URL:
      "l'autorité de l'organisation, pas un modèle",
    LASUITE_DOCS_URL: "La Suite, pas un modèle",
    LASUITE_DRIVE_URL: "La Suite, pas un modèle",
    LASUITE_DRIVE_STORAGE_URL: "La Suite, pas un modèle",
    LASUITE_GRIST_URL: "La Suite, pas un modèle",
    LASUITE_OIDC_AUTHORIZATION_URL: "La Suite, pas un modèle",
    LASUITE_OIDC_TOKEN_URL: "La Suite, pas un modèle",
    LASUITE_OIDC_REVOCATION_URL: "La Suite, pas un modèle",
    MEDIA_BASE_URL: "La Suite Drive, cité en commentaire",
    GITHUB_SERVER_URL: "un secret d'Arcade, cité dans un texte",
    // Les ordinateurs.
    AGENT_COMPUTER_URL: "l'ordinateur des collègues IA, pas un modèle",
    COMPUTER_SUPERVISOR_URL: "le superviseur des ordinateurs, pas un modèle",
    OPENBOT_BROWSER_URL: "le navigateur de la personne, pas un modèle",
    // Les harnais : ils appellent le modèle par les adresses que la règle lit, dans le même
    // environnement ; un harnais publié qui ne le lit pas est hors du champ, et le guide le dit.
    MANAGED_AGENT_AG_UI_URL: "l'adresse d'un harnais, pas d'un modèle",
    PICKED_HARNESS_URL: "l'adresse d'un harnais, pas d'un modèle",
    // Ni conversation ni donnée : les fiches des modèles (models.dev), fermées par défaut.
    OPENBOT_MODEL_CAPABILITIES_URL:
      "les fiches des modèles, aucune donnée de conversation, fermées par défaut",
    // Retirées : les poser refuse le démarrage.
    INTELLIGENCE_API_URL: "retirée, refuse le démarrage",
    INTELLIGENCE_GATEWAY_WS_URL: "retirée, refuse le démarrage",
    // Des constantes du code, pas des variables.
    AUTHORIZE_URL: "une constante de la connexion GitHub",
    TOKEN_URL: "une constante de la connexion GitHub",
    USER_URL: "une constante de la connexion GitHub",
  };

  /**
   * Les noms construits, par `<fichier> : <morceau>`, avec leur raison : lus par la règle, ou hors
   * de son champ. Aucun aujourd'hui.
   */
  const CONSTRUITS: Readonly<Record<string, string>> = {};

  /** Les noms `*_URL` écrits en toutes lettres dans un texte, et les morceaux des noms construits. */
  function lireLesAdresses(texte: string): {
    noms: string[];
    construits: string[];
  } {
    return {
      noms: [...texte.matchAll(/\b[A-Z][A-Z0-9_]*_URL\b/g)].map(([nom]) => nom),
      construits: [
        // Après une interpolation de gabarit : `…_${nom}_BASE_URL`, `${prefixe}_url`.
        ...texte.matchAll(/\}[A-Za-z0-9_]*url(?![A-Za-z0-9_])/gi),
        // Un morceau de nom à coller, entre guillemets : "_BASE_URL", '_url'.
        ...texte.matchAll(/(["'`])_[A-Za-z0-9_]*url\1/gi),
      ].map(([morceau]) => morceau),
    };
  }

  /** Lue par la règle, d'après la règle elle-même : posée seule, elle donne une ligne à son nom. */
  function luParLaRegle(nom: string): boolean {
    return usagesDesModeles({ [nom]: "https://modeles.exemple.fr/v1" }).some(
      (usage) => usage.variable === nom,
    );
  }

  /** Ce qui manque à l'inventaire dans ces fichiers : un nom ni lu ni listé, un nom construit non listé. */
  function horsInventaire(
    fichiers: Iterable<readonly [chemin: string, texte: string]>,
  ): string[] {
    const manques = new Set<string>();
    for (const [chemin, texte] of fichiers) {
      const { noms, construits } = lireLesAdresses(texte);
      for (const nom of noms)
        if (!luParLaRegle(nom) && !(nom in HORS_DU_CHAMP)) manques.add(nom);
      for (const morceau of construits)
        if (!(`${chemin} : ${morceau}` in CONSTRUITS))
          manques.add(`${chemin} : ${morceau}`);
    }
    return [...manques].sort();
  }

  /** Les fichiers du serveur et de `shared`, tests exceptés : `[chemin depuis la racine, texte]`. */
  const SOURCES = (() => {
    const racine = new URL("../..", import.meta.url).pathname;
    const sources: [string, string][] = [];
    for (const dossier of ["server/src", "shared"])
      for (const chemin of new Bun.Glob("**/*.ts").scanSync({
        cwd: `${racine}${dossier}`,
      }))
        if (!chemin.endsWith(".test.ts"))
          sources.push([
            `${dossier}/${chemin}`,
            readFileSync(`${racine}${dossier}/${chemin}`, "utf8"),
          ]);
    return sources;
  })();

  const lues = new Set(
    SOURCES.flatMap(([, texte]) => lireLesAdresses(texte).noms),
  );

  test("chaque adresse, écrite ou construite, est lue par la règle, ou dite hors de son champ", () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(horsInventaire(SOURCES)).toEqual([]);
  });

  test("la règle lit chaque adresse de modèle", () => {
    expect([...lues].filter(luParLaRegle).sort()).toEqual([
      "ANTHROPIC_BASE_URL",
      "GOOGLE_GENERATIVE_AI_BASE_URL",
      "OCR_BASE_URL",
      "OPENAI_BASE_URL",
      "OPENAI_CONTAINER_BASE_URL",
      "TRANSCRIPTION_BASE_URL",
      "VOICE_BASE_URL",
    ]);
  });

  test("les listes hors du champ ne gardent ni un nom disparu, ni un nom que la règle lit", () => {
    expect(
      Object.keys(HORS_DU_CHAMP)
        .filter((nom) => !lues.has(nom) || luParLaRegle(nom))
        .sort(),
    ).toEqual([]);
    const textes = new Map(SOURCES);
    expect(
      Object.keys(CONSTRUITS).filter((cle) => {
        const [chemin, morceau] = cle.split(" : ");
        return !textes.get(chemin)?.includes(morceau);
      }),
    ).toEqual([]);
  });

  test("témoin : un point d'accès de modèle ajouté plus tard, écrit ou construit, fait échouer l'inventaire", () => {
    // `$` et `{` séparés : ces textes sont des sources lues, pas des gabarits de ce test.
    const interpolation = (nom: string) => `$${"{"}${nom}}`;
    expect(
      horsInventaire([
        [
          "server/src/ecrit.ts",
          "const a = process.env.OPENBOT_MODELES_INTERNE_BASE_URL;",
        ],
        [
          "server/src/gabarit.ts",
          `const b = process.env[\`OPENBOT_MODELES_${interpolation("nom")}_BASE_URL\`];`,
        ],
        [
          "server/src/concatenation.ts",
          'const cle = "OPENBOT_MODELES_" + nom + "_BASE_URL";\nconst c = process.env[cle];',
        ],
        [
          "server/src/minuscules.ts",
          "const d = environment[(nom + '_url').toUpperCase()];",
        ],
        [
          "server/src/filtre.ts",
          'const e = Object.keys(process.env).filter((cle) => cle.endsWith("_BASE_URL"));',
        ],
        // Ce que la règle lit, et ce qui n'est pas un nom de variable : rien ne manque.
        [
          "server/src/rien.ts",
          `const f = process.env.OPENAI_BASE_URL;\nconst g = \`${interpolation("base")}/v1\`;\nconst h = { url: "url" };`,
        ],
      ]),
    ).toEqual([
      "OPENBOT_MODELES_INTERNE_BASE_URL",
      'server/src/concatenation.ts : "_BASE_URL"',
      'server/src/filtre.ts : "_BASE_URL"',
      "server/src/gabarit.ts : }_BASE_URL",
      "server/src/minuscules.ts : '_url'",
    ]);
  });
});
