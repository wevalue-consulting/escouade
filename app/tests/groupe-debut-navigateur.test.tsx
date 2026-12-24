// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#1927) : charger le début d'un long groupe ne déplace pas la lecture, dans un vrai Chromium,
 * parce que happy-dom ne mesure rien et n'a pas d'ancrage du défilement. Les pages, les erreurs et les
 * accès sont tenus par `groupe-debut.test.tsx`.
 *
 * Le vrai `GroupChat`, avec des lignes de hauteurs inégales ; le serveur est joué ici. Dans le job
 * « navigateur réel (app) » de la CI, et ici :
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/groupe-debut-navigateur.test.tsx
 *
 * Avec OPENBOT_APP_SHOTS=<dossier>, il enregistre aussi le haut du fil, en clair et en sombre.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://escouade.test";
const PLUS = "Charger les messages plus anciens";

/** Des bulles d'une à plusieurs lignes, et des réponses en listes. La dernière est de la personne. */
const lignes = (nombre: number) =>
  Array.from({ length: nombre }, (_, index) => {
    const reponse = index % 3 === 1 && index !== nombre - 1;
    const suite = "Un point à revoir avec le service avant jeudi. ".repeat(
      (index * 7) % 11,
    );
    return {
      id: `l-${index}`,
      channelId: "long",
      ownerUserId: "moi",
      agentId: reponse ? "veille" : null,
      text: reponse
        ? `Ligne ${index}.\n\n${"- Un élément de la réponse\n".repeat(index % 5)}`
        : `Ligne ${index}. ${suite}`,
      status: "completed",
      createdAt: "2026-12-01T08:00:00.000Z",
    };
  });

let browser: Browser;
let script: string;
let css = "";

