// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Préchargement (`bun --preload`) du serveur lancé par un test de sortie réseau : il note chaque
 * tentative de connexion et REFUSE toute destination hors de la boucle locale (`boucle-locale.ts`).
 * Il travaille avec le proxy de `proxy-refusant.ts`, qui tourne dans le processus du test.
 *
 * Ce qu'il promet : attraper une sortie accidentelle, du serveur ou de ses dépendances, par les API
 * ordinaires de Bun et de Node. Il ne résiste pas à du code écrit pour le contourner ; les voies
 * connues qui lui échappent sont nommées dans « Non couvert ».
 *
 * Chargé avant `src/index.ts`, il remplace les points d'entrée réseau avant qu'aucun module ne les
 * lise. Une destination refusée, ou qui ne se lit pas, reçoit `EgressRefused` :
 * - par le rappel ou l'événement `error`, comme une vraie erreur réseau : `node:net`,
 *   `node:http(s)`, `node:tls`, `node:http2`, `dgram`, `dns.lookup` ;
 * - par une promesse rejetée : `fetch` (global et `undici`), `Bun.connect`, `dns.promises.lookup`,
 *   `Bun.udpSocket` connecté ;
 * - levée sur-le-champ : `WebSocket`, `ws`, l'envoi par `Bun.udpSocket`, `fetch.preconnect`,
 *   `ShadowRealm`. Une vraie erreur réseau arriverait par un événement sur un `WebSocket`, et un
 *   serveur qui ne rattrape pas la levée tombe : le test échoue alors aussi, et nomme d'abord la
 *   destination, au démarrage comme pendant la conversation.
 * `egress-sonde.ts` dit la forme attendue pour chaque voie, et `egress-recorder.test.ts` la vérifie.
 *
 * Chaque tentative, refusée ou non, est ajoutée sur-le-champ au fichier `ESCOUADE_EGRESS_LOG`, une
 * ligne JSON par tentative : le relevé reste complet même si le processus est tué.
 *
 * Voies couvertes, mesurées sous Bun 1.4.3 et macOS le 04/12/2026 par un appel planté pour chacune
 * vers une adresse non locale de la machine, où un écouteur notait ce qui lui arrivait.
 * `egress-recorder.test.ts` replante un appel par garde à chaque passage, sous Linux en CI, et
 * vérifie sa trace et, pour une voie refusée, la forme du refus :
 * - remplacées ici, notées `{ api, host }` et refusées, y compris par un import nommé
 *   (`import { WebSocket } from "node:http"`, voir le chargement des modules plus bas) :
 *   - le `fetch` global et celui d'`undici`, avec le `proxy` qu'on leur passe (propre à Bun), et
 *     `fetch.preconnect` ;
 *   - le `WebSocket` global, celui de `node:http` et celui d'`undici`, avec leur `proxy` ;
 *     l'adresse est convertie une fois par `String()`, vérifiée, puis passée telle quelle ;
 *   - le `WebSocket` du module `ws`, en partie seulement. Bun refuse qu'on remplace ce module
 *     intégré, et sa classe crée le `WebSocket` natif sans passer par le global. Elle règle aussitôt
 *     son `binaryType` : c'est là que la connexion est notée, fermée et refusée, donc le test
 *     échoue. Mais elle est déjà partie : vers une adresse IP, l'écouteur a vu la connexion TCP
 *     s'ouvrir puis se fermer, sans recevoir de requête ; vers un nom, le résolveur natif de Bun
 *     (pas `node:dns`) a pu résoudre le nom et ouvrir la connexion avant la fermeture ;
 *   - `net.Socket.prototype.connect`, où passent `node:net`, `node:http(s)`, `node:tls` et
 *     `node:http2`, vers une adresse comme vers un nom : un nom y est refusé avant d'être résolu.
 *     `tls.connect` est noté en plus, et refusé par cette garde ;
 *   - `node:dns` (`lookup`, `promises.lookup`) : les résolutions demandées directement ;
 *   - `Bun.connect` ;
 *   - UDP : `dgram` (`send`, `connect`) et `Bun.udpSocket` (`send`, `sendMany`, `connect`) ;
 * - passées par le proxy du test : `Bun.fetch`, et les sous-processus qui lisent les variables de
 *   proxy, comme `curl`. `Bun.fetch` garde les variables lues au démarrage du processus : les
 *   changer ensuite (`NO_PROXY` à `*` ou complété, `HTTP_PROXY` effacé, par `process.env` comme
 *   par `Bun.env`) ne le détourne pas du proxy. Un sous-processus, lui, reçoit l'environnement du
 *   moment. Ces variables sont donc surveillées : un changement est noté, comme une destination
 *   illisible, et le test échoue. Un changement défait entre deux relevés (20 ms) n'est pas noté ;
 *   rien n'en profite aujourd'hui, puisque `Bun.fetch` ne le suit pas et que tout sous-processus
 *   est noté ;
 * - notés `{ api, command }` : les `Worker` (global et `node:worker_threads`), où ce préchargement est
 *   ajouté à l'option `preload` pour qu'il y note et refuse comme ici, même avec un `env` à eux ;
 *   les `ShadowRealm`, qui ont leurs propres `fetch`, `WebSocket` et `Bun`, non gardés : leur
 *   création est aussi refusée (levée), rien ne s'y exécute ; les sous-processus (`Bun.spawn`,
 *   `Bun.spawnSync`, `Bun.$`, `node:child_process`), où il ne tourne pas. Le test exige qu'il n'y
 *   ait rien de tout cela.
 *
 * Non couvert :
 * - la connexion d'un `WebSocket` du module `ws` : notée, donc le test échoue, mais elle part avant
 *   d'être fermée (voir plus haut) ;
 * - un sous-processus qui se connecte sans lire les variables de proxy : il est noté, donc le test
 *   échoue, mais sa connexion part ;
 * - un `Bun.fetch` qui reçoit son propre `proxy`, et `Bun.fetch.preconnect` : `Bun.fetch` et son
 *   `preconnect` ne sont pas remplaçables ;
 * - un `lookup` personnalisé (option de `node:net`, `node:http(s)`, `dgram.createSocket`) : la garde
 *   juge le nom donné (`localhost` passe), et ce `lookup` peut rendre une autre adresse (mesuré par
 *   la 3e revue de #33) ;
 * - `Bun.WebView` : sa navigation passe par la pile réseau du système (mesuré par la 3e revue de
 *   #33, sur macOS) ;
 * - les clients natifs de Bun : `Bun.SQL` (la base du test y passe), `Bun.S3Client`, `Bun.redis` ;
 * - une résolution DNS seule (`dns.resolve*`, `Bun.dns`) : elle n'ouvre aucune connexion, mais la
 *   question part vers le résolveur ;
 * - le code natif (`bun:ffi`, modules `.node`).
 * Ces voies sont suivies dans l'issue #51.
 */

import { appendFileSync } from "node:fs";
import net from "node:net";
import { isLoopback } from "./boucle-locale";

/*
 * Les modules dont un export est remplacé plus bas sont chargés par `require`, jamais par `import`.
 * Un `import` les fige : Bun construit les exports nommés d'un module intégré au premier `import`,
 * et un `import { WebSocket } from "node:http"` du serveur recevrait alors l'original.
 * `syncBuiltinESMExports()` n'y change rien sous Bun 1.4.3 (mesuré). Chargés par `require`, leurs
 * exports nommés ne sont construits qu'au premier `import` du serveur, après les remplacements.
 * `node:net` peut être importé : il n'est gardé que par son prototype (`Socket.prototype.connect`).
 */
const childProcess =
  require("node:child_process") as typeof import("node:child_process");
const dgram = require("node:dgram") as typeof import("node:dgram");
const dns = require("node:dns") as typeof import("node:dns");
const http = require("node:http") as typeof import("node:http");
const tls = require("node:tls") as typeof import("node:tls");
const workerThreads =
  require("node:worker_threads") as typeof import("node:worker_threads");

const log = process.env.ESCOUADE_EGRESS_LOG;

/** Les variables de proxy lues par `Bun.fetch`, `undici` et `curl`. */
const WATCHED = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap(
  (name) => [name, name.toLowerCase()],
);
/** Leurs valeurs au départ, transmises aux `Worker` qui reçoivent un `env` à eux. */
const watchedAtStart: Record<string, string> = Object.fromEntries(
  WATCHED.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  }),
);
const watchedNow: Record<string, string | undefined> = Object.fromEntries(
  WATCHED.map((name) => [name, process.env[name]]),
);

