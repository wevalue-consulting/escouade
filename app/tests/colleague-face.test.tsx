// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  ColleagueFace,
  colleagueLook,
} from "@/components/agents/colleague-face";
import { settleReactWork } from "./settle-react-work";

/*
 * La tête d'un collègue IA (maquettes d'Escouade) : annoncée par son nom, toujours la même pour une
 * même graine, et animée selon son état.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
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
