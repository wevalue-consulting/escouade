// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#823, suite de la PR 821) : le cadre de ce qui partira, dans la carte de la conversation,
 * parcouru au clavier dans Chromium. happy-dom ne fait pas de mise en page : ce qui dépend d'elle se
 * vérifie ici.
 * - L'anneau de focus du cadre qui défile se voit en entier. Dessiné au-dehors du cadre, son haut
 *   était coupé par le conteneur de la carte qui se replie (`overflow: hidden`, `DecisionCard`).
 * - Un cadre qui ne défile pas n'est pas un arrêt de tabulation ; celui qui défile en est un.
 * - Chaque cadre porte le nom de sa carte.
 * - Un clic n'a ni cadre ni bloc vide entre son titre et ses choix.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/cadre-validation-navigateur.test.tsx
 *
 * Avec OPENBOT_APP_SHOTS=<dossier>, il enregistre la carte du cadre qui défile, focus posé.
 */
const navigateur = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";

/** Vigilance renforcée (#810) : chaque commande et chaque clic demandent. */
const VIGILANCE = {
  behaviour: "ask",
  source: "default",
  closed: true,
  reason: "You asked to review changes before they happen.",
  reasonId: "review_changes",
};

/** A pending request as `GET /api/approvals` returns it. */
const request = (
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  scope: string,
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-15T10:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef,
    effect: "write",
    scope,
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `${id}-call`,
    actionDigest: `digest-${id}`,
    args,
    target: null,
    policy: VIGILANCE,
  },
});

/** Une commande dont la fin, après des retours à la ligne, tombe hors du cadre. */
const LONGUE = `echo debut-823\n${"echo ligne\n".repeat(60)}echo fin-823`;

/** Le début de la commande longue, tel que le nom de son cadre le reprend (60 caractères au plus). */
const COURT_LONGUE = `${LONGUE.replace(/\s+/g, " ").slice(0, 59).trimEnd()}…`;

const BOITE = {
  enabled: true,
  rules: [],
  teamRules: [],
  questions: [],
  requests: [
    request(
      "clic",
      "computer_click",
      { ref: "e3", snapshotId: 2 },
      "intranet.example.org",
    ),
    request(
      "courte",
      "computer_run_command",
      { command: "ls -la" },
      "workspace",
    ),
    // Deux commandes du même ordinateur ont le même titre : `workspace` (`approvalScopeOf`).
    request("longue", "computer_run_command", { command: LONGUE }, "workspace"),
  ],
};

