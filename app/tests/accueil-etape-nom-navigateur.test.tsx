// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#1814) : l'étape du nom de l'accueil s'ouvre sans erreur, quel que soit le geste qui y
 * mène, et un geste n'agit que sur l'étape où il a commencé.
 *
 * DANS UN VRAI CHROMIUM, AVEC DE VRAIS GESTES. Le défaut se jouait entre le gestionnaire du clic et ce
 * que le navigateur fait du clic ensuite : le même bouton, devenu `submit` entre les deux, envoyait le
 * formulaire qui venait d'apparaître. happy-dom et `element.click()` rendent la main au script sans
 * laisser React dessiner l'étape entre les deux, et ne le montrent pas.
 *
 * Les vraies routes (`accueil-etape-nom.fixture.tsx`) et la vraie feuille de style : sans elle,
 * **Continuer** change de place d'une étape à l'autre, et le second clic d'un double clic tombe à côté.
 * Le serveur est joué par le test.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/accueil-etape-nom-navigateur.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const ORIGIN = "http://escouade.test";
const PHRASE = "Écrivez votre nom, ou passez cette étape.";
const NOM = "Comment souhaitez-vous être appelé ?";
const COLLEGUES = "Vos collègues IA";
const CARTE = "Répondre à une demande de validation";

const ACCUEIL = {
  collegues: [
    {
      id: "general-assistant",
      name: "Assistant général",
      roleDescription: "Fait le travail courant.",
      avatarSeed: "tete-19",
    },
    {
      id: "courrier",
      name: "Courrier",
      roleDescription: "Prépare les réponses aux courriers.",
      avatarSeed: "tete-01",
    },
  ],
  cible: "general-assistant",
  propositions: [],
  retenues: [],
  generales: true,
  depart: ["general-assistant"],
};

/** Ce que la page note, posé avant son script : les envois de formulaire, et le `detail` des clics. */
type Notes = { envois: number; clics: number[] };

