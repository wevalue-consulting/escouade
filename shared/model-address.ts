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
 * Escouade (#486) : la forme de `ANTHROPIC_BASE_URL` et de `GOOGLE_GENERATIVE_AI_BASE_URL`, une
 * seule pour le serveur et les harnais.
 *
 * L'exploitant écrit l'adresse de l'API avec sa version : `https://api.anthropic.com/v1`,
 * `https://generativelanguage.googleapis.com/v1beta`. C'est la forme que le serveur et le SDK d'IA
 * du runtime (`@ai-sdk/anthropic`, `@ai-sdk/google`) prennent telle quelle, avant d'y ajouter
 * `/messages` ou `/models/…`. Les bibliothèques d'`agent-langgraph`, elles, ajoutent la version
 * elles-mêmes : `@langchain/anthropic` ajoute `/v1/messages`, `@langchain/google-genai` ajoute
 * `/<version>/models/…`. La même valeur donnait donc `…/v1/v1/messages` d'un côté et le bon chemin
 * de l'autre.
 *
 * Toute adresse est lue ici, une fois, et coupée en deux : sa racine et sa version. Écrite sans
 * version, elle prend celle de l'API (`v1` pour Anthropic, `v1beta` pour Google) ; une barre finale
 * ne compte pas. Le serveur garde l'adresse avec sa version ({@link apiAddress}, `versioned`), et
 * chaque harnais donne à sa bibliothèque la racine, et la version quand elle la prend à part.
 *
 * Anthropic n'a qu'une version, `v1`, que son SDK écrit en dur : un autre segment final (`/v2`)
 * fait partie de la racine, des deux côtés. Google en a plusieurs (`v1`, `v1beta`, `v1alpha`), que
 * sa bibliothèque prend à part.
 */
export type VersionedProvider = "anthropic" | "google";

/** La version que chaque API reconnaît à la fin d'une adresse, et celle qu'elle prend sans. */
const API_VERSION: Readonly<
  Record<VersionedProvider, { readonly final: RegExp; readonly defaut: string }>
> = {
  anthropic: { final: /\/(v1)$/, defaut: "v1" },
  google: { final: /\/(v\d+(?:alpha|beta)?)$/, defaut: "v1beta" },
};

/** Une adresse de modèle écrite, lue : sa racine, sa version, et les deux réunies. */
export type ApiAddress = {
  /** Sans version ni barre finale : `https://api.anthropic.com`. */
  readonly root: string;
  /** `v1`, `v1beta`… : celle qui était écrite, ou celle de l'API. */
  readonly version: string;
  /** La racine suivie de sa version : `https://api.anthropic.com/v1`. */
  readonly versioned: string;
};

/**
 * L'adresse écrite pour Anthropic ou Google, ramenée à sa racine et à sa version. Les espaces
 * autour et les barres finales sont retirés ; une adresse vide reste vide, et c'est à l'appelant de
 * la refuser ({@link botModelAddress}, `requireModelAddress` du serveur).
 */
export function apiAddress(
  provider: VersionedProvider,
  written: string,
): ApiAddress {
  const sansBarre = written.trim().replace(/\/+$/, "");
  const { final, defaut } = API_VERSION[provider];
  const lue = final.exec(sansBarre);
  const root = lue ? sansBarre.slice(0, -lue[0].length) : sansBarre;
  const version = lue?.[1] ?? defaut;
  return { root, version, versioned: `${root}/${version}` };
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
