// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Réglages → Cet ordinateur n'a d'effet que dans l'application de bureau, qu'Escouade ne livre pas.
 * Le menu ne la propose déjà pas ; une adresse tapée ou un ancien lien ramène aux réglages au lieu
 * d'afficher une page vide. Dans l'application de bureau, la page s'ouvre comme avant.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isRedirect } from "@tanstack/react-router";
import { Route as ThisComputerRoute } from "@/routes/_authed/settings/this-computer";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

function beforeLoad(): unknown {
  const hook = ThisComputerRoute.options.beforeLoad as unknown as
    | (() => unknown)
    | undefined;
  expect(hook).toBeDefined();
  try {
    hook?.();
    return undefined;
  } catch (thrown) {
    return thrown;
  }
}

test("outside the desktop app, the page sends the person back to Settings", () => {
  const thrown = beforeLoad();
  expect(isRedirect(thrown)).toBe(true);
  const options = (thrown as { options: { to?: string; replace?: boolean } })
    .options;
  expect(options.to).toBe("/settings");
  expect(options.replace).toBe(true);
});

test("inside the desktop app, the page opens as before", () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async () => null,
    transformCallback: () => 1,
  };
  expect(beforeLoad()).toBeUndefined();
});
