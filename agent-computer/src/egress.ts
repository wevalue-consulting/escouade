/**
 * Where a Bot's traffic leaves from.
 *
 * Per-Bot egress identity makes traffic attributable to the Bot that caused it. With a distinct
 * upstream proxy per Bot, the far side sees a different address for each Bot and can enforce network
 * rules alongside application policy.
 *
 * This does not anonymise anything and it is not a security boundary by itself. It
 * gives the far side a stable, per-Bot address to allow-list or attribute, which is what a security
 * team actually asks for. A Bot with no proxy configured goes out directly, which is the right default
 * for a laptop and the wrong one for a deployment that cares.
 *
 * This module has no Playwright import, so proxy parsing tests can run outside the browser image.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
} from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { isPersonBrowserId } from "../../shared/openbot-browser";
import { DEFAULT_PRODUCT_NAME } from "../../shared/product-name";

/** A proxy as Playwright wants it: credentials separated from the URL. */
export type Egress = {
  server: string;
  username?: string;
  password?: string;
};

/**
 * The environment variable naming a Bot's proxy.
 *
 * Upper-cased with anything unusual replaced, because a bot id is a free-form string and an
 * environment variable name is not. `sales-bot` reads `EGRESS_PROXY_SALES_BOT`.
 */
export function egressVariableFor(botId: string): string {
  return `EGRESS_PROXY_${botId.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}`;
}

/**
 * Resolve a Bot's proxy from the environment, or null for direct.
 *
 * `EGRESS_PROXY_<BOT>` names one Bot's proxy; `EGRESS_PROXY_DEFAULT` covers the rest.
 */
export function egressFor(
  botId: string,
  env: Record<string, string | undefined>,
): Egress | null {
  /*
   * While the network-policy filter runs, every Bot's browser goes through it, and it carries the
   * Bot in the proxy credentials so one filter can hold a policy per Bot. The filter chains to the
   * configured upstream itself, so the per-Bot address the far side sees is unchanged. A browser is
   * pointed at the filter's browser listener, which asks for those credentials (see
   * `startEgressFilter`), so every connection it makes says whose browser it is.
   */
  if (filter) {
    return {
      server: `http://127.0.0.1:${filter.browserPort}`,
      username: botId,
      password: filter.secret,
    };
  }
  return upstreamFor(botId, env);
}

/**
 * Escouade (#550) : le mandataire de sortie du déploiement, quand l'ordinateur est sur le réseau
 * interne de la composition (`docker-compose.yml`, réseau `ordinateurs`). C'est alors le seul chemin
 * vers l'extérieur : il l'emporte sur `EGRESS_PROXY_*`, qu'aucune route ne joindrait depuis ce réseau.
 * Vide ou absente : rien, comme avant.
 */
export function sortieFrom(
  env: Record<string, string | undefined>,
): Egress | null {
  const raw = env.SORTIE_URL;
  if (!raw?.trim()) return null;
  return splitProxyCredentials(raw);
}

/** The configured upstream proxy for a Bot, ignoring the filter. */
export function upstreamFor(
  botId: string,
  env: Record<string, string | undefined>,
): Egress | null {
  const sortie = sortieFrom(env);
  if (sortie) return sortie;
  const raw = env[egressVariableFor(botId)] ?? env.EGRESS_PROXY_DEFAULT;
  if (!raw?.trim()) return null;
  return splitProxyCredentials(raw);
}

/**
 * Split a proxy string into a server and its credentials.
 *
 * Credentials commonly arrive inside the URL, which is how proxies are handed out. They are split out
 * so that the server string can be shown to a person without leaking a password.
 *
 * Two shapes reach here, and only one of them is a URL as far as the parser is concerned. A bare
 * `host:port` is what an operator writes when they are not thinking about URLs, and Playwright and
 * curl both take it; `new URL` reads `proxy.internal:8080` as the scheme `proxy.internal:` and the
 * path `8080` with an empty host, rather than throwing. `username` and `password` come back empty for
 * that shape, so a proxy written `bot:s3cret@proxy.internal:8080` would keep its password in the
 * string it hands back. Re-parsing behind a synthetic scheme makes the split happen for both shapes;
 * the synthetic scheme is then removed so the server reads the way it was written.
 */
export function splitProxyCredentials(raw: string): Egress {
  const trimmed = raw.trim();

  let url: URL | null = null;
  let synthetic = "";
  try {
    const asWritten = new URL(trimmed);
    if (asWritten.host !== "") url = asWritten;
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
  }
  if (!url) {
    synthetic = "http://";
    try {
      url = new URL(`${synthetic}${trimmed}`);
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      // Not addressable either way. Passed through, so an operator who writes the obvious thing is
      // not told they are wrong.
      return { server: trimmed };
    }
  }

  const username = url.username ? decodeUserinfo(url.username) : undefined;
  const password = url.password ? decodeUserinfo(url.password) : undefined;
  url.username = "";
  url.password = "";

  return {
    server: url.toString().replace(/\/$/, "").slice(synthetic.length),
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
  };
}

/**
 * A proxy username or password, percent-decoded where it was percent-encoded.
 *
 * A `%` not followed by two hex digits is a character somebody typed, not an escape, and
 * `decodeURIComponent` throws `URIError` on it. That escaped every caller here, which only catches
 * `TypeError`, and since the shell strips credentials from the proxy variables before every
 * command, one such password made every `/exec` fail. As written is what was meant.
 */
function decodeUserinfo(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (e) {
    if (e instanceof URIError) return value;
    throw e;
  }
}

/**
 * The label for a Bot's egress, for people and for the admin list.
 *
 * Host only. A proxy URL routinely carries a password, and this string is rendered in a browser and
 * returned by an API.
 */
export function egressLabel(
  botId: string,
  env: Record<string, string | undefined>,
): string | null {
  const proxy = upstreamFor(botId, env);
  if (!proxy) return filter ? "network policy filter" : null;
  try {
    // `||` handles bare `proxy.internal:8080`, which URL parses as a scheme plus path and an empty
    // host rather than throwing.
    return new URL(proxy.server).host || proxy.server;
  } catch {
    return proxy.server;
  }
}

/*
 * ---------------------------------------------------------------------------------------------------
 * Network policy: where a Bot's computer may connect.
 *
 * The same four modes Grok Bot's Network Controls offer (no policy, allow all, defaults plus team
 * allowlist, team allowlist only), plus `deny_all`, which is what a Bot gets when its owner's "Cloud
 * network access" capability is off. The rule engine below is pure and is also what the API server
 * imports to refuse a navigation before it reaches the computer, so the two ends cannot disagree.
 *
 * The filter proxy is what enforces it on the computer itself: the browser is pointed at it through
 * `egressFor`, and shell commands through HTTP(S)_PROXY. A policy pushed to a running computer is
 * consulted on the next connection, so it applies without restarting anything.
 *
 * WHAT THIS CANNOT STOP: a process that ignores proxy variables and opens a raw socket. That is the
 * deployment's firewall's job, which this narrows rather than replaces.
 * ---------------------------------------------------------------------------------------------------
 */

/**
 * One thing a policy allows. `ports` narrows either kind to those ports (`443`, `5432,8000-8100`);
 * without it a rule allows every port, which is what every rule meant before domains took ports.
 */
export type EgressRule =
  | { type: "domain"; value: string; ports?: string }
  | { type: "cidr"; value: string; ports?: string };

export type EgressMode =
  | "allow_all"
  | "defaults_plus_allowlist"
  | "allowlist_only"
  | "deny_all";

export type EgressPolicy = {
  mode: EgressMode;
  rules: EgressRule[];
  /**
   * Escouade (#112) : les services du déploiement lui-même qu'aucune connexion jugée par cette
   * politique ne joint, quel que soit son mode, comme les métadonnées du nuage. Aujourd'hui l'hôte de
   * `SEARXNG_URL`, que le serveur pousse à chaque collègue IA et jamais au navigateur d'une personne
   * (`botEgressPolicy`, server/src/browser/egress.ts). Un nom ou une adresse, en forme canonique.
   *
   * Un nom est refusé par son écriture (`isServiceName` : lui, les noms en dessous, les noms internes
   * qui commencent par le même mot) et par ses adresses, que le poste résout à chaque connexion : un
   * autre nom qui se résout vers l'une d'elles est refusé aussi (`*.nip.io`, *DNS rebinding*,
   * `searxng.<espace>`). Une adresse est refusée sous toutes ses écritures (IPv4 mappée, NAT64).
   */
  refusedServices?: string[];
};

export const EGRESS_MODES: readonly EgressMode[] = [
  "allow_all",
  "defaults_plus_allowlist",
  "allowlist_only",
  "deny_all",
];

/**
 * What "defaults" means in `defaults_plus_allowlist`: the package registries and source hosts a
 * development computer needs to install anything at all.
 */
export const DEFAULT_EGRESS_DESTINATIONS: readonly string[] = [
  "github.com",
  "githubusercontent.com",
  "ghcr.io",
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "deb.debian.org",
  "security.debian.org",
  "archive.ubuntu.com",
  "security.ubuntu.com",
  "registry-1.docker.io",
  "auth.docker.io",
  "production.cloudflare.docker.com",
];

const DOMAIN =
  /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const PORTS = /^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$/;

function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
}

