import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import type { ComputerControlState } from "../../shared/computer-control";
import { fermerEnfant } from "../../tests/support/fermer-enfant";
import { reservePort } from "../../tests/support/reserved-port";
import { parseAriaSnapshot } from "../src/aria-snapshot";
import { enterText, FieldValueError } from "../src/enter-text";
import { SECRET_NOT_ENTERED } from "../src/secret-entry";

/**
 * Typing into a form the way a Bot does: an AI snapshot, then the field by its `aria-ref`.
 *
 * A CRM's New account form has text boxes and dropdowns side by side. Typing "Logistics" into the
 * Industry dropdown used `fill`, which waits on a `<select>` until it times out; the server reported
 * that as a ref gone stale, the Bot's turn ended, and no account was ever saved.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/enter-text.test.ts
 */
const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";
const ACTING = { timeout: 2_000 };

const FORM = `<!doctype html><title>New account</title>
<form>
  <label>Account name <input name="name" value="Draft"></label>
  <label>Industry
    <select name="industry">
      <option value="">Select an industry</option>
      <option value="fin">Financial services</option>
      <option value="logistics">Logistics</option>
      <option value="retired" disabled>Retired</option>
    </select>
  </label>
</form>
<output id="changes">0</output>
<script>
  const changes = document.getElementById("changes");
  document.querySelector("select").addEventListener("change", () => {
    changes.textContent = String(Number(changes.textContent) + 1);
  });
</script>`;

let browser: Browser;

beforeAll(async () => {
  if (!asked) return;
  const { chromium } = await import("playwright");
  // Match the computer image: full Chromium is installed without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
});

/** The form, and the refs its AI snapshot gives each field, as the computer reads them. */
async function openForm(): Promise<{
  tab: Page;
  refOf: (name: string) => string;
  industry: { options?: string[]; value?: string } | undefined;
}> {
  const tab = await browser.newPage();
  await tab.setContent(FORM);
  const snapshot = await tab.ariaSnapshot({ mode: "ai" });
  const { elements } = parseAriaSnapshot(snapshot);
  return {
    tab,
    industry: elements.find((element) => element.name === "Industry"),
    refOf: (name) => {
      const found = elements.find((element) => element.name === name);
      if (!found) throw new Error(`No ${name} in the snapshot.`);
      return found.ref;
    },
  };
}

describe.skipIf(!asked)("entering text in a form", () => {
  test("a dropdown is chosen from by the option's label, and the page sees a change", async () => {
    const { tab, refOf } = await openForm();
    await enterText(
      tab.locator(`aria-ref=${refOf("Industry")}`),
      " logistics ",
      ACTING,
    );
    expect(await tab.locator("select").inputValue()).toBe("logistics");
    expect(await tab.locator("#changes").textContent()).toBe("1");
    await tab.close();
  });

  test("a dropdown falls back to the option's value", async () => {
    const { tab, refOf } = await openForm();
    await enterText(
      tab.locator(`aria-ref=${refOf("Industry")}`),
      "fin",
      ACTING,
    );
    expect(await tab.locator("select").inputValue()).toBe("fin");
    await tab.close();
  });

  test("text that is not an option, or names a disabled one, is refused and changes nothing", async () => {
    const { tab, refOf } = await openForm();
    const industry = tab.locator(`aria-ref=${refOf("Industry")}`);
    for (const text of ["Aerospace", "Retired"]) {
      const refused = await enterText(industry, text, ACTING).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(FieldValueError);
      // Never the text it was sent, never the page's own option labels.
      expect((refused as Error).message).not.toContain(text);
      expect((refused as Error).message).not.toContain("Logistics");
    }
    expect(await tab.locator("select").inputValue()).toBe("");
    expect(await tab.locator("#changes").textContent()).toBe("0");
    await tab.close();
  });

  test("the snapshot the refusal points to lists the dropdown's options and its choice", async () => {
    const { tab, industry } = await openForm();
    expect(industry?.options).toEqual([
      "Select an industry",
      "Financial services",
      "Logistics",
      "Retired",
    ]);
    expect(industry?.value).toBe("Select an industry");
    await tab.close();
  });

  test("a text box is still filled, replacing what was there", async () => {
    const { tab, refOf } = await openForm();
    await enterText(
      tab.locator(`aria-ref=${refOf("Account name")}`),
      "Navia Freight",
      ACTING,
    );
    expect(await tab.locator("input[name=name]").inputValue()).toBe(
      "Navia Freight",
    );
    await tab.close();
  });
});

/**
 * Escouade (#1872) : un secret qu'une personne donne, et que la page ne prend pas, à travers le vrai
 * processus de l'ordinateur. Une valeur témoin ne se retrouve ni dans sa réponse, ni dans ce qu'il écrit,
 * ni dans ce que le collègue IA lit ensuite.
 */
