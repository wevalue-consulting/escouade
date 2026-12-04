// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Préchargement (`bun --preload`) du serveur lancé par un test de sortie réseau : il note chaque
 * tentative de connexion et REFUSE toute destination hors de la boucle locale (`boucle-locale.ts`).
 * Il travaille avec le proxy de `proxy-refusant.ts`, qui tourne dans le processus du test.
 *
 * Chargé avant `src/index.ts`, il remplace les points d'entrée réseau avant qu'aucun module ne les
 * lise. Une destination refusée reçoit `EgressRefused`, sous la forme que prend une erreur sur
 * cette voie : levée sur-le-champ (`WebSocket`, `ws`, `tls.connect`, `dgram`, envoi par
 * `Bun.udpSocket`), promesse rejetée (`fetch`, `Bun.connect`, `dns.promises.lookup`,
 * `Bun.udpSocket` connecté) ou erreur passée au rappel ou à l'événement `error` (`node:net`,
 * `node:http`, `node:http2`, `dns.lookup`). Une levée que le serveur ne rattrape pas peut le faire
 * tomber : le test échoue aussi, et nomme d'abord la destination. Une destination qui ne se lit pas
 * est refusée aussi. Les cas où une connexion part malgré tout sont dans « Non couvert ».
 *
 * Chaque tentative, refusée ou non, est ajoutée sur-le-champ au fichier `ESCOUADE_EGRESS_LOG`, une
 * ligne JSON par tentative : le relevé reste complet même si le processus est tué.
 *
 * Voies couvertes, mesurées sous Bun 1.4.3 et macOS le 04/12/2026 par un appel planté pour chacune
 * vers une adresse non locale de la machine, où un écouteur notait ce qui lui arrivait.
 * `egress-recorder.test.ts` replante un appel par voie à chaque passage, sous Linux en CI, et
 * vérifie que chaque voie gardée ici a bien été refusée.
 * - remplacées ici, notées `{ api, host }` et refusées, y compris par un import nommé
 *   (`import { WebSocket } from "node:http"`, voir le chargement des modules plus bas) :
 *   - le `fetch` global ;
 *   - le `WebSocket` global, celui de `node:http` et celui d'`undici` ;
 *   - le `WebSocket` du module `ws`, en partie seulement. Bun refuse qu'on remplace ce module
 *     intégré, et sa classe crée le `WebSocket` natif sans passer par le global. Elle règle aussitôt
 *     son `binaryType` : c'est là que la connexion est notée, fermée et refusée, donc le test
 *     échoue. Mais elle est déjà partie : vers une adresse IP, l'écouteur a vu la connexion TCP
 *     s'ouvrir puis se fermer, sans recevoir de requête ; vers un nom, le résolveur natif de Bun
 *     (pas `node:dns`) a pu résoudre le nom et ouvrir la connexion avant la fermeture ;
 *   - `net.Socket.prototype.connect` et `tls.connect`, où passent `node:net`, `node:http(s)`,
 *     `node:tls` et `node:http2`, vers une adresse comme vers un nom : un nom y est refusé avant
 *     d'être résolu ;
 *   - `node:dns` (`lookup`, `promises.lookup`) : les résolutions demandées directement ;
 *   - `Bun.connect` ;
 *   - UDP : `dgram` (`send`, `connect`) et `Bun.udpSocket` (`send`, `sendMany`, `connect`) ;
 * - passées par le proxy du test : `Bun.fetch`, le `fetch` d'`undici`, et les sous-processus qui
 *   lisent les variables de proxy, comme `curl` ;
 * - notés `{ api, command }` : les `Worker` (global et `node:worker_threads`), où ce préchargement est
 *   ajouté à l'option `preload` pour qu'il y note et refuse comme ici ; les sous-processus
 *   (`Bun.spawn`, `Bun.spawnSync`, `Bun.$`, `node:child_process`), où il ne tourne pas. Le test exige
 *   qu'il n'y ait ni l'un ni l'autre.
 *
 * Non couvert :
 * - la connexion d'un `WebSocket` du module `ws` : notée, donc le test échoue, mais elle part avant
 *   d'être fermée (voir plus haut) ;
 * - un sous-processus qui se connecte sans lire les variables de proxy : il est noté, donc le test
 *   échoue, mais sa connexion part ;
 * - un `Bun.fetch` ou un `fetch` d'`undici` qui reçoit son propre `proxy` ;
 * - les clients natifs de Bun : `Bun.SQL` (la base du test y passe), `Bun.S3Client`, `Bun.redis` ;
 * - une résolution DNS seule (`dns.resolve*`, `Bun.dns`) : elle n'ouvre aucune connexion, mais la
 *   question part vers le résolveur ;
 * - le code natif (`bun:ffi`, modules `.node`).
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

/** L'hôte d'une adresse donnée à `fetch` ou à `WebSocket`, sous toutes ses formes ; vide sinon. */
function hostOf(target: unknown): string {
  try {
    const raw =
      target instanceof Request
        ? target.url
        : target instanceof URL
          ? target.href
          : typeof target === "string"
            ? target
            : ((target as { url?: unknown; href?: unknown } | null)?.url ??
              (target as { href?: unknown } | null)?.href);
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

const originalFetch = globalThis.fetch;
replace(
  globalThis,
  "fetch",
  Object.assign(
    (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const host = hostOf(input);
      if (attempt("fetch", host)) {
        return Promise.reject(new EgressRefused("fetch", host));
      }
      return originalFetch(input, init);
    },
    originalFetch,
  ),
);

// --- WebSocket -----------------------------------------------------------------------------------

const OriginalWebSocket = globalThis.WebSocket;
/** Les WebSocket dont l'hôte a déjà été vérifié par `GuardedWebSocket`. */
const checked = new WeakSet<object>();

class GuardedWebSocket extends OriginalWebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    const host = hostOf(url);
    if (attempt("WebSocket", host)) throw new EgressRefused("WebSocket", host);
    super(url, protocols);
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
  const host = connectHost(args);
  if (attempt("tls.connect", host)) {
    throw new EgressRefused("tls.connect", String(host));
  }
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

/** Note un envoi UDP ; lève le refus. Sans adresse, Node vise `localhost`. */
function guardUdp(api: string, address: unknown): void {
  const host =
    address === undefined || typeof address === "function"
      ? "localhost"
      : address;
  if (attempt(api, host)) throw new EgressRefused(api, String(host));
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
    guardUdp("dgram.send", address);
    return originalDgramSend.apply(this, args);
  },
);

const originalDgramConnect = dgram.Socket.prototype.connect as Callable;
replace(
  dgram.Socket.prototype,
  "connect",
  function connect(this: import("node:dgram").Socket, ...args: unknown[]) {
    guardUdp("dgram.connect", args[1]);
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
 * Bun) : il tourne alors aussi dans le `Worker`, qui note et refuse comme le serveur.
 */
function withThisPreload(args: unknown[]): unknown[] {
  const [target, options, ...rest] = args;
  const given = (options as { preload?: string | string[] } | undefined)
    ?.preload;
  const preload = [
    import.meta.path,
    ...(given === undefined ? [] : [given].flat()),
  ];
  return [target, { ...(options as object | undefined), preload }, ...rest];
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
