// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { join } from "node:path";

// OPENBOT_APP_BROWSER=1 bun test app/tests/questionnaire-navigateur.test.ts
test.skipIf(process.env.OPENBOT_APP_BROWSER !== "1")(
  "#1125 : la liste ferme une question pendant la saisie dans le groupe",
  async () => {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, "questionnaire.fixture.tsx")],
      target: "browser",
      minify: true,
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
    });
    if (!build.success) throw new AggregateError(build.logs);
    const script = await build.outputs[0]?.text();
    if (!script) throw new Error("Script de vérification introuvable");
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({
      channel: process.env.OPENBOT_APP_BROWSER_CHANNEL ?? "chromium",
      args: [
        "--host-resolver-rules=MAP * ~NOTFOUND",
        "--no-proxy-server",
        "--disable-background-networking",
      ],
    });
    const release = Promise.withResolvers<void>();
    try {
      const context = await browser.newContext();
      context.setDefaultTimeout(10000);
      context.setDefaultNavigationTimeout(45000);
      const writes: unknown[] = [];
      const bots = [{ id: "bot", name: "Camille" }];
      const questions = ["Ville", "Prénom"].map((header, i) => ({
        id: `q${i}`,
        botId: "bot",
        channelId: "g",
        threadId: "fil",
        question: `${header} ?`,
        createdAt: "2026-10-09T10:00:00Z",
        parts: [
          {
            header: "Pays",
            question: "Lequel ?",
            options: ["France", "Italie"],
          },
          { header, question: "À préciser" },
        ],
      }));
      await context.route("**/*", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === "/groupe" || path === "/liste")
          return route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><meta charset="utf-8"><script type="module" src="/test.js"></script>',
          });
        if (path === "/test.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: script,
          });
        if (path === "/api/me")
          return route.fulfill({ json: { user: { id: "u" } } });
        if (path === "/api/agents")
          return route.fulfill({ json: { agents: bots } });
        if (path === "/api/groups/g" && request.method() === "GET")
          return route.fulfill({ json: { bots, messages: [], people: [] } });
        if (path === "/api/approvals")
          return route.fulfill({
            json: { requests: [], questions: questions.slice(0, 1) },
          });
        if (request.method() === "POST") {
          writes.push([path, request.postDataJSON()]);
          if (path.endsWith("q1/respond")) await release.promise;
          questions.shift();
        }
        return route.fulfill({ json: {} });
      });
      const group = await context.newPage();
      const list = await context.newPage();
      await Promise.all([
        group.goto("https://escouade.test/groupe"),
        list.goto("https://escouade.test/liste"),
      ]);
      const france = group.getByRole("radio", { name: /France/ });
      await france.focus();
      await group.keyboard.press("1");
      await group.keyboard.press("Enter");
      const city = group.getByRole("textbox", { name: /Ville/ });
      await city.fill("Paris");
      const free = group.getByRole("textbox", { name: "Message" });
      await free.focus();
      await group.keyboard.insertText("Paris");
      // PromptArea regroupe les frappes rapprochées dans une seule annulation.
      await Bun.sleep(600);
      await group.keyboard.insertText(" 75000");
      const undo = "Meta+z";
      const redo = "Meta+Shift+z";
      await free.press(undo);
      expect(await free.textContent()).toBe("Paris");
      await free.press(redo);
      expect(await free.textContent()).toBe("Paris 75000");
      await list.getByRole("textbox").fill("Lyon");
      await list.getByRole("button", { name: "Envoyer la réponse" }).click();
      await list.getByText(/Prénom/).waitFor();
      expect(await list.getByRole("textbox").inputValue()).toBe("");
      // Actualisation extérieure, sans détourner le focus de Message.
      await group.getByText("Relire").dispatchEvent("click");
      await group.getByText("Prénom ?").waitFor();
      expect(await france.isChecked()).toBe(false);
      expect(await free.textContent()).toBe("");
      expect(await free.evaluate((el) => el === document.activeElement)).toBe(
        true,
      );
      await group.getByText(/Voir le texte mis de côté/).click();
      await group.getByText("Paris 75000").waitFor();
      await group
        .getByRole("button", { name: "Effacer le texte mis de côté" })
        .click();
      await free.focus();
      await free.press(undo);
      await free.press("Enter");
      expect(await free.textContent()).toBe("");
      await free.press(redo);
      expect(await free.textContent()).toBe("");
      await france.focus();
      await group.keyboard.press("2");
      await group.keyboard.press("Enter");
      const name = group.getByRole("textbox", { name: /Prénom/ });
      expect(await name.inputValue()).toBe("");
      await name.fill("Ada");
      await group
        .getByRole("button", { name: "Envoyer les réponses" })
        .dblclick();
      await name.press("Enter");
      await name.press("Control+Enter");
      release.resolve();
      await name.waitFor({ state: "detached" });
      expect(writes).toEqual([
        ["/api/approvals/questions/q0/respond", { response: "Lyon" }],
        [
          "/api/approvals/questions/q1/respond",
          { response: "Pays: Italie\nPrénom: Ada" },
        ],
      ]);
    } finally {
      release.resolve();
      await browser.close();
    }
  },
  90000,
);
