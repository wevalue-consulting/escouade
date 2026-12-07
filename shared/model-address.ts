// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { baseUrlVariableFor, providerSpec } from "./model-providers";

/**
 * Escouade (#438, suite de #175) : un harnais ne joint son fournisseur de modèle qu'à l'adresse que
 * l'exploitant a écrite.
 *
 * Sans adresse, chaque bibliothèque prend l'adresse publique de son fournisseur
 * (`api.openai.com`, `api.anthropic.com`, `generativelanguage.googleapis.com`) : une clé Albert, ou
 * une clé Google posée pour un autre usage, y partait avec les conversations. Le harnais refuse
 * donc de démarrer, clé ou pas clé, avec un message qui nomme la variable à écrire.
 *
 * Le serveur a sa propre règle (`server/src/model-address.ts`) ; celle-ci est celle des harnais
 * (`agent-bot`, `agent-langgraph`) et des exemples (`examples/*-bot`), qui ne passent pas par lui.
 */

type Environment = Record<string, string | undefined>;

/** Les adresses données en exemple dans le refus, jamais appelées par le code. */
const ADDRESS_EXAMPLES: Readonly<Record<string, string>> = {
  openai:
    " (Albert : https://albert.api.etalab.gouv.fr/v1 ; OpenAI : https://api.openai.com/v1)",
};

/** Le refus de démarrer d'un harnais dont l'adresse de fournisseur, `variable`, n'est pas écrite. */
export function botAddressRefusal(
  variable: string,
  provider = "openai",
): string {
  const example = ADDRESS_EXAMPLES[providerSpec(provider)?.id ?? ""] ?? "";
  return `${variable} n'est pas écrite : ce Bot n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans ${variable}${example}, puis redémarrez ce Bot.`;
}

/**
 * L'adresse écrite pour le fournisseur de ce harnais, ou le refus de démarrer. Une valeur vide ou
 * faite d'espaces compte comme absente : Compose passe `${OPENAI_BASE_URL:-}`. Un fournisseur
 * inconnu n'a pas d'adresse à lire : le harnais le refuse avant, avec son propre message.
 */
export function botModelAddress(
  provider: string | undefined,
  environment: Environment,
): { address: string } | { refusal: string } {
  const variable = baseUrlVariableFor(provider);
  if (!variable)
    return { refusal: `BOT_PROVIDER=${provider} n'a pas d'adresse connue.` };
  const address = environment[variable]?.trim();
  if (address) return { address };
  return { refusal: botAddressRefusal(variable, provider) };
}
