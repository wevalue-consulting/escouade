import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Browser, Page } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { NameFace, useNameStep } from "../src/components/onboarding/name-step";
import { OnboardingWizard } from "../src/components/onboarding/onboarding-wizard";

/**
 * La tête de l'étape Nom, avec tout ce qu'elle dessine hors de sa boîte, est dessinée en entier :
 * jamais coupée par la barre des étapes au-dessus d'elle.
 *
 * Sous `lg` (la fenêtre de 1000 pixels de l'application de bureau y est, sous Windows comme sous
 * macOS), l'étape Nom met son image en premier, juste sous l'en-tête qui porte le chevron de retour
 * et les tirets des étapes. Cet en-tête colle en haut et se peint par-dessus la page : ce que l'image
 * dessine au-dessus de sa boîte passe dessous. L'orbe d'OpenBot, qui était là, s'y était fait couper
 * le haut à plat sur une installation Windows neuve. Escouade (#184, spec 10 §2) : c'est maintenant la
 * tête d'un collègue IA (`tete-06`), dont le marqueur « a fini » déborde en bas à droite. Le test est
 * réécrit pour elle, pas retiré. Depuis les têtes « Regard » (#539), plus rien ne monte au-dessus.
 *
 * Dans un vrai Chromium, parce que c'est la mise en page du navigateur qui décide de ce qui est
 * coupé. Le balisage est le vrai assistant d'accueil avec la vraie étape Nom, et la feuille de style
 * est la construction par Tailwind des classes exactes qu'il porte, sur le thème de l'application.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/onboarding-orb-room.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

function NameStepOnScreen({ finished }: { finished: boolean }) {
  const name = useNameStep({ onSaved: async () => {} });
  return (
    <OnboardingWizard
      initialStepId="name"
      steps={[
        { id: "welcome", title: "Welcome", intro: () => null },
        // Escouade (#84) : la tête passe à « done » une fois le nom enregistré ; dessinée ici directement.
        finished
          ? { ...name, demo: () => <NameFace finished size={128} /> }
          : name,
      ]}
    />
  );
}

/** L'étape Nom pendant qu'on tape son nom (la tête au repos), puis une fois le nom enregistré (« a fini »). */
const markup = (finished: boolean) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <NameStepOnScreen finished={finished} />
    </QueryClientProvider>,
  );
const pages = { idle: markup(false), done: markup(true) };

/** La construction par Tailwind des classes de l'étape, sur le thème de l'application, comme le fait sa construction. */
async function stylesheet(): Promise<string> {
  const tailwind = dirname(
    Bun.resolveSync("tailwindcss/package.json", import.meta.dir),
  );
  const theme = readFileSync(
    new URL("../src/theme.css", import.meta.url),
    "utf8",
  );
  const compiler = await compile(`@import "tailwindcss";\n${theme}`, {
    base: tailwind,
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss" ? join(tailwind, "index.css") : join(base, id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  const classes = Object.values(pages).flatMap((page) =>
    [...page.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
      (match[1] ?? "").split(/\s+/).filter(Boolean),
    ),
  );
  return compiler.build(classes);
}

let browser: Browser;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  css = await stylesheet();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
});

type Box = { top: number; right: number; bottom: number; left: number };

/**
 * Où la tête peint, et où elle le peut. Ce qu'elle peint : chaque forme de son dessin, à l'échelle
 * où il est rendu, élargie de la moitié de son trait (un trait déborde de la forme de part et
 * d'autre). Où elle peut le faire : la fenêtre, sous l'en-tête quand il se peint sur la page, et dans
 * chaque ancêtre qui coupe ce qui le déborde.
 */
