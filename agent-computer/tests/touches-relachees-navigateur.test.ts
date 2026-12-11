// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import {
  type ElementAPresser,
  NOMS_DE_TOUCHE,
  presserTouche,
  ToucheInconnueError,
} from "../src/pression-touche";

/**
 * Escouade (#997) : `presserTouche` et le clavier de Playwright, dans Chromium, sans le processus de
 * l'ordinateur (celui-là : `touches-relachees-computer.test.ts`).
 *
 * Playwright ne relâche rien quand une pression échoue en route : `Control+NomInconnu` enfonce
 * Control, échoue sur le nom inconnu, et Control reste tenue dans le clavier de la page. La page de
 * ces tests inscrit chaque `keydown` et `keyup` qu'elle reçoit, avec ses touches tenues
 * (`event.ctrlKey`, `shiftKey`…).
 *
 * Revue de la PR 1007 : chaque test lance son propre Chromium et le ferme, et chaque appel au
 * navigateur a sa borne, plus courte que celle du test. Un navigateur qu'une touche a bloqué fait
 * échouer son test, qui dit quelle touche, sans que Bun arrête le test à sa borne : il tuait alors
 * les processus encore en vie, Chromium et l'ordinateur des tests suivants.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/touches-relachees-navigateur.test.ts
 */
const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";

/**
 * Une zone « Message » qui a le focus au chargement, et le journal de chaque touche que la page
 * reçoit, avec ses touches tenues. La page consomme chaque touche (`preventDefault`), menu
 * contextuel compris : une touche ne tape rien, ne déplace pas le focus, et n'est pas laissée au
 * navigateur.
 */
const DISCUSSION = `<!doctype html><title>Discussion</title><h1>Discussion</h1>
  <textarea id="message" aria-label="Message"></textarea>
  <p id="journal">Journal : aucune touche ; fin</p>
  <script>
    window.journal = [];
    const tenues = (e) => ['ctrl', 'meta', 'alt', 'shift'].filter((t) => e[t + 'Key']).join('+') || 'seule';
    for (const type of ['keydown', 'keyup'])
      window.addEventListener(type, (e) => {
        e.preventDefault();
        journal.push(type + ' ' + e.key + ' ' + tenues(e));
        document.getElementById('journal').textContent = 'Journal : ' + journal.join(', ') + ' ; fin';
      }, true);
    for (const type of ['keypress', 'contextmenu'])
      window.addEventListener(type, (e) => e.preventDefault(), true);
    document.getElementById('message').focus();
  </script>`;

/** Ce que la page a reçu après une Entrée seule, et rien avant elle. */
const ENTREE_SEULE = "Journal : keydown Enter seule, keyup Enter seule ; fin";

/**
 * Escouade (#1019, revue de la PR 1007) : F1 à F12 et la touche du menu contextuel, des noms auxquels
 * Chromium répondrait lui-même si la page les lui laissait (aide, rechargement, barre d'adresse,
 * navigation au curseur, plein écran, outils de développement, menu). La page les consomme
 * (`preventDefault`) : la boucle de tous les noms les presse comme les autres, et vérifie que la page
 * les a reçus. Ils en avaient été retirés sur un échec de la CI de la PR 1007 qu'on leur prêtait :
 * c'est le test suivant qui dépassait la borne de cinq secondes de Bun, et la boucle, F1 à F12
 * compris, passait en une demi-seconde.
 */
const REPONDUES_PAR_LE_NAVIGATEUR: readonly string[] = [
  ...Array.from({ length: 12 }, (_, rang) => `F${rang + 1}`),
  "ContextMenu",
];

