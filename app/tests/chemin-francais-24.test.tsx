// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { poweredBy } from "@/components/agents/new-bot-sheet";
import { Thinking } from "@/components/channels/chat-transcript";
import { appConfig } from "@/lib/generated/application-config";
import { setLocale } from "@/lib/i18n";
import {
  appToolName,
  ownToolAttempt,
  ownToolLabel,
  readToolName,
} from "@/lib/i18n/tool-words";
import { doingLine } from "@/skins/openduet/header";

/**
 * Escouade (#24, #115) : les textes traduits par #24, vus depuis l'interface en français. Les tests
 * hérités tournent en anglais : sans celui-ci, un `t()` qui perdrait son côté français, ou un
 * composant qui reprendrait la version anglaise de `shared/tool-name.ts`, passerait inaperçu.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(() => {
  // La langue des tests hérités, comme le demande `preload.ts`.
  setLocale("en");
  GlobalRegistrator.unregister();
});

test("le sous-titre d'un nouveau collègue IA dit « Fonctionne avec » et le produit du paquet", () => {
  expect(poweredBy({ kind: "builtin" })).toBe(
    `Fonctionne avec ${appConfig.brand.productName}`,
  );
  // Un agent dont on ne connaît que l'adresse ne dit pas ce qui le fait tourner.
  expect(poweredBy({ kind: "managed", harness: "byo-url" })).toBe("");
});

test("le collègue IA qui réfléchit le dit en français, dans le fil comme sous l'orbe", () => {
  const view = render(<Thinking />);
  expect(view.getByRole("status").textContent).toBe("Réflexion…");
  expect(doingLine(true, [])).toBe("Réflexion…");
  expect(doingLine(false, [])).toBeNull();
});

test("ses étapes passent par l'adaptateur, dans la langue de l'interface", () => {
  expect(readToolName("computer_navigate")).toEqual({
    label: "A ouvert la page",
  });
  expect(readToolName("computer_list_files", true)).toEqual({
    label: "Listage des fichiers",
  });
  expect(ownToolLabel("computer_read_file")).toBe("A lu un fichier");
  expect(ownToolAttempt("computer_write_file")).toBe("Enregistrer un fichier");
  // Escouade (#115) : la recherche aussi, qui restait en anglais dans un avis sur une application.
  expect(appToolName("searxng", "web_search").label).toBe(
    "Rechercher sur le web",
  );
});
