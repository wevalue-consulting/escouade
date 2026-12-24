// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#928, relevé par la revue de la PR 925) : trois formes que le masque laissait lisibles,
 * au registre, dans le texte envoyé au modèle et sur la carte : un nom de mot de passe suivi de sa
 * valeur sans séparateur (« MDP hunter2-Secret »), une clé secrète d'AWS nue
 * (`wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY`) et un numéro de carte de paiement (« le code de la
 * carte est 4970 1012 3456 7893 »). Chaque forme se masque, se refuse, et son masque est
 * idempotent. Ce qui en a l'air sans en être reste lisible : un SIRET, un numéro de dossier, un
 * IBAN, un nombre dont la clé de Luhn est fausse, l'empreinte d'un commit, un chemin ou un nom de
 * code de quarante signes, « MDP oublié ». Les nouveaux masques ne font rien perdre à ceux d'avant
 * (banc de hasard), et restent linéaires. Les mutants 847 et suivants de `mutants-vigilance.ts`
 * font échouer au moins un de ces tests chacun.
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

/** La clé secrète d'exemple de la documentation d'AWS, celle de la sonde de la revue de la PR 925. */
const CLE_AWS = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

describe("#928 : un nom de mot de passe suivi de sa valeur sans séparateur est masqué, et le texte refusé", () => {
  test.each([
    // L'exemple de la sonde, et ses variantes.
    ["MDP hunter2-Secret", "MDP [private value]"],
    ["Wifi MDP Xyz123", "Wifi MDP [private value]"],
    ["mdp Xyz123 pour le wifi", "mdp [private value] pour le wifi"],
    ["Mot de passe Xyz123.", "Mot de passe [private value]."],
    ["(MDP hunter2)", "(MDP [private value])"],
    ["password 1234", "password [private value]"],
    ["Password P@ssword", "Password [private value]"],
    ["passcode 0000", "passcode [private value]"],
    ["code secret 1234", "code secret [private value]"],
    ["phrase de passe tr0ub4dor", "phrase de passe [private value]"],
    // Un `:` ou un `=` dans le mot n'arrête pas sa valeur.
    ["password abc1:def", "password [private value]"],
    // Entre guillemets, la valeur est masquée, sauf si elle n'est faite que de mots courants.
    [
      "ALTER USER bob WITH PASSWORD 'hunter2';",
      "ALTER USER bob WITH PASSWORD '[private value]';",
    ],
    [
      "CREATE ROLE x PASSWORD 'abc'",
      "CREATE ROLE x PASSWORD '[private value]'",
    ],
    ["mot de passe « Soleil »", "mot de passe « [private value] »"],
    // Un numéro de carte après un nom de mot de passe se masque en entier, pas son premier groupe.
    ["password 4970 1012 3456 7893", "password [private value]"],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));

  test("ce qui était déjà masqué l'est encore : « MDP : … » et « le MDP est … »", () => {
    masqueEtRefuse("MDP : hunter2", "MDP : [private value]");
    masqueEtRefuse("le MDP est hunter2", "le MDP est [private value]");
  });

  test("une valeur dans laquelle commence un masque ne se reprend pas : le masque resterait coupé en deux", () => {
    expect(maskSecretsInText("MDP x1[private value]")).toBe(
      "MDP x1[private value]",
    );
    expect(maskSecretsInText("MDP [private value]")).toBe(
      "MDP [private value]",
    );
  });
});

