// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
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
  ["idle", null, null],
  ["working", null, null],
  ["thinking", ".think", null],
  ["waiting", ".badge", null],
  ["done", null, ".think"],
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

test("les yeux grands ouverts quand il attend une validation", () => {
  const eye = (state: "idle" | "waiting") => {
    const view = render(<ColleagueFace name="C" seed="c" state={state} />);
    const value = view.container.querySelector("ellipse")?.getAttribute("ry");
    view.unmount();
    return value;
  };
  expect(eye("waiting")).toBe("5");
  expect(eye("idle")).toBe("4.2");
});

test("BotOrb, utilisé par les écrans hérités, dessine la tête", () => {
  const view = render(
    <BotOrb name="Knowledge" seed="knowledge" size={24} state="working" />,
  );
  expect(view.getByRole("img").dataset.colleagueState).toBe("working");
  expect(view.container.querySelector("svg.colleague-face")).not.toBeNull();
});

/*
 * Escouade (#86, spec 07) : la pastille du béret du chef d'équipe, le marqueur d'état et le texte
 * alternatif.
 */

const EVERY_FACE = COLLEAGUE_FACES.map((_, index) => faceSeed(index));

test("aucune tête livrée ne porte plus le béret : tete-06 a l'étoile, tete-15 les joues", () => {
  const accessories = COLLEAGUE_FACES.map((look) => String(look.accessory));
  expect(accessories).not.toContain("beret");
  expect(colleagueLook("tete-06").accessory).toBe("star");
  expect(colleagueLook("tete-15").accessory).toBe("cheeks");
  // Sans le rôle, aucune tête dessinée ne montre de béret.
  for (const seed of EVERY_FACE) {
    const view = render(<ColleagueFace name="C" seed={seed} />);
    expect(view.container.querySelector("[data-mark='team-lead']")).toBeNull();
    view.unmount();
  }
});

test("le chef d'équipe porte la pastille du béret en haut à gauche, sur chaque tête livrée, à 20 pixels", () => {
  for (const seed of EVERY_FACE) {
    const view = render(
      <ColleagueFace name="Chef" seed={seed} size={20} teamLead />,
    );
    const face = view.getByRole("img");
    expect(face.dataset.teamLead).toBe("true");
    expect(face.style.width).toBe("20px");
    const beret = view.container.querySelector("[data-mark='team-lead']");
    if (!beret) throw new Error(`pas de béret sur ${seed}`);
    const crown = beret.querySelector("ellipse");
    // En haut à gauche du carré de 48 : le centre du béret est dans le quart supérieur gauche.
    expect(Number(crown?.getAttribute("cx"))).toBeLessThan(24);
    expect(Number(crown?.getAttribute("cy"))).toBeLessThan(24);
    view.unmount();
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
    // En bas à droite du carré de 48, le haut restant au béret.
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

test("le texte alternatif dit le nom, le rôle de chef d'équipe s'il l'est, et l'état", () => {
  setLocale("fr");
  const label = (
    name: string,
    teamLead: boolean,
    state: ColleagueState,
  ): string | null => {
    const view = render(
      <ColleagueFace name={name} seed="c" state={state} teamLead={teamLead} />,
    );
    const said = view.getByRole("img").getAttribute("aria-label");
    view.unmount();
    return said;
  };
  expect(label("Subventions", false, "working")).toBe(
    "Subventions, au travail",
  );
  expect(label("Subventions", false, "thinking")).toBe(
    "Subventions, au travail",
  );
  expect(label("Courrier", true, "waiting")).toBe(
    "Courrier, chef d'équipe, attend votre validation",
  );
  expect(label("Veille", false, "done")).toBe("Veille, a fini");
  expect(label("Courrier", true, "idle")).toBe("Courrier, chef d'équipe");
  expect(label("Courrier", false, "idle")).toBe("Courrier");
  // Le chef d'équipe du paquet par défaut s'appelle ainsi : le rôle n'est pas dit deux fois.
  expect(label("Chef d'équipe", true, "waiting")).toBe(
    "Chef d'équipe, attend votre validation",
  );
});

test("en anglais aussi, le texte alternatif dit le rôle et l'état", () => {
  expect(colleagueLabel("Mail", { teamLead: true, state: "waiting" })).toBe(
    "Mail, team lead, waiting for your approval",
  );
  expect(colleagueStatus({ state: "working" })).toBe("Working…");
  expect(colleagueStatus({ teamLead: true, state: "done" })).toBe(
    "Team lead, done",
  );
  expect(colleagueStatus({})).toBeNull();
});

test("BotOrb passe la pastille du béret à la tête", () => {
  const view = render(
    <BotOrb name="Chef" seed="chef" size={24} state="waiting" teamLead />,
  );
  expect(view.getByRole("img").dataset.teamLead).toBe("true");
  expect(
    view.container.querySelector("[data-mark='team-lead']"),
  ).not.toBeNull();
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
