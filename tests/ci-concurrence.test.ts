// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * Escouade (#1369) : le groupe de concurrence de `.github/workflows/ci.yml`, évalué pour de bon.
 *
 * GitHub ne tient qu'un passage en attente par groupe : un passage qui arrive quand un autre attend
 * déjà annule celui-ci et prend sa place (option `queue`, `single` par défaut,
 * https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
 * Le comportement de chaque événement se lit donc à deux valeurs : le nom de son groupe, et
 * `cancel-in-progress`. Ce fichier les calcule à partir des expressions écrites dans `ci.yml`, avec
 * les règles des expressions de GitHub (`&&` et `||` rendent un opérande, chaînes comparées sans
 * tenir compte de la casse), et vérifie :
 * - sur une PR, un groupe par PR, et un push plus récent annule le passage en cours ;
 * - sur main, un seul groupe pour tous les push, sans rien annuler en cours : le passage qui tourne
 *   va au bout, un seul attend, ceux du milieu tombent ;
 * - le commit d'un journal des versions, la nuit, `workflow_dispatch` et la file de fusion
 *   (`merge_group`, #1371) : un groupe par passage, que rien n'annule ;
 * - le titre du journal que lit l'expression est celui que le CLAUDE.md lui donne.
 */

type Workflow = {
  concurrency: {
    group: unknown;
    "cancel-in-progress": unknown;
    queue?: unknown;
  };
};

const racine = join(import.meta.dir, "..");
const ci = Bun.YAML.parse(
  readFileSync(join(racine, ".github/workflows/ci.yml"), "utf8"),
) as Workflow;

type Valeur = string | number | boolean | null;
type Contexte = Record<string, Valeur>;

/** Les jetons d'une expression : chaînes, nombres, noms pointés, opérateurs et ponctuation. */
function jetons(source: string): string[] {
  const motif =
    /^\s*('(?:[^']|'')*'|\d+|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*|==|!=|&&|\|\||[!(),])/;
  const sortie: string[] = [];
  let reste = source;
  while (reste.trim() !== "") {
    const trouve = reste.match(motif);
    if (!trouve) throw new Error(`Jeton illisible : ${reste}`);
    sortie.push(trouve[1] as string);
    reste = reste.slice(trouve[0].length);
  }
  return sortie;
}

const vrai = (v: Valeur) => !(v === false || v === 0 || v === "" || v === null);
const egal = (a: Valeur, b: Valeur) =>
  typeof a === "string" && typeof b === "string"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;

/**
 * Évalue une expression de GitHub Actions réduite à ce qu'écrit `ci.yml` : `||`, `&&`, `!`, `==`,
 * `!=`, parenthèses, chaînes, nombres, `true`, `false`, `null`, contextes pointés et `startsWith`.
 * Un nom ou une fonction qu'elle ne connaît pas fait échouer le test, au lieu de valoir `null` en
 * silence.
 */
function evaluer(expression: string, contexte: Contexte): Valeur {
  const liste = jetons(expression);
  let i = 0;
  const lire = () => liste[i++];
  const voir = () => liste[i];
  const attendre = (jeton: string) => {
    if (lire() !== jeton)
      throw new Error(`« ${jeton} » attendu dans ${expression}`);
  };
  const ou = (): Valeur => {
    let gauche = et();
    while (voir() === "||") {
      lire();
      const droite = et();
      gauche = vrai(gauche) ? gauche : droite;
    }
    return gauche;
  };
  const et = (): Valeur => {
    let gauche = comparaison();
    while (voir() === "&&") {
      lire();
      const droite = comparaison();
      gauche = vrai(gauche) ? droite : gauche;
    }
    return gauche;
  };
  // Comme chez GitHub, `!` lie plus fort que `==` : `!a == b` vaut `(!a) == b`.
  const comparaison = (): Valeur => {
    const gauche = non();
    if (voir() === "==" || voir() === "!=") {
      const operateur = lire();
      const droite = non();
      return operateur === "==" ? egal(gauche, droite) : !egal(gauche, droite);
    }
    return gauche;
  };
  const non = (): Valeur => {
    if (voir() === "!") {
      lire();
      return !vrai(non());
    }
    return primaire();
  };
  const primaire = (): Valeur => {
    const jeton = lire();
    if (jeton === undefined)
      throw new Error(`Expression incomplète : ${expression}`);
    if (jeton === "(") {
      const valeur = ou();
      attendre(")");
      return valeur;
    }
    if (jeton.startsWith("'")) return jeton.slice(1, -1).replaceAll("''", "'");
    if (/^\d+$/.test(jeton)) return Number(jeton);
    if (jeton === "true") return true;
    if (jeton === "false") return false;
    if (jeton === "null") return null;
    if (voir() === "(") {
      lire();
      const lus: Valeur[] = [ou()];
      while (voir() === ",") {
        lire();
        lus.push(ou());
      }
      attendre(")");
      if (jeton !== "startsWith")
        throw new Error(`Fonction inconnue : ${jeton}`);
      const [texte, debut] = lus;
      return (
        typeof texte === "string" &&
        typeof debut === "string" &&
        texte.toLowerCase().startsWith(debut.toLowerCase())
      );
    }
    if (!(jeton in contexte)) throw new Error(`Contexte inconnu : ${jeton}`);
    return contexte[jeton] as Valeur;
  };
  const valeur = ou();
  if (i !== liste.length) throw new Error(`Reste illisible dans ${expression}`);
  return valeur;
}

/** Une valeur de `ci.yml` où des `${{ … }}` sont remplacés par leur valeur, comme le fait GitHub. */
function interpoler(modele: string, contexte: Contexte): string {
  return modele.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression: string) =>
    String(evaluer(expression, contexte) ?? ""),
  );
}

