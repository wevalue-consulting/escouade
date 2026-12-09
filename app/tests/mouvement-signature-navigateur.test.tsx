// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";

/**
 * Escouade (#536) : le mouvement « Signature », dans un vrai Chromium. Un passage d'écran est un
 * fondu croisé court de la page, la barre latérale ne bouge pas ; les lignes d'une liste et la
 * réponse entrent calmement ; le message envoyé et les actions d'une réponse qui se termine arrivent
 * au ressort. Sous `prefers-reduced-motion: reduce`, rien ne bouge. Et rien de tout cela ne déplace
 * la mise en page : le CLS reste nul.
 *
 * Le cadre est le vrai (barre latérale, `SidebarInset`, routeur avec l'option de l'application),
 * emballé depuis `mouvement-signature.fixture.tsx` ; la feuille de style est `styles.css`, construite
 * par Tailwind pour les classes des trois écrans, comme dans `transcript-envoi-haut.test.tsx`.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/mouvement-signature-navigateur.test.tsx
 *
 * En local, sans le Chromium de Playwright : `OPENBOT_APP_BROWSER_CHANNEL=chrome` prend Google Chrome.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "mouvement-signature.fixture.tsx")],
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

declare global {
  interface Window {
    /** Les types de chaque transition de vue ouverte, dans l'ordre. */
    passages: (string[] | null)[];
    /** Les décalages de mise en page qui comptent dans le CLS, et ce qu'ils ont déplacé. */
    decalages: { value: number; sources: string[] }[];
    /** Ce qui a bougé, relevé à chaque image depuis la dernière remise à zéro. */
    vus: Map<string, Moving>;
    moving: () => Moving[];
  }
}

/**
 * Avant le script de la page : relève les transitions de vue, les décalages de mise en page, et, à
 * chaque image, ce qui bouge. Relevé à chaque image, un mouvement ne se rate pas parce qu'il part une
 * image après le geste ; et « rien ne bouge » se vérifie sur toute la durée, pas sur un instant.
 */
function observe() {
  window.passages = [];
  window.decalages = [];
  window.vus = new Map();
  const tick = () => {
    for (const seen of window.moving?.() ?? [])
      window.vus.set(JSON.stringify(seen), seen);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const start = Document.prototype.startViewTransition;
  if (typeof start === "function")
    Document.prototype.startViewTransition = function (
      this: Document,
      ...given: Parameters<Document["startViewTransition"]>
    ) {
      const [options] = given;
      window.passages.push(
        typeof options === "object" && options !== null
          ? [...(options.types ?? [])]
          : null,
      );
      return start.apply(this, given);
    } as Document["startViewTransition"];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & {
      value: number;
      hadRecentInput: boolean;
      sources: { node: Node | null }[];
    })[])
      if (!entry.hadRecentInput)
        window.decalages.push({
          value: entry.value,
          sources: entry.sources.map((source) =>
            source.node instanceof Element
              ? `${source.node.tagName} ${source.node.getAttribute("data-slot") ?? source.node.className}`
              : String(source.node?.nodeName),
          ),
        });
  }).observe({ type: "layout-shift", buffered: true });
}

type Moving = {
  kind: string;
  /** Le `data-slot` de l'élément qui bouge, ou rien. */
  slot: string | null;
  /** Le `data-step` d'une étape de l'accueil, ou rien. */
  step: string | null;
  classes: string;
  pseudo: string | null;
  duration: number;
  delay: number;
  easing: string;
  properties: string[];
};

/**
 * Ce qui bouge en ce moment dans la page, transitions de vue comprises. Une couleur qui change au
 * survol ne déplace rien, et une animation liée au défilement suit le doigt de la personne : ni
 * l'une ni l'autre n'est un mouvement de l'interface.
 */
