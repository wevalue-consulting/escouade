import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { DEFAULT_USER_PREFERENCES } from "@openbot/shared/user-preferences";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Browser, Page } from "playwright-core";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { ApprovalBubble } from "@/components/approvals/approval-bubble";
import { DecisionCard } from "@/components/decisions/decision-card";
import { approvalCardStep } from "@/components/onboarding/approval-card-step";
import { useColleaguesStep } from "@/components/onboarding/colleagues-step";
import { useNameStep } from "@/components/onboarding/name-step";
import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import { welcomeStep } from "@/components/onboarding/welcome-step";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { type Accueil, accueilQueryOptions } from "@/lib/accueil/queries";
import { authKeys } from "@/lib/auth/queries";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { OnboardingFrame } from "../src/components/onboarding/onboarding-frame";

/**
 * Onboarding's Back stays clear of the window's buttons in OpenBot Desktop on macOS.
 *
 * The Mac window's close, minimise and zoom buttons sit over the page's top-left corner, 20pt in
 * and level with the sidebar header's first row (`TRAFFIC_LIGHTS` in the desktop's main.rs). The
 * desktop's window is 1000px wide, so onboarding draws its one column, whose round Back sits at the
 * top left, under those buttons. The desktop marks the page with `data-desktop-titlebar="overlay"`
 * on macOS only, and the header then starts below them.
 * Windows has its own title bar above the page and no such mark, so it gets no inset.
 *
 * Rendered in a real Chromium, because what matters is where Back lands once the browser has laid
 * the page out. The markup is the real frame's, and the stylesheet is Tailwind's build of exactly
 * the classes it wears, over the app's own theme.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/onboarding-window-buttons.test.tsx
 *
 * Escouade (#84, spec 03) : le même Chromium passe aussi `axe-core` (par `@axe-core/playwright`,
 * script pris dans `node_modules`) sur Bienvenue, le nom, Vos collègues IA, la conversation de départ
 * et la bulle de la première carte, plus bas ; et la carte d'exemple de « Découvrir » (#85).
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

/** Where macOS draws the window's buttons over the page, as measured in OpenBot Desktop on macOS 26. */
const WINDOW_BUTTONS = { left: 19, top: 21, right: 81, bottom: 37 };