/** `travail`, ou une erreur qui dit ce qui n'a pas répondu, passé `ms`. */
async function borne<T>(
  travail: Promise<T>,
  quoi: string,
  ms = 5_000,
): Promise<T> {
  let minuterie: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      travail,
      new Promise<never>((_, reject) => {
        minuterie = setTimeout(
          () => reject(new Error(`${quoi} did not answer within ${ms} ms.`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(minuterie);
  }
}

/**
 * Un Chromium à ce test, son onglet sur la discussion, puis fermé. Le Chromium complet, que
 * l'ordinateur lance et que la CI installe (voir enter-text.test.ts).
 */
async function avecUnOnglet(travail: (tab: Page) => Promise<void>) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    channel: "chromium",
    timeout: 20_000,
  });
  try {
    const tab = await borne(browser.newPage(), "Opening a tab");
    tab.setDefaultTimeout(5_000);
    await tab.setContent(DISCUSSION);
    await travail(tab);
  } finally {
    await borne(browser.close(), "Closing the browser", 10_000).catch(
      () => undefined,
    );
  }
}

async function journal(tab: Page): Promise<string> {
  return (await tab.locator("#journal").textContent()) ?? "";
}

describe.skipIf(!asked)(
  "Playwright dans Chromium : la faille, les noms, le relâchement (#997)",
  () => {
    test("la faille telle que Playwright la laisse : Control+NomInconnu échoue, et l'Entrée suivante part en Ctrl+Entrée", async () => {
      await avecUnOnglet(async (tab) => {
        // Les seuls appels directs au clavier de ce fichier : ce que l'ordinateur faisait avant #997.
        await expect(
          borne(tab.keyboard.press("Control+NomInconnu"), "Control+NomInconnu"),
        ).rejects.toThrow('Unknown key: "NomInconnu"');
        await borne(tab.keyboard.press("Enter"), "Enter");
        expect(await journal(tab)).toBe(
          "Journal : keydown Control ctrl, keydown Enter ctrl, keyup Enter ctrl ; fin",
        );
      });
    }, 30_000);

    test("Control+NomInconnu par presserTouche, sur la page ou sur la zone : refusée sans rien enfoncer, et Entrée part seule", async () => {
      for (const surLaZone of [false, true]) {
        await avecUnOnglet(async (tab) => {
          const zone = surLaZone ? tab.locator("#message") : undefined;
          await expect(
            borne(
              presserTouche(tab.keyboard, "Control+NomInconnu", zone, {
                timeout: 5_000,
              }),
              "Control+NomInconnu",
            ),
          ).rejects.toBeInstanceOf(ToucheInconnueError);
          expect(await journal(tab)).toBe("Journal : aucune touche ; fin");
          await borne(
            presserTouche(tab.keyboard, "Enter", zone, { timeout: 5_000 }),
            "Enter",
          );
          expect(await journal(tab)).toBe(ENTREE_SEULE);
        });
      }
    }, 60_000);

    test("une pression qui échoue après avoir enfoncé Control puis Maj : Maj, puis Control, sont relâchées, et Entrée part seule", async () => {
      await avecUnOnglet(async (tab) => {
        const panne = new Error(
          "Target page, context or browser has been closed",
        );
        // Ce que fait Playwright quand la pression échoue en route : les touches enfoncées restent tenues.
        const enPanne: ElementAPresser = {
          press: async () => {
            await tab.keyboard.down("Control");
            await tab.keyboard.down("Shift");
            throw panne;
          },
        };
        let rendue: unknown;
        await borne(
          presserTouche(tab.keyboard, "Control+Shift+Enter", enPanne).catch(
            (erreur) => {
              rendue = erreur;
            },
          ),
          "Control+Shift+Enter",
        );
        expect(rendue).toBe(panne);
        await borne(tab.keyboard.press("Enter"), "Enter");
        // `keyup Shift ctrl` : Maj relâchée la première, Control encore tenue, comme après une
        // pression réussie.
        expect(await journal(tab)).toBe(
          "Journal : keydown Control ctrl, keydown Shift ctrl+shift, keyup Shift ctrl, keyup Control seule, keydown Enter seule, keyup Enter seule ; fin",
        );
      });
    }, 30_000);

    test("une page occupée ne retient pas le relâchement au-delà de sa borne : l'erreur revient avant qu'elle se libère, et Entrée part seule ensuite", async () => {
      await avecUnOnglet(async (tab) => {
        const panne = new Error("Timeout 45000ms exceeded.");
        const enPanne: ElementAPresser = {
          press: async () => {
            await tab.keyboard.down("Control");
            // La page s'occupe trois secondes, par une boucle de script, dès que l'appel rend la main.
            await tab.evaluate(() => {
              setTimeout(() => {
                const fin = Date.now() + 3_000;
                while (Date.now() < fin) {
                  // Occupée.
                }
              }, 0);
            });
            await Bun.sleep(200);
            throw panne;
          },
        };
        const debut = Date.now();
        let rendue: unknown;
        await borne(
          presserTouche(tab.keyboard, "Control+Enter", enPanne).catch(
            (erreur) => {
              rendue = erreur;
            },
          ),
          "Control+Enter",
          10_000,
        );
        const duree = Date.now() - debut;
        expect(rendue).toBe(panne);
        // 200 ms d'attente, puis une seconde au plus pour relâcher Control ; sans borne, le
        // relâchement attendait la fin de la boucle, trois secondes après son début.
        expect(duree).toBeLessThan(2_200);
        // La page libérée, le `keyup` en retard lui arrive, et Entrée part seule : Playwright ne
        // tenait plus Control depuis le relâchement.
        await borne(tab.keyboard.press("Enter"), "Enter", 10_000);
        expect(await journal(tab)).toBe(
          "Journal : keydown Control ctrl, keyup Control seule, keydown Enter seule, keyup Enter seule ; fin",
        );
      });
    }, 30_000);

    test("chaque nom du tableau, F1 à F12 et le menu contextuel compris, Playwright le presse dans Chromium sans le refuser", async () => {
      expect(
        REPONDUES_PAR_LE_NAVIGATEUR.every((nom) => NOMS_DE_TOUCHE.has(nom)),
      ).toBe(true);
      await avecUnOnglet(async (tab) => {
        const refuses: string[] = [];
        for (const nom of NOMS_DE_TOUCHE) {
          const bloque = await borne(
            presserTouche(tab.keyboard, nom),
            JSON.stringify(nom),
            2_000,
          ).then(
            () => false,
            (erreur: Error) => {
              refuses.push(`${JSON.stringify(nom)}: ${erreur.message}`);
              return erreur.message.includes("did not answer");
            },
          );
          // Un navigateur que ce nom a bloqué ne répondra pas aux suivants : le test s'arrête là et
          // le nomme, plutôt que d'attendre chaque nom jusqu'à sa propre borne.
          if (bloque) break;
        }
        expect(refuses).toEqual([]);
        // La page a bien reçu les touches, celles que Chromium prendrait pour lui comprises, et le
        // navigateur répond encore.
        const recu = await borne(journal(tab), "Reading the log");
        expect(recu).toContain("keydown Enter seule");
        for (const nom of REPONDUES_PAR_LE_NAVIGATEUR) {
          expect(recu).toContain(`keydown ${nom} seule, keyup ${nom} seule`);
        }
      });
    }, 60_000);

    test("un nom que le tableau refuse, Playwright le refuse aussi", async () => {
      await avecUnOnglet(async (tab) => {
        for (const nom of [
          "control",
          "Ctrl",
          "Cmd",
          "Command",
          "Option",
          "Return",
          "Esc",
          "NomInconnu",
          "é",
          "\t",
        ]) {
          expect(NOMS_DE_TOUCHE.has(nom)).toBe(false);
          await expect(
            borne(tab.keyboard.press(nom), JSON.stringify(nom)),
          ).rejects.toThrow("Unknown key");
        }
        expect(await journal(tab)).toBe("Journal : aucune touche ; fin");
      });
    }, 30_000);
  },
);
