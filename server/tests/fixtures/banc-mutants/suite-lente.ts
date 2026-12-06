// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#265) : la suite factice que le banc des mutants lance pour `pilote.ts`. Ce n'est pas un
 * test du dépôt : son nom ne finit pas en `.test.ts`, et seul le banc la nomme.
 *
 * Sans mutant, elle passe tout de suite : le banc la lance d'abord ainsi, et elle doit passer. Mutée,
 * elle lance un petit-enfant dans son propre groupe, écrit dans la marque son pid et celui du
 * petit-enfant, puis attend : `banc-mutants-signaux.test.ts` interrompt le banc à ce moment-là.
 */
import { test } from "bun:test";
import { spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

test("suite factice du banc des mutants", async () => {
  const cible = process.env.BANC_CIBLE;
  const marque = process.env.BANC_MARQUE;
  if (!cible || !marque)
    throw new Error(
      "BANC_CIBLE ou BANC_MARQUE manque : cette suite se lance par banc-mutants-signaux.test.ts.",
    );
  if (readFileSync(cible, "utf8") !== "muté") return;

  // Dans le groupe de la suite : le banc doit l'arrêter aussi, pas seulement la suite.
  const petit = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  // Écrite d'un coup : le test ne lit jamais une marque à moitié écrite.
  writeFileSync(
    `${marque}.part`,
    JSON.stringify({ suite: process.pid, petit: petit.pid }),
  );
  renameSync(`${marque}.part`, marque);
  await new Promise((resolve) => setTimeout(resolve, 110_000));
}, 120_000);
