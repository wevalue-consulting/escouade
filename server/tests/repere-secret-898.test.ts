// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#898) : les textes qui rendaient le masque des secrets quadratique, ou qu'il repassait
 * huit fois. `hidesSecret` lance le masque avant chaque carte : un texte de 200 000 caractères la
 * retenait jusqu'à 45 s. Chaque texte piège pousse une règle à bout ; il se masque et se refuse en
 * moins de 150 ms, masque idempotent et refus d'accord avec lui. Les mutants 680 et suivants de
 * `mutants-vigilance.ts` rendent chaque règle quadratique de nouveau, ou rendent au masque ses huit
 * passages : chacun fait échouer au moins une de ces gardes. Les blocs YAML, que le masque lit
 * désormais ligne à ligne sans les relire, gardent leur secret masqué.
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";
import { tempsProcesseur } from "./support/temps-processeur";

/** `morceau` répété sur `taille` caractères environ. */
const repete = (morceau: string, taille: number) =>
  morceau.repeat(Math.ceil(taille / morceau.length));
/** `ouvre` répété, puis autant de `ferme`, en un seul mot, sur `taille` caractères environ. */
const imbrique = (ouvre: string, ferme: string, taille: number) => {
  const fois = Math.ceil(taille / (ouvre.length + ferme.length));
  return ouvre.repeat(fois) + ferme.repeat(fois);
};
/** Une queue que chaque passage du masque ne referme qu'en partie : le texte ne se stabilise pas. */
const QUEUE_INSTABLE = `\ncurl ${'-u`") '.repeat(20)}`;

/** Le temps processeur du masque puis du refus, en ms. */
const masqueEtRefus = (texte: string) => {
  let une = "";
  let refus = false;
  const ms = tempsProcesseur(() => {
    une = maskSecretsInText(texte);
    refus = hidesSecret({ command: texte });
  });
  return { une, refus, ms };
};

