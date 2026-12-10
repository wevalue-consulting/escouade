// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { reservePort } from "../../tests/support/reserved-port";
import {
  type ElementAPresser,
  NOMS_DE_TOUCHE,
  presserTouche,
  ToucheInconnueError,
} from "../src/pression-touche";

/**
 * Escouade (#997) : après une pression de touches qui échoue, aucune touche ne reste enfoncée, vu
 * dans Chromium.
 *
 * Playwright ne relâche rien quand une pression échoue en route : `Control+NomInconnu` enfonce
 * Control, échoue sur le nom inconnu, et Control reste tenue dans le clavier de la page. L'Entrée
 * suivante partait en Ctrl+Entrée, que la page reçoit comme le raccourci d'envoi, alors que la porte
 * des validations l'avait jugée comme une Entrée seule. Chaque cas lit, dans une vraie page, les
 * touches tenues de chaque `keydown` et `keyup` (`event.ctrlKey`, `shiftKey`…).
 *
 * D'abord Playwright seul, dans un Chromium lancé ici : la faille telle qu'il la laisse, chaque nom du
 * tableau de `pression-touche.ts` pressé, et le relâchement après un échec. Puis le vrai processus de
 * l'ordinateur, par ses routes : la touche du collègue IA sans ref, par ref et sur l'élément au focus,
 * et celle de la personne qui a pris la main.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/touches-relachees-computer.test.ts
 */
const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";
const TOKEN = "touches-relachees-computer-token";
const BOT = "touches-relachees-bot";

/**
 * Une zone « Message » qui a le focus au chargement, et le journal de chaque touche que la page
 * reçoit, avec ses touches tenues. Entrée n'y fait rien d'autre que s'y inscrire.
 */
const DISCUSSION = `<!doctype html><title>Discussion</title><h1>Discussion</h1>
  <textarea id="message" aria-label="Message"></textarea>
  <p id="journal">Journal : aucune touche ; fin</p>
  <script>
    window.journal = [];
    const tenues = (e) => ['ctrl', 'meta', 'alt', 'shift'].filter((t) => e[t + 'Key']).join('+') || 'seule';
    for (const type of ['keydown', 'keyup'])
      document.addEventListener(type, (e) => {
        journal.push(type + ' ' + e.key + ' ' + tenues(e));
        document.getElementById('journal').textContent = 'Journal : ' + journal.join(', ') + ' ; fin';
      }, true);
    document.getElementById('message').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') e.preventDefault();
    });
    document.getElementById('message').focus();
  </script>`;

/** Ce que la page a reçu après une Entrée seule, et rien avant elle. */
const ENTREE_SEULE = "Journal : keydown Enter seule, keyup Enter seule ; fin";

let browser: Browser | undefined;
let root = "";
let base = "";
let origin = "";
let child: ReturnType<typeof Bun.spawn> | undefined;
let site: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  if (!asked) return;
  const { chromium } = await import("playwright");
  // Le Chromium complet, que l'ordinateur lance et que la CI installe (voir enter-text.test.ts).
  browser = await chromium.launch({ channel: "chromium" });

  root = await mkdtemp(join(tmpdir(), "touches-relachees-"));
  site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/discussion"
        ? new Response(DISCUSSION, {
            headers: { "content-type": "text/html; charset=utf-8" },
          })
        : new Response("Not found", { status: 404 }),
  });
  origin = `http://127.0.0.1:${site.port}`;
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
      // Aucun serveur ne pousse de politique réseau à cet ordinateur : il navigue sans l'attendre.
      EGRESS_POLICY_REQUIRED: "0",
      PROFILES_DIR: join(root, "profiles"),
      WORKSPACE_DIR: join(root, "workspace"),
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null)
      throw new Error(`The computer exited with ${child.exitCode}.`);
    const ready = await fetch(`${base}/health`)
      .then((response) => response.ok)
      .catch(() => false);
    if (ready) break;
    if (Date.now() > deadline) throw new Error("The computer did not start.");
    await Bun.sleep(50);
  }
});

