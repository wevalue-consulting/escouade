// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { headingsOf } from "./support/guide-section";

/**
 * Le dossier de sécurité type (#551) et sa matrice des flux, tenus contre le guide du RSSI et contre
 * les réglages du fork.
 *
 * - Chaque variable que cite la colonne « État » du tableau « Ce qui sort du déploiement » de
 *   `docs/guide/rssi.md` apparaît dans la matrice des flux du dossier (sa partie 2). Un flux ajouté au
 *   guide avec sa variable fait donc échouer ce test tant que la matrice n'a pas sa ligne.
 * - Chaque réglage forcé ou fermé par défaut de `server/src/sovereign-defaults.ts` y figure avec sa
 *   valeur (`NOM=valeur`) : une valeur changée dans le code doit l'être dans la matrice.
 * - Chaque lien relatif du dossier mène à un fichier qui existe, et à une section de ce fichier quand
 *   il porte une ancre ; chaque fichier du dépôt cité entre accents graves existe.
 *
 * Ce qu'il ne voit pas : un flux ajouté au code sans passer par le guide, et les numéros de ligne
 * cités par le dossier, qui dérivent avec le code (le dossier le dit).
 *
 * Une variable, dans un texte entre accents graves, est un nom en majuscules qui porte un `_`, ou
 * qui est suivi de `=valeur` (`APPRENTISSAGE=coupe`), avec ou sans suffixe générique (`VOICE_*`,
 * `EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>`). Les autres mots en majuscules (`POST`, `REQUEST`) n'en sont pas.
 */
const REPO = join(import.meta.dir, "..");
const DOSSIER = "docs/securite/dossier-securite-type.md";
const GUIDE = "docs/guide/rssi.md";
const FLUX = "Ce qui sort du déploiement";
const MATRICE = "2. Matrice des flux";

// Importer le module l'applique à process.env : on remet l'environnement des autres tests en état.
const avant = { ...process.env };
const { CLOSED_BY_DEFAULT, FORCED } = await import(
  "../server/src/sovereign-defaults"
);
afterAll(() => {
  for (const nom of [...Object.keys(FORCED), ...Object.keys(CLOSED_BY_DEFAULT)])
    if (avant[nom] === undefined) delete process.env[nom];
    else process.env[nom] = avant[nom];
});

function lire(chemin: string): string {
  return readFileSync(join(REPO, chemin), "utf8");
}

/** Les lignes d'un texte Markdown, chacune marquée si elle est dans un bloc de code. */
function lignes(markdown: string): { texte: string; code: boolean }[] {
  const rendu: { texte: string; code: boolean }[] = [];
  let bloc: string | undefined;
  for (const texte of markdown.split("\n")) {
    const marque = texte.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (bloc !== undefined) {
      if (
        marque !== undefined &&
        marque[0] === bloc[0] &&
        marque.length >= bloc.length &&
        texte.trim() === marque
      )
        bloc = undefined;
      rendu.push({ texte, code: true });
      continue;
    }
    if (marque !== undefined) {
      bloc = marque;
      rendu.push({ texte, code: true });
      continue;
    }
    rendu.push({ texte, code: false });
  }
  return rendu;
}

/**
 * Le texte d'une section, de son titre (écrit à l'identique) jusqu'au titre suivant de même niveau ou
 * de niveau supérieur. Ses sous-sections en font partie. Lève une erreur si le titre manque.
 */
