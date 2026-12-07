// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isNeverAllowedHostname } from "../computer/target";

/**
 * La configuration La Suite du déploiement : où est l'instance Docs, et où la personne consent.
 *
 * Docs (La Suite numérique) n'a pas d'hôte unique : chaque administration héberge le sien, derrière
 * son fournisseur d'identité (ProConnect, Keycloak). L'entrée `lasuite-docs` du catalogue n'épingle
 * donc ni son hôte ni ses adresses OAuth dans le code : l'exploitant les écrit dans `.env`, et ce
 * module est le seul à les lire. Lu à chaque usage, jamais mis en cache.
 *
 * FERMÉ PAR DÉFAUT. Tant que les trois variables ne sont pas posées et valides, aucune adresse
 * n'existe : ni consentement, ni échange de jeton, ni appel à Docs. Une variable posée mais invalide
 * ferme tout, elle n'est jamais complétée ni devinée.
 *
 * Les règles d'une adresse, les mêmes pour les trois :
 * - https, sauf pour un hôte que l'exploitant a nommé dans `MCP_ALLOWED_HOSTS` (une pile de test
 *   locale, un réseau interne) : la même liste, et le même sens, que pour un serveur MCP interne ;
 * - aucun identifiant dans l'adresse, aucun paramètre, aucun fragment : rien de secret ne s'y glisse,
 *   et l'adresse dite est l'adresse appelée ;
 * - jamais l'adresse des identifiants du cloud, même nommée.
 * Celle de Docs est une origine (`https://docs.ministere.fr`), sans chemin : le chemin de l'API
 * (`/external_api/v1.0`) est celui du code.
 */

export type LaSuiteConfiguration = {
  /** L'origine de l'instance Docs, sans barre finale : `https://docs.ministere.fr`. */
  docsOrigin: string;
  /** L'API externe de Docs, celle d'un serveur de ressources OIDC : origine + {@link DOCS_API_PATH}. */
  docsApiUrl: string;
  /** Où la personne consent, dans son navigateur. */
  authorizationUrl: string;
  /** Où le déploiement échange le code et renouvelle le jeton. */
  tokenUrl: string;
  /**
   * Escouade (#75) : où le déploiement révoque le jeton de rafraîchissement d'une personne quand il
   * cesse de le détenir (personne retirée, connecteur retiré, personne qui se déconnecte ; RFC 7009),
   * quand l'exploitant l'a écrit (`LASUITE_OIDC_REVOCATION_URL`). Absent : le jeton est effacé dans
   * Escouade, et il expire chez le fournisseur à sa date. Même hôte que {@link tokenUrl} : le jeton ne
   * part que chez le fournisseur qui l'a délivré.
   */
  revocationUrl?: string;
  /** Ce que le déploiement demande au consentement. Contient toujours `openid`. */
  scopes: readonly string[];
};

/** Le chemin de l'API externe de Docs, version 1.0. Jamais lu d'ailleurs. */
export const DOCS_API_PATH = "/external_api/v1.0";

/** Les trois variables qui ouvrent le connecteur, toutes requises. */
export const LASUITE_VARIABLES = [
  "LASUITE_DOCS_URL",
  "LASUITE_OIDC_AUTHORIZATION_URL",
  "LASUITE_OIDC_TOKEN_URL",
] as const;

/**
 * Les scopes demandés sans `LASUITE_OIDC_SCOPES` : `openid`, que Docs exige par défaut
 * (`OIDC_RS_SCOPES`), et `offline_access`, sans lequel Keycloak ne délivre qu'un jeton de
 * rafraîchissement lié à la session de connexion. ProConnect ne connaît pas `offline_access` : un
 * déploiement ProConnect écrit `LASUITE_OIDC_SCOPES=openid`.
 */
export const DEFAULT_LASUITE_SCOPES: readonly string[] = Object.freeze([
  "openid",
  "offline_access",
]);

/** Un scope OAuth (RFC 6749, 3.3) : des caractères imprimables, sans espace, ni guillemet, ni `\`. */
const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]{1,128}$/;

/**
 * La règle qu'une adresse ne suit pas, ou null si elle les suit toutes.
 *
 * Nommée plutôt que dite : Docs la dit en anglais ({@link laSuiteUrlRefusal}), Grist en français
 * (`grist-config.ts`). Les deux connecteurs suivent ainsi les mêmes règles, écrites une seule fois.
 *
 * `allowedHosts` est `MCP_ALLOWED_HOSTS` déjà lu (`parseMcpAllowedHosts`), passé par l'appelant pour
 * que ce module n'importe pas le catalogue qui l'importe.
 */
