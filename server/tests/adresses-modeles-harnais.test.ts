// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#486) : une même valeur de `ANTHROPIC_BASE_URL` ou de `GOOGLE_GENERATIVE_AI_BASE_URL`
 * atteint le même chemin côté serveur et côté `agent-langgraph`, écrite avec ou sans sa version,
 * avec ou sans barre finale.
 *
 * Avant, le serveur voulait `…/v1` et `@langchain/anthropic`, qui ajoute `/v1/messages`, partait
 * alors sur `…/v1/v1/messages` ; `@langchain/google-genai` ajoute de même `/v1beta`. La règle
 * partagée (`apiAddress`, `shared/model-address.ts`) lit l'adresse une fois pour les deux côtés.
 *
 * Côté serveur, l'adresse telle que le démarrage la laisse (`normalizeModelBaseUrls`), puis le
 * `resolveModel` du runtime, qui construit le modèle des collègues IA intégrés, appelé pour de bon ;
 * pour Anthropic, aussi `anthropicMessagesUrl` (titres, routage, apprentissage, résumé d'un appel).
 * Côté harnais, le vrai point d'entrée d'`agent-langgraph`, un tour entier. Les deux côtés parlent au
 * même faux fournisseur, sur la boucle locale, derrière un préfixe de passerelle qui doit rester.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { resolveModel } from "@copilotkit/runtime/v2";
import { apiAddress, apiAddressProblem } from "@openbot/shared/model-address";
import {
  lancerLangGraph,
  REPONSES,
  tourLangGraph,
} from "../../tests/support/langgraph";
import { reservePort } from "../../tests/support/reserved-port";
import { normalizeModelBaseUrls } from "../src/copilot";
import { anthropicMessagesUrl } from "../src/routing/model";

const VARIABLES = [
  "ANTHROPIC_BASE_URL",
  "GOOGLE_GENERATIVE_AI_BASE_URL",
] as const;
const avant = Object.fromEntries(
  VARIABLES.map((variable) => [variable, process.env[variable]]),
);
afterEach(() => {
  for (const variable of VARIABLES) {
    const valeur = avant[variable];
    if (valeur === undefined) delete process.env[variable];
    else process.env[variable] = valeur;
  }
});

/** Ce qu'un modèle du SDK d'IA expose, ici : un appel en flux. */
type ModeleEnFlux = {
  doStream(options: {
    prompt: { role: "user"; content: { type: "text"; text: string }[] }[];
  }): Promise<{ stream: ReadableStream<unknown> }>;
};

const CAS = [
  {
    provider: "anthropic",
    variable: "ANTHROPIC_BASE_URL",
    cle: "ANTHROPIC_API_KEY",
    modele: "claude-sonnet-5-5",
    ecrites: ["", "/", "/v1", "/v1/", "//v1"],
    chemin: "/v1/messages",
  },
  {
    provider: "google",
    variable: "GOOGLE_GENERATIVE_AI_BASE_URL",
    cle: "GOOGLE_API_KEY",
    modele: "gemini-2.5-flash",
    ecrites: ["", "/", "/v1beta", "/v1beta/", "//v1beta"],
    chemin: "/v1beta/models/gemini-2.5-flash:streamGenerateContent",
  },
  // Une autre version de Google, écrite, est gardée des deux côtés.
  {
    provider: "google",
    variable: "GOOGLE_GENERATIVE_AI_BASE_URL",
    cle: "GOOGLE_API_KEY",
    modele: "gemini-2.5-flash",
    ecrites: ["/v1", "/v1/"],
    chemin: "/v1/models/gemini-2.5-flash:streamGenerateContent",
  },
] as const;

describe("une adresse de modèle, la même pour le serveur et agent-langgraph (#486)", () => {
  for (const { provider, variable, cle, modele, ecrites, chemin } of CAS) {
    for (const ecrite of ecrites) {
      test(`${variable}=…/passerelle${ecrite} : ${chemin} des deux côtés`, async () => {
        const chemins: string[] = [];
        const fournisseur = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            chemins.push(new URL(request.url).pathname);
            return REPONSES[provider]();
          },
        });
        const valeur = `http://127.0.0.1:${fournisseur.port}/passerelle${ecrite}`;
        const attendu = `/passerelle${chemin}`;
        try {
          // Le serveur : l'adresse comme le démarrage la laisse, puis le modèle du runtime.
          process.env[variable] = valeur;
          normalizeModelBaseUrls();
          const runtime = resolveModel(
            `${provider}/${modele}`,
            "cle-de-test",
          ) as unknown as ModeleEnFlux;
          const { stream } = await runtime.doStream({
            prompt: [
              { role: "user", content: [{ type: "text", text: "Bonjour ?" }] },
            ],
          });
          await stream.pipeTo(new WritableStream());
          expect(chemins.splice(0)).toEqual([attendu]);
          if (provider === "anthropic")
            expect(
              new URL(anthropicMessagesUrl({ ANTHROPIC_BASE_URL: valeur }))
                .pathname,
            ).toBe(attendu);

          // Le harnais, avec la même valeur, telle que Compose la lui passe.
          const port = await reservePort();
          const harnais = lancerLangGraph({
            PORT: String(port),
            BOT_PROVIDER: provider,
            BOT_MODEL: modele,
            [cle]: "cle-de-test",
            [variable]: valeur,
          });
          try {
            const flux = await tourLangGraph(port, harnais);
            expect(flux).toContain("RUN_FINISHED");
          } finally {
            harnais.kill();
            await harnais.exited;
          }
          expect(chemins).toEqual([attendu]);
        } finally {
          fournisseur.stop(true);
        }
      }, 30_000);
    }
  }
});

