// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1969) : un fichier que la page fait télécharger, par le vrai processus de l'ordinateur, un
 * vrai Chromium et la vraie passerelle. Le collègue IA lit que le fichier n'est pas dans son dossier,
 * et ne l'a qu'après l'y avoir enregistré, par une écriture jugée et inscrite comme les autres.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/telechargement-computer.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComputerGateway } from "../../server/src/computer/gateway";
import { botSeat } from "../../server/src/computer/computer-key";
import { reservePort } from "../../tests/support/reserved-port";

const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";
const TOKEN = "telechargement-computer-token";
const SEAT = botSeat("bot-telechargement");
const ACTOR = { id: "alice" };
const TRANSCRIPTION = "WEBVTT\n\n00:01.000 --> 00:02.000\nBonjour à tous.\n";

let root = "";
let base = "";
let origin = "";
let child: ReturnType<typeof Bun.spawn> | undefined;
let site: ReturnType<typeof Bun.serve> | undefined;
let gateway: ReturnType<typeof createComputerGateway>;
let deny: string[] = [];
const rows: { eventType: string; payload?: Record<string, unknown> }[] = [];

// `window.URL` : dans un attribut `onclick`, `URL` seul est `document.URL`, une chaîne.
const bouton = (nom: string, octets: string) =>
  `<button onclick="const a=document.createElement('a');a.href=window.URL.createObjectURL(new Blob([${octets}]));a.download='${nom}';a.click()">Exporter</button>`;

const PAGES: Record<string, string> = {
  "/export": `<title>Réunion</title>${bouton("e.txt", "'Compte rendu'")}`,
  "/gros": `<title>Réunion</title>${bouton("gros.bin", "new Uint8Array(1000001)")}`,
  "/lien": `<title>Réunion</title><a href="/dl">Transcription</a>`,
  "/simple": `<title>Réunion</title><button>Rien</button>`,
};