/** Escouade (#1000) : une étiquette d'un nom d'hôte, de 1 à 63 octets. */
const HOST_LABEL = /^[A-Za-z0-9_-]{1,63}$/;

/**
 * Escouade (#1000) : vrai quand `host` s'écrit comme un nom d'hôte, un point final mis à part : des
 * étiquettes de 1 à 63 octets séparées par un point, faites de lettres ASCII, de chiffres, de tirets
 * ou de soulignés (ceux des services Docker Compose), 253 octets au plus en tout (RFC 1035, § 2.3.4).
 * Les longueurs se comptent en caractères : seuls des caractères ASCII passent, un octet chacun.
 * Un octet nul, un caractère de contrôle, une espace, une étiquette vide ou trop longue n'en font pas
 * un : le filtre et le mandataire de sortie ne jugent, ne résolvent, ne joignent et n'écrivent au
 * journal aucun nom qui ne s'écrit pas ainsi. Une adresse IPv4 s'écrit aussi ainsi : `isIP` la lit
 * d'abord.
 */
export function isHostName(host: string): boolean {
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  return (
    name.length <= 253 &&
    name.split(".").every((label) => HOST_LABEL.test(label))
  );
}

function parseCidr(
  value: string,
): { address: string; prefix: number; family: "ipv4" | "ipv6" } | null {
  const [address = "", prefixText, ...rest] = value.trim().split("/");
  // `Number` reads "" as 0 and takes "0x8", so `10.0.0.5/` would allow every address. A zone id
  // passes `isIP` but `BlockList` throws on it when the rule is first used.
  if (rest.length > 0 || address.includes("%")) return null;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
  const version = isIP(address);
  if (version === 0) return null;
  const max = version === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? max : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;
  return { address, prefix, family: version === 4 ? "ipv4" : "ipv6" };
}

function portsMatch(spec: string | undefined, port: number): boolean {
  if (!spec?.trim()) return true;
  return spec.split(",").some((part) => {
    const [low, high] = part.split("-").map(Number);
    if (low === undefined) return false;
    return high === undefined ? port === low : port >= low && port <= high;
  });
}

/**
 * A rule's port list with its spaces taken out, absent for none, or why it is not one. Read exactly
 * as an IP range rule's always was, for a domain rule too: anything but text is no port list.
 */
function portsOf(
  raw: unknown,
): { ok: true; ports?: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: true };
  const ports = raw.replaceAll(" ", "");
  if (!PORTS.test(ports))
    return {
      ok: false,
      error: `"${raw}" is not a port list such as 443 or 5432,8000-8100.`,
    };
  return { ok: true, ports };
}

/** Read a rule list from JSON, refusing anything that is not exactly a rule. */
export function parseEgressRules(
  input: unknown,
): { ok: true; rules: EgressRule[] } | { ok: false; error: string } {
  if (!Array.isArray(input))
    return { ok: false, error: "rules must be a list." };
  const rules: EgressRule[] = [];
  for (const [index, raw] of input.entries()) {
    const entry = raw as Record<string, unknown> | null;
    if (!entry || typeof entry !== "object") {
      return { ok: false, error: `Rule ${index + 1} is not an object.` };
    }
    if (entry.type === "domain" && typeof entry.value === "string") {
      const value = normalizeHost(entry.value);
      if (!DOMAIN.test(value)) {
        return { ok: false, error: `"${entry.value}" is not a domain.` };
      }
      const ports = portsOf(entry.ports);
      if (!ports.ok) return ports;
      rules.push({
        type: "domain",
        value,
        ...(ports.ports ? { ports: ports.ports } : {}),
      });
      continue;
    }
    if (entry.type === "cidr" && typeof entry.value === "string") {
      if (!parseCidr(entry.value)) {
        return {
          ok: false,
          error: `"${entry.value}" is not an IP address or range such as 10.0.0.0/8.`,
        };
      }
      const ports = portsOf(entry.ports);
      if (!ports.ok) return ports;
      rules.push({
        type: "cidr",
        value: entry.value.trim(),
        ...(ports.ports ? { ports: ports.ports } : {}),
      });
      continue;
    }
    return {
      ok: false,
      error: `Rule ${index + 1} must be { type: "domain", value, ports? } or { type: "cidr", value, ports? }.`,
    };
  }
  return { ok: true, rules };
}

export function parseEgressPolicy(
  input: unknown,
): { ok: true; policy: EgressPolicy } | { ok: false; error: string } {
  const candidate = input as {
    mode?: unknown;
    rules?: unknown;
    refusedServices?: unknown;
  } | null;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    !EGRESS_MODES.includes(candidate.mode as EgressMode)
  ) {
    return {
      ok: false,
      error: `mode must be one of ${EGRESS_MODES.join(", ")}.`,
    };
  }
  const rules = parseEgressRules(candidate.rules ?? []);
  if (!rules.ok) return rules;
  const services = parseRefusedServices(candidate.refusedServices);
  if (!services.ok) return services;
  return {
    ok: true,
    policy: {
      mode: candidate.mode as EgressMode,
      rules: rules.rules,
      ...(services.hosts.length > 0 ? { refusedServices: services.hosts } : {}),
    },
  };
}

/**
 * Escouade (#112) : les services refusés d'une politique poussée, en forme canonique, ou pourquoi ce
 * n'en sont pas. Absents : aucun. Tout hôte qu'une adresse peut porter est reçu, souligné compris
 * (`my_searxng`, un service Docker Compose) : refuser la poussée laisserait le collègue IA sans
 * aucune politique, donc sans réseau.
 */
function parseRefusedServices(
  raw: unknown,
): { ok: true; hosts: string[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, hosts: [] };
  if (!Array.isArray(raw))
    return { ok: false, error: "refusedServices must be a list of hosts." };
  const hosts: string[] = [];
  for (const entry of raw) {
    const host = typeof entry === "string" ? canonicalName(entry) : "";
    if (!host || /[\s/?#@]/.test(host))
      return {
        ok: false,
        error: `refusedServices: ${JSON.stringify(entry)} is not a host.`,
      };
    if (!hosts.includes(host)) hosts.push(host);
  }
  return { ok: true, hosts };
}

function domainMatches(pattern: string, host: string): boolean {
  if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1));
  return host === pattern || host.endsWith(`.${pattern}`);
}

/**
 * Escouade (#550) : un nom qu'une règle de domaine de la politique nomme, quel que soit le port. Le
 * mandataire de sortie ne résout pour un ordinateur que ces noms (sauf sous `*`), sans savoir encore
 * sur quel port la connexion suivra.
 */
export function domainNamedBy(
  policy: EgressPolicy,
  hostInput: string,
): boolean {
  const host = normalizeHost(hostInput);
  return (
    isIP(host) === 0 &&
    policy.rules.some(
      (rule) => rule.type === "domain" && domainMatches(rule.value, host),
    )
  );
}

function addressMatches(rule: EgressRule, address: string, port: number) {
  if (rule.type !== "cidr" || !portsMatch(rule.ports, port)) return false;
  const cidr = parseCidr(rule.value);
  if (!cidr) return false;
  const list = new BlockList();
  list.addSubnet(cidr.address, cidr.prefix, cidr.family);
  return inList(list, address);
}

/**
 * True when the address, or the IPv4 address a NAT64 address carries (on a network with a NAT64
 * gateway), is in the list. An IPv4-mapped address (`::ffff:a.b.c.d`, in any spelling) already
 * matches the IPv4 entries of a `BlockList`.
 *
 * Escouade (#112) : l'adresse portée compte aussi pour une règle de plage. Un collègue IA sous « tout
 * autoriser » reçoit les plages de l'internet public (`botEgressPolicy`) ; sur un réseau IPv6 seul
 * avec DNS64, chaque site en IPv4 se résout en `64:ff9b::/96`, hors de ces plages, et aurait été
 * refusé. Il est jugé par l'adresse IPv4 qu'il joint : publique, il passe ; privée, il est refusé.
 */
function inList(list: BlockList, addressInput: string): boolean {
  const address = normalizeHost(addressInput);
  return [address, nat64Ipv4(address)].some((candidate) => {
    const version = candidate ? isIP(candidate) : 0;
    return (
      candidate !== null &&
      version !== 0 &&
      list.check(candidate, version === 4 ? "ipv4" : "ipv6")
    );
  });
}

/**
 * Escouade : les suffixes réservés à un réseau privé. `.local` est le mDNS (et couvre
 * `*.svc.cluster.local`, les services de Kubernetes), `.svc` leur forme courte
 * (`searxng.escouade.svc`, résolue par les domaines de recherche du cluster), `.internal` et
 * `.home.arpa` sont réservés à cet usage, `.lan` est celui des box et des réseaux d'entreprise,
 * `.localdomain` celui des systèmes qui nomment la machine. La liste du classement des adresses de
 * `config.ts` (« A name rather than an address »), plus `.svc` et `.localdomain`.
 *
 * Ici, et non dans `server/src/computer/target.ts`, depuis #112 : la navigation d'un collègue IA
 * (le serveur) et le filtre de son poste reconnaissent le même nom interne, et le poste n'importe
 * rien du serveur.
 *
 * Escouade (#333, 6 décembre 2026) : « cluster » et « Kubernetes » désignent bien les noms des
 * services de Kubernetes, dans ce commentaire et les deux suivants. Kubernetes n'est pas pris en
 * charge aujourd'hui (chart Helm retiré le 6 décembre 2026, #105), mais un nom de cette forme reste
 * un nom interne, où que tourne le déploiement : il reste reconnu et refusé.
 */
