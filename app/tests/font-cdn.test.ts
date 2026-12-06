// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import config, {
  FONT_CDN_HOSTS,
  fontCdnHits,
  fontCdnHitsInDirectory,
  refuseFontCdn,
  webInspectorAlias,
} from "../vite.config";

/*
 * #67 : aucune police ne vient de Google Fonts. L'inspecteur de CopilotKit, qui en importe, est
 * remplacé par un module qui refuse de se charger, et un garde fait échouer le build si une adresse
 * revient, dans le bundle comme dans ce que Vite copie de `public/`.
 */

let dossiers: string[] = [];
afterEach(() => {
  for (const dossier of dossiers)
    rmSync(dossier, { recursive: true, force: true });
  dossiers = [];
});

function dossierTemporaire(): string {
  // Le vrai chemin : sous macOS, le dossier temporaire passe par un lien (`/var` → `/private/var`).
  const dossier = realpathSync(
    mkdtempSync(path.join(tmpdir(), "escouade-font-cdn-")),
  );
  dossiers.push(dossier);
  return dossier;
}

/** Un projet Vite minimal : une page, et `public/` avec les fichiers donnés. */
async function construire(publics: Record<string, string>) {
  const racine = dossierTemporaire();
  writeFileSync(
    path.join(racine, "index.html"),
    "<!doctype html><title>t</title><p>t</p>",
  );
  for (const [nom, texte] of Object.entries(publics)) {
    const fichier = path.join(racine, "public", nom);
    mkdirSync(path.dirname(fichier), { recursive: true });
    writeFileSync(fichier, texte);
  }
  await build({
    configFile: false,
    root: racine,
    logLevel: "silent",
    plugins: [refuseFontCdn()],
    build: { outDir: path.join(racine, "dist"), emptyOutDir: true },
  });
}
describe("polices servies par le déploiement", () => {
  test("le build remplace l'inspecteur de CopilotKit par un module qui refuse de se charger", async () => {
    const alias = (config as { resolve: { alias: Record<string, string> } })
      .resolve.alias;
    const target = alias["@copilotkit/web-inspector"];
    expect(target).toBe(webInspectorAlias["@copilotkit/web-inspector"]);
    expect(path.basename(target)).toBe("web-inspector-absent.ts");
    await expect(import(target)).rejects.toThrow("Google Fonts");
  });

  test("le garde est branché sur le build", () => {
    const names = (config.plugins ?? [])
      .flat()
      .map((plugin) =>
        plugin && typeof plugin === "object" && "name" in plugin
          ? plugin.name
          : undefined,
      );
    expect(names).toContain("escouade-refuse-font-cdn");
    expect(refuseFontCdn().apply).toBe("build");
  });

  test("le garde relève une adresse de Google Fonts dans un morceau ou dans une feuille de style", () => {
    const css = '@import url("https://fonts.googleapis.com/css2?family=X");';
    const hits = fontCdnHits({
      "assets/index.js": {
        type: "chunk",
        code: `const s = ${JSON.stringify(css)};`,
      },
      "assets/index.css": { type: "asset", source: css },
      "assets/style.css": {
        type: "asset",
        source: new TextEncoder().encode(
          "src: url(https://fonts.gstatic.com/s/x.woff2)",
        ),
      },
      "assets/clean.js": { type: "chunk", code: "export const a = 1;" },
    });
    expect(hits).toEqual([
      "assets/index.js (fonts.googleapis.com)",
      "assets/index.css (fonts.googleapis.com)",
      "assets/style.css (fonts.gstatic.com)",
    ]);
  });

  test("le garde ne lit pas les fichiers binaires", () => {
    const hits = fontCdnHits({
      "assets/dm-sans.woff2": {
        type: "asset",
        source: new TextEncoder().encode(FONT_CDN_HOSTS[0]),
      },
    });
    expect(hits).toEqual([]);
  });

  test("le garde relit tout le dossier de sortie, sous-dossiers compris, et pas les binaires", () => {
    const sortie = dossierTemporaire();
    mkdirSync(path.join(sortie, "fonts"), { recursive: true });
    writeFileSync(
      path.join(sortie, "fonts", "polices.css"),
      "src: url(https://fonts.gstatic.com/s/x.woff2)",
    );
    writeFileSync(
      path.join(sortie, "fonts", "dm-sans.woff2"),
      FONT_CDN_HOSTS[0],
    );
    writeFileSync(path.join(sortie, "manifest.webmanifest"), "{}");
    expect(fontCdnHitsInDirectory(sortie)).toEqual([
      "fonts/polices.css (fonts.gstatic.com)",
    ]);
  });

  test("un vrai build échoue sur une adresse posée dans public/, que le bundle ne voit pas, et passe sans elle", async () => {
    await expect(
      construire({
        "sonde.css":
          '@import url("https://fonts.googleapis.com/css2?family=X");',
      }),
    ).rejects.toThrow("sonde.css (fonts.googleapis.com)");
    await construire({ "propre.css": "body { color: black; }" });
  }, 60_000);

  test("le garde fait échouer le build et nomme le fichier", () => {
    const plugin = refuseFontCdn();
    const errors: string[] = [];
    const context = {
      error(message: string) {
        errors.push(message);
        throw new Error(message);
      },
    };
    const generateBundle = plugin.generateBundle as (
      this: typeof context,
      options: unknown,
      bundle: Parameters<typeof fontCdnHits>[0],
    ) => void;

    expect(() =>
      generateBundle.call(
        context,
        {},
        {
          "assets/index.js": {
            type: "chunk",
            code: "fetch('https://fonts.googleapis.com/css2')",
          },
        },
      ),
    ).toThrow("assets/index.js (fonts.googleapis.com)");

    errors.length = 0;
    generateBundle.call(
      context,
      {},
      { "assets/index.js": { type: "chunk", code: "export {}" } },
    );
    expect(errors).toEqual([]);
  });
});
