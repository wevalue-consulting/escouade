// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1568, relevé par la revue de la PR 1545) : une valeur entre guillemets espacés, comme
 * les écrit un traitement de texte français, après un nom de secret et son séparateur. Le masque
 * d'un nom lisait la valeur jusqu'à l'espace et ne prenait que le guillemet ouvrant : « Mot de passe :
 * « Soleil2024 » » devenait « Mot de passe : [private value] Soleil2024 » », et le mot de passe se
 * lisait au registre, dans le texte envoyé au modèle et sur les cartes qui montrent la cible
 * masquée. Le dernier masque (`masquerLaSuiteDesGuillemets`) prend la suite, jusqu'au guillemet qui
 * la ferme : le texte devient « Mot de passe : [private value] », refusé, et le masque reste
 * idempotent. Le fermant part avec la valeur quand rien ne le suit sur sa ligne, reste après un
 * blanc sinon : le masque ne se prolonge pas d'un fermant à l'autre (revue de la PR 1640). Il ne lit
 * que le texte que les autres masques laissent tel quel : ce qu'ils masquaient le reste. Ce qui
 * n'est pas la suite d'une valeur reste comme avant : une citation ouverte avant le masque, un
 * guillemet qui ouvre une autre citation, un fermant à la ligne suivante. Les mutants de
 * `server/scripts/mutants-guillemets-1568.ts` font échouer au moins un de ces tests chacun.
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";
import { tempsProcesseur } from "./support/temps-processeur";

/** Masqué comme attendu, refusé, et le masque est idempotent. */
const masqueEtRefuse = (texte: string, masque: string) => {
  expect(maskSecretsInText(texte)).toBe(masque);
  expect(hidesSecret({ command: texte })).toBe(true);
  expect(maskSecretsInText(masque)).toBe(masque);
};

/** Lisible tel quel, et pas refusé. */
const resteLisible = (texte: string) => {
  expect(maskSecretsInText(texte)).toBe(texte);
  expect(hidesSecret({ command: texte })).toBe(false);
};

/**
 * L'espace insécable, l'espace fine insécable que met un traitement de texte devant « : », et
 * l'espace fine sécable.
 */
const NB = "\u00a0";
const FINE = "\u202f";
const FINE_SECABLE = "\u2009";

describe("#1568 : une valeur entre guillemets espacés après un nom est masquée en entier, et le texte refusé", () => {
  test.each([
    // Les quatre textes de l'issue.
    ["Mot de passe : « Soleil2024 »", "Mot de passe : [private value]"],
    ["token: « abc123def »", "token: [private value]"],
    ["mot de passe = « Soleil2024 »", "mot de passe = [private value]"],
    [
      `Mot de passe${NB}:${NB}«${NB}Soleil2024${NB}»`,
      `Mot de passe${NB}:${NB}[private value]`,
    ],
    [
      `Mot de passe${FINE}:${NB}«${NB}Soleil2024${NB}»`,
      `Mot de passe${FINE}:${NB}[private value]`,
    ],
    [`token:${NB}«${NB}abc123def${NB}»`, `token:${NB}[private value]`],
    [
      `mot de passe${NB}=${NB}«${NB}Soleil2024${NB}»`,
      `mot de passe${NB}=${NB}[private value]`,
    ],
    [
      `Mot de passe${FINE_SECABLE}:${FINE_SECABLE}«${FINE_SECABLE}Soleil2024${FINE_SECABLE}»`,
      `Mot de passe${FINE_SECABLE}:${FINE_SECABLE}[private value]`,
    ],
    // Une espace d'un seul côté, ou deux.
    ["Mot de passe : « Soleil2024» fin", "Mot de passe : [private value] fin"],
    ["Mot de passe : «  Soleil2024  »", "Mot de passe : [private value]"],
    // Le guillemet anglais espacé, que le masque laissait lisible de même.
    ["password: “ hunter2 ”", "password: [private value]"],
    // Une phrase de passe entre les guillemets, et la suite de la ligne, qui reste lisible.
    [
      "Mot de passe : « Soleil 2024 » pour demain",
      "Mot de passe : [private value] pour demain",
    ],
    // Deux valeurs sur une ligne : le fermant de la première reste, car un autre le suit.
    [
      "Mot de passe : « Soleil2024 » ; token: « abc123 »",
      "Mot de passe : [private value] » ; token: [private value]",
    ],
    // Une ligne par valeur, fins de ligne de Windows comprises.
    [
      "Identifiant : jean\r\nMot de passe : « Soleil2024 »\r\nServeur : intranet",
      "Identifiant : jean\r\nMot de passe : [private value]\r\nServeur : intranet",
    ],
    // Un en-tête, dont le masque ne prenait aussi que le guillemet ouvrant.
    ["Authorization: « Bearer abc » fin", "Authorization: [private value] fin"],
    // Les autres séparateurs : `=>`, `:=`.
    ["token => « Soleil2024 »", "token => [private value]"],
    ["token :=  « Soleil2024 »", "token :=  [private value]"],
    // Une valeur qui porte un autre nom de secret : tout ce qui est entre les guillemets.
    ["Mot de passe : « token=abc »", "Mot de passe : [private value]"],
    // Une citation qui porte la valeur : le fermant qui suit ferme la citation.
    [
      "« Le mot de passe : « Soleil2024 » », dit-il",
      "« Le mot de passe : [private value] » », dit-il",
    ],
    // Une citation fermée avant la valeur sur sa ligne.
    [
      "Rubrique « Accès » — Mot de passe : « Soleil2024 »",
      "Rubrique « Accès » — Mot de passe : [private value]",
    ],
    // Une citation ouverte à la ligne d'avant ne compte pas sur la ligne de la valeur.
    [
      "« Bonjour,\nMot de passe : « Soleil2024 »",
      "« Bonjour,\nMot de passe : [private value]",
    ],
    [
      "« Note : le token=abc\nMot de passe : « Soleil2024 »",
      "« Note : le token=[private value]\nMot de passe : [private value]",
    ],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));

  test("une ligne du registre masquée avant #1568 se remasque à la lecture comme le texte entier", () => {
    // Le registre remasque une ligne à la lecture, et l'essai d'une règle compare la portée de la
    // ligne à celle de la demande, masquée aujourd'hui (`rule-backtest.ts`, #818).
    const texte = "Mot de passe : « Soleil2024 »";
    const ligneDAvant = "Mot de passe : [private value] Soleil2024 »";
    expect(maskSecretsInText(ligneDAvant)).toBe(maskSecretsInText(texte));
    expect(maskSecretsInText(ligneDAvant)).toBe(
      "Mot de passe : [private value]",
    );
  });
});

