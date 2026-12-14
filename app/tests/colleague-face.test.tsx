// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  COLLEAGUE_FACES,
  ColleagueFace,
  type ColleagueState,
  ColleagueStateMarker,
  colleagueLabel,
  colleagueLook,
  colleagueStatus,
  faceSeed,
} from "@/components/agents/colleague-face";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ConversationAvatar } from "@/components/channels/conversation-avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { approvalInboxOptions } from "@/lib/approvals";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * La tête d'un collègue IA (maquettes d'Escouade) : annoncée par son nom, toujours la même pour une
 * même graine, et animée selon son état.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
// La langue des tests hérités (`preload.ts`), rétablie après ceux qui passent en français.
afterEach(() => setLocale("en"));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("la tête est annoncée par le nom du collègue IA, une seule fois", () => {
  const view = render(<ColleagueFace name="Courrier" seed="courrier" />);
  const face = view.getByRole("img");
  expect(face.getAttribute("aria-label")).toBe("Courrier");
  expect(face.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
});

test("une même graine donne toujours la même tête, et les graines se répartissent", () => {
  expect(colleagueLook("knowledge")).toEqual(colleagueLook("knowledge"));
  const looks = new Set(
    [
      "courrier",
      "subventions",
      "veille",
      "accueil",
      "knowledge",
      "general-assistant",
    ].map((seed) => JSON.stringify(colleagueLook(seed))),
  );
  expect(looks.size).toBeGreaterThan(3);
});

test.each([
  ["idle", ".cf-eyes", "[data-marker]"],
  ["working", "[data-marker='working']", null],
  ["thinking", "[data-marker='working']", null],
  ["waiting", ".badge", null],
  ["done", "[data-marker='done']", null],
] as const)(
  "état %s : la tête porte son état et ses signes",
  (state, shown, hidden) => {
    const view = render(
      <ColleagueFace name="Veille" seed="veille" state={state} />,
    );
    const svg = view.container.querySelector("svg.colleague-face");
    expect(svg?.classList.contains(state)).toBe(true);
    expect(view.getByRole("img").dataset.colleagueState).toBe(state);
    if (shown) expect(view.container.querySelector(shown)).not.toBeNull();
    if (hidden) expect(view.container.querySelector(hidden)).toBeNull();
  },
);

/*
 * Escouade (#539, « Regard ») : une pastille à deux yeux, sans bouche ni accessoire. Où regardent les
 * yeux selon l'état est une pose du CSS (`theme.css`), lue dans `colleague-face-regard.test.ts`.
 */
test("deux yeux, des yeux qui sourient, et rien d'autre sur la tête", () => {
  const view = render(<ColleagueFace name="C" seed="tete-01" />);
  const svg = view.container.querySelector("svg.colleague-face");
  expect(svg?.querySelectorAll(".cf-eyes .cf-eye")).toHaveLength(2);
  expect(svg?.querySelectorAll(".cf-smile path")).toHaveLength(2);
  expect(svg?.querySelectorAll(".cf-body")).toHaveLength(1);
  // Ni pupilles, ni bouche, ni bulles, ni accessoire : la tête d'avant « Regard ».
  expect(svg?.querySelector("ellipse, .pupils, .think")).toBeNull();
});

test("la teinte du corps passe par les jetons de la tête, pas par une couleur écrite", () => {
  for (const [index, look] of COLLEAGUE_FACES.entries()) {
    const view = render(<ColleagueFace name="C" seed={faceSeed(index)} />);
    const svg = view.container.querySelector("svg.colleague-face");
    const stops = [...(svg?.querySelectorAll("stop") ?? [])].map(
      (stop) => (stop as SVGStopElement).style.stopColor,
    );
    expect(stops.at(-1)).toBe(`var(--colleague-${look.hue})`);
    expect(stops[0]).toContain(`var(--colleague-${look.hue}-accent)`);
    const gradient = svg?.querySelector("linearGradient")?.id;
    expect(svg?.querySelector(".cf-body")?.getAttribute("fill")).toBe(
      `url(#${gradient})`,
    );
    view.unmount();
  }
});

test("deux têtes sur la même page ont chacune leur dégradé", () => {
  const view = render(
    <>
      <ColleagueFace name="A" seed="tete-01" />
      <ColleagueFace name="B" seed="tete-02" />
    </>,
  );
  const ids = [...view.container.querySelectorAll("linearGradient")].map(
    (gradient) => gradient.id,
  );
  expect(new Set(ids).size).toBe(2);
});

/** Les lectures déjà faites, pour que rien ne parte au serveur. */
function withData(children: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    { id: "courrier", name: "Courrier", avatarSeed: "courrier" },
  ] as never);
  queryClient.setQueryData(approvalInboxOptions().queryKey, {
    requests: [],
  } as never);
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