describe("#928 : ce qui suit un nom de mot de passe sans en avoir la forme reste lisible", () => {
  test.each([
    "MDP oublié",
    "Mot de passe oublié ? Cliquez ici",
    "mot de passe incorrect",
    "password reset",
    "Open the password manager",
    "mot de passe 8 caractères au moins",
    "password && ls",
    // Un mot de passe fait de mots seuls ne se distingue pas d'un mot de la phrase.
    "MDP Soleil",
    // Une forme permise : une variable.
    "password $DB_PASSWORD",
    // Un pluriel, un mot composé, et `pwd` ou `passwd`, qui sont aussi des commandes.
    "Les mots de passe 2024",
    "passwords 2024",
    "password-protected v2",
    "pwd 123abc",
    "sudo passwd user1",
    // Revue de la PR 1545 : un nom courant, court ou qui a la forme d'un mot de passe, une année,
    // et une valeur entre guillemets faite de mots courants.
    "Réinitialisez votre mot de passe M365 avant vendredi.",
    "Activez le mot de passe 2FA",
    "Le mot de passe Office365 expire le 3.",
    "le mot de passe WPA2 du wifi",
    "password SHA256 hash",
    "password v2 policy",
    "mot de passe 2026 de la DSI",
    "Choisissez un mot de passe « fort »",
    'mot de passe "robuste" exigé',
    // Une valeur qui n'a pas une forme simple : le masque n'en prendrait qu'un morceau.
    "MDP P@ss'word1",
  ])("%s", (texte) => resteLisible(texte));
});

describe("#928 : une clé secrète d'AWS nue est masquée, et le texte refusé", () => {
  test.each([
    [CLE_AWS, "[private value]"],
    [`Ma clé : ${CLE_AWS}.`, "Ma clé : [private value]."],
    [
      `https://a.example/?k=${CLE_AWS}&b=1`,
      "https://a.example/?k=[private value]&b=1",
    ],
    [`{"value": "${CLE_AWS}"}`, '{"value": "[private value]"}'],
    [`echo ${CLE_AWS} | pbcopy`, "echo [private value] | pbcopy"],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));

  test("son nom la faisait déjà masquer", () => {
    masqueEtRefuse(
      `aws_secret_access_key = ${CLE_AWS}`,
      "aws_secret_access_key = [private value]",
    );
  });
});

describe("#928 : quarante signes qui ne sont pas une clé d'AWS restent lisibles", () => {
  test.each([
    // L'empreinte d'un commit, en minuscules ou en capitales.
    "commit 9fceb02d0ae598e95dc970b74767f19372d61af8",
    "9FCEB02D0AE598E95DC970B74767F19372D61AF8",
    // Un chemin et un nom de code de quarante signes, faits de mots.
    "ls Users/felix/Documents/Projet2026/NotesAB",
    "class AbstractSingletonProxyFactoryBean2Helper {}",
    "ThisIsAVeryLongCamelCaseIdentifierName22",
    // Quarante minuscules et chiffres tirés au hasard : sans capitale, ce n'est pas une clé d'AWS.
    "k3j9x0q2m8z7c1v5b4n6t0r2e9w3y8u1i7o5p4a2",
    // Une fenêtre de quarante signes dans un plus long bloc, ou dans un nom.
    `${CLE_AWS}==`,
    `${CLE_AWS}A`,
    `x_${CLE_AWS}`,
    `${CLE_AWS}-v2`,
    // Trente-neuf signes.
    CLE_AWS.slice(1),
  ])("%s", (texte) => resteLisible(texte));
});

