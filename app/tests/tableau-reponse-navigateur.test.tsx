// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { stylesheet } from "./compile-app-styles";

/**
 * Escouade (#1813) : les tableaux d'une réponse, dans un vrai Chromium, parce que happy-dom ne met rien en
 * page. Un tableau de quatre colonnes coupait les noms au milieu (« Ma / ëlle », « À confi / rmer »).
 * - Aucun mot ordinaire d'une cellule n'occupe deux lignes, sur un bureau et sur un téléphone.
 * - Une adresse ou un identifiant sans espace n'élargit ni la conversation, ni sa colonne au-delà du cadre.
 * - La dernière colonne et la dernière ligne s'atteignent en faisant défiler le tableau, au clavier et à la
 *   molette, et une ombre dit qu'il y a une suite.
 * - Un clic dans une case ne prend pas le focus, et le reprend au tableau atteint avec Tab (#1826).
 * - Le plein écran se tient au clavier (#1828) : Échap le ferme d'où que vienne le focus, Tab n'atteint
 *   rien derrière, et le focus revient au bouton qui l'a ouvert.
 * - La mention d'un lien (#1787) tient dans sa cellule, et le nom d'un document lié s'y lit en entier.
 * - L'export CSV garde le texte du modèle.
 *
 * La réponse est simulée (`tableau-reponse.fixture.tsx`) : les vrais composants du sujet, du groupe et de la
 * page d'un collègue IA, pas l'application servie. Dans le job « navigateur réel (app) » de la CI, et ici :
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/tableau-reponse-navigateur.test.tsx
 *
 * Avec OPENBOT_APP_SHOTS=<dossier>, il enregistre aussi chaque écran.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORIGIN = "http://escouade.test";
const APP = join(import.meta.dir, "..");
const ECRANS = {
  bureau: { width: 1280, height: 900 },
  telephone: { width: 375, height: 812 },
} as const;
const VUES = ["sujet", "groupe", "collegue"] as const;
/** Les tableaux de la réponse simulée, dans leur ordre. */
const ECHEANCES = 0;
const PIECES = 1;
const VISAS = 2;
const DOCUMENTS = 3;
/** Quarante-cinq lignes : il défile aussi en plein écran. */
const LONG = 4;
/** La marque d'ordre des octets que Streamdown met en tête du fichier, pour qu'Excel lise les accents. */
const MARQUE = "\uFEFF";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "tableau-reponse.fixture.tsx")],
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
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let browser: Browser;
let script: string;
/** La feuille du SDK, que `main.tsx` importe avant celle de l'app : la page `/bot` en dépend. */
let sdk: string;
let police: Buffer;
beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  sdk = readFileSync(
    Bun.resolveSync("@copilotkit/react-core/v2/styles.css", APP),
    "utf8",
  );
  police = readFileSync(join(APP, "src", "assets", "fonts", "dm-sans.woff2"));
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });
});
afterAll(async () => {
  await browser?.close();
});

/** Les feuilles déjà compilées : deux pages de mêmes classes ont la même. */
const feuilles = new Map<string, Promise<string>>();

/** La feuille de style de l'app pour les classes que la page porte maintenant. */
async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  const cle = classes.sort().join(" ");
  const feuille = feuilles.get(cle) ?? stylesheet(classes);
  feuilles.set(cle, feuille);
  await page.addStyleTag({ content: await feuille });
  // Dans un sujet et dans un groupe, les tableaux se mesurent dans la police de l'app. Sur la page d'un
  // collègue IA, la feuille du SDK met celle du système : les largeurs y dépendent de la machine.
  const polices = await page.evaluate(async () => {
    const chargees = await document.fonts.load("14px 'DM Sans'");
    await document.fonts.ready;
    await new Promise((fini) =>
      requestAnimationFrame(() => requestAnimationFrame(fini)),
    );
    return chargees.length;
  });
  expect(polices).toBeGreaterThan(0);
}

