// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * Escouade (#530, point 1) : un message envoyé monte en haut de la zone visible, et la réponse s'écrit
 * dessous, dans la place libre. Rien du tour d'avant ne dépasse au-dessus de lui : ni le bas d'une
 * carte de présentation coupée (l'audit de forme du 7 décembre, F4), ni la fin de la réponse
 * précédente.
 *
 * Dans un vrai Chromium, parce que c'est la mise en page et le défilement du navigateur qui décident
 * où se pose le message. Le fil est le vrai composant, emballé depuis la page voisine ; la feuille de
 * style est `styles.css`, construite par Tailwind pour les classes d'une conversation entière, comme
 * dans `transcript-rail-clearance.test.tsx`.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/transcript-envoi-haut.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** Au plus, la marge entre le haut de la zone visible et le message envoyé. */
const MARGE = 24;

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "transcript-envoi-haut.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

let browser: Browser;
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
  // Les classes d'une conversation entière, pour styler la conversation neuve avant d'y envoyer.
  const page = await load("/?tout", 1440, 900);
  await page.getByText("Signups rose").waitFor({ timeout: 8000 });
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  css = await stylesheet(classes);
  await page.close();
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

async function load(path: string, width: number, height: number) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>',
      });
    if (at === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** Une conversation neuve, stylée, sa carte de présentation dessinée. */
async function open(width: number, height: number): Promise<Page> {
  const page = await load("/", width, height);
  await page.addStyleTag({ content: css });
  await page.getByTestId("intro").waitFor({ timeout: 8000 });
  return page;
}

/** Où se posent une ligne et ce qui la précède, par rapport au haut de la zone visible, une fois le défilement posé. */
async function where(page: Page, id: string, before: string) {
  await page.waitForTimeout(700);
  return page.evaluate(
    async ([id, before]) => {
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      const viewport = document.querySelector(
        '[data-slot="message-scroller-viewport"]',
      );
      const row = document.querySelector(`[data-message-id="${id}"]`);
      const above = document.querySelector(before);
      if (!viewport || !row || !above) throw new Error(`No ${id} or ${before}`);
      const top = viewport.getBoundingClientRect().top;
      return {
        offset: Math.round(row.getBoundingClientRect().top - top),
        aboveBottom: Math.round(above.getBoundingClientRect().bottom - top),
      };
    },
    [id, before] as const,
  );
}

describe.skipIf(!asked)(
  "un message envoyé monte en haut de la zone visible",
  () => {
    for (const [name, width, height] of [
      ["sur bureau", 1440, 900],
      ["sur un téléphone", 390, 844],
    ] as const) {
      test(`${name} : après un collage long, le titre de la réponse reste visible et la demande entière se déplie au clavier`, async () => {
        const page = await open(width, height);
        try {
          const demande =
            "Prépare le bulletin de la semaine.\n" +
            "Le guichet des Aulnes ouvre le mardi matin.\n".repeat(38) +
            "Dernière source.";
          await page.evaluate((texte) => window.envoyer(texte), demande);
          await where(page, "u1", '[data-testid="intro"]');
          const details =
            "Le guichet des Aulnes ouvre le mardi matin.\n\n".repeat(24);
          await page.evaluate(
            (texte) => window.repondre(texte, false),
            `## Partial report\n\n${details}Fin du bulletin.`,
          );
          const titre = page.getByRole("heading", { name: "Partial report" });
          await page.getByText("Fin du bulletin.").waitFor({ timeout: 8000 });
          const final = await where(page, "u1", '[data-testid="intro"]');
          expect(final.offset).toBeGreaterThanOrEqual(0);
          expect(final.offset).toBeLessThanOrEqual(MARGE);
          const position = await titre.boundingBox();
          if (!position) throw new Error("Titre absent");
          expect(position.y).toBeGreaterThanOrEqual(0);
          expect(position.y + position.height).toBeLessThan(height);
          const bouton = page.getByRole("button", {
            name: "Show full message",
          });
          expect(await bouton.getAttribute("aria-expanded")).toBe("false");
          const texte = page.locator(
            ".conversation-person-message .whitespace-pre-wrap",
          );
          const apercu = await texte.evaluate((el) => el.clientHeight);
          await bouton.press("Enter");
          const reduire = page.getByRole("button", {
            name: "Collapse message",
          });
          expect(await reduire.getAttribute("aria-expanded")).toBe("true");
          expect(
            await texte.evaluate((el) => el.getBoundingClientRect().height),
          ).toBeGreaterThan(apercu);
          expect(await texte.innerText()).toBe(demande);
          await page.keyboard.press("Space");
          await bouton.waitFor({ timeout: 3000 });
          expect(await texte.evaluate((el) => el.clientHeight)).toBe(apercu);

          // Lire la fin est un choix. Le deuxième envoi garde à nouveau le début.
          await page.getByRole("button", { name: "Scroll to end" }).click();
          await where(page, "u1", '[data-testid="intro"]');
          const fin = await page.getByText("Fin du bulletin.").boundingBox();
          if (!fin) throw new Error("Fin absente");
          expect(fin.y + fin.height).toBeLessThanOrEqual(height);
          await page.evaluate((texte) => window.envoyer(texte), demande);
          await where(page, "u3", '[data-message-id="a2"]');
          await page.evaluate(
            (texte) => window.repondre(texte, false),
            `## Deuxième aperçu, partiel\n\n${details}Fin de semaine.`,
          );
          await page.getByText("Fin de semaine.").waitFor({ timeout: 8000 });
          const second = await where(page, "u3", '[data-message-id="a2"]');
          expect(second.offset).toBe(final.offset);
          expect(second.aboveBottom).toBeLessThanOrEqual(0);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`${name} : la réponse s'écrit dessous, et rien du tour d'avant ne dépasse`, async () => {
        const page = await open(width, height);
        try {
          await page.evaluate(() =>
            window.envoyer("Draft a note on the grant request"),
          );
          const sent = await where(page, "u1", '[data-testid="intro"]');
          expect(
            await page
              .getByRole("button", { name: "Show full message" })
              .count(),
          ).toBe(0);
          expect(sent.offset).toBeGreaterThanOrEqual(0);
          expect(sent.offset).toBeLessThanOrEqual(MARGE);
          // La carte de présentation est passée au-dessus, entière : pas un bout coupé.
          expect(sent.aboveBottom).toBeLessThanOrEqual(0);

          // La réponse s'écrit dessous, le message ne bouge pas.
          await page.evaluate(() =>
            window.repondre("## Grant note\n\nThree points to keep:", true),
          );
          expect(
            (await where(page, "u1", '[data-testid="intro"]')).offset,
          ).toBe(sent.offset);
          await page.evaluate(() =>
            window.repondre(
              "## Grant note\n\nThree points to keep:\n\n1. The object\n2. The amount\n3. What is missing",
              false,
            ),
          );
          expect(
            (await where(page, "u1", '[data-testid="intro"]')).offset,
          ).toBe(sent.offset);

          // Le tour suivant : même place, et la fin de la réponse d'avant ne dépasse pas non plus.
          await page.evaluate(() => window.envoyer("And the reminder letter?"));
          const next = await where(page, "u3", '[data-message-id="a2"]');
          expect(next.offset).toBe(sent.offset);
          expect(next.aboveBottom).toBeLessThanOrEqual(0);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);
