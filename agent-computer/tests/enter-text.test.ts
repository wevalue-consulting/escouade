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

/**
 * Escouade (#1987) : dans un éditeur de document, « ajoute un paragraphe » effaçait le document. À travers
 * le vrai processus de l'ordinateur : l'instantané dit que la zone est remplie, une frappe qui l'effacerait
 * est refusée, et le collègue IA ajoute à la suite, ou remplace quand il le dit.
 */
describe.skipIf(!asked)("une zone d'édition qui contient déjà du texte", () => {
  const TOKEN = "enter-text-editor-token";
  const LONG = "Article premier. ".repeat(20);
  const PAGES: Record<string, string> = {
    document:
      "<div id=zone contenteditable role=textbox aria-label=Corps><h1>Compte rendu</h1><p>Présents : 12</p></div>",
    simple:
      "<div id=zone contenteditable role=textbox aria-label=Corps>Déjà là</div>",
    image:
      "<div id=zone contenteditable role=textbox aria-label=Corps><img alt='' width=9 height=9></div>",
    vide: "<div id=zone contenteditable role=textbox aria-label=Corps><p><br></p></div>",
    invite:
      "<div id=zone contenteditable role=textbox aria-label=Corps><p><span data-slate-placeholder=true contenteditable=false>Écrivez ici</span><br></p></div>",
    cadre: `<iframe srcdoc="<body id=zone contenteditable role=textbox aria-label=Corps><p>Présents : 12</p></body>"></iframe>`,
    // Un éditeur qui garde son texte à lui et refait ses paragraphes à chaque frappe.
    refait: `<div id=zone contenteditable role=textbox aria-label=Corps><p>Présents : 12</p></div><script>
      const zone = document.getElementById("zone");
      zone.addEventListener("input", () => {
        const text = zone.innerText;
        zone.replaceChildren(...text.split("\\n").filter(Boolean).map((line) => {
          const p = document.createElement("p");
          p.textContent = line;
          return p;
        }));
      });
    </script>`,
    personne:
      "<div id=zone contenteditable role=textbox aria-label=Corps data-openbot-person-filled=true>06 12 34 56 78</div>",
    champ: "<label>Corps <input id=zone value=Brouillon></label>",
    long: `<label>Corps <textarea id=zone>${LONG}</textarea></label>`,
    court: "<label>Corps <textarea id=zone>Brouillon</textarea></label>",
    detourne:
      "<label>Corps <input value=a onfocus=\"document.getElementById('autre').focus()\"></label><label>Autre <input id=autre></label>",
    date: "<label>Corps <input id=zone type=date value=2027-01-12></label>",
  };
  let root = "";
  let base = "";
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let site: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "enter-text-editor-"));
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
        WORKSPACE_DIR: join(root, "workspace"),
        EGRESS_POLICY_REQUIRED: "0",
        ACTION_TIMEOUT_MS: "2000",
      },
      stdout: "ignore",
      stderr: "inherit",
    });
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new Response(
          `<!doctype html><meta charset=utf-8><title>Document</title>${PAGES[new URL(request.url).pathname.slice(1)]}`,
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

  const call = async (path: string, body: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        "x-openbot-computer-token": TOKEN,
        "x-openbot-bot-id": "document",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  /** La zone « Corps » de l'instantané, et de quoi la citer. */
  const zone = async () => {
    const { body } = await call("/snapshot", {});
    const found = body.elements.find(
      ({ name }: { name: string }) => name === "Corps",
    );
    return {
      value: found?.value as string | undefined,
      cited: { ref: found?.ref as string, snapshotId: body.snapshotId },
    };
  };
  const open = async (page: string) => {
    expect(
      (await call("/navigate", { url: `${site?.url}${page}` })).status,
    ).toBe(200);
    return zone();
  };

  test.each([
    ["document", "Compte rendu Présents : 12"],
    ["simple", "Déjà là"],
    ["cadre", "Présents : 12"],
    ["refait", "Présents : 12"],
  ])(
    "%s : refuse de l'effacer, ajoute à la suite, remplace si l'appel le dit",
    async (page, held) => {
      const { value, cited } = await open(page);
      expect(value).toBe(held);

      const refused = await call("/type", { ...cited, text: "Report au 12." });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toContain("already contains text");
      expect(refused.body.error).not.toContain("Présents");
      expect((await zone()).value).toBe(held);

      const again = await zone();
      const added = await call("/type", {
        ...again.cited,
        append: " Report au 12.",
      });
      expect(added).toMatchObject({ status: 200, body: { characters: 14 } });
      expect((await zone()).value).toBe(`${held} Report au 12.`);

      const last = await zone();
      await call("/type", {
        ...last.cited,
        text: "Tout neuf",
        existing: "replace",
      });
      expect((await zone()).value).toBe("Tout neuf");
    },
    30_000,
  );

  test.each(["vide", "invite"])(
    "%s : se remplit comme un champ vide",
    async (page) => {
      const { value, cited } = await open(page);
      expect(value).toBeUndefined();
      expect((await call("/type", { ...cited, text: "Bonjour" })).status).toBe(
        200,
      );
      expect((await zone()).value).toContain("Bonjour");
    },
    30_000,
  );

  test("une image sans un mot est un contenu aussi", async () => {
    const { value, cited } = await open("image");
    expect(value).toBe("[contains no text]");
    expect((await call("/type", { ...cited, text: "x" })).status).toBe(400);
  }, 30_000);

  test("ce qu'une personne y a tapé reste masqué, même après un ajout", async () => {
    const { value, cited } = await open("personne");
    expect(value).toBe("[hidden: filled in by the person]");
    expect((await call("/type", { ...cited, append: " fin" })).status).toBe(
      200,
    );
    expect((await zone()).value).toBe("[hidden: filled in by the person]");
  }, 30_000);

  test.each(["champ", "court"])(
    "%s : un champ ordinaire se remplace comme avant, et s'allonge si l'appel le dit",
    async (page) => {
      const { cited } = await open(page);
      await call("/type", { ...cited, append: " final" });
      const after = await zone();
      expect(after.value).toBe("Brouillon final");
      await call("/type", { ...after.cited, text: "Net" });
      expect((await zone()).value).toBe("Net");
    },
    30_000,
  );

  test("un grand texte, dont l'instantané ne montre que le début, ne s'efface pas sans le dire", async () => {
    const { cited } = await open("long");
    expect((await call("/type", { ...cited, text: "Net" })).status).toBe(400);
    expect(
      (await call("/type", { ...cited, text: "Net", existing: "replace" }))
        .status,
    ).toBe(200);
    expect((await zone()).value).toBe("Net");
  }, 30_000);

  test("un paragraphe ajouté commence par un saut de ligne", async () => {
    const { cited } = await open("document");
    await call("/type", { ...cited, append: "\nReport au 12." });
    const { body } = await call("/snapshot", {});
    expect(body.elements[0].value).toBe(
      "Compte rendu Présents : 12 Report au 12.",
    );
  }, 30_000);

  test("un champ qui passe le focus à un autre ne reçoit rien, l'autre non plus", async () => {
    const { cited } = await open("detourne");
    const refused = await call("/type", { ...cited, append: "secret" });
    expect(refused.status).toBe(400);
    const { body } = await call("/snapshot", {});
    expect(JSON.stringify(body.elements)).not.toContain("secret");
  }, 30_000);

  test("on n'ajoute rien à une date", async () => {
    const { cited } = await open("date");
    const refused = await call("/type", { ...cited, append: "1" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("nothing was typed");
    expect((await zone()).value).toBe("2027-01-12");
  }, 30_000);
});
