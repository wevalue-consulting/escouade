// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#916) : `pw:=;` répété, le texte qui laissait au masque la plus petite marge de temps, et
 * ce que le masque gardait en mémoire d'un texte à l'autre.
 *
 * - Un nom de secret tous les cinq signes : le masque jugeait le même nom à chaque fois, recopiait le
 *   texte rendu, et le refus (`hidesSecret`) refaisait tous les passages. Masque et refus tiennent
 *   ensemble sous 150 ms à 150 000 caractères, la plus grande taille qui a encore deux passages.
 * - Les mots que le masque lit (`admin:hunter2`) ne vivent que le temps d'un texte.
 *
 * Les mutants de `mutants-masque-916.ts` font échouer ces tests.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";

/** Le temps du masque puis du refus, en ms : le meilleur de `essais` mesures. */
function masqueEtRefus(texte: string, essais = 3) {
  let ms = Number.POSITIVE_INFINITY;
  let une = "";
  let refus = false;
  for (let essai = 0; essai < essais; essai++) {
    const debut = performance.now();
    une = maskSecretsInText(texte);
    refus = hidesSecret({ command: texte });
    ms = Math.min(ms, performance.now() - debut);
  }
  return { une, refus, ms };
}

describe("un nom de secret répété garde sa marge de temps (#916)", () => {
  test.each(["pw:=;", "pw:= ;", "pw:=;\n", "token:=;"])(
    "%j répété : 150 000 caractères masqués et refusés en moins de 150 ms",
    (morceau) => {
      const texte = morceau.repeat(Math.ceil(150_000 / morceau.length));
      const { une, refus, ms } = masqueEtRefus(texte);
      expect(ms).toBeLessThan(150);
      expect(refus).toBe(true);
      expect(une).toContain("[private value]");
      expect(maskSecretsInText(une)).toBe(une);
    },
  );
});

describe("le refus lit un seul passage, et reste d'accord avec le masque (#916)", () => {
  test.each([
    ["password=hunter2", true],
    ["password=[private value]", false],
    ["[private value]", false],
    ['curl -u"$(VAULT_TOKEN="$VT" vault read x)" https://a', true],
    ['{\\"password\\":\\"hunter2\\"}', true],
    ["Mot de passe : « Soleil2024 »", true],
    ["4111 1111 1111 1111", true],
    ["Bearer $API_TOKEN", false],
    ["pageToken = None", false],
    // Un masque suivant rend le texte que celui d'un nom a changé : déjà masqué, il passe.
    ["--password:[private [private value]]", false],
    ["--token:[private [private value]] && ls", false],
    ["--password:[private [private value]] --token=zz916", true],
    // Le même nom, permis dans la requête d'une adresse, puis pas ailleurs.
    ["https://a/?pageToken=abc", false],
    ["https://a/?pageToken=abc pageToken=zz916", true],
    ["pageToken=zz916 https://a/?pageToken=abc", true],
    ["", false],
  ])("%j", (texte, refuse) => {
    expect(hidesSecret({ command: texte })).toBe(refuse);
    expect(maskSecretsInText(texte) !== texte).toBe(refuse);
  });
});

describe("une valeur déjà masquée se passe seulement quand rien ne la continue (#916)", () => {
  test.each([
    // Hors d'une chaîne, le `;` finit la valeur : seul le secret suivant change.
    [
      "token=[private value]; password=zz916",
      "token=[private value]; password=[private value]",
    ],
    // Dans une chaîne, la valeur va jusqu'au guillemet : la suite part avec elle.
    [
      'echo "token=[private value]; zz916 zz" && ls',
      'echo "token=[private value]" && ls',
    ],
    // Un repli la continue.
    ['token = [private value] || "zz916"', "token = [private value]"],
  ])("%s", (texte, masque) => {
    expect(maskSecretsInText(texte)).toBe(masque);
    expect(hidesSecret({ command: texte })).toBe(true);
  });
});

describe("aucun mot lu ne reste en mémoire une fois le masque rendu (#916)", () => {
  let espions: { mockRestore: () => void }[] = [];
  afterEach(() => {
    for (const espion of espions) espion.mockRestore();
    espions = [];
  });

  test("une table où le masque a mis un mot du texte ne sert plus au texte suivant", () => {
    const ecrire = Map.prototype.set;
    let ecrites = new Map<Map<unknown, unknown>, string[]>();
    espions.push(
      spyOn(Map.prototype, "set").mockImplementation(function (
        this: Map<unknown, unknown>,
        cle: unknown,
        valeur: unknown,
      ) {
        if (typeof cle === "string")
          ecrire.call(ecrites, this, [...(ecrites.get(this) ?? []), cle]);
        return ecrire.call(this, cle, valeur);
      }),
    );
    const tablesDe = (texte: string) => {
      ecrites = new Map();
      maskSecretsInText(texte);
      return ecrites;
    };
    const premiere = tablesDe("curl -u admin:zz916 https://a && token=zz916b");
    // Témoin : le masque met bien des mots du texte dans une table, secret compris.
    const mots = [...premiere.values()].flat();
    expect(mots).toContain("admin:zz916");
    expect(mots).toContain("token");

    const seconde = tablesDe("wget -u autre:zz917 https://b && passwd=zz917b");
    expect([...seconde.values()].flat()).toContain("autre:zz917");
    for (const table of seconde.keys()) expect(premiere.has(table)).toBe(false);
  });
});
