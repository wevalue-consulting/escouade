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

// #2102. Le champ Consignes n'accepte pas un texte plus long : la fin d'une fiche se perdait.
const FICHES = [
  ["agents.md", "Tu es Nora"],
  ["agents.md", "Tu es Claire"],
  ["agents.md", "Tu fais de la veille jurisprudentielle"],
  ["preparation-budgetaire.md", "Rédige un brouillon de note budgétaire"],
  ["projet-deliberation.md", "Prépare un projet pour le service"],
  ["suivi-parcs.md", "Tu es Camille"],
] as const;

/** Les blocs à copier d'une page : entre barrières « text », ou en citation. */
function blocsACopier(page: string): string[] {
  const barrieres = [...page.matchAll(/```text\n([\s\S]*?)\n```/g)].map(
    ([, bloc]) => bloc,
  );
  const citations = [...page.matchAll(/(?:^>.*\n?)+/gm)].map(([bloc]) =>
    bloc.replace(/^> ?/gm, "").trim(),
  );
  return [...barrieres, ...citations];
}

test("une fiche à copier dans Consignes tient dans le champ", () => {
  const formulaire = readFileSync(
    join(import.meta.dir, "../app/src/lib/agents/form.ts"),
    "utf8",
  );
  const limite = Number(
    /\n {2}instructions: z[\s\S]*?\.max\(\s*(\d+)/.exec(formulaire)?.[1],
  );
  expect(limite).toBeGreaterThan(0);

  for (const [fichier, debut] of FICHES) {
    const fiche = blocsACopier(lire(fichier)).filter((bloc) =>
      bloc.startsWith(debut),
    );
    expect(fiche, `${fichier} : ${debut}`).toHaveLength(1);
    expect(fiche[0].length, `${fichier} : ${debut}`).toBeLessThanOrEqual(
      limite,
    );
  }
});

test("une fiche ajoutée au guide entre dans la liste vérifiée", () => {
  const racine = join(import.meta.dir, "../docs/guide");
  for (const fichier of new Glob("*.md").scanSync(racine))
    for (const bloc of blocsACopier(lire(fichier)))
      if (/^Tu (?:es|fais) /.test(bloc))
        expect(
          FICHES.some(
            ([page, debut]) => page === fichier && bloc.startsWith(debut),
          ),
          `${fichier} : ${bloc.slice(0, 40)}`,
        ).toBe(true);
});