/** La tête dessinée bouge-t-elle sans fin, comme le décide `theme.css` (`[data-colleague-live]`) ? */
function live(container: HTMLElement) {
  const face = container.querySelector("svg.colleague-face");
  if (!face) throw new Error("pas de tête");
  return face.closest("[data-colleague-live]") !== null;
}

test("seule la tête de l'en-tête de la conversation ouverte bouge sans fin ; celle de la barre latérale, à 32 pixels, non", () => {
  // La barre latérale dessine `ChannelAvatar` à 32 pixels (`channel-item-content.tsx`).
  const sidebar = render(
    withData(
      <ChannelAvatar participantIds={["courrier"]} size={32} state="working" />,
    ),
  );
  expect(
    sidebar.container
      .querySelector("svg.colleague-face")
      ?.classList.contains("working"),
  ).toBe(true);
  expect(live(sidebar.container)).toBe(false);
  sidebar.unmount();
  // Ni une tête seule, à aucune taille.
  for (const size of [20, 28, 48]) {
    const view = render(
      <ColleagueFace name="C" seed="c" size={size} state="working" />,
    );
    expect(live(view.container)).toBe(false);
    view.unmount();
  }
  // L'en-tête de la conversation (`channel/$channelId.tsx`).
  const header = render(
    withData(
      <ConversationAvatar
        agentIds={["courrier"]}
        channelId="c1"
        size={22}
        turn={{ channelId: "c1", working: true, thinking: false }}
      />,
    ),
  );
  expect(
    header.container
      .querySelector("svg.colleague-face")
      ?.classList.contains("working"),
  ).toBe(true);
  expect(live(header.container)).toBe(true);
});

/**
 * Le clin d'œil au changement d'état passe par l'API Web Animations, que happy-dom n'a pas : on
 * pose un espion à sa place, et une préférence de mouvement choisie.
 */
