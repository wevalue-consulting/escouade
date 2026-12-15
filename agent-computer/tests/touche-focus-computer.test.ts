// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decideAction,
  safetyRequirement,
} from "../../server/src/approvals/policy";
import {
  type ActionKind,
  type ActionKindPolicy,
  type ApprovalCandidate,
  type ApprovalContinuation,
  withApprovalContext,
} from "../../server/src/approvals/types";
import { botSeat } from "../../server/src/computer/computer-key";
import { createComputerGateway } from "../../server/src/computer/gateway";
import type { ComputerProvider } from "../../server/src/computer/provider";
import { createInMemorySnapshotStore } from "../../server/src/computer/snapshot-store";
import { fermerEnfant } from "../../tests/support/fermer-enfant";
import { reservePort } from "../../tests/support/reserved-port";
import { FOCUS_MOVED } from "../src/focused-key";

/**
 * Escouade (#815) : une touche sans ref, jugée par le serveur sur l'élément qui avait le focus, dans le
 * vrai processus de l'ordinateur et son Chromium sans écran.
 *
 * L'instantané dit quel élément a le focus (`focused`, la marque `[active]` de Playwright). Le serveur
 * juge une touche Entrée ou Espace sans ref sur cet élément, et la passe avec lui (`focused`,
 * `snapshotId`) : l'ordinateur ne la presse que si l'élément a toujours le focus. Sinon il la refuse
 * comme une ref périmée, et la page ne reçoit rien.
 *
 * Escouade (#826) : de même pour un interrupteur qui a le focus, fait d'un bouton ou d'une case
 * native : Espace le bascule, Entrée aussi quand c'est un bouton.
 *
 * Escouade (#828) : `\n` et `\r` dans la zone « Message » qui a le focus, vérifiés, envoient comme
 * Entrée ; `Control+\n` et `Meta+\n` font partir le raccourci d'envoi de la page ; Ctrl, Cmd ou
 * Alt+Entrée sur le lien qui a le focus l'activent.
 *
 * Escouade (#834) : une frappe par ref met le champ tapé au focus, quel que soit l'élément qui l'avait
 * à l'instantané ; une liste déroulante native se choisit sans le recevoir, sauf avec Entrée. Le
 * serveur juge donc la touche sans ref qui suit sur le champ tapé, et l'ordinateur la vérifie sur lui.
 * Revue de la PR 836 : de même pour une zone dans la racine fantôme d'un composant web, où l'élément
 * actif du document est l'hôte du composant ; la passerelle du serveur y est jouée contre ce processus.
 *
 * Escouade (#837) : une touche par ref dit si l'élément a encore le focus après l'appui (`focusKept`),
 * touche par touche dans Chrome : `End`, une flèche ou une lettre dans une zone l'y laissent, Tab,
 * Maj+Tab et une flèche dans un groupe de boutons radio le déplacent. Par la passerelle du serveur,
 * `End` par ref dans « Message » fait juger Entrée sans ref sur la zone, et une frappe et Entrée sans
 * ref lancées ensemble passent une à une, dans les deux ordres.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/touche-focus-computer.test.ts
 */
const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";
const TOKEN = "touche-focus-computer-token";
const BOT = "touche-focus-bot";

let root = "";
let base = "";
let origin = "";
let child: ReturnType<typeof Bun.spawn> | undefined;
let site: ReturnType<typeof Bun.serve> | undefined;

/** Un formulaire d'envoi dont le bouton a le focus au chargement, et qui dit combien de fois il a servi. */
const COMPOSE = `<title>Nouveau message</title><h1>Nouveau message</h1>
  <label>Objet <input id="objet" aria-label="Objet"></label>
  <button id="envoyer" onclick="document.getElementById('etat').textContent = 'Envoyé ' + (++window.envois)">Envoyer</button>
  <p id="etat">Rien envoyé</p>
  <script>window.envois = 0; document.getElementById('envoyer').focus();</script>`;

/**
 * Escouade (#826) : une page de réglages dont un interrupteur a le focus au chargement (`public` ou
 * `a2f`). L'un est fait d'un bouton (`<button role="switch">`, comme dans beaucoup de bibliothèques
 * d'interface), l'autre d'une case native ; la page dit l'état de chacun.
 */
const reglages = (
  focus: "public" | "a2f",
) => `<title>Profil</title><h1>Profil</h1>
  <label>Nom <input id="nom" aria-label="Nom"></label>
  <button id="public" type="button" role="switch" aria-checked="false"
    onclick="this.setAttribute('aria-checked', String(this.getAttribute('aria-checked') !== 'true')); etat()">Rendre public</button>
  <label><input id="a2f" type="checkbox" role="switch" onchange="etat()"> Double authentification</label>
  <p id="etat"></p>
  <script>
    function etat() {
      document.getElementById('etat').textContent =
        'Public ' + document.getElementById('public').getAttribute('aria-checked') +
        ', A2F ' + document.getElementById('a2f').checked;
    }
    etat();
    document.getElementById('${focus}').focus();
  </script>`;