function moving(): Moving[] {
  return document
    .getAnimations()
    .filter((animation) => animation.timeline === document.timeline)
    .map((animation) => {
      const effect = animation.effect as KeyframeEffect;
      const timing = effect.getComputedTiming();
      const target = effect.target as HTMLElement | null;
      const frames = effect.getKeyframes();
      return {
        kind: animation.constructor.name,
        slot: target?.getAttribute("data-slot") ?? null,
        step: target?.getAttribute("data-step") ?? null,
        classes: target?.className.toString() ?? "",
        pseudo: effect.pseudoElement,
        duration: Number(timing.duration),
        delay: timing.delay ?? 0,
        // Une animation CSS porte sa courbe sur ses images clés ; une transition, ou une animation
        // de `motion`, sur l'effet.
        easing:
          animation instanceof CSSAnimation
            ? (frames[0]?.easing ?? "")
            : (timing.easing ?? ""),
        properties:
          animation instanceof CSSTransition
            ? [animation.transitionProperty]
            : [
                ...new Set(
                  frames.flatMap((frame) =>
                    Object.keys(frame).filter(
                      (key) =>
                        ![
                          "offset",
                          "computedOffset",
                          "easing",
                          "composite",
                        ].includes(key),
                    ),
                  ),
                ),
              ],
      };
    })
    .filter(
      (animation) =>
        animation.pseudo !== null ||
        !animation.properties.every((property) => /colou?r/i.test(property)),
    );
}

let browser: Browser;
let script: string;
let css = "";

