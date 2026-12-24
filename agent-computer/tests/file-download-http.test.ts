import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reservePort } from "../../tests/support/reserved-port";
import { DEFAULT_WORKSPACE_LIMITS } from "../src/workspace";

/*
 * Escouade (#682) : ces tests tournent à chaque passage de la CI, dans la suite principale. Depuis
 * OpenBot, ils étaient sur demande (`OPENBOT_FILE_DOWNLOAD_HTTP=1`), comme ceux qui lancent
 * l'ordinateur quand la suite principale n'installait pas ses dépendances (voir
 * `control-http.test.ts`). Elle les installe depuis (`.github/workflows/ci.yml`, job `suite`), et
 * l'ordinateur démarre ici sans navigateur. Aucun autre test ne passe par la route du dépôt binaire
 * du poste (#652) : son type `application/octet-stream`, la taille qu'elle exige, et le refus d'un
 * envoi incomplet.
 */
const TOKEN = "file-download-http-test-token";
const BOT = "file-download-http";

let root = "";
let base = "";
let child: ReturnType<typeof Bun.spawn> | undefined;

function api(path: string, authenticated = true) {
  return fetch(`${base}${path}`, {
    headers: authenticated
      ? {
          "x-openbot-bot-id": BOT,
          "x-openbot-computer-token": TOKEN,
        }
      : {},
  });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "file-download-http-"));
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "folder"), { recursive: true });
  const port = await reservePort();
  base = `http://127.0.0.1:${port}`;
  child = Bun.spawn([process.execPath, "src/index.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      COMPUTER_TOKEN: TOKEN,
      COMPUTER_BROWSER_BACKEND: "managed",
      COMPUTER_BROWSER_MODE: "headless",
      PORT: String(port),
      PROFILES_DIR: join(root, "profiles"),
      WORKSPACE_DIR: workspace,
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  // Escouade (#682) : vingt secondes, pour un runner de CI chargé.
  const end = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null)
      throw new Error(`Computer fixture exited with ${child.exitCode}.`);
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch {}
    if (Date.now() > end)
      throw new Error("Timed out waiting for the computer fixture.");
    await Bun.sleep(10);
  }
}, 30_000);

afterAll(async () => {
  child?.kill();
  if (child) await child.exited;
  await rm(root, { recursive: true, force: true });
});

/**
 * Escouade (#682) : un dépôt binaire envoyé à la main, qui annonce `declared` octets et en envoie
 * `sent`. `fetch` recalcule toujours `Content-Length` d'après le corps : seul un envoi à la main
 * peut mentir sur la taille. Envoi incomplet (`sent < declared`) : l'envoyeur se tait et ferme sa
 * moitié de la connexion, comme un transfert coupé ; la fonction rend ce que le poste a répondu
 * avant la fermeture, peut-être rien. Envoi complet : elle rend la réponse entière. `repeated`
 * (#932) : l'en-tête `content-length` part deux fois, à l'identique.
 */
