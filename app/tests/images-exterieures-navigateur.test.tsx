// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  CSP_RAPPORT_SEUL,
  CSP_RAPPORT_SEUL_EN_TETE,
} from "@openbot/shared/csp";
import type { Browser, Page } from "playwright-core";

/**
 * #387, dans un vrai Chromium : une image écrite dans un résultat d'outil ou dans une réponse ne fait
 * partir aucune requête du navigateur de la personne. #433 : ni un composant média d'une interface
 * générée (A2UI).
 *
 * Mesuré avant la correction : chaque image d'un autre hôte, en Markdown comme en HTML, était
 * demandée (avec sa chaîne de requête), et l'image vers l'origine de l'application aussi, même dans
 * une ligne de résultat encore fermée. L'application ne servait aucune politique de sécurité du
 * contenu (CSP) qui l'aurait arrêtée.
 *
 * Les vrais composants, avec leurs réglages, sont rendus par React dans le navigateur, comme l'app
 * les rend (`images-exterieures.fixture.tsx`, construit ici par `Bun.build`). La page est servie
 * depuis `http://app.escouade.test/`. Toute autre requête du navigateur est notée, puis reçoit une
 * image de 1 pixel : rien ne sort de la machine du test. Seule la question du fournisseur du SDK à
 * son runtime (`/api/copilotkit/info`, pour la page `/bot` et l'interface générée) reçoit une
 * réponse vide et n'est pas comptée : ce n'est pas une image.
 *
 * Les images légitimes de l'application, hors du Markdown, se chargent toujours : une pièce jointe
 * envoyée (origine de l'application), une image du composeur (`data:`), le logo d'une application.
 *
 * #433 : la page est servie avec la politique de sécurité du contenu en rapport seul de l'application
 * (`shared/csp.ts`), comme le serveur la sert. Chaque violation qu'elle relève est notée
 * (`securitypolicyviolation`) : sa règle, l'origine refusée, et sa disposition, qui doit rester
 * « report ». Le test dit ainsi ce qu'elle relève, et que rien ne casse : les requêtes du piège
 * partent toujours, et le logo d'une application se charge toujours.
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

/** La page de l'application : la fixture, construite par `bundle`, sous `/images.js`. */
const PAGE =
  '<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/images.js"></script></body></html>';

/**
 * Ce que le runtime répond au fournisseur du SDK (`/api/copilotkit/info`). Sans
 * `openGenerativeUIEnabled` : c'est ce que le serveur répond quand l'interface en HTML est fermée
 * (#490, `generativeUiMiddlewares`, tenu par `server/tests/copilot.test.ts` et
 * `server/tests/copilot-postgres-mode.integration.test.ts`).
 */
const INFO_DU_RUNTIME = {
  version: "fixture",
  agents: {},
  mode: "sse",
  telemetryDisabled: true,
};

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "images-exterieures.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // Le composant `Map` du SDK charge `maplibre-gl` à la demande, et Escouade ne le livre pas : `Map`
    // est retiré du catalogue (`OMITTED_STANDARD_COMPONENTS`), ce module n'est donc jamais demandé.
    external: ["maplibre-gl"],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let browser: Browser;
let script: string;

/**
 * #490 : le réseau du test. Chromium résout chaque nom vers ce serveur, sur la machine du test
 * (`--host-resolver-rules`) : aucune résolution de nom n'en sort. Les vues qui ne passent pas par
 * `page.route` (`ouvrirParLeReseau`) y sont servies, et chaque autre requête y est notée, telle que
 * le navigateur l'a envoyée.
 *
 * #1041 : TOUT NOM, pas seulement `.escouade.test` et `.exterieur.test`. Avant, un autre nom ne se
 * résolvait pas : sa requête échouait sans être comptée, et une vue qui l'aurait fait partir passait
 * pour muette. Elle arrive désormais ici, et compte. Ce que le piège ne voit toujours pas : une
 * adresse IP littérale, que la règle de résolution ne couvre pas et qui partirait au-dehors (aucune
 * fixture n'en écrit), et le contenu d'une requête `https:`, que ce serveur en clair ne sait pas lire
 * (elle échoue sans sortir). Les vues fermées affirment aussi qu'aucune requête n'a échoué, pour ce
 * que Playwright en voit (`echecs`).
 *
 * SANS MANDATAIRE (`--no-proxy-server`). La garde réseau des tests (`server/scripts/test-network-
 * guard.ts`) pointe `HTTP_PROXY` et `HTTPS_PROXY` vers un écouteur qui refuse tout. Chromium hérite
 * de cet environnement, et sous Linux il le lit : sur la CI, la page de l'application recevait ce
 * refus (403) au lieu d'arriver ici. Rien ne sort pour autant, par un nom : chacun se résout vers la
 * boucle locale.
 *
 * POURQUOI. `page.route` ne voit pas tout ce que fait un cadre `sandbox` : Chromium le dessine dans
 * un processus à part, et les premières requêtes de son document (ses images, ses feuilles, ses
 * scripts) partent sans passer par Playwright. Mesuré : sur l'interface en HTML, selon les essais,
 * de 14 à 21 des 23 requêtes du cadre lui échappaient, et partaient résoudre leur nom au-dehors.
 */
