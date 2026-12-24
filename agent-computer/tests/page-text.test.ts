// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { fermerEnfant } from "../../tests/support/fermer-enfant";
import { reservePort } from "../../tests/support/reserved-port";
import { hasText, pageText } from "../src/page-text";

/**
 * Escouade (#1968) : le texte d'une page se lit séparé comme la personne le voit, même quand le HTML n'a
 * aucune espace entre ses balises. « Lot 1 », « 12 » et « 450 € » se lisaient « Lot 112450 € ».
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/page-text.test.ts
 */
const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";
const HIDDEN = [{ selector: "[data-secret]", instead: "[masqué]" }];
let browser: Browser;
let page: Page;

beforeAll(async () => {
  if (!asked) return;
  const { chromium } = await import("playwright");
  browser = await chromium.launch({ channel: "chromium" });
  page = await browser.newPage();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

async function read(html: string, enough = 12_000) {
  await page.setContent(html);
  return page.evaluate(pageText, { hidden: HIDDEN, enough });
}

describe.skipIf(!asked)("le texte d'une page", () => {
  test.each([
    [
      "les cellules d'un tableau",
      "<table><tr><td>Lot</td><td>Quantité</td><td>Montant</td></tr><tr><td>Lot 1</td><td>12</td><td>450 €</td></tr></table>",
      "Lot\tQuantité\tMontant\nLot 1\t12\t450 €",
    ],
    [
      "les paragraphes",
      "<p>Report au 12.</p><p>45 présents</p>",
      "Report au 12.\n\n45 présents",
    ],
    [
      "une liste et un titre",
      "<h1>Actions</h1><ul><li>Devis</li><li>Relance</li></ul>",
      "Actions\nDevis\nRelance",
    ],
    [
      "des cartes empilées, texte dans une balise",
      "<style>a{display:inline-block;width:100%}</style><a><span>12</span></a><a><span>450 €</span></a>",
      "12 450 €",
    ],
    [
      "des cartes empilées aux lignes serrées",
      "<style>a{display:inline-block;width:100%;line-height:1}</style><a><span>12</span></a><a><span>450 €</span></a>",
      "12 450 €",
    ],
    [
      "deux textes de part et d'autre d'une image sur sa ligne",
      "<div style=width:60px><span>12</span><img style=width:60px;height:9px><span>450</span></div>",
      "12 450",
    ],
    [
      "des cases dans une colonne étroite",
      "<div style=width:45px><input type=checkbox><b>Un</b><input type=checkbox><b>Deux</b></div>",
      "Un Deux",
    ],
    [
      "un mot coupé à la ligne, et un exposant",
      "<div style=width:40px;word-break:break-all><b>abcdefgh</b><i>ijklmnop</i></div><div>45 m<sup>2</sup></div>",
      "abcdefghijklmnop\n45 m2",
    ],
    ["deux sauts de ligne", "un<br><br>deux<br>trois", "un\n\ndeux\ntrois"],
    [
      "ce qu'une vidéo dit aux vieux navigateurs",
      "<p>un</p><video>Installez autre chose</video><canvas>graphique</canvas>",
      "un",
    ],
    [
      "des blancs gardés entre des blocs",
      "<div style='display:flex;white-space:pre-line'>\n\n<b>1</b>\n\n<b>2</b>\n</div>",
      "1\n2",
    ],
    [
      "un tableau fait de blocs",
      "<div style=display:flex><span>12</span><span>450</span></div><div style=display:grid><b>3</b><b>4</b></div>",
      "12\n450\n3\n4",
    ],
    [
      "deux étiquettes que la page écarte",
      "<span>Lot</span><span style=margin-left:9px>12</span>",
      "Lot 12",
    ],
    ["deux boutons", "<button>Un</button><button>Deux</button>", "Un Deux"],
    [
      "un retour à la ligne",
      "12 rue Haute<br>75001 Paris",
      "12 rue Haute\n75001 Paris",
    ],
    // Ce que la page ne sépare pas reste d'un tenant.
    [
      "un mot ou un nombre en deux couleurs",
      "<b>1</b><i>2</i> et <b>comp</b>te",
      "12 et compte",
    ],
    [
      "des blancs du source",
      "<p>\n  Un   mot\n  <b>gras</b> ,\n</p>",
      "Un mot gras ,",
    ],
    ["un texte préformaté", "<pre>a\n  b</pre>", "a\n  b"],
    [
      "ce qui est plus bas que l'écran",
      "<p>a</p><div style=height:3000px></div><div style=content-visibility:auto><p>loin</p></div>",
      "a\n\nloin",
    ],
    [
      "un composant : ce qu'on y place, comme avant, pas son intérieur",
      "<x-c><b>dedans</b></x-c><script>document.querySelector('x-c').attachShadow({mode:'open'}).innerHTML='<p>avant</p><slot></slot>'</script>",
      "dedans",
    ],
    [
      "une espace insécable au bord d'un texte",
      "Quantité : 12&nbsp;<b>450 €</b>",
      "Quantité : 12\u00a0450 €",
    ],
    [
      "des cellules vides, dont le coin",
      "<table><tr><td></td><td>Quantité</td><td>Montant</td></tr><tr><td>Lot 1</td><td></td><td>450 €</td></tr><tr><td colspan=2>Total</td><td>450 €</td></tr></table>",
      "\tQuantité\tMontant\nLot 1\t\t450 €\nTotal\t\t450 €",
    ],
    [
      "des blocs dans une cellule",
      "<table><tr><td><div>Lot 1</div></td><td><p>12</p><p>13</p></td><td><div>450 €</div></td></tr></table><p>fin</p>",
      "Lot 1\t12\n\n13\t450 €\n\nfin",
    ],
    [
      "deux textes qu'une image ou une case sépare",
      "<div>12<img width=20 height=9>450 €</div><div><input type=radio>Oui<input type=radio>Non</div>",
      "12 450 €\nOui Non",
    ],
    [
      "deux étiquettes de droite à gauche",
      "<div dir=rtl><span>אב</span><span style=margin-right:9px>גד</span></div>",
      "אב גד",
    ],
    [
      "un mot coupé à la ligne",
      "<div style=width:3em;word-break:break-all><span>adresse</span><b>suite</b></div>",
      "adressesuite",
    ],
    [
      "une page qui a son propre Text, et un champ nommé « matches »",
      "<script>window.Text = class {}; window.Element = class {}</script><form><input name=matches><input name=childNodes>Nom</form>",
      "Nom",
    ],
    [
      "une page qui a son propre Range, et une image nommée « createRange »",
      "<script>window.Range = class {}</script><img name=createRange><i style=margin-right:9px>1</i><b>2</b>",
      "1 2",
    ],
    [
      "un grand nombre et une petite unité",
      "<h1 style=font-size:36px>12<small style=font-size:12px;margin-left:8px>450 €</small></h1>",
      "12 450 €",
    ],
    [
      "une liste ouverte",
      "<select multiple><option>Un</option><option selected>Deux</option></select>",
      "Un\nDeux",
    ],
    [
      "un passage replié",
      "<details>nu<summary>Titre</summary>corps<p>suite</p></details><details open><summary>Ouvert</summary>lu</details>",
      "Titre\nOuvert\nlu",
    ],
    [
      "sans script, style, dessin ni valeur de champ",
      "<style>p{}</style><p>a</p><svg><text y=9>axe</text></svg><textarea>défaut</textarea><noscript>ns</noscript><script>1</script>",
      "a",
    ],
    [
      "le choix d'une liste, sauf masquée",
      "<label>Statut <select><option>En cours</option><option selected>Fini</option></select></label>fin <select data-secret><option>x</option></select>",
      "Statut Fini fin",
    ],
  ])("%s", async (_cas, html, text) => {
    expect(await read(html)).toBe(text);
  });

  test("une zone d'édition masquée dit qu'elle est remplie, pas de quoi, et ne colle pas à ses voisins", async () => {
    expect(
      await read(
        "Code<span contenteditable data-secret><b>123</b>456</span>valide",
      ),
    ).toBe("Code [masqué] valide");
  });

  test("une page d'images et de scripts n'a pas de texte à attendre", async () => {
    await page.setContent("<img><script>let a = 1</script>");
    expect(await page.evaluate(hasText)).toBe(false);
    await page.setContent("<p hidden>bientôt</p>");
    expect(await page.evaluate(hasText)).toBe(true);
  });

  test("lire ne change pas la page", async () => {
    await page.setContent("<table><tr><td>a</td><td>b</td></tr></table>");
    const changes = await page.evaluate(
      async ([source, hidden]) => {
        const seen: unknown[] = [];
        const watch = new MutationObserver((each) => seen.push(...each));
        watch.observe(document, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        // biome-ignore lint/security/noGlobalEval: la fonction même que l'ordinateur envoie à la page.
        eval(`(${source})`)({ hidden, enough: 100 });
        await new Promise((resolve) => setTimeout(resolve, 20));
        return seen.length;
      },
      [pageText.toString(), HIDDEN] as const,
    );
    expect(changes).toBe(0);
  });

  test("une page immense s'arrête de se lire", async () => {
    const text = await read("<p>mot</p>".repeat(60_000), 1_000);
    expect(text.length).toBeGreaterThan(1_000);
    expect(text.length).toBeLessThan(1_100);
  }, 20_000);
});

/** À travers le vrai processus de l'ordinateur : ce que rendent l'ouverture d'une page et sa lecture. */
describe.skipIf(!asked)("ce que l'ordinateur rend d'une page", () => {
  const TOKEN = "page-text-token";
  const PAGES: Record<string, string> = {
    "/lot":
      "<title>Lot</title><table><tr><td>Lot 1</td><td>12</td><td>450 €</td></tr></table><p>Report au 12.</p><p>45 présents</p>",
    // Cachée le temps de se dessiner, comme le font bien des sites.
    "/tard":
      "<title>Tard</title><body style=visibility:hidden><p>Prêt</p><script>setTimeout(() => { document.body.style.visibility = 'visible'; }, 400)</script>",
  };
  let root = "";
  let base = "";
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let site: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "page-text-"));
    site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new Response(PAGES[new URL(request.url).pathname] ?? "", {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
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
  }, 30_000);
  afterAll(async () => {
    if (child) await fermerEnfant(child, "l'ordinateur");
    await site?.stop(true);
    if (root) await rm(root, { recursive: true, force: true });
  }, 30_000);

  const call = async (path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      headers: {
        "x-openbot-computer-token": TOKEN,
        "x-openbot-bot-id": "page-text",
        "content-type": "application/json",
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    return (await response.json()) as { text?: string };
  };

  test.each([
    ["/lot", "Lot 1\t12\t450 €\n\nReport au 12.\n\n45 présents"],
    ["/tard", "Prêt"],
  ])(
    "%s",
    async (path, text) => {
      const url = `http://127.0.0.1:${site?.port}${path}`;
      expect((await call("/navigate", { url })).text).toBe(text);
      expect((await call("/read")).text).toBe(text);
    },
    20_000,
  );
});