function depotALaMain(
  path: string,
  declared: number,
  sent: number,
  repeated = false,
) {
  const port = new URL(base).port;
  return new Promise<string>((resolve, reject) => {
    let answer = "";
    const done = () => {
      clearTimeout(late);
      socket.destroy();
      resolve(answer);
    };
    const socket = connect(Number(port), "127.0.0.1", () => {
      socket.write(
        [
          `POST /files/write?path=${path} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          `x-openbot-bot-id: ${BOT}`,
          `x-openbot-computer-token: ${TOKEN}`,
          "content-type: application/octet-stream",
          `content-length: ${declared}`,
          ...(repeated ? [`content-length: ${declared}`] : []),
          "",
          "",
        ].join("\r\n"),
      );
      socket.write(new Uint8Array(sent).fill(0x41), () => {
        if (sent < declared) socket.end();
      });
    });
    const late = setTimeout(() => {
      socket.destroy();
      reject(new Error("The computer kept the upload open."));
    }, 10_000);
    socket.on("data", (chunk) => {
      answer += chunk.toString("latin1");
      const [head, body] = answer.split("\r\n\r\n", 2);
      const length = /\r\ncontent-length: (\d+)/i.exec(head ?? "")?.[1];
      if (body !== undefined && length && body.length >= Number(length)) done();
    });
    socket.on("error", () => {});
    socket.on("close", done);
  });
}

describe("the computer file download endpoint", () => {
  test("le dépôt interne publie les octets que le téléchargement restitue", async () => {
    const path = `import-${crypto.randomUUID()}.csv`;
    const bytes = Uint8Array.of(0, 255, 13, 10, 128);
    const response = await fetch(`${base}/files/write?path=${path}`, {
      method: "POST",
      headers: {
        "x-openbot-bot-id": BOT,
        "x-openbot-computer-token": TOKEN,
        "content-type": "application/octet-stream",
      },
      body: bytes,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      size: 5,
      sha256:
        "672098eecaca353d3dee05da38b00e81d3dede461ea74c33d9d3cea60ae9a500",
    });
    const saved = await api(`/files/download?path=${path}`);
    expect(new Uint8Array(await saved.arrayBuffer())).toEqual(bytes);
  });

  test("un dépôt au-dessus de la limite ne laisse aucun fichier", async () => {
    const path = `import-${crypto.randomUUID()}.bin`;
    const response = await fetch(`${base}/files/write?path=${path}`, {
      method: "POST",
      headers: {
        "x-openbot-bot-id": BOT,
        "x-openbot-computer-token": TOKEN,
        "content-type": "application/octet-stream",
      },
      body: new Uint8Array(DEFAULT_WORKSPACE_LIMITS.writeBytes + 1),
    });
    expect(response.status).toBe(413);
    expect((await api(`/files/download?path=${path}`)).status).toBe(404);
  });

  test("un envoi incomplet ne publie rien et ne laisse aucun fichier temporaire (#682)", async () => {
    const workspace = join(root, "workspace");
    const avant = (await readdir(workspace)).sort();
    const path = `import-${crypto.randomUUID()}.csv`;
    const answer = await depotALaMain(path, 10, 5);
    expect(answer).not.toMatch(/^HTTP\/1\.1 2\d\d/);
    // La route a pu finir après la fermeture : elle a le temps d'écrire, si elle le faisait.
    await Bun.sleep(500);
    expect((await api(`/files/download?path=${path}`)).status).toBe(404);
    expect((await readdir(workspace)).sort()).toEqual(avant);

    // Le même dépôt, envoyé en entier, passe : c'est bien la coupure qui l'arrêtait.
    const complet = await depotALaMain(path, 5, 5);
    expect(complet).toMatch(/^HTTP\/1\.1 200 /);
    expect((await api(`/files/download?path=${path}`)).status).toBe(200);
  });

  test("un dépôt binaire sans taille annoncée est refusé en 411, sans fichier (#682)", async () => {
    const path = `import-${crypto.randomUUID()}.csv`;
    // Un corps en flux part par morceaux (`transfer-encoding: chunked`), sans `content-length`.
    const response = await fetch(`${base}/files/write?path=${path}`, {
      method: "POST",
      headers: {
        "x-openbot-bot-id": BOT,
        "x-openbot-computer-token": TOKEN,
        "content-type": "application/octet-stream",
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(Uint8Array.of(1, 2, 3));
          controller.close();
        },
      }),
    });
    expect(response.status).toBe(411);
    expect(await response.json()).toEqual({
      error: "La taille du fichier est requise.",
    });
    expect((await api(`/files/download?path=${path}`)).status).toBe(404);
  });

  test("deux en-têtes content-length identiques sont refusés en 411, sans fichier (#932)", async () => {
    // Bun les laisse passer, et la route lit « 5, 5 » : une taille qui n'en est pas une.
    const path = `import-${crypto.randomUUID()}.csv`;
    const answer = await depotALaMain(path, 5, 5, true);
    expect(answer).toMatch(/^HTTP\/1\.1 411 /);
    expect(answer).toContain("La taille du fichier est requise.");
    expect((await api(`/files/download?path=${path}`)).status).toBe(404);
  });

  test("streams binary bytes and safe attachment headers", async () => {
    const payload = Buffer.alloc(70_000);
    for (let index = 0; index < payload.length; index += 1) {
      payload[index] = index % 251;
    }
    await mkdir(join(root, "workspace", "reports"), { recursive: true });
    await writeFile(join(root, "workspace", "reports", "data.bin"), payload);

    const response = await api(
      `/files/download?path=${encodeURIComponent("reports/data.bin")}`,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    expect(response.headers.get("content-length")).toBe(String(payload.length));
    expect(response.headers.get("content-disposition")).toContain(
      'filename="data.bin"',
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.equals(payload)).toBeTrue();
  });

  test("refuses unauthenticated downloads", async () => {
    const response = await api("/files/download?path=anything.bin", false);
    expect(response.status).toBe(401);
  });

  test.each([
    ["a missing file", "missing.bin", 404],
    ["a directory", "folder", 400],
    ["parent traversal", "../outside.txt", 403],
    ["an absolute path", "/etc/passwd", 403],
  ])("refuses %s with %i", async (_name, path, expected) => {
    const response = await api(
      `/files/download?path=${encodeURIComponent(path)}`,
    );
    expect(response.status).toBe(expected);
  });

  test("refuses a symlink escape with 403", async () => {
    const outside = join(root, "outside.txt");
    await writeFile(outside, "private");
    await symlink(outside, join(root, "workspace", "leak.bin"));

    const response = await api("/files/download?path=leak.bin");
    expect(response.status).toBe(403);
  });

  test("refuses a file above the cap with 413", async () => {
    const oversized = join(root, "workspace", "oversized.bin");
    await writeFile(oversized, "");
    await truncate(oversized, DEFAULT_WORKSPACE_LIMITS.downloadBytes + 1);

    const response = await api("/files/download?path=oversized.bin");
    expect(response.status).toBe(413);
  });

  test("neutralises CRLF in the filename header", async () => {
    await writeFile(
      join(root, "workspace", "evil\r\nX-Injected: yes.txt"),
      "safe",
    );
    const response = await api(
      `/files/download?path=${encodeURIComponent("evil\r\nX-Injected: yes.txt")}`,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).not.toMatch(/[\r\n]/);
    expect(response.headers.get("x-injected")).toBeNull();
  });
});
