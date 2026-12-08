// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Garde-fou du dépôt public (#598, #607) : trois motifs que la PR 606 et #607 ont retirés de l'arbre
 * suivi n'y reviennent pas.
 *
 * - Une adresse de courriel sous `gouv.fr`. Une adresse d'exemple ou de test prend un domaine
 *   d'exemple (`*.exemple.fr`), jamais un vrai domaine de l'État.
 * - « instance WeValue ». Une instance se dit en termes génériques : « la première instance »,
 *   « une instance ». Seul reste le nom de l'option d'Étape du Project, qui se renomme dans le
 *   Project et dans le texte en même temps (#607).
 * - Le dépôt privé de l'instance, `escouade-wevalue`. Seule la règle « Clients » de `CLAUDE.md` le
 *   nomme : c'est le dépôt de l'éditeur, sans rien de sa configuration (exception de la PR 606).
 *
 * Chaque fichier est lu en entier, pas ligne par ligne : les documents sont coupés vers 100
 * colonnes, et « l'instance » en fin de ligne suivi de « WeValue » au début de la suivante compte
 * aussi, même derrière une marque de citation ou de commentaire (`>`, `*`, `//`, `#`).
 *
 * Chaque exception porte sa raison. Elle ne couvre que ce qui est dans son texte, et doit encore le
 * trouver : une exception qui ne couvre plus rien fait échouer le test, pour être retirée.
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
    // La partie locale ne compte pas : `${nom}@…` ou `<prenom.nom>@…` sont des adresses aussi.
    pattern: /@(?:[\p{L}\p{N}_-]+\.)*gouv\.fr(?!\.?[\p{L}\p{N}_-])/giu,
  },
  {
    name: "« instance WeValue »",
    pattern: /instance\s+(?:(?:>|\*|\/\/|#)\s*)*WeValue/giu,
  },
  { name: "dépôt privé escouade-wevalue", pattern: /escouade-wevalue/giu },
] as const;

type Motif = (typeof MOTIFS)[number]["name"];

/** Ce qui garde un motif, et pourquoi. Une exception couvre ce que contient `text` dans `file`. */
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
  {
    motif: "dépôt privé escouade-wevalue",
    file: "CLAUDE.md",
    text: "WeValue : `wevalue-consulting/escouade-wevalue` (à créer).",
    why: "La règle « Clients » nomme le dépôt privé de l'éditeur, sans rien de sa configuration (exception de la PR 606).",
  },
];

type Hit = {
  motif: Motif;
  file: string;
  line: number;
  start: number;
  end: number;
  lines: string;
};

/** Les correspondances d'un motif dans un texte, avec la ligne où chacune commence. */
function matches(
  motif: (typeof MOTIFS)[number],
  file: string,
  text: string,
): Hit[] {
  return Array.from(text.matchAll(motif.pattern), (match) => {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = text.indexOf("\n", end);
    return {
      motif: motif.name,
      file,
      line: text.slice(0, start).split("\n").length,
      start,
      end,
      lines: text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd),
    };
  });
}

/** L'exception couvre la correspondance si une occurrence de son texte l'englobe tout entière. */
function covers(
  kept: (typeof KEPT)[number],
  hit: Hit,
  texts: Map<string, string>,
) {
  if (kept.motif !== hit.motif || kept.file !== hit.file) return false;
  const text = texts.get(hit.file) ?? "";
  for (
    let at = text.indexOf(kept.text);
    at !== -1;
    at = text.indexOf(kept.text, at + 1)
  )
    if (at <= hit.start && hit.end <= at + kept.text.length) return true;
  return false;
}

/**
 * L'arbre suivi, par `git ls-files`. Hors d'un dépôt git, ou sans git, la liste ne se lit pas :
 * l'erreur est gardée, et le premier test échoue en la donnant.
 */
