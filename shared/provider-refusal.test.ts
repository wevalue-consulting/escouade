// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  providerRefusalForPerson,
  providerRefusalWords,
  type RefusalAudience,
  type RefusalKind,
  UNNAMED_PROVIDER,
} from "./provider-refusal";

/**
 * Escouade (#322) : le refus du fournisseur du modèle, que le serveur écrit en anglais dans le
 * RUN_ERROR, se lit en français dans l'interface en français. Avant, la personne lisait « Your model
 * provider is having problems right now. Wait a few minutes, then try again. »
 */

const KINDS: RefusalKind[] = [
  "key",
  "billing",
  "rate_limit",
  "model",
  "too_many_tools",
  "too_long",
  "too_long_transcript",
  "too_large",
  "image",
  "too_many_images",
  "provider_down",
  "other",
];

/** Chaque phrase que le serveur peut écrire : chaque sorte, chaque variante, nommé ou non. */
const AUDIENCES: RefusalAudience[] = [
  UNNAMED_PROVIDER,
  "OpenAI",
  "Claude",
].flatMap((provider) => [
  { provider, signIn: false, personal: false },
  { provider, signIn: true, personal: false },
  { provider, signIn: false, personal: true },
]);
const SAID = 'You have no credits remaining. See "billing".';
const every = KINDS.flatMap((kind) =>
  AUDIENCES.map((audience) => ({ kind, audience })),
);

/** Ce que le glossaire écarte, et l'anglais qui ne doit pas rester. */
const NOT_FRENCH = [
  /\bBot\b/,
  /\badmin\b/,
  /approbation/,
  /Réglages/,
  /OpenBot/,
  /plugin/i,
  /connecteur/,
  /e-mail/,
  /utilisateur/,
  /’/, // l'apostrophe courbe
  /—/, // le tiret cadratin
  /\S[:;?!]/, // pas d'espace avant la ponctuation haute
  /turned down|try again|provider|didn't|request/i,
];

