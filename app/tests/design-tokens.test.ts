import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Glob } from "bun";

/*
 * The default look is theme.css's own shadcn tokens, so a customer changes it in one place. Light
 * is `:root` and dark is `.dark`. Nothing else declares a token for the default look.
 */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

/** Every custom property declared in a block whose selector list includes `selector`. */
function declared(css: string, selector: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map<string, string>();
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // The selector is what follows the previous statement, such as an `@import` or `@custom-variant`.
    const prelude = block[1].split(";").at(-1) ?? "";
    const heads = prelude.split(",").map((head) => head.trim());
    if (!heads.includes(selector)) continue;
    for (const token of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      tokens.set(token[1], token[2].trim());
    }
  }
  return tokens;
}

/** Une couleur `#rrggbb` d'un thème ; un jeton absent ou d'une autre forme fait échouer le test. */
function hex(tokens: Map<string, string>, token: string) {
  const value = tokens.get(token) ?? "";
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${token}: ${value}`);
  return value;
}

/**
 * Une couleur : `#rrggbb`, ou ses trois canaux de 0 à 255, non arrondis, quand elle est composée
 * (`composite`). Escouade (#85) : une teinte arrondie à l'octet pouvait passer un seuil qu'elle ne
 * tient pas (4,502:1 au lieu de 4,482:1 pour `--primary` sur `--primary/10`, #84).
 */
type Color = string | readonly number[];

const channels = (color: Color): readonly number[] =>
  typeof color === "string"
    ? [1, 3, 5].map((index) =>
        Number.parseInt(color.slice(index, index + 2), 16),
      )
    : color;

/** Luminance relative, WCAG 2.2. */
function luminance(color: Color) {
  const [r, g, b] = channels(color).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Color, b: Color) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** `color` posée à `alpha` sur `ground`, comme `bg-color/10` sur une carte, sans arrondi. */
function composite(color: Color, ground: Color, alpha: number): number[] {
  const under = channels(ground);
  return channels(color).map(
    (channel, index) => channel * alpha + (under[index] ?? 0) * (1 - alpha),
  );
}

/*
 * Les sources de l'app (`.ts`, `.tsx`, `.css`), lues une fois pour les tests qui les parcourent. Un
 * délai plus long que les 5 s par défaut : sous Windows et sous charge, la lecture les dépasse.
 */
let sourceCache: [file: string, text: string][] | undefined;
function sources() {
  const root = new URL("../src/", import.meta.url);
  sourceCache ??= [
    ...new Glob("**/*.{ts,tsx,css}").scanSync(fileURLToPath(root)),
  ].map((file) => {
    const path = file.replaceAll("\\", "/");
    return [path, readFileSync(new URL(path, root), "utf8")];
  });
  return sourceCache;
}
const SCAN_TIMEOUT = 30_000;

/** shadcn's theme tokens: the color pairs, the chart and sidebar sets, and the radius. */
const SHADCN_TOKEN =
  /^--((background|foreground|border|input|ring|radius)|(card|popover|primary|secondary|muted|accent|destructive)(-foreground)?|chart-[1-5]|sidebar(-(foreground|primary|primary-foreground|accent|accent-foreground|border|ring))?)$/;

const theme = read("../src/theme.css");
/*
 * Escouade (#3) : le thème DSFR (OPENBOT_THEME=dsfr) remplace ces jetons dans les mêmes composants,
 * et passe donc par les mêmes paires. Ses valeurs, et ce qu'il déclare : theme-dsfr.test.ts.
 */
const dsfr = read("../src/themes/dsfr.css");
const THEMES = [
  ["light", declared(theme, ":root")],
  ["dark", declared(theme, ".dark")],
  ["dsfr light", declared(dsfr, ':root[data-theme="dsfr"]')],
  ["dsfr dark", declared(dsfr, ':root[data-theme="dsfr"].dark')],
] as const;
const isDark = (name: string) => name.endsWith("dark");

/*
 * Escouade (#3) : les paires que les couleurs exactes du DSFR ne portent pas à l'AA dans les
 * composants d'Escouade. Les modalités du DSFR (§4 et §14) interdisent d'en modifier les couleurs,
 * et aucun autre jeton de décision du DSFR pour le même rôle n'y suffit : ces paires sont donc
 * listées ici, une à une avec leur ratio, et non corrigées. Les corriger revient aux composants (le
 * survol du bouton destructif, le fond d'un champ en sombre), le travail qui reste à #3.
 *
 * Le test exige exactement cette liste : une paire qui remonte à l'AA, ou une paire de plus qui
 * tombe, le fait échouer. Le thème par défaut n'en a aucune.
 */
const SHORTFALLS: Partial<Record<(typeof THEMES)[number][0], string[]>> = {
  "dsfr light": [
    // Le bouton destructif survolé : l'erreur du DSFR (#ce0500) sur sa teinte à 20 %.
    "--destructive sur --destructive/20 (carte) 3.98 < 4.5",
  ],
  "dsfr dark": [
    /*
     * L'erreur du DSFR (#ff5655) sur sa teinte : le bouton destructif au repos (20 %) et survolé
     * (25 %), la pastille « refusé » de la galerie et les lignes retirées d'un diff (20 %).
     */
    "--destructive sur --destructive/20 (carte) 4.44 < 4.5",
    "--destructive sur --destructive/25 (carte) 4.07 < 4.5",
    "--destructive sur --destructive/20 (--card) 4.44 < 4.5",
    "--destructive sur --destructive/20 (--background) 4.44 < 4.5",
    /*
     * Un champ en sombre est rempli du filet des champs du DSFR (#cecece) à 30 % : l'indication
     * (#929292) y tombe, et le texte sur le survol à 50 % d'un bouton contour ou d'une liste.
     */
    "--muted-foreground sur --input/30 (carte) 2.71 < 4.5",
    "--foreground sur --input/50 (carte) 3.06 < 4.5",
  ],
};

describe("default look tokens", () => {
  test("every color dark mode sets, light mode sets too", () => {
    const [, light] = THEMES[0];
    const [, dark] = THEMES[1];
    expect([...dark.keys()].filter((token) => !light.has(token))).toEqual([]);
  });

  /*
   * Escouade : les couleurs du site escouade-site, reprises dans docs/maquettes/README.md, au chiffre
   * près. Un seul écart, le bouton principal en sombre (voir theme.css).
   */
  test("les couleurs sont celles du site, en clair et en sombre", () => {
    const [, light] = THEMES[0];
    const [, dark] = THEMES[1];
    const expected = {
      "--background": ["#ffffff", "#0a1b27"],
      "--foreground": ["#0e2c3f", "#e6edf3"],
      "--card": ["#ffffff", "#122a3b"],
      "--secondary": ["#f4f6f8", "#0e2433"],
      "--muted-foreground": ["#4d5d77", "#a9b8c8"],
      "--accent": ["#efedff", "#1d2652"],
      "--primary": ["#6450fb", "#6b58ff"],
      "--primary-hover": ["#4f3ae8", "#4f3ae8"],
      "--link": ["#5a45f5", "#aa9fff"],
      "--decision": ["#fb5f24", "#fb5f24"],
      "--decision-surface": ["#ffece3", "#41210f"],
      "--destructive": ["#a33a08", "#ffb08e"],
      "--success": ["#05704f", "#5ff0bd"],
      // #65 : le fond « autorisé » du site (--ok-bg), et l'encre et le fond « en attente » (--wait-*).
      "--success-surface": ["#dcfbef", "#0e3a2e"],
      "--warning": ["#a33a08", "#ffb08e"],
      "--warning-surface": ["#ffece3", "#41210f"],
      "--border": ["#dfe4ea", "#28465f"],
      "--sidebar": ["#f4f6f8", "#0e2433"],
      "--band": ["#0e2c3f", "#0e2c3f"],
      "--radius": ["0.875rem", undefined],
    } as const;
    for (const [token, [inLight, inDark]] of Object.entries(expected)) {
      expect([token, light.get(token)]).toEqual([token, inLight]);
      if (inDark) expect([token, dark.get(token)]).toEqual([token, inDark]);
    }
  });

  /*
   * Contraste AA (WCAG 2.2), calculé sur les jetons eux-mêmes : 4,5:1 pour le texte, 3:1 pour ce qui
   * n'est pas du texte (bouton plein sur une carte, anneau de focus). Au repos et au survol. Les fonds
   * en transparence du bouton destructif (`bg-destructive/10` et `/20` au survol en clair, `/20` et
   * `/25` en sombre) sont composés sur la carte.
   */
  const TEXT = 4.5;
  const NON_TEXT = 3;
  const CONTRAST: [foreground: string, background: string, minimum: number][] =
    [
      ["--foreground", "--background", TEXT],
      ["--card-foreground", "--card", TEXT],
      ["--popover-foreground", "--popover", TEXT],
      ["--secondary-foreground", "--secondary", TEXT],
      ["--accent-foreground", "--accent", TEXT],
      ["--muted-foreground", "--background", TEXT],
      ["--muted-foreground", "--card", TEXT],
      ["--muted-foreground", "--muted", TEXT],
      ["--muted-foreground", "--accent", TEXT],
      ["--primary-foreground", "--primary", TEXT],
      ["--primary-foreground", "--primary-hover", TEXT],
      ["--link", "--background", TEXT],
      ["--link", "--card", TEXT],
      ["--link", "--muted", TEXT],
      ["--success", "--background", TEXT],
      ["--success", "--card", TEXT],
      ["--destructive", "--background", TEXT],
      ["--destructive", "--card", TEXT],
      ["--destructive", "--decision-surface", TEXT],
      /*
       * Les états (#65), à la place des teintes de Tailwind : l'encre de chacun sur les surfaces où
       * il s'écrit, et le texte des avis et des lignes posés sur leur fond. Un lien peut s'y trouver.
       */
      ["--success", "--muted", TEXT],
      ["--success", "--success-surface", TEXT],
      ["--foreground", "--success-surface", TEXT],
      ["--muted-foreground", "--success-surface", TEXT],
      ["--warning", "--background", TEXT],
      ["--warning", "--card", TEXT],
      ["--warning", "--muted", TEXT],
      ["--warning", "--warning-surface", TEXT],
      ["--foreground", "--warning-surface", TEXT],
      ["--muted-foreground", "--warning-surface", TEXT],
      ["--link", "--warning-surface", TEXT],
      // La case d'une tâche qui attend une personne, sur le tableau.
      ["--foreground", "--decision-surface", TEXT],
      ["--muted-foreground", "--decision-surface", TEXT],
      // « En cours » dans la liste des conversations, sur la ligne au repos et sur la ligne choisie.
      ["--link", "--sidebar", TEXT],
      ["--link", "--sidebar-accent", TEXT],
      ["--band-foreground", "--band", TEXT],
      ["--sidebar-foreground", "--sidebar", TEXT],
      ["--sidebar-accent-foreground", "--sidebar-accent", TEXT],
      // L'heure du dernier message, dans la liste des conversations.
      ["--muted-foreground", "--sidebar", TEXT],
      ["--muted-foreground", "--sidebar-accent", TEXT],
      ["--primary", "--card", NON_TEXT],
      ["--primary", "--background", NON_TEXT],
      ["--ring", "--background", NON_TEXT],
      ["--ring", "--card", NON_TEXT],
      // Le bord d'un champ, d'une case ou d'un interrupteur éteint, sur chaque surface où il est posé.
      ["--input", "--background", NON_TEXT],
      ["--input", "--card", NON_TEXT],
      ["--input", "--muted", NON_TEXT],
      ["--input", "--sidebar", NON_TEXT],
      /*
       * #65 : la pastille de qui attend une personne (`bg-decision`), posée sur une carte ou sur le
       * fond, jamais sur le gris (2,87:1 en clair). Le bouton plein d'un avis « Vous avez la main » ;
       * aucun champ ni bouton contour ne s'y pose (`--input` n'y ferait que 2,99:1 en clair).
       */
      ["--decision", "--background", NON_TEXT],
      ["--decision", "--card", NON_TEXT],
      ["--primary", "--warning-surface", NON_TEXT],
    ];

  test.each(THEMES)("%s: contraste AA des paires de jetons", (name, tokens) => {
    const failures: string[] = [];
    const check = (label: string, fg: Color, bg: Color, minimum: number) => {
      const value = ratio(fg, bg);
      if (value < minimum)
        failures.push(`${label} ${value.toFixed(2)} < ${minimum}`);
    };
    for (const [fg, bg, minimum] of CONTRAST) {
      check(`${fg} sur ${bg}`, hex(tokens, fg), hex(tokens, bg), minimum);
    }
    /*
     * Escouade (#84) : la pastille « Chef d'équipe » de « Vos collègues IA », du texte sur la teinte
     * du bouton principal posée sur la carte (`bg-primary/10 text-foreground`). La vérification axe
     * du navigateur ne voit que le thème clair.
     */
    check(
      "--foreground sur --primary/10 (carte)",
      hex(tokens, "--foreground"),
      composite(hex(tokens, "--primary"), hex(tokens, "--card"), 0.1),
      TEXT,
    );
    // Le bouton destructif : son texte sur sa teinte, posée sur la carte, au repos puis au survol.
    const tints = isDark(name) ? [0.2, 0.25] : [0.1, 0.2];
    const destructive = hex(tokens, "--destructive");
    for (const tint of tints) {
      check(
        `--destructive sur --destructive/${tint * 100} (carte)`,
        destructive,
        composite(destructive, hex(tokens, "--card"), tint),
        TEXT,
      );
    }
    /*
     * #65 : la même teinte au repos (`/10` en clair, `/20` en sombre) sert à la pastille « refusé »
     * de la galerie et aux lignes retirées d'un diff, dont le code est écrit en couleur de texte. Une
     * ligne « à surveiller » de l'audit ou du « Et si ? » prend `--warning-surface/50`. Sur la carte
     * comme sur le fond.
     */
    const warningRow = hex(tokens, "--warning-surface");
    for (const ground of ["--card", "--background"]) {
      const under = hex(tokens, ground);
      const tinted = composite(destructive, under, tints[0] ?? 0.1);
      for (const fg of ["--destructive", "--foreground"])
        check(
          `${fg} sur --destructive/${(tints[0] ?? 0.1) * 100} (${ground})`,
          hex(tokens, fg),
          tinted,
          TEXT,
        );
      for (const fg of ["--warning", "--foreground", "--muted-foreground"])
        check(
          `${fg} sur --warning-surface/50 (${ground})`,
          hex(tokens, fg),
          composite(warningRow, under, 0.5),
          TEXT,
        );
    }
    /*
     * En sombre, un champ est rempli de `--input` en transparence (`dark:bg-input/30`, `/50` au
     * survol d'un bouton contour ou d'une liste) et l'interrupteur éteint de `dark:bg-input/80`.
     * Le texte et l'indication y restent lisibles, et l'interrupteur se détache de la carte.
     */
    if (isDark(name)) {
      const input = hex(tokens, "--input");
      const card = hex(tokens, "--card");
      for (const [fg, tint] of [
        ["--foreground", 0.3],
        ["--muted-foreground", 0.3],
        ["--foreground", 0.5],
      ] as const) {
        check(
          `${fg} sur --input/${tint * 100} (carte)`,
          hex(tokens, fg),
          composite(input, card, tint),
          TEXT,
        );
      }
      check(
        "--input/80 (interrupteur éteint) sur --card",
        composite(input, card, 0.8),
        card,
        NON_TEXT,
      );
    }
    expect(failures).toEqual(SHORTFALLS[name] ?? []);
  });

  /*
   * Une liste déroulante survolée en sombre prend `--input/50`. Le texte y est vérifié ci-dessus, mais
   * pas l'indication (`--muted-foreground`), qui y tomberait à 3,58:1 : survolée, elle prend la
   * couleur du texte.
   */
  test("une liste déroulante survolée en sombre écrit son indication en couleur de texte", () => {
    const select = read("../src/components/ui/select.tsx");
    expect(select).toContain("dark:hover:bg-input/50");
    expect(select).toContain("dark:hover:data-placeholder:text-foreground");
  });

  /*
   * Escouade (#84, #85) : dans l'accueil, « Découvrir », la bulle et la carte de validation, et les
   * propositions de départ, aucun texte n'est écrit en `text-primary` sur une teinte
   * `bg-primary/…` : il n'y tient pas 4,5:1 (4,48 en clair, 2,87 en sombre sur `/10`). La pastille
   * « Chef d'équipe » prend `text-foreground`, vérifié ci-dessus. Lu dans les `className="…"` écrits
   * en clair, classe par classe, préfixes (`hover:`, `dark:`…) compris ; une liste montée par
   * `cn(…)` n'est pas lue.
   */
  test("l'accueil n'écrit pas en violet sur une teinte violette", () => {
    const found: string[] = [];
    const base = (name: string) => name.slice(name.lastIndexOf(":") + 1);
    for (const folder of [
      "onboarding",
      "approvals",
      "decisions",
      "starter-tour",
    ]) {
      for (const file of new Glob("**/*.tsx").scanSync(
        fileURLToPath(new URL(`../src/components/${folder}/`, import.meta.url)),
      )) {
        const text = read(`../src/components/${folder}/${file}`);
        for (const match of text.matchAll(/className="([^"]*)"/g)) {
          const classes = (match[1] ?? "").split(/\s+/).map(base);
          if (
            classes.some((name) => /^bg-primary\/\d+$/.test(name)) &&
            classes.includes("text-primary")
          )
            found.push(`${folder}/${file}: ${match[1]}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  /*
   * #65 : aucune source de l'app n'écrit une teinte de la palette de Tailwind (`text-amber-600`,
   * `dark:bg-emerald-500/15`, `--color-red-500`…). Ces couleurs échappaient aux contrastes vérifiés
   * ci-dessus (`text-amber-600` fait 3,20:1 sur blanc) et à tout thème qui remplace les jetons, le DSFR
   * compris. Un état prend le jeton de son rôle : --success, --warning, --destructive, --decision, et
   * leurs fonds. Les gris (slate, gray, zinc, neutral, stone) ne disent pas un état et ne sont pas
   * lus ici. Tout le texte est lu, pas seulement les `className="…"` : beaucoup de classes vivent
   * dans des tables (`tone: "…"`) ou dans `cn(…)`.
   *
   * Une exception, le temps que la PR 241 soit fusionnée : elle touche aussi ce fichier, qui ne
   * change donc pas ici. Sa pastille « connecté » passera à `bg-success` ensuite.
   */
  test(
    "aucune source de l'app n'écrit une teinte de la palette de Tailwind",
    () => {
      const hue =
        "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
      const utility =
        "text|bg|border(?:-[trblxyse])?|ring|ring-offset|outline|decoration|divide|fill|stroke|from|via|to|placeholder|caret|accent|shadow|inset-shadow";
      const palette = new RegExp(
        `(?<![\\w-])(?:(?:${utility})-(?:${hue})|--color-(?:${hue}))-(?:50|[1-9]00|950)(?![\\w])`,
        "g",
      );
      const found: string[] = [];
      for (const [file, text] of sources()) {
        for (const match of text.matchAll(palette))
          found.push(`${file} ${match[0]}`);
      }
      expect(found).toEqual([
        "components/plugins/brokered-account-row.tsx bg-emerald-500",
      ]);
    },
    SCAN_TIMEOUT,
  );

  /*
   * Barres de défilement (Modern Web Guidance, « browser-ui-theming ») : la largeur du navigateur,
   * jamais `thin`, et un curseur sur `--input`, dont le contraste est vérifié ci-dessus.
   */
  test("les barres de défilement gardent leur largeur et un curseur à 3:1", () => {
    expect(theme).toContain("scrollbar-color: var(--input) transparent;");
    expect(theme).not.toMatch(/scrollbar-width:\s*(thin|none)/);
    expect(theme).toMatch(
      /@supports not \(scrollbar-color: auto\) \{\s*::-webkit-scrollbar \{/,
    );
  });

  /*
   * Aucun composant ne masque ni n'amincit sa barre de défilement (`no-scrollbar`, `scrollbar-thin`,
   * `scrollbar-width: none`). Une seule exception, que le guide admet quand un autre moyen accessible
   * de défiler existe : le rail des échanges, qui suit la conversation (voir transcript-rail.tsx).
   */
  test(
    "aucun composant ne masque ni n'amincit sa barre de défilement",
    () => {
      const found: string[] = [];
      for (const [file, text] of sources()) {
        for (const match of text.matchAll(
          /no-scrollbar|scrollbar-(thin|none)\b|scrollbar-width:\s*(thin|none)/g,
        )) {
          found.push(`${file} ${match[0]}`);
        }
      }
      expect(found).toEqual([
        "components/channels/transcript-rail.tsx scrollbar-width:none",
      ]);
    },
    SCAN_TIMEOUT,
  );

  // Les survols des boutons et des bulles sont ceux dont le contraste est vérifié ci-dessus.
  test("buttons and bubbles hover on the tints checked above", () => {
    const button = read("../src/components/ui/button.tsx");
    const bubble = read("../src/components/ui/bubble.tsx");
    expect(button).toContain("hover:bg-primary-hover");
    expect(button).toContain(" hover:bg-destructive/20");
    expect(button).toContain("dark:hover:bg-destructive/25");
    expect(button).toContain("rounded-(--button-radius)");
    expect(bubble).toContain(":hover]:bg-primary-hover");
    expect(bubble).toContain(
      "dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-destructive/25",
    );
    for (const source of [button, bubble]) {
      expect(source).not.toMatch(/bg-primary\/\d/);
      expect(source).not.toMatch(/bg-destructive\/30/);
    }
  });
  /*
   * Menus, pickers and comboboxes mark the highlighted row with `--accent` on `--popover`, and some
   * rows sit straight on `--background`. When the accent equals either surface the highlight
   * vanishes, which is how dark mode's menus first shipped.
   */
  test.each(THEMES)(
    "%s: --accent differs from --popover and --background",
    (_, tokens) => {
      const accent = tokens.get("--accent");
      expect(accent).toBeDefined();
      expect(accent).not.toBe(tokens.get("--popover"));
      expect(accent).not.toBe(tokens.get("--background"));
    },
  );

  // A stock shadcn theme drops in: no token beyond shadcn's own, the success color and the
  // empty-state pattern's.
  test.each(THEMES)("%s: declares only shadcn's tokens", (_, tokens) => {
    const extra = [...tokens.keys()].filter(
      (token) =>
        !SHADCN_TOKEN.test(token) &&
        token !== "--success" &&
        !token.startsWith("--empty-pattern") &&
        // Escouade : survol du bouton principal, rouge des décisions, liens, bandeau bleu, et les
        // états qui manquaient à shadcn (#65).
        ![
          "--primary-hover",
          "--decision",
          "--decision-surface",
          "--success-surface",
          "--warning",
          "--warning-surface",
          "--link",
          "--band",
          "--band-foreground",
          "--band-height",
          "--button-radius",
        ].includes(token),
    );
    expect(extra).toEqual([]);
  });

  // Un bouton secondaire ou un badge se distingue de la carte sur laquelle il est posé.
  test.each(THEMES)(
    "%s: secondary and muted fills differ from cards",
    (_, tokens) => {
      expect(tokens.get("--secondary")).not.toBe(tokens.get("--card"));
      expect(tokens.get("--muted")).not.toBe(tokens.get("--card"));
    },
  );

  /*
   * Escouade : un habillage ne déclare ni `--primary-hover`, ni `--link`, ni `--button-radius`.
   * skins.css les lui donne, tirés de ses propres jetons ; sans eux, il hériterait du violet et des
   * pilules du thème par défaut, et son bouton survolé tomberait sous 3:1.
   */
  test("skins derive the hover, link and button radius from their own tokens", () => {
    const skins = declared(read("../src/skins/skins.css"), ":root[data-skin]");
    expect(skins.get("--primary-hover")).toBe(
      "color-mix(in srgb, var(--primary) 80%, var(--background))",
    );
    expect(skins.get("--link")).toBe("var(--foreground)");
    expect(skins.get("--button-radius")).toBe("var(--radius)");
  });

  test.each(["openduet", "opendots", "openmuse"])(
    "%s: contraste AA du bouton survolé et des liens, en clair et en sombre",
    (skin) => {
      const css = read(`../src/skins/${skin}/skin.css`);
      const failures: string[] = [];
      for (const selector of [
        `:root[data-skin="${skin}"]`,
        `:root[data-skin="${skin}"].dark`,
      ]) {
        const tokens = declared(css, selector);
        const background = hex(tokens, "--background");
        // color-mix(in srgb, primary 80%, background), comme skins.css.
        const hover = composite(hex(tokens, "--primary"), background, 0.8);
        const pairs: [string, Color, Color][] = [
          [
            "--primary-foreground sur le survol",
            hex(tokens, "--primary-foreground"),
            hover,
          ],
          [
            "lien (--foreground) sur --background",
            hex(tokens, "--foreground"),
            background,
          ],
        ];
        for (const [label, fg, bg] of pairs) {
          const value = ratio(fg, bg);
          if (value < TEXT)
            failures.push(`${selector} ${label} ${value.toFixed(2)}`);
        }
      }
      expect(failures).toEqual([]);
    },
  );

  /*
   * Le bord des champs et le curseur de défilement d'un habillage, à 3:1 sur chaque surface où ils
   * sont posés, comme ceux du thème par défaut. En sombre, les mêmes remplissages en transparence
   * (`--input/30`, `/50`, `/80`) que plus haut, composés sur la carte de l'habillage.
   */
  test.each(["openduet", "opendots", "openmuse"])(
    "%s: le bord des champs à 3:1, en clair et en sombre",
    (skin) => {
      const css = read(`../src/skins/${skin}/skin.css`);
      const failures: string[] = [];
      const check = (label: string, fg: Color, bg: Color, minimum: number) => {
        const value = ratio(fg, bg);
        if (value < minimum)
          failures.push(`${label} ${value.toFixed(2)} < ${minimum}`);
      };
      for (const dark of [false, true]) {
        const selector = `:root[data-skin="${skin}"]${dark ? ".dark" : ""}`;
        const tokens = declared(css, selector);
        const input = hex(tokens, "--input");
        for (const surface of [
          "--background",
          "--card",
          "--popover",
          "--muted",
          "--sidebar",
        ]) {
          check(
            `${selector} --input sur ${surface}`,
            input,
            hex(tokens, surface),
            NON_TEXT,
          );
        }
        if (!dark) continue;
        // Un champ est posé sur une carte, ou dans une fenêtre ou un panneau (`--popover`).
        for (const ground of ["--card", "--popover"]) {
          const under = hex(tokens, ground);
          for (const [fg, tint] of [
            ["--foreground", 0.3],
            ["--muted-foreground", 0.3],
            ["--foreground", 0.5],
          ] as const) {
            check(
              `${selector} ${fg} sur --input/${tint * 100} (${ground})`,
              hex(tokens, fg),
              composite(input, under, tint),
              TEXT,
            );
          }
          check(
            `${selector} --input/80 (interrupteur éteint) sur ${ground}`,
            composite(input, under, 0.8),
            under,
            NON_TEXT,
          );
        }
      }
      expect(failures).toEqual([]);
    },
  );

  /*
   * Un lien se distingue du texte sans le survol (WCAG 2.2, 1.4.1) : il est souligné au repos. La
   * couleur ne suffit pas : le violet des liens ne fait que 2,5:1 contre le texte en clair, et sous
   * un habillage les liens prennent la couleur du texte (skins.css).
   */
  test(
    "aucun lien ne se souligne seulement au survol",
    () => {
      const found = sources()
        .filter(([, text]) => /(^|[\s"'`])hover:underline\b/m.test(text))
        .map(([file]) => file);
      expect(found).toEqual([]);
      // Les liens que la PR #103 a soulignés au repos. Celui de la page Montrer vers ce qu'ont appris
      // les collègues IA est parti avec l'écran Apprentissage (#31).
      for (const [file, link] of [
        [
          "components/ui/button.tsx",
          'link: "text-link underline underline-offset-4',
        ],
        [
          "components/setup/setup-checklist.tsx",
          "text-link underline underline-offset-2",
        ],
        [
          "components/what-if/what-if-result.tsx",
          "text-link underline underline-offset-2",
        ],
        [
          "components/routines/routines-app-hint.tsx",
          "text-foreground underline underline-offset-2",
        ],
      ])
        expect([file, read(`../src/${file}`).includes(link)]).toEqual([
          file,
          true,
        ]);
    },
    SCAN_TIMEOUT,
  );

  test("skins start with the empty-state pattern off", () => {
    expect(
      declared(read("../src/skins/skins.css"), ":root[data-skin]").get(
        "--empty-pattern-opacity",
      ),
    ).toBe("0");
  });
});

describe("fonts", () => {
  const styles = read("../src/styles.css");

  // OpenDuet is set in Inter.
  test("Inter still loads", () => {
    expect(styles).toContain('@import "@fontsource-variable/inter"');
  });

  /*
   * DM Sans, la police du site, est servie par le déploiement : le fichier et sa licence OFL sont dans
   * le dépôt, et aucune police ne vient d'une adresse extérieure (Google Fonts, CDN).
   */
  test("DM Sans est servie par le déploiement, avec sa licence OFL", () => {
    const face = /@font-face\s*\{[^}]*font-family:\s*"DM Sans"[^}]*\}/.exec(
      styles,
    )?.[0];
    expect(face).toBeDefined();
    expect(face).toContain('url("./assets/fonts/dm-sans.woff2")');
    expect(
      existsSync(new URL("../src/assets/fonts/dm-sans.woff2", import.meta.url)),
    ).toBe(true);
    expect(read("../public/fonts/OFL-DMSans.txt")).toContain(
      "SIL OPEN FONT LICENSE Version 1.1",
    );
    for (const css of [styles, theme]) {
      expect(css).not.toMatch(/url\(\s*["']?(https?:)?\/\//);
      expect(css).not.toMatch(/@import\s+["']?(https?:)?\/\//);
    }
    // La page, le manifeste et l'icône ne citent aucune adresse, hors l'espace de noms SVG.
    for (const file of [
      "../index.html",
      "../public/manifest.webmanifest",
      "../public/icons/escouade.svg",
    ]) {
      const addresses = read(file)
        .match(/(https?:)?\/\/[\w.-]+\.[a-z]{2,}[^\s"')]*/gi)
        ?.filter((address) => !address.includes("www.w3.org/2000/svg"));
      expect([file, addresses ?? []]).toEqual([file, []]);
    }
    expect(theme).toMatch(/--font-sans:\s*"DM Sans"/);
  });

  /*
   * Modern Web Guidance (« visually-stable-font-fallbacks ») : tant que DM Sans charge, le texte est
   * dessiné dans une face de repli réglée sur ses mesures, pour que la page ne saute pas quand elle
   * arrive. Une face pour DM Sans seule, faite de polices du poste : pas de `font-size-adjust`, qui
   * redimensionnerait aussi Inter et le code.
   */
  test("DM Sans a une face de repli réglée, sans téléchargement", () => {
    const face =
      /@font-face\s*\{[^}]*font-family:\s*"DM Sans Fallback"[^}]*\}/.exec(
        styles,
      )?.[0] ?? "";
    expect(face.replace(/\s+/g, " ")).toContain('src: local("Arial")');
    expect(face).not.toContain("url(");
    for (const descriptor of [
      "size-adjust: 103.4%;",
      "ascent-override: 95.9%;",
      "descent-override: 30%;",
      "line-gap-override: 0%;",
    ])
      expect(face).toContain(descriptor);
    for (const stack of ["font-family:", "--font-heading:", "--font-sans:"])
      expect(theme.replace(/\s+/g, " ")).toContain(
        ` ${stack} "DM Sans", "DM Sans Fallback", ui-sans-serif`,
      );
    for (const css of [styles, theme])
      expect(css).not.toMatch(/font-size-adjust\s*:/);
  });
});

describe("the extension", () => {
  test("theme.css, which the extension's pages import, has no default-skin blocks", () => {
    expect(theme).not.toContain(":root:not([data-skin])");
  });
});