let browser: Browser;
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "accueil-etape-nom.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  // Les classes de toutes les étapes, lues dans le script comme Tailwind lit les sources.
  css = await stylesheet([
    ...new Set(script.split(/[\s"'`\\]+/).filter((mot) => mot.length < 120)),
  ]);
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

/** Ce que le serveur a reçu : les écritures, dans l'ordre. */
type Serveur = { ecritures: string[] };

/** La page ouverte sur `chemin`, pour une personne dont le nom est connu ou non. */
async function ouvrir({
  chemin = "/onboarding",
  nom = null,
}: {
  chemin?: string;
  nom?: string | null;
} = {}): Promise<{ page: Page; serveur: Serveur }> {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.on("pageerror", (error) => console.error(error));
  const serveur: Serveur = { ecritures: [] };
  let connu = nom;
  let step = 0;
  let completedAt: string | null = null;
  await page.addInitScript(() => {
    const notes: Notes = { envois: 0, clics: [] };
    (window as unknown as { notes: Notes }).notes = notes;
    document.addEventListener("submit", () => (notes.envois += 1), true);
    document.addEventListener(
      "click",
      (event) => notes.clics.push(event.detail),
      true,
    );
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (path === "/accueil.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (!path.startsWith("/api/"))
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/accueil.js"></script></body></html>`,
      });
    if (method !== "GET") {
      const body = request.postDataJSON() as Record<string, unknown>;
      serveur.ecritures.push(`${method} ${path} ${JSON.stringify(body)}`);
      if (typeof body?.step === "number") step = body.step;
      if (body?.completed === true) completedAt = "2026-12-21T21:00:00Z";
      if (path === "/api/me/profile") connu = String(body.name);
    }
    const onboarding = { step, completedAt };
    if (path === "/api/me")
      return route.fulfill({
        json: {
          user: {
            id: "personne-1",
            email: "personne@mairie.test",
            name: connu ?? "personne@mairie.test",
            needsName: connu === null,
            role: "user",
            onboarding,
          },
        },
      });
    if (path === "/api/me/onboarding")
      return route.fulfill({ json: { onboarding } });
    if (path === "/api/me/profile")
      return route.fulfill({
        json: { profile: { name: connu, needsName: false } },
      });
    if (path === "/api/accueil")
      return route.fulfill({ json: { accueil: ACCUEIL } });
    if (path === "/api/setup")
      return route.fulfill({
        json: { checklist: { audience: "person", rows: [] } },
      });
    if (path === "/api/approvals")
      return route.fulfill({
        json: { enabled: true, rules: [], teamRules: [], requests: [] },
      });
    return route.fulfill({ json: {} });
  });
  await page.goto(`${ORIGIN}${chemin}`);
  await page
    .getByRole("heading", { level: 1, name: "Bienvenue dans" })
    .waitFor({ timeout: 10_000 });
  return { page, serveur };
}

const bouton = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const champ = (page: Page) => page.getByRole("textbox", { name: "Nom" });
/** Les écritures qui décident de quelque chose : la place gardée dans l'accueil n'en est pas une. */
const decisions = (serveur: Serveur) =>
  serveur.ecritures.filter((ecriture) => !ecriture.includes('"step"'));

/**
 * L'étape `titre` est là, seule : celle d'avant a fini de partir, et tout ce que le geste a déclenché
 * est joué.
 */
async function arrivee(page: Page, titre: string) {
  await page.waitForFunction(
    (attendu) => {
      const volets = document.querySelectorAll("[data-step]");
      return (
        volets.length === 1 &&
        volets[0]?.querySelector("h1")?.textContent === attendu
      );
    },
    titre,
    { timeout: 3_000 },
  );
  await page.evaluate(
    () =>
      new Promise((fini) =>
        requestAnimationFrame(() => requestAnimationFrame(fini)),
      ),
  );
}

const notes = (page: Page) =>
  page.evaluate(() => (window as unknown as { notes: Notes }).notes);
/** Oublie ce que la page a noté jusqu'ici. */
const oublier = (page: Page) =>
  page.evaluate(() => {
    Object.assign((window as unknown as { notes: Notes }).notes, {
      envois: 0,
      clics: [],
    });
  });
const enFocus = (page: Page) =>
  page.evaluate(
    () =>
      `${document.activeElement?.tagName} ${document.activeElement?.textContent}`,
  );

/** L'étape du nom telle qu'elle doit s'ouvrir : aucun envoi, le champ valide, pas de phrase. */
async function sansErreur(page: Page) {
  await arrivee(page, NOM);
  expect({
    envois: (await notes(page)).envois,
    invalide: await champ(page).getAttribute("aria-invalid"),
    phrase: await page.getByText(PHRASE).count(),
  }).toEqual({ envois: 0, invalide: "false", phrase: 0 });
}

/** Un envoi voulu sur le champ vide : la phrase sous le champ, liée à lui, et le focus au champ. */
async function enErreur(page: Page) {
  await page.getByText(PHRASE).first().waitFor({ timeout: 2_000 });
  const field = champ(page);
  expect(await field.getAttribute("aria-invalid")).toBe("true");
  const phrase = await field.getAttribute("aria-describedby");
  expect(await page.locator(`[id="${phrase}"]`).textContent()).toBe(PHRASE);
  expect(
    await field.evaluate((element) => element === document.activeElement),
  ).toBe(true);
}

/** Le geste qui presse **Continuer** : la souris, ou une touche sur le bouton qui a le focus. */
const GESTES: Record<string, (page: Page) => Promise<void>> = {
  "à la souris": (page) => bouton(page, "Continuer").click(),
  "avec Entrée": (page) => bouton(page, "Continuer").press("Enter"),
  "avec Espace": (page) => bouton(page, "Continuer").press("Space"),
};

/**
 * Un double clic au même endroit de l'écran, le second clic une fois l'étape `apres` arrivée : il
 * tombe donc sur **son** bouton principal, ce que ce geste vérifie avant de le presser.
 */
async function doubleClic(page: Page, name: string, apres: string) {
  const boite = await bouton(page, name).boundingBox();
  if (!boite) throw new Error(`${name} n'est pas à l'écran`);
  const x = boite.x + boite.width / 2;
  const y = boite.y + boite.height / 2;
  await page.mouse.click(x, y);
  await arrivee(page, apres);
  expect(
    await page.evaluate(
      ([left, top]) =>
        document
          .elementFromPoint(left ?? 0, top ?? 0)
          ?.closest("[data-onboarding-primary]:not([disabled])") !== null,
      [x, y],
    ),
  ).toBe(true);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  expect((await notes(page)).clics).toEqual([1, 2]);
}

/**
 * Escouade (#2157) : ce que montre l'écran sans défiler. Une fenêtre de 1280 × 720 zoomée à 125 %, comme
 * à une démonstration, garde la mise en page large, sur 576 pixels de haut.
 */
async function aLEcran(page: Page, name: string) {
  return bouton(page, name).evaluate((element) => {
    const { top, bottom, left, width } = element.getBoundingClientRect();
    const dessus = document.elementFromPoint(
      left + width / 2,
      (top + bottom) / 2,
    );
    return top >= 0 && bottom <= innerHeight && element.contains(dessus);
  });
}

describe.skipIf(!asked)(
  "les boutons de l'accueil restent à l'écran, dans Chromium (#2157)",
  () => {
    for (const [largeur, hauteur] of [
      [1024, 576],
      [853, 480],
      [1280, 800],
    ] as const)
      test(`${largeur} × ${hauteur} : Continuer et Passer se voient sans défiler, et rien n'est perdu dessous`, async () => {
        const { page } = await ouvrir({ nom: "Maya" });
        try {
          await page.setViewportSize({ width: largeur, height: hauteur });
          expect(await aLEcran(page, "Continuer")).toBe(true);
          expect(await aLEcran(page, "Passer")).toBe(true);
          // Le bas du texte se lit au-dessus des boutons, une fois la page défilée.
          await page.mouse.move(200, 200);
          await page.mouse.wheel(0, 2_000);
          await page.waitForTimeout(300);
          const [bas, haut] = await page.evaluate(() =>
            ["[data-onboarding-intro]", "footer"].map((selecteur) => {
              const boite = document
                .querySelector(selecteur)
                ?.getBoundingClientRect();
              return selecteur === "footer" ? boite?.top : boite?.bottom;
            }),
          );
          expect(bas ?? Number.NaN).toBeLessThanOrEqual((haut ?? 0) + 1);
          expect(await aLEcran(page, "Continuer")).toBe(true);
        } finally {
          await page.close();
        }
      }, 30_000);

    for (const [largeur, hauteur] of [
      [1024, 576],
      [1024, 640],
      [853, 480],
    ] as const)
      test(`${largeur} × ${hauteur} : au clavier, « Vigilance renforcée » se voit quand il prend le focus`, async () => {
        const { page } = await ouvrir({ nom: "Maya" });
        try {
          await page.setViewportSize({ width: largeur, height: hauteur });
          const interrupteur = page.getByRole("switch");
          const aLeFocus = () =>
            interrupteur.evaluate(
              (element) => element === document.activeElement,
            );
          for (let i = 0; i < 10 && !(await aLeFocus()); i += 1)
            await page.keyboard.press("Tab");
          expect(await aLeFocus()).toBe(true);
          await page.waitForTimeout(300);
          // Au-dessus des boutons et de leur fondu de 32 pixels.
          const [bas, haut] = await page.evaluate(() => [
            document.activeElement?.getBoundingClientRect().bottom,
            document.querySelector("footer")?.getBoundingClientRect().top,
          ]);
          expect(bas ?? Number.NaN).toBeLessThanOrEqual((haut ?? 0) - 32);
        } finally {
          await page.close();
        }
      }, 30_000);

    test("fenêtre basse : un fondu dit que la colonne des collègues IA continue, et part quand elle est au bout", async () => {
      const { page } = await ouvrir({ nom: "Maya" });
      try {
        await page.setViewportSize({ width: 1024, height: 320 });
        await bouton(page, "Continuer").click();
        await arrivee(page, COLLEGUES);
        const colonne = page.locator("[data-onboarding-demo]");
        const etat = () =>
          colonne.evaluate((element) => {
            const fondu = getComputedStyle(element, "::after");
            const contenu = element.firstElementChild?.getBoundingClientRect();
            const bas = element.getBoundingClientRect().bottom;
            return {
              fondu: `${fondu.position} ${fondu.height}`,
              continue:
                element.scrollHeight - element.scrollTop >
                element.clientHeight + 1,
              // Le fondu, collé au bas de la colonne, couvre-t-il encore le contenu ?
              couvre:
                (contenu?.bottom ?? 0) > bas - Number.parseFloat(fondu.height),
            };
          });
        expect(await etat()).toEqual({
          fondu: "sticky 32px",
          continue: true,
          couvre: true,
        });
        await colonne.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        expect(await etat()).toEqual({
          fondu: "sticky 32px",
          continue: false,
          couvre: false,
        });
      } finally {
        await page.close();
      }
    }, 30_000);
  },
);

describe.skipIf(!asked)(
  "l'étape du nom de l'accueil, dans Chromium (#1814)",
  () => {
    for (const [geste, presser] of Object.entries(GESTES)) {
      test(`Continuer ${geste} : elle s'ouvre sans erreur, puis un envoi voulu la montre`, async () => {
        const { page, serveur } = await ouvrir();
        try {
          await presser(page);
          await sansErreur(page);
          expect(await enFocus(page)).toBe(`H1 ${NOM}`);

          await bouton(page, "Retour").click();
          await arrivee(page, "Bienvenue dans Escouade");
          await presser(page);
          await sansErreur(page);
          expect(await enFocus(page)).toBe(`H1 ${NOM}`);

          await presser(page);
          await enErreur(page);
          expect((await notes(page)).envois).toBe(1);
          expect(decisions(serveur)).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);
    }

    test("une erreur vue avant Retour ne revient pas avec l'étape", async () => {
      const { page } = await ouvrir();
      try {
        await bouton(page, "Continuer").click();
        await arrivee(page, NOM);
        await bouton(page, "Continuer").click();
        await enErreur(page);

        await bouton(page, "Retour").click();
        await arrivee(page, "Bienvenue dans Escouade");
        await oublier(page);
        await bouton(page, "Continuer").click();
        await sansErreur(page);
      } finally {
        await page.close();
      }
    }, 30_000);

    test("un double clic sur Continuer n'envoie pas l'étape du nom", async () => {
      const { page } = await ouvrir();
      try {
        await doubleClic(page, "Continuer", NOM);
        await sansErreur(page);
        // Un clic à part, ensuite, envoie comme avant.
        await bouton(page, "Continuer").click();
        await enErreur(page);
      } finally {
        await page.close();
      }
    }, 30_000);

    test("un double clic ne termine pas l'accueil quand le nom est connu", async () => {
      const { page, serveur } = await ouvrir({ nom: "Maya" });
      try {
        await doubleClic(page, "Continuer", COLLEGUES);
        await arrivee(page, COLLEGUES);
        expect(decisions(serveur)).toEqual([]);
        await bouton(page, "Écrire à Assistant général").click();
        await page
          .getByRole("heading", { name: "Conversation ouverte" })
          .waitFor({ timeout: 5_000 });
        expect(decisions(serveur)).toEqual([
          'POST /api/me/onboarding {"completed":true}',
        ]);
      } finally {
        await page.close();
      }
    }, 30_000);

    test("Entrée dans le champ enregistre le nom et avance d'une étape, pas de deux", async () => {
      const { page, serveur } = await ouvrir();
      try {
        await bouton(page, "Continuer").click();
        await arrivee(page, NOM);
        // Un champ vide d'abord : la phrase, sans requête.
        await champ(page).press("Enter");
        await enErreur(page);
        expect(decisions(serveur)).toEqual([]);

        await champ(page).fill("Maya");
        await champ(page).press("Enter");
        await arrivee(page, COLLEGUES);
        expect(await enFocus(page)).toBe(`H1 ${COLLEGUES}`);
        expect(decisions(serveur)).toEqual([
          'PATCH /api/me/profile {"name":"Maya"}',
        ]);
      } finally {
        await page.close();
      }
    }, 30_000);

    test("un double clic qui enregistre le nom ne presse pas le bouton de l'étape suivante", async () => {
      const { page, serveur } = await ouvrir();
      try {
        await bouton(page, "Continuer").click();
        await arrivee(page, NOM);
        await champ(page).fill("Maya");
        await oublier(page);
        await doubleClic(page, "Continuer", COLLEGUES);
        await arrivee(page, COLLEGUES);
        expect(decisions(serveur)).toEqual([
          'PATCH /api/me/profile {"name":"Maya"}',
        ]);
      } finally {
        await page.close();
      }
    }, 30_000);

    for (const [geste, presser] of Object.entries(GESTES)) {
      test(`Découvrir, Continuer ${geste} : une étape à la fois, le focus sur son titre`, async () => {
        const { page, serveur } = await ouvrir({ chemin: "/decouvrir" });
        try {
          for (const titre of [COLLEGUES, CARTE]) {
            await presser(page);
            await arrivee(page, titre);
            expect(await enFocus(page)).toBe(`H1 ${titre}`);
          }
          expect((await notes(page)).envois).toBe(0);
          expect(serveur.ecritures).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);
    }

    test("Découvrir, un double clic avance d'une seule étape", async () => {
      const { page } = await ouvrir({ chemin: "/decouvrir" });
      try {
        await doubleClic(page, "Continuer", COLLEGUES);
        await arrivee(page, COLLEGUES);
        // Un clic à part, ensuite, avance comme avant.
        await bouton(page, "Continuer").click();
        await arrivee(page, CARTE);
      } finally {
        await page.close();
      }
    }, 30_000);
  },
);
