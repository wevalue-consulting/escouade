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
 * idempotent. Il ne lit que le texte que les autres masques laissent tel quel : ce qu'ils masquaient
 * le reste. Ce qui n'est pas la suite d'une valeur reste comme avant : une citation ouverte avant le
 * masque, un guillemet qui ouvre une autre citation, un fermant à la ligne suivante. Les mutants de
 * `server/scripts/mutants-guillemets-1568.ts` font échouer au moins un de ces tests chacun.
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";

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

/** L'espace insécable, et l'espace fine insécable que met un traitement de texte devant « : ». */
const NB = "\u00a0";
const FINE = "\u202f";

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
    // Deux valeurs sur une ligne.
    [
      "Mot de passe : « Soleil2024 » ; token: « abc123 »",
      "Mot de passe : [private value] ; token: [private value]",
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
      "« Le mot de passe : [private value] », dit-il",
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

/** Le temps du masque puis du refus, en ms. */
const masqueEtRefus = (texte: string) => {
  const debut = performance.now();
  const une = maskSecretsInText(texte);
  const refus = hidesSecret({ command: texte });
  return { une, refus, ms: performance.now() - debut };
};

/**
 * Masqué et refusé en moins de 150 ms, d'accord, et idempotent, à chaque taille : 25 000,
 * 50 000, 100 000, 150 000 et 200 000 caractères. Chaque taille se mesure deux fois, et compte la
 * meilleure.
 */
const lineaire = (fabrique: (taille: number) => string) => {
  for (const taille of [25_000, 50_000, 100_000, 150_000, 200_000]) {
    const texte = fabrique(taille);
    expect(texte.length).toBeGreaterThanOrEqual(taille - 100);
    const { une, refus, ms } = masqueEtRefus(texte);
    expect(Math.min(ms, masqueEtRefus(texte).ms)).toBeLessThan(150);
    expect(refus).toBe(une !== texte);
    expect(maskSecretsInText(une)).toBe(une);
  }
};

describe("#1568 : le masque reste linéaire sur les textes pièges des guillemets espacés", () => {
  test.each<[string, (taille: number) => string]>([
    ["token: «  répété, jamais fermé", (n) => `${repete("token: « ", n)}»`],
    ["token: « a »  répété", (n) => repete("token: « a » ", n)],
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
  ])(
    "%s : masqué et refusé en moins de 150 ms à chaque taille",
    (_piege, fabrique) => lineaire(fabrique),
  );
});
