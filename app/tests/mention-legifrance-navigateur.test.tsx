// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#1787, spec 25 §3) : la mention à côté d'un lien vers Légifrance, dans un vrai Chromium,
 * parce que happy-dom ne mesure rien et ne joue ni le toucher ni `:focus-visible`. Sur un écran de
 * téléphone, elle tient dans la colonne, et son détail s'ouvre au toucher et au clavier sans sortir de
 * l'écran. Une phrase copiée à la souris garde le texte du modèle (#1796). Les mots et les cas sont tenus
 * par `mention-legifrance.test.tsx`.
 *
 * La réponse est simulée (`mention-legifrance.fixture.tsx`) : les vrais composants du sujet et du
 * groupe, pas l'application servie. Dans le job « navigateur réel (app) » de la CI, et ici :
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/mention-legifrance-navigateur.test.tsx
 *
 * Avec OPENBOT_APP_SHOTS=<dossier>, il enregistre aussi chaque écran, en clair et en sombre.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORIGIN = "http://escouade.test";
const TELEPHONE = { width: 375, height: 812 };
const BUREAU = { width: 1280, height: 800 };
const MENTIONS = [
  "Lu à la source",
  "Référence vérifiée · nota à lire",
  "Référence vérifiée · cette version prend fin le 1er janvier 2028 · nota à lire",
  "Non vérifié",
];

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "mention-legifrance.fixture.tsx")],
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

/** La feuille de style de l'app pour les classes que la page porte maintenant, animations finies. */
async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      try {
        animation.finish();
      } catch {
        // Une animation sans fin (un point qui bat) ne déplace rien.
      }
  });
}

async function ouvrir(
  vue: "sujet" | "groupe",
  theme: "light" | "dark",
  viewport: typeof TELEPHONE,
): Promise<Page> {
  const page = await browser.newPage({
    viewport,
    hasTouch: viewport === TELEPHONE,
    isMobile: viewport === TELEPHONE,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script type="module" src="/mention.js"></script></body></html>',
      });
    if (path === "/mention.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?lang=fr&theme=${theme}&vue=${vue}`);
  await page
    .getByRole("button", { name: "Non vérifié" })
    .waitFor({ timeout: 8000 });
  await style(page);
  return page;
}

const boutons = (page: Page) =>
  page.locator(".conversation-reply a + span input").all();
const detail = (page: Page) => page.locator('[data-slot="tooltip-content"]');

async function photo(page: Page, nom: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${nom}.png`) });
}

/** Le détail ouvert, stylé, tient dans la largeur de l'écran ; rend son texte. */
async function detailDansLEcran(page: Page, largeur: number) {
  await detail(page).waitFor({ timeout: 4000 });
  await style(page);
  const boite = await detail(page).boundingBox();
  expect(boite?.x).toBeGreaterThanOrEqual(0);
  expect((boite?.x ?? 0) + (boite?.width ?? 0)).toBeLessThanOrEqual(largeur);
  expect(boite?.y).toBeGreaterThanOrEqual(0);
  return detail(page).textContent();
}

describe.skipIf(!asked)("la mention d'un lien vers Légifrance", () => {
  for (const vue of ["sujet", "groupe"] as const) {
    test(`${vue} : sur un téléphone, elle tient dans la colonne et s'ouvre au toucher`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await ouvrir(vue, theme, TELEPHONE);
        try {
          const mentions = await boutons(page);
          expect(
            await Promise.all(mentions.map((bouton) => bouton.inputValue())),
          ).toEqual(MENTIONS);
          for (const bouton of mentions) {
            const boite = await bouton.boundingBox();
            expect(boite?.x).toBeGreaterThanOrEqual(0);
            expect((boite?.x ?? 0) + (boite?.width ?? 0)).toBeLessThanOrEqual(
              TELEPHONE.width,
            );
          }
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
          ).toBe(true);
          await photo(page, `${vue}-telephone-${theme}`);

          const abroge = mentions[2];
          await abroge?.tap();
          expect(await detailDansLEcran(page, TELEPHONE.width)).toContain(
            "article R123-11 du code de l'urbanisme, version en vigueur du 1er janvier 2010 au 1er janvier 2028 (exclu)",
          );
          await photo(page, `${vue}-telephone-${theme}-detail`);
          // Un appui ailleurs la referme : elle ne cache pas la réponse.
          await page.touchscreen.tap(TELEPHONE.width / 2, 20);
          await detail(page).waitFor({ state: "detached", timeout: 4000 });
        } finally {
          await page.close();
        }
      }
    }, 60_000);

    test(`${vue} : au clavier, chaque mention s'atteint et s'ouvre, et Échap la referme`, async () => {
      const page = await ouvrir(vue, "light", BUREAU);
      try {
        const [lien] = await page
          .locator(".conversation-reply")
          .last()
          .locator("a, [data-streamdown='link']")
          .all();
        await lien?.focus();
        await page.keyboard.press("Tab");
        const attendu =
          "article L2121-7 du code général des collectivités territoriales, version en vigueur depuis le 1er janvier 2020, lu sur Légifrance le 21 décembre 2026.";
        expect(await detailDansLEcran(page, BUREAU.width)).toBe(attendu);
        // Ce que lit un lecteur d'écran : le nom et la description, telles que Chromium les calcule.
        const session = await page.context().newCDPSession(page);
        const { nodes } = await session.send("Accessibility.getFullAXTree");
        const mention = nodes.find(
          (noeud) =>
            noeud.role?.value === "button" &&
            noeud.name?.value === "Lu à la source",
        );
        expect(mention?.description?.value).toBe(attendu);
        await photo(page, `${vue}-bureau-clavier`);
        await page.keyboard.press("Escape");
        await detail(page).waitFor({ state: "detached", timeout: 4000 });
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`${vue} : des visas copiés à la souris se collent tels que le modèle les écrit`, async () => {
      const page = await ouvrir(vue, "light", BUREAU);
      try {
        const reponse = page.locator(".conversation-reply").last();
        const debut = await reponse.locator("p").first().boundingBox();
        const fin = await reponse.locator("li").last().boundingBox();
        if (!debut || !fin) throw new Error("la réponse n'est pas à l'écran");
        // De l'introduction au dernier visa : partir d'un lien le ferait glisser, sans rien sélectionner.
        await page.mouse.move(debut.x + 1, debut.y + debut.height / 2);
        await page.mouse.down();
        await page.mouse.move(fin.x + fin.width - 1, fin.y + fin.height - 4, {
          steps: 8,
        });
        await page.mouse.up();
        // Une vraie copie : `getSelection().toString()` ne rend pas le retour à la ligne qu'elle ajoute.
        await page.keyboard.press("ControlOrMeta+c");
        await page.evaluate(() => {
          const champ = document.createElement("textarea");
          champ.id = "colle";
          document.body.append(champ);
          champ.focus();
        });
        await page.keyboard.press("ControlOrMeta+v");
        expect(await page.locator("#colle").inputValue()).toBe(
          [
            "Les visas de la délibération :",
            "",
            "l'article L2121-7 du code général des collectivités territoriales ;",
            "la loi n° 78-17 du 6 janvier 1978 ;",
            "l'article R123-11 du code de l'urbanisme ;",
            "l'article L2131-1 du même code.",
          ].join("\n"),
        );
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
