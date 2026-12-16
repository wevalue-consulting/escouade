// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { createHash } from "node:crypto";
import { de } from "@openbot/shared/elision";
import { productName } from "@openbot/shared/product-name";
import { type AddressRule, addressRuleBroken } from "./lasuite";

/**
 * L'origine unique des tableaux Grist et les comptes de service configurés par l'exploitant.
 * Le mode historique utilise une organisation. Une instance à services doit déclarer quelles
 * organisations ses services peuvent lire, et peut ouvrir une organisation commune.
 * Le transport relit ces valeurs à chaque usage. Les clés restent dans l'environnement du serveur,
 * les erreurs désignent le réglage à corriger sans en reprendre le contenu.
 */
export type GristConfiguration = {
  /** L'origine de Grist, sans barre finale : `http://grist:8484`. */
  origin: string;
  /** L'API REST de Grist : origine + {@link GRIST_API_PATH}. */
  apiUrl: string;
  /** La clé du compte de service. Ne sort de ce module que vers le transport. */
  apiKey: string;
  /** En mode services, le nom que l'exploitant doit vérifier en cas de refus de la clé. */
  keyVariable?: string;
  /** Le nom de l'organisation réservée, tel qu'il paraît dans `/o/<nom>/`. */
  org: string;
};

type Environment = Record<string, string | undefined>;
export type GristDeployment = { origin: string; apiUrl: string } & (
  | { mode: "instance"; configuration: GristConfiguration }
  | {
      mode: "services";
      services: ReadonlyMap<string, GristConfiguration>;
      common: GristConfiguration | null;
    }
);

export function gristOrganizationId(space: GristConfiguration): string {
  return createHash("sha256")
    .update(JSON.stringify([space.origin, space.org]))
    .digest("hex");
}

/** Une organisation commune est accessible même à une personne sans service. */
export function gristForServices(
  deployment: GristDeployment,
  memberships: readonly string[],
): GristConfiguration[] {
  if (deployment.mode === "instance") return [deployment.configuration];
  const spaces = [...deployment.services]
    .filter(([name]) => memberships.includes(name))
    .map(([, space]) => space);
  if (deployment.common) spaces.push(deployment.common);
  return spaces;
}

export const GRIST_SERVICES_REQUIRED =
  "Grist est activé sur une instance à services. Dans LASUITE_GRIST_SERVICES, associez chaque service à son organisation Grist et à sa variable de clé, ou déclarez une organisation commune.";

/** Uniquement les réglages qui ouvrent Grist, jamais d'autre secret du serveur. */
export function gristRequested(environment: Environment): boolean {
  return [...GRIST_VARIABLES, "LASUITE_GRIST_SERVICES"].some((name) =>
    Boolean(environment[name]?.trim()),
  );
}

/** Le chemin de l'API REST de Grist. Jamais lu d'ailleurs. */
export const GRIST_API_PATH = "/api";