describe("#1568 : le masque ne se prolonge pas d'un fermant à l'autre (revue de la PR 1640)", () => {
  test.each([
    // Un fermant de plus sur la ligne : celui de la valeur reste, et la suite aussi.
    [
      "Mot de passe : « Soleil2024 » pour demain » et le reste",
      "Mot de passe : [private value] » pour demain » et le reste",
    ],
    [
      "Mot de passe : « a1 » b » c » d » e » f » g\nligne sans secret",
      "Mot de passe : [private value] » b » c » d » e » f » g\nligne sans secret",
    ],
    // Des fermants des deux paires, en alternance.
    [
      "Mot de passe : « a1 » b ” c » d ” e » f ” g » h ” i » j ” k » l ” m\nligne sans secret",
      "Mot de passe : [private value] » b ” c » d ” e » f ” g » h ” i » j ” k » l ” m\nligne sans secret",
    ],
    ["token: « a1 » x ” b", "token: [private value] » x ” b"],
    // Trois valeurs sur une ligne.
    [
      "token: « x1 » password: « y2 » api_key: « z3 »",
      "token: [private value] » password: [private value] » api_key: [private value]",
    ],
    // Un fermant collé à la valeur, que d'autres suivent : relu avec le masque par celui d'un nom,
    // il prolongerait le masque jusqu'au suivant. La valeur reste comme avant ; la dernière part.
    [
      "Mot de passe : « a1» b» c» d» e» f»\nligne sans secret",
      "Mot de passe : [private value] a1» b» c» d» e» f»\nligne sans secret",
    ],
    [
      "token: « x1» password: « y2» api_key: « z3»\nligne sans secret",
      "token: [private value] x1» password: [private value] y2» api_key: [private value]\nligne sans secret",
    ],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));

  test("un texte qui porte un masque suivi d'un fermant seul n'est pas refusé", () => {
    resteLisible("Mot de passe : [private value] » dit-il");
    resteLisible("Il a écrit « [private value] » hier");
  });

  // Le masque d'avant a pris le guillemet ouvrant : il rend le même texte pour une valeur sans
  // guillemet suivie d'un fermant sur sa ligne, que ce masque lit donc de même. Le texte, qui porte
  // déjà un masque, est déjà refusé.
  test.each([
    ["password: abc et puis il a dit » fin", "password: [private value] fin"],
    [
      "« le token=abc est faux » et le mot de passe : « X1 »",
      "« le token=[private value] » et le mot de passe : [private value]",
    ],
  ])("masqué en plus, dans un texte déjà refusé : %s", (texte, masque) =>
    masqueEtRefuse(texte, masque),
  );
});