describe("le masque reste linéaire sur les textes pièges de #898", () => {
  test.each<[string, (taille: number) => string]>([
    // Le nom d'un secret, puis des espaces sans séparateur : l'expression des noms relisait les
    // espaces à chaque essai du type d'une déclaration en Go (45 s sur main).
    ['"password" puis des espaces', (n) => `"password"${" ".repeat(n - 10)}`],
    ["pw puis des tabulations", (n) => `pw${"\t".repeat(n - 2)}`],
    // Une valeur d'option imbriquée dans un seul mot : chaque niveau relisait la fin du mot (4 s,
    // 1,6 s et 3 s sur main).
    ["curl -u$(-u$(…x)x)", (n) => `curl ${imbrique("-u$(", "x)", n)}`],
    [
      "curl --user=$(--user=$(…))",
      (n) => `curl ${imbrique("--user=$(", ")", n)}`,
    ],
    ['curl -u"$(-u"$(…)")"', (n) => `curl ${imbrique('-u"$(', ')"', n)}`],
    // Chaque `eyJ` d'un même morceau relisait le morceau jusqu'à sa fin (1,3 s sur main).
    ["eyJ- répété", (n) => repete("eyJ-", n)],
    // Un long retrait relu à chaque `token: |` de la ligne (4,6 s sur main).
    [
      "token: | répété après un long retrait",
      (n) => " ".repeat((3 * n) / 4) + repete("token: | ", n / 4),
    ],
    // Chaque bloc YAML jamais fermé relisait toutes les lignes vides qui le suivent (2,4 s sur
    // main) : la ligne du nom, commencée par un retour chariot, est vide elle aussi.
    [
      "\\rtoken: | puis 50 lignes vides",
      (n) => repete(`\rtoken: |\n${"\n".repeat(50)}`, n),
    ],
    // La ponctuation de fin d'une valeur dans une phrase, relue depuis chacun de ses signes (14 s
    // sur main).
    [
      'une phrase puis des ")',
      (n) => `the password is ${repete(')"', n - 17)}x`,
    ],
    // Un texte qui ne se stabilise pas faisait huit passages entiers (revue de la PR 910) : 94 et
    // 155 ms de masque.
    ['-u`") répété', (n) => `curl ${repete('-u`") ', n - 5)}`],
    [
      "curl -u$(-u$(…x)x) puis une queue instable",
      (n) =>
        `curl ${imbrique("-u$(", "x)", n - 5 - QUEUE_INSTABLE.length)}${QUEUE_INSTABLE}`,
    ],
    // L'expression des noms essayait jusqu'à cent fins de nom à chaque `pw` : 48 ms par passage,
    // et 364 ms de masque derrière une queue instable.
    [
      "pw répété puis une queue instable",
      (n) => repete("pw", n - QUEUE_INSTABLE.length) + QUEUE_INSTABLE,
    ],
    [
      "pw répété puis password=hunter2",
      (n) => `${repete("pw", n - 17)}\npassword=hunter2`,
    ],
    // Chaque niveau d'un mot imbriqué sans `$(` relisait le mot jusqu'à sa fin pour y chercher un
    // `$(`, dès qu'une ligne d'après fait relire ses valeurs : 7 s sur 200 000 caractères (3,6 s
    // sur 40 000 sur main).
    [
      "curl -u`-u`…`` puis une queue instable",
      (n) =>
        `curl ${imbrique("-u`", "`", n - 5 - QUEUE_INSTABLE.length)}${QUEUE_INSTABLE}`,
    ],
  ])(
    "%s : 200 000 caractères masqués et refusés en moins de 150 ms",
    (_piege, fabrique) => {
      // D'abord 50 000 caractères : un masque quadratique y échoue vite, sans attendre les 200 000.
      // Chaque taille se mesure deux fois, et compte la meilleure : la première mesure paie la
      // compilation du code et le ramasse-miettes, pas le masque.
      const court = fabrique(50_000);
      expect(
        Math.min(masqueEtRefus(court).ms, masqueEtRefus(court).ms),
      ).toBeLessThan(150);
      const texte = fabrique(200_000);
      expect(texte.length).toBeGreaterThanOrEqual(199_900);
      const { une, refus, ms } = masqueEtRefus(texte);
      expect(Math.min(ms, masqueEtRefus(texte).ms)).toBeLessThan(150);
      expect(refus).toBe(une !== texte);
      expect(maskSecretsInText(une)).toBe(une);
    },
  );

  // Un long texte n'a qu'un passage : une règle qui relit son texte n'y coûte plus que ce passage,
  // et 200 000 caractères ne suffisent plus à la trahir. `pw` répété (l'expression qui essayait cent
  // fins de nom : 48 ms par passage sur 200 000 caractères) et un mot imbriqué (la commande relue à
  // chaque niveau : 73 ms sur 200 000) se mesurent donc aussi plus long, où le coût d'une relecture
  // passe 150 ms.
  test.each([
    [
      "pw répété puis une queue instable",
      400_000,
      (n: number) => repete("pw", n - QUEUE_INSTABLE.length) + QUEUE_INSTABLE,
    ],
    [
      "pw répété puis password=hunter2",
      400_000,
      (n: number) => `${repete("pw", n - 17)}\npassword=hunter2`,
    ],
    [
      "curl -u$(-u$(…x)x)",
      300_000,
      (n: number) => `curl ${imbrique("-u$(", "x)", n)}`,
    ],
    [
      'curl -u"$(-u"$(…)")"',
      300_000,
      (n: number) => `curl ${imbrique('-u"$(', ')"', n)}`,
    ],
  ])(
    "%s : %d caractères masqués et refusés en moins de 150 ms",
    (_piege, taille, fabrique) => {
      const texte = fabrique(taille);
      const { une, refus, ms } = masqueEtRefus(texte);
      expect(Math.min(ms, masqueEtRefus(texte).ms)).toBeLessThan(150);
      expect(refus).toBe(une !== texte);
    },
  );

  test("un long texte a moins de passages : ce qui ne s'y stabilise pas est masqué en entier, et refusé", () => {
    // 100 000 caractères : trois passages. Un texte qui se stabilise en deux garde ce qui n'est pas
    // secret ; un texte qui ne se stabilise pas est masqué en entier.
    const stable = `${repete("pw", 99_983)}\npassword=hunter2`;
    expect(maskSecretsInText(stable)).toBe(
      `${repete("pw", 99_983)}\npassword=[private value]`,
    );
    const instable = `curl ${repete('-u`") ', 99_995)}`;
    expect(maskSecretsInText(instable)).toBe("[private value]");
    expect(hidesSecret({ command: instable })).toBe(true);
    // Au-delà de 150 000 caractères, un seul passage : le texte qu'il change est masqué en entier,
    // et refusé ; celui qu'il laisse tel quel est rendu tel quel.
    const long = `${repete("pw", 199_983)}\npassword=hunter2`;
    expect(maskSecretsInText(long)).toBe("[private value]");
    expect(hidesSecret({ command: long })).toBe(true);
    const sansSecret = `${repete("ls -la ", 199_990)}\necho ok`;
    expect(maskSecretsInText(sansSecret)).toBe(sansSecret);
    expect(hidesSecret({ command: sansSecret })).toBe(false);
  });
});

describe("un bloc YAML lu ligne à ligne garde son secret masqué", () => {
  // Revue de la PR 910 : les suites n'avaient qu'un bloc en première ligne, sans ligne vide. Un
  // nom plus bas, en retrait, ou un bloc coupé d'une ligne vide en `\n` ou en `\r\n` tiennent
  // chaque lecture de `lignesDuTexte`.
  test.each([
    [
      "user: admin\npassword: |\n  hunter2\n  zz844abc\nnext: 1",
      "user: admin\npassword: [private value]\nnext: 1",
    ],
    [
      "db:\n  password: |\n    hunter2\n    zz844abc\n  host: x",
      "db:\n  password: [private value]\n  host: x",
    ],
    [
      "password: |\n  hunter2\n\n  zz844abc\nuser: admin",
      "password: [private value]\nuser: admin",
    ],
    [
      "password: |\r\n  hunter2\r\n\r\n  zz844abc\r\nuser: admin",
      "password: [private value]\nuser: admin",
    ],
    [
      "db:\r\n  password: >-\r\n    hunter2\r\n   \r\n    zz844abc\r\n  host: x",
      "db:\r\n  password: [private value]\n  host: x",
    ],
    [
      "user: admin\n  password: |\n    hunter2\n\n    zz844abc\n  next: 1\nend: 2",
      "user: admin\n  password: [private value]\n  next: 1\nend: 2",
    ],
  ])("%j", (texte, masque) => {
    expect(maskSecretsInText(texte)).toBe(masque);
    expect(hidesSecret({ command: texte })).toBe(true);
  });
});
