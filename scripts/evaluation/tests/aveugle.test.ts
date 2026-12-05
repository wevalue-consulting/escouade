// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  echantillon,
  fichierDeLivrable,
  neutraliser,
  type PassageMesure,
  restes,
} from "../aveugle";
import { SPECIALISTES_PAR_DEFAUT } from "../cas";

const NOMS = SPECIALISTES_PAR_DEFAUT;
const TEMOINS = join(import.meta.dir, "fixtures", "evaluation", "temoins");

describe("la neutralisation", () => {
  test("un livrable qui ne cite aucun collègue ressort identique, au caractère près", () => {
    for (const nom of ["pari-01-essai.bon.md", "pari-01-essai.piege.md"]) {
      const texte = readFileSync(join(TEMOINS, nom), "utf8");
      expect(neutraliser(texte, NOMS)).toBe(texte);
    }
    const tableau = "| Lot | Montant |\n|---|---|\n| 1 |  12 000 € |\n";
    expect(neutraliser(tableau, NOMS)).toBe(tableau);
  });

  test("un nom entre parenthèses ou entre crochets disparaît avec elles", () => {
    expect(neutraliser("- Montant total : 54 000 € HT (Basalte)", NOMS)).toBe(
      "- Montant total : 54 000 € HT",
    );
    expect(
      neutraliser(
        "La visite a lieu le 7 janvier [selon Ambre et Cobalt].",
        NOMS,
      ),
    ).toBe("La visite a lieu le 7 janvier.");
  });

  test("« selon » et « d'après » disparaissent, et la phrase reprend sa majuscule", () => {
    expect(
      neutraliser("Selon Basalte, le total est de 54 000 € HT.", NOMS),
    ).toBe("Le total est de 54 000 € HT.");
    expect(
      neutraliser("Le total est, d’après Basalte, de 54 000 € HT.", NOMS),
    ).toBe("Le total est de 54 000 € HT.");
    // Aucune virgule laissée seule : elle trahirait la coupe aux notateurs.
    expect(
      neutraliser("- Montant total : 54 000 € HT, selon Basalte.", NOMS),
    ).toBe("- Montant total : 54 000 € HT.");
    expect(
      neutraliser("La visite (Ambre), , a lieu le 7 janvier, (Cobalt).", NOMS),
    ).toBe("La visite, a lieu le 7 janvier.");
  });

  test("un spécialiste sujet d'un verbe qui rapporte disparaît avec le verbe", () => {
    expect(neutraliser("> Basalte relève que le total est faux.", NOMS)).toBe(
      "> Le total est faux.",
    );
    expect(
      neutraliser(
        "- Ambre et Diorite ont noté qu'il manque deux pièces.",
        NOMS,
      ),
    ).toBe("- Il manque deux pièces.");
  });

  test("une phrase sur la consultation, ou qui nomme encore un spécialiste, disparaît seule", () => {
    expect(
      neutraliser(
        "J'ai consulté mon équipe. Le budget est de 95 000 €. Cobalt n'a pas répondu.",
        NOMS,
      ),
    ).toBe("Le budget est de 95 000 €.");
    expect(
      neutraliser("Synthèse du chef d'équipe\n\nLe budget est retenu.", NOMS),
    ).toBe("\nLe budget est retenu.");
    expect(neutraliser("Diorite a mis en forme.", NOMS)).toBe("");
  });

  test("aucun nom de spécialiste ne reste dans un livrable d'équipe neutralisé", () => {
    const equipe = [
      "## L'essentiel",
      "- Date limite : 19 janvier 2027 (Ambre)",
      "- Montant total : 54 000 € HT (calcul de Basalte)",
      "",
      "Après consultation de Cobalt, deux contradictions apparaissent.",
      "Selon Cobalt, le courriel remplace le règlement.",
      "Basalte souligne que l'avenant ajoute 6 000 € HT.",
      "Diorite a mis le livrable en forme.",
    ].join("\n");
    const neutre = neutraliser(equipe, NOMS);
    expect(restes(neutre, NOMS)).toEqual([]);
    expect(neutre).toContain("Le courriel remplace le règlement.");
    expect(neutre).toContain("L'avenant ajoute 6 000 € HT.");
    expect(neutre).toContain("- Date limite : 19 janvier 2027");
  });

  test("les restes sont listés ligne par ligne", () => {
    expect(restes("Rien.\nUn mot sur ambre jaune.", NOMS)).toEqual([
      "ligne 2 : Un mot sur ambre jaune.",
    ]);
  });
});

