import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reservePort } from "../../tests/support/reserved-port";
import type { ComputerControlState } from "../../shared/computer-control";

// A real HTTP dispatcher and shell lease, without launching Chromium. Opt in like live-screen tests
// because agent-computer's own Playwright dependency is not installed by the root unit-test lane.
const asked = process.env.OPENBOT_CONTROL_HTTP === "1";
let root = "";
let base = "";
let child: ReturnType<typeof Bun.spawn> | undefined;
const token = "handoff-http-test-token";
async function post(path: string, body: unknown) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "x-openbot-computer-token": token,
      "x-openbot-bot-id": "bot-http",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}
async function control(requestId?: string): Promise<ComputerControlState> {
  const response = await fetch(
    `${base}/control${requestId ? `?requestId=${requestId}` : ""}`,
    {
      headers: {
        "x-openbot-computer-token": token,
        "x-openbot-bot-id": "bot-http",
      },
    },
  );
  expect(response.status).toBe(200);
  return response.json();
}
async function until(check: () => Promise<boolean>) {
  const end = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > end)
      throw new Error(
        "Timed out waiting for the HTTP fixture's observable condition.",
      );
    await Bun.sleep(5);
  }
}
beforeAll(async () => {
  if (!asked) return;
  root = await mkdtemp(join(tmpdir(), "control-http-"));
  const port = await reservePort();
  base = `http://127.0.0.1:${port}`;
  child = Bun.spawn([process.execPath, "src/index.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      COMPUTER_TOKEN: token,
      COMPUTER_BROWSER_BACKEND: "managed",
      COMPUTER_BROWSER_MODE: "headless",
      PORT: String(port),
      PROFILES_DIR: join(root, "profiles"),
      WORKSPACE_DIR: join(root, "workspace"),
      // Aucun serveur ne lui envoie de politique réseau : sans ça, il n'ouvre pas la page de l'essai.
      EGRESS_POLICY_REQUIRED: "0",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  await until(async () => {
    if (child?.exitCode !== null)
      throw new Error(`Computer fixture exited with ${child?.exitCode}.`);
    try {
      return (await fetch(`${base}/health`)).ok;
    } catch {
      return false;
    } // Explicit readiness probe, bounded above.
  });
});
afterAll(async () => {
  if (!asked) return;
  child?.kill();
  if (child) await child.exited;
  await rm(root, { recursive: true, force: true });
});

describe.skipIf(!asked)(
  "request handoff through the actual computer HTTP dispatcher",
  () => {
    test("take cannot overtake admitted work; later mutations are refused, then freshness is mandatory", async () => {
      // Long enough to still be running when the help request below has launched the browser, which
      // takes about 300 ms cold: at 0.3 s the two raced and the request often found the work done.
      const running = post("/exec", {
        command: "printf admitted > admitted; sleep 1.5",
        timeoutMs: 3000,
      });
      await until(() => Bun.file(join(root, "workspace", "admitted")).exists());
      const requested = await post("/control/request", {
        reason: "A human step",
        toolCallId: "http-call",
      });
      const waiting: ComputerControlState = await requested.json();
      expect(waiting.transitioning).toBe(true);
      expect(waiting.holder).toBe("bot");
      const requestId = waiting.request!.id;
      const taking = post("/control/take", { requestId });
      const refused = await post("/files/write", {
        path: "too-late",
        contents: "wrong",
      });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        humanHasControl: true,
        requestId,
      });
      expect((await control(requestId)).holder).toBe("bot");
      expect((await running).status).toBe(200);
      expect((await (await taking).json()).holder).toBe("human");
      expect(
        (await post("/control/release", { requestId: "wrong" })).status,
      ).toBe(409);
      expect((await post("/control/release", { requestId })).status).toBe(200);
      // Opening another page needs no look at the one the person left; see handback-fresh-look.test.ts.
      for (const path of ["/click", "/type", "/key", "/scroll"]) {
        const response = await post(path, {});
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          stale: true,
          snapshotRequired: true,
        });
      }
      expect(
        (await post("/files/write", { path: "after", contents: "allowed" }))
          .status,
      ).toBe(200);
      expect((await control(requestId)).request?.status).toBe("completed");
      const next: ComputerControlState = await (
        await post("/control/request", {
          reason: "Next",
          toolCallId: "next-http-call",
        })
      ).json();
      expect((await post("/control/take", { requestId })).status).toBe(409);
      expect((await control(requestId)).request?.status).toBe("completed");
      expect(
        (await post("/control/cancel", { requestId: next.request!.id })).status,
      ).toBe(200);
    });

    // Escouade (#1868) : le serveur ne relance un tour que pour la personne qui a répondu.
    test("la fin d'une demande dit qui l'a donnée, à travers les vraies routes", async () => {
      const demander = async (toolCallId: string) => {
        const { request }: ComputerControlState = await (
          await post("/control/request", { reason: "Une étape", toolCallId })
        ).json();
        return request!.id;
      };
      const rendue = await demander("rendue");
      await post("/control/take", { requestId: rendue, by: "alice" });
      await post("/control/release", { requestId: rendue, by: "bruno" });
      expect((await control(rendue)).request).toMatchObject({
        status: "completed",
        finishedBy: "bruno",
      });
      const annulee = await demander("annulee");
      await post("/control/cancel", { requestId: annulee, by: "alice" });
      expect((await control(annulee)).request).toMatchObject({
        status: "cancelled",
        finishedBy: "alice",
      });
    });

    test("un secret donné, ou un champ disparu, à travers les vraies routes", async () => {
      const site = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () =>
          new Response(
            "<!doctype html><title>Code</title><label>Code <input name=code></label>",
            {
              headers: { "content-type": "text/html" },
            },
          ),
      });
      try {
        const ouverte = await post("/navigate", { url: String(site.url) });
        expect(ouverte.status).toBe(200);
        type Vue = {
          snapshotId: number;
          elements: { ref: string; role?: string }[];
        };
        let vue: Vue = { snapshotId: 0, elements: [] };
        await until(async () => {
          vue = await (await post("/snapshot", {})).json();
          return vue.elements.length > 0;
        });
        const ref = vue.elements.find(({ role }) => role === "textbox")?.ref;
        if (!ref) throw new Error(JSON.stringify(vue).slice(0, 800));
        const demander = async (champ: string) => {
          await post("/control/secret", {
            label: "le code",
            ref: champ,
            snapshotId: vue.snapshotId,
          });
          return (await control()).secretRequest;
        };
        const attendu = await demander(ref);
        expect(attendu?.status).toBe("waiting");
        const donne = await post("/human/secret", {
          text: "valeur-temoin",
          by: "alice",
        });
        expect(donne.status).toBe(200);
        expect(await donne.text()).not.toContain("valeur-temoin");
        expect((await control()).secretRequest).toEqual({
          id: attendu!.id,
          status: "supplied",
          by: "alice",
        });
        await demander("e999");
        const perdu = await post("/human/secret", { text: "x", by: "alice" });
        expect(perdu.ok).toBe(false);
        expect((await control()).secretRequest?.status).toBe("closed");
      } finally {
        await site.stop(true);
      }
    }, 30_000);
  },
);
