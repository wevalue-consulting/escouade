// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#1833) : la phrase sous le premier compte rendu, dans un vrai Chromium, pour ce que happy-dom ne
 * montre pas.
 * - Un lecteur d'écran la trouve dans l'arbre d'accessibilité, entre le brouillon et ses repères.
 * - Une sélection de toute la page, celle d'une copie à la main, prend le brouillon et pas elle.
 * - Elle tient dans l'écran, sur un bureau et sur un téléphone, en clair et en sombre.
 *
 * Où elle paraît et où elle ne paraît pas : `verifier-diffusion.test.tsx`. Dans le job « navigateur réel
 * (app) » de la CI, et ici :
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/verifier-diffusion-navigateur.test.tsx
 *
 * Avec OPENBOT_APP_SHOTS=<dossier>, il enregistre aussi chaque écran.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORIGIN = "http://escouade.test";
const ECRANS = {
  bureau: { width: 1280, height: 900 },
  telephone: { width: 375, height: 812 },
} as const;
const DEBUT = "Avant d'envoyer, vérifiez qui peut recevoir ce compte rendu.";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "verifier-diffusion.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // `@/lib/marks` lit les marques par `import.meta.glob`, que seul Vite connaît.
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let browser: Browser;
let script: string;
beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });
});
afterAll(async () => {
  await browser?.close();
});

async function ouvrir(
  ecran: keyof typeof ECRANS,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  // Sans l'entrée des lignes, étalée sur plusieurs centaines de millisecondes.
  const page = await browser.newPage({
    viewport: ECRANS[ecran],
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script type="module" src="/fil.js"></script></body></html>',
      });
    if (path === "/fil.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // La tuile de la pièce demande son type au serveur : c'est lui qui la dit transcription.
    if (path.startsWith("/api/attachments/"))
      return route.fulfill({ contentType: "text/vtt; charset=utf-8" });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?lang=fr&theme=${theme}`);
  await page.getByText(DEBUT).waitFor({ timeout: 8000 });
  await page.addStyleTag({
    content: await stylesheet(
      await page.evaluate(() => [
        ...new Set(
          [...document.querySelectorAll("[class]")].flatMap((element) => [
            ...element.classList,
          ]),
        ),
      ]),
    ),
  });
  return page;
}

describe.skipIf(!asked)("la phrase sous le premier compte rendu", () => {
  test("un lecteur d'écran la lit dans le fil, après le brouillon et avant ses repères", async () => {
    const page = await ouvrir("bureau");
    const lu = await page.getByRole("log").ariaSnapshot();
    const place = (mots: string) => {
      const ou = lu.indexOf(mots);
      if (ou === -1) throw new Error(`« ${mots} » absent de :\n${lu}`);
      return ou;
    };
    expect(place(`- paragraph: "${DEBUT}`)).toBeGreaterThan(
      place("Maëlle doit-elle recevoir le compte rendu ?"),
    );
    expect(place("Relire dans la transcription")).toBeGreaterThan(place(DEBUT));
    await page.close();
  }, 60_000);

  test("tout sélectionner prend le brouillon, pas la phrase", async () => {
    const page = await ouvrir("bureau");
    const selection = async () => {
      await page.locator("body").click({ position: { x: 2, y: 2 } });
      await page.keyboard.press("ControlOrMeta+a");
      return page.evaluate(() => String(window.getSelection()));
    };
    const pris = await selection();
    expect(pris).toContain("Maëlle doit-elle recevoir le compte rendu ?");
    expect(pris).toContain("Relire dans la transcription");
    expect(pris).not.toContain(DEBUT);
    // Témoin : sélectionnable, elle partirait avec le reste.
    await page.getByText(DEBUT).evaluate((phrase) => {
      phrase.style.userSelect = "text";
    });
    expect(await selection()).toContain(DEBUT);
    await page.close();
  }, 60_000);

  for (const ecran of ["bureau", "telephone"] as const)
    for (const theme of ["light", "dark"] as const)
      test(`elle tient dans l'écran : ${ecran}, ${theme}`, async () => {
        const page = await ouvrir(ecran, theme);
        const phrase = page.getByText(DEBUT);
        await phrase.scrollIntoViewIfNeeded();
        const boite = await phrase.boundingBox();
        if (!boite) throw new Error("phrase sans boîte");
        expect(boite.x).toBeGreaterThanOrEqual(0);
        expect(boite.x + boite.width).toBeLessThanOrEqual(ECRANS[ecran].width);
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <=
              document.documentElement.clientWidth,
          ),
        ).toBe(true);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `1833-${ecran}-${theme}.png`),
          });
        }
        await page.close();
      }, 60_000);
});
