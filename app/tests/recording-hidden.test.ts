// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { isRedirect } from "@tanstack/react-router";
import {
  SETTINGS_SIDEBAR_ITEMS,
  settingsSidebarItems,
} from "@/components/settings/settings-sidebar";
import { recordingHasDestination } from "@/lib/recorder/destination";
import { Route as BrowserRoute } from "@/routes/_authed/_app/browser";
import { Route as SettingsBrowsersRoute } from "@/routes/_authed/settings/browsers";

/**
 * Escouade : un enregistrement n'a plus de destination depuis le retrait de Learning (#9), donc
 * l'app n'offre aucune entrée qui mène à un enregistrement (`lib/recorder/destination.ts`).
 *
 * Ce fichier couvre Paramètres > Navigateurs et les deux adresses directes. La barre latérale
 * (`narrow-sidebar-sheet.test.tsx`) et l'écran d'un collègue IA (`bot-browser.test.tsx`) ont leur
 * propre cas.
 */

test("un enregistrement n'a pas de destination", () => {
  expect(recordingHasDestination()).toBe(false);
});

test("les paramètres n'offrent pas Navigateurs, en équipe ni en édition personnelle", () => {
  // L'entrée existe toujours dans le code, pour le jour où un enregistrement aura une destination.
  expect(
    SETTINGS_SIDEBAR_ITEMS.some(
      (item) => item.linkOptions.to === "/settings/browsers",
    ),
  ).toBe(true);
  for (const edition of ["team", "personal"] as const) {
    const items = settingsSidebarItems(edition);
    expect(
      items.some((item) => item.linkOptions.to === "/settings/browsers"),
    ).toBe(false);
    expect(items.map((item) => item.title)).not.toContain("Browsers");
    // Le reste du menu est là.
    expect(items.map((item) => item.title)).toContain("Approvals");
  }
});

/** Ce que fait l'entrée d'une route quand on y arrive : `undefined` si elle laisse passer. */
async function arrive(route: {
  options: { beforeLoad?: unknown };
}): Promise<unknown> {
  const beforeLoad = route.options.beforeLoad as (context: unknown) => unknown;
  try {
    await beforeLoad({ context: { queryClient: undefined } });
    return undefined;
  } catch (thrown) {
    return thrown;
  }
}

test("une adresse gardée vers « Former un collègue IA » renvoie à l'accueil", async () => {
  const thrown = await arrive(BrowserRoute);
  expect(isRedirect(thrown)).toBe(true);
  expect((thrown as { options: { to: string } }).options.to).toBe("/");
});

test("une adresse gardée vers Paramètres > Navigateurs renvoie aux paramètres", async () => {
  const thrown = await arrive(SettingsBrowsersRoute);
  expect(isRedirect(thrown)).toBe(true);
  expect((thrown as { options: { to: string } }).options.to).toBe("/settings");
});
