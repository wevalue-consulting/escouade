// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { productName } from "@openbot/shared/product-name";
import { type AddressRule, addressRuleBroken } from "./lasuite";

/**
 * Où sont les collections Albert de ce déploiement, et avec quelle clé (#11).
 *
 * AUCUNE VARIABLE NOUVELLE. Les collections sont celles du compte Albert qui sert déjà les modèles :
 * l'adresse est `OPENAI_BASE_URL` (`https://albert.api.etalab.gouv.fr/v1` dans le profil souverain,
 * `.env.souverain.example`), la clé `OPENAI_API_KEY`. Aucune autre adresse et aucune autre clé
 * n'entrent en jeu : la recherche part chez le fournisseur qui reçoit déjà chaque conversation, avec
 * la clé qu'il connaît déjà.
 *
 * LA CLÉ DE LA CONFIGURATION, ET ELLE SEULE. Une clé de modèle rangée dans Administration >
 * Identifiants (le coffre) n'est pas lue ici : le transport n'a ni la base ni la clé de chiffrement,
 * et une clé du coffre peut servir un autre modèle que celui du déploiement. Sans `OPENAI_API_KEY`,
 * l'application reste fermée, et l'administrateur lit pourquoi.
 *
 * FERMÉ PAR DÉFAUT, À DEUX ÉTAGES. Tant que l'adresse ou la clé manque, ou ne vaut rien, l'entrée
 * n'est pas offerte et aucun appel ne part (`catalogueOffered`). Posées, rien ne part non plus tant
 * qu'un administrateur n'a pas ajouté l'application, puis accordé une collection à un collègue IA :
 * chaque collection est un outil, et un outil que personne n'a accordé est refusé avant tout appel.
 *
 * Lu à chaque usage, jamais mis en cache. Aucune phrase de ce module ne recopie la clé, même quand
 * elle ne vaut rien.
 */

export type AlbertConfiguration = {
  /** L'adresse de l'API, sans barre finale : `https://albert.api.etalab.gouv.fr/v1`. */
  apiUrl: string;
  /** L'origine de cette adresse : la seule où la clé part. */
  origin: string;
  /** La clé du compte du déploiement. Ne sort de ce module que vers le transport. */
  apiKey: string;
};

/** Les deux variables lues, celles des modèles. */
export const ALBERT_VARIABLES = ["OPENAI_BASE_URL", "OPENAI_API_KEY"] as const;

/**
 * Une clé telle qu'un en-tête `Authorization` la porte : des caractères imprimables, sans espace. Un
 * retour à la ligne glissé dans le fichier de configuration ne doit jamais finir dans un en-tête.
 */
const API_KEY = /^[\x21-\x7e]{1,512}$/;

/** Les règles d'une adresse (`lasuite.ts`), dites en français. */
const RULES: Record<AddressRule, (name: string) => string> = {
  not_url: (name) => `${name} n'est pas une adresse.`,
  scheme: (name) => `${name} doit être une adresse https.`,
  final_dot: (name) => `${name} doit nommer son hôte sans point final.`,
  http_unlisted: (name) =>
    `${name} doit être une adresse https, sauf pour un hôte nommé dans MCP_ALLOWED_HOSTS.`,
  credentials: (name) =>
    `${name} ne doit porter ni nom d'utilisateur ni mot de passe.`,
  parameters: (name) => `${name} ne doit porter ni paramètre ni fragment.`,
  cloud: (name) =>
    `${name} nomme l'adresse qui garde les identifiants du cloud de ce déploiement.`,
  // Jamais rendue pour une adresse d'API (`endpoint`), qui a un chemin : `/v1`.
  path: (name) => `${name} ne doit pas porter de chemin.`,
};

/**
 * La configuration Albert de ce déploiement, ou ce qui ne va pas, en une phrase qui nomme la
 * variable : « OPENAI_API_KEY n'est pas posée. ».
 *
 * `allowedHosts` est `MCP_ALLOWED_HOSTS` déjà lu, passé par l'appelant (le catalogue) pour que ce
 * module ne l'importe pas : il y décide du http, comme pour Grist et La Suite.
 */
export function albertConfiguration(
  environment: Record<string, string | undefined>,
  allowedHosts: ReadonlySet<string>,
):
  | { ok: true; configuration: AlbertConfiguration }
  | { ok: false; cause: string } {
  const values = ALBERT_VARIABLES.map(
    (name) => [name, environment[name]?.trim() ?? ""] as const,
  );
  const missing = values
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  if (missing.length > 0) {
    return {
      ok: false,
      cause:
        missing.length === 1
          ? `${missing[0]} n'est pas posée.`
          : `${missing.join(" et ")} ne sont pas posées.`,
    };
  }
  const [[, url], [, apiKey]] = values;

  const rule = addressRuleBroken(url, allowedHosts, "endpoint");
  if (rule) return { ok: false, cause: RULES[rule]("OPENAI_BASE_URL") };
  if (!API_KEY.test(apiKey)) {
    // La clé n'est jamais recopiée, même refusée.
    return {
      ok: false,
      cause:
        "OPENAI_API_KEY n'est pas une clé utilisable : des caractères imprimables, sans espace ni retour à la ligne.",
    };
  }

  const parsed = new URL(url);
  return {
    ok: true,
    configuration: {
      apiUrl: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`,
      origin: parsed.origin,
      apiKey,
    },
  };
}

/** Ce que lit le modèle quand les collections sont fermées. `Refused.` est mis devant par l'appel. */
export function albertClosedForModel(cause: string): string {
  return `Les collections Albert ne sont pas configurées sur ce déploiement : ${cause} Rien n'a été envoyé à Albert.`;
}

/**
 * Ce que lit l'administrateur, dans Administration > Applications, quand les collections sont
 * fermées, suivi de ce qui ne va pas.
 */
export function albertClosedForAdmin(cause: string): string {
  return `Les collections Albert ne sont pas configurées : posez OPENAI_BASE_URL (l'adresse d'Albert) et OPENAI_API_KEY (la clé du compte du déploiement) dans la configuration du serveur, puis redémarrez ${productName()}. ${cause}`;
}