describe("le refus du fournisseur du modèle, dans la langue de l'interface (#322)", () => {
  test("l'anglais reste mot pour mot celui que lisaient le serveur et ses tests", () => {
    expect(
      providerRefusalWords(
        "provider_down",
        { provider: UNNAMED_PROVIDER, signIn: false, personal: false },
        "",
      ),
    ).toBe(
      "Your model provider is having problems right now. Wait a few minutes, then try again.",
    );
    expect(
      providerRefusalWords(
        "billing",
        { provider: UNNAMED_PROVIDER, signIn: false, personal: false },
        "Plus de crédit.",
      ),
    ).toBe(
      'Your model provider didn\'t answer: the account is out of credit or has reached its spending limit. Add credit or raise the limit with your model provider, then try again. Your model provider said: "Plus de crédit."',
    );
    expect(
      providerRefusalWords(
        "key",
        { provider: "Claude", signIn: true, personal: false },
        "",
      ),
    ).toBe(
      "Claude didn't accept your sign-in. Sign in to Claude again, then resend your message.",
    );
  });

  test("chaque phrase du serveur se lit en français, et l'interface en anglais la garde telle quelle", () => {
    for (const { kind, audience } of every) {
      const sent = providerRefusalWords(kind, audience, SAID);
      const french = providerRefusalForPerson(sent, "fr");
      expect(french).toBe(providerRefusalWords(kind, audience, SAID, "fr"));
      expect(providerRefusalForPerson(sent, "en")).toBe(sent);
      // Le fournisseur nommé garde son nom ; ce que le fournisseur a dit reste dans sa langue.
      if (audience.provider !== UNNAMED_PROVIDER)
        expect(french).toContain(audience.provider);
    }
  });

  test("le français suit le glossaire et la typographie de l'interface", () => {
    for (const { kind, audience } of every) {
      const french = providerRefusalWords(kind, audience, "", "fr");
      for (const pattern of NOT_FRENCH)
        if (pattern.test(french))
          throw new Error(`${pattern} dans : ${french}`);
    }
    expect(
      providerRefusalWords(
        "provider_down",
        { provider: UNNAMED_PROVIDER, signIn: false, personal: false },
        "",
        "fr",
      ),
    ).toBe(
      "Le fournisseur du modèle rencontre des difficultés en ce moment. Attendez quelques minutes, puis réessayez.",
    );
    expect(
      providerRefusalWords(
        "billing",
        { provider: "OpenAI", signIn: false, personal: false },
        "You have no credits remaining.",
        "fr",
      ),
    ).toBe(
      "OpenAI n'a pas répondu : le compte n'a plus de crédit ou a atteint sa limite de dépenses. Ajoutez du crédit ou relevez la limite chez OpenAI, puis réessayez. OpenAI a répondu : « You have no credits remaining. »",
    );
    expect(
      providerRefusalWords(
        "key",
        { provider: UNNAMED_PROVIDER, signIn: true, personal: false },
        "",
        "fr",
      ),
    ).toBe(
      "Le fournisseur du modèle n'a pas accepté votre connexion. Reconnectez-vous au fournisseur du modèle, puis renvoyez votre message.",
    );
  });

  test("tout autre texte passe : un collègue IA qui échoue dans ses mots, une phrase retouchée", () => {
    const down = providerRefusalWords(
      "provider_down",
      { provider: "OpenAI", signIn: false, personal: false },
      "",
    );
    for (const text of [
      "The model requested a tool that was not offered for this run.",
      "AI SDK stream error",
      `${down} Then call support.`,
      down.replace("a few minutes", "an hour"),
      // Le milieu de phrase ne suit pas le fournisseur de tête : ce n'est pas une phrase du serveur.
      'OpenAI didn\'t answer: the account is out of credit or has reached its spending limit. Add credit or raise the limit with Anthropic, then try again. OpenAI said: "x"',
      "",
    ])
      expect(providerRefusalForPerson(text, "fr")).toBeUndefined();
  });

  /*
   * #344, point 4 : les marques qui lisent le fournisseur dans une phrase sont des caractères d'usage
   * privé, invisibles. Écrits tels quels, le diff les montrait comme `""` et `/[-]/g`, qu'on lit
   * comme une chaîne vide et une classe qui contient un tiret. Ils s'écrivent en échappements.
   */
  test("le code, et ce test, ne portent aucun caractère d'usage privé écrit tel quel", () => {
    // Ce test aussi : son motif s'écrit avec les mêmes caractères, et s'y glissait de même.
    const invisibles = [
      "./provider-refusal.ts",
      "./provider-refusal.test.ts",
    ].flatMap((fichier) => {
      const source = readFileSync(new URL(fichier, import.meta.url), "utf8");
      return [...source.matchAll(/[\uE000-\uF8FF]/g)].map(
        (found) =>
          `${fichier}, U+${found[0].codePointAt(0)?.toString(16).toUpperCase()}, ligne ${
            source.slice(0, found.index).split("\n").length
          }`,
      );
    });
    expect(invisibles).toEqual([]);
  });
});

/*
 * Escouade (#505, spec 15 §2) : dans un sujet, une conversation avec un collègue IA seul, les refus
 * « trop long » et « trop volumineux » parlent de nouveau sujet. Le serveur écrit toujours la même
 * phrase anglaise ; un groupe, une tâche confiée et une consultation gardent leur texte.
 */
const DU_SUJET: RefusalKind[] = [
  "too_long",
  "too_large",
  "image",
  "too_many_images",
];