async function load(path: string, reduce: boolean): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await page.emulateMedia({
    reducedMotion: reduce ? "reduce" : "no-preference",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript({
    content: `window.moving = ${moving};\n(${observe})();`,
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/signature.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/signature.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({
    channel: process.env.OPENBOT_APP_BROWSER_CHANNEL ?? "chromium",
  });
  // Les classes des trois écrans et de l'accueil, pour les styler tous.
  const seen = new Set<string>();
  for (const [path, ready] of [
    ["/", "Bots 12"],
    ["/conversation", "Signups rose"],
    ["/accueil", "Welcome to the team"],
  ]) {
    const page = await load(path, true);
    await page.getByText(ready).first().waitFor({ timeout: 8000 });
    for (const name of await page.evaluate(() => [
      ...new Set(
        [...document.querySelectorAll("[class]")].flatMap((element) => [
          ...element.classList,
        ]),
      ),
    ]))
      seen.add(name);
    await page.close();
  }
  css = await stylesheet([...seen]);
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

/** Ce qui a bougé pendant le geste et le temps qu'il se pose (le ressort dure 460 ms). */
async function during(
  page: Page,
  act: () => Promise<unknown>,
): Promise<Moving[]> {
  await page.evaluate(() => window.vus.clear());
  await act();
  await page.waitForTimeout(700);
  return page.evaluate(() => [...window.vus.values()]);
}

const CALM = "cubic-bezier(0.23, 1, 0.32, 1)";
/** Un test charge sa page, puis laisse se poser chaque geste. */
const LONG = 20_000;

describe.skipIf(!asked)("le mouvement « Signature » dans Chromium", () => {
  test(
    "un passage d'écran : un fondu croisé de la page en 170 ms, la barre latérale immobile",
    async () => {
      const page = await load("/", false);
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const seen = await during(page, () =>
        page.getByRole("link", { name: "Settings", exact: true }).click(),
      );
      expect(await page.evaluate(() => window.passages)).toEqual([["passage"]]);
      const passage = seen.filter((animation) => animation.pseudo !== null);
      // Seule la page passe : ni la racine (donc la barre latérale), ni un groupe qui glisse.
      expect(
        [...new Set(passage.map((animation) => animation.pseudo))].sort(),
      ).toEqual([
        "::view-transition-new(passage)",
        "::view-transition-old(passage)",
      ]);
      for (const animation of passage) {
        expect(animation.duration).toBe(170);
        expect(animation.easing).toBe(CALM);
      }
      // Les lignes du nouvel écran entrent aussi, sous le fondu.
      expect(
        seen.some((animation) => animation.classes.includes("signature-enter")),
      ).toBe(true);
      await page.getByText("Settings 12").waitFor();
      expect(await page.evaluate(() => window.decalages)).toEqual([]);
      await page.close();
    },
    LONG,
  );

  test(
    "pendant le passage, le clavier agit",
    async () => {
      const page = await load("/", false);
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      // Le passage ralenti vingt fois, pour agir à coup sûr pendant qu'il joue.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.05 });
      const playing = () =>
        page.evaluate(() =>
          document
            .getAnimations()
            .some((animation) =>
              (animation.effect as KeyframeEffect).pseudoElement?.startsWith(
                "::view-transition",
              ),
            ),
        );
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await page.waitForFunction(
        () =>
          document
            .getAnimations()
            .some((animation) =>
              (animation.effect as KeyframeEffect).pseudoElement?.startsWith(
                "::view-transition",
              ),
            ),
        undefined,
        { polling: "raf", timeout: 2000 },
      );
      // Du lien « Settings », encore choisi, au lien d'avant, puis Entrée.
      await page.keyboard.press("Shift+Tab");
      expect(await playing()).toBe(true);
      await page.keyboard.press("Enter");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await page.getByText("Signups rose").waitFor({ timeout: 4000 });
      expect(new URL(page.url()).pathname).toBe("/conversation");
      await page.close();
    },
    LONG,
  );

  test(
    "un paramètre de l'adresse ou des données relues ne font pas de passage",
    async () => {
      const page = await load("/reglages", false);
      await page.getByText("Settings 12").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const seen = await during(page, async () => {
        await page.evaluate(() => window.parametre("a"));
        await page.evaluate(() => window.relire());
      });
      expect(await page.evaluate(() => window.passages)).toEqual([]);
      expect(seen).toEqual([]);
      await page.close();
    },
    LONG,
  );

  test(
    "les lignes d'une liste entrent calmement, l'une après l'autre",
    async () => {
      const page = await load("/", false);
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const rows = (await page.evaluate(() => [...window.vus.values()])).filter(
        (animation) => animation.classes.includes("signature-enter"),
      );
      expect(new Set(rows.map((row) => row.properties[0]))).toEqual(
        new Set(["opacity", "translate"]),
      );
      for (const row of rows) {
        expect(row.duration).toBe(170);
        expect(row.easing).toBe(CALM);
      }
      const delays = [...new Set(rows.map((row) => row.delay))].sort(
        (a, b) => a - b,
      );
      expect(delays).toEqual(Array.from({ length: 12 }, (_, at) => at * 40));
      await page.close();
    },
    LONG,
  );

  test(
    "le message envoyé monte au ressort, la réponse entre calmement, ses actions arrivent au ressort",
    async () => {
      const page = await load("/conversation", false);
      await page.getByText("Signups rose").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      // L'historique, là à l'ouverture, n'est pas entré.
      expect(
        (await page.evaluate(() => [...window.vus.values()])).filter(
          (animation) => animation.slot === "message-arriving",
        ),
      ).toEqual([]);

      const sent = await during(page, () =>
        page.getByRole("button", { name: "Send", exact: true }).click(),
      );
      expect(
        sent
          .filter((animation) => animation.slot === "message-arriving")
          .map((animation) => [
            animation.classes.includes("signature-spring"),
            animation.properties[0],
            animation.duration,
            animation.easing.startsWith("linear("),
          ])
          .sort(),
      ).toEqual([
        [true, "opacity", 170, false],
        [true, "translate", 460, true],
      ]);

      const reply = await during(page, () =>
        page.evaluate(() => window.repondre("A first line", true)),
      );
      expect(
        reply
          .filter((animation) => animation.slot === "message-arriving")
          .map((animation) => [
            animation.classes.includes("signature-enter"),
            animation.properties[0],
            animation.duration,
            animation.easing,
          ])
          .sort(),
      ).toEqual([
        [true, "opacity", 170, CALM],
        [true, "translate", 170, CALM],
      ]);

      const finished = await during(page, () =>
        page.evaluate(() =>
          window.repondre("A first line, and a second.", false),
        ),
      );
      expect(
        finished
          .filter((animation) => animation.slot === "answer-actions")
          .map((animation) => [animation.properties[0], animation.duration])
          .sort(),
      ).toEqual([
        ["opacity", 170],
        ["translate", 460],
      ]);
      expect(await page.evaluate(() => window.decalages)).toEqual([]);
      await page.close();
    },
    LONG,
  );

  test(
    "une étape de l'accueil : la suivante entre calmement, celle d'avant s'efface plus vite",
    async () => {
      const page = await load("/accueil", false);
      await page
        .getByRole("heading", { name: "Welcome to the team" })
        .waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const seen = await during(page, () =>
        page.getByRole("button", { name: "Continue", exact: true }).click(),
      );
      const leaving = seen.filter((animation) => animation.step === "un");
      const entering = seen.filter((animation) => animation.step === "deux");
      expect(leaving.length).toBeGreaterThan(0);
      for (const animation of leaving) {
        expect(animation.properties).toEqual(["opacity"]);
        expect(animation.duration).toBe(100);
      }
      expect(entering.length).toBeGreaterThan(0);
      for (const animation of entering) {
        expect(animation.duration).toBe(170);
        expect(animation.easing).toBe(CALM);
      }
      await page.close();
    },
    LONG,
  );

  describe("sous `prefers-reduced-motion: reduce`, rien ne bouge", () => {
    test(
      "ni le passage, ni les lignes d'une liste",
      async () => {
        const page = await load("/", true);
        await page.getByText("Bots 12").waitFor({ timeout: 8000 });
        await page.waitForTimeout(700);
        expect(await page.evaluate(() => [...window.vus.values()])).toEqual([]);
        const seen = await during(page, () =>
          page.getByRole("link", { name: "Settings", exact: true }).click(),
        );
        await page.getByText("Settings 12").waitFor();
        expect(await page.evaluate(() => window.passages)).toEqual([]);
        expect(seen).toEqual([]);
        await page.close();
      },
      LONG,
    );

    test(
      "ni le message envoyé, ni la réponse, ni ses actions",
      async () => {
        const page = await load("/conversation", true);
        await page.getByText("Signups rose").waitFor({ timeout: 8000 });
        await page.waitForTimeout(700);
        // À l'ouverture, le bloc de code de l'historique dessine d'abord une réserve plus haute que
        // lui, une image durant : un décalage d'avant ce lot, que le fondu de l'historique cachait.
        // Seuls comptent ici ceux des gestes.
        await page.evaluate(() => {
          window.decalages = [];
        });
        const seen = [
          ...(await during(page, () =>
            page.getByRole("button", { name: "Send", exact: true }).click(),
          )),
          ...(await during(page, () =>
            page.evaluate(() => window.repondre("A first line", true)),
          )),
          ...(await during(page, () =>
            page.evaluate(() =>
              window.repondre("A first line, and a second.", false),
            ),
          )),
        ];
        expect(seen).toEqual([]);
        expect(await page.evaluate(() => window.decalages)).toEqual([]);
        await page.close();
      },
      LONG,
    );

    test(
      "ni les étapes de l'accueil",
      async () => {
        const page = await load("/accueil", true);
        await page
          .getByRole("heading", { name: "Welcome to the team" })
          .waitFor({ timeout: 8000 });
        await page.waitForTimeout(700);
        const seen = await during(page, () =>
          page.getByRole("button", { name: "Continue", exact: true }).click(),
        );
        await page
          .getByRole("heading", { name: "What should we call you?" })
          .waitFor();
        expect(seen).toEqual([]);
        await page.close();
      },
      LONG,
    );
  });
});
