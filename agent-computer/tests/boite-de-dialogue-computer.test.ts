// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1970) : une page qui ouvre une boîte de dialogue, par le vrai processus de l'ordinateur, un
 * vrai Chromium et la vraie passerelle. Personne ne répond « OK » : le site ne reçoit rien, et le
 * collègue IA lit que la page a demandé, et que ce n'est sans doute pas parti.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/boite-de-dialogue-computer.test.ts
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComputerGateway } from "../../server/src/computer/gateway";
import { botSeat } from "../../server/src/computer/computer-key";
import { reservePort } from "../../tests/support/reserved-port";

const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";
const TOKEN = "boite-de-dialogue-computer-token";
const BOT = "bot-dialogue";
const SEAT = botSeat(BOT);
const ACTOR = { id: "alice" };

let root = "";
let base = "";
let origin = "";
let child: ReturnType<typeof Bun.spawn> | undefined;
let site: ReturnType<typeof Bun.serve> | undefined;
let gateway: ReturnType<typeof createComputerGateway>;
/** Ce que le site a reçu, hors des pages elles-mêmes. */
const recu: string[] = [];

/** Un formulaire de suivi, dont le bouton remplit la fenêtre : un clic au centre le touche. */
const formulaire = (condition: string) =>
  `<title>Suivi</title><form action=/envoi onsubmit="${condition}"><button style="position:fixed;inset:0">Envoyer</button></form>`;

const PAGES: Record<string, string> = {
  "/confirm": formulaire("return confirm('Envoyer ?')"),
  "/direct": formulaire("return true"),
  "/prompt": `<title>Suivi</title><button onclick="document.title=String(prompt('Votre nom ?','Léa'))">Signer</button>`,
  "/alert": `<title>Suivi</title><button onclick="alert('Enregistré');document.title='après'">Garder</button>`,
  "/boucle": `<title>Suivi</title><button onclick="for(let i=0;i<30;i++)confirm('Tour '+(i%10));document.title='fini'">Boucler</button>`,
  "/tard": `<title>Suivi</title><button onclick="setTimeout(()=>confirm('Toujours là ?'),700)">Attendre</button>`,
  "/quitter": `<title>Suivi</title><input aria-label=Note><script>addEventListener('beforeunload',(e)=>e.preventDefault())</script>`,
  "/ouverture": `<title>Suivi</title><script>alert('Bienvenue')</script>`,
  "/simple": `<title>Suivi</title><button>Rien</button>`,
};

async function call(path: string, body: unknown) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openbot-computer-token": TOKEN,
      "x-openbot-bot-id": BOT,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

beforeAll(async () => {
  if (!asked) return;
  root = await mkdtemp(join(tmpdir(), "boite-de-dialogue-"));
  site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      const html = PAGES[pathname];
      if (!html && pathname !== "/favicon.ico") recu.push(pathname);
      return new Response(
        `<!doctype html><meta charset=utf-8>${html ?? "<title>Reçu</title>"}`,
        { headers: { "content-type": "text/html" } },
      );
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
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    auditStore: { insert: async () => {} } as never,
  });
}, 30_000);

beforeEach(() => {
  recu.length = 0;
});

afterAll(async () => {
  child?.kill();
  if (child) await child.exited;
  await site?.stop(true);
  if (root) await rm(root, { recursive: true, force: true });
});

/** Ouvre la page et clique son seul bouton. */
async function geste(page: string) {
  await gateway.navigate(SEAT, ACTOR, `${origin}${page}`);
  const snapshot = await gateway.snapshot(SEAT);
  const ref = snapshot.elements[0]?.ref ?? "";
  return gateway.click(SEAT, ACTOR, { ref, snapshotId: snapshot.snapshotId });
}

const titre = async () => (await gateway.read(SEAT)).title;