describe("#1568 : un opérateur ne fait pas passer le masque de ligne en ligne (deuxième revue de la PR 1640)", () => {
  // Le fermant parti, le masque d'un nom relisait « [private value] || » et la ligne suivante comme
  // une seule valeur, jusqu'à son dernier fermant, que le dernier masque prenait à son tour : de
  // ligne en ligne, tout le texte devenait « [private value] ». Le fermant reste : la valeur est
  // masquée, les lignes qui suivent restent lisibles.
  test("le texte de 91 signes de la revue : seule la valeur est masquée", () => {
    const texte =
      "password: « abc » ||\nnext0 foo0 » ||\nnext1 foo1 » ||\nnext2 foo2 » ||\nfin propre\nautre ligne";
    expect(texte.length).toBe(91);
    masqueEtRefuse(
      texte,
      "password: [private value] » ||\nnext0 foo0 » ||\nnext1 foo1 » ||\nnext2 foo2 » ||\nfin propre\nautre ligne",
    );
  });

  test("l'opérateur en tête de la ligne suivante", () =>
    masqueEtRefuse(
      "password: « abc »\n|| next0 foo0 »\n|| next1 foo1 »\n|| next2 foo2 »\nfin propre",
      "password: [private value] »\n|| next0 foo0 »\n|| next1 foo1 »\n|| next2 foo2 »\nfin propre",
    ));

  const LIGNES = ["next0 foo0", "next1 foo1", "next2 foo2"];
  test.each(["&&", "|", "+", "?", "??", "or", "and", ".", "//"])(
    "« %s » en fin de ligne ou en tête de la suivante",
    (operateur) => {
      const enFin = LIGNES.map((l) => `${l} » ${operateur}`).join("\n");
      masqueEtRefuse(
        `Mot de passe : « Soleil2024 » ${operateur}\n${enFin}\nfin propre`,
        `Mot de passe : [private value] » ${operateur}\n${enFin}\nfin propre`,
      );
      const enTete = LIGNES.map((l) => `${operateur} ${l} »`).join("\n");
      masqueEtRefuse(
        `Mot de passe : « Soleil2024 »\n${enTete}\nfin propre`,
        `Mot de passe : [private value] »\n${enTete}\nfin propre`,
      );
    },
  );

  test.each([
    // Une affectation qui suit : le masque d'un nom la prend avec la ligne d'après.
    [
      "password: « abc » =\nnext0 foo0 » =\nnext1 foo1 » =\nfin propre",
      "password: [private value] » =\nnext0 foo0 » =\nnext1 foo1 » =\nfin propre",
    ],
    // Un commentaire, que le masque d'un nom prend jusqu'à la fin de sa ligne.
    [
      "Mot de passe : « Soleil2024 » # le wifi du bureau",
      "Mot de passe : [private value] » # le wifi du bureau",
    ],
    // Sans opérateur, le fermant part toujours avec la valeur, même suivi d'un mot.
    [
      "Mot de passe : « Soleil2024 » fin\n|",
      "Mot de passe : [private value] fin\n|",
    ],
    [
      "Mot de passe : « Soleil2024 »\nfin ||",
      "Mot de passe : [private value]\nfin ||",
    ],
    // Un signe collé au fermant : le masque d'un nom le relirait avec le masque, une parenthèse
    // ouverte jusqu'à sa fermeture, lignes suivantes comprises. Le fermant reste.
    [
      "Mot de passe : « Soleil2024 »(voir la note\nligne deux\nligne trois",
      "Mot de passe : [private value] »(voir la note\nligne deux\nligne trois",
    ],
    [
      "Mot de passe : « Soleil2024 »[voir\nligne deux",
      "Mot de passe : [private value] »[voir\nligne deux",
    ],
    [
      "Mot de passe : « Soleil2024 »x suite\nligne deux",
      "Mot de passe : [private value] »x suite\nligne deux",
    ],
    // Collé à la valeur et suivi d'un opérateur ou d'un signe, il ne partirait qu'avec elle : rien
    // ne change.
    [
      "Mot de passe : « Soleil2024» ||\nsuite » ||\nfin propre",
      "Mot de passe : [private value] Soleil2024» ||\nsuite » ||\nfin propre",
    ],
    [
      "Mot de passe : « Soleil2024»(voir\nligne deux",
      "Mot de passe : [private value] Soleil2024»(voir\nligne deux",
    ],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));
});

