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

/**
 * Escouade (#1234) : après un échec, puis un rechargement en échec, Playwright dit l'onglet sur la page
 * d'erreur de Chromium avant que sa cible DevTools ait retrouvé une adresse. La barre montrait alors
 * `chrome-error://chromewebdata/` au lieu de l'adresse demandée. Ici, la cible est vide comme mesuré.
 */
describe("l'adresse d'un onglet dont la page n'a pas chargé", () => {
  const FAILED = "http://127.0.0.1:9/dossier";

  /** Un onglet sur la page d'erreur, dont la cible rend ces adresses dans l'ordre (la dernière se répète). */
  function failedTab(targets: string[]) {
    let asked = 0;
    const page = {
      url: () => "chrome-error://chromewebdata/",
      on: () => page,
      isClosed: () => false,
      reload: async () => {
        throw new Error("page.reload: Timeout 15000ms exceeded.");
      },
    } as unknown as Page;
    const target = () => ({
      targetId: "T1",
      title: "127.0.0.1",
      url: targets[Math.min(asked++, targets.length - 1)],
    });
    const browser = {
      ...browserOf(page),
      context: {
        newCDPSession: async () => ({
          send: async () => ({ targetInfo: { targetId: "T1" } }),
          detach: async () => undefined,
        }),
      },
      session: { send: async () => ({ targetInfos: [target()] }) },
    } as unknown as TabbedBrowser;
    return { browser, reads: () => asked };
  }

  test("est l'adresse demandée, même quand la cible n'en a pas encore", async () => {
    const { browser, reads } = failedTab(["", "", FAILED]);
    const bar = createTabBar({ navigationTimeoutMs: 15_000 });
    expect(await bar.tabsOf(browser)).toEqual([
      { id: "T1", url: FAILED, title: "127.0.0.1", active: true },
    ]);
    expect(reads()).toBe(3);
  });

  test("est celle que nomme la phrase d'un rechargement en échec", async () => {
    const { browser } = failedTab(["", FAILED]);
    const bar = createTabBar({ navigationTimeoutMs: 15_000 });
    const outcome = await bar.navigate(browser, { action: "reload" });
    expect(outcome).toMatchObject({ ok: false, status: 502 });
    expect(JSON.stringify(outcome)).toContain("127.0.0.1:9");
    expect(JSON.stringify(outcome)).not.toContain("chrome-error");
  });

  test("ne se relit pas quand la cible l'a déjà", async () => {
    const { browser, reads } = failedTab([FAILED]);
    await createTabBar({ navigationTimeoutMs: 15_000 }).tabsOf(browser);
    expect(reads()).toBe(1);
  });

  test("ne retient pas la barre si la cible reste vide", async () => {
    const { browser } = failedTab([""]);
    const started = Date.now();
    const tabs = await createTabBar({ navigationTimeoutMs: 15_000 }).tabsOf(
      browser,
    );
    expect(tabs).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});