describe("le refus d'un sujet parle de nouveau sujet (#505)", () => {
  const audience = { provider: "OpenAI", signIn: false, personal: false };

  test("trop long et trop volumineux, dans les deux langues", () => {
    const tooLong = providerRefusalWords("too_long", audience, "");
    const tooLarge = providerRefusalWords("too_large", audience, "");
    expect(providerRefusalForPerson(tooLong, "fr", "subject")).toBe(
      "OpenAI a refusé la demande : ce sujet est trop long pour le modèle. Commencez un nouveau sujet, puis réessayez.",
    );
    expect(providerRefusalForPerson(tooLarge, "fr", "subject")).toBe(
      "OpenAI a refusé la demande : elle était trop volumineuse. Retirez des pièces jointes ou commencez un nouveau sujet, puis réessayez.",
    );
    expect(providerRefusalForPerson(tooLong, "en", "subject")).toBe(
      "OpenAI turned down the request because this topic is too long for the model. Start a new topic, then try again.",
    );
    expect(providerRefusalForPerson(tooLarge, "en", "subject")).toBe(
      "OpenAI turned down the request because it was too large. Remove some attachments or start a new topic, then try again.",
    );
  });

  /*
   * #1831 : l'image qu'un modèle ne prend pas. Les images d'un sujet repartent à chaque message : sans
   * autre modèle ni nouveau sujet, le message suivant est refusé aussi. La phrase dit donc les deux.
   */
  test("une image que le modèle ne lit pas, ou trop d'images : la phrase dit quoi faire (#1831)", () => {
    const image = providerRefusalWords("image", audience, "");
    const tooMany = providerRefusalWords("too_many_images", audience, "");
    expect(providerRefusalForPerson(image, "fr")).toBe(
      "OpenAI a refusé la demande : ce modèle ne lit pas les images. Choisissez un autre modèle, puis réessayez. Pour garder ce modèle, commencez une nouvelle conversation sans image.",
    );
    expect(providerRefusalForPerson(image, "fr", "subject")).toBe(
      "OpenAI a refusé la demande : ce modèle ne lit pas les images. Choisissez un autre modèle, puis réessayez. Pour garder ce modèle, commencez un nouveau sujet sans image.",
    );
    expect(providerRefusalForPerson(image, "en", "subject")).toBe(
      "OpenAI turned down the request because this model can't read images. Choose another model, then try again. To keep this model, start a new topic without an image.",
    );
    expect(providerRefusalForPerson(tooMany, "fr")).toBe(
      "OpenAI a refusé la demande : cette conversation contient plus d'images que le modèle n'en accepte. Commencez une nouvelle conversation avec les seules images utiles, ou choisissez un autre modèle, puis réessayez.",
    );
    expect(providerRefusalForPerson(tooMany, "fr", "subject")).toBe(
      "OpenAI a refusé la demande : ce sujet contient plus d'images que le modèle n'en accepte. Commencez un nouveau sujet avec les seules images utiles, ou choisissez un autre modèle, puis réessayez.",
    );
    expect(providerRefusalForPerson(tooMany, "en", "subject")).toBe(
      "OpenAI turned down the request because this topic has more images than the model accepts. Start a new topic with only the images you need, or choose another model, then try again.",
    );
  });

  test("ailleurs, et pour les autres refus, la phrase ne change pas", () => {
    for (const { kind, audience: who } of every) {
      const sent = providerRefusalWords(kind, who, SAID);
      for (const language of ["fr", "en"] as const) {
        const elsewhere = providerRefusalForPerson(sent, language);
        expect(providerRefusalForPerson(sent, language, "conversation")).toBe(
          elsewhere,
        );
        if (!DU_SUJET.includes(kind))
          expect(providerRefusalForPerson(sent, language, "subject")).toBe(
            elsewhere,
          );
      }
    }
  });

  test("le français d'un sujet suit le glossaire et ne parle plus de conversation", () => {
    for (const kind of DU_SUJET)
      for (const who of AUDIENCES) {
        const french = providerRefusalForPerson(
          providerRefusalWords(kind, who, ""),
          "fr",
          "subject",
        );
        expect(french).toContain("nouveau sujet");
        expect(french).not.toContain("conversation");
        for (const pattern of NOT_FRENCH)
          if (pattern.test(french ?? ""))
            throw new Error(`${pattern} dans : ${french}`);
      }
  });

  test("le serveur n'écrit pas la phrase d'un sujet : elle n'est pas reconnue", () => {
    const subject = providerRefusalForPerson(
      providerRefusalWords("too_long", audience, ""),
      "en",
      "subject",
    );
    expect(providerRefusalForPerson(subject ?? "", "fr")).toBeUndefined();
  });
});
