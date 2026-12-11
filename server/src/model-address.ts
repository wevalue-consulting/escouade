// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  API_ADDRESS_EXAMPLES,
  apiAddressProblem,
} from "@openbot/shared/model-address";
import { productName } from "@openbot/shared/product-name";

/**
 * Escouade (#175, spec 08 §1) : une clé de modèle ne part que vers l'adresse que l'exploitant a
 * écrite.
 *
 * `OPENAI_API_KEY` va avec `OPENAI_BASE_URL`, `ANTHROPIC_API_KEY` avec `ANTHROPIC_BASE_URL`, et une
 * clé de genre « Modèle » du coffre avec l'adresse du fournisseur du paquet. Sans adresse, les
 * bibliothèques et l'ancien code prenaient l'adresse publique du fournisseur (`api.openai.com`,
 * `api.anthropic.com`) : une clé Albert partait alors chez OpenAI, et une conversation avec elle.
 * Plus aucune adresse n'est devinée ; OpenAI ou Anthropic en direct restent possibles, en écrivant
 * leur adresse.
 *
 * Trois barrières, toutes lues ici :
 *
 * - au démarrage, une clé posée par variable sans son adresse refuse le démarrage
 *   ({@link modelKeyWithoutAddress}, appelée par `loadConfig`) ;
 * - une clé du coffre sans adresse est ignorée : le démarrage avertit, et chaque appel au modèle est
 *   refusé ({@link ModelAddressMissingError}, levée par `resolveModelApiKey`). Un refus de démarrer
 *   à cause d'une ligne en base empêcherait l'administrateur d'ouvrir l'écran qui la retire ;
 * - Administration > Identifiants refuse d'enregistrer une clé de genre « Modèle » sans adresse
 *   ({@link modelCredentialRefusal}).
 *
 * Les textes sont construits à l'appel : ils citent le nom du produit, lu dans le paquet après
 * l'import de ce module (`shared/product-name.ts`).
 */

type Environment = Record<string, string | undefined>;

export type ModelProvider = "openai" | "anthropic";

/** La variable de la clé de chaque fournisseur. */
export const MODEL_KEY_VARIABLE: Readonly<Record<ModelProvider, string>> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
};

/** La variable de l'adresse de chaque fournisseur. */
export const MODEL_ADDRESS_VARIABLE: Readonly<Record<ModelProvider, string>> = {
  openai: "OPENAI_BASE_URL",
  anthropic: "ANTHROPIC_BASE_URL",
};

/**
 * Escouade (#438) : la clé de Google et son adresse. Le serveur ne s'en sert pas, mais Compose la
 * passe telle quelle aux harnais (`agent-langgraph`, le harnais publié choisi), dont la bibliothèque
 * prenait sans elle `generativelanguage.googleapis.com`. Lue au démarrage seulement : un harnais
 * publié, qui n'est pas construit depuis ce dépôt, ne la voit pas autrement.
 */
const GOOGLE_KEY_VARIABLE = "GOOGLE_API_KEY";
const GOOGLE_ADDRESS_VARIABLE = "GOOGLE_GENERATIVE_AI_BASE_URL";

/** Les adresses données en exemple dans le refus du démarrage, jamais appelées par le code. */
const ADDRESS_EXAMPLES: Readonly<Record<ModelProvider, string>> = {
  openai:
    "Albert : https://albert.api.etalab.gouv.fr/v1 ; OpenAI : https://api.openai.com/v1",
  anthropic: "Anthropic : https://api.anthropic.com/v1",
};

/** L'adresse écrite pour ce fournisseur, ou `undefined`. Une valeur vide compte comme absente. */
export function modelAddress(
  provider: ModelProvider,
  environment: Environment,
): string | undefined {
  return environment[MODEL_ADDRESS_VARIABLE[provider]]?.trim() || undefined;
}

/** Le refus du démarrage pour une clé posée par variable sans son adresse. */
export function environmentKeyRefusal(provider: ModelProvider): string {
  const key = MODEL_KEY_VARIABLE[provider];
  const address = MODEL_ADDRESS_VARIABLE[provider];
  return `${key} est posée, mais pas ${address} : ${productName()} n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans ${address} (${ADDRESS_EXAMPLES[provider]}), puis redémarrez ${productName()}.`;
}

/** Le refus de chaque appel au modèle quand la clé vient du coffre et que l'adresse manque. */
export function storedKeyRefusal(provider: ModelProvider): string {
  const address = MODEL_ADDRESS_VARIABLE[provider];
  return `Une clé de modèle est enregistrée dans Administration > Identifiants, mais ${address} n'est pas écrite : ${productName()} ne s'en sert pas. Écrivez l'adresse du fournisseur dans ${address}, puis redémarrez ${productName()}.`;
}