const INTERNAL_NAME_SUFFIXES = [
  ".local",
  ".svc",
  ".internal",
  ".lan",
  ".home.arpa",
  ".localdomain",
];

/** A host name as DNS reads it: lower-cased, without the root dot (any number of them) or brackets. */
function canonicalName(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
}

/**
 * Escouade : un nom qui ne désigne qu'un service du réseau interne (#63).
 *
 * Un nom à un seul mot (`searxng`, `server`, `agent-computer`) est un service Docker Compose ou un nom
 * de réseau local : aucun résolveur public n'y répond, celui du déploiement si. Écrit avec un point
 * au bout ou devant (`searxng.`, `.searxng`), c'est toujours un seul mot. Sans résolution DNS : seule
 * l'écriture du nom compte. Un nom interne à plusieurs mots dont le dernier n'est pas réservé
 * (`searxng.escouade`, un service et son espace de noms Kubernetes, voir la note du 6 décembre 2026
 * sur `INTERNAL_NAME_SUFFIXES`) n'est pas reconnu ici : seul le filtre du poste le retient, par
 * l'adresse où il se résout (#112).
 *
 * Une adresse IP n'est pas un nom. Une IPv4 a quatre mots et aucun suffixe réservé, elle n'est donc
 * jamais prise pour un nom interne ; une IPv6 est écartée d'abord.
 */
