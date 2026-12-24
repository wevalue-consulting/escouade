// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Escouade (#2055) : `start.sh` et `stop.sh` cherchaient « OpenBot » dans le titre de l'application, qui
 * dit « Escouade ». Un lancement réussi finissait en erreur, et l'arrêt laissait l'application tourner.
 * Leurs doublures servaient une page inventée, avec l'ancien titre : ici, la vraie page du dépôt.
 */
const RACINE = join(import.meta.dir, "..");
const PAGE = readFileSync(join(RACINE, "app/index.html"), "utf8");

/** La fonction telle que le script l'écrit, appelée seule sur un port. */
async function reconnait(script: string, port: number, nom = "app") {
  const source = readFileSync(join(RACINE, "scripts", script), "utf8");
  const fonction = /^identifies_as_openbot\(\) \{\n[\s\S]*?^\}/m.exec(source);
  if (!fonction) throw new Error(`identifies_as_openbot manque dans ${script}`);
  const lance = Bun.spawn(
    ["bash", "-c", `${fonction[0]}\nidentifies_as_openbot ${port} ${nom}`],
    {
      stdout: "ignore",
      stderr: "ignore",
      env: { ...process.env, no_proxy: "*" },
    },
  );
  return (await lance.exited) === 0;
}

let page = PAGE;
let serveur: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  serveur = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(page, { headers: { "content-type": "text/html" } }),
  });
});
afterAll(() => serveur.stop(true));

describe.each(["start.sh", "stop.sh"])("%s", (script) => {
  test("reconnaît l'application du dépôt", async () => {
    page = PAGE;
    expect(await reconnait(script, serveur.port ?? 0)).toBe(true);
  });

  test("la reconnaît aussi sous le nom que lui donne un déploiement", async () => {
    page = PAGE.replace(/<title>.*<\/title>/, "<title>Brigade</title>");
    expect(page).not.toBe(PAGE);
    expect(await reconnait(script, serveur.port ?? 0)).toBe(true);
  });

  test("ne prend pas une autre application pour elle", async () => {
    page = "<!doctype html><title>Escouade, ou OpenBot</title>";
    expect(await reconnait(script, serveur.port ?? 0)).toBe(false);
  });
});
