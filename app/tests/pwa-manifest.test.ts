// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/*
 * Escouade s'installe comme une application (icône dans le Dock ou le menu Démarrer) depuis le
 * navigateur : manifeste, icônes servies par le déploiement, page en français.
 */

const app = (path: string) =>
  fileURLToPath(new URL(`../${path}`, import.meta.url));

const manifest = JSON.parse(
  readFileSync(app("public/manifest.webmanifest"), "utf8"),
) as {
  name: string;
  lang: string;
  display: string;
  start_url: string;
  icons: { src: string; sizes: string; purpose: string }[];
};

test("le manifeste rend l'application installable", () => {
  expect(manifest.name).toBe("Escouade");
  expect(manifest.lang).toBe("fr");
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/");
  const sizes = manifest.icons.map((icon) => `${icon.sizes}/${icon.purpose}`);
  expect(sizes).toContain("192x192/any");
  expect(sizes).toContain("512x512/any");
  expect(sizes).toContain("512x512/maskable");
});

test("chaque icône est servie par le déploiement, aucune par un tiers", () => {
  for (const icon of manifest.icons) {
    expect(icon.src.startsWith("/icons/")).toBe(true);
    expect(existsSync(app(`public${icon.src}`))).toBe(true);
  }
});

test("la page est en français et annonce le manifeste", () => {
  const html = readFileSync(app("index.html"), "utf8");
  expect(html).toContain('<html lang="fr">');
  expect(html).toContain(
    '<link rel="manifest" href="/manifest.webmanifest" />',
  );
  expect(html).toContain("<title>Escouade</title>");
  expect(html).not.toMatch(/https?:\/\//);
});

test("sans JavaScript, la page dit quoi faire au lieu de rester blanche (#2141)", () => {
  const page = readFileSync(app("index.html"), "utf8");
  const message = /<noscript>([\s\S]*?)<\/noscript>/.exec(page)?.[1] ?? "";
  expect(message).toContain("Activez-le dans les réglages");
  expect(message).toContain("service informatique");
});
