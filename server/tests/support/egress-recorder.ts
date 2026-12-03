// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Préchargement (`bun --preload`) qui note et REFUSE toute connexion sortante d'un processus de
 * test vers autre chose que la boucle locale.
 *
 * Chargé avant `src/index.ts`, il remplace les points d'entrée réseau du processus avant qu'aucun
 * module ne les lise. Mesuré sous Bun 1.4.3 (03/12/2026), chaque voie passe par au moins l'un
 * d'eux, avec le nom de l'hôte :
 * - `fetch` global : client REST de CopilotKit, fournisseurs de modèles, la plupart des SDK ;
 * - `WebSocket` global : canaux Phoenix (runner et passerelle de CopilotKit) ;
 * - `node:dns` (`lookup` et `promises.lookup`) : tout `node:net`, `node:http(s)` et `node:tls`
 *   vers un nom d'hôte, y compris par import nommé (`import { connect } from "node:net"`) ;
 * - `net.Socket.prototype.connect` et `tls.connect` : les connexions vers une adresse IP ;
 * - `Bun.connect` : les sockets TCP de Bun.
 *
 * Une destination refusée échoue comme un réseau coupé : le serveur voit une erreur, rien ne sort.
 * Chaque tentative, refusée ou non, est ajoutée sur-le-champ au fichier `ESCOUADE_EGRESS_LOG`, une
 * ligne JSON `{ api, host }` par tentative : le relevé reste complet même si le processus est tué.
 */

import dns from "node:dns";
import { appendFileSync } from "node:fs";
import net from "node:net";
import tls from "node:tls";

const log = process.env.ESCOUADE_EGRESS_LOG;
const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/** Vrai pour la boucle locale et les sockets Unix (chemin de fichier). */
export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host) || host.startsWith("127.") || host.startsWith("/");
}

class EgressRefused extends Error {
  readonly code = "ECONNREFUSED";
  constructor(api: string, host: string) {
    super(`Sortie réseau refusée par le test (${api} vers ${host}).`);
    this.name = "EgressRefused";
  }
}

/** Note la tentative ; vrai si elle doit être refusée. */
function attempt(api: string, host: unknown): boolean {
  const name = String(host ?? "");
  if (log) appendFileSync(log, `${JSON.stringify({ api, host: name })}\n`);
  return name !== "" && !isLoopback(name);
}

function hostOf(url: unknown): string {
  try {
    const raw =
      url instanceof Request
        ? url.url
        : url instanceof URL
          ? url.href
          : String(url);
    return new URL(raw).hostname;
  } catch {
    return "";
  }
}

/** Les arguments de `connect`, sous toutes leurs formes (options, port et hôte, tableau normalisé). */
function connectHost(args: unknown[]): unknown {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === "object") {
    const options = first as { host?: unknown; path?: unknown };
    return options.host ?? options.path ?? "localhost";
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return first;
  return typeof args[1] === "string" ? args[1] : "localhost";
}

const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const host = hostOf(input);
    if (attempt("fetch", host)) {
      return Promise.reject(new EgressRefused("fetch", host));
    }
    return originalFetch(input, init);
  },
  originalFetch,
);

const OriginalWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends OriginalWebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    const host = hostOf(url);
    if (attempt("WebSocket", host)) throw new EgressRefused("WebSocket", host);
    super(url, protocols);
  }
} as typeof WebSocket;

const originalLookup = dns.lookup;
(dns as { lookup: unknown }).lookup = function lookup(
  this: unknown,
  ...args: unknown[]
) {
  const host = args[0];
  if (attempt("dns.lookup", host)) {
    const callback = args.at(-1);
    const error = new EgressRefused("dns.lookup", String(host));
    if (typeof callback === "function") {
      queueMicrotask(() => callback(error));
      return {};
    }
    throw error;
  }
  return (originalLookup as (...a: unknown[]) => unknown).apply(this, args);
};

const originalPromisesLookup = dns.promises.lookup;
(dns.promises as { lookup: unknown }).lookup = function lookup(
  this: unknown,
  ...args: unknown[]
) {
  const host = args[0];
  if (attempt("dns.promises.lookup", host)) {
    return Promise.reject(
      new EgressRefused("dns.promises.lookup", String(host)),
    );
  }
  return (originalPromisesLookup as (...a: unknown[]) => unknown).apply(
    this,
    args,
  );
};

const originalSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(
  this: net.Socket,
  ...args: unknown[]
) {
  const host = connectHost(args);
  if (attempt("net.Socket.connect", host)) {
    const error = new EgressRefused("net.Socket.connect", String(host));
    queueMicrotask(() => this.destroy(error));
    return this;
  }
  return (originalSocketConnect as (...a: unknown[]) => net.Socket).apply(
    this,
    args,
  );
} as typeof net.Socket.prototype.connect;

const originalTlsConnect = tls.connect;
(tls as { connect: unknown }).connect = function connect(
  this: unknown,
  ...args: unknown[]
) {
  const host = connectHost(args);
  if (attempt("tls.connect", host)) {
    throw new EgressRefused("tls.connect", String(host));
  }
  return (originalTlsConnect as (...a: unknown[]) => unknown).apply(this, args);
};

const originalBunConnect = Bun.connect;
(Bun as { connect: unknown }).connect = (
  options: Parameters<typeof Bun.connect>[0],
) => {
  const { unix, hostname } = options as { unix?: string; hostname?: string };
  const host = unix ?? hostname;
  if (attempt("Bun.connect", host)) {
    return Promise.reject(new EgressRefused("Bun.connect", String(host)));
  }
  return originalBunConnect(options);
};
