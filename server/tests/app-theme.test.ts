// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MARIANNE_FILES,
  parseAppTheme,
  themedIndexHtml,
} from "@openbot/shared/app-theme";
import { Hono } from "hono";
import { mountBuiltApp } from "../src/app-theme";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#3) : le thème de l'application, choisi par OPENBOT_THEME.
 *
 * Sans la variable, rien ne change : la page de l'application part du disque à l'octet près. Avec
 * `dsfr`, le serveur pose le thème sur `<html>` de la page qu'il sert, et rien d'autre : aucun script,
 * aucune adresse d'un autre site. Toute autre valeur refuse le démarrage, en français. Les couleurs
 * elles-mêmes, et l'absence de CDN dans la feuille de style : app/tests/theme-dsfr.test.ts.
 */

const theme = (value: string | undefined) =>
  loadConfig(testEnvironment({ OPENBOT_THEME: value })).theme;

describe("OPENBOT_THEME", () => {
  test("absente ou vide, c'est le thème Escouade", () => {
    expect(theme(undefined)).toBe("default");
    expect(theme("")).toBe("default");
    expect(theme("  ")).toBe("default");
    expect(theme("default")).toBe("default");
  });

  test("dsfr choisit le thème DSFR", () => {
    expect(theme("dsfr")).toBe("dsfr");
    expect(theme(" dsfr ")).toBe("dsfr");
  });

  test("toute autre valeur refuse le démarrage, avec un message en français", () => {
    expect(() => theme("marianne")).toThrow(
      "La valeur “marianne” de OPENBOT_THEME n'est pas reconnue : les valeurs admises sont default (le thème Escouade) et dsfr (réservé aux services de l'État).",
    );
    // Ni la casse, ni un synonyme, ni une liste : seules les deux valeurs écrites.
    for (const value of ["DSFR", "Dsfr", "escouade", "etat", "dsfr,default"])
      expect(() => theme(value)).toThrow(
        `La valeur “${value}” de OPENBOT_THEME n'est pas reconnue`,
      );
  });

  test("le lecteur partagé dit la même chose que la configuration", () => {
    expect(parseAppTheme(undefined)).toBe("default");
    expect(parseAppTheme("dsfr")).toBe("dsfr");
    expect(() => parseAppTheme("bleu")).toThrow("OPENBOT_THEME");
  });

  test("le profil d'une administration la nomme, au thème Escouade", () => {
    const profile = readFileSync(
      new URL("../../.env.souverain.example", import.meta.url),
      "utf8",
    );
    expect(profile).toMatch(/^OPENBOT_THEME=default$/m);
  });
});

const PAGE = `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="theme-color" content="#0e2c3f" />
    <link rel="icon" href="/icons/escouade.svg" type="image/svg+xml" />
  </head>
  <body><div id="root"></div></body>
</html>
`;

describe("la page de l'application pour un thème", () => {
  test("le thème Escouade la laisse à l'octet près", () => {
    expect(themedIndexHtml(PAGE, { theme: "default", marianne: false })).toBe(
      PAGE,
    );
    expect(themedIndexHtml(PAGE, { theme: "default", marianne: true })).toBe(
      PAGE,
    );
  });

  test("le DSFR se pose sur <html>, sans la couleur de barre d'Escouade", () => {
    const page = themedIndexHtml(PAGE, { theme: "dsfr", marianne: false });
    expect(page).toContain('<html lang="fr" data-theme="dsfr">');
    expect(page).not.toContain("marianne");
    expect(page).not.toContain("theme-color");
    expect(page).not.toContain("#0e2c3f");
    // Rien d'autre ne bouge : ni script ajouté, ni lien.
    expect(page.replace(' data-theme="dsfr"', "")).toBe(
      PAGE.replace('    <meta name="theme-color" content="#0e2c3f" />\n', ""),
    );
  });

  test("la feuille de Marianne n'est liée que si le déploiement la sert", () => {
    const page = themedIndexHtml(PAGE, { theme: "dsfr", marianne: true });
    expect(page).toContain('<html lang="fr" data-theme="dsfr">');
    expect(page).toContain(
      '<link rel="stylesheet" href="/fonts/marianne.css" />\n  </head>',
    );
    expect(page.match(/<link /g)?.length).toBe(2);
    expect(page).not.toContain("<script");
  });

  test("une page où le thème ne peut pas se poser est refusée plutôt que servie aux couleurs d'Escouade", () => {
    expect(() =>
      themedIndexHtml("<!doctype html><body></body>", {
        theme: "dsfr",
        marianne: false,
      }),
    ).toThrow("n'a pas de balise <html>");
    expect(() =>
      themedIndexHtml("<html><body></body></html>", {
        theme: "dsfr",
        marianne: true,
      }),
    ).toThrow("n'a pas de balise </head>");
  });
});

