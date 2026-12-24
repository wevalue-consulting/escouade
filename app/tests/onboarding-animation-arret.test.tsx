// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  jest,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { hasReducedMotionListener, prefersReducedMotion } from "motion/react";
import { pointerCourse } from "@/components/computer/desktop-illustration";
import { DEMO_BEAT_MS } from "@/components/onboarding/demo-stage";
import { IntroReel, SCENE_MS } from "@/components/onboarding/demos/intro-reel";
import { agentKeys } from "@/lib/agents/queries";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#2192) : l'animation de Bienvenue tourne sans fin. Un bouton l'arrête et la relance
 * (RGAA 13.8).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  setLocale("fr");
  jest.useFakeTimers();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function dessiner() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentKeys.list(false), []);
  const vue = render(
    <QueryClientProvider client={client}>
      <IntroReel computer={false} />
    </QueryClientProvider>,
  );
  const image = () => vue.container.querySelector("[data-demo]");
  return {
    vue,
    image,
    temps: () => image()?.getAttribute("data-demo-beat"),
    // La scène montrée est le point le plus large.
    scene: () =>
      Array.from(
        vue.container.querySelectorAll(
          "[data-intro-reel] > [aria-hidden] > span",
        ),
      ).findIndex((point) => point.classList.contains("w-5")),
    attendre: (ms: number) => act(() => void jest.advanceTimersByTime(ms)),
  };
}

test("sans rien toucher, l'animation avance : temps après temps, puis scène après scène", () => {
  const { temps, scene, attendre } = dessiner();
  expect([temps(), scene()]).toEqual(["0", 0]);
  attendre(DEMO_BEAT_MS);
  expect([temps(), scene()]).toEqual(["1", 0]);
  attendre(SCENE_MS - DEMO_BEAT_MS);
  expect(scene()).toBe(1);
});

test("« Arrêter l'animation » la fige, « Relancer l'animation » la reprend", () => {
  const { vue, image, temps, scene, attendre } = dessiner();
  attendre(DEMO_BEAT_MS);

  fireEvent.click(vue.getByRole("button", { name: "Arrêter l'animation" }));
  attendre(SCENE_MS * 3);
  expect([temps(), scene()]).toEqual(["1", 0]);
  // Les têtes et les points qui bougeaient par la feuille de style se figent aussi.
  expect(image()?.hasAttribute("data-playing")).toBe(false);
  // `!` compte : sans lui, l'animation déclarée dans `theme.css` continue.
  expect(image()?.className).toContain("[animation-play-state:paused]!");

  fireEvent.click(vue.getByRole("button", { name: "Relancer l'animation" }));
  expect(image()?.className).not.toContain("[animation-play-state:paused]");
  attendre(DEMO_BEAT_MS);
  expect(temps()).toBe("2");
  attendre(SCENE_MS);
  expect(scene()).toBe(1);
});

test("à l'arrêt, le pointeur de la scène de l'ordinateur se pose d'un coup, sans course qui se répète", () => {
  expect(JSON.stringify(pointerCourse(false).animate)).toContain("82%");
  expect(pointerCourse(true)).toEqual({
    animate: { left: "55%", top: "20%", scale: 1 },
    transition: { duration: 0 },
  });
});

test("quand le système demande moins de mouvement, l'animation est fixe et n'a pas de bouton", () => {
  // Ce que `motion` a lu du système, gardé pour toute la passe : posé ici, puis rendu.
  const avant = [
    hasReducedMotionListener.current,
    prefersReducedMotion.current,
  ];
  hasReducedMotionListener.current = true;
  prefersReducedMotion.current = true;
  try {
    const { vue, image, temps, scene, attendre } = dessiner();
    expect(vue.queryAllByRole("button")).toHaveLength(0);
    expect(image()?.hasAttribute("data-playing")).toBe(false);
    const pose = [temps(), scene()];
    attendre(SCENE_MS * 2);
    expect([temps(), scene()]).toEqual(pose);
  } finally {
    hasReducedMotionListener.current = avant[0] === true;
    prefersReducedMotion.current = avant[1] as boolean | null;
  }
});
