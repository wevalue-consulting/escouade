// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CSP_RAPPORT_SEUL,
  CSP_RAPPORT_SEUL_EN_TETE,
} from "@openbot/shared/csp";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * #433 : l'application compilée, servie par le serveur (`APP_DIST_DIR`, la production), part avec la
 * politique de sécurité du contenu en rapport seul, et jamais avec une politique qui bloque.
 *
 * La page arrive par deux chemins, et chacun est vérifié : `serveStatic` pour `/` et `/index.html`,
 * la route qui rend la page pour un lien profond (`/channel/…`).
 */
let dist: string;

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), "escouade-csp-"));
  await writeFile(
    join(dist, "index.html"),
    '<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>',
  );
  await mkdir(join(dist, "assets"));
  await writeFile(join(dist, "assets", "app.js"), "console.log('app');");
});

afterAll(async () => {
  await rm(dist, { recursive: true, force: true });
});

function application() {
  return createApp(loadConfig(testEnvironment({ APP_DIST_DIR: dist })));
}

describe("la politique de sécurité du contenu, en rapport seul (#433)", () => {
  for (const chemin of ["/", "/index.html", "/channel/abc", "/admin/audit"])
    test(`la page ${chemin} la porte, en rapport seul, et sans politique qui bloque`, async () => {
      const response = await application().request(
        `http://escouade.test${chemin}`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toStartWith("text/html");
      expect(response.headers.get(CSP_RAPPORT_SEUL_EN_TETE)).toBe(
        CSP_RAPPORT_SEUL,
      );
      // Jamais l'en-tête qui bloque : cette PR ne fait que relever.
      expect(response.headers.get("content-security-policy")).toBeNull();
      expect(await response.text()).toContain('<div id="root">');
    });

  test("la règle ne parle que des images et des médias, et n'envoie aucun rapport", () => {
    expect(CSP_RAPPORT_SEUL).toBe(
      "img-src 'self' data: blob:; media-src 'self' data: blob:",
    );
    expect(CSP_RAPPORT_SEUL_EN_TETE).toBe(
      "Content-Security-Policy-Report-Only",
    );
  });

  test("un fichier compilé et une route d'API ne la portent pas", async () => {
    const app = application();
    const script = await app.request("http://escouade.test/assets/app.js");
    expect(script.status).toBe(200);
    expect(script.headers.get(CSP_RAPPORT_SEUL_EN_TETE)).toBeNull();
    const api = await app.request("http://escouade.test/api/inconnue");
    expect(api.status).toBe(404);
    expect(api.headers.get(CSP_RAPPORT_SEUL_EN_TETE)).toBeNull();
  });

  test("sans application compilée (développement, où Vite sert la page), le serveur ne sert aucune page", async () => {
    const response = await createApp(loadConfig(testEnvironment())).request(
      "http://escouade.test/",
    );
    expect(response.status).toBe(404);
    expect(response.headers.get(CSP_RAPPORT_SEUL_EN_TETE)).toBeNull();
  });
});