export type AddressRule =
  | "not_url"
  | "scheme"
  | "final_dot"
  | "http_unlisted"
  | "credentials"
  | "parameters"
  | "cloud"
  | "path";

export function addressRuleBroken(
  raw: string,
  allowedHosts: ReadonlySet<string>,
  shape: "origin" | "endpoint",
): AddressRule | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not_url";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return "scheme";
  }
  // Un point final écrit autrement le même hôte, que les comparaisons d'hôte (l'ajout par adresse,
  // `askerAccountOnlyEntryAt`) ne reconnaîtraient pas : `https://docs.ministere.fr.` laisserait
  // ajouter par adresse un serveur sur l'hôte de Docs.
  if (url.hostname.endsWith(".")) {
    return "final_dot";
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (
    url.protocol === "http:" &&
    !allowedHosts.has(url.host.toLowerCase()) &&
    !allowedHosts.has(host)
  ) {
    return "http_unlisted";
  }
  if (url.username || url.password) {
    return "credentials";
  }
  if (url.search || url.hash || raw.includes("?") || raw.includes("#")) {
    return "parameters";
  }
  if (isNeverAllowedHostname(host)) {
    return "cloud";
  }
  if (shape === "origin" && url.pathname !== "/") {
    return "path";
  }
  return null;
}

const ENGLISH_RULES: Record<
  AddressRule,
  (name: string, product: LaSuiteProduct) => string
> = {
  not_url: (name) => `${name} is not a URL.`,
  scheme: (name) => `${name} must be an https address.`,
  final_dot: (name) => `${name} must name its host without a final dot.`,
  http_unlisted: (name) =>
    `${name} must be an https address, unless its host is named in MCP_ALLOWED_HOSTS.`,
  credentials: (name) => `${name} must not carry a user name or a password.`,
  parameters: (name) => `${name} must not carry parameters or a fragment.`,
  cloud: (name) =>
    `${name} names the address that holds this deployment's own cloud credentials.`,
  path: (name, product) =>
    `${name} must be the address of the ${product} instance alone, without a path.`,
};

/** Escouade (#76) : l'application de La Suite que nomment les refus, pour l'exploitant. */
export type LaSuiteProduct = "Docs" | "Drive";

/** Pourquoi cette adresse ne peut pas servir à Docs (ou à Fichiers), ou null si elle le peut. */
export function laSuiteUrlRefusal(
  name: string,
  raw: string,
  allowedHosts: ReadonlySet<string>,
  shape: "origin" | "endpoint",
  product: LaSuiteProduct = "Docs",
): string | null {
  const rule = addressRuleBroken(raw, allowedHosts, shape);
  return rule === null ? null : ENGLISH_RULES[rule](name, product);
}

/**
 * La configuration La Suite de ce déploiement, ou la raison pour laquelle il n'en a pas.
 *
 * `null` quand aucune des trois variables n'est posée : le connecteur n'est simplement pas installé.
 * Une raison quand l'exploitant en a posé une partie, ou une invalide : c'est ce qu'il doit corriger.
 */
export function laSuiteConfiguration(
  environment: Record<string, string | undefined>,
  allowedHosts: ReadonlySet<string>,
):
  | { ok: true; configuration: LaSuiteConfiguration }
  | { ok: false; refusal: string | null } {
  const read = readLaSuite(environment, allowedHosts, "Docs");
  if (!read.ok) return read;
  const { origin, ...identity } = read.configuration;
  return {
    ok: true,
    configuration: {
      docsOrigin: origin,
      docsApiUrl: `${origin}${DOCS_API_PATH}`,
      ...identity,
    },
  };
}

/**
 * Escouade (#76) : l'origine d'une application de La Suite et son fournisseur d'identité, lus par
 * les mêmes règles pour Docs et pour Fichiers. Docs lit `LASUITE_DOCS_URL`, Fichiers
 * `LASUITE_DRIVE_URL` ; les variables `LASUITE_OIDC_*` sont communes.
 */