async function ouvrir(
  vue: (typeof VUES)[number],
  ecran: keyof typeof ECRANS,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const page = await browser.newPage({ viewport: ECRANS[ecran] });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script type="module" src="/tableau.js"></script></body></html>',
      });
    if (path === "/tableau.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // La police de l'app : la largeur des mots décide de celle des colonnes.
    if (path.endsWith("/dm-sans.woff2"))
      return route.fulfill({ contentType: "font/woff2", body: police });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?lang=fr&vue=${vue}&theme=${theme}`);
  await page.locator("table").nth(VISAS).waitFor({ timeout: 8000 });
  await page.addStyleTag({ content: sdk });
  await style(page);
  return page;
}

const cadreDe = (page: Page, tableau: number) =>
  page.locator(".conversation-reply table").nth(tableau).locator("xpath=..");

async function photo(cible: Page | Locator, nom: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await cible.screenshot({ path: join(shots, `${nom}.png`) });
}

/**
 * Les mots d'un tableau qui occupent plus d'une ligne. Un mot est une suite de lettres : « L2121-7 » ou
 * « --> » se coupent à leur tiret, comme partout.
 */
const motsCoupes = (tableau: Locator) =>
  tableau.evaluate((element) => {
    const coupes: string[] = [];
    let lus = 0;
    for (const cellule of element.querySelectorAll("th, td")) {
      const textes = document.createTreeWalker(cellule, NodeFilter.SHOW_TEXT);
      for (let texte = textes.nextNode(); texte; texte = textes.nextNode())
        for (const mot of (texte.textContent ?? "").matchAll(/\p{L}+/gu)) {
          lus += 1;
          const plage = document.createRange();
          plage.setStart(texte, mot.index);
          plage.setEnd(texte, mot.index + mot[0].length);
          const lignes = new Set(
            [...plage.getClientRects()].map(({ top }) => Math.round(top)),
          );
          if (lignes.size !== 1) coupes.push(mot[0]);
        }
    }
    return { lus, coupes };
  });

/** La dernière colonne et la dernière ligne sont-elles entières dans le cadre, là où en est le défilement ? */
const enVue = (cadre: Locator) =>
  cadre.evaluate((element) => {
    const boite = element.getBoundingClientRect();
    const derniere = element
      .querySelector("tbody tr:last-child > :last-child")
      ?.getBoundingClientRect();
    if (!derniere) throw new Error("tableau sans cellule");
    const droite = boite.left + element.clientLeft + element.clientWidth;
    const bas = boite.top + element.clientTop + element.clientHeight;
    return {
      colonne: derniere.left >= boite.left && derniere.right <= droite + 1,
      ligne: derniere.top >= boite.top && derniere.bottom <= bas + 1,
    };
  });

/** Attend la fin du défilement, qui est animé : vrai si ce bout du tableau est atteint. */
const auBout = (cadre: Locator, bout: "droite" | "gauche" | "bas") =>
  cadre.evaluate(async (element, bout) => {
    const fini = () =>
      bout === "gauche"
        ? element.scrollLeft === 0
        : bout === "droite"
          ? element.scrollLeft + element.clientWidth >= element.scrollWidth - 1
          : element.scrollTop + element.clientHeight >=
            element.scrollHeight - 1;
    for (let essai = 0; essai < 100 && !fini(); essai += 1)
      await new Promise((suite) => setTimeout(suite, 20));
    return fini();
  }, bout);

/**
 * L'ombre qui dit qu'il y a une suite : de combien le milieu d'un bord du cadre est plus sombre que le fond
 * juste avant elle. À chaque distance du bord, le pixel le plus clair d'une bande de 40 px le long de ce
 * bord, pour ne pas prendre une lettre pour l'ombre. Négatif en sombre, où l'ombre éclaircit.
 */
async function ombre(
  page: Page,
  cadre: Locator,
  bord: "droite" | "bas",
): Promise<number> {
  await cadre.scrollIntoViewIfNeeded();
  const image = (await cadre.screenshot()).toString("base64");
  return page.evaluate(
    async ({ image, bord }) => {
      const vue = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${image}`)).blob(),
      );
      const toile = new OffscreenCanvas(vue.width, vue.height);
      const dessin = toile.getContext("2d");
      if (!dessin) throw new Error("toile absente");
      dessin.drawImage(vue, 0, 0);
      // Sur un thème clair, une lettre assombrit ; sur un thème sombre, elle éclaircit.
      const sombre = document.documentElement.classList.contains("dark");
      const clarte = (duBord: number) => {
        const bande =
          bord === "droite"
            ? dessin.getImageData(
                vue.width - duBord,
                Math.round(vue.height / 2) - 20,
                1,
                40,
              )
            : dessin.getImageData(
                Math.round(vue.width / 2) - 20,
                vue.height - duBord,
                40,
                1,
              );
        const clartes: number[] = [];
        for (let octet = 0; octet < bande.data.length; octet += 4)
          clartes.push(
            (bande.data[octet] ?? 0) +
              (bande.data[octet + 1] ?? 0) +
              (bande.data[octet + 2] ?? 0),
          );
        return sombre ? Math.min(...clartes) : Math.max(...clartes);
      };
      // À 5 px : en deçà, la bordure et l'anneau de focus.
      return clarte(15) - clarte(5);
    },
    { image, bord },
  );
}