const frame = renderToStaticMarkup(
  <OnboardingFrame
    demo={<p>The step's picture.</p>}
    index={1}
    intro={<h1>Connect your apps</h1>}
    onBack={() => {}}
    onPick={() => {}}
    primary={{ label: "Continue", onClick: () => {} }}
    reached={1}
    titles={["Welcome", "Connect your apps", "What should we call you?"]}
  />,
);

/*
 * Escouade (#84) : les écrans que la vérification d'accessibilité passe, dessinés par les vrais
 * composants, avec ce que le serveur aurait répondu déjà dans le cache.
 */
const USER = "u-1";
const ACCUEIL: Accueil = {
  collegues: [
    {
      id: "chef-equipe",
      name: "Chef d'équipe",
      roleDescription:
        "Répartit une demande entre les collègues de son équipe.",
      avatarSeed: "tete-19",
      teamLead: true,
    },
    {
      id: "courrier",
      name: "Courrier",
      roleDescription: "Prépare les réponses aux courriers.",
      avatarSeed: "tete-01",
      teamLead: false,
    },
  ],
  cible: "chef-equipe",
  propositions: [
    {
      agentId: "chef-equipe",
      title: "Découvrir l'équipe",
      message: "Présentez-moi l'équipe.",
    },
    {
      agentId: "courrier",
      title: "Retrouver un dossier dans Docs",
      message: "Cherchez un dossier.",
    },
  ],
  retenues: [],
  generales: false,
  depart: ["chef-equipe", "courrier"],
};

function seeded(): QueryClient {
  const client = new QueryClient();
  client.setQueryData(authKeys.currentUser(), {
    id: USER,
    email: "maya@example.com",
    name: "Maya",
    needsName: true,
    role: "user",
    onboarding: { completedAt: null, step: 1 },
  });
  client.setQueryData(userPreferencesQueryOptions(USER).queryKey, {
    ...DEFAULT_USER_PREFERENCES,
  });
  client.setQueryData(accueilQueryOptions().queryKey, ACCUEIL);
  return client;
}

function Steps({ stepId }: { stepId: string }) {
  const name = useNameStep({ onSaved: async () => {} });
  const colleagues = useColleaguesStep({
    finish: () => {},
    finished: false,
    pending: false,
  });
  return (
    <OnboardingWizard
      initialStepId={stepId}
      steps={[welcomeStep(true), name, colleagues]}
    />
  );
}

const drawn = (node: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={seeded()}>{node}</QueryClientProvider>,
  );

const CHOICES = [
  {
    value: "allow_once",
    label: "Autoriser une fois",
    description:
      "Le collègue IA le fait cette fois. La question vous sera reposée la prochaine fois.",
  },
  {
    value: "deny",
    label: "Refuser",
    description:
      "Le collègue IA ne le fait pas, et apprend que vous avez refusé.",
  },
];

/** Drawn only when the browser checks run: the welcome step's reel is not for a run without them. */
const screens: Record<string, string> = asked ? drawScreens() : {};

function drawScreens(): Record<string, string> {
  return {
    Bienvenue: drawn(<Steps stepId="welcome" />),
    Nom: drawn(<Steps stepId="name" />),
    "Vos collègues IA": drawn(<Steps stepId="colleagues" />),
    "la conversation de départ": drawn(
      <main>
        <h1>Nouvelle conversation</h1>
        <StarterSuggestions agentId="chef-equipe" onSelect={() => {}} />
      </main>,
    ),
    // Escouade (#85) : la dernière étape de « Découvrir », la bulle sur sa carte d'exemple.
    "Découvrir, la carte d'exemple": drawn(
      <OnboardingWizard
        initialStepId="approval-card"
        steps={[welcomeStep(true), approvalCardStep({ leave: () => {} })]}
      />,
    ),
    "la bulle de la première carte": drawn(
      <main>
        <h1>Conversation</h1>
        <ApprovalBubble
          denyLabel="Refuser"
          id="bulle"
          onClose={() => {}}
          options={CHOICES}
        />
        <DecisionCard
          describedBy="bulle"
          onSubmit={() => {}}
          options={CHOICES}
          title="Envoyer un courriel à la préfecture"
        />
      </main>,
    ),
  };
}

/** Tailwind's build of the classes the frame wears, over the app's theme, as the app's build does. */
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
  const classes = [frame, ...Object.values(screens)].flatMap((markup) =>
    [...markup.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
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

/** The frame in a window of this width, marked as the macOS desktop marks it, or not. */
async function open(width: number, macDesktop: boolean): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  await page.setContent(
    `<!doctype html><html${macDesktop ? ' data-desktop-titlebar="overlay"' : ""}><head><style>${css}</style></head><body>${frame}</body></html>`,
  );
  return page;
}

async function place(page: Page) {
  const back = await page
    .locator('[data-onboarding-back="phone"]')
    .boundingBox();
  const inset = await page.$eval(
    "[data-onboarding-frame] > header",
    (header) => getComputedStyle(header).paddingTop,
  );
  return { back, inset };
}

const overlaps = (
  box: { x: number; y: number; width: number; height: number },
  area: typeof WINDOW_BUTTONS,
) =>
  box.x < area.right &&
  box.x + box.width > area.left &&
  box.y < area.bottom &&
  box.y + box.height > area.top;

describe.skipIf(!asked)("onboarding's Back and the window's buttons", () => {
  test("in the macOS desktop, the header starts below the window's buttons and Back is clear of them", async () => {
    const page = await open(1000, true);
    try {
      const { back, inset } = await place(page);
      expect(inset).toBe("48px");
      expect(back).not.toBeNull();
      expect(back?.y).toBeGreaterThanOrEqual(WINDOW_BUTTONS.bottom);
      expect(overlaps(back as NonNullable<typeof back>, WINDOW_BUTTONS)).toBe(
        false,
      );
    } finally {
      await page.close();
    }
  });

  test("without the mark, on Windows or in a browser, there is no inset", async () => {
    const page = await open(1000, false);
    try {
      const { back, inset } = await place(page);
      expect(inset).toBe("0px");
      // Centred in the 68px row at the very top, where it has always been.
      expect(back?.y).toBe(12);
    } finally {
      await page.close();
    }
  });

  test("two columns start below the window's buttons too", async () => {
    const page = await open(1280, true);
    try {
      const { inset } = await place(page);
      expect(inset).toBe("48px");
    } finally {
      await page.close();
    }
  });
});

/*
 * Escouade (#84, spec 03, « Terminé quand ») : `@axe-core/playwright` ne trouve aucune violation
 * d'impact « serious » ou « critical » des règles WCAG 2.1 A et AA sur chaque étape de l'accueil, la
 * conversation de départ et la bulle. Elle ne remplace pas un audit RGAA.
 */
describe.skipIf(!asked)("accessibility of the first sign-in (axe)", () => {
  for (const [name, markup] of Object.entries(screens)) {
    test(`${name}: no serious or critical WCAG 2.1 A/AA violation`, async () => {
      /*
       * Un contexte à soi, et non `browser.newPage()` : AxeBuilder rassemble ses résultats dans une
       * seconde page qu'il ouvre dans le contexte de la page analysée (`finishRun`). Le contexte
       * que `browser.newPage()` crée pour sa seule page refuse d'en ouvrir une autre (« Please use
       * browser.newContext() »). Fermer le contexte ferme aussi ses pages.
       */
      const context = await browser.newContext({
        viewport: { width: 1000, height: 800 },
      });
      try {
        const page = await context.newPage();
        await page.setContent(
          `<!doctype html><html lang="fr"><head><title>Escouade</title><style>${css}</style></head><body>${markup}</body></html>`,
        );
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();
        const grave = results.violations
          .filter(
            (violation) =>
              violation.impact === "serious" || violation.impact === "critical",
          )
          .map(
            (violation) =>
              `${violation.id}: ${violation.nodes
                .map((node) => node.target.join(" "))
                .join(", ")}`,
          );
        expect(grave).toEqual([]);
        // Something was checked: the screen is on the page.
        expect(results.passes.length).toBeGreaterThan(0);
      } finally {
        await context.close();
      }
    });
  }
});