describe("la règle partagée des adresses (#486)", () => {
  test("racine et version, quelle que soit la forme écrite", () => {
    for (const ecrite of [
      "https://api.anthropic.com",
      " https://api.anthropic.com/ ",
      "https://api.anthropic.com/v1",
      "https://api.anthropic.com/v1//",
    ])
      expect(apiAddress("anthropic", ecrite)).toEqual({
        root: "https://api.anthropic.com",
        version: "v1",
        versioned: "https://api.anthropic.com/v1",
      });
    for (const [ecrite, version] of [
      ["https://generativelanguage.googleapis.com", "v1beta"],
      ["https://generativelanguage.googleapis.com/v1beta/", "v1beta"],
      ["https://generativelanguage.googleapis.com/v1", "v1"],
      ["https://generativelanguage.googleapis.com/v1alpha", "v1alpha"],
    ] as const)
      expect(apiAddress("google", ecrite)).toEqual({
        root: "https://generativelanguage.googleapis.com",
        version,
        versioned: `https://generativelanguage.googleapis.com/${version}`,
      });
  });

  test("Anthropic n'a que /v1, que son SDK écrit en dur : un autre segment reste dans la racine", () => {
    expect(apiAddress("anthropic", "https://passerelle.test/v2")).toEqual({
      root: "https://passerelle.test/v2",
      version: "v1",
      versioned: "https://passerelle.test/v2/v1",
    });
    // Un segment qui finit par une version sans en être une n'est pas lu comme elle.
    expect(apiAddress("google", "https://passerelle.test/abcv1").root).toBe(
      "https://passerelle.test/abcv1",
    );
  });

  test("une barre de trop avant la version ne reste pas dans la racine", () => {
    expect(apiAddress("anthropic", "https://passerelle.test/a//v1/")).toEqual({
      root: "https://passerelle.test/a",
      version: "v1",
      versioned: "https://passerelle.test/a/v1",
    });
    expect(apiAddress("google", "https://passerelle.test//v1beta").root).toBe(
      "https://passerelle.test",
    );
  });

  test("une adresse sans hôte, relative, d'un autre protocole ou avec une requête ne peut pas servir", () => {
    const pasEntiere =
      "ce n'est pas une adresse entière, avec http:// ou https:// et un hôte";
    for (const provider of ["anthropic", "google"] as const) {
      for (const ecrite of [
        "/v1beta",
        "/v1",
        "/",
        "//",
        "/v1alpha/",
        "http:///v1",
        "modele.test/v1",
        "ftp://modele.test/v1",
        "file:///v1",
      ])
        expect({
          ecrite,
          probleme: apiAddressProblem(provider, ecrite),
        }).toEqual({ ecrite, probleme: pasEntiere });
      for (const ecrite of [
        "https://modele.test/v1?cle=1",
        "https://modele.test/v1#x",
        "https://modele.test/?",
      ])
        expect(apiAddressProblem(provider, ecrite)).toBe(
          "elle porte une requête ou un fragment (? ou #)",
        );
      for (const ecrite of [
        "https://modele.test",
        "HTTP://Modele.test/Passerelle/v1/",
        "http://127.0.0.1:9000",
        "https://passerelle.test/v2",
      ])
        expect(apiAddressProblem(provider, ecrite)).toBeNull();
    }
  });

  test("le démarrage du serveur laisse la forme avec version, et le refait sans rien changer", () => {
    const environnement: Record<string, string | undefined> = {
      ANTHROPIC_BASE_URL: " https://passerelle.test/anthropic/ ",
      GOOGLE_GENERATIVE_AI_BASE_URL: "https://passerelle.test/google/",
    };
    normalizeModelBaseUrls(environnement);
    const attendu = {
      ANTHROPIC_BASE_URL: "https://passerelle.test/anthropic/v1",
      GOOGLE_GENERATIVE_AI_BASE_URL: "https://passerelle.test/google/v1beta",
    };
    expect(environnement).toEqual(attendu);
    normalizeModelBaseUrls(environnement);
    expect(environnement).toEqual(attendu);
    // Vide ou faite d'espaces, elle est retirée, comme les autres adresses.
    const vides: Record<string, string | undefined> = {
      GOOGLE_GENERATIVE_AI_BASE_URL: "  ",
    };
    normalizeModelBaseUrls(vides);
    expect(vides).toEqual({});
  });
});