afterAll(async () => {
  if (!asked) return;
  await browser?.close();
  child?.kill();
  if (child) await child.exited;
  await site?.stop(true);
  await rm(root, { recursive: true, force: true });
});

/** Un onglet neuf, son propre clavier, sur la page de discussion. */
async function discussion(): Promise<Page> {
  if (!browser) throw new Error("No browser.");
  const tab = await browser.newPage();
  await tab.setContent(DISCUSSION);
  return tab;
}

async function journal(tab: Page): Promise<string> {
  return (await tab.locator("#journal").textContent()) ?? "";
}

describe.skipIf(!asked)(
  "Playwright dans Chromium : la faille, les noms, le relâchement (#997)",
  () => {
    test("la faille telle que Playwright la laisse : Control+NomInconnu échoue, et l'Entrée suivante part en Ctrl+Entrée", async () => {
      const tab = await discussion();
      try {
        // Seul appel direct au clavier de ce fichier : c'est ce que l'ordinateur faisait avant #997.
        await expect(tab.keyboard.press("Control+NomInconnu")).rejects.toThrow(
          'Unknown key: "NomInconnu"',
        );
        await tab.keyboard.press("Enter");
        expect(await journal(tab)).toBe(
          "Journal : keydown Control ctrl, keydown Enter ctrl, keyup Enter ctrl ; fin",
        );
      } finally {
        await tab.close();
      }
    });

    test("Control+NomInconnu par presserTouche, sur la page ou sur la zone : refusée sans rien enfoncer, et Entrée part seule", async () => {
      for (const surLaZone of [false, true]) {
        const tab = await discussion();
        try {
          const zone = tab.locator("#message");
          await expect(
            presserTouche(
              tab.keyboard,
              "Control+NomInconnu",
              surLaZone ? zone : undefined,
              { timeout: 5_000 },
            ),
          ).rejects.toBeInstanceOf(ToucheInconnueError);
          expect(await journal(tab)).toBe("Journal : aucune touche ; fin");
          await presserTouche(
            tab.keyboard,
            "Enter",
            surLaZone ? zone : undefined,
            { timeout: 5_000 },
          );
          expect(await journal(tab)).toBe(ENTREE_SEULE);
        } finally {
          await tab.close();
        }
      }
    });

    test("une pression qui échoue après avoir enfoncé Control puis Maj : Maj, puis Control, sont relâchées, et Entrée part seule", async () => {
      const tab = await discussion();
      try {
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
        await presserTouche(tab.keyboard, "Control+Shift+Enter", enPanne).catch(
          (erreur) => {
            rendue = erreur;
          },
        );
        expect(rendue).toBe(panne);
        await tab.keyboard.press("Enter");
        // `keyup Shift ctrl` : Maj relâchée la première, Control encore tenue, comme après une
        // pression réussie.
        expect(await journal(tab)).toBe(
          "Journal : keydown Control ctrl, keydown Shift ctrl+shift, keyup Shift ctrl, keyup Control seule, keydown Enter seule, keyup Enter seule ; fin",
        );
      } finally {
        await tab.close();
      }
    });

    test("chaque nom du tableau, Playwright le presse dans Chromium sans le refuser", async () => {
      const tab = await discussion();
      try {
        const refuses: string[] = [];
        for (const nom of NOMS_DE_TOUCHE) {
          await presserTouche(tab.keyboard, nom).catch(() =>
            refuses.push(JSON.stringify(nom)),
          );
        }
        expect(refuses).toEqual([]);
      } finally {
        await tab.close();
      }
    });

    test("un nom que le tableau refuse, Playwright le refuse aussi", async () => {
      const tab = await discussion();
      try {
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
          await expect(tab.keyboard.press(nom)).rejects.toThrow("Unknown key");
        }
        expect(await journal(tab)).toBe("Journal : aucune touche ; fin");
      } finally {
        await tab.close();
      }
    });
  },
);