/** Les trois variables requises dans le mode historique. */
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
 * Grist 1.7.23 lit autrement cinq formes qui suivent pourtant cette règle :
 * - `current`, l'organisation de l'adresse appelée, et un nombre, un identifiant d'organisation
 *   (`getOrgKey`, `app/gen-server/ApiServer.ts:95-106`) ;
 * - `docs`, l'ensemble des sites personnels (`isMergedOrg`,
 *   `app/gen-server/lib/homedb/HomeDBManager.ts:3102-3115`) ;
 * - `docs-<n>`, le site personnel de la personne `<n>`, et `o-<n>`, l'organisation d'identifiant
 *   `<n>` (`_wherePlainOrg`, HomeDBManager.ts:4778-4795). `o-<n>` est un second nom pour une
 *   organisation qui a déjà le sien : deux services pourraient viser la même organisation sous deux
 *   noms, que la comparaison des noms ne voit pas (#1682).
 *
 * Avec `GRIST_ID_PREFIX`, le préfixe s'insère après `docs-` et `o-` (`o-s3`) : tout nom qui commence
 * par `docs-` ou `o-` est donc refusé, quelle qu'en soit la suite. Grist refuse lui-même ces deux
 * préfixes au nom d'une organisation (`checkSubdomainValidity`, `app/common/orgNameUtils.ts:41-62`) :
 * le refus n'écarte aucune organisation réelle. Les autres noms désignent une organisation par son
 * nom seul (`orgs.domain`, unique), et deux noms distincts, deux organisations distinctes.
 */
const ORG = /^[a-z0-9-]{1,63}$/;

/** La règle des noms, commune aux deux modes, dite à l'administrateur. */
const ORG_RULE =
  "lettres minuscules, chiffres et tirets, et ni current, ni un nombre, ni un site personnel (docs, docs-…), ni o-…, que Grist lit comme l'identifiant d'une organisation";

function orgRefusal(org: string): string | null {
  if (
    !ORG.test(org) ||
    !/[a-z]/.test(org) ||
    org === "current" ||
    org === "docs" ||
    org.startsWith("docs-") ||
    org.startsWith("o-")
  ) {
    return `LASUITE_GRIST_ORG doit être le nom d'une organisation Grist, tel qu'il paraît dans /o/<nom>/ : ${ORG_RULE}.`;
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

function readGristOrigin(
  url: string,
  allowedHosts: ReadonlySet<string>,
): { ok: true; origin: string } | { ok: false; cause: string } {
  const rule = addressRuleBroken(url, allowedHosts, "origin");
  if (rule) return { ok: false, cause: RULES[rule]("LASUITE_GRIST_URL") };
  return { ok: true, origin: new URL(url).origin };
}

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

  const address = readGristOrigin(url, allowedHosts);
  if (!address.ok) return address;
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

  const { origin } = address;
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

type GristDeploymentResult =
  | { ok: true; deployment: GristDeployment }
  | { ok: false; cause: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** N'introduit aucune valeur du JSON ni aucune clé dans un diagnostic. */
export function gristDeploymentConfiguration(
  environment: Environment,
  allowedHosts: ReadonlySet<string>,
  declared: readonly string[],
): GristDeploymentResult {
  const value = environment.LASUITE_GRIST_SERVICES?.trim();
  if (!declared.length) {
    if (value)
      return {
        ok: false,
        cause:
          "LASUITE_GRIST_SERVICES demande des services nommés dans OPENBOT_SERVICES.",
      };
    const read = gristConfiguration(environment, allowedHosts);
    if (!read.ok) return read;
    const { origin, apiUrl } = read.configuration;
    return {
      ok: true,
      deployment: {
        mode: "instance",
        origin,
        apiUrl,
        configuration: read.configuration,
      },
    };
  }
  if (!value) {
    return {
      ok: false,
      cause: gristRequested(environment)
        ? GRIST_SERVICES_REQUIRED
        : "Pour activer Grist sur cette instance à services, renseignez LASUITE_GRIST_URL et LASUITE_GRIST_SERVICES.",
    };
  }
  if (
    environment.LASUITE_GRIST_ORG?.trim() ||
    environment.LASUITE_GRIST_API_KEY?.trim()
  ) {
    return {
      ok: false,
      cause:
        "Retirez LASUITE_GRIST_ORG et LASUITE_GRIST_API_KEY quand LASUITE_GRIST_SERVICES est renseignée.",
    };
  }
  const url = environment.LASUITE_GRIST_URL?.trim();
  if (!url) return { ok: false, cause: "LASUITE_GRIST_URL n'est pas posée." };
  const address = readGristOrigin(url, allowedHosts);
  if (!address.ok) return address;
  const { origin } = address;
  const apiUrl = origin + GRIST_API_PATH;
  let entries: unknown;
  try {
    entries = JSON.parse(value);
  } catch {
    return {
      ok: false,
      cause: "LASUITE_GRIST_SERVICES doit contenir un objet JSON valide.",
    };
  }
  if (
    !isObject(entries) ||
    !Array.isArray(entries.services) ||
    Object.keys(entries).some((k) => k !== "services" && k !== "commune")
  ) {
    return {
      ok: false,
      cause:
        "LASUITE_GRIST_SERVICES attend un tableau services et, si nécessaire, une organisation commune.",
    };
  }
  const services = new Map<string, GristConfiguration>();
  const organisations = new Set<string>();
  const keys = new Set<string>();
  const readSpace = (
    entry: Record<string, unknown>,
  ): GristConfiguration | string => {
    const { organisation, variableCle } = entry;
    // Le nom refusé n'est pas recopié : la règle suffit à le retrouver.
    if (typeof organisation !== "string" || orgRefusal(organisation))
      return `Dans LASUITE_GRIST_SERVICES, chaque organisation doit être nommée comme dans /o/<nom>/ : ${ORG_RULE}, peut-être celle d'un autre service.`;
    if (
      typeof variableCle !== "string" ||
      !/^LASUITE_GRIST_CLE_[A-Z0-9_]+$/.test(variableCle)
    )
      return "Dans LASUITE_GRIST_SERVICES, variableCle doit nommer une variable commençant par LASUITE_GRIST_CLE_ (majuscules, chiffres et traits de soulignement).";
    const apiKey = environment[variableCle];
    if (!apiKey || !API_KEY.test(apiKey))
      return "Une variable de clé de LASUITE_GRIST_SERVICES est vide ou ne contient pas une clé d'API utilisable.";
    if (organisations.has(organisation) || keys.has(apiKey))
      return "Donnez à chaque service et à l'organisation commune une organisation Grist et une clé distinctes.";
    organisations.add(organisation);
    keys.add(apiKey);
    return {
      origin,
      apiUrl,
      org: organisation,
      apiKey,
      keyVariable: variableCle,
    };
  };
  for (const entry of entries.services) {
    if (
      !isObject(entry) ||
      Object.keys(entry).some(
        (k) => !["service", "organisation", "variableCle"].includes(k),
      ) ||
      typeof entry.service !== "string" ||
      !declared.includes(entry.service) ||
      services.has(entry.service)
    )
      return {
        ok: false,
        cause:
          "Chaque entrée de services doit nommer une seule fois un service déclaré dans OPENBOT_SERVICES, son organisation et sa variable de clé.",
      };
    const space = readSpace(entry);
    if (typeof space === "string") return { ok: false, cause: space };
    services.set(entry.service, space);
  }
  let common: GristConfiguration | null = null;
  if ("commune" in entries) {
    const entry = entries.commune;
    if (
      !isObject(entry) ||
      Object.keys(entry).some(
        (k) => k !== "organisation" && k !== "variableCle",
      )
    )
      return {
        ok: false,
        cause:
          "L'organisation commune de LASUITE_GRIST_SERVICES attend organisation et variableCle.",
      };
    const space = readSpace(entry);
    if (typeof space === "string") return { ok: false, cause: space };
    common = space;
  }
  if (!common && declared.some((name) => !services.has(name)))
    return { ok: false, cause: GRIST_SERVICES_REQUIRED };
  // Le même ordre qu'OPENBOT_SERVICES, même si les lignes du JSON sont réordonnées.
  const ordered = new Map<string, GristConfiguration>();
  for (const name of declared) {
    const space = services.get(name);
    if (space) ordered.set(name, space);
  }
  return {
    ok: true,
    deployment: { mode: "services", origin, apiUrl, services: ordered, common },
  };
}

/**
 * « d'Escouade », « de Brigade » : le nom du produit après « de », construit à l'appel
 * (`productName`), élidé par la règle commune (`de`, #719, #760).
 */
export function ofProduct(): string {
  return de(productName());
}

/** Ce que lit le modèle quand Grist est fermé (spec 05). `Refused.` est mis devant par l'appel. */
export function gristClosedForModel(cause: string): string {
  return `Grist n'est pas configuré sur ce déploiement : ${cause} Rien n'a été envoyé à Grist.`;
}

/**
 * Ce que lit l'administrateur, dans Administration > Applications, quand Grist est fermé (spec 05),
 * suivi de ce qui ne va pas.
 */
export function gristClosedForAdmin(
  cause: string,
  environment: Environment = {},
): string {
  const declared = environment.OPENBOT_SERVICES?.trim();
  if (
    (declared && declared !== "instance") ||
    environment.LASUITE_GRIST_SERVICES?.trim()
  )
    return `Grist est fermé. ${cause}`;
  return `Grist n'est pas configuré : posez LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG dans la configuration du serveur, puis redémarrez ${productName()}. ${cause}`;
}
