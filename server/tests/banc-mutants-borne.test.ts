// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354) : les deux règles communes des bancs de mutants.
 *
 * - **Un mutant qui ne s'applique pas arrête le banc, avant toute suite** : texte absent ou en double,
 *   mutant qui ne change rien, mesuré ou non (`textesQuiNeSAppliquentPas`, `verifierLesTextes`).
 * - **Chaque suite a une borne** (`lancerSuite`) : une suite qui ne rend plus la main, par une boucle
 *   synchrone ou une boucle de microtâches que le `--timeout` de bun 1.4.3 n'arrête pas, est arrêtée
 *   avec son groupe, petit-enfant compris. Le mutant compte alors comme tué ; sans mutant, le banc
 *   échoue.
 *
 * Les cas de bout en bout lancent les pilotes de `fixtures/banc-mutants/` au lieu d'importer le banc,
 * qui pose ses écouteurs de signaux à l'import. `BANC_BORNE_MS` y ramène la borne à quelques
 * secondes.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BORNE_MINIMALE_MS,
  borneDuLancement,
  textesQuiNeSAppliquentPas,
} from "../scripts/support/banc";

const FIXTURES = join(import.meta.dir, "fixtures", "banc-mutants");
const BORNE_DE_TEST_MS = 3_000;

let dossiers: string[] = [];
let marques: string[] = [];

/** Les pid des petits-enfants qu'une suite a notés dans sa marque. */
function petitsEnfants(marque: string): number[] {
  if (!existsSync(marque)) return [];
  return readFileSync(marque, "utf8")
    .split("\n")
    .filter((ligne) => ligne.startsWith("petit "))
    .map((ligne) => Number(ligne.slice("petit ".length)));
}

function vivant(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

afterEach(() => {
  for (const marque of marques)
    for (const pid of petitsEnfants(marque)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Déjà arrêté : c'est ce que le test vérifie.
      }
    }
  for (const dossier of dossiers)
    rmSync(dossier, { recursive: true, force: true });
  dossiers = [];
  marques = [];
});

function dossierDeTest(): string {
  const dossier = mkdtempSync(join(tmpdir(), "banc-mutants-borne-"));
  dossiers.push(dossier);
  return dossier;
}

/** Un fichier à muter, avec ce contenu. */
function fichier(contenu: string, nom = "cible.txt"): string {
  const chemin = join(dossierDeTest(), nom);
  writeFileSync(chemin, contenu);
  return chemin;
}