/**
 * Escouade (#828) : une page de discussion dont la zone « Message » ou le lien « Supprimer » a le
 * focus au chargement (`message` ou `lien`), ou le champ « Objet » (`objet`, #837). Entrée dans la zone envoie, Maj+Entrée passe à la ligne,
 * Ctrl+Entrée et Cmd+Entrée envoient par le raccourci de la page ; le lien a un gestionnaire
 * JavaScript, comme un lien « Supprimer » d'une application. La page dit ce qui est parti.
 */
const discussion = (
  focus: "message" | "lien" | "objet",
) => `<title>Discussion</title><h1>Discussion</h1>
  <label>Objet <input id="objet" aria-label="Objet"></label>
  <textarea id="message" aria-label="Message"></textarea>
  <a id="lien" href="#supprime">Supprimer</a>
  <select id="priorite" aria-label="Priorité"><option>Basse</option><option>Haute</option></select>
  <p id="etat">Rien envoyé</p>
  <script>
    const etat = (texte) => { document.getElementById('etat').textContent = texte; };
    const tenues = (e) => ['ctrl', 'meta', 'alt', 'shift'].filter((t) => e[t + 'Key']).join('+') || 'seule';
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.id === 'lien') return;
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); etat('Envoyé par le raccourci ' + tenues(e)); }
      else if (e.target.id === 'message' && !e.shiftKey) { e.preventDefault(); etat('Envoyé par Entrée'); }
    });
    document.getElementById('lien').addEventListener('click', (e) => {
      e.preventDefault();
      etat('Supprimé par le lien ' + tenues(e));
    });
    document.getElementById('${focus}').focus();
  </script>`;

/**
 * Escouade (#834, revue de la PR 836) : la zone « Message » d'une messagerie faite de composants
 * web, dans la racine fantôme ouverte d'un élément personnalisé ; le champ « Rechercher un message »,
 * hors du composant, a le focus au chargement. Entrée dans la zone envoie, et la page dit ce qui est
 * parti. L'élément actif du document est l'hôte du composant, jamais la zone.
 */
const COMPOSANT = `<title>Discussion</title><h1>Discussion</h1>
  <input id="recherche" aria-label="Rechercher un message">
  <x-redaction></x-redaction>
  <p id="etat">Rien envoyé</p>
  <script>
    customElements.define('x-redaction', class extends HTMLElement {
      connectedCallback() {
        const racine = this.attachShadow({ mode: 'open' });
        racine.innerHTML = '<textarea aria-label="Message"></textarea>';
        racine.querySelector('textarea').addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' || e.shiftKey) return;
          e.preventDefault();
          document.getElementById('etat').textContent = 'Envoyé par Entrée : ' + e.target.value;
        });
      }
    });
    document.getElementById('recherche').focus();
  </script>`;

/**
 * Escouade (#837) : un groupe de boutons radio dont « Normale », cochée, a le focus au chargement. Une
 * flèche coche la suivante et y déplace le focus.
 */
const RADIOS = `<title>Urgence</title><h1>Urgence</h1>
  <fieldset><legend>Urgence</legend>
    <label><input id="normale" type="radio" name="urgence" checked> Normale</label>
    <label><input id="urgente" type="radio" name="urgence"> Urgente</label>
  </fieldset>
  <script>document.getElementById('normale').focus();</script>`;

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
  elements: Array<{
    ref: string;
    role: string;
    name: string;
    focused?: true;
  }>;
};

/** La page ouverte à neuf, et son instantané : le bouton « Envoyer » et le champ « Objet ». */
async function compose(): Promise<{
  snap: Snapshot;
  envoyer: Snapshot["elements"][number];
  objet: Snapshot["elements"][number];
}> {
  expect((await call("/navigate", { url: `${origin}/compose` })).status).toBe(
    200,
  );
  const { status, json: snap } = await call<Snapshot>("/snapshot", {});
  expect(status).toBe(200);
  const envoyer = snap.elements.find((each) => each.name === "Envoyer");
  const objet = snap.elements.find((each) => each.name === "Objet");
  if (!envoyer || !objet) throw new Error("The compose form is not listed.");
  return { snap, envoyer, objet };
}

async function etat(): Promise<string> {
  const { json } = await call<{ text: string }>("/read");
  return json.text;
}

beforeAll(async () => {
  if (!asked) return;
  root = await mkdtemp(join(tmpdir(), "touche-focus-"));
  site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      const page =
        url.pathname === "/compose"
          ? COMPOSE
          : url.pathname === "/reglages"
            ? reglages(
                url.searchParams.get("focus") === "a2f" ? "a2f" : "public",
              )
            : url.pathname === "/discussion"
              ? discussion(
                  url.searchParams.get("focus") === "lien"
                    ? "lien"
                    : url.searchParams.get("focus") === "objet"
                      ? "objet"
                      : "message",
                )
              : url.pathname === "/composant"
                ? COMPOSANT
                : url.pathname === "/radios"
                  ? RADIOS
                  : undefined;
      return page === undefined
        ? new Response("Not found", { status: 404 })
        : new Response(page, {
            // Le texte de la page est en français : sans le jeu de caractères, « é » se lirait « Ã© ».
            headers: { "content-type": "text/html; charset=utf-8" },
          });
    },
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
      // No API server pushes this computer a network policy, so it browses before one arrives.
      EGRESS_POLICY_REQUIRED: "0",
      PROFILES_DIR: join(root, "profiles"),
      WORKSPACE_DIR: join(root, "workspace"),
    },
    // Dans un fichier plutôt que jeté : s'il ne se ferme pas, `fermerEnfant` en cite la fin.
    stdout: Bun.file(join(root, "ordinateur.log")),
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
  // Plus que les 15 s de l'attente ci-dessus : sinon les 5 s de Bun la coupent avant son message.
}, 30_000);

