// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { createTabBar, type TabbedBrowser } from "../src/browser-tabs";

/**
 * La barre attend la fin d'un changement de document au lieu d'échouer (#260).
 *
 * Playwright tient une navigation pour faite dès que le moteur de rendu le dit, et il le dit
 * (`Page.frameNavigated`) avant d'en avertir le navigateur. Jusque-là, Chromium refuse Back,
 * Forward et Reload sur l'onglet avec « Not attached to an active page », sans rien faire. Sur la
 * CI, Forward, demandé juste après le Back de la barre, a reçu ce refus, et la personne aurait lu
 * que la page « did not load ». Ici, une page factice refuse de la même façon, avec le message
 * exact de la CI (run 47560889967), puis accepte.
 */
const COMMITTING = (method: string, history = true) =>
  new Error(
    `${method}: Protocol error (${history ? "Page.getNavigationHistory" : "Page.reload"}): Not attached to an active page\nCall log:\n  - waiting for navigation until "commit"\n`,
  );

type Action = "goBack" | "goForward" | "reload";

/** Une page dont chaque action échoue d'abord avec les erreurs données, dans l'ordre, puis réussit. */
function fakePage(failures: Partial<Record<Action, Error[]>>) {
  const calls: Action[] = [];
  const act = (action: Action) => async () => {
    calls.push(action);
    const next = failures[action]?.shift();
    if (next) throw next;
    return null;
  };
  const page = {
    url: () => "http://127.0.0.1:1/page/three",
    on: () => page,
    isClosed: () => false,
    goBack: act("goBack"),
    goForward: act("goForward"),
    reload: act("reload"),
  };
  return { page: page as unknown as Page, calls };
}

function browserOf(page: Page): TabbedBrowser {
  return {
    context: {} as TabbedBrowser["context"],
    session: {} as TabbedBrowser["session"],
    window: "screen",
    active: () => page,
    activate: () => undefined,
    pages: () => [page],
  };
}

describe("la barre pendant qu'un onglet change de document", () => {
  test("Forward refusé parce que l'onglet change encore de document est demandé de nouveau, et aboutit", async () => {
    const { page, calls } = fakePage({
      goForward: [COMMITTING("goForward"), COMMITTING("goForward")],
    });
    const bar = createTabBar({ navigationTimeoutMs: 15_000 });
    expect(await bar.navigate(browserOf(page), { action: "forward" })).toEqual({
      ok: true,
    });
    expect(calls).toEqual(["goForward", "goForward", "goForward"]);
  });

  test("Back et Reload de même", async () => {
    const { page, calls } = fakePage({
      goBack: [COMMITTING("goBack")],
      reload: [COMMITTING("reload", false)],
    });
    const bar = createTabBar({ navigationTimeoutMs: 15_000 });
    const browser = browserOf(page);
    expect(await bar.navigate(browser, { action: "back" })).toEqual({
      ok: true,
    });
    expect(await bar.navigate(browser, { action: "reload" })).toEqual({
      ok: true,
    });
    expect(calls).toEqual(["goBack", "goBack", "reload", "reload"]);
  });

  test("tout autre échec est celui de la navigation : une seule demande, et la page dite non chargée", async () => {
    const { page, calls } = fakePage({
      goForward: [new Error("goForward: Timeout 15000ms exceeded.")],
    });
    const bar = createTabBar({ navigationTimeoutMs: 15_000 });
    const outcome = await bar.navigate(browserOf(page), {
      action: "forward",
    });
    expect(outcome).toMatchObject({ ok: false, status: 502 });
    expect(calls).toEqual(["goForward"]);
  });

  test("un onglet qui ne finit pas de changer de document est dit non chargé, dans le délai de la navigation", async () => {
    const refusals = Array.from({ length: 1_000 }, () =>
      COMMITTING("goForward"),
    );
    const { page, calls } = fakePage({ goForward: refusals });
    const bar = createTabBar({ navigationTimeoutMs: 200 });
    const started = Date.now();
    const outcome = await bar.navigate(browserOf(page), {
      action: "forward",
    });
    expect(outcome).toMatchObject({ ok: false, status: 502 });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls.length).toBeGreaterThan(1);
  });
});