describe.skipIf(!asked)("un secret que la page ne prend pas", () => {
  const TOKEN = "enter-text-secret-token";
  const CHAMPS: Record<string, string> = {
    texte: "<input>",
    lecture: "<input readonly>",
    nombre: "<input type=number>",
    desactive: "<input onfocus='this.disabled = true'>",
    disparait: "<input onfocus='this.remove()'>",
  };
  let root = "";
  let base = "";
  let ecrit = "";
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let site: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "enter-text-secret-"));
    const port = await reservePort();
    base = `http://127.0.0.1:${port}`;
    const ordinateur = Bun.spawn([process.execPath, "src/index.ts"], {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        COMPUTER_TOKEN: TOKEN,
        COMPUTER_BROWSER_BACKEND: "managed",
        COMPUTER_BROWSER_MODE: "headless",
        PORT: String(port),
        PROFILES_DIR: join(root, "profiles"),
        WORKSPACE_DIR: join(root, "workspace"),
        EGRESS_POLICY_REQUIRED: "0",
        ACTION_TIMEOUT_MS: "1000",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    child = ordinateur;
    for (const flux of [ordinateur.stdout, ordinateur.stderr])
      void (async () => {
        const lecteur = new TextDecoder();
        for await (const bout of flux) ecrit += lecteur.decode(bout);
      })();
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new Response(
          `<!doctype html><title>Code</title><label>Code ${CHAMPS[new URL(request.url).pathname.slice(1)]}</label>`,
          { headers: { "content-type": "text/html" } },
        ),
    });
    const fin = Date.now() + 20_000;
    while (
      !(await fetch(`${base}/health`).then(
        (r) => r.ok,
        () => false,
      ))
    ) {
      if (Date.now() > fin) throw new Error("L'ordinateur ne démarre pas.");
      await Bun.sleep(20);
    }
  }, 30_000);
  afterAll(async () => {
    if (child) await fermerEnfant(child, "l'ordinateur");
    await site?.stop(true);
    if (root) await rm(root, { recursive: true, force: true });
  }, 30_000);

  test.each([
    ["texte", undefined],
    ["lecture", "field-refused"],
    ["nombre", "field-refused"],
    ["desactive", "field-refused"],
    ["disparait", "field-gone"],
  ] as const)(
    "champ %s",
    async (cas, raison) => {
      // Un collègue IA par champ : chacun a sa page.
      const entetes = {
        "x-openbot-computer-token": TOKEN,
        "x-openbot-bot-id": `secret-${cas}`,
        "content-type": "application/json",
      };
      const appeler = (chemin: string, corps?: unknown) =>
        fetch(`${base}${chemin}`, {
          headers: entetes,
          ...(corps ? { method: "POST", body: JSON.stringify(corps) } : {}),
        });
      const temoin = `Temoin-${crypto.randomUUID()}`;
      expect(
        (await appeler("/navigate", { url: `${site?.url}${cas}` })).status,
      ).toBe(200);
      const vue: {
        snapshotId: number;
        elements: { ref: string; name?: string }[];
      } = await (await appeler("/snapshot", {})).json();
      const ref = vue.elements.find(({ name }) => name === "Code")?.ref;
      expect(ref).toBeString();
      await appeler("/control/secret", {
        label: "le code",
        ref,
        snapshotId: vue.snapshotId,
      });
      const reponse = await appeler("/human/secret", { text: temoin, by: "a" });
      const texte = await reponse.text();
      expect(texte).not.toContain(temoin);
      if (raison) {
        expect(reponse.status).toBe(502);
        expect(JSON.parse(texte)).toEqual({
          error: SECRET_NOT_ENTERED[raison],
          secretNotEntered: raison,
        });
      } else expect(reponse.status).toBe(200);
      const etat: ComputerControlState = await (
        await appeler("/control")
      ).json();
      expect(etat.secretWanted).toBeUndefined();
      expect(etat.secretRequest).toMatchObject(
        raison
          ? { status: "failed", problem: raison }
          : { status: "supplied", by: "a" },
      );
      const lu = await (await appeler("/snapshot", {})).text();
      expect(`${JSON.stringify(etat)}${lu}${ecrit}`).not.toContain(temoin);
    },
    30_000,
  );

  test("plus rien n'attend de saisie : il le dit, et ne tape rien", async () => {
    const temoin = `Temoin-${crypto.randomUUID()}`;
    const reponse = await fetch(`${base}/human/secret`, {
      method: "POST",
      headers: {
        "x-openbot-computer-token": TOKEN,
        "x-openbot-bot-id": "secret-sans-demande",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: temoin, by: "a" }),
    });
    expect(reponse.status).toBe(409);
    const texte = await reponse.text();
    expect(JSON.parse(texte)).toMatchObject({
      secretNotEntered: "not-waiting",
    });
    expect(`${texte}${ecrit}`).not.toContain(temoin);
  });
});