function readLaSuite(
  environment: Record<string, string | undefined>,
  allowedHosts: ReadonlySet<string>,
  product: LaSuiteProduct,
):
  | {
      ok: true;
      configuration: Omit<LaSuiteConfiguration, "docsOrigin" | "docsApiUrl"> & {
        origin: string;
      };
    }
  | { ok: false; refusal: string | null } {
  const variables =
    product === "Docs" ? LASUITE_VARIABLES : LASUITE_DRIVE_VARIABLES;
  const values = variables.map(
    (name) => [name, environment[name]?.trim() ?? ""] as const,
  );
  /*
   * Docs : fermé sans bruit quand aucune des trois n'est posée. Fichiers : quand sa propre adresse ne
   * l'est pas, même si celles du fournisseur d'identité, communes avec Docs, le sont.
   */
  if (
    product === "Docs"
      ? values.every(([, value]) => value === "")
      : values[0]?.[1] === ""
  ) {
    return { ok: false, refusal: null };
  }
  const missing = values.filter(([, value]) => value === "");
  if (missing.length > 0) {
    return {
      ok: false,
      refusal: `${product} is not set up on this deployment: ${missing.map(([name]) => name).join(", ")} ${missing.length > 1 ? "are" : "is"} not set.`,
    };
  }
  const [[originName, application], [, authorization], [, token]] = values as [
    readonly [string, string],
    readonly [string, string],
    readonly [string, string],
  ];
  for (const [name, value, shape] of [
    [originName, application, "origin"],
    ["LASUITE_OIDC_AUTHORIZATION_URL", authorization, "endpoint"],
    ["LASUITE_OIDC_TOKEN_URL", token, "endpoint"],
  ] as const) {
    const refusal = laSuiteUrlRefusal(
      name,
      value,
      allowedHosts,
      shape,
      product,
    );
    if (refusal) {
      return {
        ok: false,
        refusal: `${product} is not set up correctly: ${refusal}`,
      };
    }
  }

  const written = environment.LASUITE_OIDC_SCOPES?.trim() ?? "";
  const scopes = written === "" ? DEFAULT_LASUITE_SCOPES : written.split(/\s+/);
  if (!scopes.every((scope) => SCOPE_TOKEN.test(scope))) {
    return {
      ok: false,
      refusal: `${product} is not set up correctly: LASUITE_OIDC_SCOPES holds something that is not an OAuth scope.`,
    };
  }
  if (!scopes.includes("openid")) {
    return {
      ok: false,
      refusal: `${product} is not set up correctly: LASUITE_OIDC_SCOPES must include openid, which ${product} requires.`,
    };
  }

  /*
   * Escouade (#75) : l'adresse de révocation, facultative. Posée, elle suit les règles des autres
   * adresses, et son hôte doit être celui du point de jetons : elle reçoit un jeton de
   * rafraîchissement et le secret du client, qui ne partent que chez le fournisseur qui les a
   * délivrés. Posée mais invalide, elle ferme tout, comme les autres.
   */
  const revocation = environment.LASUITE_OIDC_REVOCATION_URL?.trim() ?? "";
  if (revocation !== "") {
    const refusal = laSuiteUrlRefusal(
      "LASUITE_OIDC_REVOCATION_URL",
      revocation,
      allowedHosts,
      "endpoint",
      product,
    );
    if (refusal) {
      return {
        ok: false,
        refusal: `${product} is not set up correctly: ${refusal}`,
      };
    }
    if (new URL(revocation).host !== new URL(token).host) {
      return {
        ok: false,
        refusal: `${product} is not set up correctly: LASUITE_OIDC_REVOCATION_URL must be on the same host as LASUITE_OIDC_TOKEN_URL, the identity provider that issues the tokens it revokes.`,
      };
    }
  }

  return {
    ok: true,
    configuration: {
      origin: new URL(application).origin,
      authorizationUrl: new URL(authorization).href,
      tokenUrl: new URL(token).href,
      ...(revocation !== "" ? { revocationUrl: new URL(revocation).href } : {}),
      scopes: Object.freeze([...new Set(scopes)]),
    },
  };
}

/**
 * Escouade (#76) : la configuration de Fichiers (Drive, La Suite numérique) de ce déploiement.
 *
 * Fichiers est un serveur de ressources OIDC comme Docs, derrière le même fournisseur d'identité : il
 * en partage les variables (`LASUITE_OIDC_AUTHORIZATION_URL`, `LASUITE_OIDC_TOKEN_URL`,
 * `LASUITE_OIDC_SCOPES`, `LASUITE_OIDC_REVOCATION_URL`), lues ici par la même fonction que pour Docs,
 * si bien qu'elles suivent les mêmes règles. Il a sa propre origine (`LASUITE_DRIVE_URL`), et il
 * s'ouvre sans Docs : un déploiement peut n'avoir que l'un des deux.
 *
 * DEUX HÔTES, ET PAS UN DE PLUS. L'API de Fichiers reçoit le jeton de la personne. Un fichier déposé
 * part ailleurs : à l'adresse pré-signée que Fichiers rend, chez le stockage objet (S3) de son
 * exploitant. Cette adresse ne porte aucun jeton (sa signature est dans ses paramètres), mais elle
 * reçoit le contenu du fichier : son origine doit être celle que l'exploitant a écrite dans
 * `LASUITE_DRIVE_STORAGE_URL`, et rien d'autre. Sans cette variable, la lecture marche et le dépôt est
 * fermé. Elle peut porter un chemin (le seau, `https://s3.exemple.fr/fichiers`) : l'adresse pré-signée
 * doit alors commencer par lui.
 */
