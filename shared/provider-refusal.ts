// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { OutcomeLanguage } from "./approval-outcomes";

/**
 * Escouade (#322) : ce que lit la personne quand le fournisseur du modèle refuse un tour, dans les
 * deux langues de l'interface.
 *
 * Le serveur écrit la phrase anglaise, et seulement elle (`server/src/agents/provider-refusal.ts` et
 * `server/src/model-billing.ts`, qui la prennent ici). C'est elle que portent le RUN_ERROR du tour,
 * ce qu'il rejoue quand on rouvre la conversation, les messages hors du navigateur, et ce que lit un
 * collègue IA qui en consultait un autre (`server/src/agents/equipe.ts` la reconnaît). L'interface la
 * reconnaît ici et la dit dans sa langue ({@link providerRefusalForPerson}), par
 * `app/src/lib/i18n/server-words.ts`, jamais directement. Les deux langues sont écrites au même
 * endroit : une phrase anglaise qui change change aussi sa reconnaissance.
 *
 * Seule une phrase écrite exactement par {@link providerRefusalWords} est reconnue. Toute autre passe
 * telle quelle : mieux vaut l'anglais exact qu'une traduction inventée.
 */

/** Ce qui n'a pas marché, pour autant que la personne ait besoin de le savoir. */
export type RefusalKind =
  | "key"
  | "billing"
  | "rate_limit"
  | "model"
  | "too_many_tools"
  | "too_long"
  /** Escouade (#2083) : une seule transcription jointe dépasse déjà la mémoire du modèle. */
  | "too_long_transcript"
  | "too_large"
  /** Escouade (#1831) : le modèle ne lit pas les images. */
  | "image"
  /** Escouade (#1831) : plus d'images dans la conversation que le modèle n'en accepte. */
  | "too_many_images"
  | "provider_down"
  | "other";

/** Le fournisseur qu'on ne sait pas nommer : une passerelle, un hôte compatible OpenAI. */
export const UNNAMED_PROVIDER = "Your model provider";

/** Qui refuse, et ce que la personne peut y faire. */
export type RefusalAudience = {
  /** "OpenAI", "Anthropic", … ou {@link UNNAMED_PROVIDER}. */
  provider: string;
  /** La personne s'est connectée à son abonnement, elle n'a pas collé de clé. */
  signIn: boolean;
  /** L'édition personnelle : une seule personne, pas d'administrateur à qui le dire. */
  personal: boolean;
};

/** Une phrase par cas : la clé, selon qu'on s'est connecté ou non ; l'autre refus, selon l'édition. */
type Variant =
  | Exclude<RefusalKind, "key" | "other">
  | "key"
  | "key_sign_in"
  | "other"
  | "other_personal";

type EnglishWords = {
  /** Le fournisseur en tête de phrase. */
  provider: string;
  /** Le même au milieu d'une phrase. */
  who: string;
  /** Ce que le fournisseur a dit, pour le refus faute de crédit. */
  said: string;
};

type FrenchWords = {
  /** Le fournisseur en tête de phrase : « OpenAI », « Le fournisseur du modèle ». */
  sujet: string;
  /** « à OpenAI », « au fournisseur du modèle ». */
  a: string;
  /** « chez OpenAI », « chez le fournisseur du modèle ». */
  chez: string;
  said: string;
};

/** Les phrases anglaises, mot pour mot celles d'avant #322 : le serveur et ses tests les lisent. */
const ENGLISH: Readonly<Record<Variant, (w: EnglishWords) => string>> = {
  key_sign_in: (w) =>
    `${w.provider} didn't accept your sign-in. Sign in to ${w.who} again, then resend your message.`,
  key: (w) =>
    `${w.provider} didn't accept the API key. Check that it's set, correct and still active, then try again.`,
  billing: (w) =>
    `${w.provider} didn't answer: the account is out of credit or has reached its spending limit. Add credit or raise the limit with ${w.who}, then try again. ${w.provider} said: "${w.said}"`,
  rate_limit: (w) =>
    `${w.provider} is limiting how many requests this account can send. Wait a minute, then try again.`,
  model: (w) =>
    `${w.provider} doesn't offer the model this Bot uses, or this account can't use it. Choose another model, then try again.`,
  too_many_tools: (w) =>
    `${w.provider} turned down the request because this Bot has more tools than the model accepts. Remove some of this Bot's apps, then try again.`,
  too_long: (w) =>
    `${w.provider} turned down the request because this conversation is too long for the model. Start a new conversation, then try again.`,
  too_long_transcript: (w) =>
    `${w.provider} turned down the request because this transcript is too long for the model. Split the file in two, then ask for a draft of each part in a new topic. A model with a longer memory may read it whole.`,
  too_large: (w) =>
    `${w.provider} turned down the request because it was too large. Remove some attachments or start a new conversation, then try again.`,
  image: (w) =>
    `${w.provider} turned down the request because this model can't read images. Choose another model, then try again. To keep this model, start a new conversation without an image.`,
  too_many_images: (w) =>
    `${w.provider} turned down the request because this conversation has more images than the model accepts. Start a new conversation with only the images you need, or choose another model, then try again.`,
  provider_down: (w) =>
    `${w.provider} is having problems right now. Wait a few minutes, then try again.`,
  other_personal: (w) =>
    `${w.provider} turned down the request. Try again, or choose another model if it keeps happening.`,
  other: (w) =>
    `${w.provider} turned down the request. Try again, or ask an admin if it keeps happening.`,
};

