// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/*
 * Escouade (#84, spec 03 §6) : l'entrée « Escouade pour les organisations » (« OpenBot for
 * Business ») et ses liens vers l'édition commerciale de l'amont sont retirés : le dialogue de
 * l'édition personnelle, le lien de la page d'accueil, celui de la création d'un collègue IA et de
 * son profil. Le menu est vérifié dans `app-navigation.test.tsx`. Le bandeau d'hébergement
 * (`self-host-banner.tsx`), dernier à nommer la page commerciale, et `openbot-for-business.ts` sont
 * retirés à leur tour (#106).
 */

const SRC = join(import.meta.dir, "..", "src");

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory()
      ? files(path)
      : /\.(ts|tsx)$/.test(name)
        ? [path]
        : [];
  });
}

test("the commercial dialog and the home page's link are gone", () => {
  for (const removed of [
    "components/edition/team-features-dialog.tsx",
    "components/edition/business-link.tsx",
    "components/edition/business-orb.tsx",
    "components/layout/self-host-banner.tsx",
    "lib/openbot-for-business.ts",
  ])
    expect(existsSync(join(SRC, removed))).toBe(false);
});

test("nothing names the commercial page any more", () => {
  const linking = files(SRC)
    .filter((path) => {
      const source = readFileSync(path, "utf8");
      return (
        source.includes("BUSINESS_URL") || source.includes("open.bot/business")
      );
    })
    .map((path) => relative(SRC, path).replaceAll("\\", "/"))
    .sort();
  expect(linking).toEqual([]);
});

test("no screen shows « Escouade pour les organisations »", () => {
  const showing = files(SRC).filter((path) =>
    // Hors commentaires : seul un texte affiché compte.
    readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .some((line) => line.includes("Escouade pour les organisations")),
  );
  expect(showing).toEqual([]);
});