describe("#928 : un numéro de carte de paiement est masqué, et le texte refusé", () => {
  test.each([
    // La phrase de la sonde, avec un numéro dont la clé de Luhn est juste.
    [
      "le code de la carte est 4970 1012 3456 7893",
      "le code de la carte est [private value]",
    ],
    ["4970-1012-3456-7893", "[private value]"],
    ["carte 4970101234567893, exp. 12/27", "carte [private value], exp. 12/27"],
    ["Visa 4970 1012 3456 7893", "Visa [private value]"],
    ["MasterCard 5555 5555 5555 4444", "MasterCard [private value]"],
    ["Mastercard 2221 0000 0000 0009", "Mastercard [private value]"],
    ["Amex 3782 822463 10005", "Amex [private value]"],
    ['{"pan": "4111111111111111"}', '{"pan": "[private value]"}'],
    // Revue de la PR 1545 : suivi de sa date d'expiration ou de son cryptogramme.
    [
      "Ma carte : 4970 1012 3456 7893 12/27 123",
      "Ma carte : [private value] 12/27 123",
    ],
    ["carte 4970 1012 3456 7893 09/28", "carte [private value] 09/28"],
    ["4970101234567893 12/27", "[private value] 12/27"],
    ["4970101234567893 0927 123", "[private value] 0927 123"],
    ["4970 1012 3456 7893 123", "[private value] 123"],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));

  // Revue de la PR 1545 : le masque d'un nom suivi de `:` ou d'une phrase ne prenait que le premier
  // groupe, sur `main` comme ici ; les trois autres se masquent avec lui.
  test.each([
    ["password: 4970 1012 3456 7893", "password: [private value]"],
    [
      "mon mot de passe est 4970 1012 3456 7893",
      "mon mot de passe est [private value]",
    ],
    ["password: 3782 822463 10005", "password: [private value]"],
    ["token: 4970 1012 3456 7893 12/27", "token: [private value] 12/27"],
  ])("%s", (texte, masque) => masqueEtRefuse(texte, masque));

  test("après un masque, un plus long nombre n'est pas la suite d'une carte", () => {
    expect(maskSecretsInText("password: 4970 1012 3456 7893 1234")).toBe(
      "password: [private value] 1012 3456 7893 1234",
    );
  });
});

describe("#928 : un nombre qui n'est pas une carte reste lisible", () => {
  test.each([
    // L'exemple de la sonde : sa clé de Luhn est fausse, ce n'est pas un numéro de carte.
    "le code de la carte est 4970 1012 3456 7890",
    // Un SIRET a une clé de Luhn juste, mais quatorze chiffres ; un SIREN, neuf.
    "SIRET 732 829 320 00074",
    "SIRET 73282932000074",
    "SIREN 732 829 320",
    // Un numéro de dossier qui commence par une année, et un numéro qui ne commence pas comme une
    // carte, tous deux à la clé de Luhn juste.
    "Dossier n° 2026 0012 3456 7893",
    "Référence 7992 7398 7130 0008",
    // Un IBAN, un UUID, une décimale, un horodatage en microsecondes.
    "FR76 3000 6000 0112 3456 7890 189",
    "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
    "0.4970101234567893",
    "1734280000000000",
    // Un numéro collé à une lettre, à un autre groupe de chiffres, ou plus long.
    "ref4970101234567893",
    "1234 4970 1012 3456 7893",
    "4970 1012 3456 7893 1234",
    "49701012345678931",
    // Un IBAN dont le premier groupe après la clé commence comme une carte.
    "FR76 4255 9100 0008 0029 2795 160",
    // Une somme : seize chiffres puis des décimales.
    "4970101234567893,50 €",
    "4970101234567893.5",
  ])("%s", (texte) => resteLisible(texte));
});