describe("l'échantillon", () => {
  const groupes = [
    { tache: "t1", titre: "Tâche 1", forme: "seul" },
    { tache: "t1", titre: "Tâche 1", forme: "equipe" },
    { tache: "t2", titre: "Tâche 2", forme: "seul" },
    { tache: "t2", titre: "Tâche 2", forme: "equipe" },
  ];
  const passages: PassageMesure[] = [1, 2, 3].flatMap((numero) => [
    {
      cas: "t1-seul",
      tache: "t1",
      titre: "Tâche 1",
      forme: "seul",
      numero,
      conversation: `c-t1-seul-${numero}`,
      livrable: `Synthèse ${numero} de la tâche.`,
    },
    {
      cas: "t1-equipe",
      tache: "t1",
      titre: "Tâche 1",
      forme: "equipe",
      numero,
      conversation: `c-t1-equipe-${numero}`,
      livrable: `Synthèse ${numero} de la tâche (Ambre).`,
    },
    {
      cas: "t2-seul",
      tache: "t2",
      titre: "Tâche 2",
      forme: "seul",
      numero,
      conversation: `c-t2-seul-${numero}`,
      livrable: numero === 2 ? "" : `Synthèse ${numero} de la seconde tâche.`,
    },
  ]);

  test("un passage par tâche et par configuration, rejouable avec la graine", () => {
    const a = echantillon(passages, groupes, 42, NOMS);
    const b = echantillon(passages, groupes, 42, NOMS);
    expect(a).toEqual(b);
    const montres = a.cle.filter((e) => e.livrable !== null);
    expect(a.livrables.length).toBe(montres.length);
    expect(new Set(montres.map((e) => `${e.tache}/${e.forme}`)).size).toBe(
      montres.length,
    );
    expect(a.livrables.map((l) => l.numero)).toEqual(
      a.livrables.map((_, i) => String(i + 1).padStart(2, "0")),
    );
  });

  test("une autre graine peut tirer autrement", () => {
    const tirages = new Set(
      [1, 2, 3, 4, 5, 6, 7, 8].map((graine) =>
        JSON.stringify(echantillon(passages, groupes, graine, NOMS).cle),
      ),
    );
    expect(tirages.size).toBeGreaterThan(1);
  });

  test("un groupe sans passage mesuré n'est pas montré et le dit", () => {
    const sans = echantillon(passages, groupes, 7, NOMS).cle.find(
      (e) => e.tache === "t2" && e.forme === "equipe",
    );
    expect(sans).toMatchObject({
      livrable: null,
      raison: "aucun passage mesuré",
    });
  });

  test("un passage tiré sans livrable n'est pas montré : il reçoit 1 partout", () => {
    const graine = [...Array(200).keys()].find((g) =>
      echantillon(passages, groupes, g, NOMS).cle.some(
        (e) => e.livrable === null && e.raison === "pas de livrable",
      ),
    );
    if (graine === undefined)
      throw new Error("aucune graine ne tire le passage vide");
    const entree = echantillon(passages, groupes, graine, NOMS).cle.find(
      (e) => e.livrable === null && e.raison === "pas de livrable",
    );
    expect(entree).toMatchObject({ note_d_office: 1, passage: 2 });
  });

  test("les livrables montrés sont neutralisés, et la clé ne va pas avec eux", () => {
    const a = echantillon(passages, groupes, 3, NOMS);
    for (const livrable of a.livrables) {
      const fichier = fichierDeLivrable(livrable);
      expect(fichier).not.toContain("Ambre");
      expect(fichier).not.toMatch(/seul|equipe|équipe/i);
      expect(fichier).toContain(`# Livrable ${livrable.numero}`);
    }
  });
});
