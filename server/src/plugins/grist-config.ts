// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { productName } from "@openbot/shared/product-name";
import { type AddressRule, addressRuleBroken } from "./lasuite";

/**
 * La configuration Grist du déploiement : où est Grist, avec quelle clé de service, et quelle
 * organisation lui est réservée (spec 05, « Ce qu'on ajoute », 1).
 *
 * Grist n'a pas d'hôte unique : chaque administration héberge le sien (`docker/grist/`). L'entrée
 * `grist` du catalogue n'épingle donc pas son hôte : l'exploitant l'écrit dans `.env`, avec la clé
 * et l'organisation, et ce module est le seul à les lire. Lu à chaque usage, jamais mis en cache.
 *
 * FERMÉ PAR DÉFAUT. Tant que les trois variables ne sont pas posées et valides, l'application est
 * fermée : aucun appel ne part vers Grist. Une variable posée mais invalide ferme tout, elle n'est
 * jamais complétée ni devinée. Le serveur démarre quand même : un déploiement sans Grist est normal
 * (spec 05, voie écartée 7).
 *
 * LA CLÉ ne passe ni par la base, ni par le coffre des clés, ni par un journal : elle vit dans la
 * configuration du serveur, ce module la rend au seul transport `grist.ts`, qui ne l'envoie qu'à
 * l'origine lue ici. Aucune phrase de ce module ne la recopie, même quand elle ne vaut rien.
 */

export type GristConfiguration = {
  /** L'origine de Grist, sans barre finale : `http://grist:8484`. */
  origin: string;
  /** L'API REST de Grist : origine + {@link GRIST_API_PATH}. */
  apiUrl: string;
  /** La clé du compte de service. Ne sort de ce module que vers le transport. */
  apiKey: string;
  /** Le nom de l'organisation réservée, tel qu'il paraît dans `/o/<nom>/`. */
  org: string;
};

/** Le chemin de l'API REST de Grist. Jamais lu d'ailleurs. */
export const GRIST_API_PATH = "/api";

/** Les trois variables qui ouvrent l'application, toutes requises. */
export const GRIST_VARIABLES = [
  "LASUITE_GRIST_URL",
  "LASUITE_GRIST_API_KEY",
  "LASUITE_GRIST_ORG",
] as const;

/**
 * Une clé d'API telle qu'un en-tête `Authorization` la porte : des caractères imprimables, sans
 * espace. Grist 1.7.23 en tire 40 caractères hexadécimaux ; un retour à la ligne glissé dans le
 * fichier de configuration ne doit jamais finir dans un en-tête.
 */
const API_KEY = /^[\x21-\x7e]{1,512}$/;

/**
 * Le nom d'une organisation Grist : lettres minuscules, chiffres et tirets (spec 05).
 *
 * Grist lit autrement trois formes qui suivent pourtant cette règle (`getOrgKey`,
 * `app/gen-server/ApiServer.ts:95-104` de Grist 1.7.23) : `current` (l'organisation de l'adresse
 * appelée), un nombre (un identifiant d'organisation) et `docs-<n>` (le site personnel d'une
 * personne). `docs` seul nomme l'ensemble des sites personnels. Aucune n'est admise.
 */
const ORG = /^[a-z0-9-]{1,63}$/;

function orgRefusal(org: string): string | null {
  if (
    !ORG.test(org) ||
    !/[a-z]/.test(org) ||
    org === "current" ||
    org === "docs" ||
    org.startsWith("docs-")
  ) {
    return "LASUITE_GRIST_ORG doit être le nom d'une organisation Grist, tel qu'il paraît dans /o/<nom>/ : lettres minuscules, chiffres et tirets, et ni current, ni un nombre, ni un site personnel (docs, docs-…).";
  }
  return null;
}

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
  path: (name) => `${name} doit être l'origine de Grist seule, sans chemin.`,
};

/**
 * La configuration Grist de ce déploiement, ou ce qui ne va pas, en une phrase qui nomme la
 * variable : « LASUITE_GRIST_URL n'est pas posée. ».
 *
 * `allowedHosts` est `MCP_ALLOWED_HOSTS` déjà lu, passé par l'appelant (le catalogue) pour que ce
 * module ne l'importe pas.
 */
export function gristConfiguration(
  environment: Record<string, string | undefined>,
  allowedHosts: ReadonlySet<string>,
):
  | { ok: true; configuration: GristConfiguration }
  | { ok: false; cause: string } {
  const values = GRIST_VARIABLES.map(
    (name) => [name, environment[name]?.trim() ?? ""] as const,
  );
  const missing = values
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  if (missing.length > 0) {
    const named =
      missing.length === 1
        ? missing[0]
        : `${missing.slice(0, -1).join(", ")} et ${missing.at(-1)}`;
    return {
      ok: false,
      cause: `${named} ${missing.length > 1 ? "ne sont pas posées" : "n'est pas posée"}.`,
    };
  }
  const [[, url], [, apiKey], [, org]] = values;

  const rule = addressRuleBroken(url, allowedHosts, "origin");
  if (rule) return { ok: false, cause: RULES[rule]("LASUITE_GRIST_URL") };
  if (!API_KEY.test(apiKey)) {
    // La clé n'est jamais recopiée, même refusée.
    return {
      ok: false,
      cause:
        "LASUITE_GRIST_API_KEY n'est pas une clé d'API utilisable : des caractères imprimables, sans espace ni retour à la ligne.",
    };
  }
  const orgProblem = orgRefusal(org);
  if (orgProblem) return { ok: false, cause: orgProblem };

  const origin = new URL(url).origin;
  return {
    ok: true,
    configuration: {
      origin,
      apiUrl: `${origin}${GRIST_API_PATH}`,
      apiKey,
      org,
    },
  };
}

/**
 * « d'Escouade », « de WeValue » : le nom du produit après « de », construit à l'appel
 * (`productName`).
 */
export function ofProduct(): string {
  const name = productName();
  return /^[aeiouyhàâäéèêëîïôöùûü]/i.test(name) ? `d'${name}` : `de ${name}`;
}

/** Ce que lit le modèle quand Grist est fermé (spec 05). `Refused.` est mis devant par l'appel. */
export function gristClosedForModel(cause: string): string {
  return `Grist n'est pas configuré sur ce déploiement : ${cause} Rien n'a été envoyé à Grist.`;
}

/**
 * Ce que lit l'administrateur, dans Administration > Applications, quand Grist est fermé (spec 05),
 * suivi de ce qui ne va pas.
 */
export function gristClosedForAdmin(cause: string): string {
  return `Grist n'est pas configuré : posez LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG dans la configuration du serveur, puis redémarrez ${productName()}. ${cause}`;
}
