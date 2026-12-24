// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#1917) : après la réponse à une carte de validation, au clavier seul et dans un vrai Chromium,
 * le focus reste dans le fil, à la ligne qui portait la carte. Tab continue de là, et les chiffres
 * choisissent dans la carte suivante. Les autres règles : `focus-apres-reponse.test.tsx`.
 *
 * Dans le job « navigateur réel (app) » de la CI, et ici :
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/focus-apres-reponse-navigateur.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const ORIGIN = "http://escouade.test";
const CARTE = "Waiting for your approval";

const demande = (id: string, toolRef: string, createdAt: string) => ({
  id,
  status: "pending",
  createdAt,
  action: {
    actorId: "moi",
    botId: "general",
    toolRef,
    effect: "write",
    scope: toolRef.split("/")[0],
    threadId: "fil",
    runId: "tour",
    toolCallId: id,
    args: {},
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason: "Sending something to other people asks you first.",
    },
  },
});

let browser: Browser;
let script: string;
beforeAll(async () => {
  if (!asked) return;
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "focus-apres-reponse.fixture.tsx")],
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
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

async function ouvrir(reduce: boolean) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    reducedMotion: reduce ? "reduce" : "no-preference",
  });
  page.on("pageerror", (error) => console.error(error));
  const attendent = [
    demande(
      "premiere",
      "arcade-GoogleCalendar/CreateEvent",
      "2026-12-24T10:00:00Z",
    ),
    demande("seconde", "arcade-Slack/PostMessage", "2026-12-24T10:01:00Z"),
  ];
  const reponses: string[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fil.js"></script></body></html>',
      });
    if (path === "/fil.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/api/approvals")
      return route.fulfill({
        json: {
          enabled: true,
          rules: [],
          teamRules: [],
          questions: [],
          requests: attendent,
        },
      });
    const decidee = /^\/api\/approvals\/(\w+)\/decision$/.exec(path)?.[1];
    if (decidee) {
      reponses.push(`${decidee} ${route.request().postDataJSON().decision}`);
      attendent.splice(
        attendent.findIndex(({ id }) => id === decidee),
        1,
      );
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ status: 404, json: { error: "not served" } });
  });
  await page.goto(`${ORIGIN}/`);
  const cartes = page.getByRole("region", { name: CARTE });
  await cartes.nth(1).waitFor({ timeout: 8000 });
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
  return { page, cartes, reponses };
}

/** Où est le focus : la ligne du fil dont c'est l'élément, ou un élément de la page. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const actif = document.activeElement;
    if (!actif || actif === document.body) return "la page";
    if (actif.matches('[data-slot="message-scroller-item"]'))
      return `ligne ${actif.getAttribute("data-message-id")}`;
    return actif.getAttribute("aria-label") ?? actif.textContent?.trim();
  });

describe.skipIf(!asked)("après la réponse à une carte (#1917)", () => {
  for (const [touche, decision] of [
    ["1", "allow_once"],
    ["2", "deny"],
  ] as const)
    for (const reduce of [false, true])
      test(`${decision}${reduce ? ", mouvement réduit" : ""} : le focus reste à la ligne de la carte, Tab continue de là, puis un chiffre choisit dans la suivante`, async () => {
        const { page, cartes, reponses } = await ouvrir(reduce);
        try {
          // Au clavier seul, jusqu'aux choix de la première carte.
          const choix = cartes.first().getByRole("radio").first();
          for (let fois = 0; fois < 20; fois += 1) {
            await page.keyboard.press("Tab");
            if (
              await choix.evaluate(
                (element) => element === document.activeElement,
              )
            )
              break;
          }
          await page.keyboard.press(touche);
          await page.keyboard.press("Enter");
          await page.waitForFunction(
            (nom) =>
              document.querySelectorAll(`section[aria-label="${nom}"]`)
                .length === 1,
            CARTE,
            { timeout: 5000 },
          );
          await page.waitForTimeout(400);
          expect(reponses).toEqual([`premiere ${decision}`]);
          const ligne = await focus(page);
          expect(ligne).toStartWith("ligne ");
          expect(
            await page.evaluate(() => {
              const texte = document.activeElement?.textContent ?? "";
              return [texte.includes("Create event"), texte.includes("agenda")];
            }),
          ).toEqual([true, false]);

          // Un chiffre choisit dans la carte suivante, et Entrée l'envoie.
          await page.keyboard.press("2");
          expect(await focus(page)).toBe("Deny");
          await page.keyboard.press("Enter");
          await cartes.first().waitFor({ state: "detached", timeout: 5000 });
          expect(reponses).toEqual([`premiere ${decision}`, "seconde deny"]);
          expect(await focus(page)).toStartWith("ligne ");
          expect(await focus(page)).not.toBe(ligne);
        } finally {
          await page.close();
        }
      }, 30_000);

  test("Tab, après la réponse, mène à ce qui suit la carte, pas au début du fil", async () => {
    const { page, cartes } = await ouvrir(true);
    try {
      await cartes.first().getByRole("radio", { name: "Deny" }).focus();
      await page.keyboard.press("2");
      await page.keyboard.press("Enter");
      await cartes.nth(1).waitFor({ state: "detached", timeout: 5000 });
      const vus: (string | undefined)[] = [];
      for (let fois = 0; fois < 6 && !vus.includes("agenda"); fois += 1) {
        await page.keyboard.press("Tab");
        vus.push(await focus(page));
      }
      expect(vus).toContain("agenda");
      expect(vus).not.toContain("older page");
      // La ligne n'est focalisable que le temps d'avoir le focus.
      expect(
        await page
          .locator('[data-slot="message-scroller-item"][tabindex]')
          .count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);
});