describe.skipIf(!asked)("une page qui ouvre une boîte de dialogue", () => {
  test("« Envoyer ? » : le site ne reçoit rien, et le clic le dit non parti", async () => {
    const clic = await geste("/confirm");
    await Bun.sleep(300);
    expect(recu).toEqual([]);
    expect(clic.dialogs).toEqual([
      { kind: "confirm", text: "Envoyer ?", answer: "cancelled" },
    ]);
    expect(clic.untrusted).toContain("Untrusted fields: dialogs.");
    expect(clic.dialogNote).toContain("treat it as not sent");
    expect(clic.dialogNote).not.toContain("Envoyer");
    // Dit une fois.
    expect(await gateway.snapshot(SEAT)).not.toHaveProperty("dialogs");
  }, 60_000);

  test("les réponses sont celles de Playwright sans écouteur : `prompt` rend null, `alert` se ferme, la page se quitte", async () => {
    const saisie = await geste("/prompt");
    expect(saisie.dialogs).toEqual([
      { kind: "prompt", text: "Votre nom ?", answer: "cancelled" },
    ]);
    expect(await titre()).toBe("null");

    const message = await geste("/alert");
    expect(message.dialogs).toEqual([
      { kind: "alert", text: "Enregistré", answer: "closed" },
    ]);
    expect(await titre()).toBe("après");

    // Sans geste dans la page, Chromium n'ouvre pas de boîte avant de la quitter.
    await gateway.navigate(SEAT, ACTOR, `${origin}/quitter`);
    const page = await gateway.snapshot(SEAT);
    await gateway.type(SEAT, ACTOR, {
      ref: page.elements[0]?.ref ?? "",
      snapshotId: page.snapshotId,
      text: "brouillon",
    });
    const quittee = await gateway.navigate(SEAT, ACTOR, `${origin}/simple`);
    expect(quittee.url).toBe(`${origin}/simple`);
    expect(quittee.dialogs).toMatchObject([
      { kind: "beforeunload", answer: "left" },
    ]);
  }, 60_000);

  test("une page qui en ouvre en boucle va au bout, et la réponse reste bornée", async () => {
    const boucle = await geste("/boucle");
    expect(await titre()).toBe("fini");
    expect(boucle.dialogs).toHaveLength(5);
    expect(boucle.dialogs?.[0]).toEqual({
      kind: "confirm",
      text: "Tour 0",
      answer: "cancelled",
      times: 3,
    });
    expect(boucle.dialogNote).toContain("more boxes than are listed");
  }, 60_000);

  test("une boîte à l'ouverture se dit avec la page ; une boîte tardive, à l'instantané suivant", async () => {
    const ouverte = await gateway.navigate(SEAT, ACTOR, `${origin}/ouverture`);
    expect(ouverte.dialogs).toMatchObject([
      { kind: "alert", text: "Bienvenue" },
    ]);
    expect(ouverte.untrusted).toContain("dialogs");

    expect(await geste("/tard")).not.toHaveProperty("dialogs");
    await Bun.sleep(1_000);
    const suite = await gateway.snapshot(SEAT);
    expect(suite.dialogs).toMatchObject([{ text: "Toujours là ?" }]);
    expect(suite.untrusted).toContain("dialogs");
  }, 60_000);

  test("un clic sans boîte ne dit rien de plus", async () => {
    const clic = await geste("/simple");
    expect(clic).not.toHaveProperty("dialogs");
    expect(clic).not.toHaveProperty("dialogNote");
    expect(clic).not.toHaveProperty("untrusted");
  }, 60_000);

  test("la personne qui a pris la main : la boîte est annulée pour elle aussi, et rien n'en est dit au collègue IA", async () => {
    await gateway.navigate(SEAT, ACTOR, `${origin}/confirm`);
    const demande = await call("/control/request", { reason: "Confirmer." });
    const requestId = demande.json.request?.id;
    expect(
      (await call("/control/take", { requestId, by: "alice" })).status,
    ).toBe(200);
    const clic = () => call("/human/click", { x: 200, y: 200 });
    expect((await clic()).status).toBe(200);
    await Bun.sleep(300);
    expect(recu).toEqual([]);
    expect(
      (await call("/control/release", { requestId, by: "alice" })).status,
    ).toBe(200);
    expect(await gateway.snapshot(SEAT)).not.toHaveProperty("dialogs");

    // Le même clic atteint bien le bouton : sans boîte, le formulaire part.
    await gateway.navigate(SEAT, ACTOR, `${origin}/direct`);
    const encore = await call("/control/request", { reason: "Envoyer." });
    await call("/control/take", {
      requestId: encore.json.request?.id,
      by: "alice",
    });
    await clic();
    await Bun.sleep(300);
    expect(recu).toEqual(["/envoi"]);
    await call("/control/release", {
      requestId: encore.json.request?.id,
      by: "alice",
    });
  }, 60_000);
});
