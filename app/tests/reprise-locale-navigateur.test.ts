// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { join } from "node:path";

// OPENBOT_APP_BROWSER=1 bun test app/tests/reprise-locale-navigateur.test.ts
test.skipIf(process.env.OPENBOT_APP_BROWSER !== "1")(
  "#1127 : deux onglets reprennent une seule fois après le retour du réseau",
  async () => {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, "reprise-locale.fixture.tsx")],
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
    try {
      const context = await browser.newContext();
      context.setDefaultTimeout(10000);
      context.setDefaultNavigationTimeout(45000);
      const writes: unknown[] = [];
      const row = {
        id: "s",
        text: "Serveur",
        commandIds: [],
        attachments: [],
        state: "pending",
        createdAt: "2026-10-09T10:00:00Z",
      };
      let waiting = true;
      await context.route("**/*", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === "/fil")
          return route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><meta charset="utf-8"><script type="module" src="/test.js"></script>',
          });
        if (path === "/test.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: script,
          });
        if (path === "/api/channels/sujet/queue" && request.method() === "GET")
          return route.fulfill({
            json: waiting
              ? { messages: [row], confirmation: "s", working: false }
              : { messages: [], working: false },
          });
        if (
          path === "/api/channels/sujet/attachments" &&
          request.method() === "POST"
        )
          return route.fulfill({
            status: 201,
            json: {
              id: "stored-note",
              name: "note.txt",
              mimeType: "text/plain",
            },
          });
        if (request.method() === "DELETE") writes.push([path, "DELETE"]);
        if (request.method() === "POST") {
          writes.push([path, request.postDataJSON()]);
          if (path.endsWith("/claim")) {
            const claimed = waiting
              ? { messageId: "prise", messages: [{ ...row, state: "sent" }] }
              : null;
            waiting = false;
            return route.fulfill({ json: { claimed } });
          }
          if (path.endsWith("/settle")) return route.fulfill({ status: 204 });
          // #2116 : la remise à la file du serveur est refusée, la reprise revient à la personne.
          if (path.endsWith("/queue"))
            return route.fulfill({ status: 400, json: { error: "Refus" } });
          if (path === "/essai") return route.fulfill({ status: 204 });
        }
        return route.fulfill({ json: {} });
      });
      const first = await context.newPage();
      const other = await context.newPage();
      const confirm = (page: typeof first) =>
        page.getByRole("button", { name: "Envoyer les messages en attente" });
      await Promise.all(
        [first, other].map(async (page) => {
          await page.goto("https://escouade.test/fil");
          await confirm(page).waitFor();
        }),
      );
      const box = first.getByRole("textbox");
      await first.locator('input[type="file"]').setInputFiles({
        name: "note.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Note fictive"),
      });
      await first.getByRole("button", { name: /note.txt/ }).waitFor();
      await context.setOffline(true);
      await first.waitForFunction(() => !navigator.onLine);
      await box.focus();
      await first.keyboard.insertText("Local");
      await box.press("Enter");
      await first.getByText("Local", { exact: true }).waitFor();
      expect(writes).toEqual([]);
      await context.setOffline(false);
      const retry = first.getByRole("button", {
        name: "Envoyer les messages de cet onglet",
      });
      await retry.waitFor();
      await first.getByText("Pas encore envoyé").waitFor();
      expect(await confirm(first).isDisabled()).toBe(true);
      await box.focus();
      await first.keyboard.insertText("Brouillon");
      await confirm(other).dblclick();
      await confirm(other).waitFor({ state: "detached" });
      await retry.dblclick();
      // La liste affichée dans le premier onglet est désormais périmée.
      await confirm(first).click();
      await confirm(first).waitFor({ state: "detached" });
      expect(await box.textContent()).toBe("Brouillon");
      const queue = "/api/channels/sujet/queue";
      expect(writes).toEqual([
        [
          queue,
          {
            id: expect.any(String),
            threadId: "fil",
            text: "Local",
            commandIds: [],
            attachmentIds: ["stored-note"],
          },
        ],
        [`${queue}/claim`, { confirmation: "s" }],
        ["/essai", { text: "Serveur", messageId: "prise", files: [] }],
        [`${queue}/settle`, { messageId: "prise" }],
        ["/essai", { text: "Local", files: ["note.txt"] }],
        [`${queue}/claim`, { confirmation: "s" }],
      ]);
    } finally {
      await browser.close();
    }
  },
  90000,
);
