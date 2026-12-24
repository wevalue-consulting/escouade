// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// La variante ESM, celle que Vite embarque ; `bun test` prendrait l'autre.
import IconKey from "@tabler/icons-react/dist/esm/icons/IconKey.mjs";
import IconPinFilled from "@tabler/icons-react/dist/esm/icons/IconPinFilled.mjs";
import { cleanup, render } from "@testing-library/react";
import { Glob } from "bun";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import "@/lib/icones";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2128) : une icône qui décore n'existe pas pour un lecteur d'écran. Orca lisait
 * « credentials image » dans l'administration, et chaque collègue IA deux fois.
 */

const SRC = join(import.meta.dir, "../src");

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("une icône est cachée par défaut, pleine ou au trait ; une icône nommée se montre", () => {
  const vue = render(
    <>
      <IconKey className="seule" />
      <IconPinFilled className="pleine" />
      <IconKey aria-hidden={undefined} aria-label="Clé" role="img" />
    </>,
  );
  for (const classe of [".seule", ".pleine"])
    expect(
      vue.container.querySelector(classe)?.getAttribute("aria-hidden"),
    ).toBe("true");
  expect(vue.getAllByRole("img")).toHaveLength(1);
  expect(vue.getByRole("img", { name: "Clé" })).toBeTruthy();
});

test("l'application charge ce réglage avant tout écran", () => {
  const premier = readFileSync(join(SRC, "main.tsx"), "utf8")
    .split("\n")
    .find((ligne) => ligne.startsWith("import "));
  expect(premier).toBe('import "./lib/icones";');
});

/** Nommer une icône sans la montrer la laisserait muette : le nom ne servirait à rien. */
test("toute icône qui porte un nom lève aussi son aria-hidden", async () => {
  const muettes: string[] = [];
  let nommees = 0;
  for await (const fichier of new Glob("**/*.tsx").scan(SRC)) {
    const code = readFileSync(join(SRC, fichier), "utf8");
    for (const [balise] of code.matchAll(
      /<Icon[A-Z]\w*\b(?:[^<>{}]|\{[^{}]*\})*>/g,
    )) {
      if (!/\b(?:aria-label|aria-labelledby|title)=/.test(balise)) continue;
      nommees += 1;
      if (!balise.includes("aria-hidden={undefined}"))
        muettes.push(`${fichier} : ${balise.replace(/\s+/g, " ")}`);
    }
  }
  expect(muettes).toEqual([]);
  expect(nommees).toBeGreaterThan(0);
});

test("la tête à côté du nom ne le redit pas, mais dit un état", () => {
  const vue = render(<AbstractAvatar name="Courrier" seed="courrier" />);
  expect(vue.queryByRole("img")).toBeNull();
  vue.rerender(
    <AbstractAvatar name="Courrier" seed="courrier" state="working" />,
  );
  expect(vue.getByRole("img", { name: "Courrier, working" })).toBeTruthy();
});

/**
 * La tête est dans une enveloppe `contents` : un sélecteur d'enfant direct ne l'atteint plus. Celui de
 * l'habillage OpenMuse la laissait déborder de son cadre de 8 px, sous 900 px (revue de la PR 2149).
 */
test("aucun style ne vise la tête comme enfant direct", async () => {
  const directs: string[] = [];
  for await (const fichier of new Glob("**/*.{tsx,css}").scan(SRC))
    if (/>\s*\[role=["']?img/.test(readFileSync(join(SRC, fichier), "utf8")))
      directs.push(fichier);
  expect(directs).toEqual([]);
});