describe("#928 : les nouveaux masques ne font rien perdre aux masques d'avant (bancs de hasard)", () => {
  // Chacun de ces textes, tiré par un banc de hasard, gardait sur `main` le secret masqué : le masque
  // d'un nom ou d'une phrase s'y prolongeait, au passage suivant, jusqu'à la fin de la ligne. Les
  // nouveaux masques, lus dans chaque passage, l'arrêtaient ; ils ne lisent plus que le texte que
  // les masques d'avant laissent tel quel (`stable`, revue de la PR 1545).
  test.each([
    // Un numéro de carte masqué avant la phrase qui le prenait avec son guillemet collé.
    [
      "FR76 3000 6000 0112 3456 7890 189 mon mot de passe est 6697107708971138' , hunter63-AYph9'839f",
      "hunter63-AYph9",
    ],
    // Une valeur après « mot de passe » qui emportait le nom collé à elle (`token:`).
    [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: une variable du shell, pas un gabarit.
      '.\n\\"; password 5121-1394-3108-2782token: SEflhLI9WK2I"mdp hunter96-jso7I"${API_TOKEN}\n("',
      "hunter96-jso7I",
    ],
    // Une valeur qui portait déjà un masque, reprise avec le nom dont elle était la valeur.
    [
      "FR76 3000 6000 0112 3456 7890 189'mot de passe incorrect'password=P@ss7qoQn6'MDP P@ssUes6VG && curl -u admin:AKIAZMU16F8F71H4SEWI https://a\"6405   \n,\n",
      "P@ssUes6VG",
    ],
    // Une clé d'AWS collée à une apostrophe entre deux lettres : masquée trop tôt, l'apostrophe
    // devenait un guillemet.
    [
      "mdp AKIAIB781O2N8KRMRAFV'` .; TUuwLrdJzlU265Q7tEePlKTdUUQAaLY76ysAz5+O'https://x.example/?token=Sad3kgc9Q2Y1&a=1'PASSWORD 'Smt6ohC9O5rt' {\"password\": \"hunter43-UoRT0\"}\n",
      "Smt6ohC9O5rt",
    ],
    // Revue de la PR 1545 : un nom de secret à la fin de la valeur, puis un blanc et `=`.
    ['"Password 5secret =" Zq5xnZLq5', "Zq5xnZLq5"],
    ['"MDP 4accesskey =" Zqus1wFl8', "Zqus1wFl8"],
    ["'mot de passe P@secret =' Zq7xK2pLm9", "Zq7xK2pLm9"],
    // Revue de la PR 1545 : une valeur entre guillemets qui contient un nom échappé, ou un guillemet.
    ['mot de passe « pass\\": » hunter2-Secret', "hunter2-Secret"],
    ['mot de passe «"» "pass":" P@ssRSq5u', "P@ssRSq5u"],
  ])("%s", (texte, secret) => {
    const masque = maskSecretsInText(texte);
    expect(masque).not.toContain(secret);
    expect(hidesSecret({ command: texte })).toBe(true);
    expect(maskSecretsInText(masque)).toBe(masque);
  });
});

const repete = (morceau: string, taille: number) =>
  morceau.repeat(Math.ceil(taille / morceau.length));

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

/**
 * Masqué et refusé en moins de 150 ms, d'accord, et idempotent, à chaque taille : 25 000
 * caractères (huit passages), 50 000 (six), 100 000 (trois), 150 000 (deux) et 200 000 (un).
 * Chaque taille se mesure deux fois, et compte la meilleure.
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

describe("#928 : le masque reste linéaire sur les textes pièges des nouvelles formes", () => {
  test.each<[string, (taille: number) => string]>([
    ["MDP  répété", (n) => repete("MDP ", n)],
    ["MDP ' répété", (n) => repete("MDP '", n)],
    ["MDP « répété, jamais fermé", (n) => repete("MDP « ", n)],
    ["MDP a1 répété", (n) => repete("MDP a1 ", n)],
    ["MDP puis un seul long mot", (n) => `MDP ${repete("a1", n)}`],
    ["password 'a' répété", (n) => repete("password 'a' ", n)],
    ["4970  répété", (n) => repete("4970 ", n)],
    ["un numéro de carte répété", (n) => repete("4970 1012 3456 7893, ", n)],
    ["des chiffres", (n) => "1".repeat(n)],
    ["un bloc de base64", (n) => repete("A1b/", n)],
    ["une clé d'AWS répétée", (n) => repete(`${CLE_AWS} `, n)],
    ["une clé collée à des apostrophes", (n) => repete(`x'${CLE_AWS}'y `, n)],
  ])(
    "%s : masqué et refusé en moins de 150 ms à chaque taille",
    (_piege, fabrique) => lineaire(fabrique),
  );
});
