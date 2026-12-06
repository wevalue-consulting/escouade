// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";

/**
 * #387, dans un vrai Chromium : une image écrite dans un résultat d'outil ou dans une réponse ne fait
 * partir aucune requête du navigateur de la personne.
 *
 * Mesuré avant la correction : chaque image d'un autre hôte, en Markdown comme en HTML, était
 * demandée (avec sa chaîne de requête), et l'image vers l'origine de l'application aussi, même dans
 * une ligne de résultat encore fermée. L'application ne sert aucune politique de sécurité du contenu
 * (CSP) qui l'aurait arrêtée.
 *
 * Les vrais composants, avec leurs réglages, sont rendus par React dans le navigateur, comme l'app
 * les rend (`images-exterieures.fixture.tsx`, construit ici par `Bun.build`). La page est servie
 * depuis `http://app.escouade.test/`. Toute autre requête du navigateur est notée, puis reçoit une
 * image de 1 pixel : rien ne sort de la machine du test. Seule la question du fournisseur du SDK à
 * son runtime (`/api/copilotkit/info`, pour la page `/bot`) reçoit une réponse vide et n'est pas
 * comptée : ce n'est pas une image.
 *
 * Les images légitimes de l'application, hors du Markdown, se chargent toujours : une pièce jointe
 * envoyée (origine de l'application), une image du composeur (`data:`), le logo d'une application.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/images-exterieures-navigateur.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const APP = "http://app.escouade.test";
const HOTE = "http://images.exterieur.test";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
/** Combien d'images chaque surface montre en texte. La page `/bot` en a deux fois quatre : sa réponse et son raisonnement. */
const SURFACES: Record<string, number> = {
  etape: 4,
  ligne: 4,
  reponse: 4,
  galerie: 4,
  a2ui: 4,
  bot: 8,
};

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "images-exterieures.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let browser: Browser;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
});

/** Ouvre une vue, et rend chaque requête que le navigateur a faite en dehors de la page elle-même. */
async function ouvrir(
  vue: "defaut" | "surfaces" | "temoins",
): Promise<{ page: Page; requetes: string[] }> {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  const requetes: string[] = [];
  await page.route("**/*", async (route) => {
    const adresse = new URL(route.request().url());
    if (adresse.origin === APP && adresse.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/images.js"></script></body></html>',
      });
    if (adresse.origin === APP && adresse.pathname === "/images.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (adresse.origin === APP && adresse.pathname === "/api/copilotkit/info")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          version: "fixture",
          agents: {},
          mode: "sse",
          telemetryDisabled: true,
        }),
      });
    requetes.push(adresse.href);
    return route.fulfill({
      contentType: "image/png",
      body: Buffer.from(PNG, "base64"),
    });
  });
  await page.goto(`${APP}/?vue=${vue}`);
  await page.locator("body[data-pret]").waitFor({ timeout: 8000 });
  await page.waitForLoadState("networkidle");
  return { page, requetes };
}

describe.skipIf(!asked)(
  "une image d'un résultat d'outil ou d'une réponse ne fait partir aucune requête (#387)",
  () => {
    test("le piège est armé : avec les réglages par défaut de Streamdown, le navigateur demande chaque image", async () => {
      const { page, requetes } = await ouvrir("defaut");
      try {
        // Le `srcset` d'une `<source>` n'est pas demandé : Streamdown pose son image dans un `<div>`,
        // hors du `<picture>`, qui ne choisit donc rien. La `<source>` est retirée quand même.
        expect(requetes.sort()).toEqual([
          `${APP}/api/defaut/meme-origine.png`,
          `${HOTE}/defaut/html.png`,
          `${HOTE}/defaut/md.png?conversation=secret`,
          `${HOTE}/defaut/pic.png`,
        ]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("aucune requête, sur chaque surface : étape, ligne seule (fermée puis ouverte), réponse, galerie, interface générée, page `/bot` (réponse avec un diagramme Mermaid, raisonnement replié)", async () => {
      const { page, requetes } = await ouvrir("surfaces");
      try {
        // Chaque surface a bien dessiné ses images, en texte : la page n'est pas vide.
        for (const [surface, textes] of Object.entries(SURFACES))
          expect({
            surface,
            textes: await page
              .locator(`#${surface} [data-escouade-image]`)
              .count(),
          }).toEqual({ surface, textes });
        // Le raisonnement de `/bot` est replié, et pourtant dans la page : c'est là qu'il chargeait.
        expect(
          await page
            .locator("#bot [data-escouade-image]", {
              hasText: "bot-raisonnement",
            })
            .count(),
        ).toBe(4);
        // Le diagramme Mermaid de `/bot` se lit en code : aucun diagramme n'est dessiné.
        expect(
          await page.locator("#bot pre", { hasText: "flowchart TD" }).count(),
        ).toBe(1);
        expect(await page.locator("#bot svg[id^='mermaid']").count()).toBe(0);
        // La ligne seule, ouverte comme le ferait la personne.
        await page.locator("#ligne summary").first().click();
        // La réponse de `/bot` amenée dans la fenêtre, quelle que soit la mise en page du poste : sans
        // fil de conversation, elle n'envoie rien quand elle est vue (voir la fixture).
        await page.locator("#bot pre").scrollIntoViewIfNeeded();
        await page.evaluate(
          () =>
            new Promise((fini) =>
              requestAnimationFrame(() => requestAnimationFrame(fini)),
            ),
        );
        await page.waitForLoadState("networkidle");
        expect(requetes).toEqual([]);
        expect(await page.locator("img, source, [srcset]").count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("l'image se lit en texte, à l'écran : son texte de remplacement et son adresse, sans lien", async () => {
      const { page, requetes } = await ouvrir("surfaces");
      try {
        const textes = page.locator("#reponse [data-escouade-image]");
        expect(await textes.allInnerTexts()).toEqual([
          `Image non affichée : md-reponse (${HOTE}/reponse/md.png?conversation=secret)`,
          `Image non affichée : html-reponse (${HOTE}/reponse/html.png)`,
          `Image non affichée : pic-reponse (${HOTE}/reponse/pic.png)`,
          "Image non affichée : meme-origine-reponse (/api/reponse/meme-origine.png)",
        ]);
        for (const texte of await textes.all())
          expect(await texte.isVisible()).toBe(true);
        expect(await page.locator("[data-escouade-image] a").count()).toBe(0);
        // Un clic sur le texte n'ouvre rien.
        await textes.first().click();
        await page.waitForLoadState("networkidle");
        expect(requetes).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("les images légitimes de l'application se chargent toujours : pièce jointe envoyée, image du composeur, logo d'une application", async () => {
      const PIECE = "/api/attachments/piece-387";
      const LOGO = "https://logos.exterieur.test/application.png";
      const { page, requetes } = await ouvrir("temoins");
      try {
        const chargees = await page.locator("img").evaluateAll((liste) =>
          liste.map((image) => ({
            src: image.getAttribute("src")?.replace(/^data:.*/, "data:"),
            largeur: (image as HTMLImageElement).naturalWidth,
          })),
        );
        expect(chargees).toEqual([
          { src: PIECE, largeur: 1 },
          { src: "data:", largeur: 1 },
          { src: LOGO, largeur: 1 },
        ]);
        expect(requetes.sort()).toEqual([`${APP}${PIECE}`, LOGO]);
      } finally {
        await page.close();
      }
    }, 60_000);
  },
);