describe("#1568 : limite connue, une valeur qui refermait une chaîne ouverte avant le nom (troisième revue de la PR 1640)", () => {
  // La valeur emportée porte un signe que le masque d'un nom lisait comme la fermeture d'une
  // chaîne ou d'un bloc ouverts avant le nom. Masquée, elle les laisse ouverts : le masque d'un nom
  // joint la ligne suivante, qui commence par un opérateur, et le dernier masque en prend le
  // fermant, de ligne en ligne. Rien ne devient lisible, le texte reste refusé, et le masque reste
  // idempotent ; `docs/approvals.md` décrit la limite. Ces tests fixent les sorties d'aujourd'hui.
  const lignes = (n: number) =>
    Array.from({ length: n }, (_, i) => `\n| grep x${i} »`).join("");
  test("le texte de 107 signes de la revue est masqué en entier", () => {
    const texte = `echo "password: « a\\" »${lignes(6)}\nautre ligne`;
    expect(texte.length).toBe(107);
    masqueEtRefuse(texte, "[private value]");
  });

  test("avec deux lignes, seules ces lignes sont prises", () =>
    masqueEtRefuse(
      `echo "password: « a\\" »${lignes(2)}\nautre ligne`,
      'echo "password: [private value]\nautre ligne',
    ));

  test("en une fois : une accolade dans la valeur fermait un bloc", () =>
    masqueEtRefuse(
      "`apikey=|} ”[\nligne un\nligne deux",
      "`apikey=[private value]",
    ));
});

describe("#1568 : ce qui n'est pas la suite d'une valeur entre guillemets reste comme avant", () => {
  test.each([
    // Une citation ouverte avant le masque : son fermant ne suit pas une valeur.
    [
      "« Le mot de passe : abc pour le wifi » dit-il",
      "« Le mot de passe : [private value] pour le wifi » dit-il",
    ],
    // Une autre citation, fermée avant, ne ferme pas celle qui porte le masque.
    [
      "Il a écrit « Bonjour » puis « le mot de passe : abc pour le wifi ».",
      "Il a écrit « Bonjour » puis « le mot de passe : [private value] pour le wifi ».",
    ],
    // Un guillemet qui ouvre une autre citation après la valeur.
    ["token=abc et « la suite »", "token=[private value] et « la suite »"],
    ["token=abc et “ la suite ”", "token=[private value] et “ la suite ”"],
    // Un masque qui suit un mot, et non un séparateur : un jeton ou une carte dans une phrase,
    // puis la fin d'une citation ouverte à la ligne d'avant.
    [
      "« Bonjour,\nla carte 4970 1012 3456 7893 est bloquée. »",
      "« Bonjour,\nla carte [private value] est bloquée. »",
    ],
    [
      "votre jeton ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5 expire demain »",
      "votre jeton [private value] expire demain »",
    ],
    // Une flèche n'est pas `=>`.
    [
      "la clé -> ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5 expire demain »",
      "la clé -> [private value] expire demain »",
    ],
    // Un fermant à la ligne suivante.
    [
      "Le token=abc est faux.\nVoir la note » ci-dessous",
      "Le token=[private value] est faux.\nVoir la note » ci-dessous",
    ],
    // Ce que #928 et le masque d'une phrase prenaient déjà entre guillemets.
    ["MDP « Soleil2024 » fin", "MDP « [private value] » fin"],
    [
      "le mot de passe est « Soleil2024 » et la suite",
      "le mot de passe est « [private value] et la suite",
    ],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));

  test.each([
    "Il a dit « bonjour » et c'est tout",
    "Le champ « Mot de passe » est obligatoire",
    "« Mot de passe » : voir le guide",
    "Cliquez sur “ Mot de passe oublié ”",
    "Le mot de passe « fort » est exigé",
  ])("sans masque, rien ne change : %s", (texte) => resteLisible(texte));

  test("limites : une valeur jamais fermée, fermée à la ligne d'après, de plus de 200 signes, ou après une option, reste comme avant", () => {
    masqueEtRefuse(
      "--password « abc def » fin",
      "--password [private value] abc def » fin",
    );
    masqueEtRefuse(
      "Mot de passe : « Soleil2024",
      "Mot de passe : [private value] Soleil2024",
    );
    masqueEtRefuse(
      "Mot de passe : « Soleil2024\n» fin",
      "Mot de passe : [private value] Soleil2024\n» fin",
    );
    const longue = `${"a1 ".repeat(70)}`;
    masqueEtRefuse(
      `Mot de passe : « ${longue}»`,
      `Mot de passe : [private value] ${longue}»`,
    );
  });
});