function trackedFiles(): { files: string[]; error: string } {
  try {
    const listed = execFileSync("git", ["ls-files", "-z"], {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      files: listed.split("\0").filter((file) => file !== "" && file !== SELF),
      error: "",
    };
  } catch (error) {
    return { files: [], error: String(error) };
  }
}

function findings() {
  const { files, error } = trackedFiles();
  const texts = new Map<string, string>();
  const found: Hit[] = [];
  for (const file of files) {
    const path = join(REPO, file);
    // Un fichier supprimé du poste mais encore dans l'index, un lien symbolique (git en garde la
    // cible, pas le contenu) ou un sous-module (un dossier) : rien à lire ici.
    if (!existsSync(path) || !lstatSync(path).isFile()) continue;
    const bytes = readFileSync(path);
    // Une image, une police ou une archive n'a pas de texte à lire.
    if (bytes.includes(0)) continue;
    const text = bytes.toString("utf8");
    texts.set(file, text);
    for (const motif of MOTIFS) found.push(...matches(motif, file, text));
  }
  return { files, error, texts, found };
}

const { files, error, texts, found } = findings();

test("l'arbre suivi est lu", () => {
  // Sans liste (pas de dépôt git, pas de git), le reste passerait sans rien lire.
  expect(error).toBe("");
  expect(files.length).toBeGreaterThan(1000);
  expect(files).toContain("CLAUDE.md");
});

test("aucun des motifs n'est dans l'arbre suivi, hors exceptions dites", () => {
  const unexplained = found
    .filter((hit) => !KEPT.some((kept) => covers(kept, hit, texts)))
    .map(
      (hit) =>
        `${hit.file}:${hit.line} (${hit.motif}) ${hit.lines.trim().replaceAll("\n", " ⏎ ")}`,
    );
  expect(unexplained).toEqual([]);
});

test("chaque exception couvre encore une correspondance", () => {
  const stale = KEPT.filter(
    (kept) => !found.some((hit) => covers(kept, hit, texts)),
  ).map((kept) => `${kept.file} : « ${kept.text} » (${kept.why})`);
  expect(stale).toEqual([]);
});

test("le motif des adresses lit une adresse et laisse un site de l'État", () => {
  const [address] = MOTIFS;
  const seen = (text: string) => matches(address, "x", text).length > 0;
  // Écrites en deux morceaux, pour qu'une recherche dans le dépôt ne les trouve pas ici.
  const at = (local: string, domain: string) => `${local}@${domain}`;
  expect(seen(at("agent", "service.gouv.fr"))).toBe(true);
  expect(seen(at("Agent", "Service.GOUV.FR"))).toBe(true);
  expect(seen(`${at("vous", "gouv.fr")}.`)).toBe(true);
  expect(seen(at("{{nom}}", "service.gouv.fr"))).toBe(true);
  expect(seen(at("<prenom.nom>", "préfecture.gouv.fr"))).toBe(true);
  expect(seen(at("agent", "service.exemple.fr"))).toBe(false);
  expect(seen(at("agent", "gouv.fr.exemple.net"))).toBe(false);
  expect(seen("https://albert.api.etalab.gouv.fr/v1")).toBe(false);
  // Un hôte de l'État devant « @ » n'est pas une adresse sous gouv.fr.
  expect(
    seen(`https://${at("legifrance.gouv.fr", "outil.exemple.net")}/S`),
  ).toBe(false);
});

test("le motif de l'instance la lit aussi coupée en fin de ligne", () => {
  const [, instance] = MOTIFS;
  const lines = (text: string) =>
    matches(instance, "x", text).map((hit) => hit.line);
  expect(lines("une instance WeValue ici")).toEqual([1]);
  expect(lines("début\npour l'instance\nWeValue.")).toEqual([2]);
  expect(lines("l'Instance  \n   WeValue")).toEqual([1]);
  expect(lines("> l'instance\n> WeValue")).toEqual([1]);
  expect(lines(" * l'instance\n * WeValue")).toEqual([1]);
  expect(lines("// l'instance\n// WeValue")).toEqual([1]);
  expect(lines("l'instance WeValue")).toEqual([1]);
  expect(lines("l'instance de WeValue")).toEqual([]);
  expect(lines("la première instance")).toEqual([]);
});

test("une exception ne couvre que son texte", () => {
  const [, instance] = MOTIFS;
  const text = "v1 : instance WeValue `b86e378f`, et instance WeValue ailleurs";
  const known = new Map([["CLAUDE.md", text]]);
  expect(
    matches(instance, "CLAUDE.md", text).map((hit) =>
      KEPT.some((kept) => covers(kept, hit, known)),
    ),
  ).toEqual([true, false]);
});
