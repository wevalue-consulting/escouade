// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/** #2110 : ce que « Copier » met au presse-papiers, pour un traitement de texte et un champ simple. */

const COMPTE_RENDU = [
  "## Compte rendu",
  "",
  "**Présents :** Élodie Durand",
  "",
  "- Budget *adopté*",
  "- [x] Salle réservée",
  "",
  "| Action | Échéance |",
  "|---|---|",
  "| Chiffrer | 20 janvier |",
  "",
  "Source : [délibération](https://exemple.gouv.fr/d/12)",
].join("\n");

let module: typeof import("../src/lib/copier-mis-en-forme");
beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  module = await import("../src/lib/copier-mis-en-forme");
});
afterAll(() => GlobalRegistrator.unregister());

const global = globalThis as Record<string, unknown>;
const itemDOrigine = global.ClipboardItem;
afterEach(() => {
  global.ClipboardItem = itemDOrigine;
  Reflect.deleteProperty(document, "execCommand");
});

const poserPressePapiers = (value: object | undefined) =>
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });

test("titres, gras, listes, tableau et liens deviennent du HTML", () => {
  const html = module.reponseEnHtml(COMPTE_RENDU);
  expect(html).toContain("<h2>Compte rendu</h2>");
  expect(html).toContain("<strong>Présents :</strong> Élodie Durand");
  expect(html).toContain("<em>adopté</em>");
  expect(html).toContain("<li>☑ Salle réservée</li>");
  expect(html).toContain("<td>20 janvier</td>");
  expect(html).toMatch(/<table[^>]*border="1"/);
  expect(html).toContain('href="https://exemple.gouv.fr/d/12"');
  expect(html).not.toMatch(/\*\*|##|\|/);
});

test("ni image extérieure, ni balise, ni adresse exécutable ne sont copiées", () => {
  const html = module.reponseEnHtml(
    'Voir ![plan](https://tiers.example/p.png?q=1)\n\n<img src="https://tiers.example/x.png"> <script>alert(1)</script>\n\n[ici](javascript:alert(1))',
  );
  expect(html).not.toMatch(/<img|<script|href="javascript:/i);
  expect(html).toContain("plan : https://tiers.example/p.png?q=1");
});

test("les deux formes partent ensemble, le Markdown sans changement", async () => {
  const ecrits: Record<string, Blob>[] = [];
  global.ClipboardItem = class {
    constructor(readonly formes: Record<string, Blob>) {}
  };
  poserPressePapiers({
    write: async (items: { formes: Record<string, Blob> }[]) => {
      for (const item of items) ecrits.push(item.formes);
    },
  });
  await module.copierMisEnForme(COMPTE_RENDU);
  expect(ecrits).toHaveLength(1);
  expect(await ecrits[0]?.["text/plain"]?.text()).toBe(COMPTE_RENDU);
  expect(await ecrits[0]?.["text/html"]?.text()).toContain("<h2>");
});

test("sans ClipboardItem (Firefox 121), l'évènement copy porte les deux formes", async () => {
  global.ClipboardItem = undefined;
  poserPressePapiers(undefined);
  const formes: Record<string, string> = {};
  document.execCommand = () => {
    const event = new Event("copy", { cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        setData: (type: string, texte: string) => {
          formes[type] = texte;
        },
      },
    });
    return !document.dispatchEvent(event);
  };
  await module.copierMisEnForme(COMPTE_RENDU);
  expect(formes["text/plain"]).toBe(COMPTE_RENDU);
  expect(formes["text/html"]).toContain("<table");
});

test("un refus du navigateur est rejeté, jamais tu", async () => {
  global.ClipboardItem = undefined;
  document.execCommand = () => false;
  poserPressePapiers({
    writeText: async () => {
      throw new Error("refus");
    },
  });
  const erreur = await module.copierMisEnForme("texte").then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(erreur).toEqual(new Error("refus"));
});
