// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, expect, test } from "bun:test";
import {
  DEFAULT_LOCALE,
  intlLocale,
  locale,
  plural,
  setLocale,
  t,
} from "@/lib/i18n";

afterEach(() => setLocale("en"));

test("l'interface est en français par défaut", () => {
  expect(DEFAULT_LOCALE).toBe("fr");
});

test("t() rend le français, ou l'anglais d'origine", () => {
  setLocale("fr");
  expect(t("Se connecter", "Sign in")).toBe("Se connecter");
  expect(intlLocale()).toBe("fr-FR");
  setLocale("en");
  expect(t("Se connecter", "Sign in")).toBe("Sign in");
  expect(intlLocale()).toBe("en-US");
});

test("les tests hérités tournent en anglais (preload)", () => {
  expect(locale()).toBe("en");
});

test("plural() suit l'accord français : 0 et 1 au singulier", () => {
  setLocale("fr");
  expect(plural(0, "dossier", "dossiers")).toBe("dossier");
  expect(plural(1, "dossier", "dossiers")).toBe("dossier");
  expect(plural(2, "dossier", "dossiers")).toBe("dossiers");
  setLocale("en");
  expect(plural(0, "dossier", "dossiers", "file", "files")).toBe("files");
  expect(plural(1, "dossier", "dossiers", "file", "files")).toBe("file");
});