function blinks(motion: "no-preference" | "reduce") {
  const animate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
  const matchMedia = window.matchMedia;
  const calls: Element[] = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value(this: Element) {
      calls.push(this);
      return {} as Animation;
    },
  });
  window.matchMedia = ((query: string) => ({
    matches: query === `(prefers-reduced-motion: ${motion})`,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  try {
    const view = render(<ColleagueFace name="C" seed="c" state="idle" />);
    const mounted = calls.length;
    view.rerender(<ColleagueFace name="C" seed="c" state="working" />);
    const changed = calls.length - mounted;
    const eyes = calls.every((call) => call.classList.contains("cf-eye"));
    view.rerender(<ColleagueFace name="C" seed="c" state="working" />);
    const same = calls.length - mounted - changed;
    view.unmount();
    return { mounted, changed, eyes, same };
  } finally {
    window.matchMedia = matchMedia;
    if (animate) Object.defineProperty(Element.prototype, "animate", animate);
    else delete (Element.prototype as { animate?: unknown }).animate;
  }
}

test("la tête cligne des deux yeux quand son état change, pas au montage ni sans changement", () => {
  expect(blinks("no-preference")).toEqual({
    mounted: 0,
    changed: 2,
    eyes: true,
    same: 0,
  });
});

test("sous « mouvement réduit », la tête ne cligne pas quand son état change", () => {
  expect(blinks("reduce")).toEqual({
    mounted: 0,
    changed: 0,
    eyes: true,
    same: 0,
  });
});

test("BotOrb, utilisé par les écrans hérités, dessine la tête", () => {
  const view = render(
    <BotOrb name="Knowledge" seed="knowledge" size={24} state="working" />,
  );
  expect(view.getByRole("img").dataset.colleagueState).toBe("working");
  expect(view.container.querySelector("svg.colleague-face")).not.toBeNull();
});

/*
 * Escouade (#86, spec 07) : le marqueur d'état et le texte alternatif. La pastille du béret est
 * partie avec le marqueur de chef d'équipe (spec 16).
 */

const EVERY_FACE = COLLEAGUE_FACES.map((_, index) => faceSeed(index));

test("les 24 têtes : chacune garde sa teinte d'avant « Regard », et aucune ne ressemble à une autre", () => {
  expect(COLLEAGUE_FACES).toHaveLength(24);
  // La teinte suit le numéro, comme les encres d'avant : tete-01, tete-09 et tete-17 sont violettes.
  for (const [index, look] of COLLEAGUE_FACES.entries()) {
    expect(look.hue).toBe((index % 8) + 1);
  }
  const couples = COLLEAGUE_FACES.map((look) => `${look.hue}-${look.shape}`);
  expect(new Set(couples).size).toBe(24);
  // Sur une ligne de huit, deux teintes voisines n'ont jamais la même silhouette.
  const neighbours = [
    [1, 5],
    [2, 7],
    [4, 6],
    [3, 8],
  ];
  for (let row = 0; row < 3; row++) {
    for (const [a, b] of neighbours) {
      expect(COLLEAGUE_FACES[row * 8 + a - 1].shape).not.toBe(
        COLLEAGUE_FACES[row * 8 + b - 1].shape,
      );
    }
  }
  // Les quatre silhouettes servent.
  expect(new Set(COLLEAGUE_FACES.map((look) => look.shape)).size).toBe(4);
});

test("aucune tête livrée ne porte de béret, à aucune taille", () => {
  for (const seed of EVERY_FACE) {
    for (const size of [20, 48]) {
      const view = render(<ColleagueFace name="C" seed={seed} size={size} />);
      expect(
        view.container.querySelector("[data-mark='team-lead']"),
      ).toBeNull();
      expect(view.container.querySelector(".beret")).toBeNull();
      expect(view.getByRole("img").dataset.teamLead).toBeUndefined();
      view.unmount();
    }
  }
});

const MARKERS = {
  working: { marker: "working", fill: "#2f6a91" },
  thinking: { marker: "working", fill: "#2f6a91" },
  waiting: { marker: "waiting", fill: "#fb5f24" },
  done: { marker: "done", fill: "#00936a" },
} as const;

test.each(Object.entries(MARKERS))(
  "état %s : un marqueur en bas à droite, d'une forme à lui",
  (state, { marker, fill }) => {
    const view = render(
      <ColleagueFace
        name="Veille"
        seed="veille"
        size={20}
        state={state as ColleagueState}
      />,
    );
    const shown = view.container.querySelectorAll("[data-marker]");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.getAttribute("data-marker")).toBe(marker);
    const disc = shown[0]?.querySelector("circle");
    expect(disc?.getAttribute("fill")).toBe(fill);
    // En bas à droite du carré de 48.
    expect(Number(disc?.getAttribute("cx"))).toBeGreaterThan(24);
    expect(Number(disc?.getAttribute("cy"))).toBeGreaterThan(24);
  },
);

test("au repos, pas de marqueur", () => {
  const view = render(<ColleagueFace name="Veille" seed="veille" />);
  expect(view.container.querySelector("[data-marker]")).toBeNull();
});

test("les trois marqueurs se distinguent par leur forme, pas seulement par leur couleur", () => {
  const shapeOf = (state: ColleagueState) => {
    const view = render(<ColleagueFace name="V" seed="veille" state={state} />);
    const marker = view.container.querySelector("[data-marker]");
    if (!marker) throw new Error(`pas de marqueur pour ${state}`);
    // La forme seule : sans couleur de fond ni de trait, ni nom de classe ou d'état.
    const shape = marker.outerHTML
      .replace(/ (fill|stroke)="#[0-9a-f]+"/g, "")
      .replace(/ (class|data-marker)="[^"]*"/g, "");
    view.unmount();
    return shape;
  };
  const shapes = new Set([
    shapeOf("working"),
    shapeOf("waiting"),
    shapeOf("done"),
  ]);
  expect(shapes.size).toBe(3);
  // Au travail : trois points.
  const view = render(<ColleagueFace name="V" seed="veille" state="working" />);
  expect(view.container.querySelectorAll("[data-marker] .dot")).toHaveLength(3);
});

test("sous 28 pixels, le marqueur grossit d'un tiers autour de son centre ; à 32 pixels, non", () => {
  const scaleAt = (size: number) => {
    const view = render(
      <ColleagueFace name="V" seed="veille" size={size} state="waiting" />,
    );
    const marker = view.container.querySelector("[data-marker]");
    const transform = marker?.parentElement?.getAttribute("transform") ?? null;
    view.unmount();
    return transform;
  };
  // À 20 pixels, la plus petite tête de la conversation : grossi autour de (41, 41).
  expect(scaleAt(20)).toBe("translate(41 41) scale(1.35) translate(-41 -41)");
  expect(scaleAt(27)).toBe("translate(41 41) scale(1.35) translate(-41 -41)");
  // À 32 pixels, à l'échelle de la tête : rien autour du marqueur.
  expect(scaleAt(28)).toBeNull();
  expect(scaleAt(32)).toBeNull();
});

test("le marqueur « attend une validation » est orange #fb5f24, marqué d'un « ! » qui bat", () => {
  const view = render(<ColleagueFace name="V" seed="veille" state="waiting" />);
  const badge = view.container.querySelector(".badge[data-marker='waiting']");
  expect(badge?.querySelector("circle")?.getAttribute("fill")).toBe("#fb5f24");
  expect(badge?.querySelector("path")?.getAttribute("d")).toContain("v4.2");
});

test("le texte alternatif dit le nom et l'état", () => {
  setLocale("fr");
  const label = (name: string, state: ColleagueState): string | null => {
    const view = render(<ColleagueFace name={name} seed="c" state={state} />);
    const said = view.getByRole("img").getAttribute("aria-label");
    view.unmount();
    return said;
  };
  expect(label("Subventions", "working")).toBe("Subventions, au travail");
  expect(label("Subventions", "thinking")).toBe("Subventions, au travail");
  expect(label("Courrier", "waiting")).toBe(
    "Courrier, attend votre validation",
  );
  expect(label("Veille", "done")).toBe("Veille, a fini");
  expect(label("Courrier", "idle")).toBe("Courrier");
  expect(label("Chef d'équipe", "waiting")).toBe(
    "Chef d'équipe, attend votre validation",
  );
});

test("en anglais aussi, le texte alternatif dit l'état", () => {
  expect(colleagueLabel("Mail", { state: "waiting" })).toBe(
    "Mail, waiting for your approval",
  );
  expect(colleagueStatus({ state: "working" })).toBe("Working…");
  expect(colleagueStatus({ state: "done" })).toBe("Done");
  expect(colleagueStatus({})).toBeNull();
});

test("BotOrb passe l'état à la tête, sans béret", () => {
  const view = render(
    <BotOrb name="Chef" seed="chef" size={24} state="waiting" />,
  );
  expect(view.getByRole("img").getAttribute("aria-label")).toBe(
    "Chef, waiting for your approval",
  );
  expect(view.container.querySelector("[data-mark='team-lead']")).toBeNull();
  expect(
    view.container.querySelector("[data-marker='waiting']"),
  ).not.toBeNull();
});

test("le marqueur seul, pour un groupe : rien au repos, la forme de l'état sinon", () => {
  const idle = render(<ColleagueStateMarker size={12} state="idle" />);
  expect(idle.container.innerHTML).toBe("");
  idle.unmount();
  const done = render(<ColleagueStateMarker size={12} state="done" />);
  expect(done.container.querySelector("[data-marker='done']")).not.toBeNull();
});

/*
 * Escouade (#851) : la tête de Dr Éclosion, sous la graine `savant-fou`, porte une mèche ébouriffée
 * et des lunettes rondes de labo. Une exception à « Regard », pour lui seul : ses yeux, ses états,
 * ses marqueurs et son texte alternatif sont ceux de toutes les têtes.
 */

const SAVANT = "savant-fou";

test("seule la tête de Dr Éclosion porte une mèche et des lunettes", () => {
  const savant = render(<ColleagueFace name="Dr Éclosion" seed={SAVANT} />);
  const svg = savant.container.querySelector("svg.colleague-face");
  expect(svg?.querySelectorAll("[data-accessory='hair']")).toHaveLength(1);
  expect(svg?.querySelectorAll("[data-accessory='glasses']")).toHaveLength(1);
  // Deux verres, un autour de chaque œil.
  expect(svg?.querySelectorAll(".cf-glasses circle")).toHaveLength(2);
  savant.unmount();
  expect(colleagueLook(SAVANT)).toMatchObject({ savant: true });

  // Ni les 24 têtes à choisir, ni une tête tirée d'une graine, même voisine.
  for (const seed of [
    ...EVERY_FACE,
    "general-assistant",
    "dr-eclosion",
    "savant",
    "Savant-Fou",
    "savant-fou-2",
    "tete-25",
  ]) {
    expect(colleagueLook(seed).savant).toBeUndefined();
    const view = render(<ColleagueFace name="C" seed={seed} size={20} />);
    expect(view.container.querySelector("[data-accessory]")).toBeNull();
    expect(view.container.querySelector(".cf-hair, .cf-glasses")).toBeNull();
    view.unmount();
  }
  expect(COLLEAGUE_FACES.some((look) => look.savant)).toBe(false);
});

test.each([
  ["idle", null],
  ["thinking", "working"],
  ["working", "working"],
  ["waiting", "waiting"],
  ["done", "done"],
] as const)(
  "Dr Éclosion, état %s : les mêmes yeux, le même marqueur, et ses accessoires suivent son corps",
  (state, marker) => {
    const view = render(
      <ColleagueFace
        name="Dr Éclosion"
        seed={SAVANT}
        size={20}
        state={state}
      />,
    );
    const svg = view.container.querySelector("svg.colleague-face");
    expect(svg?.classList.contains(state)).toBe(true);
    expect(svg?.querySelectorAll(".cf-eyes .cf-eye")).toHaveLength(2);
    expect(svg?.querySelectorAll(".cf-smile path")).toHaveLength(2);
    // La mèche derrière le corps, les lunettes devant les yeux : tout dans la figure, qui bouge.
    const figure = svg?.querySelector(".cf-figure");
    const parts = [...(figure?.children ?? [])].map(
      (part) => part.getAttribute("class") ?? "",
    );
    expect(parts.indexOf("cf-hair")).toBe(0);
    expect(parts.indexOf("cf-hair")).toBeLessThan(parts.indexOf("cf-body"));
    expect(parts.indexOf("cf-glasses")).toBeGreaterThan(
      parts.indexOf("cf-eyes"),
    );
    // Le marqueur hors de la figure, à la même place et de la même forme que pour toute tête.
    const shown = view.container.querySelectorAll("[data-marker]");
    expect([...shown].map((part) => part.getAttribute("data-marker"))).toEqual(
      marker ? [marker] : [],
    );
    expect(figure?.querySelector("[data-marker]")).toBeNull();
  },
);

test("Dr Éclosion est annoncé comme toute tête : son nom et son état", () => {
  setLocale("fr");
  const view = render(
    <ColleagueFace name="Dr Éclosion" seed={SAVANT} state="waiting" />,
  );
  expect(view.getByRole("img").getAttribute("aria-label")).toBe(
    "Dr Éclosion, attend votre validation",
  );
  expect(view.container.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
    "true",
  );
});

test("la mèche et les lunettes passent par les jetons de sa teinte, pas par une couleur écrite", () => {
  const { hue } = colleagueLook(SAVANT);
  const view = render(<ColleagueFace name="Dr Éclosion" seed={SAVANT} />);
  const svg = view.container.querySelector("svg.colleague-face");
  const gradient = svg?.querySelector("linearGradient");
  // La mèche prend le dégradé du corps, sur la même boîte, sans couture.
  expect(svg?.querySelector(".cf-hair")?.getAttribute("fill")).toBe(
    `url(#${gradient?.id})`,
  );
  expect(gradient?.getAttribute("gradientUnits")).toBe("userSpaceOnUse");
  const stops = [...(gradient?.querySelectorAll("stop") ?? [])].map(
    (stop) => (stop as SVGStopElement).style.stopColor,
  );
  expect(stops.at(-1)).toBe(`var(--colleague-${hue})`);
  expect(stops[0]).toContain(`var(--colleague-${hue}-accent)`);
  const glasses = svg?.querySelector(".cf-glasses") as SVGGElement | null;
  expect(glasses?.style.stroke).toContain(`var(--colleague-${hue})`);
  expect(glasses?.outerHTML).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  // Les autres têtes gardent leur dégradé sur leur propre boîte.
  view.unmount();
  const other = render(<ColleagueFace name="C" seed="tete-08" />);
  expect(
    other.container
      .querySelector("linearGradient")
      ?.getAttribute("gradientUnits"),
  ).toBeNull();
});
