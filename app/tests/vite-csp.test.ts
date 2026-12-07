// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CSP_RAPPORT_SEUL,
  CSP_RAPPORT_SEUL_EN_TETE,
} from "@openbot/shared/csp";
import type { Plugin, UserConfig } from "vite";
import configuration from "../vite.config";

test("la configuration de l'application pose le greffon de la politique en rapport seul (#433)", () => {
  const plugins = ((configuration as UserConfig).plugins ?? [])
    .flat()
    .filter((plugin): plugin is Plugin => !!plugin && "name" in plugin);
  expect(plugins.map((plugin) => plugin.name)).toContain(
    "escouade-csp-rapport-seul",
  );
});

/*
 * #433 : le vrai Vite, en développement et en prévisualisation, sert la page avec la politique de
 * sécurité du contenu en rapport seul (`cspRapportSeul`), et jamais avec une politique qui bloque.
 *
 * Dans un processus à part, comme `vite-listen.test.ts` : le préchargement de cette suite installe un
 * DOM, qui n'est pas la place d'un serveur. La prévisualisation y reçoit, AVANT `cspRapportSeul` dans la
 * liste, un greffon qui sert la page et répond sans passer la main, comme `announceServerPort` : la
 * politique doit y être quand même.
 */
const PROBE = `
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, preview } from "vite";
import { cspRapportSeul } from "./vite.config.ts";

const root = mkdtempSync(join(tmpdir(), "escouade-vite-csp-"));
writeFileSync(join(root, "index.html"), "<!doctype html><title>sonde</title>");
mkdirSync(join(root, "dist"));
writeFileSync(join(root, "dist", "index.html"), "<!doctype html><title>sonde</title>");

/** Comme announceServerPort en prévisualisation : la page d'une navigation, servie sans next(). */
const pageSansMain = {
  name: "page-sans-main",
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url !== "/channel/abc") return next();
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end("<!doctype html><title>route</title>");
    });
  },
};

async function ask(port, path) {
  const response = await fetch("http://127.0.0.1:" + port + path);
  await response.text();
  return {
    status: response.status,
    rapportSeul: response.headers.get(${JSON.stringify(CSP_RAPPORT_SEUL_EN_TETE)}),
    bloque: response.headers.get("content-security-policy"),
  };
}

const answers = {};
const dev = await createServer({
  configFile: false,
  root,
  logLevel: "silent",
  optimizeDeps: { noDiscovery: true },
  plugins: [cspRapportSeul()],
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
await dev.listen();
answers["dev /"] = await ask(dev.httpServer.address().port, "/");
await dev.close();

const built = await preview({
  configFile: false,
  root,
  logLevel: "silent",
  plugins: [pageSansMain, cspRapportSeul()],
  preview: { host: "127.0.0.1", port: 0 },
});
const previewPort = built.httpServer.address().port;
answers["preview /"] = await ask(previewPort, "/");
answers["preview /channel/abc"] = await ask(previewPort, "/channel/abc");
await built.close();

console.log("ANSWERS " + JSON.stringify(answers));
process.exit(0);
`;

test("le serveur de développement et la prévisualisation servent la page avec la politique en rapport seul (#433)", async () => {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", "-e", PROBE],
    cwd: join(import.meta.dir, ".."),
    env: { PATH: process.env.PATH ?? "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeout = setTimeout(() => child.kill(), 50_000);
  try {
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const line = stdout.split("\n").find((text) => text.startsWith("ANSWERS "));
    if (!line) throw new Error(`la sonde de Vite n'a rien dit : ${stderr}`);
    const attendu = {
      status: 200,
      rapportSeul: CSP_RAPPORT_SEUL,
      bloque: null,
    };
    expect(JSON.parse(line.slice("ANSWERS ".length))).toEqual({
      "dev /": attendu,
      "preview /": attendu,
      "preview /channel/abc": attendu,
    });
  } finally {
    clearTimeout(timeout);
    child.kill();
  }
}, 60_000);
