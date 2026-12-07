// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

/**
 * Escouade (#469, revue de la PR 484) : une adresse d'erreur envoyée par le navigateur
 * (`errorCallbackURL`) hors des origines de confiance est refusée, comme le dit le guide du RSSI.
 *
 * Better Auth ne fait ce contrôle d'origine que hors test : il lit `NODE_ENV` une fois, au
 * chargement de son module (`isTest()`, `better-auth/dist/context/create-context.mjs`), et sous
 * `bun test` le contrôle ne tourne jamais. Mesuré : sous `NODE_ENV=test`, la même adresse étrangère
 * passe le contrôle. Le contrôle est donc lancé dans un processus à part, avec
 * `NODE_ENV=production` (`support/errorcallbackurl-production.ts`), sans réseau ni base.
 *
 * L'adresse de la page de connexion, de son côté, vient de la configuration seule
 * (`onAPIError.errorURL`, `server/src/auth/index.ts`) : voir `sso-config-chiffree.integration.test.ts`.
 */

const SCRIPT = join(
  import.meta.dir,
  "support",
  "errorcallbackurl-production.ts",
);

test("en production, une adresse d'erreur étrangère est refusée avant tout, et celle de l'application passe le contrôle", () => {
  const run = spawnSync(process.execPath, ["run", SCRIPT], {
    cwd: join(import.meta.dir, ".."),
    // `TEST` ferait aussi croire à Better Auth qu'il est en test.
    env: { ...process.env, NODE_ENV: "production", TEST: "false" },
    encoding: "utf8",
    timeout: 60_000,
  });
  const answer = run.stdout.trim().split("\n").at(-1) ?? "";
  expect({ exit: run.status, answer: JSON.parse(answer || "null") }).toEqual({
    exit: 0,
    answer: {
      nodeEnv: "production",
      foreign: { status: 403, code: "INVALID_ERROR_CALLBACK_URL" },
      // Passée le contrôle, la demande s'arrête sur le fournisseur inconnu : rien ne sort.
      trusted: { status: 404, code: "PROVIDER_NOT_FOUND" },
      // Escouade (#510) : la page de connexion avec son handle passe le contrôle comme elle. Refusée
      // ici, toute connexion qui porte un handle s'arrêterait en 403, et `bun test` ne le verrait pas.
      trustedWithHandle: { status: 404, code: "PROVIDER_NOT_FOUND" },
    },
  });
});
