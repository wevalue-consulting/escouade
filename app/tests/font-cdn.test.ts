// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import path from "node:path";
import config, {
  FONT_CDN_HOSTS,
  fontCdnHits,
  refuseFontCdn,
  webInspectorAlias,
} from "../vite.config";

/*
 * #67 : aucune police ne vient de Google Fonts. L'inspecteur de CopilotKit, qui en importe, est
 * remplacé par un module vide, et un garde fait échouer le build si une adresse revient.
 */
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
