// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { compresserLeDossier } from "../../app/fichiers-compresses";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { CACHE_D_UN_AN, CACHE_REVALIDE } from "../src/fichiers-de-l-interface";
import { testEnvironment } from "./support/environment";

/**
 * #2099 : l'interface compilée part compressée et se garde en cache, sans cacher une mise à jour. Les
 * formes compressées sont celles que la construction écrit (`app/fichiers-compresses.ts`).
 */
const SCRIPT = "console.log('Escouade');\n".repeat(200);
const EMPREINTE = "/assets/index-D0xzHSsj.js";
let dist: string;

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), "escouade-interface-"));
  await mkdir(join(dist, "assets"));
  await mkdir(join(dist, "icons"));
  await writeFile(join(dist, "index.html"), '<div id="root"></div>');
  await writeFile(join(dist, "manifest.webmanifest"), "{}");
  await writeFile(join(dist, "icons", "escouade.svg"), "<svg/>");
  await writeFile(join(dist, EMPREINTE), SCRIPT);
  await writeFile(join(dist, "assets", "sans-empreinte.js"), SCRIPT);
  await compresserLeDossier(dist);
});

afterAll(() => rm(dist, { recursive: true, force: true }));

const lire = (chemin: string, accepte?: string, method = "GET") =>
  createApp(loadConfig(testEnvironment({ APP_DIST_DIR: dist }))).request(
    `http://escouade.test${chemin}`,
    { method, ...(accepte ? { headers: { "accept-encoding": accepte } } : {}) },
  );

describe("le cache de l'interface", () => {
  test("un fichier à empreinte se garde un an", async () => {
    const reponse = await lire(EMPREINTE);
    expect(reponse.status).toBe(200);
    expect(reponse.headers.get("cache-control")).toBe(CACHE_D_UN_AN);
  });

  test.each([
    "/",
    "/index.html",
    "/channel/abc",
    "/manifest.webmanifest",
    "/icons/escouade.svg",
    "/assets/sans-empreinte.js",
  ])(
    "%s garde son nom d'une version à l'autre : revalidé à chaque fois",
    async (chemin) => {
      const reponse = await lire(chemin);
      expect(reponse.status).toBe(200);
      expect(reponse.headers.get("cache-control")).toBe(CACHE_REVALIDE);
    },
  );

  test.each(["/assets/index-Ancien12.js", "/assets/absent.css", "/assets/"])(
    "%s n'existe pas : 404 sans cache, jamais la page d'accueil (#2068)",
    async (chemin) => {
      const reponse = await lire(chemin, "br, gzip");
      expect(reponse.status).toBe(404);
      expect(reponse.headers.get("cache-control")).toBe("no-store");
      expect(await reponse.text()).not.toContain("root");
    },
  );

  test("une route de l'API ne reçoit ni ce cache, ni la page", async () => {
    for (const chemin of [
      "/api/inconnue",
      "/api/attachments/75bc43a9-3ce1-42df-ac99-6cce6d0a74b0",
    ]) {
      const reponse = await lire(chemin, "br, gzip");
      expect(reponse.status).toBeGreaterThanOrEqual(400);
      expect(reponse.headers.get("cache-control") ?? "").not.toContain(
        "public",
      );
      expect(reponse.headers.get("content-encoding")).toBeNull();
    }
  });
});

describe("la compression de l'interface", () => {
  test.each([
    ["gzip, deflate, br, zstd", "br", brotliDecompressSync],
    ["gzip, deflate", "gzip", gunzipSync],
  ] as const)(
    "« %s » reçoit %s, écrit à la construction",
    async (accepte, forme, ouvrir) => {
      const reponse = await lire(EMPREINTE, accepte);
      expect(reponse.headers.get("content-encoding")).toBe(forme);
      expect(reponse.headers.get("vary")).toBe("Accept-Encoding");
      expect(reponse.headers.get("content-type")).toStartWith(
        "text/javascript",
      );
      expect(reponse.headers.get("cache-control")).toBe(CACHE_D_UN_AN);
      const octets = new Uint8Array(await reponse.arrayBuffer());
      expect(octets.length).toBeLessThan(SCRIPT.length / 10);
      expect(ouvrir(octets).toString()).toBe(SCRIPT);
    },
  );

  test("sans compression demandée, le fichier part tel quel, et le dit aux caches", async () => {
    const reponse = await lire(EMPREINTE);
    expect(reponse.headers.get("content-encoding")).toBeNull();
    expect(reponse.headers.get("vary")).toBe("Accept-Encoding");
    expect(await reponse.text()).toBe(SCRIPT);
  });

  test("un petit fichier n'a pas de forme compressée", async () => {
    const reponse = await lire("/icons/escouade.svg", "br, gzip");
    expect(reponse.headers.get("content-encoding")).toBeNull();
    expect(await reponse.text()).toBe("<svg/>");
  });
});
