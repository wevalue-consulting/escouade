import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  applyTheme,
  colorSchemeContent,
  isDarkTheme,
  LEGACY_THEME_STORAGE_KEY,
  migrateLegacyTheme,
  parseStoredTheme,
  storeTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from "../src/lib/theme";

/*
 * Le thème suit le système, ou il est clair, ou sombre (Modern Web Guidance, « dark-mode » et
 * « dark-mode-toggle »). Ce qui est gardé : rien pour le système, « light » ou « dark » sinon. Le
 * fournisseur React et la page Paramètres sont vérifiés dans theme-setting.test.tsx.
 */

/** Un stockage en mémoire, qui note chaque écriture. */
function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    values,
    writes,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(`set ${key}=${value}`);
      values.set(key, value);
    },
    removeItem: (key: string) => {
      writes.push(`remove ${key}`);
      values.delete(key);
    },
  };
}

describe("choix du thème", () => {
  test("rien de gardé, ou une valeur inconnue : le système", () => {
    expect(parseStoredTheme(null, null)).toBe("system");
    expect(parseStoredTheme("auto", null)).toBe("system");
    expect(parseStoredTheme("light", null)).toBe("light");
    expect(parseStoredTheme("dark", null)).toBe("dark");
  });

  /*
   * L'ancienne clé recevait « light » à chaque chargement, choisi ou non : seul « dark » y est un
   * choix. Sans cela, presque tout le monde resterait en clair, et le thème ne suivrait jamais le
   * système.
   */
  test("de l'ancienne clé, seul « dark » est repris", () => {
    expect(parseStoredTheme(null, "dark")).toBe("dark");
    expect(parseStoredTheme(null, "light")).toBe("system");
    expect(parseStoredTheme("light", "dark")).toBe("light");
  });

  test("le thème dessiné : le choix, ou le système quand rien n'est choisi", () => {
    expect(isDarkTheme("system", false)).toBe(false);
    expect(isDarkTheme("system", true)).toBe(true);
    expect(isDarkTheme("light", true)).toBe(false);
    expect(isDarkTheme("dark", false)).toBe(true);
    expect(colorSchemeContent("system")).toBe("light dark");
    expect(colorSchemeContent("light")).toBe("light");
    expect(colorSchemeContent("dark")).toBe("dark");
  });

  test("« Système » ne garde rien ; clair et sombre se gardent tels quels", () => {
    const storage = memoryStorage({
      [THEME_STORAGE_KEY]: "dark",
      [LEGACY_THEME_STORAGE_KEY]: "light",
    });
    storeTheme("system", storage);
    expect([...storage.values]).toEqual([]);
    storeTheme("light", storage);
    expect([...storage.values]).toEqual([[THEME_STORAGE_KEY, "light"]]);
    storeTheme("dark", storage);
    expect([...storage.values]).toEqual([[THEME_STORAGE_KEY, "dark"]]);
  });

  test("l'ancienne clé est reprise une fois, puis retirée", () => {
    const dark = memoryStorage({ [LEGACY_THEME_STORAGE_KEY]: "dark" });
    migrateLegacyTheme(dark);
    expect([...dark.values]).toEqual([[THEME_STORAGE_KEY, "dark"]]);

    const light = memoryStorage({ [LEGACY_THEME_STORAGE_KEY]: "light" });
    migrateLegacyTheme(light);
    expect([...light.values]).toEqual([]);

    // Un choix déjà fait avec la nouvelle clé l'emporte.
    const chosen = memoryStorage({
      [THEME_STORAGE_KEY]: "light",
      [LEGACY_THEME_STORAGE_KEY]: "dark",
    });
    migrateLegacyTheme(chosen);
    expect([...chosen.values]).toEqual([[THEME_STORAGE_KEY, "light"]]);

    // Sans ancienne clé, rien n'est écrit.
    const fresh = memoryStorage();
    migrateLegacyTheme(fresh);
    expect(fresh.writes).toEqual([]);
  });

  test("la classe .dark et la balise color-scheme disent le même thème", () => {
    const cases: [ThemePreference, boolean, boolean, string][] = [
      ["system", false, false, "light dark"],
      ["system", true, true, "light dark"],
      ["light", true, false, "light"],
      ["dark", false, true, "dark"],
    ];
    for (const [preference, systemDark, dark, meta] of cases) {
      const drawn: unknown[] = [];
      applyTheme(preference, systemDark, {
        toggleRootClass: (name, force) => drawn.push([name, force]),
        setColorSchemeMeta: (content) => drawn.push(content),
      });
      expect([preference, systemDark, drawn]).toEqual([
        preference,
        systemDark,
        [["dark", dark], meta],
      ]);
    }
  });
});

/*
 * Le script en ligne d'index.html pose le thème avant la première peinture, sans pouvoir importer
 * src/lib/theme.ts. Il est exécuté ici, pour chaque cas, et doit faire ce que font ces règles.
 */