describe("l'application compilée, servie avec son thème", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true });
  });

  /** Un `dist` minimal : la page, un script, et le dossier de Marianne si on le demande. */
  function dist(
    options: { marianne?: readonly string[]; index?: string } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), "escouade-theme-"));
    roots.push(root);
    writeFileSync(join(root, "index.html"), options.index ?? PAGE);
    mkdirSync(join(root, "assets"));
    writeFileSync(join(root, "assets", "main.js"), "console.log(1);");
    if (options.marianne) {
      mkdirSync(join(root, "fonts", "marianne"), { recursive: true });
      for (const file of options.marianne)
        writeFileSync(join(root, "fonts", "marianne", file), `woff2 ${file}`);
    }
    return root;
  }

  function served(root: string, theme: "default" | "dsfr") {
    const app = new Hono();
    app.get("/api/known", (context) => context.json({ ok: true }));
    mountBuiltApp(app, { root, theme });
    return app;
  }

  test("thème Escouade : la page part telle qu'elle est sur le disque", async () => {
    const app = served(dist(), "default");
    for (const path of ["/", "/index.html", "/channel/abc", "/admin/audit"]) {
      const response = await app.request(path);
      expect([path, response.status]).toEqual([path, 200]);
      expect(await response.text()).toBe(PAGE);
    }
    expect(await (await app.request("/assets/main.js")).text()).toBe(
      "console.log(1);",
    );
    expect((await app.request("/api/unknown")).status).toBe(404);
    expect(await (await app.request("/api/known")).json()).toEqual({
      ok: true,
    });
  });

  test("thème DSFR : la page, la racine et les liens profonds portent le thème", async () => {
    const app = served(dist(), "dsfr");
    for (const path of ["/", "/index.html", "/channel/abc", "/admin/audit"]) {
      const response = await app.request(path);
      expect([path, response.status]).toEqual([path, 200]);
      expect(response.headers.get("content-type")).toBe(
        "text/html; charset=utf-8",
      );
      const html = await response.text();
      expect(html).toContain('<html lang="fr" data-theme="dsfr">');
      expect(html).not.toContain("marianne");
    }
    expect((await app.request("/", { method: "HEAD" })).status).toBe(200);
    // Les fichiers ne changent pas, et une route d'API inconnue reste une 404 d'API.
    expect(await (await app.request("/assets/main.js")).text()).toBe(
      "console.log(1);",
    );
    expect((await app.request("/api/unknown")).status).toBe(404);
    expect(await (await app.request("/api/known")).json()).toEqual({
      ok: true,
    });
  });

  test("thème DSFR : Marianne déposée par le déploiement est déclarée et servie", async () => {
    const app = served(dist({ marianne: MARIANNE_FILES }), "dsfr");
    expect(await (await app.request("/channel/abc")).text()).toContain(
      '<link rel="stylesheet" href="/fonts/marianne.css" />',
    );
    const font = await app.request("/fonts/marianne/Marianne-Regular.woff2");
    expect(font.status).toBe(200);
    expect(await font.text()).toBe("woff2 Marianne-Regular.woff2");
  });

  test("un dossier de Marianne incomplet refuse le démarrage", () => {
    const root = dist({ marianne: ["Marianne-Regular.woff2"] });
    expect(() => served(root, "dsfr")).toThrow(
      "il y manque Marianne-Light.woff2, Marianne-Light_Italic.woff2",
    );
    // Le thème Escouade ne le lit pas : Marianne n'y sert pas.
    expect(() => served(root, "default")).not.toThrow();
  });

  test("une page où le thème ne peut pas se poser refuse le démarrage", () => {
    const root = dist({ index: "<!doctype html><body></body>" });
    expect(() => served(root, "dsfr")).toThrow("n'a pas de balise <html>");
  });

  /*
   * Aucune requête vers un CDN : la page servie avec le DSFR, celle de l'application elle-même, ne
   * nomme que des fichiers de sa propre origine. La feuille de style compilée est lue par
   * app/tests/theme-dsfr.test.ts.
   */
  test("la vraie page, servie avec le DSFR, ne nomme aucun autre site", async () => {
    const index = readFileSync(
      new URL("../../app/index.html", import.meta.url),
      "utf8",
    );
    for (const marianne of [undefined, MARIANNE_FILES]) {
      const app = served(dist({ index, marianne }), "dsfr");
      const html = await (await app.request("/")).text();
      expect(html).toContain('data-theme="dsfr"');
      const addresses = [
        ...html.matchAll(/\b(?:src|href|content)\s*=\s*"([^"]*)"/g),
      ].map((match) => match[1] ?? "");
      expect(addresses).toContain("/icons/escouade.svg");
      const elsewhere = addresses.filter((address) =>
        /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(address),
      );
      expect(elsewhere).toEqual([]);
      expect(html).not.toMatch(/https?:\/\//);
    }
  });

  // Le serveur entier ne démarre pas en test : le branchement se lit dans app.ts.
  test("app.ts sert l'application compilée par ce module, avec le thème lu", () => {
    const source = readFileSync(
      new URL("../src/app.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain(
      "mountBuiltApp(app, { root: config.appDistDir, theme: config.theme });",
    );
    expect(source).not.toContain("serveStatic");
  });
});
