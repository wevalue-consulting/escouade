// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BoardRow } from "@/components/needs-you/board-row";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#530) : la carte « Vous attendent », sur un téléphone. Refuser et Autoriser gardaient
 * leur largeur à droite de la rangée, et la description d'une demande tenait dans une colonne
 * d'environ 70 px, un mot par ligne (écran Collègues IA, 390 px). La rangée mesure sa propre largeur
 * (`@container`) : étroite, les boutons passent sur une ligne à eux, sous le texte et alignés sur
 * lui ; à partir de 32rem (`@lg`), ils reviennent à droite, comme avant.
 *
 * happy-dom ne calcule aucune mise en page : ce test fixe les classes et l'ordre du document.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const DETAIL =
  "Vigilance renforcée : vous avez demandé à valider chaque modification avant qu'elle soit faite.";

function row() {
  return render(
    <BoardRow
      actions={
        <>
          <button type="button">Deny</button>
          <button type="button">Allow</button>
        </>
      }
      detail={DETAIL}
      icon={<span>✋</span>}
      title="Create routine"
      waiting
      wholeDetail
    />,
  );
}

const classes = (element: Element | null | undefined) =>
  (element?.className ?? "").split(/\s+/);

test("a board row is its own size container, so it lays out by its own width", () => {
  const view = row();
  const root = view.container.querySelector('[data-slot="item"]');

  expect(classes(root)).toContain("@container");
});

test("narrow, the actions take a line of their own under the text; from 32rem they sit beside it", () => {
  const view = row();
  const actions = view.container.querySelector("[data-board-row-actions]");
  const line = actions?.parentElement;

  // The line wraps, and the actions fill a line of their own until the row is wide enough.
  expect(classes(line)).toContain("flex-wrap");
  expect(classes(actions)).toEqual(
    expect.arrayContaining(["basis-full", "@lg:basis-auto"]),
  );
  // In from the edge by the icon (28px) and its gap (12px): lined up with the title.
  expect(classes(actions)).toEqual(
    expect.arrayContaining(["pl-10", "@lg:pl-0"]),
  );
  // The text column can shrink to nothing, so it never pushes the actions off at a wide width.
  const text = view.getByText("Create routine").closest(".flex-1");
  expect(classes(text)).toEqual(expect.arrayContaining(["min-w-0", "flex-1"]));
});

test("the reading order stays the text, then the actions", () => {
  const view = row();
  const detail = view.getByText(DETAIL);
  const allow = view.getByRole("button", { name: "Allow" });

  expect(
    detail.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
