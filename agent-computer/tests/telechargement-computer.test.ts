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
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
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
let temporaire = "";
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

/** Un bouton qui exporte huit fichiers, à cet intervalle. */
const huit = (ms: number) =>
  `<button onclick="for(let n=1;n<9;n++)setTimeout(()=>{const a=document.createElement('a');a.href=window.URL.createObjectURL(new Blob(['f'+n]));a.download='f'+n+'.txt';a.click()},n*${ms})">Exporter</button>`;

/** Ce que le site a envoyé de chaque fichier. */
const envoyes: Record<string, number> = {};
const LONG = 150_000_000;
function envoie(nom: string, total: number) {
  envoyes[nom] = 0;
  return new Response(
    new ReadableStream({
      pull(suite) {
        const deja = envoyes[nom] ?? 0;
        if (deja >= total) return suite.close();
        envoyes[nom] = deja + 65_536;
        suite.enqueue(new Uint8Array(65_536));
      },
    }),
    {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename=${nom}`,
      },
    },
  );
}

const PAGES: Record<string, string> = {
  "/export": `<title>Réunion</title>${bouton("e.txt", "'Compte rendu'")}`,
  "/gros": `<title>Réunion</title>${bouton("gros.bin", "new Uint8Array(1000001)")}`,
  "/lien": `<title>Réunion</title><a href="/dl">Transcription</a>`,
  "/huit": `<title>Réunion</title>${huit(0)}`,
  "/huit-espaces": `<title>Réunion</title>${huit(20)}`,
  "/long": `<title>Réunion</title><a href="/long.bin">Archive</a>`,
  "/long-fenetre": `<title>Réunion</title><a target="_blank" href="/long.bin">Archive</a>`,
  "/personne": `<title>Réunion</title><a style="position:fixed;inset:0" href="/moyen.bin">Archive</a>`,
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
      if (pathname === "/long.bin") return envoie("long.bin", LONG);
      if (pathname === "/moyen.bin") return envoie("moyen.bin", 3_000_000);
      const html = PAGES[pathname];
      return html
        ? new Response(`<!doctype html><meta charset=utf-8>${html}`, {
            headers: { "content-type": "text/html" },
          })
        : new Response("Not found", { status: 404 });
    },
  });
  origin = `http://127.0.0.1:${site.port}`;
  temporaire = join(root, "tmp");
  await mkdir(temporaire);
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
      TMPDIR: temporaire,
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

/** Les routes de la main, que la passerelle ne porte pas. */
async function appel(path: string, body: unknown) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openbot-computer-token": TOKEN,
      "x-openbot-bot-id": "bot-telechargement",
    },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}

/** La taille de chaque fichier que le navigateur a encore en réserve. */
async function tailles(): Promise<number[]> {
  const noms = await readdir(temporaire, { recursive: true });
  const reserves = noms.filter((nom) => nom.startsWith("openbot-downloads-"));
  return Promise.all(
    reserves.map(async (nom) => {
      const info = await stat(join(temporaire, nom)).catch(() => undefined);
      return info?.isFile() ? info.size : 0;
    }),
  );
}

async function arrive(vrai: () => Promise<boolean>) {
  const limite = Date.now() + 10_000;
  while (!(await vrai())) {
    if (Date.now() > limite) throw new Error("Rien n'est arrivé à temps.");
    await Bun.sleep(50);
  }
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

  test("huit fichiers d'un coup, ou à 20 ms d'écart : chacun est dit, gardé ou perdu", async () => {
    for (const page of ["/huit", "/huit-espaces"]) {
      const clic = await geste(page);
      const dits = [...(clic.downloads ?? [])];
      const etats = new Map<string, string>();
      for (let tour = 0; tour < 5; tour += 1) {
        for (const { name, state } of dits.splice(0)) etats.set(name, state);
        await Bun.sleep(200);
        dits.push(...((await gateway.snapshot(SEAT)).downloads ?? []));
      }
      expect([...etats.keys()].sort()).toEqual(
        Array.from({ length: 8 }, (_, n) => `f${n + 1}.txt`),
      );
      expect([...etats.values()]).not.toContain("running");
      // Un fichier dit reçu peut céder sa place ensuite : son identifiant a une échéance, dite aussi.
      expect(
        [...etats.values()].filter((etat) => etat === "ready").length,
      ).toBeGreaterThanOrEqual(5);
    }
  }, 60_000);

  test("la limite de taille s'applique pendant le téléchargement, dans une autre fenêtre aussi", async () => {
    for (const page of ["/long", "/long-fenetre"]) {
      const clic = await geste(page);
      expect(clic.downloads).toEqual([
        { name: "long.bin", state: "lost", problem: "too_large" },
      ]);
      expect(envoyes["long.bin"]).toBeLessThan(LONG);
    }
    // Le navigateur efface ce qu'il avait reçu, juste après.
    await arrive(async () =>
      (await tailles()).every((taille) => taille <= 1_000_000),
    );
  }, 60_000);

  test("la personne qui a la main garde sa limite à elle, et le collègue IA n'en lit rien", async () => {
    await gateway.navigate(SEAT, ACTOR, `${origin}/personne`);
    const demande = await appel("/control/request", { reason: "Télécharger." });
    const requestId = demande.request.id;
    await appel("/control/take", { requestId, by: "alice" });
    await appel("/human/click", { x: 200, y: 200 });
    await arrive(async () =>
      (await tailles()).some((taille) => taille >= 3_000_000),
    );
    await appel("/control/release", { requestId, by: "alice" });
    expect(await gateway.snapshot(SEAT)).not.toHaveProperty("downloads");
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