// Escouade (#1146) : l'ordinateur met 2 s au moins à se fermer (il écrit les profils de ses
// navigateurs), et davantage sur un runner chargé. `fermerEnfant` borne l'attente à 15 s et dit ce
// qui reste s'il ne sort pas ; le délai du hook doit la dépasser.
afterAll(async () => {
  if (!asked) return;
  try {
    if (child)
      await fermerEnfant(child, {
        nom: "L'ordinateur",
        journal: join(root, "ordinateur.log"),
      });
  } finally {
    await site?.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

describe.skipIf(!asked)(
  "une touche sans ref, jugée sur l'élément qui avait le focus (#815)",
  () => {
    test("l'instantané dit quel élément a le focus, et lui seul", async () => {
      const { snap, envoyer } = await compose();
      expect(envoyer.focused).toBe(true);
      expect(
        snap.elements.filter((each) => each.focused).map((each) => each.ref),
      ).toEqual([envoyer.ref]);
    });

    test("Entrée sur le bouton qui a toujours le focus le presse", async () => {
      const { snap, envoyer } = await compose();
      const pressed = await call("/key", {
        key: "Enter",
        focused: envoyer.ref,
        snapshotId: snap.snapshotId,
      });
      expect(pressed.status).toBe(200);
      expect(await etat()).toContain("Envoyé 1");
    });

    test("le focus a bougé depuis l'instantané : la touche est refusée, et rien n'est envoyé", async () => {
      const { snap, envoyer, objet } = await compose();
      // Une frappe dans un autre champ y déplace le focus.
      expect(
        (
          await call("/type", {
            ref: objet.ref,
            snapshotId: snap.snapshotId,
            text: "Bonjour",
          })
        ).status,
      ).toBe(200);

      const refused = await call<{ error?: string; stale?: boolean }>("/key", {
        key: "Enter",
        focused: envoyer.ref,
        snapshotId: snap.snapshotId,
      });
      expect(refused.status).toBe(409);
      expect(refused.json).toEqual({ error: FOCUS_MOVED, stale: true });
      expect(await etat()).toContain("Rien envoyé");
    });

    test("un instantané remplacé depuis : la touche est refusée comme une ref périmée", async () => {
      const { snap, envoyer } = await compose();
      expect((await call("/snapshot", {})).status).toBe(200);
      const refused = await call<{ stale?: boolean }>("/key", {
        key: "Space",
        focused: envoyer.ref,
        snapshotId: snap.snapshotId,
      });
      expect(refused.status).toBe(409);
      expect(refused.json.stale).toBe(true);
      expect(await etat()).toContain("Rien envoyé");
    });

    test("sans élément jugé, une touche sans ref presse ce qui a le focus, comme avant", async () => {
      await compose();
      expect((await call("/key", { key: "Enter" })).status).toBe(200);
      expect(await etat()).toContain("Envoyé 1");
    });
  },
);

/** La page de réglages ouverte à neuf, l'interrupteur nommé au focus, et son instantané. */
async function reglagesOuverts(focus: "public" | "a2f"): Promise<{
  snap: Snapshot;
  interrupteur: Snapshot["elements"][number];
  nom: Snapshot["elements"][number];
}> {
  expect(
    (await call("/navigate", { url: `${origin}/reglages?focus=${focus}` }))
      .status,
  ).toBe(200);
  const { status, json: snap } = await call<Snapshot>("/snapshot", {});
  expect(status).toBe(200);
  const name = focus === "public" ? "Rendre public" : "Double authentification";
  const interrupteur = snap.elements.find((each) => each.name === name);
  const nom = snap.elements.find((each) => each.name === "Nom");
  if (!interrupteur || !nom) throw new Error("The settings are not listed.");
  return { snap, interrupteur, nom };
}

describe.skipIf(!asked)(
  "Espace sans ref sur l'interrupteur qui a le focus (#826)",
  () => {
    test.each(["public", "a2f"] as const)(
      "l'interrupteur « %s » a le focus : l'instantané le dit, et Espace, vérifiée, le bascule",
      async (focus) => {
        const { snap, interrupteur } = await reglagesOuverts(focus);
        expect(interrupteur.role).toBe("switch");
        expect(interrupteur.focused).toBe(true);
        expect(
          snap.elements.filter((each) => each.focused).map((each) => each.ref),
        ).toEqual([interrupteur.ref]);

        const pressed = await call("/key", {
          key: "Space",
          focused: interrupteur.ref,
          snapshotId: snap.snapshotId,
        });
        expect(pressed.status).toBe(200);
        expect(await etat()).toContain(
          focus === "public"
            ? "Public true, A2F false"
            : "Public false, A2F true",
        );
      },
    );

    test("Entrée bascule l'interrupteur fait d'un bouton, comme un clic", async () => {
      const { snap, interrupteur } = await reglagesOuverts("public");
      const pressed = await call("/key", {
        key: "Enter",
        focused: interrupteur.ref,
        snapshotId: snap.snapshotId,
      });
      expect(pressed.status).toBe(200);
      expect(await etat()).toContain("Public true");
    });

    test("le focus a bougé depuis l'instantané : la touche est refusée, et rien n'est basculé", async () => {
      const { snap, interrupteur, nom } = await reglagesOuverts("public");
      expect(
        (
          await call("/type", {
            ref: nom.ref,
            snapshotId: snap.snapshotId,
            text: "Camille",
          })
        ).status,
      ).toBe(200);

      const refused = await call<{ error?: string; stale?: boolean }>("/key", {
        key: "Space",
        focused: interrupteur.ref,
        snapshotId: snap.snapshotId,
      });
      expect(refused.status).toBe(409);
      expect(refused.json).toEqual({ error: FOCUS_MOVED, stale: true });
      expect(await etat()).toContain("Public false, A2F false");
    });
  },
);

/** La page de discussion ouverte à neuf, l'élément nommé au focus, et son instantané. */
async function discussionOuverte(focus: "message" | "lien" | "objet"): Promise<{
  snap: Snapshot;
  focused: Snapshot["elements"][number];
  objet: Snapshot["elements"][number];
}> {
  expect(
    (await call("/navigate", { url: `${origin}/discussion?focus=${focus}` }))
      .status,
  ).toBe(200);
  const { status, json: snap } = await call<Snapshot>("/snapshot", {});
  expect(status).toBe(200);
  const name =
    focus === "message" ? "Message" : focus === "lien" ? "Supprimer" : "Objet";
  const focused = snap.elements.find((each) => each.name === name);
  const objet = snap.elements.find((each) => each.name === "Objet");
  if (!focused || !objet) throw new Error("The conversation is not listed.");
  return { snap, focused, objet };
}

describe.skipIf(!asked)(
  "une touche d'envoi sans ref dans la zone de message ou sur le lien qui a le focus (#828)",
  () => {
    test.each(["Enter", "\n", "\r"])(
      "la zone « Message » a le focus : l'instantané le dit, et « %j », vérifiée, envoie comme Entrée",
      async (key) => {
        const { snap, focused } = await discussionOuverte("message");
        expect(focused.role).toBe("textbox");
        expect(focused.focused).toBe(true);
        const pressed = await call("/key", {
          key,
          focused: focused.ref,
          snapshotId: snap.snapshotId,
        });
        expect(pressed.status).toBe(200);
        expect(await etat()).toContain("Envoyé par Entrée");
      },
    );

    test.each([
      ["Control+\n", "ctrl"],
      ["Meta+\n", "meta"],
      ["Control+\r", "ctrl"],
    ])(
      "« %j » dans la zone « Message » fait partir le raccourci d'envoi de la page",
      async (key, tenue) => {
        await discussionOuverte("message");
        expect((await call("/key", { key })).status).toBe(200);
        expect(await etat()).toContain(`Envoyé par le raccourci ${tenue}`);
      },
    );

    test("Maj+« \\n » dans la zone passe à la ligne, sans rien envoyer", async () => {
      await discussionOuverte("message");
      expect((await call("/key", { key: "Shift+\n" })).status).toBe(200);
      expect(await etat()).toContain("Rien envoyé");
    });

    test("le focus a bougé depuis l'instantané : « \\n » est refusée, et rien n'est envoyé", async () => {
      const { snap, focused, objet } = await discussionOuverte("message");
      expect(
        (
          await call("/type", {
            ref: objet.ref,
            snapshotId: snap.snapshotId,
            text: "Bonjour",
          })
        ).status,
      ).toBe(200);
      const refused = await call<{ error?: string; stale?: boolean }>("/key", {
        key: "\n",
        focused: focused.ref,
        snapshotId: snap.snapshotId,
      });
      expect(refused.status).toBe(409);
      expect(refused.json).toEqual({ error: FOCUS_MOVED, stale: true });
      expect(await etat()).toContain("Rien envoyé");
    });

    test.each([
      ["Control+Enter", "ctrl"],
      ["Meta+\n", "meta"],
      ["Alt+Enter", "alt"],
    ])(
      "« %j » sur le lien « Supprimer » qui a le focus l'active : son gestionnaire s'exécute",
      async (key, tenue) => {
        const { snap, focused } = await discussionOuverte("lien");
        expect(focused.role).toBe("link");
        expect(focused.focused).toBe(true);
        const pressed = await call("/key", {
          key,
          focused: focused.ref,
          snapshotId: snap.snapshotId,
        });
        expect(pressed.status).toBe(200);
        expect(await etat()).toContain(`Supprimé par le lien ${tenue}`);
      },
    );
  },
);

/** Les éléments que le dernier instantané marque au focus, par leur nom. */
async function auFocus(): Promise<string[]> {
  const { json: snap } = await call<Snapshot>("/snapshot", {});
  return snap.elements.filter((each) => each.focused).map((each) => each.name);
}

/** L'élément de ce nom dans l'instantané, ou une erreur. */
function nomme(snap: Snapshot, name: string): Snapshot["elements"][number] {
  const found = snap.elements.find((each) => each.name === name);
  if (!found) throw new Error(`${name} is not listed.`);
  return found;
}

describe.skipIf(!asked)(
  "une frappe par ref, puis une touche sans ref (#834)",
  () => {
    test.each(["lien", "message"] as const)(
      "l'instantané marquait « %s » : une frappe dans « Message » ou « Objet » y met le focus, et l'instantané suivant le dit",
      async (focus) => {
        for (const name of ["Message", "Objet"]) {
          const { snap } = await discussionOuverte(focus);
          const typed = await call("/type", {
            ref: nomme(snap, name).ref,
            snapshotId: snap.snapshotId,
            text: "Bonjour",
          });
          expect(typed.status).toBe(200);
          expect(await auFocus()).toEqual([name]);
        }
      },
    );

    test.each(["Enter", "\n"])(
      "l'instantané marquait le lien : après une frappe dans « Message », « %j » vérifiée sur la zone tapée envoie",
      async (key) => {
        const { snap } = await discussionOuverte("lien");
        const message = nomme(snap, "Message");
        expect(
          (
            await call("/type", {
              ref: message.ref,
              snapshotId: snap.snapshotId,
              text: "Bonjour",
            })
          ).status,
        ).toBe(200);
        const pressed = await call("/key", {
          key,
          focused: message.ref,
          snapshotId: snap.snapshotId,
        });
        expect(pressed.status).toBe(200);
        expect(await etat()).toContain("Envoyé par Entrée");
      },
    );

    test("une liste déroulante native se choisit sans prendre le focus : la zone « Message » le garde", async () => {
      const { snap } = await discussionOuverte("message");
      const typed = await call("/type", {
        ref: nomme(snap, "Priorité").ref,
        snapshotId: snap.snapshotId,
        text: "Haute",
      });
      expect(typed.status).toBe(200);
      const { json: after } = await call<
        Snapshot & { elements: Array<{ name: string; value?: string }> }
      >("/snapshot", {});
      expect(
        after.elements.filter((each) => each.focused).map((each) => each.name),
      ).toEqual(["Message"]);
      expect(
        after.elements.find((each) => each.name === "Priorité")?.value,
      ).toBe("Haute");
    });

    test("avec Entrée, la liste déroulante reçoit le focus", async () => {
      const { snap } = await discussionOuverte("message");
      const typed = await call("/type", {
        ref: nomme(snap, "Priorité").ref,
        snapshotId: snap.snapshotId,
        text: "Haute",
        submit: true,
      });
      expect(typed.status).toBe(200);
      expect(await auFocus()).toEqual(["Priorité"]);
      expect(await etat()).toContain("Rien envoyé");
    });
  },
);

/** La page du composant web ouverte à neuf, et son instantané pris par l'ordinateur. */
async function composantOuvert(): Promise<Snapshot> {
  expect((await call("/navigate", { url: `${origin}/composant` })).status).toBe(
    200,
  );
  const { status, json: snap } = await call<Snapshot>("/snapshot", {});
  expect(status).toBe(200);
  return snap;
}

/** L'appel du modèle, tel que la porte le reçoit par la continuation. */
function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-834",
    threadId: "thread-834",
    toolCallId: `call-${toolName}`,
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

describe.skipIf(!asked)(
  "une zone de message dans un composant web (#834, revue de la PR 836)",
  () => {
    test("tapée par sa ref, elle a le focus : Entrée vérifiée sur elle envoie", async () => {
      const snap = await composantOuvert();
      expect(nomme(snap, "Rechercher un message").focused).toBe(true);
      const message = nomme(snap, "Message");
      expect(
        (
          await call("/type", {
            ref: message.ref,
            snapshotId: snap.snapshotId,
            text: "Bonjour",
          })
        ).status,
      ).toBe(200);
      const pressed = await call("/key", {
        key: "Enter",
        focused: message.ref,
        snapshotId: snap.snapshotId,
      });
      expect(pressed.status).toBe(200);
      expect(await etat()).toContain("Envoyé par Entrée : Bonjour");
    });

    test("le focus parti sur la recherche : la touche vérifiée sur la zone est refusée, et rien n'est envoyé", async () => {
      const snap = await composantOuvert();
      const message = nomme(snap, "Message");
      for (const ref of [message.ref, nomme(snap, "Rechercher un message").ref])
        expect(
          (
            await call("/type", {
              ref,
              snapshotId: snap.snapshotId,
              text: "Bonjour",
            })
          ).status,
        ).toBe(200);
      const refused = await call<{ error?: string; stale?: boolean }>("/key", {
        key: "Enter",
        focused: message.ref,
        snapshotId: snap.snapshotId,
      });
      expect(refused.status).toBe(409);
      expect(refused.json).toEqual({ error: FOCUS_MOVED, stale: true });
      expect(await etat()).toContain("Rien envoyé");
    });

    test("par la passerelle du serveur : la frappe par ref, puis Entrée sans ref, ouvre la carte d'un envoi qui nomme la zone, et la touche autorisée part", async () => {
      await composantOuvert();
      const provider: ComputerProvider = {
        name: "this-test",
        isolation: "per-person",
        locate: async () => base,
        status: async (seat) => ({ botId: seat.botId, state: "ready" }),
        stop: async () => ({ wasRunning: true }),
        reset: async () => ({ cleared: true }),
        list: async () => [],
      };
      // La porte note la carte et la laisse passer, comme la personne qui autorise.
      const asked: ApprovalCandidate[] = [];
      const gateway = createComputerGateway({
        provider,
        auditStore: { insert: async () => {} },
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
        approvalGate: async (candidate) => {
          asked.push(candidate);
          return undefined;
        },
        snapshots: createInMemorySnapshotStore(),
        token: TOKEN,
      });
      const seat = botSeat(BOT);
      const actor = { id: "personne-834" };
      const snap = await gateway.snapshot(seat);
      const message = snap.elements.find((each) => each.name === "Message");
      if (!message) throw new Error("Message is not listed.");

      const typed = {
        ref: message.ref,
        snapshotId: snap.snapshotId,
        text: "Bonjour",
      };
      await withApprovalContext(continuation("computer_type", typed), () =>
        gateway.type(seat, actor, typed),
      );
      await withApprovalContext(
        continuation("computer_key", { key: "Enter" }),
        () => gateway.key(seat, actor, { key: "Enter" }),
      );

      const touche = asked.findLast((each) => each.toolRef === "computer_key");
      if (!touche) throw new Error("The gate saw no key.");
      expect(
        (touche.target as { element?: { name?: string } } | undefined)?.element
          ?.name,
      ).toBe("Message");
      expect(safetyRequirement(touche)?.id).toBe("sending");
      expect(
        await decideAction({
          candidate: touche,
          team: [],
          personal: [],
          conversation: [],
          customRulesEnabled: true,
          autoReview: false,
          askBeforeChanges: false,
          actionKinds: {},
        }),
      ).toMatchObject({ behaviour: "ask", kind: "sending" });
      expect(await etat()).toContain("Envoyé par Entrée : Bonjour");
    });
  },
);

/**
 * Escouade (#837) : la passerelle du serveur, jouée contre ce processus. La porte note chaque carte et
 * la laisse passer, comme la personne qui autorise.
 */
function passerelle() {
  const provider: ComputerProvider = {
    name: "this-test",
    isolation: "per-person",
    locate: async () => base,
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
  };
  const cartes: ApprovalCandidate[] = [];
  const gateway = createComputerGateway({
    provider,
    auditStore: { insert: async () => {} },
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate: async (candidate) => {
      cartes.push(candidate);
      return undefined;
    },
    snapshots: createInMemorySnapshotStore(),
    token: TOKEN,
  });
  const seat = botSeat(BOT);
  const actor = { id: "personne-837" };
  return {
    cartes,
    snapshot: () => gateway.snapshot(seat),
    taper: (input: { ref: string; snapshotId: number; text: string }) =>
      withApprovalContext(continuation("computer_type", input), () =>
        gateway.type(seat, actor, input),
      ),
    presser: (input: { key: string; ref?: string; snapshotId?: number }) =>
      withApprovalContext(continuation("computer_key", input), () =>
        gateway.key(seat, actor, input),
      ),
    /**
     * Le nom de l'élément sur lequel la dernière touche a été jugée, et la décision de la porte, sous
     * les réglages de l'administrateur donnés (#1006), ceux par défaut sinon.
     */
    derniereTouche: async (
      actionKinds: Partial<Record<ActionKind, ActionKindPolicy>> = {},
    ) => {
      const touche = cartes.findLast((each) => each.toolRef === "computer_key");
      if (!touche) throw new Error("The gate saw no key.");
      return {
        element: (touche.target as { element?: { name?: string } } | undefined)
          ?.element?.name,
        decision: await decideAction({
          candidate: touche,
          team: [],
          personal: [],
          conversation: [],
          customRulesEnabled: true,
          autoReview: false,
          askBeforeChanges: false,
          actionKinds,
        }),
      };
    },
  };
}

describe.skipIf(!asked)(
  "une touche par ref, et le focus après elle (#837)",
  () => {
    test.each([
      ["End", true],
      ["Home", true],
      ["ArrowLeft", true],
      ["a", true],
      ["Tab", false],
      ["Shift+Tab", false],
    ] as const)(
      "« %s » par ref dans « Message » : l'ordinateur dit si la zone a encore le focus (%p)",
      async (key, kept) => {
        const { snap } = await discussionOuverte("objet");
        const pressed = await call<{ focusKept?: boolean }>("/key", {
          key,
          ref: nomme(snap, "Message").ref,
          snapshotId: snap.snapshotId,
        });
        expect(pressed.status).toBe(200);
        expect(pressed.json.focusKept).toBe(kept);
        expect((await auFocus()).includes("Message")).toBe(kept);
      },
    );

    test("une flèche dans un groupe de boutons radio coche le suivant et y déplace le focus : l'ordinateur le dit", async () => {
      expect(
        (await call("/navigate", { url: `${origin}/radios` })).status,
      ).toBe(200);
      const { json: snap } = await call<Snapshot>("/snapshot", {});
      const pressed = await call<{ focusKept?: boolean }>("/key", {
        key: "ArrowDown",
        ref: nomme(snap, "Normale").ref,
        snapshotId: snap.snapshotId,
      });
      expect(pressed.status).toBe(200);
      expect(pressed.json.focusKept).toBe(false);
      expect(await auFocus()).toEqual(["Urgente"]);
    });

    test("une touche sans ref ne dit rien du focus", async () => {
      await discussionOuverte("message");
      const pressed = await call("/key", { key: "End" });
      expect(pressed.status).toBe(200);
      expect(pressed.json).not.toHaveProperty("focusKept");
    });

    test("par la passerelle du serveur : `End` par ref dans « Message » après une frappe dans « Objet », puis Entrée sans ref, ouvre la carte d'un envoi qui nomme la zone, et la touche autorisée part", async () => {
      await discussionOuverte("lien");
      const serveur = passerelle();
      const snap = await serveur.snapshot();
      const ref = (name: string) => {
        const found = snap.elements.find((each) => each.name === name);
        if (!found) throw new Error(`${name} is not listed.`);
        return found.ref;
      };
      await serveur.taper({
        ref: ref("Objet"),
        snapshotId: snap.snapshotId,
        text: "Compte rendu",
      });
      const pressed = await serveur.presser({
        key: "End",
        ref: ref("Message"),
        snapshotId: snap.snapshotId,
      });
      expect(pressed).not.toHaveProperty("focusKept");
      await serveur.presser({ key: "Enter" });
      const touche = await serveur.derniereTouche();
      expect(touche.element).toBe("Message");
      expect(touche.decision).toMatchObject({
        behaviour: "ask",
        kind: "sending",
      });
      expect(await etat()).toContain("Envoyé par Entrée");
    });
  },
);

describe.skipIf(!asked)(
  "une frappe et Entrée sans ref en appels parallèles, par la passerelle du serveur (#837)",
  () => {
    test("la frappe d'abord : la touche se juge sur « Message », la carte d'un envoi la nomme, et la touche autorisée part", async () => {
      await discussionOuverte("objet");
      const serveur = passerelle();
      const snap = await serveur.snapshot();
      const message = snap.elements.find((each) => each.name === "Message");
      if (!message) throw new Error("Message is not listed.");
      await Promise.all([
        serveur.taper({
          ref: message.ref,
          snapshotId: snap.snapshotId,
          text: "Bonjour",
        }),
        serveur.presser({ key: "Enter" }),
      ]);
      const touche = await serveur.derniereTouche();
      expect(touche.element).toBe("Message");
      expect(touche.decision).toMatchObject({
        behaviour: "ask",
        kind: "sending",
      });
      expect(await etat()).toContain("Envoyé par Entrée");
    });

    test("la touche d'abord : elle se juge sur « Objet », sans carte, et part de lui avant la frappe : rien n'est envoyé", async () => {
      await discussionOuverte("objet");
      const serveur = passerelle();
      const snap = await serveur.snapshot();
      const message = snap.elements.find((each) => each.name === "Message");
      if (!message) throw new Error("Message is not listed.");
      await Promise.all([
        serveur.presser({ key: "Enter" }),
        serveur.taper({
          ref: message.ref,
          snapshotId: snap.snapshotId,
          text: "Bonjour",
        }),
      ]);
      const touche = await serveur.derniereTouche();
      expect(touche.element).toBeUndefined();
      expect(touche.decision).not.toMatchObject({ behaviour: "ask" });
      expect(await etat()).toContain("Rien envoyé");
      expect(await auFocus()).toEqual(["Message"]);
    });
  },
);

/**
 * Escouade (#978, relevé par la revue de la PR 968) : une touche tenue sous un autre nom. Chrome la
 * reçoit comme sa touche simple (Playwright tient `ControlLeft` comme Control), et la porte des
 * validations la juge comme elle. Une combinaison dont une touche tenue n'en est pas une (`Enter+a`)
 * presse l'élément au focus : la porte la soumet à chaque fois, carte fermée.
 */
describe.skipIf(!asked)(
  "une touche tenue sous un autre nom, et la combinaison que la porte ne sait pas lire (#978)",
  () => {
    test.each([
      ["ControlLeft+Enter", "ctrl"],
      ["ControlRight+\n", "ctrl"],
      ["MetaLeft+Enter", "meta"],
      ["MetaRight+\r", "meta"],
      // `ControlOrMeta` : Meta sous macOS, Control ailleurs, donc sur l'ordinateur.
      ["ControlOrMeta+Enter", process.platform === "darwin" ? "meta" : "ctrl"],
    ])(
      "« %j » dans la zone « Message » fait partir le raccourci d'envoi de la page, et la porte demande comme pour un envoi",
      async (key, tenue) => {
        await discussionOuverte("message");
        const serveur = passerelle();
        await serveur.snapshot();
        await serveur.presser({ key });
        const touche = await serveur.derniereTouche();
        expect(touche.decision).toMatchObject({
          behaviour: "ask",
          kind: "sending",
        });
        expect(await etat()).toContain(`Envoyé par le raccourci ${tenue}`);
      },
    );

    test.each(["AltLeft+Enter", "AltRight+Enter"])(
      "« %j » sur le lien « Supprimer » qui a le focus l'active, et la porte demande comme pour un clic sur lui",
      async (key) => {
        await discussionOuverte("lien");
        const serveur = passerelle();
        await serveur.snapshot();
        await serveur.presser({ key });
        const touche = await serveur.derniereTouche();
        expect(touche.element).toBe("Supprimer");
        expect(touche.decision).toMatchObject({
          behaviour: "ask",
          kind: "deleting",
        });
        expect(await etat()).toContain("Supprimé par le lien alt");
      },
    );

    test("« ShiftLeft+\\n » dans la zone passe à la ligne, sans rien envoyer, et sans carte, comme Maj+« \\n »", async () => {
      await discussionOuverte("message");
      const serveur = passerelle();
      await serveur.snapshot();
      await serveur.presser({ key: "ShiftLeft+\n" });
      const touche = await serveur.derniereTouche();
      expect(touche.decision).not.toMatchObject({ behaviour: "ask" });
      expect(await etat()).toContain("Rien envoyé");
    });

    test("« ShiftRight+Enter » sur le bouton « Envoyer » qui a le focus le clique, et la porte demande comme pour un clic", async () => {
      await compose();
      const serveur = passerelle();
      await serveur.snapshot();
      await serveur.presser({ key: "ShiftRight+Enter" });
      const touche = await serveur.derniereTouche();
      expect(touche.element).toBe("Envoyer");
      expect(touche.decision).toMatchObject({
        behaviour: "ask",
        kind: "sending",
      });
      expect(await etat()).toContain("Envoyé 1");
    });

    test("« Enter+a » presse Entrée sans la tenir : le bouton « Envoyer » au focus est cliqué, et la porte demande à chaque fois", async () => {
      await compose();
      const serveur = passerelle();
      await serveur.snapshot();
      await serveur.presser({ key: "Enter+a" });
      const touche = await serveur.derniereTouche();
      expect(touche.decision).toMatchObject({
        behaviour: "ask",
        kind: "sending",
        closed: true,
      });
      expect(await etat()).toContain("Envoyé 1");
    });

    /*
     * Escouade (#1006, relevé par la revue de la PR 988) : `Tab+Enter` presse Tab, qui déplace le
     * focus, puis Entrée sur l'élément suivant, ici le lien « Supprimer ». La porte ne connaît que la
     * zone « Message », qui ne change rien à son jugement : la touche se juge sans élément, comme un
     * envoi. Sa carte dit que l'élément suivant n'est pas connu, et les suppressions laissées aux
     * membres s'y appliquent.
     */
    test("« Tab+Enter » dans la zone « Message » qui a le focus presse l'élément suivant, le lien « Supprimer » : la porte dit qu'elle ne le connaît pas, et applique le réglage le plus strict", async () => {
      await discussionOuverte("message");
      const serveur = passerelle();
      await serveur.snapshot();
      await serveur.presser({ key: "Tab+Enter" });
      expect(await etat()).toContain("Supprimé par le lien");
      const parDefaut = await serveur.derniereTouche();
      expect(parDefaut.element).toBeUndefined();
      expect(parDefaut.decision).toMatchObject({
        behaviour: "ask",
        kind: "sending",
        closed: true,
        reasonId: "key_element_unknown",
      });
      const laissees = await serveur.derniereTouche({ deleting: "hand_off" });
      expect(laissees.decision).toMatchObject({
        behaviour: "hand_off",
        kind: "deleting",
        reasonId: "key_element_unknown_yours",
      });
    });

    test("« Enter+a » dans la zone « Message » qui a le focus envoie comme Entrée, et la porte demande à chaque fois", async () => {
      await discussionOuverte("message");
      const serveur = passerelle();
      await serveur.snapshot();
      await serveur.presser({ key: "Enter+a" });
      const touche = await serveur.derniereTouche();
      expect(touche.decision).toMatchObject({
        behaviour: "ask",
        kind: "sending",
        closed: true,
      });
      expect(await etat()).toContain("Envoyé par Entrée");
    });
  },
);