describe.skipIf(!navigateur)(
  "le cadre de ce qui partira, au clavier, dans Chromium (#823)",
  () => {
    let browser: Browser;
    let page: Page;
    beforeAll(async () => {
      const build = await Bun.build({
        entrypoints: [join(import.meta.dir, "cadre-validation.fixture.tsx")],
        target: "browser",
        define: { "process.env.NODE_ENV": JSON.stringify("production") },
      });
      if (!build.success) throw new AggregateError(build.logs, "bundle failed");
      const script = await build.outputs[0]?.text();
      if (!script) throw new Error("Script de la carte introuvable");
      const { chromium } = await import("playwright-core");
      browser = await chromium.launch({
        channel: process.env.OPENBOT_APP_BROWSER_CHANNEL ?? "chromium",
      });
      page = await browser.newPage({
        viewport: { width: 900, height: 1400 },
        reducedMotion: "reduce",
      });
      page.on("pageerror", (error) => console.error(error));
      page.on("console", (message) => console.error(message.text()));
      await page.route(`${ORIGIN}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/")
          return route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/carte.js"></script></body></html>',
          });
        if (path === "/carte.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: script,
          });
        if (path === "/api/approvals") return route.fulfill({ json: BOITE });
        return route.fulfill({ status: 404, json: { error: "not served" } });
      });
      await page.goto(`${ORIGIN}/`);
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .nth(2)
        .waitFor();
      const classes = await page
        .locator("[class]")
        .evaluateAll((elements) =>
          elements.flatMap((element) => [...element.classList]),
        );
      await page.addStyleTag({ content: await stylesheet(classes) });
      // La feuille posée, le cadre se mesure de nouveau (`ResizeObserver`).
      await page
        .waitForFunction(
          () =>
            document.querySelectorAll(".cadre-suite").length === 2 &&
            document.querySelectorAll(".cadre-suite:not([tabindex])").length ===
              1,
          undefined,
          { timeout: 5_000 },
        )
        .catch(() => undefined);
    }, 60_000);
    afterAll(async () => {
      await browser?.close();
    });

    const cadres = () => page.locator(".cadre-suite");

    test("chaque cadre porte le nom de sa carte", async () => {
      expect(
        await cadres().evaluateAll((elements) =>
          elements.map((element) => element.getAttribute("aria-label")),
        ),
      ).toEqual([
        "What it would send: run a command on workspace (“ls -la”)",
        `What it would send: run a command on workspace (“${COURT_LONGUE}”)`,
      ]);
    });

    test("un clic n'a ni cadre ni bloc vide entre son titre et ses choix", async () => {
      const carte = page
        .getByRole("region", { name: "Waiting for your approval" })
        .first();
      expect(await carte.locator(".cadre-suite").count()).toBe(0);
      const ecart = await carte.evaluate((section) => {
        const titre = section
          .querySelector("figcaption")
          ?.getBoundingClientRect();
        const choix = section
          .querySelector("fieldset")
          ?.getBoundingClientRect();
        return titre && choix ? choix.top - titre.bottom : Number.NaN;
      });
      expect(ecart).toBe(0);
    });

    test("seul le cadre qui défile est un arrêt de tabulation", async () => {
      const mesures = await cadres().evaluateAll((elements) =>
        elements.map((element) => ({
          defile: element.scrollHeight > element.clientHeight,
          tabindex: element.getAttribute("tabindex"),
        })),
      );
      expect(mesures).toEqual([
        { defile: false, tabindex: null },
        { defile: true, tabindex: "0" },
      ]);
      // Au clavier, de bout en bout : la touche Tab n'arrive que sur le cadre qui défile.
      await page.evaluate(() =>
        (document.activeElement as HTMLElement)?.blur(),
      );
      const visites: string[] = [];
      for (let fois = 0; fois < 20; fois += 1) {
        await page.keyboard.press("Tab");
        const nom = await page.evaluate(() =>
          document.activeElement?.classList.contains("cadre-suite")
            ? (document.activeElement.getAttribute("aria-label") ?? "")
            : "",
        );
        if (nom) visites.push(nom);
      }
      expect([...new Set(visites)]).toEqual([
        `What it would send: run a command on workspace (“${COURT_LONGUE}”)`,
      ]);
    });

    test("l'anneau de focus du cadre qui défile se voit en entier", async () => {
      const cadre = cadres().nth(1);
      await page.evaluate(() =>
        (document.activeElement as HTMLElement)?.blur(),
      );
      for (let fois = 0; fois < 20; fois += 1) {
        await page.keyboard.press("Tab");
        if (
          await cadre.evaluate((element) => element === document.activeElement)
        )
          break;
      }
      expect(
        await cadre.evaluate((element) => element.matches(":focus-visible")),
      ).toBe(true);
      const coupe = await cadre.evaluate((element) => {
        const style = getComputedStyle(element);
        const largeur = Number.parseFloat(style.outlineWidth);
        const decalage = Number.parseFloat(style.outlineOffset);
        const dehors = largeur + decalage;
        const bord = element.getBoundingClientRect();
        const anneau = {
          top: bord.top - dehors,
          left: bord.left - dehors,
          right: bord.right + dehors,
          bottom: bord.bottom + dehors,
        };
        const cotes = new Set<string>();
        for (
          let parent = element.parentElement;
          parent;
          parent = parent.parentElement
        ) {
          const sien = getComputedStyle(parent);
          if (sien.overflowX === "visible" && sien.overflowY === "visible")
            continue;
          const boite = parent.getBoundingClientRect();
          const dedans = {
            top: boite.top + parent.clientTop,
            left: boite.left + parent.clientLeft,
            right: boite.left + parent.clientLeft + parent.clientWidth,
            bottom: boite.top + parent.clientTop + parent.clientHeight,
          };
          if (anneau.top < dedans.top) cotes.add("haut");
          if (anneau.left < dedans.left) cotes.add("gauche");
          if (anneau.right > dedans.right) cotes.add("droite");
          if (anneau.bottom > dedans.bottom) cotes.add("bas");
        }
        return { largeur, cotes: [...cotes] };
      });
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page
          .getByRole("region", { name: "Waiting for your approval" })
          .nth(2)
          .screenshot({ path: join(shots, "cadre-focus.png") });
      }
      expect(coupe.largeur).toBeGreaterThan(0);
      expect(coupe.cotes).toEqual([]);
    });
  },
);
