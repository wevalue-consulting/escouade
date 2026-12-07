// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#469) : ce que Better Auth répond à une adresse d'erreur envoyée par le navigateur
 * (`errorCallbackURL`), lancé par `server/tests/errorcallbackurl-production.test.ts` dans un
 * processus à part, avec `NODE_ENV=production`.
 *
 * Better Auth saute son contrôle d'origine quand il se croit en test (`isTest()`,
 * `better-auth/dist/context/create-context.mjs`), et lit `NODE_ENV` une seule fois, au chargement de
 * son module : sous `bun test`, ce contrôle ne tourne jamais, et une régression passerait la suite.
 * Ce script le fait tourner comme en production et écrit les deux réponses en JSON sur sa sortie.
 *
 * Aucune sortie réseau : le fournisseur demandé n'existe pas, et la base n'est jamais interrogée.
 */

import { createAuth } from "../../src/auth";
import { loadConfig } from "../../src/config";
import { createDatabase } from "../../src/db/client";
import { testEnvironment } from "./environment";

const BASE = "http://127.0.0.1:7492";
const APP = "http://127.0.0.1:7493";

const auth = createAuth(
  loadConfig(
    testEnvironment({
      BETTER_AUTH_URL: BASE,
      TRUSTED_ORIGINS: APP,
    }),
  ),
  // Jamais interrogée : le refus arrive avant, et le fournisseur inconnu aussi.
  createDatabase("postgres://personne:personne@127.0.0.1:9/aucune", { max: 1 }),
);

async function ask(errorCallbackURL: string) {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: APP },
      body: JSON.stringify({
        provider: "fournisseur-inconnu",
        callbackURL: `${APP}/`,
        errorCallbackURL,
      }),
    }),
  );
  const body = (await response.json().catch(() => null)) as {
    code?: unknown;
  } | null;
  return { status: response.status, code: body?.code ?? null };
}

console.log(
  JSON.stringify({
    nodeEnv: process.env.NODE_ENV,
    foreign: await ask("https://evil.example/vol"),
    trusted: await ask(`${APP}/sign`),
    // Escouade (#510) : l'adresse que la page de connexion envoie quand elle a un handle.
    trustedWithHandle: await ask(`${APP}/sign?flow_id=f%201%2F2`),
  }),
);
process.exit(0);