export function isInternalName(hostname: string): boolean {
  const name = canonicalName(hostname);
  if (name.includes(":")) return false;
  if (name.split(".").filter(Boolean).length < 2) return true;
  return INTERNAL_NAME_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * Escouade : vrai quand le nom `name` désigne le service nommé `service` (#63, #112), les deux en
 * forme canonique : ce nom, les noms en dessous, et tout nom interne (`isInternalName`) dont le
 * premier mot est le sien. Avec `searxng` : `searxng.escouade.svc`,
 * `searxng.escouade.svc.cluster.local` ou `searxng.internal`, les autres noms du même service dans
 * Kubernetes (voir la note du 6 décembre 2026 sur `INTERNAL_NAME_SUFFIXES`) ou sur un réseau local.
 * Refuser à tort un autre service interne qui commence par ce mot est le côté sûr (décision du
 * pilotage, 2026-12-04).
 *
 * Un nom public qui commence par ce mot (`searxng.org`) n'est pas visé, ni un nom à deux mots dont le
 * second n'est pas un suffixe réservé (`searxng.escouade`) : rien dans l'écriture ne le distingue d'un
 * site. Le filtre du poste les retient par l'adresse où ils se résolvent.
 */
export function isServiceName(name: string, service: string): boolean {
  if (name === service || name.endsWith(`.${service}`)) return true;
  const [label] = service.split(".").filter(Boolean);
  return isInternalName(name) && name.split(".").filter(Boolean)[0] === label;
}

export type EgressDecision = { allowed: boolean; reason: string };

/**
 * Addresses no Bot may reach, whatever its policy says, allow_all included.
 *
 * Link-local is where every cloud keeps the endpoint that hands a machine its credentials:
 * 169.254.169.254 on AWS, Azure, GCP and Oracle, with AWS and GCP also answering on the IPv6
 * addresses below, and Alibaba on 100.100.100.200. This is the guard a default install has. It
 * covers the browser and every command that honours the proxy variables; a raw socket is the
 * deployment's firewall's to stop.
 */
const ALWAYS_DENIED: readonly [string, number, "ipv4" | "ipv6"][] = [
  ["169.254.0.0", 16, "ipv4"],
  ["100.100.100.200", 32, "ipv4"],
  ["fe80::", 10, "ipv6"],
  ["fd00:ec2::254", 128, "ipv6"],
  ["fd20:ce::254", 128, "ipv6"],
];
const alwaysDenied = new BlockList();
for (const [address, prefix, family] of ALWAYS_DENIED)
  alwaysDenied.addSubnet(address, prefix, family);

/** The NAT64 well-known prefix. On a network with a NAT64 gateway it reaches the IPv4 address in its last 32 bits. */
const nat64 = new BlockList();
nat64.addSubnet("64:ff9b::", 96, "ipv6");

/** The IPv4 address a NAT64 address carries, or null when it is not one. */
function nat64Ipv4(address: string): string | null {
  if (isIP(address) !== 6 || !nat64.check(address, "ipv6")) return null;
  // Let URL spell it in hex groups (`64:ff9b::1.2.3.4` becomes `64:ff9b::102:304`), then expand `::`
  // so the last two groups are the IPv4 address however the address was written.
  const hex = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [head = "", tail] = hex.split("::");
  const groups = (part: string) => (part ? part.split(":") : []);
  const all =
    tail === undefined
      ? groups(head)
      : [
          ...groups(head),
          ...Array(8 - groups(head).length - groups(tail).length).fill("0"),
          ...groups(tail),
        ];
  const high = Number.parseInt(all[6] ?? "0", 16);
  const low = Number.parseInt(all[7] ?? "0", 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/**
 * True for a metadata or link-local address, including one written as IPv4-mapped IPv6 or reached
 * through the NAT64 prefix.
 */
export function isAlwaysDenied(addressInput: string): boolean {
  const address = normalizeHost(addressInput);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const candidate = mapped ?? nat64Ipv4(address) ?? address;
  const version = isIP(candidate);
  if (version === 0) return false;
  return alwaysDenied.check(candidate, version === 4 ? "ipv4" : "ipv6");
}

/**
 * Escouade (#112) : vrai quand la connexion vise un service refusé de la politique
 * (`refusedServices`) : par son nom (`isServiceName`), ou par une adresse, écrite ou résolue, qui est
 * l'une des siennes. `serviceAddresses` sont les adresses de ses noms, résolues par le poste.
 */
function reachesRefusedService(
  policy: EgressPolicy,
  host: string,
  resolved: readonly string[],
  serviceAddresses: readonly string[],
): boolean {
  const services = policy.refusedServices ?? [];
  if (services.length === 0) return false;
  const name = canonicalName(host);
  if (
    isIP(name) === 0 &&
    services.some(
      (service) => isIP(service) === 0 && isServiceName(name, service),
    )
  )
    return true;
  const theirs = new BlockList();
  for (const raw of [
    ...services.filter((service) => isIP(service) !== 0),
    ...serviceAddresses,
  ]) {
    const address = normalizeHost(raw);
    const version = isIP(address);
    if (version === 4) theirs.addAddress(address, "ipv4");
    else if (version === 6) theirs.addAddress(address, "ipv6");
  }
  return [...(isIP(name) !== 0 ? [name] : []), ...resolved].some((address) =>
    inList(theirs, address),
  );
}

/**
 * Who a refusal is said to. A Bot's computer, which is what most connections here are; a person's own
 * browser (`person-` ids), whose refusal page the person reads in their browser; or `anyone`, when the
 * connection could be either, which is said without naming a Bot or a person.
 */
export type EgressAudience = "bot" | "person" | "anyone";

/** Why a connection was refused, in the words of whoever is refused. */
const REFUSALS = {
  alwaysDenied: {
    bot: (host: string) =>
      `${host} is a cloud metadata or link-local address, which no Bot may reach.`,
    person: (host: string) =>
      `This browser never opens ${host}: it is a cloud metadata or link-local address, not a website.`,
    anyone: (host: string) =>
      `${host} is a cloud metadata or link-local address, and is never opened here.`,
  },
  // Escouade (#112) : un service du déploiement lui-même (`refusedServices`), le SearXNG aujourd'hui.
  ownService: {
    bot: (host: string) =>
      `${host} is one of this deployment's own services, which no Bot may reach. Bots search with their search tool.`,
    person: (host: string) =>
      `This browser never opens ${host}: it is one of this deployment's own services.`,
    anyone: (host: string) =>
      `${host} is one of this deployment's own services, which no Bot may reach.`,
  },
  off: {
    bot: "Network access is turned off for this Bot's computer.",
    person: "Network access is turned off for this browser.",
    anyone: "Network access is turned off here.",
  },
  notAllowed: {
    bot: (where: string) =>
      `${where} is not on this deployment's network allowlist.`,
    person: (where: string) => `This browser may not open ${where}.`,
    anyone: (where: string) =>
      `${where} is not on this deployment's network allowlist.`,
  },
  unresolved: {
    bot: (host: string) => `${host} could not be resolved.`,
    person: (host: string) => `${host} could not be found.`,
    anyone: (host: string) => `${host} could not be resolved.`,
  },
  noPolicy: {
    bot: "No network policy has reached this computer yet, so nothing may leave it.",
    person: "This browser cannot reach the network yet. Try again in a moment.",
    anyone:
      "No network policy has reached this computer yet, so nothing may leave it.",
  },
} as const;

/**
 * A host and port as a person reads them: an IPv6 address in brackets, as in a URL, since `::1:7555`
 * cannot be told apart from an address that ends in `7555`.
 */
function hostPort(host: string, port: number): string {
  return `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}

/**
 * May this connection go out?
 *
 * `resolved` is what the host name resolved to, when the caller resolved it. A domain rule matches a
 * name; an IP-range rule matches an address, whether the Bot dialled the address directly or a name
 * that resolved inside the range. Every resolved address must be inside an allowed range, so a name
 * that resolves partly outside is refused rather than connected to whichever address came first.
 * Either kind of rule allows only its `ports` when it names some.
 *
 * `audience` is who a refusal is worded for (see `EgressAudience`); it never changes the decision.
 *
 * Escouade (#112) : `serviceAddresses` sont les adresses des services refusés de la politique
 * (`refusedServices`), que le filtre du poste résout ; le serveur, qui ne résout rien, n'en passe
 * aucune, et seuls les noms de ces services et leurs adresses écrites y sont refusés.
 */
export function egressDecision(
  policy: EgressPolicy,
  hostInput: string,
  port: number,
  resolved: readonly string[] = [],
  audience: EgressAudience = "bot",
  serviceAddresses: readonly string[] = [],
): EgressDecision {
  const host = normalizeHost(hostInput);
  const denied = [host, ...resolved].find(isAlwaysDenied);
  if (denied !== undefined) {
    return {
      allowed: false,
      reason: REFUSALS.alwaysDenied[audience](host),
    };
  }
  if (reachesRefusedService(policy, host, resolved, serviceAddresses)) {
    return { allowed: false, reason: REFUSALS.ownService[audience](host) };
  }
  if (policy.mode === "allow_all") {
    return {
      allowed: true,
      reason: "The network policy allows all destinations.",
    };
  }
  if (policy.mode === "deny_all") {
    return { allowed: false, reason: REFUSALS.off[audience] };
  }
  const domains: { value: string; ports?: string }[] = [
    ...(policy.mode === "defaults_plus_allowlist"
      ? DEFAULT_EGRESS_DESTINATIONS.map((value) => ({ value }))
      : []),
    ...policy.rules.flatMap((rule) => (rule.type === "domain" ? [rule] : [])),
  ];
  if (
    isIP(host) === 0 &&
    domains.some(
      (rule) => domainMatches(rule.value, host) && portsMatch(rule.ports, port),
    )
  ) {
    return { allowed: true, reason: `${host} is on the allowlist.` };
  }
  const addresses = isIP(host) !== 0 ? [host] : [...resolved];
  if (
    addresses.length > 0 &&
    addresses.every((address) =>
      policy.rules.some((rule) => addressMatches(rule, address, port)),
    )
  ) {
    return {
      allowed: true,
      reason: `${hostPort(host, port)} is inside an allowed range.`,
    };
  }
  return {
    allowed: false,
    reason: REFUSALS.notAllowed[audience](hostPort(host, port)),
  };
}

/**
 * Escouade (#982) : le refus qu'une politique oppose à un nom quelles que soient ses adresses, ou null
 * quand ses adresses peuvent encore décider. La même règle que {@link egressDecision}, jugée sans
 * adresse : seule une règle de plage qui couvre ce port peut admettre un nom par ses adresses, et ni
 * sous `deny_all`, ni pour un nom qui désigne un service refusé de la politique. Rien d'autre ne
 * dépend des adresses : l'écriture du nom, son port et le mode décident seuls. Une adresse écrite en
 * chiffres n'a rien à résoudre : null.
 *
 * Le mandataire de sortie juge ainsi un nom avant de le résoudre (`judgeNamesBeforeResolving`) : un
 * nom refusé ici ne part pas en requête DNS. Un nom qui passe est résolu, et ses adresses sont jugées
 * comme avant.
 */
export function refusalBeforeResolution(
  policy: EgressPolicy,
  hostInput: string,
  port: number,
  audience: EgressAudience = "bot",
): EgressDecision | null {
  const host = normalizeHost(hostInput);
  if (isIP(host) !== 0) return null;
  const decision = egressDecision(policy, hostInput, port, [], audience);
  if (decision.allowed) return null;
  const admissibleByItsAddresses =
    policy.mode !== "deny_all" &&
    !reachesRefusedService(policy, host, [], []) &&
    policy.rules.some(
      (rule) => rule.type === "cidr" && portsMatch(rule.ports, port),
    );
  return admissibleByItsAddresses ? null : decision;
}

/** True when deciding needs the host's addresses: a name, and at least one IP-range rule. */
export function needsResolution(policy: EgressPolicy, host: string): boolean {
  return (
    isIP(normalizeHost(host)) === 0 &&
    policy.mode !== "allow_all" &&
    policy.mode !== "deny_all" &&
    policy.rules.some((rule) => rule.type === "cidr")
  );
}

/* --------------------------------- the filter on the computer --------------------------------- */

type RunningFilter = {
  /** The shell's listener, which takes a connection without credentials. */
  port: number;
  /** The browsers' listener, which takes none without them. */
  browserPort: number;
  secret: string;
  servers: Server[];
};
let filter: RunningFilter | null = null;
const policies = new Map<string, EgressPolicy>();
let policyRequired = true;

type Resolver = (host: string) => Promise<string[]>;
const systemResolver: Resolver = async (host) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);
/** What a test put in place of DNS, if anything. */
let testResolver: Resolver | null = null;
/** Escouade (#550) : la résolution par le mandataire de sortie, quand l'ordinateur sort par lui. */
let sortieResolver: Resolver | null = null;
const resolver: Resolver = (host) =>
  (testResolver ?? sortieResolver ?? systemResolver)(host);

/** For tests: answer name lookups without DNS. Null puts the system resolver back. */
export function setEgressResolver(next: Resolver | null) {
  testResolver = next;
}

/** Escouade (#550) : combien de temps le poste attend la réponse du mandataire à une résolution. */
export const SORTIE_RESOLUTION_TIMEOUT_MS = 5_000;

/**
 * Escouade (#550) : demander au mandataire de sortie les adresses d'un nom.
 *
 * Sur le réseau interne de la composition, le DNS de Docker ne résout plus aucun nom extérieur : c'est
 * ce qui ferme la fuite par des requêtes DNS. Or ce filtre résout un nom chaque fois qu'une règle de
 * plage le demande, ce qui est le cas de « tout autoriser » pour un collègue IA (les plages de
 * l'internet public, #112) : sans réponse, il refuserait tout. Il demande donc au mandataire
 * (`GET <SORTIE_URL>/resoudre?nom=`), qui résout sur son propre réseau, et seulement un nom que
 * l'exploitant a nommé dans `SORTIE_HOTES` (tous sous `*`) : un autre nom ne part pas en requête DNS,
 * et il est refusé ici comme un nom qui ne se résout pas. Une réponse qui n'est pas une liste
 * d'adresses compte de même.
 */
export function resolverThroughSortie(sortie: Egress): Resolver {
  const base = /^[a-z]+:\/\//i.test(sortie.server)
    ? sortie.server
    : `http://${sortie.server}`;
  return async (host) => {
    const url = new URL("/resoudre", base);
    url.searchParams.set("nom", host);
    const response = await fetch(url, {
      signal: AbortSignal.timeout(SORTIE_RESOLUTION_TIMEOUT_MS),
      redirect: "error",
    });
    if (!response.ok)
      throw new Error(`The egress proxy does not resolve ${host}.`);
    const body = (await response.json().catch(() => null)) as {
      adresses?: unknown;
    } | null;
    const addresses = body?.adresses;
    if (
      !Array.isArray(addresses) ||
      addresses.length === 0 ||
      !addresses.every(
        (address) => typeof address === "string" && isIP(address) !== 0,
      )
    )
      throw new Error(`The egress proxy gave no address for ${host}.`);
    return addresses as string[];
  };
}

/** Install (or with null, remove) the policy one Bot's connections are judged by. */
export function setEgressPolicy(botId: string, policy: EgressPolicy | null) {
  if (policy) policies.set(botId, policy);
  else policies.delete(botId);
}

export function egressPolicyFor(botId: string): EgressPolicy | undefined {
  return policies.get(botId);
}

/**
 * Which policies judge a connection.
 *
 * A connection carrying a Bot in its proxy credentials is judged by that Bot's policy alone, and
 * every browser's does: its listener asks for them. One without (a shell command, whose proxy
 * variable has no credentials in it) is judged by the only policy on this computer when there is
 * one, and otherwise by every policy at once, so the most restrictive wins. Nothing pushed yet
 * refuses: the API server pushes a computer its policy before it acts and whenever the computer
 * wakes, so a refusal here is only ever the gap before that push. EGRESS_POLICY_REQUIRED=0 lets a
 * computer run with no API server pushing to it at all.
 */
function policiesFor(
  botId: string | undefined,
): [owner: string, policy: EgressPolicy][] | "refuse" {
  if (botId) {
    const own = policies.get(botId);
    if (own) return [[botId, own]];
    return policyRequired ? "refuse" : [];
  }
  if (policies.size === 0) return policyRequired ? "refuse" : [];
  return [...policies.entries()];
}

/**
 * Who a refusal is worded for: the credentials' owner when there are some, else the owners of the
 * policies judging the connection when they are all people's browsers or all Bots, else anyone.
 *
 * A browser's connection has its owner in it (see `startEgressFilter`), so the rest is for one
 * without: a shell command's, judged by every policy on the computer, which on one shared by Bots
 * and a person could be anybody's, and is said so.
 */
function audienceFor(
  botId: string | undefined,
  owners: readonly string[],
): EgressAudience {
  if (botId) return isPersonBrowserId(botId) ? "person" : "bot";
  if (owners.length === 0) return "bot";
  if (owners.every(isPersonBrowserId)) return "person";
  if (!owners.some(isPersonBrowserId)) return "bot";
  return "anyone";
}

async function decide(
  botId: string | undefined,
  host: string,
  port: number,
  direct: boolean,
  namesFirst = false,
): Promise<EgressDecision & { addresses?: string[] }> {
  const judging = policiesFor(botId);
  if (judging === "refuse") {
    return {
      allowed: false,
      reason: REFUSALS.noPolicy[audienceFor(botId, [])],
    };
  }
  const audience = audienceFor(
    botId,
    judging.map(([owner]) => owner),
  );
  /*
   * Escouade (#982) : le mandataire de sortie juge le nom avant toute résolution, la sienne comme
   * celle des services refusés. Un nom qu'une politique refuse quelles que soient ses adresses est
   * refusé ici, sans requête DNS : sinon une commande ferait partir au DNS un nom de son choix, et une
   * donnée avec lui, quelle que soit la liste. La décision ne change pas : un nom qui passe est résolu
   * et jugé plus bas, comme avant.
   */
  if (namesFirst) {
    for (const [, policy] of judging) {
      const refusal = refusalBeforeResolution(policy, host, port, audience);
      if (refusal) return refusal;
    }
  }
  let resolved: string[] = [];
  /*
   * Resolved whenever this filter makes the connection itself, so the address checked is the
   * address connected to and a name cannot reach a metadata endpoint by resolving to one. Through an
   * upstream proxy, that proxy resolves on its own network, which may be the only one with DNS, so a
   * name is resolved here only when a range rule needs it.
   *
   * Escouade (#112) : et, derrière un proxy amont, chaque fois qu'une politique refuse un service du
   * déploiement (`refusedServices`), pour comparer le nom à ses adresses. Le poste peut alors ne pas
   * savoir résoudre : le nom part au proxy amont, que seul le refus par le nom retient ici, et c'est à
   * la configuration de ce proxy de refuser l'adresse du service aux postes.
   */
  const named = isIP(normalizeHost(host)) === 0;
  const needed =
    named &&
    (direct || judging.some(([, policy]) => needsResolution(policy, host)));
  const services = [
    ...new Set(judging.flatMap(([, policy]) => policy.refusedServices ?? [])),
  ];
  const [target, serviceAddresses] = await Promise.all([
    needed || (named && services.length > 0)
      ? resolver(normalizeHost(host)).then(
          (addresses) => addresses,
          () => null,
        )
      : Promise.resolve([]),
    addressesOf(services),
  ]);
  if (target === null) {
    if (needed)
      return { allowed: false, reason: REFUSALS.unresolved[audience](host) };
  } else {
    resolved = target;
  }
  // Checked even with no policy to judge by, which EGRESS_POLICY_REQUIRED=0 allows.
  for (const policy of judging.length > 0
    ? judging.map(([, policy]) => policy)
    : [{ mode: "allow_all" as const, rules: [] }]) {
    const decision = egressDecision(
      policy,
      host,
      port,
      resolved,
      audience,
      serviceAddresses,
    );
    if (!decision.allowed) return decision;
  }
  // Connect only to the addresses that were checked, so a second lookup cannot answer differently.
  return {
    allowed: true,
    reason: "Allowed.",
    ...(resolved.length > 0 ? { addresses: resolved } : {}),
  };
}

/**
 * Escouade (#112) : les adresses des services refusés, résolues à chaque connexion, comme le nom
 * visé : un service redémarré sous une autre adresse est suivi. Une adresse écrite n'a rien à
 * résoudre. Un nom que le poste ne résout pas ne donne aucune adresse : il reste refusé par son nom.
 */
async function addressesOf(services: readonly string[]): Promise<string[]> {
  const named = services.filter((service) => isIP(service) === 0);
  const answers = await Promise.all(
    named.map((service) => resolver(service).catch(() => [] as string[])),
  );
  return answers.flat();
}

/**
 * The checked addresses in the order they are tried: IPv4 first, then IPv6, each in DNS order.
 *
 * IPv4 first because a container network is the usual place this runs, and many have no IPv6 route:
 * an AAAA answer tried first there costs a full attempt timeout on every connection.
 */
export function connectOrder(addresses: readonly string[]): string[] {
  return [
    ...addresses.filter((address) => isIP(address) !== 6),
    ...addresses.filter((address) => isIP(address) === 6),
  ];
}

/** How long one address may take to accept before the next checked address is tried. */
export const CONNECT_ATTEMPT_TIMEOUT_MS = 3_000;

/**
 * Connect to a name through the addresses already checked, one at a time, and nothing else.
 *
 * Every address the name resolved to passed the deny check, so any of them may be tried; a literal
 * address is the only one tried. The name is never resolved a second time, which is what keeps the
 * pin. Each attempt connects to one literal address, so no lookup runs and no runtime fallback logic
 * is involved: this loop is the fallback.
 *
 * NOT `autoSelectFamily` WITH THE CHECKED LIST, WHICH THIS USED TO BE. Bun's `node:net` walks a list
 * of addresses with a timer that can fire after the connection it belongs to has been torn down, and
 * then throws `TypeError: null is not an object (evaluating 'context')` from
 * `internalConnectMultipleTimeout` (oven-sh/bun#25633, still reproducing on 1.3.13 and seen here on
 * 1.3.14). The throw is in a timer, so nothing catches it and the computer process exits. A
 * Cloudflare-fronted site resolves to several addresses and a challenge page opens and abandons many
 * connections at once, so opening one in a Bot's browser restarted the computer and lost the page the
 * person was being asked to solve.
 *
 * Bun fixed the timer in 1.4.0 (oven-sh/bun#32660, which this repository now runs on 1.4.3, where
 * Bun's own regression fixture passes and fails on 1.3.14). Kept anyway: walking the checked list
 * ourselves is what pins the connection to addresses that passed the deny check, so it is the right
 * shape regardless of the runtime bug, and it costs nothing a person would notice.
 *
 * Escouade (#1020) : rend de quoi abandonner la connexion tant qu'elle n'a pas abouti. Ni `onReady` ni
 * `onError` ne sont alors appelés.
 */
export function connectInTurn(
  target: { host: string; port: number; addresses?: readonly string[] },
  onReady: (socket: Socket) => void,
  onError: (error: Error) => void,
  attemptTimeoutMs = CONNECT_ATTEMPT_TIMEOUT_MS,
): () => void {
  const queue = target.addresses?.length
    ? connectOrder(target.addresses)
    : [target.host];
  let lastError: Error | undefined;
  let abandon: () => void = () => undefined;
  const attempt = (index: number) => {
    const address = queue[index];
    if (address === undefined) {
      onError(lastError ?? new Error(`Could not connect to ${target.host}.`));
      return;
    }
    let settled = false;
    const socket = connect({ host: address, port: target.port });
    const moveOn = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lastError = error;
      socket.destroy();
      attempt(index + 1);
    };
    const timer = setTimeout(
      () =>
        moveOn(new Error(`${address}:${target.port} did not answer in time.`)),
      attemptTimeoutMs,
    );
    abandon = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
    };
    socket.once("error", moveOn);
    socket.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("error", moveOn);
      // From here an error belongs to the caller, exactly as it did when it registered its own.
      socket.once("error", onError);
      onReady(socket);
    });
  };
  attempt(0);
  return () => abandon();
}

