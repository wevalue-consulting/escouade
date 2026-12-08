// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Garde-fou du dépôt public (#598, #607) : deux motifs que la PR 606 et #607 ont retirés de l'arbre
 * suivi n'y reviennent pas.
 *
 * - Une adresse de courriel sous `gouv.fr`. Une adresse d'exemple ou de test prend un domaine
 *   d'exemple (`*.exemple.fr`), jamais un vrai domaine de l'État.
 * - « instance WeValue ». Une instance se dit en termes génériques : « la première instance »,
 *   « une instance ». Seul reste le nom de l'option d'Étape du Project, qui se renomme dans le
 *   Project et dans le texte en même temps (#607).
 *
 * Chaque exception porte sa raison et doit encore trouver sa ligne : une exception qui ne couvre
 * plus rien fait échouer le test, pour être retirée.
 *
 * Ne sont pas cherchés : « WeValue » seul, qui nomme l'éditeur et reste dans chaque en-tête de
 * licence ; « Valuer », qui attend une décision (#607) ; l'en-tête de licence d'un fichier écrit pour
 * le fork, que seul l'historique distingue d'un fichier repris de l'amont, et la CI lit le dépôt sans
 * son historique.
 */
const REPO = join(import.meta.dir, "..");

/** Ce fichier nomme les motifs qu'il cherche. */
const SELF = "tests/depot-public.test.ts";

const MOTIFS = [
  {
    name: "adresse de courriel sous gouv.fr",
    pattern: /[\w.+-]+@(?:[\w-]+\.)*gouv\.fr(?!\.?[\w-])/i,
  },
  { name: "« instance WeValue »", pattern: /instance WeValue/i },
] as const;

type Motif = (typeof MOTIFS)[number]["name"];

/**
 * Ce qui garde un motif, et pourquoi. Une exception couvre chaque ligne de `file` qui contient
 * `text` et le motif.
 */
const KEPT: { motif: Motif; file: string; text: string; why: string }[] = [
  {
    motif: "« instance WeValue »",
    file: "CLAUDE.md",
    text: "v1 : instance WeValue `b86e378f`",
    why: "Le nom littéral de l'option d'Étape dans le Project. Il se renomme dans le Project et ici en même temps (#607).",
  },
  {
    motif: "« instance WeValue »",
    file: "docs/produit/README.md",
    text: "v1 (instance WeValue, `docs/v1.md`)",
    why: "L'entrée « Étape » du vocabulaire cite la même option du Project (#607).",
  },
];

function trackedFiles(): string[] {
  const listed = execFileSync("git", ["ls-files", "-z"], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return listed.split("\0").filter((file) => file !== "" && file !== SELF);
}

function findings() {
  const found: { motif: Motif; file: string; line: number; text: string }[] =
    [];
  const files = trackedFiles();
  for (const file of files) {
    const path = join(REPO, file);
    // Un fichier supprimé du poste, pas encore de l'index : il n'a plus rien à dire.
    if (!existsSync(path)) continue;
    const bytes = readFileSync(path);
    // Une image, une police ou une archive n'a pas de ligne à lire.
    if (bytes.includes(0)) continue;
    const lines = bytes.toString("utf8").split("\n");
    lines.forEach((text, index) => {
      for (const { name, pattern } of MOTIFS)
        if (pattern.test(text))
          found.push({ motif: name, file, line: index + 1, text: text.trim() });
    });
  }
  return { files, found };
}

const { files, found } = findings();

test("l'arbre suivi est lu", () => {
  // Une liste vide (git absent, mauvais dossier) ferait passer le reste sans rien lire.
  expect(files.length).toBeGreaterThan(1000);
  expect(files).toContain("CLAUDE.md");
  expect(files).toContain("server/tests/proconnect.test.ts");
});

test("aucun des motifs n'est dans l'arbre suivi, hors exceptions dites", () => {
  const unexplained = found
    .filter(
      (hit) =>
        !KEPT.some(
          (kept) =>
            kept.motif === hit.motif &&
            kept.file === hit.file &&
            hit.text.includes(kept.text),
        ),
    )
    .map((hit) => `${hit.file}:${hit.line} (${hit.motif}) ${hit.text}`);
  expect(unexplained).toEqual([]);
});

test("chaque exception couvre encore une ligne", () => {
  const stale = KEPT.filter(
    (kept) =>
      !found.some(
        (hit) =>
          kept.motif === hit.motif &&
          kept.file === hit.file &&
          hit.text.includes(kept.text),
      ),
  ).map((kept) => `${kept.file} : « ${kept.text} » (${kept.why})`);
  expect(stale).toEqual([]);
});

test("le motif des adresses lit une adresse et laisse un site de l'État", () => {
  const [address] = MOTIFS;
  // Écrites en deux morceaux, pour qu'une recherche dans le dépôt ne les trouve pas ici.
  const at = (local: string, domain: string) => `${local}@${domain}`;
  expect(address.pattern.test(at("agent", "service.gouv.fr"))).toBe(true);
  expect(address.pattern.test(at("Agent", "Service.GOUV.FR"))).toBe(true);
  expect(address.pattern.test(`${at("vous", "gouv.fr")}.`)).toBe(true);
  expect(address.pattern.test(at("agent", "service.exemple.fr"))).toBe(false);
  expect(address.pattern.test(at("agent", "gouv.fr.exemple.net"))).toBe(false);
  expect(address.pattern.test("https://albert.api.etalab.gouv.fr/v1")).toBe(
    false,
  );
  // Un hôte de l'État devant « @ » n'est pas une adresse sous gouv.fr.
  expect(
    address.pattern.test(
      `https://${at("legifrance.gouv.fr", "outil.exemple.net")}/S`,
    ),
  ).toBe(false);
});