async function piloter(
  pilote: string,
  env: Record<string, string>,
): Promise<{ code: number | null; sortie: string; erreurs: string }> {
  const environnement: Record<string, string | undefined> = {
    ...process.env,
    BANC_BORNE_MS: String(BORNE_DE_TEST_MS),
    ...env,
  };
  // Sans base : le second mutant de `textes.ts` n'est pas mesuré.
  delete environnement.TEST_DATABASE_URL;
  const enfant = Bun.spawn([process.execPath, join(FIXTURES, pilote)], {
    env: environnement,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [sortie, erreurs] = await Promise.all([
    new Response(enfant.stdout).text(),
    new Response(enfant.stderr).text(),
  ]);
  await enfant.exited;
  return { code: enfant.exitCode, sortie, erreurs };
}

describe("un mutant qui ne s'applique pas est vu avant toute suite (#354)", () => {
  test("texte absent, texte en double, mutant sans effet : chacun est nommé", () => {
    const chemin = fichier("un deux deux trois\n");
    const absent = join(dossierDeTest(), "absent.ts");
    expect(
      textesQuiNeSAppliquentPas([
        { nom: "bon", chemin, edits: [["un", "UN"]] },
        { nom: "absent", chemin, edits: [["quatre", "QUATRE"]] },
        { nom: "double", chemin, edits: [["deux", "DEUX"]] },
        { nom: "sans effet", chemin, edits: [["trois", "trois"]] },
        { nom: "fichier", chemin: absent, edits: [["un", "UN"]] },
      ]),
    ).toEqual([
      expect.stringMatching(/^absent : le texte à muter apparaît 0 fois/),
      expect.stringMatching(/^double : le texte à muter apparaît 2 fois/),
      "sans effet : le mutant ne change rien.",
      `fichier : ${absent} ne se lit pas.`,
    ]);
  });

  test("les remplacements s'enchaînent, et une copie en CRLF est lue avec ses fins de ligne", () => {
    const crlf = fichier("un\r\ndeux\r\n");
    expect(
      textesQuiNeSAppliquentPas([
        // Le second remplacement cherche dans ce que le premier a laissé.
        {
          nom: "enchaîné",
          chemin: crlf,
          edits: [
            ["un\ndeux", "trois\nquatre"],
            ["trois", "cinq"],
          ],
        },
        // `$&` reste tel quel : le remplacement passe par une fonction.
        { nom: "dollar", chemin: crlf, edits: [["deux", "$&"]] },
      ]),
    ).toEqual([]);
  });

  test("un banc s'arrête sur le texte d'un mutant non mesuré, sans lancer de suite", async () => {
    const cible = fichier("intact");
    const marque = join(dossierDeTest(), "marque.txt");
    marques.push(marque);

    const banc = await piloter("textes.ts", {
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.code).toBe(1);
    expect(banc.erreurs).toContain(
      "2. un mutant dont le texte n'est plus dans le code : le texte à muter apparaît 0 fois",
    );
    expect(banc.erreurs).toContain("banc arrêté avant toute suite");
    // Aucune suite n'a tourné, pas même sans mutant.
    expect(existsSync(marque)).toBe(false);
    expect(readFileSync(cible, "utf8")).toBe("intact");
  }, 60_000);
});

describe("chaque suite a une borne, et un délai dépassé compte comme tué (#354)", () => {
  test("la borne : BANC_BORNE_MS d'abord, sinon dix minutes ou dix fois la durée sans mutant", () => {
    expect(borneDuLancement(undefined, { BANC_BORNE_MS: "2500" })).toBe(2500);
    expect(borneDuLancement(undefined, {})).toBe(BORNE_MINIMALE_MS);
    expect(borneDuLancement(5_000, {})).toBe(BORNE_MINIMALE_MS);
    expect(borneDuLancement(120_000, {})).toBe(1_200_000);
    // Une valeur qui ne se lit pas est ignorée.
    expect(borneDuLancement(undefined, { BANC_BORNE_MS: "vite" })).toBe(
      BORNE_MINIMALE_MS,
    );
  });

  test("boucle synchrone et boucle de microtâches : tuées par le délai, groupe arrêté, fichier rendu", async () => {
    const cible = fichier("intact");
    const marque = join(dossierDeTest(), "marque.txt");
    marques.push(marque);

    const debut = Date.now();
    const banc = await piloter("borne.ts", {
      BANC_CAS: "mutants",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect({
      code: banc.code,
      erreurs: banc.code === 0 ? "" : banc.erreurs,
    }).toEqual({
      code: 0,
      erreurs: "",
    });
    expect(banc.sortie).toMatch(
      /tué +1\. \[borne\] la suite tourne dans une boucle synchrone \(délai\)/,
    );
    expect(banc.sortie).toMatch(
      /tué +2\. \[borne\] la suite tourne dans une boucle de microtâches \(délai\)/,
    );
    expect(banc.sortie).toContain("2/2 mutants tués.");
    expect(banc.erreurs).toContain("borne de 3 s atteinte");
    // Deux bornes et trois passages, loin des dix minutes.
    expect(Date.now() - debut).toBeLessThan(45_000);
    expect(readFileSync(cible, "utf8")).toBe("intact");

    // Les petits-enfants que chaque suite avait lancés sont arrêtés avec elle.
    const petits = petitsEnfants(marque);
    expect(petits).toHaveLength(2);
    const limite = Date.now() + 5_000;
    while (petits.some(vivant) && Date.now() < limite) await Bun.sleep(50);
    expect(petits.filter(vivant)).toEqual([]);
  }, 60_000);

  test("une suite qui dépasse sa borne sans mutant fait échouer le banc", async () => {
    const cible = fichier("boucle synchrone");
    const marque = join(dossierDeTest(), "marque.txt");
    marques.push(marque);

    const banc = await piloter("borne.ts", {
      BANC_CAS: "sans-mutant",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.code).toBe(1);
    expect(banc.erreurs).toContain("échoue sans mutant : rien à mesurer.");
    expect(banc.sortie).not.toMatch(/tué|SURVIT/);
  }, 60_000);

  test("le lanceur des bancs qui lancent leurs suites eux-mêmes rend un échec à la borne", async () => {
    const cible = fichier("boucle de microtâches");
    const marque = join(dossierDeTest(), "marque.txt");
    marques.push(marque);

    const banc = await piloter("borne.ts", {
      BANC_CAS: "lanceur",
      BANC_CIBLE: cible,
      BANC_MARQUE: marque,
    });

    expect(banc.code).toBe(0);
    expect(JSON.parse(banc.sortie.trim())).toEqual({
      ok: false,
      borneAtteinte: true,
    });
  }, 60_000);
});