/**
 * Request options that reach a name through one checked address, without a second lookup.
 *
 * For plain HTTP, where the request library owns the socket. One address rather than the list, for
 * the reason given on {@link connectInTurn}: the list is what sends Bun down its crashing path. The
 * first IPv4 address is chosen, so a computer with no IPv6 route still connects.
 */
function pinnedTo(addresses: readonly string[] | undefined) {
  if (!addresses?.length) return {};
  const [address] = connectOrder(addresses);
  if (address === undefined) return {};
  const family = isIP(address) === 6 ? 6 : 4;
  return {
    autoSelectFamily: false,
    lookup: (
      _host: string,
      options: { all?: boolean } | number | undefined,
      callback: (...args: unknown[]) => void,
    ) => {
      if (typeof options === "object" && options?.all)
        callback(null, [{ address, family }]);
      else callback(null, address, family);
    },
  };
}

function botFromProxyAuthorization(
  header: string | undefined,
  secret: string,
): string | undefined {
  if (!header?.startsWith("Basic ")) return undefined;
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 1) return undefined;
  const offered = Buffer.from(decoded.slice(colon + 1));
  const expected = Buffer.from(secret);
  if (
    offered.length !== expected.length ||
    !timingSafeEqual(offered, expected)
  ) {
    return undefined;
  }
  return decoded.slice(0, colon);
}

function basic(username?: string, password?: string): string | undefined {
  if (username === undefined) return undefined;
  return `Basic ${Buffer.from(`${username}:${password ?? ""}`).toString("base64")}`;
}

function upstreamAddress(upstream: Egress): { host: string; port: number } {
  const url = new URL(
    /^[a-z]+:\/\//i.test(upstream.server)
      ? upstream.server
      : `http://${upstream.server}`,
  );
  return { host: unbracketed(url.hostname), port: Number(url.port || 80) };
}