/** Les mêmes, pour la personne qui lit l'interface en français. */
const FRENCH: Readonly<Record<Variant, (w: FrenchWords) => string>> = {
  key_sign_in: (w) =>
    `${w.sujet} n'a pas accepté votre connexion. Reconnectez-vous ${w.a}, puis renvoyez votre message.`,
  key: (w) =>
    `${w.sujet} n'a pas accepté la clé d'API. Vérifiez qu'elle est renseignée, exacte et toujours active, puis réessayez.`,
  billing: (w) =>
    `${w.sujet} n'a pas répondu : le compte n'a plus de crédit ou a atteint sa limite de dépenses. Ajoutez du crédit ou relevez la limite ${w.chez}, puis réessayez. ${w.sujet} a répondu : « ${w.said} »`,
  rate_limit: (w) =>
    `${w.sujet} limite le nombre de demandes que ce compte peut envoyer. Attendez une minute, puis réessayez.`,
  model: (w) =>
    `${w.sujet} ne propose pas le modèle de ce collègue IA, ou ce compte ne peut pas l'utiliser. Choisissez un autre modèle, puis réessayez.`,
  too_many_tools: (w) =>
    `${w.sujet} a refusé la demande : ce collègue IA a plus d'outils que le modèle n'en accepte. Retirez-lui des applications, puis réessayez.`,
  too_long: (w) =>
    `${w.sujet} a refusé la demande : cette conversation est trop longue pour le modèle. Commencez une nouvelle conversation, puis réessayez.`,
  too_long_transcript: (w) =>
    `${w.sujet} a refusé la demande : cette transcription est trop longue pour le modèle. Coupez le fichier en deux, puis demandez un brouillon de chaque partie dans un nouveau sujet. Un modèle à plus grande mémoire peut la lire en entier.`,
  too_large: (w) =>
    `${w.sujet} a refusé la demande : elle était trop volumineuse. Retirez des pièces jointes ou commencez une nouvelle conversation, puis réessayez.`,
  image: (w) =>
    `${w.sujet} a refusé la demande : ce modèle ne lit pas les images. Choisissez un autre modèle, puis réessayez. Pour garder ce modèle, commencez une nouvelle conversation sans image.`,
  too_many_images: (w) =>
    `${w.sujet} a refusé la demande : cette conversation contient plus d'images que le modèle n'en accepte. Commencez une nouvelle conversation avec les seules images utiles, ou choisissez un autre modèle, puis réessayez.`,
  provider_down: (w) =>
    `${w.sujet} rencontre des difficultés en ce moment. Attendez quelques minutes, puis réessayez.`,
  other_personal: (w) =>
    `${w.sujet} a refusé la demande. Réessayez, ou choisissez un autre modèle si cela se reproduit.`,
  other: (w) =>
    `${w.sujet} a refusé la demande. Réessayez, ou prévenez un administrateur si cela se reproduit.`,
};

/**
 * Escouade (#505, spec 15 §2) : où la personne lit le refus. Dans un sujet, une conversation avec un
 * collègue IA seul, les refus « trop long » et « trop volumineux », et ceux des images (#1831), parlent
 * de nouveau sujet. Partout ailleurs (un groupe, la conversation d'une tâche confiée, une
 * consultation, une tâche programmée), la phrase reste celle d'une conversation.
 */
export type RefusalPlace = "conversation" | "subject";

/**
 * Les phrases d'un sujet, pour les refus qui disent quoi recommencer. Le serveur écrit toujours la
 * phrase d'une conversation, la seule que {@link providerRefusalForPerson} reconnaît : l'interface la
 * dit ensuite pour un sujet. Celles-ci ne sont donc jamais lues, seulement écrites.
 */
const SUBJECT_ENGLISH: Readonly<
  Partial<Record<Variant, (w: EnglishWords) => string>>
> = {
  too_long: (w) =>
    `${w.provider} turned down the request because this topic is too long for the model. Start a new topic, then try again.`,
  too_large: (w) =>
    `${w.provider} turned down the request because it was too large. Remove some attachments or start a new topic, then try again.`,
  image: (w) =>
    `${w.provider} turned down the request because this model can't read images. Choose another model, then try again. To keep this model, start a new topic without an image.`,
  too_many_images: (w) =>
    `${w.provider} turned down the request because this topic has more images than the model accepts. Start a new topic with only the images you need, or choose another model, then try again.`,
};

