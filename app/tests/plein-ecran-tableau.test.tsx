// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { Streamdown } from "streamdown";
import {
  markdownComponents,
  markdownRehypePlugins,
  markdownTranslations,
} from "../src/lib/markdown";
import { replyMarkdownComponents } from "../src/lib/sources-lues";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1828) : le plein écran d'un tableau est une fenêtre modale au clavier, dans une réponse et
 * partout où l'application dessine un tableau. Le tour de Tab, que happy-dom ne joue pas, se juge dans un
 * vrai navigateur : `tableau-reponse-navigateur.test.tsx`.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const TABLEAU = "| Qui | Quoi |\n|---|---|\n| Maëlle | Relire |";

async function ouvrir(
  components: typeof markdownComponents | typeof replyMarkdownComponents,
) {
  const vue = render(
    <Streamdown
      components={components}
      mode="static"
      rehypePlugins={markdownRehypePlugins}
      translations={markdownTranslations()}
    >
      {TABLEAU}
    </Streamdown>,
  );
  await settleReactWork();
  const { viewFullscreen, exitFullscreen } = markdownTranslations();
  const bouton = vue.getByTitle(viewFullscreen);
  bouton.focus();
  fireEvent.click(bouton);
  await settleReactWork();
  const fenetre = within(document.body).getByRole("dialog");
  return {
    vue,
    bouton,
    fenetre,
    quitter: within(fenetre).getByTitle(exitFullscreen),
  };
}

const ouverte = () => document.querySelector('[role="dialog"]') !== null;

for (const [ou, components] of [
  ["dans une réponse", replyMarkdownComponents],
  ["ailleurs", markdownComponents],
] as const)
  describe(`le plein écran d'un tableau, ${ou}`, () => {
    test("prend le focus, rend la page inerte, et rend les deux en se fermant", async () => {
      const { vue, bouton, fenetre } = await ouvrir(components);
      expect(document.activeElement).toBe(fenetre);
      expect(vue.container.hasAttribute("inert")).toBe(true);
      expect(fenetre.hasAttribute("inert")).toBe(false);
      fireEvent.keyDown(fenetre, { key: "Escape" });
      await settleReactWork();
      expect(ouverte()).toBe(false);
      expect(vue.container.hasAttribute("inert")).toBe(false);
      expect(document.activeElement).toBe(bouton);
    });

    test("se ferme avec Échap depuis un de ses boutons", async () => {
      const { bouton, quitter } = await ouvrir(components);
      quitter.focus();
      fireEvent.keyDown(quitter, { key: "Escape" });
      await settleReactWork();
      expect(ouverte()).toBe(false);
      expect(document.activeElement).toBe(bouton);
    });
  });

test("ce qui était inerte avant le plein écran le reste après", async () => {
  const autre = document.createElement("div");
  autre.setAttribute("inert", "");
  document.body.append(autre);
  try {
    const { fenetre } = await ouvrir(markdownComponents);
    fireEvent.keyDown(fenetre, { key: "Escape" });
    await settleReactWork();
    expect(ouverte()).toBe(false);
    expect(autre.hasAttribute("inert")).toBe(true);
  } finally {
    autre.remove();
  }
});

test("une autre touche ne le ferme pas", async () => {
  const { fenetre } = await ouvrir(markdownComponents);
  fireEvent.keyDown(fenetre, { key: "Enter" });
  await settleReactWork();
  expect(ouverte()).toBe(true);
});

test("Échap dans une fenêtre ouverte par-dessus ne le ferme pas", async () => {
  await ouvrir(markdownComponents);
  const dessus = document.createElement("div");
  dessus.innerHTML = '<button type="button">Au-dessus</button>';
  // La fenêtre du dessus traite sa touche et l'arrête, comme celles de l'application.
  dessus.addEventListener("keydown", (event) => event.stopPropagation());
  document.body.append(dessus);
  try {
    const dedans = dessus.querySelector("button");
    if (!dedans) throw new Error("pas de bouton");
    dedans.focus();
    fireEvent.keyDown(dedans, { key: "Escape" });
    await settleReactWork();
    expect(ouverte()).toBe(true);
  } finally {
    dessus.remove();
  }
});
