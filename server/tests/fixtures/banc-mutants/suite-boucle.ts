// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354) : la suite factice que lancent `borne.ts` et `textes.ts`, pour
 * `banc-mutants-borne.test.ts`. Ce n'est pas un test du dépôt : son nom ne finit pas en `.test.ts`,
 * et seuls ces pilotes la nomment.
 *
 * Chaque passage écrit `lancée` dans la marque. Selon ce que dit le fichier BANC_CIBLE :
 * - `intact` : elle passe tout de suite ;
 * - `boucle synchrone` ou `boucle de microtâches` : elle lance un petit-enfant dans son groupe, note
 *   son pid dans la marque, puis tourne sans jamais rendre la main. Ni l'une ni l'autre boucle n'est
 *   arrêtée par le `--timeout` de bun 1.4.3 : seule la borne du banc les arrête.
 */
import { test } from "bun:test";
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

test("suite factice qui boucle une fois mutée", async () => {
  const cible = process.env.BANC_CIBLE;
  const marque = process.env.BANC_MARQUE;
  if (!cible || !marque)
    throw new Error(
      "BANC_CIBLE ou BANC_MARQUE manque : cette suite se lance par banc-mutants-borne.test.ts.",
    );
  appendFileSync(marque, "lancée\n");
  const etat = readFileSync(cible, "utf8");
  if (etat === "intact") return;

  // Dans le groupe de la suite : la borne doit l'arrêter aussi, pas seulement la suite.
  const petit = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  appendFileSync(marque, `petit ${petit.pid}\n`);
  if (etat === "boucle synchrone") for (;;) {}
  if (etat === "boucle de microtâches") {
    const tour = (): Promise<void> => Promise.resolve().then(tour);
    await tour();
  }
  throw new Error(`état inattendu : ${etat}`);
});