describe("script d'avant-peinture", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const script =
    /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ??
    (() => {
      throw new Error("index.html n'a plus de script en ligne");
    })();

  function run(
    stored: Record<string, string>,
    systemDark: boolean,
    throws = false,
  ) {
    const classes = new Set<string>();
    const meta = { content: "light dark" };
    const root = {
      classList: {
        toggle: (name: string, force: boolean) =>
          force ? classes.add(name) : classes.delete(name),
      },
      dataset: {} as Record<string, string>,
      lang: "fr",
    };
    const window = {
      localStorage: {
        getItem: (key: string) => {
          if (throws) throw new Error("SecurityError");
          return stored[key] ?? null;
        },
      },
      matchMedia: (query: string) => ({
        matches: query === "(prefers-color-scheme: dark)" && systemDark,
      }),
    };
    const document = {
      documentElement: root,
      querySelector: (selector: string) =>
        selector === 'meta[name="color-scheme"]' ? meta : null,
    };
    new Function("window", "document", script)(window, document);
    return { dark: classes.has("dark"), meta: meta.content, root };
  }

  test("la page déclare les deux thèmes avant le script, sans thème écrit en dur", () => {
    const meta = html.indexOf(
      '<meta name="color-scheme" content="light dark" />',
    );
    expect(meta).toBeGreaterThan(-1);
    expect(meta).toBeLessThan(html.indexOf("<script>"));
    expect(script).not.toContain("style.colorScheme");
  });

  test("il fait ce que font les règles de src/lib/theme.ts", () => {
    const values = [undefined, "light", "dark", "auto"];
    for (const stored of values)
      for (const legacy of values)
        for (const systemDark of [false, true]) {
          const keys: Record<string, string> = {};
          if (stored) keys[THEME_STORAGE_KEY] = stored;
          if (legacy) keys[LEGACY_THEME_STORAGE_KEY] = legacy;
          const preference = parseStoredTheme(stored ?? null, legacy ?? null);
          expect([keys, systemDark, run(keys, systemDark)]).toMatchObject([
            keys,
            systemDark,
            {
              dark: isDarkTheme(preference, systemDark),
              meta: colorSchemeContent(preference),
            },
          ]);
        }
  });

  test("sans accès au stockage, le thème suit encore le système", () => {
    expect(run({}, true, true)).toMatchObject({
      dark: true,
      meta: "light dark",
    });
    expect(run({}, false, true)).toMatchObject({
      dark: false,
      meta: "light dark",
    });
  });

  /*
   * Un proxy qui pose une CSP stricte autorise ce script par son empreinte (docs/deployment.md).
   * Chaque changement du script change l'empreinte : la page doit donner la nouvelle.
   */
  test("docs/deployment.md donne l'empreinte du script", () => {
    // Le script tel que le dépôt le livre, en fins de ligne Unix (un poste Windows peut avoir CRLF).
    const served = script.replaceAll("\r\n", "\n");
    const digest = createHash("sha256").update(served, "utf8").digest("base64");
    const deployment = readFileSync(
      new URL("../../docs/deployment.md", import.meta.url),
      "utf8",
    );
    expect(deployment).toContain(`'sha256-${digest}'`);
  });

  test("l'habillage et la langue sont toujours posés", () => {
    const { root } = run(
      { "openbot-skin": "openmuse", "escouade-langue": "en" },
      false,
    );
    expect(root.dataset.skin).toBe("openmuse");
    expect(root.lang).toBe("en");
  });
});

describe("color scheme", () => {
  const styles = readFileSync(
    new URL("../src/theme.css", import.meta.url),
    "utf8",
  );

  /*
   * `light dark` à la racine : le navigateur suit le système. La balise, quand la personne a choisi,
   * l'écarte. `.dark` dit sombre, pour que les contrôles natifs suivent toujours les jetons.
   */
  test("la racine suit le système, et la balise color-scheme l'écarte", () => {
    expect(styles).toMatch(/\n:root \{\n {2}color-scheme: light dark;\n/);
    expect(styles).not.toMatch(/\n:root \{\n {2}color-scheme: light;/);
    for (const scheme of ["light", "dark"]) {
      expect(styles).toContain(
        `:root:has(> head > meta[name="color-scheme"][content="${scheme}"]) {\n  color-scheme: ${scheme};\n}`,
      );
    }
    expect(styles).toMatch(/\.dark \{\n {2}color-scheme: dark;/);
  });

  // The Recorder's pages import theme.css too, so the chat's own rules live in styles.css.
  test("the shared theme carries no chat-only rule", () => {
    expect(styles).not.toContain("tool-line");
    expect(styles).not.toContain("websandbox");
    const app = readFileSync(
      new URL("../src/styles.css", import.meta.url),
      "utf8",
    );
    expect(app).toContain(".tool-line-running");
    expect(app).toContain("iframe.websandbox__frame");
  });
});