describe.skipIf(!asked)("les tableaux d'une réponse", () => {
  for (const vue of VUES)
    for (const ecran of ["bureau", "telephone"] as const)
      describe(`${vue}, ${ecran}`, () => {
        // Une page pour les quatre essais, qui ne font que la lire et la faire défiler.
        let page: Page;
        beforeAll(async () => {
          page = await ouvrir(vue, ecran);
        }, 60_000);
        afterAll(async () => {
          await page?.close();
        });

        test("un mot ordinaire tient sur une ligne", async () => {
          for (const numero of [ECHEANCES, VISAS]) {
            const tableau = page.locator("table").nth(numero);
            const { lus, coupes } = await motsCoupes(tableau);
            expect(coupes).toEqual([]);
            expect(lus).toBeGreaterThan(20);
          }
          // Les mots de la carte sont bien là, et lus.
          const echeances = page.locator("table").nth(ECHEANCES);
          expect(await echeances.locator("td").first().textContent()).toBe(
            "Maëlle",
          );
          expect(
            await echeances
              .locator("tr")
              .last()
              .locator("td")
              .first()
              .innerText(),
          ).toBe("À confirmer");
          await cadreDe(page, ECHEANCES).scrollIntoViewIfNeeded();
          await photo(page, `${vue}-${ecran}`);
        }, 60_000);

        test("une longue adresse n'élargit ni la conversation ni sa colonne au-delà du cadre", async () => {
          const mesures = await page.evaluate(() => ({
            page: document.documentElement.scrollWidth - window.innerWidth,
            // Un parent qui rogne (`overflow: hidden`) cacherait un débordement : on le cherche dans la réponse.
            reponses: [...document.querySelectorAll(".conversation-reply")].map(
              (reponse) => ({
                deborde: reponse.scrollWidth - reponse.clientWidth,
                dansLEcran:
                  reponse.getBoundingClientRect().right <= window.innerWidth,
              }),
            ),
          }));
          expect(mesures.page).toBeLessThanOrEqual(0);
          expect(mesures.reponses.length).toBeGreaterThan(0);
          for (const { deborde, dansLEcran } of mesures.reponses) {
            expect(deborde).toBeLessThanOrEqual(0);
            expect(dansLEcran).toBe(true);
          }
          // Dans une cellule, l'adresse et l'empreinte passent à la ligne : chacune se lit sans défiler.
          const cadre = cadreDe(page, PIECES);
          const cellules = await cadre.evaluate((element) =>
            [...element.querySelectorAll("tbody td")]
              .slice(1)
              .map((cellule) => {
                const texte = document.createRange();
                texte.selectNodeContents(cellule);
                return {
                  tient: cellule.clientWidth < element.clientWidth,
                  dedans:
                    texte.getBoundingClientRect().right <=
                    cellule.getBoundingClientRect().right,
                };
              }),
          );
          expect(cellules).toEqual([
            { tient: true, dedans: true },
            { tient: true, dedans: true },
          ]);
          await cadre.scrollIntoViewIfNeeded();
          await photo(page, `${vue}-${ecran}-adresse`);
        }, 60_000);

        test("la dernière colonne et la dernière ligne s'atteignent, et une ombre dit la suite", async () => {
          const cadre = cadreDe(page, ECHEANCES);
          expect(await enVue(cadre)).toEqual({ colonne: false, ligne: false });
          expect(await ombre(page, cadre, "droite")).toBeGreaterThan(15);
          expect(await ombre(page, cadre, "bas")).toBeGreaterThan(15);

          // Au clavier : du dernier bouton du tableau, Tab mène au cadre, et les flèches le font défiler.
          await cadre
            .locator("xpath=..")
            .getByTitle("Afficher en plein écran")
            .focus();
          await page.keyboard.press("Tab");
          expect(
            await cadre.evaluate((element) => ({
              focus: element === document.activeElement,
              role: element.getAttribute("role"),
              nom: element.getAttribute("aria-label"),
              // Ce que Safari demande pour donner le focus à un cadre qui défile.
              tabindex: element.getAttribute("tabindex"),
            })),
          ).toEqual({
            focus: true,
            role: "region",
            nom: "Tableau « Qui, Quoi, Pour quand, Repère horaire (source : littoral.vt… », faites défiler pour voir la suite",
            tabindex: "0",
          });
          // L'anneau tient dans le cadre : la bulle de la réponse rogne ce qui en sort.
          expect(
            await cadre.evaluate((element) => {
              const { outlineStyle, outlineWidth, outlineOffset } =
                getComputedStyle(element);
              return (
                outlineStyle === "solid" &&
                Number.parseFloat(outlineWidth) >= 2 &&
                Number.parseFloat(outlineWidth) +
                  Number.parseFloat(outlineOffset) <=
                  0
              );
            }),
          ).toBe(true);
          await photo(page, `${vue}-${ecran}-clavier`);
          for (let fois = 0; fois < 15; fois += 1)
            await page.keyboard.press("ArrowRight");
          expect(await auBout(cadre, "droite")).toBe(true);
          for (let fois = 0; fois < 5; fois += 1)
            await page.keyboard.press("ArrowDown");
          expect(await auBout(cadre, "bas")).toBe(true);
          expect(await enVue(cadre)).toEqual({ colonne: true, ligne: true });
          expect(Math.abs(await ombre(page, cadre, "droite"))).toBeLessThan(5);
          expect(Math.abs(await ombre(page, cadre, "bas"))).toBeLessThan(5);

          // À la molette ou au pavé tactile, d'un bout à l'autre.
          await cadre.hover();
          await page.mouse.wheel(-2000, 0);
          expect(await auBout(cadre, "gauche")).toBe(true);
          expect((await enVue(cadre)).colonne).toBe(false);
          await page.mouse.wheel(2000, 0);
          expect(await auBout(cadre, "droite")).toBe(true);
          expect((await enVue(cadre)).colonne).toBe(true);
        }, 60_000);

        test("un clic dans une case laisse le focus au fil, et le tableau reste un arrêt de tabulation", async () => {
          const cadre = cadreDe(page, ECHEANCES);
          await page.evaluate(() => {
            if (document.activeElement instanceof HTMLElement)
              document.activeElement.blur();
          });
          await cadre.locator("td").first().click();
          // Une carte de décision n'écoute les chiffres que si le fil ou la page a le focus.
          expect(
            await cadre.evaluate(
              (element) =>
                document.activeElement === document.body ||
                (document.activeElement !== element &&
                  document.activeElement?.contains(element) === true),
            ),
          ).toBe(true);
          await page.waitForFunction(
            (numero) =>
              document
                .querySelectorAll("table")
                [numero]?.parentElement?.getAttribute("tabindex") === "0",
            ECHEANCES,
            { timeout: 5000 },
          );
        }, 60_000);

        test("la mention d'un lien tient dans sa cellule, mots entiers", async () => {
          const cadre = cadreDe(page, VISAS);
          const mentions = await cadre.evaluate((element) =>
            [...element.querySelectorAll("input")].map((mention) => {
              const cellule = mention.closest("td")?.getBoundingClientRect();
              const boite = mention.getBoundingClientRect();
              // Le texte d'un `<input>` ne se mesure pas : son mot le plus long se mesure à côté.
              const style = getComputedStyle(mention);
              const mot = document.createElement("span");
              mot.style.cssText = "position: absolute; white-space: nowrap";
              mot.style.font = style.font;
              document.body.append(mot);
              const plusLong = Math.max(
                ...mention.value.split(/\s+/).map((texte) => {
                  mot.textContent = texte;
                  return mot.getBoundingClientRect().width;
                }),
              );
              mot.remove();
              return {
                mots: mention.value,
                dedans:
                  cellule !== undefined &&
                  boite.left >= cellule.left &&
                  boite.right <= cellule.right,
                entiers:
                  plusLong <=
                  mention.clientWidth -
                    Number.parseFloat(style.paddingLeft) -
                    Number.parseFloat(style.paddingRight) +
                    0.5,
              };
            }),
          );
          expect(mentions).toEqual([
            { mots: "Lu à la source", dedans: true, entiers: true },
            {
              mots: "Référence vérifiée · cette version prend fin le 1er janvier 2028 · nota à lire",
              dedans: true,
              entiers: true,
            },
          ]);
          await cadre.scrollIntoViewIfNeeded();
          await photo(cadre, `${vue}-${ecran}-mention`);
        }, 60_000);

        test("le nom d'un document lié se lit en entier dans sa case", async () => {
          const cadre = cadreDe(page, DOCUMENTS);
          await cadre.scrollIntoViewIfNeeded();
          await photo(cadre, `${vue}-${ecran}-document`);
          const noms = await cadre.evaluate((element) =>
            [...element.querySelectorAll("td a")].map((lien) => {
              const nom = lien.querySelector("span");
              const cellule = lien.closest("td")?.getBoundingClientRect();
              if (!nom || !cellule) throw new Error("pastille sans nom");
              return {
                nom: nom.textContent,
                cache: nom.scrollWidth - nom.clientWidth,
                dedans: lien.getBoundingClientRect().right <= cellule.right,
              };
            }),
          );
          expect(noms).toEqual([
            {
              nom: "Compte rendu du conseil municipal du 21 décembre 2026",
              cache: 0,
              dedans: true,
            },
            {
              nom: "Compte rendu du conseil municipal du 14 novembre 2026",
              cache: 0,
              dedans: true,
            },
          ]);
        }, 60_000);
      });

  test("un tableau qui tient dans son cadre n'est ni un arrêt de tabulation ni ombré", async () => {
    const page = await ouvrir("sujet", "bureau");
    try {
      const cadre = cadreDe(page, VISAS);
      const attributs = () =>
        cadre.evaluate((element) => ({
          defile: element.scrollWidth > element.clientWidth,
          tabindex: element.getAttribute("tabindex"),
          role: element.getAttribute("role"),
          nom: element.getAttribute("aria-label"),
        }));
      expect(await attributs()).toEqual({
        defile: false,
        tabindex: null,
        role: null,
        nom: null,
      });
      expect(Math.abs(await ombre(page, cadre, "droite"))).toBeLessThan(5);
      expect(Math.abs(await ombre(page, cadre, "bas"))).toBeLessThan(5);
      // La fenêtre rétrécit : le tableau dépasse, et le cadre devient un arrêt ; puis elle s'élargit.
      await page.setViewportSize(ECRANS.telephone);
      await page.waitForFunction(
        (numero) =>
          document
            .querySelectorAll("table")
            [numero]?.parentElement?.getAttribute("role") === "region",
        VISAS,
        { timeout: 5000 },
      );
      expect(await attributs()).toEqual({
        defile: true,
        tabindex: "0",
        role: "region",
        nom: "Tableau « Visa, Référence, Objet, Suite », faites défiler pour voir la suite",
      });
      await page.setViewportSize(ECRANS.bureau);
      await page.waitForFunction(
        (numero) =>
          !document
            .querySelectorAll("table")
            [numero]?.parentElement?.hasAttribute("tabindex"),
        VISAS,
        { timeout: 5000 },
      );
      expect((await attributs()).role).toBeNull();
    } finally {
      await page.close();
    }
  }, 60_000);

  test("l'ombre se voit aussi en sombre", async () => {
    const page = await ouvrir("sujet", "telephone", "dark");
    try {
      const cadre = cadreDe(page, ECHEANCES);
      await cadre.scrollIntoViewIfNeeded();
      await photo(page, "sujet-telephone-sombre");
      expect(await ombre(page, cadre, "droite")).toBeLessThan(-15);
      expect(await ombre(page, cadre, "bas")).toBeLessThan(-15);
      await cadre.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      expect(Math.abs(await ombre(page, cadre, "droite"))).toBeLessThan(5);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("en plein écran, les mots restent entiers et la dernière colonne s'atteint", async () => {
    for (const ecran of ["bureau", "telephone"] as const) {
      const page = await ouvrir("sujet", ecran);
      try {
        await cadreDe(page, ECHEANCES)
          .locator("xpath=..")
          .getByTitle("Afficher en plein écran")
          .click();
        const dialogue = page.getByRole("dialog", {
          name: "Afficher en plein écran",
        });
        await dialogue.waitFor({ timeout: 4000 });
        await style(page);
        const tableau = dialogue.locator("table");
        expect((await motsCoupes(tableau)).coupes).toEqual([]);
        const cadre = tableau.locator("xpath=..");
        await photo(page, `plein-ecran-${ecran}`);
        await cadre.hover();
        await page.mouse.wheel(2000, 0);
        expect(await auBout(cadre, "droite")).toBe(true);
        expect((await enVue(cadre)).colonne).toBe(true);
        await page.keyboard.press("Escape");
        await dialogue.waitFor({ state: "detached", timeout: 4000 });
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("en plein écran, Échap ferme encore un long tableau après un clic dans une case", async () => {
    for (const ecran of ["bureau", "telephone"] as const) {
      const page = await ouvrir("sujet", ecran);
      try {
        await cadreDe(page, LONG)
          .locator("xpath=..")
          .getByTitle("Afficher en plein écran")
          .click();
        const dialogue = page.getByRole("dialog", {
          name: "Afficher en plein écran",
        });
        await dialogue.waitFor({ timeout: 4000 });
        await style(page);
        const cadre = dialogue.locator("table").locator("xpath=..");
        // Il défile, donc il est un arrêt de tabulation : le clic ne doit pas lui donner le focus.
        expect((await enVue(cadre)).ligne).toBe(false);
        await dialogue.locator("td").nth(1).click();
        await page.keyboard.press("Escape");
        await dialogue.waitFor({ state: "detached", timeout: 4000 });
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  /** Ce qui fait du cadre qui défile une zone nommée, dans l'ordre de tabulation. */
  const arret = (cadre: Locator) =>
    cadre.evaluate((element) => ({
      tabindex: element.getAttribute("tabindex"),
      role: element.getAttribute("role"),
      nom: element.getAttribute("aria-label"),
    }));
  const ARRET_DU_LONG = {
    tabindex: "0",
    role: "region",
    nom: "Tableau « Numéro, Décision », faites défiler pour voir la suite",
  };
  const aLeFocus = (cible: Locator) =>
    cible.evaluate((element) => element === document.activeElement);
  /** Le clic efface l'arrêt le temps du geste : on attend qu'il revienne. */
  const arretRevenu = (cadre: Locator) =>
    cadre.and(cadre.page().locator('[tabindex="0"]')).waitFor({
      timeout: 5000,
    });

  test("un clic reprend le focus au tableau atteint au clavier, qui reste un arrêt de tabulation (#1826)", async () => {
    const page = await ouvrir("sujet", "bureau");
    try {
      const cadre = cadreDe(page, LONG);
      await cadre
        .locator("xpath=..")
        .getByTitle("Afficher en plein écran")
        .focus();
      await page.keyboard.press("Tab");
      expect(await aLeFocus(cadre)).toBe(true);
      await cadre.locator("td:visible").nth(1).click();
      expect(await aLeFocus(cadre)).toBe(false);
      await arretRevenu(cadre);
      expect(await arret(cadre)).toEqual(ARRET_DU_LONG);
    } finally {
      await page.close();
    }
  }, 60_000);

  const boutonDuPleinEcran = (page: Page, tableau: number) =>
    cadreDe(page, tableau)
      .locator("xpath=..")
      .getByTitle("Afficher en plein écran");
  /** Où est le focus : dans la fenêtre, sur la page derrière, ou nulle part (la barre du navigateur). */
  const lieuDuFocus = (page: Page) =>
    page.evaluate(() => {
      const actif = document.activeElement;
      if (!actif || actif === document.body) return "nulle part";
      const fenetre = document.querySelector('[role="dialog"]');
      if (!fenetre?.contains(actif)) return "derrière";
      return actif === fenetre
        ? "fenêtre"
        : (actif.getAttribute("title") ??
            actif.getAttribute("role") ??
            actif.tagName);
    });

  test("en plein écran, au clavier seul, Échap ferme d'où que vienne le focus, qui revient au bouton (#1828)", async () => {
    for (const vue of VUES) {
      const page = await ouvrir(vue, "bureau");
      try {
        const bouton = boutonDuPleinEcran(page, LONG);
        const dialogue = page.getByRole("dialog", {
          name: "Afficher en plein écran",
        });
        for (const arretVoulu of [
          "fenêtre",
          "Copier le tableau",
          "Télécharger le tableau",
          "Quitter le plein écran",
          "region",
        ]) {
          await bouton.focus();
          await page.keyboard.press("Enter");
          await dialogue.waitFor({ timeout: 4000 });
          // La mise en page du plein écran, sans quoi le tableau ne défile pas : pas d'arrêt.
          await style(page);
          for (
            let fois = 0;
            fois < 10 && (await lieuDuFocus(page)) !== arretVoulu;
            fois += 1
          )
            await page.keyboard.press("Tab");
          expect(await lieuDuFocus(page)).toBe(arretVoulu);
          await page.keyboard.press("Escape");
          await dialogue.waitFor({ state: "detached", timeout: 4000 });
          expect(await aLeFocus(bouton)).toBe(true);
          expect(await page.locator("body > [inert]").count()).toBe(0);
        }
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("en plein écran, Tab et Maj+Tab n'atteignent rien de la page derrière (#1828)", async () => {
    const page = await ouvrir("sujet", "bureau");
    try {
      await boutonDuPleinEcran(page, LONG).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").waitFor({ timeout: 4000 });
      await style(page);
      for (const touche of ["Tab", "Shift+Tab"]) {
        const lieux: string[] = [];
        for (let fois = 0; fois < 14; fois += 1) {
          await page.keyboard.press(touche);
          lieux.push(await lieuDuFocus(page));
        }
        expect(lieux).not.toContain("derrière");
        // Le tour revient dans la fenêtre : chaque arrêt y est, et plus d'une fois.
        for (const arretVoulu of ["Quitter le plein écran", "region"])
          expect(
            lieux.filter((lieu) => lieu === arretVoulu).length,
          ).toBeGreaterThan(1);
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Échap ne ferme que le plein écran, pas ce qui l'écoute derrière (#1828)", async () => {
    const page = await ouvrir("sujet", "bureau");
    try {
      await page.evaluate(() => {
        document.addEventListener("keydown", (event) => {
          if (event.key === "Escape")
            document.documentElement.dataset.echap = "entendu";
        });
      });
      const dialogue = page.getByRole("dialog");
      await boutonDuPleinEcran(page, LONG).click();
      await dialogue.waitFor({ timeout: 4000 });
      await page.keyboard.press("Escape");
      await dialogue.waitFor({ state: "detached", timeout: 4000 });
      const entendu = () =>
        page.evaluate(() => document.documentElement.dataset.echap ?? null);
      expect(await entendu()).toBeNull();
      // Fermé, il rend la touche à la page.
      await page.keyboard.press("Escape");
      expect(await entendu()).toBe("entendu");
    } finally {
      await page.close();
    }
  }, 60_000);

  test("en plein écran, Échap ferme un tableau atteint avec Tab puis cliqué (#1826)", async () => {
    for (const ecran of ["bureau", "telephone"] as const) {
      const page = await ouvrir("sujet", ecran);
      try {
        // Le plein écran s'ouvre au clavier, et Tab y mène jusqu'au tableau.
        await cadreDe(page, LONG)
          .locator("xpath=..")
          .getByTitle("Afficher en plein écran")
          .focus();
        await page.keyboard.press("Enter");
        const dialogue = page.getByRole("dialog", {
          name: "Afficher en plein écran",
        });
        await dialogue.waitFor({ timeout: 4000 });
        await style(page);
        const cadre = dialogue.locator("table").locator("xpath=..");
        for (let fois = 0; fois < 20 && !(await aLeFocus(cadre)); fois += 1)
          await page.keyboard.press("Tab");
        expect(await aLeFocus(cadre)).toBe(true);
        expect(await arret(cadre)).toEqual(ARRET_DU_LONG);
        await page.keyboard.press("ArrowDown");
        await page.waitForFunction(
          () =>
            (document.querySelector('[role="dialog"] table')?.parentElement
              ?.scrollTop ?? 0) > 0,
          undefined,
          { timeout: 5000 },
        );

        // La huitième ligne est en vue, avant comme après le défilement.
        await cadre.locator("td").nth(15).click();
        await arretRevenu(cadre);
        expect(await arret(cadre)).toEqual(ARRET_DU_LONG);
        await page.keyboard.press("Escape");
        await dialogue.waitFor({ state: "detached", timeout: 4000 });
        // Le focus revient au bouton qui a ouvert le plein écran (#1828).
        expect(await aLeFocus(boutonDuPleinEcran(page, LONG))).toBe(true);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("le fichier CSV garde le texte du modèle, sans mention ni nom de zone", async () => {
    const page = await ouvrir("sujet", "telephone");
    try {
      const csv: string[] = [];
      for (const numero of [ECHEANCES, VISAS]) {
        const boutons = cadreDe(page, numero).locator("xpath=..");
        await boutons.getByTitle("Télécharger le tableau").first().click();
        const [fichier] = await Promise.all([
          page.waitForEvent("download"),
          boutons.getByTitle("Télécharger le tableau en CSV").click(),
        ]);
        csv.push(readFileSync(await fichier.path(), "utf8"));
      }
      expect(csv).toEqual([
        [
          `${MARQUE}Qui,Quoi,Pour quand,Repère horaire (source : littoral.vtt)`,
          'Maëlle,Transmettre la nouvelle grille horaire,"Demain avant midi, soit le mardi 22 décembre 2026 avant 12 h",00:02:12.000 --> 00:02:35.000',
          "Idriss,Vérifier les horaires de correspondance,À confirmer — la date n'a pas été fixée,00:01:08.000 --> 00:01:36.000",
          "À confirmer,Valider l'extrait du compte rendu destiné à Zoé,À confirmer — aucune échéance n'est précisée,00:01:36.000 --> 00:02:12.000",
        ].join("\n"),
        [
          `${MARQUE}Visa,Référence,Objet,Suite`,
          "Premier,article L2121-7,Convocation du conseil municipal par le maire de la commune,Transmettre au secrétariat général avant la prochaine séance",
          "Second,R123-11,Composition du dossier,Relire",
        ].join("\n"),
      ]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