async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element) => {
      const { top, right, bottom, left } = element.getBoundingClientRect();
      return { top, right, bottom, left };
    };
    const face = document.querySelector(
      "[data-onboarding-demo] [data-demo-face]",
    );
    const svg = face?.querySelector("svg.colleague-face");
    if (!face || !svg) throw new Error("No face on the name step");
    const frame = box(svg);
    // Le dessin fait 48 unités de côté (`viewBox="0 0 48 48"`).
    const scale = (frame.right - frame.left) / 48;
    const shapes = Array.from(
      svg.querySelectorAll("rect, circle, ellipse, path"),
    );
    if (shapes.length === 0) throw new Error("The face draws nothing");
    const painted = shapes
      .map((shape) => {
        const style = getComputedStyle(shape);
        const half =
          style.stroke === "none"
            ? 0
            : (Number.parseFloat(style.strokeWidth) / 2) * scale;
        const drawn = box(shape);
        return {
          top: drawn.top - half,
          right: drawn.right + half,
          bottom: drawn.bottom + half,
          left: drawn.left - half,
        };
      })
      .reduce((all, one) => ({
        top: Math.min(all.top, one.top),
        right: Math.max(all.right, one.right),
        bottom: Math.max(all.bottom, one.bottom),
        left: Math.min(all.left, one.left),
      }));

    const visible = {
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
      left: 0,
    };
    const header = document.querySelector("[data-onboarding-frame] > header");
    if (header && getComputedStyle(header).position === "sticky") {
      visible.top = Math.max(visible.top, box(header).bottom);
    }
    // Dès le `svg` de la tête : un `svg` coupe son dessin à son cadre, sauf `overflow="visible"`.
    for (let at: Element | null = svg; at; at = at.parentElement) {
      if (at === document.body) break;
      const { overflowX, overflowY } = getComputedStyle(at);
      const clips = (overflow: string) => overflow !== "visible";
      const edge = box(at);
      if (clips(overflowY)) {
        visible.top = Math.max(visible.top, edge.top);
        visible.bottom = Math.min(visible.bottom, edge.bottom);
      }
      if (clips(overflowX)) {
        visible.left = Math.max(visible.left, edge.left);
        visible.right = Math.min(visible.right, edge.right);
      }
    }
    return {
      painted,
      visible,
      frame,
      seed: face.getAttribute("data-demo-face"),
      state:
        face
          .querySelector("[data-colleague-state]")
          ?.getAttribute("data-colleague-state") ?? null,
      done: svg.querySelector('[data-marker="done"]') !== null,
    };
  });
}

/** L'étape Nom dans une fenêtre de cette taille, marquée comme la marque l'application de bureau sous macOS, ou non. */
async function open(
  state: keyof typeof pages,
  width: number,
  height: number,
  macDesktop: boolean,
): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(
    `<!doctype html><html${macDesktop ? ' data-desktop-titlebar="overlay"' : ""}><head><style>${css}</style></head><body>${pages[state]}</body></html>`,
  );
  return page;
}

const inside = (painted: Box, visible: Box) => ({
  top: painted.top >= visible.top,
  right: painted.right <= visible.right,
  bottom: painted.bottom <= visible.bottom,
  left: painted.left >= visible.left,
});
const whole = { top: true, right: true, bottom: true, left: true };

const windows = [
  {
    name: "l'application de bureau sous Windows",
    width: 1000,
    height: 800,
    mac: false,
  },
  {
    name: "l'application de bureau sous macOS",
    width: 1000,
    height: 800,
    mac: true,
  },
  { name: "un téléphone", width: 360, height: 740, mac: false },
  { name: "deux colonnes", width: 1280, height: 800, mac: false },
];

describe.skipIf(!asked)("la tête de l'étape Nom n'est jamais coupée", () => {
  for (const state of ["idle", "done"] as const) {
    for (const window of windows) {
      test(`${state}, dans ${window.name} (${window.width} px), sous la barre des étapes`, async () => {
        const page = await open(state, window.width, window.height, window.mac);
        try {
          const { painted, visible } = await measure(page);
          expect(inside(painted, visible)).toEqual(whole);
        } finally {
          await page.close();
        }
      });
    }
  }

  /*
   * Ce qui est mesuré est bien ce que la tête peint. Escouade (#539) : les têtes « Regard » n'ont plus
   * d'accessoire au-dessus d'elles, et au repos `tete-06` tient dans sa boîte. Une fois le nom
   * enregistré, le marqueur « a fini » déborde à son coin : c'est lui que les cas ci-dessus gardent
   * entier sous la barre des étapes. Sans lui, ils ne prouveraient rien de la place réservée.
   */
  test("la tête est celle des démonstrations : au repos dans sa boîte, « a fini » en déborde", async () => {
    for (const [state, done] of [
      ["idle", false],
      ["done", true],
    ] as const) {
      const page = await open(state, 1000, 800, false);
      try {
        const measured = await measure(page);
        expect(measured.seed).toBe("tete-06");
        expect(measured.state).toBe(state);
        expect(measured.done).toBe(done);
        expect(inside(measured.painted, measured.frame)).toEqual(
          done ? { ...whole, right: false, bottom: false } : whole,
        );
      } finally {
        await page.close();
      }
    }
  });
});
