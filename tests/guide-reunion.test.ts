// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { headingsOf } from "./support/guide-section";

function lire(fichier: string) {
  return readFileSync(join(import.meta.dir, "../docs/guide", fichier), "utf8");
}

const grille = lire("relecture-reunion.md");

test("la relecture et les étapes du guide se renvoient l'une à l'autre", () => {
  const guide = lire("agents.md");
  expect(guide).toContain("](relecture-reunion.md)");
  for (const titre of [
    "Nora, secrétaire de séance dans une collectivité",
    "Vérifier la suite sur des comptes de test",
  ]) {
    expect(headingsOf(guide)).toContain(titre);
    const ancre = titre.toLowerCase().replace(",", "").replaceAll(" ", "-");
    expect(grille).toContain(`](agents.md#${ancre})`);
  }
});

// Contrôle des sources de la grille uniquement. Le sens des réponses se juge à la relecture.
for (const cas of ["atlas", "littoral", "archives"]) {
  test(`${cas} : chaque extrait vient du passage indiqué dans la transcription`, () => {
    const fichier = `exemples/reunion/${cas}.txt`;
    const [demande, ...passages] = lire(fichier).trim().split("\n");
    expect(demande).toContain(
      "N'utilisez aucune application, ne créez rien et n'envoyez rien.",
    );
    expect(passages).toHaveLength(6);
    const titre = headingsOf(grille).find((ligne) =>
      ligne.includes(`](${fichier})`),
    );
    if (!titre) throw new Error(`Lien manquant vers ${fichier}`);
    const date = titre.split(" · ")[1];
    expect(demande).toContain(
      `du ${date} à partir de cette seule transcription fictive.`,
    );
    const lignes = grille
      .split(`## ${titre}\n`)[1]
      .split("\n## ")[0]
      .split("\n")
      .filter((ligne) => ligne.startsWith("|"))
      .slice(2);
    expect(lignes).toHaveLength(passages.length);
    for (const [index, ligne] of lignes.entries()) {
      const [, repere, , extrait] = ligne
        .split("|")
        .map((cellule) => cellule.trim());
      expect(passages[index]).toStartWith(`[${repere}] `);
      expect(extrait).toStartWith("« ");
      expect(extrait).toEndWith(" »");
      const citation = extrait.slice(2, -2);
      expect(citation.trim()).not.toBe("");
      expect(passages[index]).toContain(citation);
    }
  });
}

// #2102. Le champ Consignes coupe un texte collé trop long sans le dire : la fin de la fiche se perdait.
test("un texte à copier dans Consignes tient dans le champ", () => {
  const racine = join(import.meta.dir, "..");
  const champ = readFileSync(
    join(racine, "app/src/components/agents/new-bot-sheet.tsx"),
    "utf8",
  );
  const limite = Number(
    /id="new-bot-instructions"[\s\S]*?maxLength=\{(\d+)\}/.exec(champ)?.[1],
  );
  expect(limite).toBeGreaterThan(0);

  const trouves: string[] = [];
  for (const fichier of new Glob("*.md").scanSync(join(racine, "docs/guide"))) {
    const page = lire(fichier);
    for (const bloc of page.matchAll(/```text\n([\s\S]*?)\n```/g)) {
      const annonce = page.slice(Math.max(0, bloc.index - 200), bloc.index);
      if (!/consigne/i.test(annonce)) continue;
      trouves.push(fichier);
      expect({ fichier, tropLong: bloc[1].length > limite }).toEqual({
        fichier,
        tropLong: false,
      });
    }
  }
  expect(trouves).toContain("agents.md");
  expect(trouves.length).toBeGreaterThanOrEqual(4);
});
