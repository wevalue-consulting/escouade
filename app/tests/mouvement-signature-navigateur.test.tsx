// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { RELEASE_MS } from "@/lib/screen-focus";

/**
 * Escouade (#536) : le mouvement « Signature », dans un vrai Chromium. Un passage d'écran est un
 * fondu croisé court de l'écran entier, qui ne cache ni un avis ni un menu, et que la souris coupe
 * pour qu'un clic atteigne son bouton ; les lignes d'une liste et la réponse entrent calmement, une
 * seule fois ; le message envoyé et les actions d'une réponse qui se termine arrivent au ressort.
 * Sous `prefers-reduced-motion: reduce`, rien ne bouge. Et rien de tout cela ne déplace la mise en
 * page : le CLS reste nul.
 *
 * Escouade (#832) : avec ou sans passage, le focus va au titre du nouvel écran, et l'arbre
 * d'accessibilité le donne pour un titre de niveau 1 à son nom, ce qu'annonce un lecteur d'écran ;
 * sans titre, au cadre de l'écran ; un filtre ou des données relues ne le déplacent pas. Le reste
 * des règles : `focus-changement-ecran.test.tsx`.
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
    passing: () => boolean;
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

async function load(
  path: string,
  reduce: boolean,
  width = 1280,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 800 },
  });
  await page.emulateMedia({
    reducedMotion: reduce ? "reduce" : "no-preference",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript({
    content: `window.moving = ${moving};\nwindow.passing = ${passing};\n(${observe})();`,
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
    if (path === "/") await overlays(page);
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

/** Un avis dans le coin de l'écran, et le menu « Filters » ouvert à droite de la barre, sur la page. */
async function overlays(page: Page) {
  await page.evaluate(() => window.avis("Saved"));
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByText("Shown rows").waitFor();
  await page.locator('[data-slot="toast"]').waitFor();
}

/** Le passage ralenti vingt fois (3,4 s), pour agir à coup sûr pendant qu'il joue. Rend l'allure normale. */
async function slowed(page: Page): Promise<() => Promise<unknown>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.05 });
  return () => cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
}

/** Un passage joue en ce moment : les pseudo-éléments de la transition de vue s'animent. */
function passing(): boolean {
  return document
    .getAnimations()
    .some((animation) =>
      (animation.effect as KeyframeEffect).pseudoElement?.startsWith(
        "::view-transition",
      ),
    );
}

const playing = (page: Page) => page.evaluate(() => window.passing());

/** L'élément qui a le focus : sa balise et son texte. */
const focused = (page: Page) =>
  page.evaluate(
    () =>
      `${document.activeElement?.tagName} ${document.activeElement?.textContent?.trim().slice(0, 40)}`,
  );

/**
 * Escouade (#832) : ce que l'arbre d'accessibilité du navigateur dit de l'élément qui a le focus,
 * celui qu'un lecteur d'écran annonce quand le focus y arrive : son rôle, son nom, son niveau.
 */
async function announced(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();
  return nodes
    .filter(
      (node) =>
        !node.ignored &&
        node.role?.value !== "RootWebArea" &&
        node.properties?.some(
          (property) =>
            property.name === "focused" && property.value.value === true,
        ),
    )
    .map((node) => ({
      role: node.role?.value,
      name: node.name?.value,
      level: node.properties?.find((property) => property.name === "level")
        ?.value.value,
    }));
}

/** Attend que le passage joue, ou qu'il ne joue plus. */
function until(page: Page, play: boolean, timeout: number) {
  return page.waitForFunction((wanted) => window.passing() === wanted, play, {
    polling: "raf",
    timeout,
  });
}

/**
 * La plus grande différence, sur un canal, entre deux captures de la même région. Le navigateur
 * décode les images : aucun décodeur PNG dans le dépôt.
 */