class EgressRefused extends Error {
  readonly code = "ECONNREFUSED";
  constructor(api: string, host: string) {
    super(`Sortie réseau refusée par le test (${api} vers « ${host} »).`);
    this.name = "EgressRefused";
  }
}

function note(entry: { api: string; host?: string; command?: string }): void {
  if (log) appendFileSync(log, `${JSON.stringify(entry)}\n`);
}

/** Note la tentative ; vrai si elle doit être refusée : hors de la boucle locale, ou illisible. */
function attempt(api: string, host: unknown): boolean {
  const name = typeof host === "string" ? host : "";
  note({ api, host: name });
  return !isLoopback(name);
}

/**
 * L'hôte d'une adresse donnée à `fetch`, à `WebSocket` ou à leur option `proxy` ; vide s'il ne se
 * lit pas. Une `Request` est lue par son `url`, un objet `{ url }` (forme d'option de Bun) aussi,
 * et tout le reste par `String()`, comme le fait le constructeur natif : une sous-classe d'`URL`
 * dont le `href` ment est ainsi lue à sa vraie adresse.
 */
function hostOf(target: unknown): string {
  try {
    const raw =
      target instanceof Request
        ? target.url
        : target && typeof target === "object" && !(target instanceof URL)
          ? ((target as { url?: unknown }).url ?? String(target))
          : String(target);
    return typeof raw === "string" ? new URL(raw).hostname : "";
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

/** Remplace une propriété et vérifie qu'elle l'est : un remplacement manqué arrête le serveur. */
function replace(owner: object, key: string, value: unknown): void {
  (owner as Record<string, unknown>)[key] = value;
  if ((owner as Record<string, unknown>)[key] !== value) {
    throw new Error(`egress-recorder : ${key} n'a pas pu être remplacé.`);
  }
}

type Callable = (...args: unknown[]) => unknown;

// --- fetch ---------------------------------------------------------------------------------------

/**
 * Un `fetch` gardé : la cible, et le `proxy` qu'on lui donne (propre à Bun), doivent être dans la
 * boucle locale. Une cible qui n'est ni une `Request` ni une chaîne est convertie une fois, et
 * c'est cette chaîne, vérifiée, qui part. `preconnect` est gardé de même.
 */
function guardFetch(api: string, original: typeof fetch): typeof fetch {
  const guarded = (
    input: unknown,
    init?: RequestInit & { proxy?: unknown },
  ) => {
    const target = input instanceof Request ? input : String(input);
    const host = hostOf(target);
    if (attempt(api, host)) {
      return Promise.reject(new EgressRefused(api, host));
    }
    if (init?.proxy !== undefined) {
      const proxyHost = hostOf(init.proxy);
      if (attempt(`${api}.proxy`, proxyHost)) {
        return Promise.reject(new EgressRefused(`${api}.proxy`, proxyHost));
      }
    }
    return original(target, init);
  };
  const preconnect = (url: unknown, ...rest: unknown[]) => {
    const target = String(url);
    const host = hostOf(target);
    if (attempt(`${api}.preconnect`, host)) {
      throw new EgressRefused(`${api}.preconnect`, host);
    }
    return (original as unknown as { preconnect: Callable }).preconnect(
      target,
      ...rest,
    );
  };
  return Object.assign(guarded, { preconnect }) as unknown as typeof fetch;
}

replace(globalThis, "fetch", guardFetch("fetch", globalThis.fetch));
const undici = require("undici") as { fetch: typeof fetch };
replace(undici, "fetch", guardFetch("undici.fetch", undici.fetch));

// --- WebSocket -----------------------------------------------------------------------------------

const OriginalWebSocket = globalThis.WebSocket;
/** Les WebSocket dont l'hôte a déjà été vérifié par `GuardedWebSocket`. */
const checked = new WeakSet<object>();

/**
 * L'adresse est convertie une fois en chaîne, vérifiée, puis passée telle quelle au constructeur
 * natif. Bun accepte en deuxième argument, à la place des sous-protocoles, des options dont un
 * `proxy` : il doit être dans la boucle locale lui aussi.
 */
class GuardedWebSocket extends OriginalWebSocket {
  constructor(url: string | URL, protocols?: unknown) {
    const target = String(url);
    const host = hostOf(target);
    if (attempt("WebSocket", host)) throw new EgressRefused("WebSocket", host);
    const proxy =
      protocols && typeof protocols === "object" && !Array.isArray(protocols)
        ? (protocols as { proxy?: unknown }).proxy
        : undefined;
    if (proxy !== undefined) {
      const proxyHost = hostOf(proxy);
      if (attempt("WebSocket.proxy", proxyHost)) {
        throw new EgressRefused("WebSocket.proxy", proxyHost);
      }
    }
    super(target, protocols as string | string[] | undefined);
    checked.add(this);
  }
}
replace(globalThis, "WebSocket", GuardedWebSocket);
replace(http, "WebSocket", GuardedWebSocket);
replace(require("undici"), "WebSocket", GuardedWebSocket);

// La classe du module `ws` crée le WebSocket natif elle-même, puis règle son `binaryType`.
const binaryType = Object.getOwnPropertyDescriptor(
  OriginalWebSocket.prototype,
  "binaryType",
);
if (!binaryType?.set || !binaryType.configurable) {
  throw new Error(
    "egress-recorder : WebSocket.binaryType n'est pas remplaçable.",
  );
}
Object.defineProperty(OriginalWebSocket.prototype, "binaryType", {
  ...binaryType,
  set(this: WebSocket, value: BinaryType) {
    if (!checked.has(this)) {
      checked.add(this);
      const host = hostOf(this.url);
      if (attempt("ws", host)) {
        this.close();
        throw new EgressRefused("ws", host);
      }
    }
    binaryType.set?.call(this, value);
  },
});

// --- DNS, TCP, TLS -------------------------------------------------------------------------------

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
  // Noté seulement : `tls.connect` passe par `net.Socket.prototype.connect`, qui refuse dessous, par
  // l'événement `error`, comme une vraie erreur réseau. Lever ici ferait tomber un serveur qui
  // attend cet événement (mesuré par la 3e revue avec `https.get`).
  attempt("tls.connect", connectHost(args));
  return (originalTlsConnect as (...a: unknown[]) => unknown).apply(this, args);
};

const originalBunConnect = Bun.connect;
replace(Bun, "connect", (options: Parameters<typeof Bun.connect>[0]) => {
  const { unix, hostname } = options as { unix?: string; hostname?: string };
  const host = unix ?? hostname;
  if (attempt("Bun.connect", host)) {
    return Promise.reject(new EgressRefused("Bun.connect", String(host)));
  }
  return originalBunConnect(options);
});

// --- UDP -----------------------------------------------------------------------------------------

/** Note un envoi UDP ; rend le refus, ou `null`. Sans adresse, Node vise `localhost`. */
function refusedUdp(api: string, address: unknown): EgressRefused | null {
  const host =
    address === undefined || typeof address === "function"
      ? "localhost"
      : address;
  return attempt(api, host) ? new EgressRefused(api, String(host)) : null;
}

/** Note un envoi UDP de `Bun.udpSocket` ; lève le refus, comme ses erreurs. */
function guardUdp(api: string, address: unknown): void {
  const error = refusedUdp(api, address);
  if (error) throw error;
}

/**
 * Le refus d'un `dgram` arrive comme une vraie erreur réseau : au rappel s'il y en a un, sinon par
 * l'événement `error` de la socket.
 */
function refuseDgram(
  socket: import("node:dgram").Socket,
  error: EgressRefused,
  callback: unknown,
): void {
  queueMicrotask(() =>
    typeof callback === "function"
      ? callback(error)
      : socket.emit("error", error),
  );
}

const originalDgramSend = dgram.Socket.prototype.send as Callable;
replace(
  dgram.Socket.prototype,
  "send",
  function send(this: import("node:dgram").Socket, ...args: unknown[]) {
    // send(msg, port?, address?, cb?) ou send(msg, offset, length, port?, address?, cb?)
    const address =
      typeof args[2] === "number" && typeof args[3] === "number"
        ? args[4]
        : args[2];
    const error = refusedUdp("dgram.send", address);
    if (error) return refuseDgram(this, error, args.at(-1));
    return originalDgramSend.apply(this, args);
  },
);

const originalDgramConnect = dgram.Socket.prototype.connect as Callable;
replace(
  dgram.Socket.prototype,
  "connect",
  function connect(this: import("node:dgram").Socket, ...args: unknown[]) {
    // Le rappel de `connect` écoute la connexion, pas l'erreur : le refus passe par `error`.
    const error = refusedUdp("dgram.connect", args[1]);
    if (error) return refuseDgram(this, error, undefined);
    return originalDgramConnect.apply(this, args);
  },
);

const originalUdpSocket = Bun.udpSocket as unknown as Callable;
replace(
  Bun,
  "udpSocket",
  async (options: { connect?: { hostname?: unknown } }) => {
    if (options?.connect)
      guardUdp("Bun.udpSocket", options.connect.hostname ?? "");
    const socket = (await originalUdpSocket(options)) as {
      send: Callable;
      sendMany: Callable;
    };
    const send = socket.send.bind(socket);
    socket.send = (...args: unknown[]) => {
      if (!options?.connect) guardUdp("Bun.udpSocket.send", args[2] ?? "");
      return send(...args);
    };
    const sendMany = socket.sendMany.bind(socket);
    socket.sendMany = (packets: unknown) => {
      if (!options?.connect && Array.isArray(packets)) {
        for (let i = 2; i < packets.length; i += 3)
          guardUdp("Bun.udpSocket.sendMany", packets[i]);
      }
      return sendMany(packets);
    };
    return socket;
  },
);

// --- Sous-processus et Worker : notés -------------------------------------------------------------

/** Le premier mot d'une commande, sous les formes que prennent les fonctions qui lancent un processus. */
function commandOf(first: unknown): string {
  const argv = Array.isArray(first)
    ? first
    : (first as { cmd?: unknown } | null)?.cmd;
  const head = Array.isArray(argv) ? argv[0] : first;
  return String(head ?? "")
    .trim()
    .split(/\s+/)[0];
}

function noted<T extends object>(
  api: string,
  original: T,
  command: (args: unknown[]) => string,
  rewrite: (args: unknown[]) => unknown[] = (args) => args,
): T {
  return new Proxy(original, {
    apply(target, self, args) {
      note({ api, command: command(args) });
      return Reflect.apply(target as Callable, self, rewrite(args));
    },
    construct(target, args, newTarget) {
      note({ api, command: command(args) });
      return Reflect.construct(
        target as new (
          ...a: unknown[]
        ) => object,
        rewrite(args),
        newTarget,
      );
    },
  });
}

/**
 * Les arguments d'un `Worker`, avec ce préchargement en tête de son option `preload` (propre à
 * Bun) : il tourne alors aussi dans le `Worker`, qui note et refuse comme le serveur. Un `env` donné
 * en objet reçoit le relevé et les variables de proxy du serveur : sans elles, le `Worker` ne
 * noterait rien, et son `Bun.fetch` ne passerait plus par le proxy du test.
 */
function withThisPreload(args: unknown[]): unknown[] {
  const [target, options, ...rest] = args;
  const given = options as
    | { preload?: string | string[]; env?: unknown }
    | undefined;
  const preload = [
    import.meta.path,
    ...(given?.preload === undefined ? [] : [given.preload].flat()),
  ];
  const env =
    given?.env && typeof given.env === "object"
      ? { ...given.env, ...watchedAtStart, ESCOUADE_EGRESS_LOG: log }
      : given?.env;
  return [
    target,
    { ...given, preload, ...(env === undefined ? {} : { env }) },
    ...rest,
  ];
}

replace(
  Bun,
  "spawn",
  noted("Bun.spawn", Bun.spawn, (args) => commandOf(args[0])),
);
replace(
  Bun,
  "spawnSync",
  noted("Bun.spawnSync", Bun.spawnSync, (args) => commandOf(args[0])),
);
replace(
  Bun,
  "$",
  noted("Bun.$", Bun.$, (args) => {
    const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]];
    return commandOf(
      Array.isArray(strings)
        ? String.raw({ raw: strings }, ...values)
        : strings,
    );
  }),
);
for (const key of [
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
] as const) {
  replace(
    childProcess,
    key,
    noted(`child_process.${key}`, childProcess[key] as Callable, (args) =>
      commandOf(args[0]),
    ),
  );
}
replace(
  globalThis,
  "Worker",
  noted(
    "Worker",
    globalThis.Worker,
    (args) => String(args[0]),
    withThisPreload,
  ),
);
replace(
  workerThreads,
  "Worker",
  noted(
    "worker_threads.Worker",
    workerThreads.Worker,
    (args) => String(args[0]),
    withThisPreload,
  ),
);