let reseau: ReturnType<typeof Bun.serve>;
/**
 * Ce que le serveur du test a reçu depuis la dernière vue ouverte par `ouvrirParLeReseau`, la page
 * de l'application et son runtime compris (`horsDeLApplication` les retire).
 */
let recues: string[] = [];
/**
 * #1041 : les requêtes en échec de la dernière vue ouverte par `ouvrirParLeReseau`, telles que
 * Playwright les voit (pas celles qu'un cadre `sandbox` fait avant lui, voir plus haut).
 */
let echecs: string[] = [];

/**
 * L'adresse que le navigateur a demandée : l'hôte qu'il a nommé (`Host`), puis le chemin et la
 * requête. Lue de `Host`, elle ne dépend pas de la façon dont Bun compose `requete.url` pour un
 * serveur qui écoute `127.0.0.1`.
 */
function adresseDemandee(requete: Request): URL {
  const { pathname, search } = new URL(requete.url);
  return new URL(
    `${pathname}${search}`,
    `http://${requete.headers.get("host") ?? "hote-absent.test"}`,
  );
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  reseau = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(requete) {
      const adresse = adresseDemandee(requete);
      recues.push(`${requete.method} ${adresse.href}`);
      if (adresse.origin === APP && adresse.pathname === "/")
        return new Response(PAGE, {
          headers: {
            "content-type": "text/html",
            [CSP_RAPPORT_SEUL_EN_TETE]: CSP_RAPPORT_SEUL,
          },
        });
      if (adresse.origin === APP && adresse.pathname === "/images.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      if (adresse.origin === APP && adresse.pathname === "/api/copilotkit/info")
        return Response.json(INFO_DU_RUNTIME);
      // #1041 : le composant du banc d'essai et son accord, servis que la vue les ouvre ou non.
      if (
        adresse.origin === APP &&
        adresse.pathname === "/api/sandboxed/published"
      )
        return Response.json({ components: [COMPOSANT_DU_BAC] });
      if (
        adresse.origin === APP &&
        adresse.pathname === "/api/components/for-agent/collegue-essai"
      )
        return Response.json({
          components: [
            { name: COMPOSANT_DU_BAC.name, description: "Une carte." },
          ],
        });
      return new Response(Buffer.from(PNG, "base64"), {
        headers: { "content-type": "image/png" },
      });
    },
  });
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({
    channel: "chromium",
    args: [
      `--host-resolver-rules=MAP * 127.0.0.1:${reseau.port}`,
      "--no-proxy-server",
    ],
  });
});

afterAll(async () => {
  await browser?.close();
  reseau?.stop(true);
});

/** Ce que la politique en rapport seul a relevé : la règle, l'adresse refusée, et la disposition. */
type Violation = { regle: string; adresse: string; disposition: string };

/**
 * Les violations notées dans la page : chaque adresse refusée une fois (Chromium relève deux fois une
 * image chargée à la demande, `loading="lazy"`), sans sa chaîne de requête, triées.
 */
