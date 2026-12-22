// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { modeleVerifie } from "@openbot/shared/modeles-verifies";
import type { Browser, Page } from "playwright-core";
import { PRODUCT } from "@/lib/product-name";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#1063) : le sélecteur de modèle se lit et se manie sur un écran de téléphone, au
 * clavier, en français et en anglais.
 *
 * Chaque ligne donne le nom propre du modèle, et en description la ligne d'usage du registre des
 * essais, suivie de l'identifiant exact quand le nom en diffère. Un modèle que personne n'a essayé
 * le dit. La fenêtre à deux colonnes (un modèle qui prend un niveau de réflexion) tient dans un écran
 * de 375 px.
 *
 * Dans un vrai Chromium, parce que la largeur de la fenêtre est celle de la mise en page. Le
 * sélecteur est le vrai composant, assemblé depuis `selecteur-modele.fixture.tsx` ; la feuille de
 * style est celle de l'app, construite par Tailwind pour les classes de la page.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/selecteur-modele-navigateur.test.tsx
 *
 * Avec OPENBOT_APP_SHOTS=<dossier>, il enregistre aussi la fenêtre ouverte.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORIGIN = "http://escouade.test";
const PHONE = { width: 375, height: 812 };

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "selecteur-modele.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // `@/lib/marks` lit les marques par `import.meta.glob`, que seul Vite connaît : sans marque ici,
    // chaque ligne prend l'icône simple d'un modèle, de la même largeur.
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

let browser: Browser;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
});

/** Every class the page uses now, so the stylesheet covers the popup once it shows. */
async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  // Les animations d'ouverture finies : la fenêtre est à sa place et à sa taille. Une animation
  // remplacée en route est annulée : elle ne bloque rien.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