/**
 * La première clé posée par variable sans son adresse, dite comme le refus du démarrage, ou `null`.
 * Les trois fournisseurs sont lus (Google depuis #438), quel que soit celui du paquet : une clé posée part d'un endroit ou
 * d'un autre (la voix d'un appel, un harnais, un outil), et rien ne doit l'envoyer sans adresse.
 */
export function modelKeyWithoutAddress(
  environment: Environment,
): string | null {
  for (const provider of ["openai", "anthropic"] as const) {
    if (
      environment[MODEL_KEY_VARIABLE[provider]]?.trim() &&
      !modelAddress(provider, environment)
    )
      return environmentKeyRefusal(provider);
  }
  if (
    environment[GOOGLE_KEY_VARIABLE]?.trim() &&
    !environment[GOOGLE_ADDRESS_VARIABLE]?.trim()
  )
    return `${GOOGLE_KEY_VARIABLE} est posée, mais pas ${GOOGLE_ADDRESS_VARIABLE} : ${productName()} n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans ${GOOGLE_ADDRESS_VARIABLE}, puis redémarrez ${productName()}.`;
  return null;
}

/**
 * Escouade (#486) : la première adresse d'Anthropic ou de Google écrite mais inutilisable (sans
 * hôte, relative, avec une requête : {@link apiAddressProblem}), dite comme le refus du démarrage, ou
 * `null`. Lue que la clé soit posée ou non : Compose passe la valeur telle quelle aux harnais, et
 * `${PASSERELLE}/v1beta` avec `PASSERELLE` vide, réduite à `/v1beta`, menait la bibliothèque de
 * Google à son adresse publique.
 */
export function malformedModelAddress(environment: Environment): string | null {
  for (const [provider, variable] of [
    ["anthropic", MODEL_ADDRESS_VARIABLE.anthropic],
    ["google", GOOGLE_ADDRESS_VARIABLE],
  ] as const) {
    const written = environment[variable]?.trim();
    if (!written) continue;
    const problem = apiAddressProblem(provider, written);
    if (problem)
      return `${variable} ne peut pas servir : ${problem}. ${productName()} n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez dans ${variable} l'adresse entière du fournisseur (${API_ADDRESS_EXAMPLES[provider]}), puis redémarrez ${productName()}.`;
  }
  return null;
}

/**
 * Le refus d'Administration > Identifiants pour une clé de genre « Modèle », ou `null` quand
 * l'adresse du fournisseur du paquet est écrite.
 */
export function modelCredentialRefusal(
  provider: ModelProvider,
  environment: Environment,
): string | null {
  if (modelAddress(provider, environment)) return null;
  return `Aucune adresse de modèle n'est écrite pour ce déploiement : la clé n'a pas été enregistrée. L'exploitant écrit ${MODEL_ADDRESS_VARIABLE[provider]} dans la configuration du serveur, puis redémarre ${productName()}.`;
}

/**
 * L'avertissement du démarrage pour une clé de modèle du coffre sans adresse, ou `null`.
 *
 * Le démarrage ne refuse pas : un refus à cause d'une ligne en base empêcherait l'administrateur
 * d'ouvrir l'écran qui la retire. La clé est ignorée (`resolveModelApiKey`), et le journal le dit
 * une fois. Lit les statuts seulement, jamais une valeur chiffrée.
 */
export async function storedKeyWithoutAddressWarning(input: {
  provider: ModelProvider;
  keyId: string;
  credentials: {
    list: () => Promise<
      readonly {
        kind: string;
        provider: string;
        keyId: string;
        revokedAt: Date | string | null;
      }[]
    >;
  };
  environment: Environment;
}): Promise<string | null> {
  if (modelAddress(input.provider, input.environment)) return null;
  const stored = (await input.credentials.list()).some(
    (credential) =>
      credential.kind === "model" &&
      credential.provider === input.provider &&
      credential.keyId === input.keyId &&
      credential.revokedAt === null,
  );
  if (!stored) return null;
  return JSON.stringify({
    type: "model-credential-without-address",
    provider: input.provider,
    variable: MODEL_ADDRESS_VARIABLE[input.provider],
    message: storedKeyRefusal(input.provider),
  });
}

/**
 * Un appel au modèle refusé faute d'adresse. Le message est celui qu'une personne lit : il dit la
 * variable à écrire.
 */
export class ModelAddressMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelAddressMissingError";
  }
}

/**
 * L'adresse écrite, ou le refus. Pour les appels qui construisent leur URL eux-mêmes (titres,
 * routage, apprentissage, résumé d'un appel vocal) : sans adresse, rien n'est envoyé.
 */
export function requireModelAddress(
  provider: ModelProvider,
  environment: Environment,
): string {
  const address = modelAddress(provider, environment);
  if (!address)
    throw new ModelAddressMissingError(
      `${MODEL_ADDRESS_VARIABLE[provider]} n'est pas écrite : ${productName()} n'appelle aucun modèle sans l'adresse de son fournisseur.`,
    );
  return address;
}
