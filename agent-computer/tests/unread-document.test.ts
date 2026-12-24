// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { fermerEnfant } from "../../tests/support/fermer-enfant";
import { reservePort } from "../../tests/support/reserved-port";
import { unreadDocument, unreadNotice } from "../src/unread-document";

/**
 * Escouade (#1972) : un PDF ouvert dans le navigateur se lisait comme une page vide, sans rien le dire.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/unread-document.test.ts
 */
const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";

test.each([
  ["application/pdf", "a PDF document"],
  ["Application/PDF; x=1", "a PDF document"],
  ["image/png", "an image file"],
  ["image/svg+xml", "an image file"],
  ["audio/mpeg", "an audio file"],
  ["application/ogg", "an audio file"],
  ["video/mp4", "a video"],
])("%s : dit ce que c'est, et que rien n'en a été lu", (type, what) => {
  expect(unreadNotice(type)).toStartWith(`This address is ${what}, `);
  expect(unreadNotice(type)).toContain("none of its content was read");
});

test.each([
  "text/html",
  "text/plain",
  "application/json",
  "application/xhtml+xml",
  "",
])("%s se lit : rien à dire", (type) => {
  expect(unreadNotice(type)).toBeUndefined();
});

test("une page figée ne retient pas l'instantané : son type reste inconnu", async () => {
  const frozen = { evaluate: () => new Promise(() => {}) };
  expect(await unreadDocument(frozen as unknown as Page)).toEqual({});
});

describe.skipIf(!asked)("à travers le vrai processus de l'ordinateur", () => {
  const TOKEN = "unread-document-token";
  let root = "";
  let base = "";
  let pdf: Uint8Array<ArrayBuffer>;
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let site: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ channel: "chromium" });
    const page = await browser.newPage();
    await page.setContent("<h1>Compte rendu</h1><p>Report au 12 janvier.</p>");
    pdf = Uint8Array.from(await page.pdf());
    await browser.close();
    root = await mkdtemp(join(tmpdir(), "unread-document-"));
    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/pdf")
          return new Response(pdf, {
            headers: { "content-type": "application/pdf" },
          });
        if (pathname === "/image")
          return new Response(pixel, {
            headers: { "content-type": "image/png" },
          });
        if (pathname === "/dessin")
          return new Response(
            '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="50"><text y="20">Total 42</text></svg>',
            { headers: { "content-type": "image/svg+xml" } },
          );
        return new Response("<title>Page</title><p>du texte</p>", {
          headers: { "content-type": "text/html" },
        });
      },
    });
    const port = await reservePort();
    base = `http://127.0.0.1:${port}`;
    child = Bun.spawn([process.execPath, "src/index.ts"], {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        COMPUTER_TOKEN: TOKEN,
        PORT: String(port),
        COMPUTER_BROWSER_BACKEND: "managed",
        COMPUTER_BROWSER_MODE: "headless",
        EGRESS_POLICY_REQUIRED: "0",
        PROFILES_DIR: join(root, "profiles"),
        WORKSPACE_DIR: join(root, "workspace"),
      },
      stdout: "ignore",
      stderr: "inherit",
    });
    const deadline = Date.now() + 15_000;
    while (
      !(await fetch(`${base}/health`).then(
        ({ ok }) => ok,
        () => false,
      ))
    ) {
      if (Date.now() > deadline)
        throw new Error("L'ordinateur ne démarre pas.");
      await Bun.sleep(50);
    }
  }, 40_000);
  afterAll(async () => {
    if (child) await fermerEnfant(child, "l'ordinateur");
    await site?.stop(true);
    if (root) await rm(root, { recursive: true, force: true });
  }, 30_000);

  const call = async (path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      headers: {
        "x-openbot-computer-token": TOKEN,
        "x-openbot-bot-id": "unread",
        "content-type": "application/json",
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    return (await response.json()) as { text?: string; unread?: string };
  };

  test.each([
    ["/pdf", "a PDF document"],
    ["/image", "an image file"],
    ["/dessin", "an image file"],
    ["/page", undefined],
  ])(
    "%s, à l'ouverture, à la lecture et dans l'instantané",
    async (path, what) => {
      const url = `http://127.0.0.1:${site?.port}${path}`;
      for (const answer of [
        await call("/navigate", { url }),
        await call("/read"),
        await call("/snapshot", {}),
      ])
        if (what) expect(answer.unread).toContain(what);
        else expect(answer).not.toHaveProperty("unread");
    },
    20_000,
  );
});
