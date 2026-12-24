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
import { enterSecret, SECRET_NOT_ENTERED } from "../src/secret-entry";
import { MASKED_VALUE, SECRET_ATTRIBUTE } from "../src/secret-masking";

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
 * Escouade (#1876) : la valeur tapée, et ce que le champ en garde. Une page qui la remet en forme l'a
 * prise ; une page qui en perd la fin, ou tout, ne l'a pas prise ; pour le reste, rien ne le confirme.
 */
describe.skipIf(!asked)("ce que le champ garde d'un secret", () => {
  /** Un champ dont la page remplace la valeur, à chaque frappe, par cette expression de `v`. */
  const change = (expression: string, attributs = "") =>
    `<input ${attributs} oninput="const v = this.value; this.value = ${expression}">`;
  const chiffres = "v.replace(/\\D/g, '')";

  async function saisir(champ: string, tape: string) {
    const tab = await browser.newPage();
    await tab.setContent(`<label>Code ${champ}</label>`);
    const { elements } = parseAriaSnapshot(
      await tab.ariaSnapshot({ mode: "ai" }),
    );
    const ref = elements.find(({ name }) => name === "Code")?.ref;
    const field = tab.locator(`aria-ref=${ref}`);
    const problem = await enterSecret(field, tape, ACTING.timeout);
    const garde = await tab
      .locator("input, textarea, [contenteditable]")
      .first()
      .evaluate((element) =>
        "value" in element ? element.value : element.textContent,
      );
    await tab.close();
    return { problem, garde };
  }

  test.each([
    ["tel quel", "<input>", "Ab-12 34", "Ab-12 34"],
    ["mot de passe", "<input type=password>", "S3cret !", "S3cret !"],
    ["plusieurs lignes", "<textarea></textarea>", "un\ndeux", "un\ndeux"],
    [
      "zone d'édition",
      "<div contenteditable role=textbox aria-label=Code></div>",
      "Ab 12",
      "Ab 12",
    ],
    [
      "carte, espaces ajoutés",
      change(`${chiffres}.replace(/(.{4})(?=.)/g, '$1 ')`),
      "4111111111111111",
      "4111 1111 1111 1111",
    ],
    ["tirets retirés", change(chiffres), "123-456", "123456"],
    ["majuscules", change("v.toUpperCase()"), "fr76abcd", "FR76ABCD"],
    ["point final retiré", change(chiffres), "123456.", "123456"],
    ["monnaie retirée", change("v.replace(' €', '')"), "12,50 €", "12,50"],
    ["espaces de bord", change("v.trim()"), " 123456 ", "123456"],
    [
      "indicatif ajouté",
      change(`'+33 ' + ${chiffres}.slice(1)`),
      "06 12 34 56 78",
      "+33 612345678",
    ],
    [
      "indicatif retiré",
      change(`'0' + ${chiffres}.slice(2)`),
      "+33 6 12 34 56 78",
      "0612345678",
    ],
  ])("%s : la saisie compte", async (_cas, champ, tape, garde) => {
    expect(await saisir(champ, tape)).toEqual({ problem: undefined, garde });
  });

  test.each([
    ["coupé par le champ", "<input maxlength=4>", "123456789"],
    ["coupé par la page", change("v.slice(0, 4)"), "123456789"],
    ["coupé et remis en forme", change("v.slice(0, 3) + '-'"), "123456"],
    [
      "le dernier signe d'un mot de passe",
      "<input type=password maxlength=9>",
      "Secret123!",
    ],
    ["effacé", change("''"), "123456"],
    ["effacé, gabarit remis", change("'__-__'"), "123456"],
  ])("%s : rien n'est saisi, et rien ne reste", async (_cas, champ, tape) => {
    const { problem, garde } = await saisir(champ, tape);
    expect(problem).toBe("field-refused");
    expect(garde).not.toMatch(/[\p{L}\p{N}]/u);
  });

  test.each([
    ["l'ancien contenu revient", change("'Brouillon'"), "123456"],
    ["des signes perdus au milieu", change(chiffres), "12ab34"],
    ["les zéros du début perdus", change("String(Number(v))"), "007123"],
    ["un code qui n'est pas un téléphone", change("'12345'"), "0012"],
    [
      "un mot de passe changé",
      change("v.toUpperCase()", "type=password"),
      "secret",
    ],
    [
      "reçu, puis effacé",
      "<input oninput=\"setTimeout(() => this.value = '', 150)\">",
      "123456",
    ],
  ])("%s : rien ne le confirme", async (_cas, champ, tape) => {
    expect((await saisir(champ, tape)).problem).toBe("unknown");
  });

  test("une autre case qui porte déjà la valeur ne compte pas pour elle", async () => {
    const tab = await browser.newPage();
    await tab.setContent(
      `<input id=a type=password value=Secret123><label>Code ${change("''", "id=b type=password")}</label>`,
    );
    expect(await enterSecret(tab.locator("#b"), "Secret123", 2_000)).toBe(
      "field-refused",
    );
    await tab.close();
  });

  test("un champ voisin qui contient les mêmes chiffres n'est pas masqué", async () => {
    const tab = await browser.newPage();
    await tab.setContent(
      "<input id=tel value='06 12 34 57 89'><input id=code>",
    );
    expect(
      await enterSecret(tab.locator("#code"), "000007", 2_000),
    ).toBeUndefined();
    expect(await tab.locator("#tel").getAttribute(SECRET_ATTRIBUTE)).toBeNull();
    await tab.close();
  });

  // Le champ neuf ne porte pas le même nom : seule la valeur le désigne.
  test.each([
    ["tout de suite, coupé", "v.slice(0, 8)", 0, "unknown"],
    ["plus tard, entier", "v", 600, undefined],
    ["plus tard, coupé", "v.slice(0, 8)", 600, undefined],
  ] as const)(
    "un champ refait sous un autre nom est masqué : %s",
    async (_cas, garde, delai, attendu) => {
      const tab = await browser.newPage();
      await tab.setContent(`<div><input id=code type=password></div><script>
        const div = document.querySelector("div");
        const poser = (v) => {
          div.innerHTML = "<input id=neuf aria-label=Vérification>";
          div.firstChild.value = v;
        };
        div.firstChild.oninput = (e) => {
          const v = e.target.value;
          ${delai} ? setTimeout(() => poser(${garde}), ${delai}) : poser(${garde});
        };
      </script>`);
      expect(await enterSecret(tab.locator("#code"), "Secret123!", 2_000)).toBe(
        attendu,
      );
      expect(await tab.locator("#neuf").getAttribute(SECRET_ATTRIBUTE)).toBe(
        "true",
      );
      await tab.close();
    },
  );

  test("un champ dans un composant, refait par la page, est marqué", async () => {
    const tab = await browser.newPage();
    await tab.setContent(`<div id=hote></div><script>
      const racine = document.getElementById("hote").attachShadow({ mode: "open" });
      const poser = (valeur) => {
        racine.innerHTML = "<input>";
        racine.firstChild.value = valeur;
        racine.firstChild.oninput = (e) => poser(e.target.value);
      };
      poser("");
    </script>`);
    expect(
      await enterSecret(tab.locator("#hote input"), "123456", 2_000),
    ).toBeUndefined();
    expect(
      await tab.locator("#hote input").getAttribute(SECRET_ATTRIBUTE),
    ).toBe("true");
    await tab.close();
  });
});

/**
 * Escouade (#1872) : un secret qu'une personne donne, à travers le vrai processus de l'ordinateur, et ce
 * que la page en fait. Une valeur témoin ne se retrouve ni dans sa réponse, ni dans ce qu'il écrit, ni,
 * en entier ou par morceaux, dans ce que le collègue IA lit ensuite.
 */
describe.skipIf(!asked)("un secret, et ce que la page en fait", () => {
  const TOKEN = "enter-text-secret-token";
  /** Au-delà des deux secondes que la réponse peut prendre : une attente du champ se verrait. */
  const DELAI_MS = 3_000;
  const refaire = (valeur: string) =>
    `<div><input aria-label=Code oninput="const v = this.value; this.parentNode.innerHTML = '<input aria-label=Code>'; document.querySelector('input').value = ${valeur}"></div>`;
  const CHAMPS: Record<string, string> = {
    texte: "<input>",
    lecture: "<input readonly>",
    nombre: "<input type=number>",
    desactive: "<input onfocus='this.disabled = true'>",
    disparait: "<input onfocus='this.remove()'>",
    // #1876 : la page coupe la valeur, ou l'efface.
    coupe: "<input maxlength=4>",
    efface: `<input oninput="this.value = ''">`,
    "refait-vide": refaire("''"),
    // #1877 : la page avance, ou refait le champ, dès qu'il est rempli.
    adresse: `<input oninput="location.href = '/suite'">`,
    envoi: `<form method=post action=/suite><input name=code aria-label=Code oninput="this.form.submit()"></form>`,
    "envoi-adresse": `<form action=/suite><input name=code aria-label=Code oninput="this.form.submit()"></form>`,
    // Le site met plus de temps à répondre que l'ordinateur n'en laisse à la page.
    "envoi-lent": `<form method=post action=/lent><input name=code aria-label=Code oninput="this.form.submit()"></form>`,
    "adresse-lente": `<input oninput="location.href = '/lent'">`,
    "cadre-lent": `<iframe srcdoc="<input aria-label=Code oninput=&quot;location.href = '/lent'&quot;>"></iframe>`,
    // Une autre page de l'onglet qui change ne dit rien du champ.
    "autre-cadre": `<input oninput="this.value = ''; document.querySelector('iframe').src = '/lent'"><iframe></iframe>`,
    etape: `<input oninput="document.body.innerHTML = '<h1>Merci</h1><input aria-label=Nom>'">`,
    masquee: `<input oninput="this.value = ''; this.style.display = 'none'">`,
    cadre: `<iframe srcdoc="<input aria-label=Code oninput=&quot;location.href = 'about:blank'&quot;>"></iframe>`,
    "cadre-ferme": `<iframe srcdoc="<input aria-label=Code oninput=&quot;frameElement.remove()&quot;>"></iframe>`,
    refait: refaire("v"),
    cases: `<div>${"<input aria-label=Code>".repeat(6)}</div><script>
      const cases = [...document.querySelectorAll("input")];
      cases[0].oninput = () => {
        const v = cases[0].value;
        cases.forEach((c, i) => { c.value = v.slice(8 * i, 8 * i + 8); });
      };
    </script>`,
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
        ACTION_TIMEOUT_MS: String(DELAI_MS),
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
      fetch: async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/lent") await Bun.sleep(5_000);
        return new Response(
          `<!doctype html><title>Code</title><label>Code ${CHAMPS[pathname.slice(1)] ?? ""}</label>`,
          { headers: { "content-type": "text/html" } },
        );
      },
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
    ["coupe", "field-refused"],
    ["efface", "field-refused"],
    ["refait-vide", "unknown"],
    ["adresse", undefined],
    ["envoi", undefined],
    ["envoi-adresse", undefined],
    ["envoi-lent", undefined],
    ["adresse-lente", undefined],
    ["cadre-lent", undefined],
    ["autre-cadre", "field-refused"],
    ["etape", undefined],
    ["masquee", undefined],
    ["cadre", undefined],
    ["cadre-ferme", undefined],
    ["refait", undefined],
    ["cases", undefined],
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
      const debut = Date.now();
      const reponse = await appeler("/human/secret", { text: temoin, by: "a" });
      const texte = await reponse.text();
      if (!raison) expect(Date.now() - debut).toBeLessThan(2_000);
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
      const lu: { elements: { value?: string }[] } = await (
        await appeler("/snapshot", {})
      ).json();
      expect(`${JSON.stringify([etat, lu.elements])}${ecrit}`).not.toContain(
        temoin,
      );
      for (const { value } of lu.elements)
        expect([undefined, MASKED_VALUE]).toContain(value);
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