function refuse(socket: Socket, reason: string) {
  socket.end(
    `HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nx-openbot-egress: refused\r\ncontent-length: ${Buffer.byteLength(reason)}\r\n\r\n${reason}`,
  );
}

/** Escouade (#1000) : une requête que le filtre n'a pas pu lire ou juger jusqu'au bout. */
const UNREADABLE = "This proxy request could not be read.";

/** Escouade (#1000) : une cible qui ne nomme ni un hôte ni un port qu'on puisse joindre. */
const UNREADABLE_TARGET =
  "A proxy request names a host (a host name or an IP address, IPv6 in brackets) and a port from 1 to 65535.";

/** Escouade (#1000) : un CONNECT illisible, refusé sans rien juger, résoudre ni joindre. */
function refuseUnreadable(socket: Socket, reason: string) {
  socket.end(
    `HTTP/1.1 400 Bad Request\r\ncontent-type: text/plain\r\nconnection: close\r\ncontent-length: ${Buffer.byteLength(reason)}\r\n\r\n${reason}`,
  );
}

/**
 * Escouade (#1000) : répondre `status` à une requête en clair, ou fermer sa connexion si une réponse
 * est déjà partie ou ne peut pas s'écrire. Ne lève jamais : elle sert là où une erreur n'aurait plus
 * personne pour la rattraper.
 */
function answerOrClose(
  response: import("node:http").ServerResponse,
  status: number,
  body: string,
) {
  if (!response.headersSent) {
    try {
      response
        .writeHead(status, {
          "content-type": "text/plain",
          connection: "close",
        })
        .end(body);
      return;
    } catch {
      // Plus rien à répondre : la connexion est fermée, plus bas.
    }
  }
  response.destroy();
}

/**
 * The answer a browser's listener gives a connection without its credentials: a 407, the one thing
 * that makes Chromium send the proxy credentials it was launched with. It sends them only when asked,
 * never first (`HttpAuthController`, which then keeps them for this proxy and sends them up front on
 * every later connection from the same profile, WebSockets included). Closed rather than kept, so
 * the browser asks again on a fresh connection, which it does.
 * https://www.rfc-editor.org/rfc/rfc9110#name-407-proxy-authentication-re
 */
/**
 * Escouade (#193) : le `realm` du défi, au nom du logiciel (`DEFAULT_PRODUCT_NAME`), pas du produit
 * d'un paquet : l'ordinateur ne lit pas le paquet. Chromium ne le montre pas, il répond avec les
 * identifiants qu'il a reçus au lancement.
 */
export function proxyRealm(): string {
  return `Basic realm="${DEFAULT_PRODUCT_NAME}"`;
}

const PROXY_CHALLENGE = `HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: ${proxyRealm()}\r\ncontent-type: text/plain\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`;

/**
 * The host a browser asks the filter for once as it starts, so that it holds the filter's credentials
 * before anything Playwright does not answer for asks it anything (`holdFilterCredentials`). A name no
 * network has (RFC 2606 reserves `.invalid`), answered by the filter itself once the credentials are
 * in the request, before any policy, lookup or upstream proxy, so the question never leaves the
 * computer.
 * https://www.rfc-editor.org/rfc/rfc2606#section-2
 */
export const FILTER_CREDENTIALS_HOST = "openbot-egress-credentials.invalid";

/**
 * Escouade (#1020) : combien de temps un tunnel peut rester sans un octet, dans un sens ni dans
 * l'autre, avant que le filtre ferme ses deux bouts. Un quart d'heure, le `read_timeout` de Squid : un
 * WebSocket s'entretient bien plus souvent.
 */
export const TUNNEL_IDLE_TIMEOUT_MS = 15 * 60_000;

/**
 * Escouade (#1020) : la même attente, une fois qu'un des deux bouts a fini d'envoyer (un FIN). Le
 * filtre ne sait pas si ce bout est parti ou s'il attend encore une réponse (`nc -N`) : les deux
 * envoient le même FIN. Il laisse donc l'autre finir, mais pas plus de 30 s sans un octet : un site qui
 * ignore le FIN gardait sinon le tunnel, et son descripteur, aussi longtemps qu'il le voulait.
 */
export const TUNNEL_CLOSING_TIMEOUT_MS = 30_000;

/**
 * Escouade (#1020) : combien de temps un proxy amont a pour répondre à un CONNECT, avant un 502. Le
 * filtre ne voit pas un client partir par un FIN tant que le tunnel n'est pas ouvert : sans cette
 * borne, un proxy amont muet gardait la connexion d'un client parti.
 */
export const UPSTREAM_ANSWER_TIMEOUT_MS = 60_000;

/**
 * Escouade (#1020) : tenir un tunnel, du CONNECT admis à sa fermeture, pour qu'aucun de ses deux
 * descripteurs ne dépende du bon vouloir d'un bout.
 *
 * - Une connexion fermée tout à fait, par une remise à zéro par exemple : l'autre l'est aussitôt.
 * - Un bout qui a fini d'envoyer (un FIN) : `closingMs` sans un octet, et tout est fermé.
 * - Sinon, `idleMs` sans un octet, et tout est fermé.
 *
 * `abandon` arrête la connexion au site tant qu'elle n'a pas abouti.
 */
function holdTunnel(client: Socket, idleMs: number, closingMs: number) {
  let remote: Socket | null = null;
  let abandon: () => void = () => undefined;
  let over = false;
  let timer: ReturnType<typeof setTimeout>;
  const closeBoth = () => {
    over = true;
    clearTimeout(timer);
    abandon();
    remote?.destroy();
    client.destroy();
  };
  const arm = (ms: number) => {
    if (over) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Un envoi du site attend un client lent à le lire : c'est le client qui le retient, et il garde
      // pour cela son propre socket. Il a l'échéance entière, sans quoi sa réponse serait tronquée.
      if (ms < idleMs && client.writableLength > 0) arm(idleMs);
      else closeBoth();
    }, ms);
    timer.unref?.();
  };
  arm(idleMs);
  client.once("close", closeBoth);
  return {
    /** La connexion au site est lancée : de quoi l'arrêter si le client part avant qu'elle aboutisse. */
    dialing(stop: () => void) {
      if (over) stop();
      else abandon = stop;
    },
    /** Le site est joint : les octets passent, et chacun repousse l'échéance. */
    join(site: Socket) {
      remote = site;
      let closing = false;
      const active = () => arm(closing ? closingMs : idleMs);
      const ended = () => {
        closing = true;
        active();
      };
      for (const end of [client, site]) {
        end.on("data", active);
        end.once("end", ended);
      }
      active();
      site.on("error", closeBoth);
      site.pipe(client);
      client.pipe(site);
      // Le client avait fini d'envoyer avant que le site soit joint : sa fin est déjà passée, et
      // `pipe` ne la transmettrait pas.
      if (client.readableEnded) {
        site.end();
        ended();
      }
    },
  };
}

/**
 * Open a tunnel to host:port, through the upstream proxy when there is one.
 *
 * Escouade (#1020) : rend de quoi abandonner la connexion tant qu'elle n'a pas abouti.
 */
function tunnel(
  target: { host: string; port: number; addresses?: readonly string[] },
  upstream: Egress | null,
  onReady: (socket: Socket) => void,
  onError: (error: Error) => void,
  answerMs = UPSTREAM_ANSWER_TIMEOUT_MS,
): () => void {
  if (!upstream) return connectInTurn(target, onReady, onError);
  const via = upstreamAddress(upstream);
  const socket = connect(via.port, via.host, () => {
    const auth = basic(upstream.username, upstream.password);
    // An IPv6 host is bracketed in an authority: `CONNECT ::1:443` cannot be read.
    const host = isIP(target.host) === 6 ? `[${target.host}]` : target.host;
    socket.write(
      `CONNECT ${host}:${target.port} HTTP/1.1\r\nHost: ${host}:${target.port}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`,
    );
  });
  let head = Buffer.alloc(0);
  /*
   * Escouade (#1000) : le tunnel aboutit ou échoue, une fois. Un proxy amont qui fermait sans répondre
   * laissait le CONNECT sans réponse, jusqu'à ce que le client renonce. Une fois le tunnel ouvert, sa
   * fermeture ou une erreur sont à l'appelant (`onReady`).
   */
  let settled = false;
  const fail = (error: Error) => {
    if (settled) return;
    settled = true;
    clearTimeout(unanswered);
    socket.destroy();
    onError(error);
  };
  const unanswered = setTimeout(
    () => fail(new Error("The upstream proxy did not answer in time.")),
    answerMs,
  );
  const onData = (chunk: Buffer) => {
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf("\r\n\r\n");
    if (end === -1) return;
    socket.off("data", onData);
    if (!/^HTTP\/1\.[01] 200/.test(head.subarray(0, end).toString())) {
      fail(new Error("The upstream proxy refused the tunnel."));
      return;
    }
    settled = true;
    clearTimeout(unanswered);
    const rest = head.subarray(end + 4);
    if (rest.length > 0) socket.unshift(rest);
    onReady(socket);
  };
  socket.on("data", onData);
  socket.on("error", fail);
  socket.once("close", () =>
    fail(new Error("The upstream proxy closed without answering the tunnel.")),
  );
  return () => {
    if (settled) return;
    settled = true;
    clearTimeout(unanswered);
    socket.destroy();
  };
}