export type LaSuiteDriveConfiguration = {
  /** L'origine de l'instance Fichiers, sans barre finale : `https://fichiers.ministere.fr`. */
  driveOrigin: string;
  /** L'API externe de Fichiers : origine + {@link DRIVE_API_PATH}. */
  driveApiUrl: string;
  /**
   * Où partent les fichiers déposés : l'origine du stockage objet et, s'il y en a un, le chemin par
   * lequel toute adresse pré-signée doit commencer (`/` sinon). `null` : le dépôt est fermé.
   */
  storage: { origin: string; pathPrefix: string } | null;
  authorizationUrl: string;
  tokenUrl: string;
  revocationUrl?: string;
  scopes: readonly string[];
};

/** Le chemin de l'API externe de Fichiers, version 1.0. Jamais lu d'ailleurs. */
export const DRIVE_API_PATH = "/external_api/v1.0";

/** Les trois variables qui ouvrent le connecteur Fichiers, toutes requises. */
export const LASUITE_DRIVE_VARIABLES = [
  "LASUITE_DRIVE_URL",
  "LASUITE_OIDC_AUTHORIZATION_URL",
  "LASUITE_OIDC_TOKEN_URL",
] as const;

/**
 * La configuration Fichiers de ce déploiement, ou la raison pour laquelle il n'en a pas.
 *
 * `null` quand `LASUITE_DRIVE_URL` n'est pas posée : le connecteur n'est simplement pas installé, même
 * si Docs l'est. Une raison quand l'exploitant l'a posée sans le reste, ou avec une adresse invalide.
 *
 * Les adresses du fournisseur d'identité sont lues par la même fonction que pour Docs : leurs règles
 * et leurs refus sont les mêmes, écrits une fois.
 */
export function laSuiteDriveConfiguration(
  environment: Record<string, string | undefined>,
  allowedHosts: ReadonlySet<string>,
):
  | { ok: true; configuration: LaSuiteDriveConfiguration }
  | { ok: false; refusal: string | null } {
  const read = readLaSuite(environment, allowedHosts, "Drive");
  if (!read.ok) return read;

  let storage: LaSuiteDriveConfiguration["storage"] = null;
  const written = environment.LASUITE_DRIVE_STORAGE_URL?.trim() ?? "";
  if (written !== "") {
    const refusal = laSuiteUrlRefusal(
      "LASUITE_DRIVE_STORAGE_URL",
      written,
      allowedHosts,
      "endpoint",
      "Drive",
    );
    if (refusal) {
      return {
        ok: false,
        refusal: `Drive is not set up correctly: ${refusal}`,
      };
    }
    const url = new URL(written);
    storage = {
      origin: url.origin,
      pathPrefix: url.pathname.endsWith("/")
        ? url.pathname
        : `${url.pathname}/`,
    };
  }

  const { origin, ...identity } = read.configuration;
  return {
    ok: true,
    configuration: {
      driveOrigin: origin,
      driveApiUrl: `${origin}${DRIVE_API_PATH}`,
      storage,
      ...identity,
    },
  };
}

/**
 * Escouade (#76) : l'adresse pré-signée d'un dépôt est-elle chez le stockage objet configuré ?
 *
 * Même origine (protocole, hôte, port) que `LASUITE_DRIVE_STORAGE_URL`, un chemin qui commence par le
 * sien, aucun identifiant dans l'adresse, et jamais l'adresse des identifiants du cloud. Ses
 * paramètres, eux, sont attendus : c'est là qu'est la signature. Une adresse qui ne passe pas n'est
 * pas appelée : le contenu ne part nulle part ailleurs.
 */
export function storageUrlAdmitted(
  raw: string,
  storage: { origin: string; pathPrefix: string },
): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (url.hash) return null;
  if (url.hostname.endsWith(".")) return null;
  if (isNeverAllowedHostname(url.hostname.toLowerCase())) return null;
  if (url.origin !== storage.origin) return null;
  if (!url.pathname.startsWith(storage.pathPrefix)) return null;
  return url;
}
