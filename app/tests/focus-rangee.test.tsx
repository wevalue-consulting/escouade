// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemHeader,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#2221) : une rangée de réglage ou de liste, au clavier. Son focus se dessine en dedans, là où
 * le cadre ne le coupe pas (RGAA 10.7). Dans un bouton, ses parties sont des `<span>` (8.2).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const parties = (
  <>
    <ItemMedia variant="icon">i</ItemMedia>
    <ItemContent>
      <ItemTitle>Nom</ItemTitle>
      <ItemDescription>Camille Essai</ItemDescription>
    </ItemContent>
    <ItemActions>→</ItemActions>
    <ItemHeader>haut</ItemHeader>
    <ItemFooter>bas</ItemFooter>
  </>
);
const balises = (racine: Element) =>
  [...racine.querySelectorAll("[data-slot]")].map((partie) => partie.tagName);

test("le focus d'une rangée est un contour en dedans, que son cadre ne peut pas couper", () => {
  const { container } = render(<Item>{parties}</Item>);
  const classes = container.firstElementChild?.className.split(" ") ?? [];
  expect(classes).toContain("focus-visible:outline-3");
  expect(classes).toContain("focus-visible:outline-solid");
  expect(classes).toContain("focus-visible:outline-ring");
  expect(classes).toContain("focus-visible:-outline-offset-3");
  // Une ombre portée au-dehors, que le cadre coupait.
  expect(classes.filter((nom) => nom.includes("focus-visible:ring"))).toEqual(
    [],
  );
});

test("dans un bouton, les parties d'une rangée sont des <span>", () => {
  const { getByRole } = render(
    <Item render={<button type="button" />}>{parties}</Item>,
  );
  expect(balises(getByRole("button"))).toEqual(Array(7).fill("SPAN"));
});

test("ailleurs, dans un lien compris, elles gardent leurs balises", () => {
  const { getByRole } = render(
    <Item render={<a href="/bots" />}>{parties}</Item>,
  );
  expect(balises(getByRole("link"))).toEqual([
    ...["DIV", "DIV", "DIV", "P"],
    ...["DIV", "DIV", "DIV"],
  ]);
});

test("en couleurs forcées, le contour du système se dessine en dedans aussi", () => {
  const css = readFileSync(join(import.meta.dir, "../src/theme.css"), "utf8");
  const forcees = css.slice(css.indexOf("@media (forced-colors: active)"));
  const general = forcees.indexOf(":focus-visible {");
  const rangee = forcees.indexOf('[data-slot="item"]:focus-visible {');
  expect(rangee).toBeGreaterThan(general);
  expect(forcees.slice(rangee, forcees.indexOf("}", rangee))).toContain(
    "outline-offset: -4px;",
  );
});