export type EgressFilterOptions = {
  env?: Record<string, string | undefined>;
  /** 0 picks a free port. */
  port?: number;
  /** Point the shell's commands at the filter (see `egressShellEnvironment`). */
  forShell?: boolean;
  /**
   * Escouade (#550) : l'adresse où écoute le port sans identifiants. 127.0.0.1 sur un ordinateur ; le
   * mandataire de sortie (`sortie.ts`) écoute sur le réseau des ordinateurs. Le port des navigateurs
   * reste sur 127.0.0.1.
   */
  listenHost?: string;
  /** Escouade (#550) : chaque refus, pour que le mandataire de sortie l'écrive à son journal. */
  onRefusal?: (refusal: { host: string; port: number; reason: string }) => void;
  /**
   * Escouade (#550) : une requête qui ne s'adresse pas au proxy (son chemin ne nomme pas une adresse
   * absolue), au lieu de la refuser. Rend vrai quand elle y a répondu. Le mandataire de sortie y sert
   * sa santé et sa résolution des noms.
   */
  ownRoutes?: (
    request: IncomingMessage,
    response: import("node:http").ServerResponse,
  ) => Promise<boolean>;
  /**
   * Escouade (#550) : une dernière garde, après la politique, sur les adresses que ce filtre a
   * résolues et vérifiées, et auxquelles il va se connecter. Elle rend la raison d'un refus, ou null.
   * Le mandataire de sortie y refuse, pour un nom que `SORTIE_HOTES` admet, une adresse qui n'est pas
   * publique et que la liste n'écrit pas. Elle ne voit que ce qui a été résolu ici : derrière un proxy
   * amont, qui résout lui-même un nom qu'aucune règle de plage ne juge, rien.
   */
  checkAddresses?: (connection: {
    host: string;
    port: number;
    addresses: readonly string[];
  }) => string | null;
  /**
   * Escouade (#982) : juger un nom avant de le résoudre, sur toutes les voies du filtre (CONNECT, HTTP
   * en adresse absolue, l'un et l'autre derrière un proxy amont). Un nom que la politique refuse
   * quelles que soient ses adresses (`refusalBeforeResolution`) est refusé sans requête DNS. Le
   * mandataire de sortie la pose : il résout pour tous les ordinateurs, et leur seul chemin vers le DNS
   * passe par lui. Sans elle, le filtre d'un poste résout comme avant : hors de la composition, son
   * terminal joint le DNS sans lui.
   */
  judgeNamesBeforeResolving?: boolean;
  /** Escouade (#1020) : l'échéance d'inactivité d'un tunnel, `TUNNEL_IDLE_TIMEOUT_MS` sinon. */
  tunnelIdleMs?: number;
  /** Escouade (#1020) : celle d'un tunnel dont un bout a fini, `TUNNEL_CLOSING_TIMEOUT_MS` sinon. */
  tunnelClosingMs?: number;
  /** Escouade (#1020) : l'attente d'un proxy amont, `UPSTREAM_ANSWER_TIMEOUT_MS` sinon. */
  upstreamAnswerMs?: number;
};

/*
 * NOT THIS PROCESS'S ENVIRONMENT. Bun's `http.request` follows HTTP_PROXY and ignores every option
 * that should stop it (measured: `agent: false`, a fresh Agent and `createConnection` all still went
 * to the proxy). With the filter's own address in this process's HTTP_PROXY, every plain-HTTP request
 * the filter forwarded came straight back into the filter, without end, and a page waiting behind
 * one never loaded. So the shell gets the address from here, and nothing else in this process does.
 */
let shellProxy: string | null = null;

/** The proxy variables a shell command runs with while the filter is up: the filter, and no other. */
export function egressShellEnvironment(): Record<string, string> {
  if (!shellProxy) return {};
  return {
    HTTP_PROXY: shellProxy,
    HTTPS_PROXY: shellProxy,
    http_proxy: shellProxy,
    https_proxy: shellProxy,
    // The computer's own loopback services are not the network.
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
  };
}

/**
 * Start the filter on 127.0.0.1.
 *
 * Idempotent: a second call answers the running filter. Chains to the Bot's configured upstream
 * (`EGRESS_PROXY_<BOT>` / `EGRESS_PROXY_DEFAULT`), so the per-Bot egress identity is kept.
 */
export async function startEgressFilter(
  options: EgressFilterOptions = {},
): Promise<{
  /** The shell's listener. */
  port: number;
  /** The browsers' listener, which `egressFor` points a browser at. */
  browserPort: number;
  url: string;
  stop: () => Promise<void>;
}> {
  const env = options.env ?? process.env;
  policyRequired = !(
    env.EGRESS_POLICY_REQUIRED === "0" || env.EGRESS_POLICY_REQUIRED === "false"
  );
  // Escouade (#550) : derrière le mandataire de sortie, les noms se résolvent par lui.
  const sortie = sortieFrom(env);
  sortieResolver = sortie ? resolverThroughSortie(sortie) : null;
  if (filter) {
    return {
      port: filter.port,
      browserPort: filter.browserPort,
      url: `http://127.0.0.1:${filter.port}`,
      stop: stopEgressFilter,
    };
  }
  const secret = randomBytes(24).toString("base64url");

  /** La décision de la politique, puis la garde des adresses (`checkAddresses`), s'il y en a une. */
  const judge = async (
    botId: string | undefined,
    host: string,
    port: number,
    direct: boolean,
  ): Promise<EgressDecision & { addresses?: string[] }> => {
    const decision = await decide(
      botId,
      host,
      port,
      direct,
      options.judgeNamesBeforeResolving === true,
    );
    if (!decision.allowed || !options.checkAddresses) return decision;
    if (!decision.addresses) {
      /*
       * Un nom que ce filtre va joindre lui-même, sans adresse vérifiée (une résolution vide) : il s'y
       * connecterait par le nom, après une seconde résolution que la garde ne verrait pas. Refusé.
       * Derrière un proxy amont, c'est lui qui résout : rien à garder ici.
       */
      const named = isIP(normalizeHost(host)) === 0;
      return direct && named
        ? { allowed: false, reason: REFUSALS.unresolved.anyone(host) }
        : decision;
    }
    const reason = options.checkAddresses({
      host: normalizeHost(host),
      port,
      addresses: decision.addresses,
    });
    return reason ? { allowed: false, reason } : decision;
  };

  /*
   * TWO LISTENERS, ONE FOR BROWSERS. A browser's connection carries its owner only if the proxy asks
   * for it, and this filter used to ask nobody, so every browser's connections arrived anonymous and
   * were judged by every policy on the computer, strictest first: on a computer shared by Bots, or by
   * a Bot and a person's browser, a Bot allowed to reach an internal service was refused because
   * another browser on the computer was not. The browsers' listener therefore asks every connection
   * for its credentials, and each browser's connections are judged by its own policy alone. The
   * shell's commands keep a listener of their own that asks for nothing, judged as before: their
   * proxy variable has no credentials in it, and must not, since any command could read them.
   *
   * Escouade (#1000) : une erreur levée en lisant ou en jugeant une requête est rattrapée ici. Rejetée
   * sans que rien l'attende, elle arrêtait le processus : le poste avec son ordinateur, ou `sortie` avec
   * la sortie de tous les ordinateurs, autant de fois qu'un terminal le voulait. La requête reçoit un
   * 400, et le filtre reste debout.
   */
  const listener = (asks: boolean) => {
    const server = createServer((request, response) => {
      handlePlain(request, response, asks).catch(() =>
        answerOrClose(response, 400, UNREADABLE),
      );
    });
    server.on(
      "connect",
      (request: IncomingMessage, client: Socket, head: Buffer) => {
        client.on("error", () => undefined);
        handleConnect(request, client, head, asks).catch(() =>
          refuseUnreadable(client, UNREADABLE),
        );
      },
    );
    return server;
  };

  const handlePlain = async (
    request: IncomingMessage,
    response: import("node:http").ServerResponse,
    asks: boolean,
  ) => {
    // A plain-HTTP request through a proxy names the absolute URL.
    let target: URL;
    try {
      target = new URL(request.url ?? "");
    } catch {
      // Escouade (#550) : sauf une route du mandataire de sortie, sur le port sans identifiants.
      if (
        !asks &&
        options.ownRoutes &&
        (await options.ownRoutes(request, response))
      )
        return;
      response.writeHead(400).end("A proxy request names an absolute URL.");
      return;
    }
    const botId = botFromProxyAuthorization(
      request.headers["proxy-authorization"] as string | undefined,
      secret,
    );
    if (asks && !botId) {
      response
        .writeHead(407, {
          "proxy-authenticate": proxyRealm(),
          "content-type": "text/plain",
          connection: "close",
        })
        .end();
      return;
    }
    const port = Number(
      target.port || (target.protocol === "https:" ? 443 : 80),
    );
    // Escouade (#1000) : un hôte qui ne s'écrit ni comme une adresse ni comme un nom (`a..site.fr`, une
    // étiquette de 64 octets), ou le port 0 : ni jugé, ni résolu, ni joint.
    if (
      (isIP(unbracketed(target.hostname)) === 0 &&
        !isHostName(target.hostname)) ||
      port < 1
    ) {
      answerOrClose(response, 400, UNREADABLE_TARGET);
      return;
    }
    const upstream = upstreamFor(botId ?? "", env);
    const decision = await judge(botId, target.hostname, port, !upstream);
    if (!decision.allowed) {
      options.onRefusal?.({
        host: target.hostname,
        port,
        reason: decision.reason,
      });
      response
        .writeHead(403, {
          "content-type": "text/plain",
          "x-openbot-egress": "refused",
        })
        .end(decision.reason);
      return;
    }
    // Escouade (#1020) : parti pendant que sa cible était jugée, comme pour un CONNECT.
    if (response.destroyed || request.destroyed) return;
    forwardPlain(request, response, target, upstream, decision.addresses);
  };

  const handleConnect = async (
    request: IncomingMessage,
    client: Socket,
    head: Buffer,
    asks: boolean,
  ) => {
    const target = connectTarget(request.url ?? "");
    const botId = botFromProxyAuthorization(
      request.headers["proxy-authorization"] as string | undefined,
      secret,
    );
    if (asks && !botId) {
      client.end(PROXY_CHALLENGE);
      return;
    }
    if (!target) {
      refuseUnreadable(client, UNREADABLE_TARGET);
      return;
    }
    const { host, port } = target;
    // The browser asking only so that it holds its credentials: answered here, and nothing is reached.
    if (asks && normalizeHost(host) === FILTER_CREDENTIALS_HOST) {
      refuse(client, "Nothing is here: the browser now holds its credentials.");
      return;
    }
    const upstream = upstreamFor(botId ?? "", env);
    const decision = await judge(botId, host, port, !upstream);
    if (!decision.allowed) {
      options.onRefusal?.({ host, port, reason: decision.reason });
      refuse(client, decision.reason);
      return;
    }
    // Escouade (#1020) : parti pendant que sa cible était jugée. Rien à joindre pour lui.
    if (client.destroyed) return;
    let opened = false;
    const held = holdTunnel(
      client,
      options.tunnelIdleMs ?? TUNNEL_IDLE_TIMEOUT_MS,
      options.tunnelClosingMs ?? TUNNEL_CLOSING_TIMEOUT_MS,
    );
    held.dialing(
      tunnel(
        {
          host,
          port,
          ...(upstream ? {} : { addresses: decision.addresses }),
        },
        upstream,
        (remote) => {
          opened = true;
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) remote.write(head);
          held.join(remote);
        },
        () => {
          // Escouade (#1020) : le site a rompu un tunnel ouvert. Plus de réponse HTTP à écrire : elle
          // tomberait au milieu des octets du site. `holdTunnel` ferme les deux bouts.
          if (opened) return;
          client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        },
        options.upstreamAnswerMs,
      ),
    );
  };

  const listen = async (
    server: Server,
    port: number,
    host = "127.0.0.1",
  ): Promise<number> => {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  };
  const shell = listener(false);
  const browsers = listener(true);
  const port = await listen(shell, options.port ?? 0, options.listenHost);
  const browserPort = await listen(browsers, 0).catch(async (error) => {
    await new Promise<void>((resolve) => shell.close(() => resolve()));
    throw error;
  });
  filter = { port, browserPort, secret, servers: [shell, browsers] };

  const url = `http://127.0.0.1:${port}`;
  if (options.forShell) shellProxy = url;
  return { port, browserPort, url, stop: stopEgressFilter };
}

