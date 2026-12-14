// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Locator } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { ComputerUnavailable } from "@/components/computer/computer-unavailable";
import { Button } from "@/components/ui/button";
import { stylesheet } from "./compile-app-styles";

const navigateur = process.env.OPENBOT_APP_BROWSER === "1";

function aspect(bouton: Locator) {
  return bouton.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((a) => a.finished));
    const style = getComputedStyle(element);
    return {
      fond: style.backgroundColor,
      ombre: style.boxShadow,
      opacite: Number(style.opacity),
    };
  });
}

describe.skipIf(!navigateur)(
  "le poste indisponible au clavier et au survol",
  () => {
    let browser: Browser;
    let html: string;
    beforeAll(async () => {
      const { chromium } = await import("playwright-core");
      browser = await chromium.launch({ channel: "chromium" });
      html = renderToStaticMarkup(
        <>
          <ComputerUnavailable />
          <Button variant="ghost">Témoin</Button>
        </>,
      );
    });
    afterAll(async () => {
      await browser?.close();
    });

    for (const sombre of [false, true]) {
      test(sombre ? "en mode sombre" : "en mode clair", async () => {
        const page = await browser.newPage({ reducedMotion: "reduce" });
        try {
          await page.setContent(
            `<!doctype html><html class="${sombre ? "dark" : ""}"><body>${html}</body></html>`,
          );
          const classes = await page
            .locator("[class]")
            .evaluateAll((elements) =>
              elements.flatMap((element) => [...element.classList]),
            );
          await page.addStyleTag({ content: await stylesheet(classes) });
          const refus = page.getByRole("button", { disabled: true });
          const temoin = page.getByRole("button", { name: "Témoin" });
          await page.mouse.move(400, 300);
          const repos = await aspect(refus);
          expect(repos.opacite).toBe(0.5);

          const temoinAuRepos = await aspect(temoin);
          await temoin.hover();
          expect((await aspect(temoin)).fond).not.toBe(temoinAuRepos.fond);
          const rect = await refus.boundingBox();
          if (!rect) throw new Error("Le bouton du poste est invisible.");
          await page.mouse.move(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          );
          expect(await aspect(refus)).toEqual(repos);

          await page.keyboard.press("Tab");
          expect(await refus.evaluate((e) => e.matches(":focus-visible"))).toBe(
            true,
          );
          const focus = await aspect(refus);
          expect(focus.opacite).toBe(1);
          expect(focus.ombre).not.toBe(repos.ombre);
          expect(
            await refus
              .locator("svg")
              .evaluate((e) => getComputedStyle(e).opacity),
          ).toBe("0.5");
        } finally {
          await page.close();
        }
      });
    }
  },
);
