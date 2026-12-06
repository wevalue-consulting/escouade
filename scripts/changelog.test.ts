// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Le vrai script, lancé comme le lance la session de pilotage, sur un dépôt temporaire (#216).

const script = resolve(dirname(fileURLToPath(import.meta.url)), "changelog.ts");
const depot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const JOURNAL = `# Journal des versions

## Escouade

Les évolutions d'Escouade.

- **Lot 1** : une entrée déjà publiée.

## Historique d'OpenBot jusqu'à la v1.0.3 (en anglais, conservé tel quel)

## 1.0.3

- The OpenMuse skin is now called OpenFuse.
`;

const dossiers: string[] = [];
afterEach(() => {
  for (const d of dossiers.splice(0))
    rmSync(d, { recursive: true, force: true });
});

function lancer(racine: string, ...options: string[]) {
  const proc = Bun.spawnSync(["bun", script, ...options], {
    cwd: racine,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: proc.exitCode,
    sortie: proc.stdout.toString(),
    erreur: proc.stderr.toString(),
  };
}

/** Un dépôt temporaire au journal scellé, avec ces entrées dans `changelog.d/`. */
function preparer(entrees: Record<string, string> = {}) {
  const racine = mkdtempSync(join(tmpdir(), "i216-changelog-"));
  dossiers.push(racine);
  writeFileSync(join(racine, "CHANGELOG.md"), JOURNAL);
  expect(lancer(racine, "--sceller").code).toBe(0);
  mkdirSync(join(racine, "changelog.d"));
  writeFileSync(join(racine, "changelog.d", "README.md"), "# changelog.d\n");
  for (const [nom, texte] of Object.entries(entrees)) {
    writeFileSync(join(racine, "changelog.d", nom), texte);
  }
  return racine;
}

const lire = (racine: string) =>
  readFileSync(join(racine, "CHANGELOG.md"), "utf8");
const fichiers = (racine: string) =>
  readdirSync(join(racine, "changelog.d")).sort();

describe("assembler changelog.d dans CHANGELOG.md", () => {
  test("les entrées vont à la fin de la section Escouade, par numéro d'issue, puis sont retirées", () => {
    const racine = preparer({
      "217.md":
        "- **Validations** (#217) : un partage refusé.\n  Suite de l'entrée.\n",
      "31.md": "- **Lot 3** (#31) : retrait.\n",
      "190.md": "- **Conversations** (#190, spec 12) : relues en base.\n",
    });
    const r = lancer(racine);
    expect(r.erreur).toBe("");
    expect(r.code).toBe(0);
    expect(r.sortie).toContain("3 entrée(s) ajoutée(s) (#31, #190, #217)");

    const journal = lire(racine);
    const section = journal.slice(
      journal.indexOf("## Escouade"),
      journal.indexOf("## Historique"),
    );
    const lot1 = section.indexOf("- **Lot 1**");
    const i31 = section.indexOf("(#31)");
    const i190 = section.indexOf("(#190");
    const i217 = section.indexOf("(#217)");
    expect(lot1).toBeGreaterThan(0);
    expect(lot1 < i31 && i31 < i190 && i190 < i217).toBe(true);
    expect(section).toContain(
      "(#217) : un partage refusé.\n  Suite de l'entrée.\n",
    );
    // La liste ne se coupe pas : pas de ligne vide entre les entrées.
    expect(section).toContain(
      "- **Lot 1** : une entrée déjà publiée.\n- **Lot 3**",
    );
    // La section suivante reste à sa place, séparée par une ligne vide, et n'est pas touchée.
    expect(journal).toContain(
      "-->\n\n## Historique d'OpenBot jusqu'à la v1.0.3 (en anglais, conservé tel quel)\n\n## 1.0.3\n\n- The OpenMuse skin is now called OpenFuse.\n",
    );
    expect(fichiers(racine)).toEqual(["README.md"]);
    expect(lancer(racine, "--verifier").code).toBe(0);
  });

  test("l'en-tête de licence d'une entrée ne va pas au journal", () => {
    const racine = preparer({
      "216.md":
        "<!-- SPDX-License-Identifier: EUPL-1.2 -->\n<!-- Copyright (c) 2026 WeValue Consulting -->\n\n- **Journal** (#216) : une entrée par fichier.\n",
    });
    expect(lancer(racine).code).toBe(0);
    const journal = lire(racine);
    expect(journal).toContain(
      "- **Lot 1** : une entrée déjà publiée.\n- **Journal** (#216) : une entrée par fichier.\n",
    );
    expect(journal).not.toContain("SPDX");
  });

  test("relancé, il ne change rien ; une entrée déjà assemblée n'est pas ajoutée deux fois", () => {
    const entree = "- **Journal** (#216) : une entrée par fichier.\n";
    const racine = preparer({ "216.md": entree });
    expect(lancer(racine).code).toBe(0);
    const apres = lire(racine);

    const encore = lancer(racine);
    expect(encore.code).toBe(0);
    expect(encore.sortie).toContain("Rien à assembler");
    expect(lire(racine)).toBe(apres);

    // Un passage interrompu après l'écriture du journal, avant le retrait des fichiers.
    writeFileSync(join(racine, "changelog.d", "216.md"), entree);
    const reprise = lancer(racine);
    expect(reprise.code).toBe(0);
    expect(reprise.sortie).toContain("1 déjà présente(s)");
    expect(lire(racine)).toBe(apres);
    expect(fichiers(racine)).toEqual(["README.md"]);
  });

  test("sans dossier changelog.d, il n'y a rien à assembler", () => {
    const racine = preparer();
    rmSync(join(racine, "changelog.d"), { recursive: true });
    const avant = lire(racine);
    const r = lancer(racine);
    expect(r.code).toBe(0);
    expect(lire(racine)).toBe(avant);
  });
});

test("une entrée qui n'est que le début d'une entrée publiée n'est pas prise pour elle", () => {
  const racine = preparer();
  writeFileSync(
    join(racine, "CHANGELOG.md"),
    JOURNAL.replace(
      "- **Lot 1** : une entrée déjà publiée.\n",
      "- **Lot 1** : une entrée déjà publiée.\n- **A** (#5) : a.\n  suite.\n",
    ),
  );
  expect(lancer(racine, "--sceller").code).toBe(0);
  writeFileSync(join(racine, "changelog.d", "5.md"), "- **A** (#5) : a.\n");
  const r = lancer(racine);
  expect(r.code).toBe(0);
  expect(r.sortie).toContain("1 entrée(s) ajoutée(s) (#5)");
  expect(lire(racine)).toContain(
    "- **A** (#5) : a.\n  suite.\n- **A** (#5) : a.\n\n<!--",
  );
});

describe("un fichier mal formé fait tout refuser, sans rien changer", () => {
  const bonne = "- **Bonne** (#100) : une entrée correcte.\n";
  const cas: [string, string, string, string][] = [
    [
      "un nom sans numéro d'issue",
      "journal.md",
      "- **X** (#1) : texte.\n",
      "nom attendu",
    ],
    [
      "un nom avec un sujet",
      "216-journal.md",
      "- **X** (#216) : texte.\n",
      "nom attendu",
    ],
    ["un autre format", "216.txt", "- **X** (#216) : texte.\n", "nom attendu"],
    ["un fichier vide", "216.md", "\n\n", "vide"],
    [
      "un texte qui n'est pas un point de liste",
      "216.md",
      "**X** (#216) : texte.\n",
      "commence par « - »",
    ],
    ["un titre", "216.md", "## Nouveautés (#216)\n", "commence par « - »"],
    [
      "une entrée qui ne cite pas son issue",
      "216.md",
      "- **X** (#21) : texte.\n",
      "« (#216) »",
    ],
    [
      "une entrée qui cite une autre issue",
      "216.md",
      "- **X** (#2160) : texte.\n",
      "« (#216) »",
    ],
    [
      "une ligne vide au milieu",
      "216.md",
      "- **X** (#216) : texte.\n\n  suite.\n",
      "pas de ligne vide",
    ],
    [
      "une suite non indentée",
      "216.md",
      "- **X** (#216) : texte.\nsuite.\n",
      "indentée",
    ],
    [
      "un commentaire dans le texte",
      "216.md",
      "- **X** (#216) : texte.\n  <!-- note -->\n",
      "commentaire",
    ],
    [
      "un espace en fin de ligne",
      "216.md",
      "- **X** (#216) : texte. \n",
      "espace en fin",
    ],
  ];
  for (const [quoi, nom, texte, motif] of cas) {
    test(quoi, () => {
      const racine = preparer({ "100.md": bonne, [nom]: texte });
      const avant = lire(racine);
      const r = lancer(racine);
      expect(r.code).toBe(1);
      expect(r.erreur).toContain(`changelog.d/${nom}`);
      expect(r.erreur).toContain(motif);
      expect(lire(racine)).toBe(avant);
      expect(fichiers(racine)).toEqual(["100.md", nom, "README.md"].sort());
      expect(lancer(racine, "--verifier").code).toBe(1);
    });
  }

  test("un dossier dans changelog.d", () => {
    const racine = preparer({ "100.md": bonne });
    mkdirSync(join(racine, "changelog.d", "216"));
    const avant = lire(racine);
    const r = lancer(racine);
    expect(r.code).toBe(1);
    expect(r.erreur).toContain("changelog.d/216");
    expect(lire(racine)).toBe(avant);
    expect(existsSync(join(racine, "changelog.d", "100.md"))).toBe(true);
  });
});

describe("une entrée écrite à la main dans CHANGELOG.md est refusée", () => {
  test("une ligne ajoutée dans la section rend l'empreinte fausse", () => {
    const racine = preparer({ "100.md": "- **Bonne** (#100) : texte.\n" });
    const journal = lire(racine).replace(
      "- **Lot 1** : une entrée déjà publiée.\n",
      "- **Lot 1** : une entrée déjà publiée.\n- **À la main** (#300) : texte.\n",
    );
    writeFileSync(join(racine, "CHANGELOG.md"), journal);

    for (const options of [["--verifier"], []]) {
      const r = lancer(racine, ...options);
      expect(r.code).toBe(1);
      expect(r.erreur).toContain("modifiée à la main");
      expect(r.erreur).toContain(
        "déplacez votre entrée dans changelog.d/<issue>.md",
      );
      // Le message ne tend pas la commande qui ferait passer la suite sans déplacer l'entrée.
      expect(r.erreur).not.toContain("--sceller");
    }
    expect(lire(racine)).toBe(journal);
    expect(existsSync(join(racine, "changelog.d", "100.md"))).toBe(true);

    // Une correction voulue se scelle, et l'assemblage repart.
    expect(lancer(racine, "--sceller").code).toBe(0);
    expect(lancer(racine, "--verifier").code).toBe(0);
    expect(lancer(racine).code).toBe(0);
    expect(lire(racine)).toContain("(#300) : texte.\n- **Bonne** (#100)");
  });

  test("une ligne ajoutée après l'empreinte est refusée aussi", () => {
    const racine = preparer();
    const journal = lire(racine).replace(
      "-->\n\n## Historique",
      "-->\n- **Après** (#300) : texte.\n\n## Historique",
    );
    writeFileSync(join(racine, "CHANGELOG.md"), journal);
    const r = lancer(racine, "--verifier");
    expect(r.code).toBe(1);
    expect(r.erreur).toContain("n'est plus sa dernière ligne");
  });

  test("une section sans empreinte est refusée, jusqu'à ce qu'on la scelle", () => {
    const racine = preparer();
    writeFileSync(join(racine, "CHANGELOG.md"), JOURNAL);
    const r = lancer(racine, "--verifier");
    expect(r.code).toBe(1);
    expect(r.erreur).toContain("changelog.d/README.md");
    expect(lire(racine)).toBe(JOURNAL);
  });

  test("un journal sans section Escouade, ou absent, est refusé", () => {
    const racine = preparer();
    writeFileSync(join(racine, "CHANGELOG.md"), "# Journal\n\n## Autre\n");
    expect(lancer(racine, "--verifier").erreur).toContain(
      "« ## Escouade » est introuvable",
    );
    rmSync(join(racine, "CHANGELOG.md"));
    const r = lancer(racine);
    expect(r.code).toBe(1);
    expect(r.erreur).toContain("racine du dépôt");
  });

  test("une option inconnue est refusée", () => {
    const racine = preparer();
    expect(lancer(racine, "--verifie").code).toBe(2);
  });
});

test("le dépôt : chaque fichier de changelog.d porte un numéro d'issue, et la section Escouade de CHANGELOG.md n'a pas été écrite à la main", () => {
  const r = lancer(depot, "--verifier");
  expect(r.erreur).toBe("");
  expect(r.code).toBe(0);
});