export async function stopEgressFilter(): Promise<void> {
  const running = filter;
  filter = null;
  shellProxy = null;
  sortieResolver = null;
  policies.clear();
  if (running) {
    await Promise.all(
      running.servers.map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    );
  }
}

/** `URL.hostname` keeps an IPv6 address's brackets, and a socket given them looks the name up. */
function unbracketed(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "");
}

/**
 * Escouade (#1000) : la cible d'un CONNECT, `hôte:port`, ou null quand elle ne se lit pas. L'hôte est
 * un nom (`isHostName`), une adresse IPv4, ou une adresse IPv6 entre crochets, et rien d'autre entre
 * crochets ; le port s'écrit en chiffres décimaux, de 1 à 65535 (`Number` lisait `0x1bb`, `+443` ou
 * `1e2`), 443 quand il manque. Une cible illisible n'est ni jugée, ni résolue, ni jointe, ni écrite au
 * journal.
 */
function connectTarget(raw: string): { host: string; port: number } | null {
  const read = /^(?:\[([^\]]*)\]|([^:[\]]*))(?::(\d{1,5}))?$/.exec(raw);
  if (!read) return null;
  const [, bracketed, plain = "", portText = "443"] = read;
  const port = Number(portText);
  if (port < 1 || port > 65535) return null;
  const host = bracketed ?? plain;
  if (
    bracketed !== undefined
      ? isIP(host) !== 6
      : isIP(host) !== 4 && !isHostName(host)
  )
    return null;
  return { host, port };
}

function forwardPlain(
  request: IncomingMessage,
  response: import("node:http").ServerResponse,
  target: URL,
  upstream: Egress | null,
  addresses?: readonly string[],
) {
  /*
   * Escouade (#1000) : un garde-fou. Une erreur émise par la réponse au client, que rien d'autre
   * n'écoute, arrêterait le processus : `sortie` avec la sortie de tous les ordinateurs, ou le poste.
   * Aucune voie connue n'en émet plus (plus bas, une réponse commencée est coupée, pas finie).
   */
  response.on("error", () => undefined);
  const headers = { ...request.headers };
  delete headers["proxy-authorization"];
  delete headers["proxy-connection"];
  const via = upstream ? upstreamAddress(upstream) : null;
  const auth = upstream
    ? basic(upstream.username, upstream.password)
    : undefined;
  const outbound = httpRequest(
    {
      // Reached through the checked addresses only (see `pinnedTo`): a second lookup could answer
      // something else. The Host header still names the site.
      host: via ? via.host : unbracketed(target.hostname),
      port: via ? via.port : Number(target.port || 80),
      ...(via ? {} : (pinnedTo(addresses) as object)),
      // Escouade (#1020) : une connexion par requête, jamais gardée pour la suivante. La réserve de Bun
      // n'a pas d'échéance.
      agent: false,
      method: request.method,
      path: via ? target.toString() : `${target.pathname}${target.search}`,
      headers: { ...headers, ...(auth ? { "proxy-authorization": auth } : {}) },
    },
    (answer) => {
      try {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        // Escouade (#1020) : envoyés tout de suite. Coupée avant son premier octet de corps, la réponse
        // partait sinon en « 200 OK » vide, que le client prenait pour entière, quel que soit le statut.
        response.flushHeaders();
      } catch {
        /*
         * Escouade (#1000) : une réponse que l'analyseur lit et que `writeHead` refuse de réécrire, un
         * statut `000` par exemple. Levée dans ce rappel, l'erreur n'avait personne pour la rattraper
         * et arrêtait le processus : un site admis pouvait faire tomber `sortie`, ou le poste en direct.
         */
        answer.destroy();
        answerOrClose(response, 502, "The site's answer could not be read.");
        return;
      }
      /*
       * Escouade (#1020) : un site qui ferme au milieu d'un corps annoncé. `pipe` ne voit pas de fin, et
       * le client attendait la suite sans terme. Sa réponse est coupée, comme celle du site.
       */
      answer.on("error", () => response.destroy());
      answer.once("aborted", () => response.destroy());
      answer.pipe(response);
    },
  );
  // Escouade (#1020) : la réponse au client est finie, ou il est parti : la connexion au site se ferme
  // avec elle, dans tous les cas. Un site qui ne ferme jamais ne garde rien.
  response.once("close", () => outbound.destroy());
  /*
   * Escouade (#1000) : le site, ou le proxy amont, qui se trompe au milieu de sa réponse. Un trailer
   * mal formé (`0\r\nx t: 1\r\n\r\n`, ou `x-t: \x01`) fait lever le client HTTP avant qu'il rende le
   * corps déjà lu. La réponse était finie ici, puis `pipe` y écrivait ce corps après sa fin : l'erreur
   * que la réponse émettait alors, que personne n'écoutait, arrêtait le processus, `sortie` ou le
   * poste. Une réponse commencée est donc coupée, pas finie : rien ne s'y écrit plus, et le client ne
   * prend pas une réponse tronquée pour une réponse entière.
   */
  outbound.on("error", () => {
    if (!response.headersSent) response.writeHead(502).end();
    else response.destroy();
  });
  request.pipe(outbound);
}

/**
 * `PUT /egress-policy` on the computer: the API server pushing a Bot's policy.
 *
 * Mounted by index.ts after its token check. The body is `{ policy: EgressPolicy | null }`; null
 * removes the Bot's policy, which returns it to "nothing pushed".
 */
export async function handleEgressPolicyRequest(
  botId: string,
  request: Request,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    policy?: unknown;
  } | null;
  if (!body || !("policy" in body)) {
    return Response.json({ error: "Expected { policy }." }, { status: 400 });
  }
  if (body.policy === null) {
    setEgressPolicy(botId, null);
    return Response.json({ botId, policy: null, filtering: filter !== null });
  }
  const parsed = parseEgressPolicy(body.policy);
  if (!parsed.ok)
    return Response.json({ error: parsed.error }, { status: 400 });
  setEgressPolicy(botId, parsed.policy);
  return Response.json({
    botId,
    policy: parsed.policy,
    filtering: filter !== null,
  });
}