describe("#1568 : le dernier masque ne fait rien perdre aux masques d'avant", () => {
  // Lu dans chaque passage, le masque de #1568 retirait la suite de la valeur avant que le masque de
  // #907 y lise un nom échappé (`pass\":`), dont il prenait la valeur au passage suivant : le secret
  // qui suivait redevenait lisible (banc de hasard contre `main`). Il ne lit que le texte stable.
  test.each([
    ['mot de passe : « pass\\": » hunter2-Secret', "hunter2-Secret"],
    ['token: “ pass\\": ” Zq5e7qM32', "Zq5e7qM32"],
  ])("%s", (texte, secret) => {
    const masque = maskSecretsInText(texte);
    expect(masque).not.toContain(secret);
    expect(hidesSecret({ command: texte })).toBe(true);
    expect(maskSecretsInText(masque)).toBe(masque);
  });
});

const repete = (morceau: string, taille: number) =>
  morceau.repeat(Math.ceil(taille / morceau.length));

/** Le texte masqué, et le temps processeur du masque, en ms. */
const masqueChronometre = (texte: string) => {
  let une = "";
  const ms = tempsProcesseur(() => {
    une = maskSecretsInText(texte);
  });
  return { une, ms };
};

/**
 * Masqué en moins de 150 ms, refusé d'accord avec le masque, et idempotent, à chaque taille :
 * 25 000, 50 000, 100 000, 150 000 et 200 000 caractères. Chaque taille se mesure deux fois, et
 * compte la meilleure. Le refus (`hidesSecret`) refait le même masque : il se vérifie à part, sans
 * compter dans le temps. Comptés ensemble, comme dans les suites de #907 et de #928, deux pièges
 * dépassaient 150 ms sur une machine de la CI (207 ms au pire), dont le masque de `main` prend
 * déjà près des deux tiers : ces pièges, faits de dizaines de milliers de masques, sont plus lourds
 * que les leurs, et le dernier masque y ajoute un passage. Un masque quadratique y prendrait des
 * secondes.
 */
const lineaire = (fabrique: (taille: number) => string) => {
  for (const taille of [25_000, 50_000, 100_000, 150_000, 200_000]) {
    const texte = fabrique(taille);
    expect(texte.length).toBeGreaterThanOrEqual(taille - 100);
    const { une, ms } = masqueChronometre(texte);
    expect(Math.min(ms, masqueChronometre(texte).ms)).toBeLessThan(150);
    expect(hidesSecret({ command: texte })).toBe(une !== texte);
    expect(maskSecretsInText(une)).toBe(une);
  }
};

describe("#1568 : le masque reste linéaire sur les textes pièges des guillemets espacés", () => {
  test.each<[string, (taille: number) => string]>([
    ["token: «  répété, jamais fermé", (n) => `${repete("token: « ", n)}»`],
    ["token: « a »  répété", (n) => repete("token: « a » ", n)],
    [
      "une valeur, puis des fermants",
      (n) => `Mot de passe : « a1 »${repete(" b »", n)}\nligne`,
    ],
    [
      "une valeur, puis des fermants collés",
      (n) => `Mot de passe : « a1»${repete(" b»", n)}\nligne`,
    ],
    [
      "une valeur, puis des fermants des deux paires",
      (n) => `Mot de passe : « a1 »${repete(" b ” c »", n)}\nligne`,
    ],
    ["des valeurs collées, répétées", (n) => repete("token: « x1» ", n)],
    ["une valeur par ligne", (n) => repete("token: « a »\n", n)],
    [
      "un masque puis un mot, répétés, et un seul fermant",
      (n) => `${repete("token=a b ", n)}»`,
    ],
    ["[private value] a » répété", (n) => repete("[private value] a » ", n)],
    [
      "des guillemets ouvrants, puis un masque",
      (n) => `${repete("« ", n)}token=a »`,
    ],
    ["des fermants, puis un masque", (n) => `${repete("» ", n)}token: « a »`],
    [
      "des masques collés, et un fermant",
      (n) => `${repete("[private value]", n)} »`,
    ],
    // La garde de l'opérateur (deuxième revue de la PR 1640) lit la ligne suivante une fois.
    [
      "une valeur, un opérateur, une ligne, répétés",
      (n) => repete("password: « a » ||\nsuite b » ||\n", n),
    ],
    [
      "une valeur, des lignes sautées, puis un opérateur",
      (n) => `token: « a »${repete("\n# c »", n)}\n|| b »`,
    ],
  ])(
    "%s : masqué en moins de 150 ms à chaque taille, et refusé",
    (_piege, fabrique) => lineaire(fabrique),
  );
});