async function difference(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async ([first, second]) => {
      const pixels = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), (char) =>
          char.charCodeAt(0),
        );
        const image = await createImageBitmap(
          new Blob([bytes], { type: "image/png" }),
        );
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("no 2d context");
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };
      const [x, y] = [await pixels(first), await pixels(second)];
      if (x.length !== y.length) return 255;
      let most = 0;
      for (let at = 0; at < x.length; at++)
        most = Math.max(most, Math.abs(x[at] - y[at]));
      return most;
    },
    [a.toString("base64"), b.toString("base64")] as const,
  );
}

/** L'intérieur d'un élément, ses coins arrondis retirés : ce qui reste est le sien seul. */
async function inside(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} is not on screen`);
  return {
    x: box.x + 12,
    y: box.y + 12,
    width: box.width - 24,
    height: box.height - 24,
  };
}

const CALM = "cubic-bezier(0.23, 1, 0.32, 1)";
/** Un test charge sa page, puis laisse se poser chaque geste. */
const LONG = 20_000;

describe.skipIf(!asked)("le mouvement « Signature » dans Chromium", () => {
  test(
    "un brouillon reste sur la bonne page après annulation de Précédent et Suivant (#1098)",
    async () => {
      const page = await load("/", true);
      try {
        await page.getByText("Bots 12").first().waitFor();
        await page.evaluate(() => window.aller("/brouillon"));
        await page.evaluate(() => window.aller("/conversation"));
        await page.getByText("Signups rose").first().waitFor();
        await page.goBack();
        const field = page.getByRole("textbox", { name: "Draft" });
        await field.fill("Atlas");
        const dialogs: string[] = [];
        page.on("dialog", async (dialog) => {
          dialogs.push(dialog.type());
          await dialog.dismiss();
        });
        for (const delta of [-1, 1]) {
          // Le retour au brouillon doit être une vraie traversée de l'historique.
          await page.evaluate(
            (n) =>
              new Promise<void>((done) => {
                const restored = () => {
                  if (location.pathname !== "/brouillon") return;
                  window.removeEventListener("popstate", restored);
                  done();
                };
                window.addEventListener("popstate", restored);
                history.go(n);
              }),
            delta,
          );
          expect(new URL(page.url()).pathname).toBe("/brouillon");
          expect(await field.inputValue()).toBe("Atlas");
        }
        expect(dialogs).toEqual(["confirm", "confirm"]);
        await field.fill("");
        await page.goForward();
        await page.getByText("Signups rose").first().waitFor();
        expect(new URL(page.url()).pathname).toBe("/conversation");
        expect(dialogs).toHaveLength(2);
      } finally {
        await page.close();
      }
    },
    LONG,
  );

  test(
    "un passage d'écran : un fondu croisé de l'écran entier en 170 ms, sans groupe à part",
    async () => {
      const page = await load("/", false);
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const seen = await during(page, () =>
        page.getByRole("link", { name: "Settings", exact: true }).click(),
      );
      expect(await page.evaluate(() => window.passages)).toEqual([["passage"]]);
      const passage = seen.filter((animation) => animation.pseudo !== null);
      // L'écran entier passe en fondu ; aucun groupe ne glisse ni ne se pose au-dessus du reste.
      expect(
        [...new Set(passage.map((animation) => animation.pseudo))].sort(),
      ).toEqual(["::view-transition-new(root)", "::view-transition-old(root)"]);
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
    "pendant le passage, le clavier agit, déjà dans le nouvel écran",
    async () => {
      const page = await load("/", false);
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const normal = await slowed(page);
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await until(page, true, 2000);
      // Escouade (#832) : le focus est au titre du nouvel écran avant que le fondu ne joue. Tab mène
      // à son filtre, Entrée l'applique, pendant le passage.
      expect(await focused(page)).toBe("H1 Settings");
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe("BUTTON This week");
      expect(await playing(page)).toBe(true);
      await page.keyboard.press("Enter");
      await normal();
      await page.waitForFunction(() => location.search.includes("week"), {
        timeout: 4000,
      });
      expect(new URL(page.url()).pathname).toBe("/reglages");
      await page.close();
    },
    LONG,
  );

  test(
    "pendant le passage, la souris qui bouge le coupe : le clic atteint son bouton",
    async () => {
      const page = await load("/", false);
      const errors: Error[] = [];
      page.on("pageerror", (error) => errors.push(error));
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      await page.waitForTimeout(700);
      const normal = await slowed(page);
      await page
        .getByRole("link", { name: "Conversation", exact: true })
        .click();
      await until(page, true, 2000);
      // Le bouton de l'écran suivant est déjà là, sous l'image de l'ancien.
      const send = await page
        .getByRole("button", { name: "Send", exact: true })
        .boundingBox();
      if (!send) throw new Error("no Send button");
      expect(await playing(page)).toBe(true);
      await page.mouse.move(send.x + send.width / 2, send.y + send.height / 2, {
        steps: 4,
      });
      // Ralenti, le passage durerait encore plus de trois secondes : c'est la souris qui l'a coupé.
      await until(page, false, 1000);
      await page.mouse.down();
      await page.mouse.up();
      await page
        .getByText("And the reminder letter?")
        .waitFor({ timeout: 2000 });
      await normal();
      // Un passage coupé ne laisse pas de promesse rejetée sans réponse.
      expect(errors).toEqual([]);
      await page.close();
    },
    LONG,
  );

  test(
    "pendant le passage, un avis et un menu ouvert restent visibles et en place",
    async () => {
      const page = await load("/", false);
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      await overlays(page);
      await page.waitForTimeout(700);
      const toast = await inside(page, '[data-slot="toast"]');
      const menu = await inside(page, '[data-slot="popover-content"]');
      const before = [
        await page.screenshot({ clip: toast }),
        await page.screenshot({ clip: menu }),
      ];
      const normal = await slowed(page);
      // Par le routeur : un clic ailleurs fermerait le menu.
      await page.evaluate(() => {
        void window.aller("/reglages");
      });
      await until(page, true, 2000);
      await page.waitForTimeout(500);
      const meanwhile = [
        await page.screenshot({ clip: toast }),
        await page.screenshot({ clip: menu }),
      ];
      // Encore pendant le passage : l'ancien écran ne s'est pas encore tout à fait effacé.
      expect(await playing(page)).toBe(true);
      await normal();
      await page.getByText("Settings 12").waitFor();
      // Le fondu rend à l'identique un pixel qui ne change pas, à l'arrondi près.
      expect(await difference(page, before[0], meanwhile[0])).toBeLessThan(8);
      expect(await difference(page, before[1], meanwhile[1])).toBeLessThan(8);
      // Escouade (#832) : le menu ouvert garde le focus, et reste ouvert, passé le temps qu'il a pour
      // le rendre.
      await page.waitForTimeout(RELEASE_MS + 200);
      expect(
        await page.evaluate(
          () =>
            document.activeElement?.closest('[data-slot="popover-content"]') !==
            null,
        ),
      ).toBe(true);
      await page.getByText("Shown rows").waitFor({ timeout: 500 });
      await page.close();
    },
    LONG,
  );

  test(
    "une ligne déplacée ne rejoue pas son entrée",
    async () => {
      const page = await load("/", false);
      await page.getByText("Bots 12").waitFor({ timeout: 8000 });
      // Chaque ligne a fini d'entrer, et sa classe d'entrée s'en est allée.
      await page.waitForFunction(
        () => !document.querySelector(".signature-enter"),
        undefined,
        { timeout: 3000 },
      );
      const seen = await during(page, () =>
        page.evaluate(() => window.reordonner()),
      );
      // React a bien déplacé les lignes : la dernière est en tête.
      expect(
        await page
          .getByText(/^Bots \d+$/)
          .first()
          .textContent(),
      ).toBe("Bots 12");
      expect(seen).toEqual([]);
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
      "ni un délai : la dernière ligne d'une liste prend tout de suite un changement de style",
      async () => {
        const page = await load("/", true);
        await page.getByText("Bots 12").waitFor({ timeout: 8000 });
        await page.waitForTimeout(700);
        // Une couleur que la ligne hérite, comme au changement de thème.
        const after = await page.evaluate(async () => {
          const row = document
            .evaluate(
              "//*[text()='Bots 12']",
              document,
              null,
              XPathResult.FIRST_ORDERED_NODE_TYPE,
            )
            .singleNodeValue?.parentElement?.closest(".signature-enter");
          if (!(row instanceof HTMLElement)) throw new Error("no last row");
          (row.parentElement as HTMLElement).style.color = "rgb(255, 0, 0)";
          await new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          );
          return {
            color: getComputedStyle(row).color,
            // Rien qui attende : ni la ligne, ni une transition retardée. Les éléments qui ont leur
            // propre transition de couleur (`transition-colors`) la gardent, courte et sans délai.
            waiting: document
              .getAnimations()
              .filter(
                (animation) =>
                  animation instanceof CSSTransition &&
                  ((
                    animation.effect as KeyframeEffect
                  ).target?.classList.contains("signature-enter") ||
                    Number(animation.effect?.getTiming().delay) > 0),
              ).length,
          };
        });
        expect(after).toEqual({ color: "rgb(255, 0, 0)", waiting: 0 });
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

describe.skipIf(!asked)(
  "le focus d'un écran à l'autre (#832), dans Chromium",
  () => {
    for (const reduce of [false, true])
      test(
        `Entrée sur une ligne de la barre de gauche : le focus va au titre du nouvel écran, annoncé, et Tab mène à son contenu${reduce ? " (sans passage)" : ""}`,
        async () => {
          const page = await load("/", reduce);
          await page.getByText("Bots 12").waitFor({ timeout: 8000 });
          await page.waitForTimeout(700);
          await page
            .getByRole("link", { name: "Settings", exact: true })
            .focus();
          await page.keyboard.press("Enter");
          await page.getByText("Settings 12").waitFor();
          expect(await page.evaluate(() => window.passages)).toEqual(
            reduce ? [] : [["passage"]],
          );
          expect(await focused(page)).toBe("H1 Settings");
          // Ce qu'annonce un lecteur d'écran : un titre de niveau 1, « Settings ».
          expect(await announced(page)).toEqual([
            { role: "heading", name: "Settings", level: 1 },
          ]);
          // Ce n'est pas un contrôle : pas d'anneau.
          expect(
            await page.evaluate(
              () =>
                getComputedStyle(document.activeElement as Element)
                  .outlineStyle,
            ),
          ).toBe("none");
          // Tab suivant mène au contenu du nouvel écran, pas au lien suivant de la barre.
          await page.keyboard.press("Tab");
          expect(await focused(page)).toBe("BUTTON This week");
          await page.close();
        },
        LONG,
      );

    test(
      "un filtre ou des données relues ne déplacent pas le focus",
      async () => {
        const page = await load("/reglages", false);
        await page.getByText("Settings 12").waitFor({ timeout: 8000 });
        await page.getByRole("button", { name: "This week" }).focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => location.search.includes("week"));
        await page.waitForTimeout(300);
        expect(await focused(page)).toBe("BUTTON This week");
        await page.evaluate(() => window.relire());
        await page.waitForTimeout(300);
        expect(await focused(page)).toBe("BUTTON This week");
        await page.close();
      },
      LONG,
    );

    test(
      "au premier affichage, le focus reste où le navigateur l'a mis",
      async () => {
        const page = await load("/reglages", false);
        await page.getByText("Settings 12").waitFor({ timeout: 8000 });
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
          "BODY",
        );
        await page.close();
      },
      LONG,
    );

    test(
      "un écran sans titre : le focus va à son cadre, annoncé comme le contenu principal, sans anneau",
      async () => {
        const page = await load("/", false);
        await page.getByText("Bots 12").waitFor({ timeout: 8000 });
        await page.waitForTimeout(700);
        await page
          .getByRole("link", { name: "Conversation", exact: true })
          .focus();
        await page.keyboard.press("Enter");
        await page.getByText("Signups rose").waitFor();
        expect(
          await page.evaluate(() => [
            document.activeElement?.getAttribute("data-slot"),
            document.activeElement?.getAttribute("tabindex"),
            getComputedStyle(document.activeElement as Element).outlineStyle,
          ]),
        ).toEqual(["sidebar-inset", "-1", "none"]);
        expect((await announced(page)).map((node) => node.role)).toEqual([
          "main",
        ]);
        // Tab mène dans l'écran ; le cadre n'est plus focalisable.
        await page.keyboard.press("Tab");
        expect(
          await page.evaluate(() => {
            const main = document.querySelector("main");
            return [
              main?.contains(document.activeElement) &&
                document.activeElement !== main,
              main?.hasAttribute("tabindex"),
            ];
          }),
        ).toEqual([true, false]);
        await page.close();
      },
      LONG,
    );

    test(
      "dans une fenêtre étroite, la barre de gauche est une feuille : refermée, elle laisse le focus au titre du nouvel écran",
      async () => {
        // Sans passage : la feuille a encore le focus quand le nouvel écran est rendu, et le rend en
        // se refermant (avec le passage, elle l'a déjà rendu : le titre le reçoit tout de suite).
        const page = await load("/", true, 375);
        await page.getByText("Bots 12").waitFor({ timeout: 8000 });
        await page.getByRole("button", { name: "Show sidebar" }).click();
        const settings = page.getByRole("link", {
          name: "Settings",
          exact: true,
        });
        await settings.waitFor();
        await settings.focus();
        await page.keyboard.press("Enter");
        await page.getByText("Settings 12").waitFor();
        // La feuille se referme et rend le focus au bouton de l'écran d'avant, parti avec lui : le
        // titre le reçoit une fois la feuille refermée.
        await page.waitForFunction(
          () => document.activeElement?.tagName === "H1",
          undefined,
          { timeout: RELEASE_MS + 1000 },
        );
        expect(await focused(page)).toBe("H1 Settings");
        expect(
          await page.evaluate(() => document.querySelector('[role="dialog"]')),
        ).toBeNull();
        await page.close();
      },
      LONG,
    );

    test(
      "« Voir le profil », au menu d'une ligne de la barre de gauche : le focus va au titre du profil, annoncé, sans anneau (#976)",
      async () => {
        for (const reduce of [false, true]) {
          const page = await load("/", reduce);
          await page.getByText("Bots 12").waitFor({ timeout: 8000 });
          await page.waitForTimeout(700);
          await page.locator('a[href="/bots/nora/conversation"]').focus();
          await page.keyboard.press("Shift+F10");
          await page.getByRole("menuitem", { name: "View profile" }).waitFor();
          await page.keyboard.press("End");
          await page.keyboard.press("Enter");
          await page.waitForFunction(
            () => document.activeElement?.tagName === "H1",
            undefined,
            { timeout: RELEASE_MS + 1000 },
          );
          // Le menu est refermé pour de bon : rien ne reprend le focus au titre.
          await page.waitForTimeout(500);
          expect(await page.getByRole("menu").count()).toBe(0);
          expect(await focused(page)).toBe("H1 Nora's profile");
          expect(await announced(page)).toEqual([
            { role: "heading", name: "Nora's profile", level: 1 },
          ]);
          expect(
            await page.evaluate(
              () =>
                getComputedStyle(document.activeElement as Element)
                  .outlineStyle,
            ),
          ).toBe("none");
          await page.keyboard.press("Tab");
          expect(await focused(page)).toBe("BUTTON Write to Nora");
          expect(await page.locator("h1[tabindex]").count()).toBe(0);
          await page.close();
        }
      },
      LONG,
    );
  },
);