function section(markdown: string, titre: string): string {
  const toutes = lignes(markdown);
  const debut = toutes.findIndex(
    (ligne) =>
      !ligne.code &&
      /^#{1,6} /.test(ligne.texte) &&
      ligne.texte.replace(/^#{1,6} /, "").trim() === titre,
  );
  if (debut === -1) throw new Error(`Section introuvable : « ${titre} ».`);
  const niveau = (toutes[debut]?.texte.match(/^#+/)?.[0] ?? "").length;
  const fin = toutes.findIndex(
    (ligne, index) =>
      index > debut &&
      !ligne.code &&
      (ligne.texte.match(/^(#{1,6}) /)?.[1]?.length ?? 7) <= niveau,
  );
  return toutes
    .slice(debut, fin === -1 ? undefined : fin)
    .map((ligne) => ligne.texte)
    .join("\n");
}

/** Les textes entre accents graves simples d'un texte. */
function entreAccents(texte: string): string[] {
  return Array.from(
    texte.matchAll(/`([^`\n]+)`/g),
    (trouve) => trouve[1] ?? "",
  );
}

/** Le nom de variable que porte un texte entre accents graves, ou rien. */
function variable(code: string): string | undefined {
  const trouve = code.match(/^([A-Z][A-Z0-9_]*(?:\*|<[^<>]+>)?)(=.*)?$/u);
  if (!trouve) return undefined;
  const [, nom = "", valeur] = trouve;
  return nom.includes("_") || valeur !== undefined ? nom : undefined;
}

/** Les variables citées dans un texte, sans doublon. */
function variables(texte: string): Set<string> {
  return new Set(
    entreAccents(texte).flatMap((code) => {
      const nom = variable(code);
      return nom ? [nom] : [];
    }),
  );
}

/**
 * La colonne « État » (la deuxième et ce qui suit) de chaque ligne d'un tableau Markdown, sans la
 * ligne de titre ni celle des tirets. Une barre précédée d'une barre oblique inverse ne sépare rien.
 */
function colonneEtat(tableau: string): string[] {
  return tableau
    .split("\n")
    .filter((ligne) => ligne.startsWith("|"))
    .slice(1)
    .filter((ligne) => !/^\|[\s:|-]+\|?$/.test(ligne))
    .map((ligne) => {
      const cellules = ligne
        .replace(/^\|/, "")
        .replace(/\|\s*$/, "")
        .split(/(?<!\\)\|/);
      return cellules.slice(1).join("|");
    });
}

/** L'ancre que GitHub donne à un titre : minuscules, ponctuation retirée, espaces en tirets. */
function ancre(titre: string): string {
  return titre
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

const guide = lire(GUIDE);
const dossier = lire(DOSSIER);
const tableauDesFlux = section(guide, FLUX).split(/\n#{3} /)[0] ?? "";
const matrice = section(dossier, MATRICE);

describe("la matrice des flux suit le guide du RSSI", () => {
  const citees = new Set(
    colonneEtat(tableauDesFlux).flatMap((etat) => [...variables(etat)]),
  );

  test("le tableau du guide se lit, et cite des variables", () => {
    // Un garde-fou contre une lecture qui ne trouverait plus rien : le tableau compte des dizaines
    // de variables, dont celles-ci.
    expect(citees.size).toBeGreaterThan(40);
    for (const nom of ["OPENAI_BASE_URL", "SORTIE_HOTES", "APPRENTISSAGE"])
      expect(citees).toContain(nom);
    expect(citees).not.toContain("POST");
  });

  test("chaque variable de la colonne « État » a sa place dans la matrice", () => {
    const dansLaMatrice = variables(matrice);
    const manquantes = [...citees].filter((nom) => !dansLaMatrice.has(nom));
    expect(manquantes).toEqual([]);
  });

  test("chaque réglage de sovereign-defaults.ts y est, avec sa valeur", () => {
    const ecrits = new Set(entreAccents(matrice));
    const manquants = Object.entries({ ...FORCED, ...CLOSED_BY_DEFAULT })
      .map(([nom, valeur]) => `${nom}=${valeur}`)
      .filter((reglage) => !ecrits.has(reglage));
    expect(manquants).toEqual([]);
  });
});

describe("les renvois du dossier", () => {
  test("le dossier porte l'en-tête de licence du fork", () => {
    expect(dossier.split("\n").slice(0, 2)).toEqual([
      "<!-- SPDX-License-Identifier: EUPL-1.2 -->",
      "<!-- Copyright (c) 2026 WeValue Consulting -->",
    ]);
  });

  test("chaque lien relatif mène à un fichier, et à une section de ce fichier", () => {
    const casses: string[] = [];
    const texte = lignes(dossier)
      .filter((ligne) => !ligne.code)
      .map((ligne) => ligne.texte)
      .join("\n");
    for (const [, cible = ""] of texte.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(cible)) continue;
      const [chemin = "", fragment] = cible.split("#");
      const fichier = chemin
        ? normalize(join(dirname(DOSSIER), chemin))
        : DOSSIER;
      if (!existsSync(join(REPO, fichier))) {
        casses.push(`${cible} : ${fichier} n'existe pas`);
        continue;
      }
      if (fragment === undefined) continue;
      const ancres = headingsOf(lire(fichier)).map(ancre);
      if (!ancres.includes(decodeURIComponent(fragment)))
        casses.push(
          `${cible} : aucune section « #${fragment} » dans ${fichier}`,
        );
    }
    expect(casses).toEqual([]);
  });

  test("chaque fichier du dépôt cité entre accents graves existe", () => {
    const absents = entreAccents(dossier).flatMap((code) => {
      // `chemin/fichier.ts:12-34, :56` : le chemin seul.
      const chemin = code.replace(/:\d[\d,\s:-]*$/, "");
      if (!/^[\w.-]+(\/[\w.-]+)*\/?$/.test(chemin)) return [];
      const racine = chemin.split("/")[0] ?? "";
      const fichierSeul = !chemin.includes("/");
      // Un fichier de déploiement de la racine cité seul (`Dockerfile`), ou un chemin dont le premier
      // dossier est un dossier du dépôt. Le reste n'est pas un fichier cité : `application/json`,
      // `/api/...`, ou un nom que le dossier cite justement parce qu'il manque (`SECURITY.md`).
      if (
        fichierSeul &&
        !/^(Dockerfile|docker-compose\.yml|\.env[\w.-]*\.example)$/.test(chemin)
      )
        return [];
      if (!fichierSeul && !existsSync(join(REPO, racine))) return [];
      return existsSync(join(REPO, chemin)) ? [] : [code];
    });
    expect(absents).toEqual([]);
  });
});

describe("témoins", () => {
  test("une variable nouvelle dans la colonne « État » serait vue", () => {
    const tableau = [
      "| Flux | État |",
      "|---|---|",
      "| Un flux | **Fermé.** Ouvert par `NOUVEAU_FLUX_URL`, avec `APPRENTISSAGE=coupe` ; `POST`, `REQUEST` et `FALSE` n'en sont pas. |",
      "| Un autre | `VOICE_*`, `EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>`, `a \\| b` |",
    ].join("\n");
    expect([...variables(colonneEtat(tableau).join("\n"))]).toEqual([
      "NOUVEAU_FLUX_URL",
      "APPRENTISSAGE",
      "VOICE_*",
      "EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>",
    ]);
  });

  test("la colonne « Flux » ne compte pas", () => {
    expect(
      colonneEtat("| Flux | État |\n|---|---|\n| `SEULE_ICI` | rien |"),
    ).toEqual([" rien "]);
  });

  test("une section s'arrête au titre suivant de même niveau, pas à un # dans un bloc de code", () => {
    const page = [
      "## Avant",
      "## Cible",
      "texte",
      "```sh",
      "## commentaire",
      "```",
      "### Sous-partie",
      "suite",
      "## Après",
    ].join("\n");
    expect(section(page, "Cible")).toBe(
      [
        "## Cible",
        "texte",
        "```sh",
        "## commentaire",
        "```",
        "### Sous-partie",
        "suite",
      ].join("\n"),
    );
  });

  test("les ancres sont celles de GitHub", () => {
    expect(ancre("Ce qu'un collègue IA peut faire")).toBe(
      "ce-quun-collègue-ia-peut-faire",
    );
    expect(ancre("2. Matrice des flux")).toBe("2-matrice-des-flux");
    expect(ancre("Sortie réseau des ordinateurs, fermée par le réseau")).toBe(
      "sortie-réseau-des-ordinateurs-fermée-par-le-réseau",
    );
  });
});