async function ouvrir(
  nombre: number,
  { theme = "light", deviceScaleFactor = 1 } = {},
): Promise<Page> {
  const toutes = lignes(nombre);
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
    deviceScaleFactor,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="fr" class="${theme}"><head><meta charset="utf-8"><style>${css}</style></head><body><script type="module" src="/groupe.js"></script></body></html>`,
      });
    if (url.pathname === "/groupe.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname === "/api/me")
      return route.fulfill({
        json: { user: { id: "moi", role: "user", email: "moi@example.test" } },
      });
    if (url.pathname === "/api/agents")
      return route.fulfill({
        json: { agents: [{ id: "veille", name: "Veille" }] },
      });
    if (url.pathname === "/api/approvals")
      return route.fulfill({
        json: { requests: [], rules: [], teamRules: [], questions: [] },
      });
    if (url.pathname !== "/api/groups/long")
      return route.fulfill({ status: 404, json: {} });
    const avant = url.searchParams.get("before");
    const fin = avant
      ? toutes.findIndex(({ id }) => id === avant)
      : toutes.length;
    const debut = Math.max(0, fin - 200);
    return route.fulfill({
      json: {
        service: null,
        readOnly: false,
        bots: [{ id: "veille", name: "Veille" }],
        people: [],
        messages: toutes.slice(debut, fin),
        older: debut > 0,
      },
    });
  });
  await page.goto(`${ORIGIN}/?lang=fr`);
  await affichees(page, Math.min(nombre, 200));
  // Le compte de la personne aussi est lu : dans l'application, la garde de la route le lit avant.
  await page.waitForLoadState("networkidle");
  return page;
}

/** Attend que le fil porte ce nombre de lignes. */
const affichees = (page: Page, nombre: number) =>
  page.waitForFunction(
    (attendu) =>
      [...document.querySelectorAll("[data-transcript-column] > *")].filter(
        (ligne) => /Ligne \d+\./.test(ligne.textContent ?? ""),
      ).length === attendu,
    nombre,
    { timeout: 10_000 },
  );

/** Où en est le défilement, et la place d'une ligne à l'écran. */
const place = (page: Page, index = 0) =>
  page.evaluate((cherche) => {
    const zone = document.querySelector("[data-transcript-column]")
      ?.parentElement as HTMLElement;
    const ligne = [
      ...document.querySelectorAll("[data-transcript-column] > *"),
    ].find((element) =>
      element.textContent?.includes(`Ligne ${cherche}.`),
    ) as HTMLElement;
    return {
      haut: ligne?.getBoundingClientRect().top,
      scrollTop: zone.scrollTop,
      reste: zone.scrollHeight - zone.clientHeight - zone.scrollTop,
      focus: document.activeElement === ligne,
    };
  }, index);

const defiler = (page: Page, scrollTop: number) =>
  page.evaluate(async (valeur) => {
    const zone = document.querySelector("[data-transcript-column]")
      ?.parentElement as HTMLElement;
    zone.scrollTop = valeur;
    await new Promise((fini) =>
      requestAnimationFrame(() => requestAnimationFrame(fini)),
    );
  }, scrollTop);

/** Vingt images : une correction de l'ancrage arriverait après la nôtre. */
const imagesSuivantes = (page: Page) =>
  page.evaluate(async () => {
    for (let image = 0; image < 20; image++)
      await new Promise((fini) => requestAnimationFrame(fini));
  });

beforeAll(async () => {
  if (!asked) return;
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "groupe-debut.fixture.tsx")],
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
  script =
    (await built.outputs
      .find((output) => output.kind === "entry-point")
      ?.text()) ?? "";
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({
    channel: process.env.OPENBOT_APP_BROWSER_CHANNEL ?? "chromium",
  });
  // Une première page sans style dit les classes ; les suivantes naissent stylées, comme l'application :
  // l'arrivée en bas se joue au premier affichage.
  const sonde = await ouvrir(250);
  css = await stylesheet(
    await sonde.evaluate(() => [
      ...new Set(
        [...document.querySelectorAll("[class]")].flatMap((element) => [
          ...element.classList,
        ]),
      ),
    ]),
  );
  await sonde.close();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!asked)("le début d'un long groupe", () => {
  test("le groupe s'ouvre sur sa dernière ligne", async () => {
    const page = await ouvrir(450);
    try {
      await imagesSuivantes(page);
      const { reste, scrollTop } = await place(page, 449);
      expect(scrollTop).toBeGreaterThan(1000);
      expect(Math.abs(reste)).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const [ou, scrollTop] of [
    ["tout en haut", 0],
    ["un peu plus bas, le bouton encore visible", 30],
    ["plus bas, le bouton hors de l'écran", 700],
  ] as const)
    test(`${ou}, charger une page laisse la lecture en place`, async () => {
      const page = await ouvrir(650);
      try {
        await defiler(page, scrollTop);
        // La dernière ligne est de la personne : elle n'est pas ramenée en bas pour autant.
        for (const [premiere, total] of [
          [450, 400],
          [250, 600],
          [50, 650],
        ] as const) {
          const avant = await place(page, premiere);
          await page.evaluate((nom) => {
            [...document.querySelectorAll("button")]
              .find((bouton) => bouton.textContent === nom)
              ?.click();
          }, PLUS);
          await affichees(page, total);
          await imagesSuivantes(page);
          const apres = await place(page, premiere);
          expect(Math.abs(apres.haut - avant.haut)).toBeLessThanOrEqual(1);
          expect(apres.scrollTop).toBeGreaterThan(avant.scrollTop);
          expect(apres.reste).toBeGreaterThan(1000);
          await defiler(page, scrollTop);
        }
        expect(await page.getByRole("button", { name: PLUS }).count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("au clavier, le focus passe à la première ligne d'avant, sans déplacer l'écran", async () => {
    const page = await ouvrir(450);
    try {
      for (const [premiere, total, lu] of [
        [250, 400, 0],
        // La personne a continué de lire plus bas : le bouton garde le focus, hors de l'écran.
        [50, 450, 700],
      ] as const) {
        await defiler(page, 0);
        // Repartir du haut du fil : la zone de saisie a le focus à l'ouverture.
        await page.getByText("Le début de la conversation").click();
        await page.keyboard.press("Tab");
        expect(
          await page.evaluate(() => document.activeElement?.textContent),
        ).toBe(PLUS);
        await defiler(page, lu);
        const avant = await place(page, premiere);
        await page.keyboard.press("Enter");
        await affichees(page, total);
        await imagesSuivantes(page);
        const apres = await place(page, premiere);
        expect(Math.abs(apres.haut - avant.haut)).toBeLessThanOrEqual(1);
        expect(apres.focus).toBe(true);
        // La suite au clavier part de là : Tab ne ramène pas l'écran en haut.
        await page.keyboard.press("Tab");
        await imagesSuivantes(page);
        expect((await place(page)).scrollTop).toBeGreaterThan(1000);
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  test.skipIf(!shots)(
    "les captures du haut du fil",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const theme of ["light", "dark"]) {
        const page = await ouvrir(450, { theme, deviceScaleFactor: 2 });
        try {
          await defiler(page, 0);
          await page.screenshot({
            path: join(shots, `groupe-debut-haut-${theme}.png`),
          });
        } finally {
          await page.close();
        }
      }
    },
    60_000,
  );
});