beforeAll(async () => {
  if (!asked) return;
  root = await mkdtemp(join(tmpdir(), "telechargement-"));
  site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/dl")
        return new Response(TRANSCRIPTION, {
          headers: {
            "content-type": "text/vtt",
            "content-disposition": "attachment; filename=t.vtt",
          },
        });
      const html = PAGES[pathname];
      return html
        ? new Response(`<!doctype html><meta charset=utf-8>${html}`, {
            headers: { "content-type": "text/html" },
          })
        : new Response("Not found", { status: 404 });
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
    const ready = await fetch(`${base}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) break;
    if (Date.now() > deadline) throw new Error("The computer did not start.");
    await Bun.sleep(50);
  }
  gateway = createComputerGateway({
    provider: {
      name: "local",
      isolation: "shared",
      locate: async () => base,
    } as never,
    token: TOKEN,
    allowPrivateHosts: true,
    policy: () => ({ mode: "enforce", deny, allow: ["true"] }),
    auditStore: {
      insert: async (row: (typeof rows)[number]) => {
        rows.push(row);
      },
    } as never,
  });
}, 30_000);

afterAll(async () => {
  child?.kill();
  if (child) await child.exited;
  await site?.stop(true);
  if (root) await rm(root, { recursive: true, force: true });
});

/** Ouvre la page et clique son seul bouton ou lien. */
async function geste(page: string) {
  await gateway.navigate(SEAT, ACTOR, `${origin}${page}`);
  const snapshot = await gateway.snapshot(SEAT);
  const ref = snapshot.elements[0]?.ref ?? "";
  return gateway.click(SEAT, ACTOR, { ref, snapshotId: snapshot.snapshotId });
}

const dossier = async () =>
  (await gateway.listFiles(SEAT, ACTOR, {})).entries.map(({ path }) => path);

/** Ce que lit le collègue IA quand son identifiant ne désigne plus rien. */
const EXPIRE =
  "There is no downloaded file waiting under that id: it was already saved, five newer files took its place, or the browser closed. List your files, and download it again if it is not there.";

function pret(result: Awaited<ReturnType<typeof geste>>) {
  const [fichier] = result.downloads ?? [];
  if (fichier?.state !== "ready")
    throw new Error(`Pas de fichier en attente : ${JSON.stringify(result)}`);
  return fichier;
}

describe.skipIf(!asked)("un fichier que la page fait télécharger", () => {
  test("un bouton qui le fabrique dans la page : le clic dit qu'il n'est pas dans le dossier, et comment le garder", async () => {
    const clic = await geste("/export");
    const fichier = pret(clic);
    expect(fichier).toMatchObject({ name: "e.txt", bytes: 12 });
    expect(clic.untrusted).toContain("Untrusted fields: downloads.");
    expect(clic.downloadNote).toContain("not in your workspace yet");
    expect(clic.downloadNote).toContain(fichier.id);
    expect(clic.downloadNote).not.toContain("e.txt");
    expect(await dossier()).toEqual([]);

    rows.length = 0;
    expect(
      await gateway.writeFile(SEAT, ACTOR, {
        path: "reunion/compte-rendu.txt",
        download: fichier.id,
      }),
    ).toEqual({
      path: "reunion/compte-rendu.txt",
      bytes: 12,
      appended: false,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: {
        action: "computer_write_file",
        file: "reunion/compte-rendu.txt",
      },
    });
    const lu = await gateway.readFile(SEAT, ACTOR, {
      path: "reunion/compte-rendu.txt",
    });
    expect(lu.text).toBe("Compte rendu");
    // Posé une fois, il n'attend plus.
    await expect(
      gateway.writeFile(SEAT, ACTOR, {
        path: "encore.txt",
        download: fichier.id,
      }),
    ).rejects.toThrow(EXPIRE);
  }, 60_000);

  test("l'identifiant expire au cinquième fichier plus récent : la réponse l'annonce, et le refus dit pourquoi et quoi faire", async () => {
    const clic = await geste("/export");
    const premier = pret(clic);
    expect(clic.downloadNote).toContain(
      "the file waits only until your browser closes or five newer files arrive",
    );
    const suivants: string[] = [];
    for (let n = 0; n < 5; n += 1)
      suivants.push(pret(await geste("/export")).id);
    await expect(
      gateway.writeFile(SEAT, ACTOR, {
        path: "expire.txt",
        download: premier.id,
      }),
    ).rejects.toThrow(EXPIRE);
    // Les cinq plus récents attendent toujours.
    await gateway.writeFile(SEAT, ACTOR, {
      path: "recent.txt",
      download: suivants[0] ?? "",
    });
    const fichiers = await dossier();
    expect(fichiers).toContain("recent.txt");
    expect(fichiers).not.toContain("expire.txt");
  }, 60_000);

  test("un lien vers un fichier : la réponse dit un téléchargement, sans le message de Playwright, et le registre aussi", async () => {
    rows.length = 0;
    const clic = await geste("/lien");
    const fichier = pret(clic);
    expect(fichier).toMatchObject({
      name: "t.vtt",
      bytes: Buffer.byteLength(TRANSCRIPTION),
    });
    expect(clic.downloadNote).toStartWith(
      "That address is a file: the browser started a download and stayed on the page it was on.",
    );
    expect(clic.url).toBe(`${origin}/lien`);
    expect(JSON.stringify([clic, rows])).not.toMatch(/goto|Call log|\\u001b/);

    const ouvert = await gateway.navigate(SEAT, ACTOR, `${origin}/dl`);
    expect(ouvert.downloads?.[0]?.state).toBe("ready");
    expect(ouvert.untrusted).toContain("downloads");
  }, 60_000);

  test("jamais un fichier existant remplacé, ni un dépôt qu'une règle refuse", async () => {
    await gateway.writeFile(SEAT, ACTOR, {
      path: "notes.txt",
      contents: "à moi",
    });
    const { id } = pret(await geste("/export"));
    await expect(
      gateway.writeFile(SEAT, ACTOR, { path: "notes.txt", download: id }),
    ).rejects.toThrow("There is already something at notes.txt");
    expect(
      (await gateway.readFile(SEAT, ACTOR, { path: "notes.txt" })).text,
    ).toBe("à moi");
    await expect(
      gateway.writeFile(SEAT, ACTOR, { path: "../dehors.txt", download: id }),
    ).rejects.toThrow("..");
    deny = ['tool.name == "computer_write_file"'];
    try {
      await expect(
        gateway.writeFile(SEAT, ACTOR, { path: "refuse.txt", download: id }),
      ).rejects.toThrow();
    } finally {
      deny = [];
    }
    expect(await dossier()).not.toContain("refuse.txt");
  }, 60_000);

  test("trop gros : le collègue IA lit qu'il ne l'a pas, et pourquoi", async () => {
    const clic = await geste("/gros");
    expect(clic.downloads).toEqual([
      { name: "gros.bin", state: "lost", problem: "too_large" },
    ]);
    expect(clic.downloadNote).toContain("larger than the 1,000,000 bytes");
  }, 60_000);

  test("un clic sans téléchargement ne dit rien de plus ; une adresse sans réponse rend une phrase", async () => {
    const clic = await geste("/simple");
    expect(clic).not.toHaveProperty("downloads");
    expect(clic).not.toHaveProperty("downloadNote");
    expect(clic).not.toHaveProperty("untrusted");
    const port = await reservePort();
    const echec = await gateway
      .navigate(SEAT, ACTOR, `http://127.0.0.1:${port}/`)
      .catch((error: Error) => error.message);
    expect(echec).toMatch(
      new RegExp(
        `^127\\.0\\.0\\.1:${port} (refused the connection|did not load)\\.$`,
      ),
    );
  }, 60_000);
});