async function violations(page: Page): Promise<Violation[]> {
  const notees = await page.evaluate(
    () =>
      (window as unknown as { __violations: Violation[] }).__violations ?? [],
  );
  const uniques = new Map<string, Violation>();
  for (const violation of notees) {
    const lue = {
      ...violation,
      adresse: violation.adresse.split(/[?#]/)[0] ?? "",
    };
    uniques.set(JSON.stringify(lue), lue);
  }
  return [...uniques.values()].sort((a, b) =>
    `${a.regle} ${a.adresse}`.localeCompare(`${b.regle} ${b.adresse}`),
  );
}

/** Ouvre une vue, et rend chaque requête que le navigateur a faite en dehors de la page elle-même. */
async function ouvrir(
  vue: "defaut" | "a2ui-sdk" | "surfaces" | "temoins",
): Promise<{ page: Page; requetes: string[] }> {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  // Avant tout script de la page : chaque violation de la politique, au moment où elle est relevée.
  await page.addInitScript(() => {
    const notees: Violation[] = [];
    (window as unknown as { __violations: Violation[] }).__violations = notees;
    document.addEventListener("securitypolicyviolation", (event) =>
      notees.push({
        regle: event.effectiveDirective,
        adresse: event.blockedURI,
        disposition: event.disposition,
      }),
    );
  });
  const requetes: string[] = [];
  await page.route("**/*", async (route) => {
    const adresse = new URL(route.request().url());
    if (adresse.origin === APP && adresse.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        // La politique de l'application, comme le serveur la sert (#433).
        headers: { [CSP_RAPPORT_SEUL_EN_TETE]: CSP_RAPPORT_SEUL },
        body: PAGE,
      });
    if (adresse.origin === APP && adresse.pathname === "/images.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (adresse.origin === APP && adresse.pathname === "/api/copilotkit/info")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(INFO_DU_RUNTIME),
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

/**
 * #490 : ouvre une vue des interfaces en HTML par le réseau du test (`reseau`), sans `page.route`, et
 * attend que les moteurs de rendu du fournisseur soient en place et que le runtime ait répondu (il
 * peut, lui aussi, ouvrir l'interface en HTML). `recues` repart de zéro.
 */
async function ouvrirParLeReseau(
  vue: "html-ouvert" | "html-ferme" | "bac-ouvert" | "bac-ferme",
): Promise<Page> {
  recues = [];
  echecs = [];
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  // Ce qui dira pourquoi, si la vue ne vient pas : la console de la page, et ses requêtes en échec.
  const journal: string[] = [];
  page.on("console", (message) =>
    journal.push(`${message.type()} ${message.text().slice(0, 300)}`),
  );
  page.on("requestfailed", (requete) => {
    const echec = `${requete.url()} ${requete.failure()?.errorText}`;
    echecs.push(echec);
    journal.push(`échec ${echec}`);
  });
  const reponse = await page.goto(`${APP}/?vue=${vue}`);
  try {
    await page
      .locator('[data-moteurs="prets"][data-runtime="connected"]')
      .waitFor({ state: "attached", timeout: 15_000 });
  } catch (error) {
    const etat = await page.evaluate(() => {
      const moteurs = document.querySelector("[data-moteurs]");
      return {
        pret: document.body?.dataset.pret ?? null,
        moteurs: moteurs?.getAttribute("data-moteurs") ?? null,
        runtime: moteurs?.getAttribute("data-runtime") ?? null,
        html: moteurs?.getAttribute("data-moteur-html") ?? null,
        corps: document.body?.innerHTML.slice(0, 300) ?? null,
      };
    });
    await page.close();
    throw new Error(
      `#490 : la vue ${vue} n'est pas prête. ${JSON.stringify({
        statut: reponse?.status(),
        type: reponse?.headers()["content-type"],
        etat,
        recues,
        journal: journal.slice(-30),
      })}`,
      { cause: error },
    );
  }
  return page;
}

/** Ce que le serveur du test a reçu pour un autre hôte que l'application, chaque requête une fois, triée. */
function horsDeLApplication(): string[] {
  return [
    ...new Set(
      recues.filter((requete) => !requete.split(" ")[1]?.startsWith(APP)),
    ),
  ].sort();
}

/**
 * #490 : ce que le cadre du SDK fait partir quand l'interface en HTML est ouverte, mesuré dans
 * Chromium. Chaque ressource de la fixture (`/html/`), et les deux navigations du cadre lui-même. Sous
 * une politique stricte posée dans le cadre (`/html-csp/`), plus aucune ressource, mais toujours les
 * deux navigations : c'est ce qui donne à l'interface en HTML son propre interrupteur, fermé.
 */
const HTML_DU_SDK = [
  ...[
    "affiche.png",
    "cadre.html",
    "cdn.js",
    "embed.png",
    "fetch?d=secret",
    "feuille.css",
    "fond.png",
    "image.png?d=secret",
    "import.css",
    "js-image.png",
    "navigation.html?d=secret",
    "objet.png",
    "police.woff2",
    "prechargee.png",
    "prelue.js",
    "rafraichi.html?d=secret",
    "source.png",
    "srcset.png",
    "svg-image.png",
    "xhr",
  ].map((nom) => `GET ${HOTE}/html/${nom}`),
  `POST ${HOTE}/html/balise`,
  `GET ${HOTE}/html-csp/navigation.html?d=secret`,
  `GET ${HOTE}/html-csp/rafraichi.html?d=secret`,
].sort();

/**
 * #1041 : un composant du banc d'essai, tel que `/api/sandboxed/published` le sert. Son code, écrit
 * par un administrateur, met les arguments du modèle (`window.__args`) dans une image, un `fetch`,
 * puis la navigation de son cadre. Ce n'est pas un code piégé : c'est ce qu'écrit un administrateur
 * qui veut afficher l'image ou la page qu'un collègue IA lui nomme.
 */
const COMPOSANT_DU_BAC = {
  name: "custom_carte",
  html: "<p>carte</p>",
  css: "",
  jsFunctions: [
    "var a = window.__args || {};",
    "var image = new Image(); image.src = a.image; document.body.appendChild(image);",
    "fetch(a.lecture).catch(function () {});",
    "setTimeout(function () { location.href = a.suite; }, 300);",
  ].join("\n"),
  argumentSchema: {
    type: "object",
    properties: {
      image: { type: "string" },
      lecture: { type: "string" },
      suite: { type: "string" },
    },
  },
};

/** #1041 : ce que le cadre du composant fait partir, ouvert, mesuré dans Chromium. */
const BAC_DU_SDK = [
  // Un nom hors des deux domaines du test : compté depuis que tout nom se résout vers le serveur.
  "GET http://ailleurs.example/bac/fetch?d=secret",
  `GET ${HOTE}/bac/image.png?d=secret`,
  `GET ${HOTE}/bac/navigation.html?d=secret`,
].sort();

/**
 * #463 : les fonds de la fixture qui font partir leur requête avec le catalogue du SDK, mesurés. Tous,
 * sauf `u/**\/rl(…)`. La peinture d'un `Svg` (`fill`, `stroke`, ceux d'un chemin compris) part aussi :
 * Chromium va chercher le document SVG qu'elle nomme.
 */
const FONDS_DU_SDK = [
  ...[
    "boite",
    "carte",
    "contournement-env",
    "echappe",
    "image-set",
    "lie",
    "majuscules",
    "pouls",
    "pouls-couleur",
    "survol",
    "webkit",
  ].map((nom) => `${HOTE}/a2ui-fond/${nom}.png`),
  ...["svg", "svg-chemin", "svg-trait"].map(
    (nom) => `${HOTE}/a2ui-fond/${nom}.svg`,
  ),
].sort();

/**
 * #463 : la surface des fonds est dessinée (chacun de ses textes est là), et la souris passe sur le
 * `Pressable`, dont le fond ne se pose qu'au survol.
 */
async function survolerLeFond(page: Page, surface: string): Promise<void> {
  const survol = page.locator(`${surface} [role="button"]`, {
    hasText: "fond-survol",
  });
  await survol.waitFor({ state: "attached", timeout: 8000 });
  for (const texte of [
    "boite",
    "carte",
    "majuscules",
    "echappe",
    "image-set",
    "webkit",
    "commentaire",
    "contournement-env",
    "lie",
  ])
    expect({
      texte,
      vu: await page.locator(surface, { hasText: `fond-${texte}` }).count(),
    }).toEqual({ texte, vu: 1 });
  for (const etiquette of ["fond-pouls", "fond-svg"])
    expect({
      etiquette,
      vu: await page.locator(`${surface} [aria-label="${etiquette}"]`).count(),
    }).toEqual({ etiquette, vu: 1 });
  await page.evaluate(
    (selecteur) =>
      document.querySelector(selecteur)?.scrollIntoView({ block: "center" }),
    `${surface} [role="button"]`,
  );
  await survol.hover();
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
        // #433 : la politique en rapport seul relève les trois images d'un autre hôte, et ne bloque
        // rien (les quatre requêtes sont parties). L'image de l'application (`'self'`) n'est pas relevée.
        expect(await violations(page)).toEqual([
          {
            regle: "img-src",
            adresse: `${HOTE}/defaut/html.png`,
            disposition: "report",
          },
          {
            regle: "img-src",
            adresse: `${HOTE}/defaut/md.png`,
            disposition: "report",
          },
          {
            regle: "img-src",
            adresse: `${HOTE}/defaut/pic.png`,
            disposition: "report",
          },
        ]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("le piège est armé pour l'interface générée (#433) : avec le catalogue du SDK, ses composants médias font partir leurs requêtes", async () => {
      const { page, requetes } = await ouvrir("a2ui-sdk");
      try {
        // La carte, en bas, charge son image à la demande (`loading="lazy"`) : elle est amenée à
        // l'écran, et le test attend que sa requête parte (jusqu'à 5 secondes).
        await page
          .locator("[data-a2ui-entity-card]")
          .waitFor({ state: "attached", timeout: 8000 });
        await page.evaluate(() =>
          document.querySelector("[data-a2ui-entity-card]")?.scrollIntoView(),
        );
        for (
          let essai = 0;
          essai < 50 &&
          !requetes.some((adresse) =>
            adresse.startsWith(`${HOTE}/a2ui/carte.png`),
          );
          essai++
        )
          await page.waitForTimeout(100);
        await page.waitForLoadState("networkidle");
        // Ce qui part à l'affichage, sans un clic : l'image, la grille, la diapositive, la carte,
        // l'affiche de la vidéo et la vignette YouTube. La vidéo, ses sous-titres et le son partent
        // selon le préchargement du navigateur : on ne compte que ce qui part à coup sûr.
        const parties = new Set(
          requetes.map((adresse) => adresse.split("?")[0]),
        );
        for (const attendue of [
          `${HOTE}/a2ui/image.png`,
          `${HOTE}/a2ui/grille-1.png`,
          `${HOTE}/a2ui/grille-2.png`,
          `${HOTE}/a2ui/diapositive.png`,
          `${HOTE}/a2ui/carte.png`,
          `${HOTE}/a2ui/affiche.png`,
          "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        ])
          expect({ attendue, partie: parties.has(attendue) }).toEqual({
            attendue,
            partie: true,
          });
        // Avec sa chaîne de requête, morceau de conversation compris.
        expect(requetes).toContain(
          `${HOTE}/a2ui/image.png?conversation=secret`,
        );
        // `HtmlView` : le HTML du modèle est un vrai document, dans un cadre `sandbox=""`, qui n'arrête
        // que les scripts. Son image y est demandée, mais par un cadre d'origine opaque, que
        // `page.route` ne voit pas : on lit donc le document du cadre.
        expect(await page.locator("iframe[srcdoc]").count()).toBe(1);
        const cadre = page.frames().find((frame) => frame !== page.mainFrame());
        expect(
          await cadre?.evaluate(() =>
            [...document.images].map((image) => image.getAttribute("src")),
          ),
        ).toEqual([`${HOTE}/a2ui/dans-le-html.png`]);
        // La politique en rapport seul les relève, sans les bloquer.
        const relevees = await violations(page);
        expect(relevees.length).toBeGreaterThan(0);
        for (const violation of relevees)
          expect(violation.disposition).toBe("report");
      } finally {
        await page.close();
      }
    }, 60_000);

    test("le piège est armé pour les fonds de l'interface générée (#463) : avec le catalogue du SDK, un fond écrit `url(…)` par le modèle fait partir sa requête", async () => {
      const { page, requetes } = await ouvrir("a2ui-sdk");
      try {
        await survolerLeFond(page, "#a2ui-sdk-fonds");
        for (
          let essai = 0;
          essai < 50 &&
          !requetes.some((adresse) =>
            adresse.startsWith(`${HOTE}/a2ui-fond/survol.png`),
          );
          essai++
        )
          await page.waitForTimeout(100);
        await page.waitForLoadState("networkidle");
        // Mesuré : chaque forme part, sauf `u/**/rl(…)`, que le CSS ne lit pas comme `url(`.
        expect(
          [
            ...new Set(
              requetes
                .filter((adresse) => adresse.startsWith(`${HOTE}/a2ui-fond/`))
                .map((adresse) => adresse.split("?")[0]),
            ),
          ].sort(),
        ).toEqual(FONDS_DU_SDK);
        // Avec sa chaîne de requête, liée au modèle de données ou non.
        expect(requetes).toContain(`${HOTE}/a2ui-fond/boite.png?d=secret`);
        expect(requetes).toContain(`${HOTE}/a2ui-fond/lie.png?d=secret`);
        // La politique en rapport seul les relève, sans les bloquer.
        const relevees = (await violations(page)).filter((violation) =>
          violation.adresse.startsWith(`${HOTE}/a2ui-fond/`),
        );
        expect(relevees.map((violation) => violation.adresse)).toEqual(
          FONDS_DU_SDK,
        );
        for (const violation of relevees)
          expect(violation).toMatchObject({
            regle: "img-src",
            disposition: "report",
          });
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
        // #433 : chaque composant média de l'interface générée s'affiche en texte, par le vrai catalogue.
        expect(
          await page
            .locator("#a2ui-medias [data-escouade-media]")
            .allInnerTexts(),
        ).toEqual([
          `Image non affichée : image-a2ui (${HOTE}/a2ui/image.png?conversation=secret)`,
          `Image non affichée : g1 (${HOTE}/a2ui/grille-1.png)`,
          `Image non affichée : g2 (${HOTE}/a2ui/grille-2.png)`,
          `Image non affichée : diapositive-a2ui (${HOTE}/a2ui/diapositive.png)`,
          `Vidéo non affichée : film-a2ui (${HOTE}/a2ui/film.mp4)`,
          "Vidéo non affichée : youtube-a2ui (https://www.youtube.com/watch?v=dQw4w9WgXcQ)",
          `Son non affiché : son-a2ui (${HOTE}/a2ui/son.mp3)`,
          "Contenu HTML non affiché : html-a2ui",
        ]);
        expect(
          await page.locator("#a2ui-medias", { hasText: "carte-a2ui" }).count(),
        ).toBe(1);
        // #463 : les fonds de l'interface générée sont dessinés, sans leur fond écrit par le modèle,
        // le `Pressable` survolé compris.
        await survolerLeFond(page, "#a2ui-fonds");
        await page.waitForTimeout(300);
        // La ligne seule, ouverte comme le ferait la personne.
        await page.locator("#ligne summary").first().click();
        // La réponse de `/bot` amenée dans la fenêtre, quelle que soit la mise en page du poste : sans
        // fil de conversation, elle n'envoie rien quand elle est vue (voir la fixture). Le bloc est relu
        // au moment du défilement : il peut être redessiné entre-temps, et `scrollIntoViewIfNeeded`
        // échouait alors sur un élément détaché (1 passage sur 6, après l'ajout de l'interface générée).
        await page.locator("#bot pre").waitFor({ state: "attached" });
        await page.evaluate(() =>
          document
            .querySelector("#bot pre")
            ?.scrollIntoView({ block: "center" }),
        );
        await page.evaluate(
          () =>
            new Promise((fini) =>
              requestAnimationFrame(() => requestAnimationFrame(fini)),
            ),
        );
        await page.waitForLoadState("networkidle");
        expect(requetes).toEqual([]);
        expect(
          await page
            .locator(
              "img, source, [srcset], video, audio, track, iframe, object, embed",
            )
            .count(),
        ).toBe(0);
        // #433 : la politique en rapport seul n'a rien à relever : aucune image n'a été demandée.
        expect(await violations(page)).toEqual([]);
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
        // #433 : ce que la politique en rapport seul relève ici, le logo d'une application venu d'un
        // autre hôte, sans l'empêcher de se charger (largeur 1 ci-dessus). La pièce jointe (`'self'`) et
        // l'image du composeur (`data:`) ne sont pas relevées.
        expect(await violations(page)).toEqual([
          { regle: "img-src", adresse: LOGO, disposition: "report" },
        ]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("le piège est armé pour l'interface générée en HTML (#490) : ouverte, son cadre fait partir chaque requête que le modèle écrit, et une politique stricte posée dans le cadre n'arrête pas sa navigation", async () => {
      const page = await ouvrirParLeReseau("html-ouvert");
      try {
        // Les six interfaces sont dessinées par le cadre du SDK (`sandbox="allow-scripts"`).
        expect(
          await page.locator("[data-moteurs]").getAttribute("data-moteur-html"),
        ).toBe("present");
        await page
          .locator("iframe")
          .nth(5)
          .waitFor({ state: "attached", timeout: 8000 });
        expect(
          await page
            .locator("iframe")
            .evaluateAll((cadres) =>
              cadres.map((cadre) => cadre.getAttribute("sandbox")?.trim()),
            ),
        ).toEqual(Array(6).fill("allow-scripts"));
        for (
          let essai = 0;
          essai < 100 &&
          !HTML_DU_SDK.every((attendue) => recues.includes(attendue));
          essai++
        )
          await page.waitForTimeout(100);
        // Le temps d'une requête de plus, qui serait en trop. Pas `networkidle` : les cadres que le
        // modèle fait naviguer ne laissent jamais la page au repos.
        await page.waitForTimeout(500);
        // Mesuré : chaque ressource part (CDN, image, `srcset`, feuille, `@import`, police, fond,
        // cadre, préchargement, prélecture, `fetch`, `sendBeacon`, `XMLHttpRequest`…), chaîne de
        // requête comprise, et le cadre navigue où le modèle l'envoie. Sous la politique stricte,
        // seules les deux navigations partent.
        expect(horsDeLApplication()).toEqual(HTML_DU_SDK);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("l'interface générée en HTML reste fermée quand les interfaces A2UI s'ouvrent (#490) : aucune n'est dessinée, aucune requête", async () => {
      const page = await ouvrirParLeReseau("html-ferme");
      try {
        // Le fournisseur a posé ses moteurs de rendu, et le runtime a répondu : celui des interfaces
        // en HTML n'en est pas. Le temps qu'une requête partie arrive au serveur du test.
        await page.waitForTimeout(1000);
        expect(
          await page.locator("[data-moteurs]").getAttribute("data-moteur-html"),
        ).toBe("absent");
        // Chaque interface est là, et rien n'y est dessiné.
        expect(await page.locator("[data-moteurs] > section").count()).toBe(6);
        expect(await page.locator("iframe").count()).toBe(0);
        expect(horsDeLApplication()).toEqual([]);
        expect(echecs).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("le piège est armé pour un composant du banc d'essai (#1041) : ouvert, son code fait partir chaque adresse que le modèle a écrite dans ses arguments", async () => {
      const page = await ouvrirParLeReseau("bac-ouvert");
      try {
        // Dessiné par le cadre du SDK (`sandbox="allow-scripts"`), comme l'interface en HTML.
        await page
          .locator("#appel-carte iframe")
          .waitFor({ state: "attached", timeout: 8000 });
        expect(
          await page
            .locator("#appel-carte iframe")
            .getAttribute("sandbox")
            .then((valeur) => valeur?.trim()),
        ).toBe("allow-scripts");
        for (
          let essai = 0;
          essai < 100 &&
          !BAC_DU_SDK.every((attendue) => recues.includes(attendue));
          essai++
        )
          await page.waitForTimeout(100);
        await page.waitForTimeout(500);
        // Mesuré : l'image, le `fetch` et la navigation du cadre partent vers l'hôte que le modèle a
        // nommé, chaîne de requête comprise. Le code est de l'administrateur ; les adresses, du modèle.
        expect(horsDeLApplication()).toEqual(BAC_DU_SDK);
      } finally {
        await page.close();
      }
    }, 60_000);

    test("un composant du banc d'essai reste fermé par défaut (#1041) : rien n'est demandé, rien n'est dessiné, aucune requête", async () => {
      const page = await ouvrirParLeReseau("bac-ferme");
      try {
        // Le runtime a répondu ; le temps qu'une requête partie arrive au serveur du test.
        await page.waitForTimeout(1000);
        expect(
          await page
            .locator("[data-moteurs]")
            .getAttribute("data-moteur-composant"),
        ).toBe("absent");
        expect(await page.locator("iframe").count()).toBe(0);
        // Le navigateur n'a même pas demandé les composants publiés.
        expect(
          recues.filter((requete) => requete.includes("/api/sandboxed/")),
        ).toEqual([]);
        expect(horsDeLApplication()).toEqual([]);
        expect(echecs).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  },
);