// Un `ShadowRealm` a ses propres `fetch`, `WebSocket` et `Bun`, d'origine : ce préchargement n'y
// tourne pas. Sa création est notée comme un `Worker`, et refusée : rien ne s'y exécute.
const realms = globalThis as { ShadowRealm?: new () => object };
if (realms.ShadowRealm) {
  replace(
    globalThis,
    "ShadowRealm",
    new Proxy(realms.ShadowRealm, {
      construct() {
        note({ api: "ShadowRealm", command: "" });
        throw new EgressRefused("ShadowRealm", "");
      },
    }),
  );
}

// --- Variables de proxy : surveillées --------------------------------------------------------------

/*
 * Un sous-processus ne passe par le proxy du test que si l'environnement qu'il reçoit le désigne ;
 * `Bun.fetch`, lui, garde les variables lues au démarrage (voir l'en-tête). `process.env` ne peut
 * pas être verrouillé : `Bun.env`, le même objet, n'est ni remplaçable ni redéfinissable. Chaque
 * changement est donc noté, comme une destination illisible, ce qui fait échouer le test : relevé
 * ici toutes les 20 ms et à la sortie du processus.
 */
function checkWatched(): void {
  for (const name of WATCHED) {
    if (process.env[name] !== watchedNow[name]) {
      watchedNow[name] = process.env[name];
      note({ api: `process.env.${name}`, host: "" });
    }
  }
}
setInterval(checkWatched, 20).unref();
process.on("exit", checkWatched);