const SUBJECT_FRENCH: Readonly<
  Partial<Record<Variant, (w: FrenchWords) => string>>
> = {
  too_long: (w) =>
    `${w.sujet} a refusé la demande : ce sujet est trop long pour le modèle. Commencez un nouveau sujet, puis réessayez.`,
  too_large: (w) =>
    `${w.sujet} a refusé la demande : elle était trop volumineuse. Retirez des pièces jointes ou commencez un nouveau sujet, puis réessayez.`,
  image: (w) =>
    `${w.sujet} a refusé la demande : ce modèle ne lit pas les images. Choisissez un autre modèle, puis réessayez. Pour garder ce modèle, commencez un nouveau sujet sans image.`,
  too_many_images: (w) =>
    `${w.sujet} a refusé la demande : ce sujet contient plus d'images que le modèle n'en accepte. Commencez un nouveau sujet avec les seules images utiles, ou choisissez un autre modèle, puis réessayez.`,
};

function variantOf(kind: RefusalKind, audience: RefusalAudience): Variant {
  if (kind === "key") return audience.signIn ? "key_sign_in" : "key";
  if (kind === "other") return audience.personal ? "other_personal" : "other";
  return kind;
}

function englishWords(provider: string, said: string): EnglishWords {
  return {
    provider,
    who: provider === UNNAMED_PROVIDER ? "your model provider" : provider,
    said,
  };
}

function frenchWords(provider: string, said: string): FrenchWords {
  const unnamed = provider === UNNAMED_PROVIDER;
  return {
    sujet: unnamed ? "Le fournisseur du modèle" : provider,
    a: unnamed ? "au fournisseur du modèle" : `à ${provider}`,
    chez: unnamed ? "chez le fournisseur du modèle" : `chez ${provider}`,
    said,
  };
}

/**
 * La phrase d'un refus : ce qui s'est passé, avec qui, et la seule chose à faire. `said`, ce que le
 * fournisseur a dit, n'est repris que par le refus faute de crédit.
 */
export function providerRefusalWords(
  kind: RefusalKind,
  audience: RefusalAudience,
  said: string,
  language: OutcomeLanguage = "en",
): string {
  const variant = variantOf(kind, audience);
  return language === "fr"
    ? FRENCH[variant](frenchWords(audience.provider, said))
    : ENGLISH[variant](englishWords(audience.provider, said));
}

/**
 * Des marques que le texte d'un fournisseur ne porte pas : des caractères d'usage privé. Écrits en
 * échappements (#344) : tels quels, ils sont invisibles, et un diff les montrait comme des vides.
 */
const PROVIDER = "\uE000";
const WHO = "\uE001";
const SAID = "\uE002";

/** Chaque phrase anglaise en motif : le fournisseur et ce qu'il a dit sont lus, le reste est exact. */
let patterns: { variant: Variant; pattern: RegExp }[] | undefined;

function patternsOfEnglish() {
  patterns ??= (Object.keys(ENGLISH) as Variant[]).map((variant) => {
    let named = false;
    const source = ENGLISH[variant]({
      provider: PROVIDER,
      who: WHO,
      said: SAID,
    })
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/[\uE000-\uE002]/g, (mark) => {
        if (mark === SAID) return "(?<said>[\\s\\S]*)";
        if (mark === WHO) return ".+?";
        if (named) return "\\k<provider>";
        named = true;
        return "(?<provider>.+?)";
      });
    return { variant, pattern: new RegExp(`^${source}$`) };
  });
  return patterns;
}

/**
 * Une phrase du serveur sur le refus d'un fournisseur, dans la langue de l'interface. Undefined pour
 * tout autre texte : une phrase n'est reconnue que si elle est mot pour mot l'une de celles que le
 * serveur écrit, fournisseur compris.
 *
 * `place` dit où la personne la lit : dans un sujet, les refus qui disent de recommencer parlent de
 * nouveau sujet ({@link RefusalPlace}).
 */
export function providerRefusalForPerson(
  text: string,
  language: OutcomeLanguage = "en",
  place: RefusalPlace = "conversation",
): string | undefined {
  const sentence = text.trim();
  for (const { variant, pattern } of patternsOfEnglish()) {
    const found = sentence.match(pattern)?.groups;
    if (!found) continue;
    const provider = found.provider ?? "";
    const said = found.said ?? "";
    // Le milieu de phrase suit le fournisseur de tête : « your model provider » pour celui sans nom.
    if (ENGLISH[variant](englishWords(provider, said)) !== sentence) continue;
    if (place === "subject") {
      const subject =
        language === "fr"
          ? SUBJECT_FRENCH[variant]?.(frenchWords(provider, said))
          : SUBJECT_ENGLISH[variant]?.(englishWords(provider, said));
      if (subject) return subject;
    }
    return language === "fr"
      ? FRENCH[variant](frenchWords(provider, said))
      : sentence;
  }
  return undefined;
}