const TITRE_JOURNAL = (() => {
  const claude = readFileSync(join(racine, "CLAUDE.md"), "utf8");
  const titre = claude.match(
    /startswith\("(Journal des versions : [^"]+)"\)/,
  )?.[1];
  if (!titre)
    throw new Error(
      "Le CLAUDE.md ne donne plus le titre du journal des versions.",
    );
  return titre;
})();

function passage(evenement: {
  event_name: string;
  ref: string;
  run_id: number;
  message?: string | null;
}) {
  const contexte: Contexte = {
    "github.event_name": evenement.event_name,
    "github.ref": evenement.ref,
    "github.run_id": evenement.run_id,
    "github.event.head_commit.message": evenement.message ?? null,
  };
  return {
    groupe: interpoler(String(ci.concurrency.group), contexte),
    annuleEnCours:
      // `String` : un `true` écrit tel quel est un booléen pour le YAML.
      interpoler(String(ci.concurrency["cancel-in-progress"]), contexte) ===
      "true",
  };
}

const fusion = (run_id: number, titre: string) =>
  passage({
    event_name: "push",
    ref: "refs/heads/main",
    run_id,
    message: `${titre} (#1)\n\nCo-Authored-By: Claude <noreply@anthropic.com>`,
  });

describe("le groupe de concurrence de ci.yml (#1369)", () => {
  test("au plus un passage en attente par groupe : `queue` n'est pas posé", () => {
    expect(ci.concurrency.queue).toBeUndefined();
  });

  test("sur une PR, un groupe par PR, et un push plus récent annule le passage en cours", () => {
    const pr = (n: number, run_id: number) =>
      passage({
        event_name: "pull_request",
        ref: `refs/pull/${n}/merge`,
        run_id,
      });
    expect(pr(7, 1)).toEqual({
      groupe: "ci-refs/pull/7/merge",
      annuleEnCours: true,
    });
    expect(pr(7, 2).groupe).toBe(pr(7, 1).groupe);
    expect(pr(8, 3).groupe).not.toBe(pr(7, 1).groupe);
  });

  test("sur main, tous les push partagent un groupe, et rien n'annule le passage en cours", () => {
    const premiere = fusion(10, "Fichiers : un dépôt s'arrête avant la carte");
    const seconde = fusion(11, "Agenda : les disponibilités seules");
    expect(premiere).toEqual({
      groupe: "ci-refs/heads/main",
      annuleEnCours: false,
    });
    expect(seconde).toEqual(premiere);
  });

  test("le commit d'un journal des versions a son propre groupe, que rien n'annule", () => {
    const journal = fusion(12, `${TITRE_JOURNAL}0.2.30`);
    expect(journal).toEqual({ groupe: "ci-12", annuleEnCours: false });
    expect(journal.groupe).not.toBe(fusion(13, "Autre fusion").groupe);
    // Comme `startsWith` de GitHub, la casse ne compte pas ; une mention plus loin dans le message ne
    // suffit pas.
    expect(fusion(14, `${TITRE_JOURNAL.toUpperCase()}0.2.30`).groupe).toBe(
      "ci-14",
    );
    expect(fusion(15, `Retouche du ${TITRE_JOURNAL}0.2.30`).groupe).toBe(
      "ci-refs/heads/main",
    );
  });

  test("un push sans commit de tête lisible reste dans le groupe de main", () => {
    expect(
      passage({
        event_name: "push",
        ref: "refs/heads/main",
        run_id: 16,
        message: null,
      }),
    ).toEqual({ groupe: "ci-refs/heads/main", annuleEnCours: false });
  });

  test("la nuit et `workflow_dispatch` ont chacun leur groupe, que rien n'annule", () => {
    for (const event_name of ["schedule", "workflow_dispatch"]) {
      expect(
        passage({ event_name, ref: "refs/heads/main", run_id: 20 }),
      ).toEqual({
        groupe: "ci-20",
        annuleEnCours: false,
      });
      expect(
        passage({ event_name, ref: "refs/heads/main", run_id: 21 }).groupe,
      ).toBe("ci-21");
    }
  });

  test("un passage de la file de fusion a son propre groupe, que rien n'annule (#1371)", () => {
    const file = (run_id: number) =>
      passage({
        event_name: "merge_group",
        ref: `refs/heads/gh-readonly-queue/main/pr-${run_id}-0123456789abcdef`,
        run_id,
      });
    expect(file(30)).toEqual({ groupe: "ci-30", annuleEnCours: false });
    expect(file(31).groupe).toBe("ci-31");
  });

  test("l'évaluateur lie `!` plus fort que `==`, comme GitHub", () => {
    const contexte = { "github.event_name": "push" };
    // `(!'push') == true` vaut false ; `!('push' == true)` vaudrait true : ce cas sépare les deux
    // priorités, quand `!github.event_name == false` vaut true dans les deux lectures.
    expect(evaluer("!github.event_name == true", contexte)).toBe(false);
    expect(evaluer("!github.event_name == false", contexte)).toBe(true);
    expect(evaluer("!(github.event_name == 'push')", contexte)).toBe(false);
  });

  test("le titre du journal que lit l'expression est celui du CLAUDE.md", () => {
    expect(TITRE_JOURNAL).toBe(
      "Journal des versions : entrées assemblées avant v",
    );
    expect(String(ci.concurrency.group)).toContain(`'${TITRE_JOURNAL}'`);
  });
});