async function open(
  lang: "fr" | "en",
  theme: "light" | "dark",
  model?: string,
  viewport = PHONE,
  ecran?: "admin",
): Promise<Page> {
  const page = await browser.newPage({ viewport });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script type="module" src="/selecteur.js"></script></body></html>`,
      });
    if (path === "/selecteur.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404 });
  });
  await page.goto(
    `${ORIGIN}/?lang=${lang}&theme=${theme}${model ? `&model=${model}` : ""}${ecran ? `&ecran=${ecran}` : ""}`,
  );
  await page
    .locator(ecran ? '[role="dialog"]' : '[data-slot="composer-model"]')
    .waitFor({ timeout: 8000 });
  await style(page);
  return page;
}

/** The popup opened from the keyboard: the trigger focused, then Enter. */
async function openPopup(page: Page) {
  await page.locator('[data-slot="composer-model"]').focus();
  await page.keyboard.press("Enter");
  await page.getByRole("listbox").waitFor({ timeout: 8000 });
  await style(page);
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
}

/** Each model row: its accessible name, its description, and where it sits. */
function rows(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[role="group"] [role="option"][aria-describedby]',
      ),
    ].map((option) => {
      const describedBy = option.getAttribute("aria-describedby") ?? "";
      const description = document.getElementById(describedBy);
      const name = option.querySelector<HTMLElement>(".truncate");
      const { left, right } = option.getBoundingClientRect();
      return {
        name: name?.textContent ?? "",
        nameFits: name ? name.scrollWidth <= name.clientWidth : false,
        description: description?.textContent ?? "",
        left,
        right,
      };
    }),
  );
}

/** The thinking column's rows: whether each label shows whole, and where the column sits. */
function efforts(page: Page) {
  return page.evaluate(() => {
    const models = document
      .querySelector('[role="group"][aria-label]')
      ?.getBoundingClientRect();
    const group = [...document.querySelectorAll('[role="group"]')].find(
      (element) =>
        element.querySelector('[role="option"]:not([aria-describedby])'),
    );
    const rect = group?.getBoundingClientRect();
    return {
      models: models ? { left: models.left, bottom: models.bottom } : null,
      column: rect
        ? { left: rect.left, top: rect.top, right: rect.right }
        : null,
      labels: [
        ...(group?.querySelectorAll<HTMLElement>('[role="option"] .truncate') ??
          []),
      ].map((label) => ({
        text: label.textContent ?? "",
        fits: label.scrollWidth <= label.clientWidth,
      })),
    };
  });
}

function popupBox(page: Page) {
  return page.evaluate(() => {
    const popup = document.querySelector('[data-slot="combobox-content"]');
    const rect = popup?.getBoundingClientRect();
    return rect ? { left: rect.left, right: rect.right } : null;
  });
}

/** What a row's description says: the registry's usage, and the exact id when the name differs. */
function expected(id: string, lang: "fr" | "en"): string {
  const modele = modeleVerifie(id);
  if (!modele)
    return lang === "fr"
      ? `Capacités non vérifiées dans ${PRODUCT}`
      : `Capabilities not checked in ${PRODUCT}`;
  return `${modele.usage[lang]} · ${id}`;
}

describe.skipIf(!asked)("le sélecteur de modèle (#1063)", () => {
  for (const [lang, theme] of [
    ["fr", "light"],
    ["en", "dark"],
  ] as const)
    test(`sur un écran de 375 px (${lang}, ${theme}), chaque ligne dit le nom, l'usage et l'identifiant, et tient dans l'écran`, async () => {
      const page = await open(lang, theme);
      try {
        await openPopup(page);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `selecteur-${lang}-${theme}.png`),
          });
        }
        const box = await popupBox(page);
        expect(box).not.toBeNull();
        expect(box?.left ?? -1).toBeGreaterThanOrEqual(0);
        expect(box?.right ?? PHONE.width + 1).toBeLessThanOrEqual(PHONE.width);
        const lines = await rows(page);
        expect(lines.map((line) => line.name)).toEqual([
          modeleVerifie("zai-glm-5-4")?.nom ?? "zai-glm-5-4",
          modeleVerifie("mistral-large-4-0")?.nom ?? "mistral-large-4-0",
          modeleVerifie("mistral-small-2603")?.nom ?? "mistral-small-2603",
          "modele-jamais-essaye",
          "GPT-6.1 Terra",
        ]);
        expect(lines.map((line) => line.description)).toEqual([
          expected("zai-glm-5-4", lang),
          expected("mistral-large-4-0", lang),
          expected("mistral-small-2603", lang),
          expected("modele-jamais-essaye", lang),
          `${expected("gpt-6.1-terra", lang)} · gpt-6.1-terra`,
        ]);
        for (const line of lines) {
          expect([line.name, line.nameFits]).toEqual([line.name, true]);
          expect(line.left).toBeGreaterThanOrEqual(0);
          expect(line.right).toBeLessThanOrEqual(PHONE.width);
        }
      } finally {
        await page.close();
      }
    });

  test("sur 375 px, les niveaux de réflexion passent sous les modèles, et rien n'est coupé", async () => {
    const page = await open("fr", "light", "gpt-6.1-terra");
    try {
      await openPopup(page);
      if (shots)
        await page.screenshot({
          path: join(shots, "selecteur-fr-reflexion-etroit.png"),
        });
      expect(await page.getByRole("group", { name: "Réflexion" }).count()).toBe(
        1,
      );
      const box = await popupBox(page);
      expect(box?.left ?? -1).toBeGreaterThanOrEqual(0);
      expect(box?.right ?? PHONE.width + 1).toBeLessThanOrEqual(PHONE.width);
      for (const line of await rows(page)) {
        expect([line.name, line.nameFits]).toEqual([line.name, true]);
        expect(line.left).toBeGreaterThanOrEqual(0);
        expect(line.right).toBeLessThanOrEqual(PHONE.width);
      }
      const { models, column, labels } = await efforts(page);
      expect(column?.top ?? 0).toBeGreaterThanOrEqual(models?.bottom ?? 1);
      expect(labels.map((label) => label.text)).toEqual([
        "Aucun",
        "Faible",
        "Moyen",
        "Élevé",
        "Très élevé",
      ]);
      for (const label of labels)
        expect([label.text, label.fits]).toEqual([label.text, true]);
    } finally {
      await page.close();
    }
  });

  test("sur un écran d'ordinateur, les niveaux restent à droite des modèles, « Moyen » en entier", async () => {
    const page = await open("fr", "light", "gpt-6.1-terra", {
      width: 1024,
      height: 760,
    });
    try {
      await openPopup(page);
      if (shots)
        await page.screenshot({
          path: join(shots, "selecteur-fr-reflexion-large.png"),
        });
      const { models, column, labels } = await efforts(page);
      expect(column?.left ?? 0).toBeGreaterThan(models?.left ?? 0);
      expect(column?.top ?? 1).toBeLessThan(models?.bottom ?? 0);
      for (const label of labels)
        expect([label.text, label.fits]).toEqual([label.text, true]);
    } finally {
      await page.close();
    }
  });

  test("au clavier, les flèches parcourent les modèles et Entrée choisit, puis rend la main au message", async () => {
    const page = await open("fr", "light");
    try {
      await openPopup(page);
      const large = modeleVerifie("mistral-large-4-0")?.nom;
      // À l'ouverture, la ligne du modèle en cours est en surbrillance (GLM-5.4, la première) : un
      // Bas mène à la deuxième, Mistral Large 4.
      await page.keyboard.press("ArrowDown");
      const active = await page.evaluate(() => {
        const input = document.activeElement;
        const id = input?.getAttribute("aria-activedescendant");
        const option = id ? document.getElementById(id) : null;
        return option?.querySelector(".truncate")?.textContent ?? null;
      });
      expect(active).toBe(large ?? "mistral-large-4-0");
      await page.keyboard.press("Enter");
      await page.getByRole("listbox").waitFor({ state: "detached" });
      expect(await page.evaluate(() => window.choix)).toEqual([
        { model: "mistral-large-4-0", effort: null },
      ]);
      expect(
        await page.evaluate(
          () => document.activeElement?.getAttribute("aria-label") ?? null,
        ),
      ).toBe("Message");
      expect(
        await page
          .locator('[data-slot="composer-model"]')
          .getAttribute("aria-label"),
      ).toBe(`Modèle : ${large ?? "mistral-large-4-0"}`);
    } finally {
      await page.close();
    }
  });
  /*
   * Escouade (#1837) : un niveau essayé d'un modèle de Mistral se choisit au clavier. « Par défaut »
   * vient d'abord, coché, parce que Mistral ne dit pas quel niveau il prend sans choix.
   */
  for (const [theme, viewport] of [
    ["light", PHONE],
    ["dark", PHONE],
    ["dark", { width: 1024, height: 760 }],
  ] as const)
    test(`au clavier, « Élevé » se choisit pour Mistral Small 4, et un autre modèle ne le garde pas (${theme}, ${viewport.width} px)`, async () => {
      const page = await open("fr", theme, "mistral-small-2603", viewport);
      try {
        await openPopup(page);
        if (shots)
          await page.screenshot({
            path: join(
              shots,
              `selecteur-fr-small-${theme}-${viewport.width}.png`,
            ),
          });
        const { labels } = await efforts(page);
        expect(labels).toEqual([
          { text: "Par défaut", fits: true },
          { text: "Élevé", fits: true },
        ]);
        const active = () =>
          page.evaluate(() => {
            const id = document.activeElement?.getAttribute(
              "aria-activedescendant",
            );
            return id ? (document.getElementById(id)?.textContent ?? "") : "";
          });
        for (let pas = 0; pas < 12 && (await active()) !== "Élevé"; pas++)
          await page.keyboard.press("ArrowDown");
        expect(await active()).toBe("Élevé");
        if (shots)
          await page.screenshot({
            path: join(
              shots,
              `selecteur-fr-small-${theme}-${viewport.width}-eleve.png`,
            ),
          });
        await page.keyboard.press("Enter");
        await page.getByRole("listbox").waitFor({ state: "detached" });
        const bouton = page.locator('[data-slot="composer-model"]');
        expect(await bouton.getAttribute("aria-label")).toBe(
          "Modèle : Mistral Small 4, réflexion : Élevé",
        );
        await openPopup(page);
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("Enter");
        await page.getByRole("listbox").waitFor({ state: "detached" });
        expect(await bouton.getAttribute("aria-label")).toBe(
          "Modèle : Mistral Large 4",
        );
        expect(await page.evaluate(() => window.choix)).toEqual([
          { model: "mistral-small-2603", effort: "high" },
          { model: "mistral-large-4-0", effort: null },
        ]);
      } finally {
        await page.close();
      }
    });

  /*
   * « Modèles autorisés » : sous le nom propre, la description garde en tête l'identifiant exact, que
   * la coupe à deux lignes ne cache pas, et la ligne d'usage suit sur une ligne à elle, en entier.
   */
  for (const [ecran, viewport] of [
    ["375 px", PHONE],
    ["ordinateur", { width: 1280, height: 800 }],
  ] as const)
    test(`« Modèles autorisés » sur ${ecran} : l'identifiant exact reste visible, la ligne d'usage en entier`, async () => {
      const page = await open("fr", "light", undefined, viewport, "admin");
      try {
        await style(page);
        if (shots)
          await page.screenshot({
            path: join(shots, `autorises-${ecran.replace(" ", "-")}.png`),
          });
        const lignes = await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '[role="dialog"] [role="checkbox"]',
            ),
          ].map((box) => {
            const [descriptionId, usageId] = (
              box.getAttribute("aria-describedby") ?? ""
            ).split(" ");
            const description = document.getElementById(descriptionId ?? "");
            const usage = document.getElementById(usageId ?? "");
            const id = description?.querySelector(".font-mono");
            const cadre = description?.getBoundingClientRect();
            const rect = id?.getBoundingClientRect();
            return {
              nom: box.getAttribute("aria-label") ?? "",
              id: id?.textContent ?? "",
              idVisible: Boolean(
                cadre &&
                  rect &&
                  rect.width > 0 &&
                  rect.bottom <= cadre.bottom + 0.5 &&
                  rect.right <= cadre.right + 0.5,
              ),
              usage: usage?.textContent ?? "",
              usageEntier: usage
                ? usage.scrollHeight <= usage.clientHeight + 0.5
                : false,
            };
          }),
        );
        expect(lignes.map((ligne) => ligne.nom)).toEqual([
          `Autoriser ${modeleVerifie("zai-glm-5-4")?.nom}`,
          `Autoriser ${modeleVerifie("mistral-large-4-0")?.nom}`,
          `Autoriser ${modeleVerifie("mistral-small-2603")?.nom}`,
          "Autoriser modele-jamais-essaye",
          "Autoriser GPT-6.1 Terra",
        ]);
        for (const ligne of lignes) {
          expect([ligne.id, ligne.idVisible]).toEqual([ligne.id, true]);
          expect([ligne.id, ligne.usageEntier]).toEqual([ligne.id, true]);
        }
        expect(lignes[0]?.usage).toBe(
          modeleVerifie("zai-glm-5-4")?.usage.fr as string,
        );
        expect(lignes[3]?.usage).toBe(
          `Capacités non vérifiées dans ${PRODUCT}`,
        );
      } finally {
        await page.close();
      }
    });
});
