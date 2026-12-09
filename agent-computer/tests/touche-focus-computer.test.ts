// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    fetch: (request) =>
      new URL(request.url).pathname === "/compose"
        ? new Response(COMPOSE, {
            // Le texte de la page est en français : sans le jeu de caractères, « é » se lirait « Ã© ».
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
      // No API server pushes this computer a network policy, so it browses before one arrives.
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
  child?.kill();
  if (child) await child.exited;
  await site?.stop(true);
  await rm(root, { recursive: true, force: true });
});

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