async function call<T = Record<string, unknown>>(
  path: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const response = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      "x-openbot-computer-token": TOKEN,
      "x-openbot-bot-id": BOT,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: (await response.json()) as T };
}

type Snapshot = {
  snapshotId: number;
  elements: Array<{ ref: string; name: string; focused?: true }>;
};

/** L'instantané de la discussion, et la ref de sa zone « Message ». */
type Vue = { snapshotId: number; message: string };

/** La discussion ouverte à neuf dans le navigateur de l'ordinateur, et la zone « Message » de son instantané. */
async function discussionOuverte(): Promise<Vue> {
  expect(
    (await call("/navigate", { url: `${origin}/discussion` })).status,
  ).toBe(200);
  const { status, json } = await call<Snapshot>("/snapshot", {});
  expect(status).toBe(200);
  const message = json.elements.find((each) => each.name === "Message");
  if (!message) throw new Error("The message box is not listed.");
  expect(message.focused).toBe(true);
  return { snapshotId: json.snapshotId, message: message.ref };
}

async function journalDeLOrdinateur(): Promise<string> {
  const { json } = await call<{ text: string }>("/read");
  return json.text;
}

describe.skipIf(!asked)(
  "le vrai processus de l'ordinateur : rien ne reste enfoncé d'une touche refusée (#997)",
  () => {
    const chemins: Array<[string, (vue: Vue) => Record<string, unknown>]> = [
      ["sans ref", () => ({})],
      ["par ref", (vue) => ({ ref: vue.message, snapshotId: vue.snapshotId })],
      [
        "sur l'élément au focus",
        (vue) => ({ focused: vue.message, snapshotId: vue.snapshotId }),
      ],
    ];
    test.each(chemins)(
      "%s : Control+NomInconnu est refusée sans rien enfoncer, et l'Entrée suivante part seule",
      async (_chemin, cible) => {
        const vue = await discussionOuverte();
        const refusee = await call<{ error?: string }>("/key", {
          key: "Control+NomInconnu",
          ...cible(vue),
        });
        const entree = await call("/key", { key: "Enter", ...cible(vue) });
        // Au moment d'Entrée, aucune touche Control enfoncée : la page la reçoit seule.
        expect(await journalDeLOrdinateur()).toContain(ENTREE_SEULE);
        expect(entree.status).toBe(200);
        expect(refusee.status).toBe(400);
        expect(refusee.json.error).toContain(
          'Unknown key: "NomInconnu" in "Control+NomInconnu". Nothing was pressed.',
        );
      },
    );

    test("la personne qui a la main presse Control+NomInconnu : refusée sans rien enfoncer, et l'Entrée du collègue IA, rendue la main, part seule", async () => {
      await discussionOuverte();
      const demande = await call<{ request?: { id?: string } }>(
        "/control/request",
        { reason: "I need a person to look at this page." },
      );
      const requestId = demande.json.request?.id;
      if (!requestId) throw new Error("The request was not raised.");
      expect(
        (await call("/control/take", { requestId, by: "user-1" })).status,
      ).toBe(200);

      const refusee = await call<{ error?: string }>("/human/key", {
        key: "Control+NomInconnu",
      });
      expect(refusee.status).not.toBe(200);
      expect(refusee.json.error).toContain('Unknown key: "NomInconnu"');
      expect(await journalDeLOrdinateur()).toContain(
        "Journal : aucune touche ; fin",
      );

      expect((await call("/control/release", { requestId })).status).toBe(200);
      // Rendue la main, le collègue IA relit la page avant d'agir ; puis la rouvre, journal vide.
      expect((await call("/snapshot", {})).status).toBe(200);
      await discussionOuverte();
      expect((await call("/key", { key: "Enter" })).status).toBe(200);
      expect(await journalDeLOrdinateur()).toContain(ENTREE_SEULE);
    });
  },
);
