// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { join } from "node:path";

// OPENBOT_APP_BROWSER=1 bun test app/tests/session-ecritures-navigateur.test.ts
test.skipIf(process.env.OPENBOT_APP_BROWSER !== "1")(
  "deux onglets à la même adresse : seule une déconnexion réussie écarte les saisies et les écritures suspendues",
  async () => {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, "session-ecritures.fixture.ts")],
      target: "browser",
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
      const url = "https://escouade.test/channel/commun";
      let account = "A";
      let refuse = true;
      const writes: [string, string, unknown][] = [];
      const ordered = (start = 0) =>
        writes.slice(start).sort((a, b) => a[1].localeCompare(b[1]));
      await context.route("**/*", (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === "/sign")
          return route.fulfill({ contentType: "text/html", body: "Connexion" });
        if (path === "/channel/commun")
          return route.fulfill({
            contentType: "text/html",
            body: '<script type="module" src="/test.js"></script>',
          });
        if (path === "/test.js")
          return route.fulfill({
            contentType: "text/javascript",
            body: script,
          });
        if (path === "/api/me")
          return route.fulfill({ json: { user: { id: account } } });
        if (path === "/api/agents")
          return route.fulfill({
            json: { agents: [{ id: "bot", name: "Bot" }] },
          });
        if (path === "/api/approvals")
          return route.fulfill({
            json: {
              requests: [],
              questions: [
                {
                  id: "city",
                  botId: "bot",
                  threadId: "t",
                  question: "Ville ?",
                  createdAt: "2026-10-09T10:00:00Z",
                },
              ],
            },
          });
        if (path === "/api/auth/sign-out")
          return route.fulfill({ status: refuse ? 503 : 200, json: {} });
        writes.push([account, path, request.postDataJSON()]);
        return route.fulfill({ json: {} });
      });
      const first = await context.newPage();
      const second = await context.newPage();
      await Promise.all([first.goto(url), second.goto(url)]);
      await first.getByText("Suspendre").waitFor();
      // Couper le réseau d'un seul onglet, sans forcer l'état de TanStack.
      const tab = await context.newCDPSession(first);
      await tab.send("Network.enable");
      const offline = (offline: boolean) =>
        tab.send("Network.emulateNetworkConditions", {
          offline,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      for (const accepted of [false, true]) {
        refuse = !accepted;
        for (const page of [first, second])
          await page.getByRole("textbox").fill("Paris");
        await offline(true);
        await first.getByText("Suspendre").click();
        await first.getByText("En pause").waitFor();
        await second.getByText("Déconnecter").click();
        await second.getByText(accepted ? "Fermée" : "Refusée").waitFor();
        if (accepted) {
          await first.getByText("Déconnexion reçue").waitFor();
          account = "B";
        }
        // Le premier onglet est hors ligne. Aucun des deux brouillons n'a été soumis.
        for (const page of [first, second]) {
          const field = page.getByRole("textbox");
          if (accepted)
            await field.waitFor({ state: "detached", timeout: 3000 });
          else expect(await field.inputValue()).toBe("Paris");
        }
        await first.getByText("Vérifier").click();
        await first
          .getByText(accepted ? "0 en mémoire" : "5 en mémoire")
          .waitFor();
        await offline(false);
        await first.getByText("Reprendre").click();
        await first
          .getByText(accepted ? "rejected rejected" : "fulfilled fulfilled")
          .waitFor();
        expect(ordered()).toEqual([
          ["A", "/api/approvals/d/decision", { decision: "allow_once" }],
          ["A", "/api/approvals/questions/q/respond", { response: "A" }],
        ]);
      }
      // Reconnexion dans les deux onglets, sans recharger le document.
      for (const page of [first, second]) {
        await page.getByText("Relire").click();
        await page.getByText("Compte B").waitFor();
        expect(await page.getByRole("textbox").inputValue()).toBe("");
      }
      await offline(true);
      await first.getByText("Suspendre").click();
      await first.getByText("En pause").waitFor();
      await offline(false);
      await first.getByText("Reprendre").click();
      await first.getByText("fulfilled fulfilled").waitFor();
      expect(ordered(2)).toEqual([
        ["B", "/api/approvals/d/decision", { decision: "allow_once" }],
        ["B", "/api/approvals/questions/q/respond", { response: "B" }],
      ]);
      // Le deuxième signal doit encore protéger la file du compte B.
      await offline(true);
      await first.getByText("Suspendre").click();
      await first.getByText("En pause").waitFor();
      await second.getByText("Déconnecter").click();
      await second.getByText("Fermée").waitFor();
      await first.getByText("Déconnexion reçue").waitFor();
      await offline(false);
      await first.getByText("Reprendre").click();
      await first.getByText("rejected rejected").waitFor();
      // Reconnexion du même compte, sans nouveau document. Le serveur fictif
      // renvoie la même question. Seule la nouvelle réponse doit partir.
      await second.getByText("Relire").click();
      await second.getByText("Compte B").waitFor();
      await second.getByRole("textbox").fill("Lyon");
      const answered = second.waitForResponse(
        "**/api/approvals/questions/city/respond",
      );
      await second
        .getByRole("button", { name: /Send answer|Envoyer la réponse/ })
        .click();
      await answered;
      expect(ordered(4)).toEqual([
        ["B", "/api/approvals/questions/city/respond", { response: "Lyon" }],
      ]);
      // Changement de compte sans signal. Cette fois l'onglet part réellement.
      await first.goto(`${url}?depart`);
      await first.getByText("Relire").waitFor();
      account = "C";
      await first.getByText("Relire").click();
      await first.waitForURL("https://escouade.test/sign");
      // Seul le premier POST reçoit une adresse ProConnect, après la
      // déconnexion de l'autre onglet. Le signal ne doit pas l'interrompre.
      const provider = "https://sso.test/fin";
      const sent = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      await first.route("**/api/auth/sign-out", async (route) => {
        sent.resolve();
        await release.promise;
        await route.fulfill({ json: { url: provider } });
      });
      await first.route(provider, (route) =>
        route.fulfill({ contentType: "text/html", body: "Fin" }),
      );
      await Promise.all([first.goto(`${url}?concurrent`), second.goto(url)]);
      await first.getByText("Déconnecter").click();
      await sent.promise;
      try {
        await second.getByText("Déconnecter").click();
        await second.getByText("Fermée").waitFor();
        await first.getByText("Écritures fermées").waitFor({ timeout: 3000 });
      } finally {
        release.resolve();
      }
      await first.waitForURL(provider);
      expect(writes).toHaveLength(5);
    } finally {
      await browser.close();
    }
  },
  20000,
);
