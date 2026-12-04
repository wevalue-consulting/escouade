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
 * - par une promesse rejetée : `fetch` (et celui d'`undici`), `Bun.connect`, `dns.promises.lookup`,
 *   `Bun.udpSocket` connecté ;
 * - levée sur-le-champ : `WebSocket`, `ws`, `fetch.preconnect`, l'envoi par `Bun.udpSocket`,
 *   `ShadowRealm`. Une vraie erreur réseau arriverait par un événement sur un `WebSocket`, et un
 *   serveur qui ne rattrape pas la levée tombe. La tentative est notée avant la levée : le test
 *   échoue alors aussi, et nomme d'abord la destination, au démarrage comme pendant la conversation.
 * `EgressRefused` porte le nom de la garde qui refuse (`api`). `egress-sonde.ts` dit, pour chaque
 * voie, la forme attendue et les gardes qui peuvent refuser, et `egress-recorder.test.ts` vérifie les
 * deux : une garde doublée par une autre, plus bas, ne passe pas inaperçue.
 *
 * Chaque tentative, refusée ou non, est ajoutée sur-le-champ au fichier `ESCOUADE_EGRESS_LOG`, une
 * ligne JSON par tentative : le relevé reste complet même si le processus est tué.
 *
 * Voies couvertes, mesurées sous Bun 1.4.3 (macOS, puis Windows le 04/12/2026, et Linux pour
 * `Bun.fetch`) par un appel planté pour chacune vers une adresse non locale de la machine, où un
 * écouteur notait ce qui lui arrivait. `egress-sonde.ts` plante un appel pour chaque garde
 * ci-dessous, et `egress-recorder.test.ts` le rejoue à chaque passage, sous Linux en CI : il vérifie
 * que chaque voie laisse sa trace, que chaque voie refusée ici a reçu `EgressRefused` de la garde et
 * sous la forme attendues, et qu'aucune voie gardée ici n'arrive au proxy. Retirer une garde fait
 * échouer ce test.
 * - remplacées ici, notées `{ api, host }` et refusées, y compris par un import nommé
 *   (`import { WebSocket } from "node:http"`, voir le chargement des modules plus bas) :
 *   - le `fetch` global, son option `proxy` et `fetch.preconnect` ; le `fetch` d'`undici` ;
 *   - le `WebSocket` global, celui de `node:http` et celui d'`undici`, et leur option `proxy` ;
 *   - l'adresse donnée à `fetch` ou à `WebSocket`, et son option `proxy`, sont lues une fois, comme
 *     le code natif les lit : une `Request` par son adresse interne, toute autre forme par
 *     `String()`, ou par son `url` quand `String()` ne donne pas une adresse (`fetch({ url })`). La
 *     valeur lue est vérifiée, puis passée telle quelle au code natif : un `href` qui ment, ou une
 *     adresse ou un `proxy` qui change d'une lecture à l'autre, ne détourne rien ;
 *   - le `WebSocket` du module `ws`, en partie seulement. Bun refuse qu'on remplace ce module
 *     intégré, et sa classe crée le `WebSocket` natif sans passer par le global. Elle règle aussitôt
 *     son `binaryType` : c'est là que la connexion est notée, fermée et refusée, donc le test
 *     échoue. Mais elle est déjà partie : vers une adresse IP, l'écouteur a vu la connexion TCP
 *     s'ouvrir puis se fermer, sans recevoir de requête ; vers un nom, le résolveur natif de Bun
 *     (pas `node:dns`) a pu résoudre le nom et ouvrir la connexion avant la fermeture ;
 *   - `net.Socket.prototype.connect`, où passent `node:net`, `node:http(s)`, `node:tls` et
 *     `node:http2`, vers une adresse comme vers un nom : un nom y est refusé avant d'être résolu
 *     (`localhost` passe : voir le `lookup` personnalisé dans « Non couvert »). `tls.connect` est
 *     noté en plus, et laisse `net.Socket.prototype.connect` refuser (voir plus bas) ;
 *   - `node:dns` (`lookup`, `promises.lookup`) : les résolutions demandées directement ;
 *   - `Bun.connect` ;
 *   - UDP : `dgram` (`send`, `connect`), refusé avant que Bun ne résolve l'adresse par `dns.lookup`,
 *     qui la refuserait aussi (mesuré) ; un `dgram` connecté n'envoie qu'à son pair, que `connect` a
 *     jugé. Et `Bun.udpSocket` (`send`, `sendMany`, `connect`) ;
 * - passées par le proxy du test : `Bun.fetch`, et ce qui passe par lui (`node-fetch`,
 *   `undici.request`), et les sous-processus qui lisent les variables de proxy, comme `curl`.
 *   Sous Linux (image `oven/bun:1.4.3` du `Dockerfile`, celle de la production, même version de
 *   Bun que la CI, qui tourne sur `ubuntu-latest`) et sous Windows, `Bun.fetch` relit ces variables à chaque appel : après `NO_PROXY="*"`, `NO_PROXY`
 *   complété par `Bun.env` ou `HTTP_PROXY` effacé, il atteint en direct une adresse du réseau, avec
 *   ou sans ce préchargement (mesuré). Sous macOS, il garderait celles du démarrage (mesuré par une
 *   autre session). Ces variables sont donc relevées (voir plus bas), et tout changement est noté
 *   comme une destination illisible : le test échoue sur les trois systèmes ;
 * - notés `{ api, command }` : les `Worker` (global et `node:worker_threads`), où ce préchargement est
 *   ajouté à l'option `preload` pour qu'il y note et refuse comme ici, même lancés avec leurs propres
 *   variables ; les royaumes (`ShadowRealm`), qui ont leurs propres `fetch`, `WebSocket` et `Bun`,
 *   d'origine : leur création est aussi refusée (levée), rien ne s'y exécute ; les sous-processus
 *   (`Bun.spawn`, `Bun.spawnSync`, `Bun.$`, et `spawn`, `spawnSync`, `exec`, `execSync`, `execFile`,
 *   `execFileSync`, `fork` de `node:child_process`), où il ne tourne pas. Le test exige qu'il n'y ait
 *   aucun des trois.
 *
 * Non couvert (suivi dans #51) :
 * - la connexion d'un `WebSocket` du module `ws` : notée, donc le test échoue, mais elle part avant
 *   d'être fermée (voir plus haut) ;
 * - un sous-processus qui se connecte sans lire les variables de proxy : il est noté, donc le test
 *   échoue, mais sa connexion part ;
 * - une variable de proxy changée : elle est notée au relevé suivant, donc le test échoue, mais un
 *   `Bun.fetch` lancé avant ce relevé part en direct (mesuré sous Linux et Windows). Changée puis
 *   rétablie entre deux relevés (20 ms), ou juste avant que le processus soit tué, elle n'est pas
 *   notée du tout ;
 * - un `Bun.fetch` qui reçoit son propre `proxy`, y compris par `node-fetch` ou `undici.request`,
 *   qui passent par lui, et `Bun.fetch.preconnect` : `Bun.fetch` ne se remplace pas (propriété en
 *   lecture seule) ;
 * - un `WebSocket` du module `ws` qui reçoit une option `proxy`, ou un `agent` qui porte un `proxy` :
 *   la cible notée est locale, mais la connexion part vers ce proxy, sans trace (mesuré) ;
 * - un `lookup` personnalisé passé à `node:net`, `node:http(s)` ou `dgram.createSocket` : la garde
 *   juge le nom donné (`localhost` passe), puis ce `lookup` peut rendre une adresse hors de la
 *   boucle locale (mesuré par la 3e revue de #33) ;
 * - `Bun.WebView` : sa navigation passe par la pile réseau du système (mesuré sur macOS) ;
 * - les clients natifs de Bun : `Bun.SQL` (la base du test y passe), `Bun.S3Client`, `Bun.redis` ;
 * - une résolution DNS seule (`dns.resolve*`, `Bun.dns`) : elle n'ouvre aucune connexion, mais la
 *   question part vers le résolveur ;
 * - le code natif (`bun:ffi`, modules `.node`) ;
 * - ce que le serveur ferait après les quelque 5 s que le test observe ;
 * - une adresse qui change entre deux lectures, pour les connexions directes : `Bun.connect`,
 *   `Bun.udpSocket({ connect })` et `net.Socket.connect` avec un objet d'options lisent l'hôte une
 *   fois, puis passent l'objet d'origine au code natif, qui le relit. Un getter qui change de valeur
 *   entre les deux lectures fait sortir la connexion, avec une trace locale au relevé (6e revue de
 *   #33). C'est du code écrit pour contourner ; `fetch` et `WebSocket`, eux, reçoivent la valeur lue.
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
// Le relevé existe dès que ce préchargement tourne, même vide : c'est le témoin qu'il a tourné dans
// un serveur qui s'arrête avant toute connexion (un refus de démarrer, par exemple).
if (log) appendFileSync(log, "");

/** Les variables de proxy, que lisent `Bun.fetch` et `curl`, en majuscules et en minuscules. */
const PROXY_VARIABLES = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
];
/** Le refus d'une sortie ; `api` nomme la garde qui refuse, comme dans le relevé. */
class EgressRefused extends Error {
  readonly code = "ECONNREFUSED";
  readonly api: string;
  constructor(api: string, host: string) {
    super(`Sortie réseau refusée par le test (${api} vers « ${host} »).`);
    this.name = "EgressRefused";
    this.api = api;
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

const requestUrl = Object.getOwnPropertyDescriptor(
  Request.prototype,
  "url",
)?.get;
if (!requestUrl) {
  throw new Error("egress-recorder : Request.prototype.url n'est pas lisible.");
}

/**
 * L'adresse telle que `fetch` ou `WebSocket` la connectera, lue une seule fois : une `Request` par
 * son adresse interne (une sous-classe peut redéfinir `url`), toute autre forme par `String()`. Une
 * `URL` y donne son adresse interne, même si une sous-classe redéfinit `href`. Comme `fetch`, un
 * objet dont `String()` ne donne pas une adresse est lu par son `url` (`{ url }`). L'appelant passe
 * ensuite cette chaîne au code natif, et non l'objet, qui pourrait rendre une autre adresse à la
 * lecture suivante.
 */
function targetOf(input: unknown): Request | string {
  if (input instanceof Request) return input;
  const text = String(input);
  if (
    input !== null &&
    typeof input === "object" &&
    "url" in input &&
    !URL.canParse(text)
  ) {
    return String((input as { url: unknown }).url);
  }
  return text;
}

/** L'hôte d'une adresse donnée à `fetch` ou à `WebSocket`, lue comme `targetOf` ; vide sinon. */
function hostOf(target: unknown): string {
  try {
    const read = targetOf(target);
    return new URL(
      typeof read === "string" ? read : String(requestUrl?.call(read)),
    ).hostname;
  } catch {
    return "";
  }
}

/**
 * L'option `proxy` de `fetch` ou de `WebSocket`, lue une seule fois : une adresse, ou
 * `{ url, headers }`. Rend l'hôte à vérifier et la valeur à passer au code natif à sa place, pour
 * qu'il ne relise pas l'option d'origine. `null` ou une chaîne vide valent l'absence de proxy, comme
 * pour le code natif : rien n'est vérifié.
 */
function readProxy(options: object): { host?: string; value: unknown } {
  const proxy = (options as { proxy?: unknown }).proxy;
  if (proxy === undefined || proxy === null || proxy === "") {
    return { value: proxy };
  }
  if (typeof proxy === "object" && !(proxy instanceof URL)) {
    const { url, headers } = proxy as { url?: unknown; headers?: unknown };
    const href = String(url);
    return {
      host: hostOf(href),
      value: headers === undefined ? { url: href } : { url: href, headers },
    };
  }
  const href = String(proxy);
  return { host: hostOf(href), value: href };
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
const originalPreconnect = (originalFetch as { preconnect?: Callable })
  .preconnect;
if (typeof originalPreconnect !== "function") {
  throw new Error("egress-recorder : fetch.preconnect est introuvable.");
}
/**
 * Le `fetch` gardé : la cible, puis l'option `proxy` propre à Bun, quand elle est donnée. Une cible
 * de la boucle locale absente de `NO_PROXY` (`127.0.0.2`, `0.0.0.0`) partirait sinon vers ce proxy.
 */
const guardedFetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let target: Request | string;
    try {
      target = targetOf(input);
    } catch (error) {
      return Promise.reject(error);
    }
    const host = hostOf(target);
    if (attempt("fetch", host)) {
      return Promise.reject(new EgressRefused("fetch", host));
    }
    let options = init;
    if (init !== null && typeof init === "object" && "proxy" in init) {
      const proxy = readProxy(init);
      if (proxy.host !== undefined && attempt("fetch.proxy", proxy.host)) {
        return Promise.reject(new EgressRefused("fetch.proxy", proxy.host));
      }
      options = { ...init, proxy: proxy.value } as typeof init;
    }
    return originalFetch(target, options);
  },
  originalFetch,
  {
    // `Object.assign` copierait sinon le `preconnect` d'origine, qui ouvre une connexion sans garde.
    preconnect(this: unknown, url: unknown) {
      const href = String(url);
      const host = hostOf(href);
      if (attempt("fetch.preconnect", host)) {
        throw new EgressRefused("fetch.preconnect", host);
      }
      return originalPreconnect.call(originalFetch, href);
    },
  },
);
replace(globalThis, "fetch", guardedFetch);
const undici = require("undici") as Record<string, unknown>;
// L'export `fetch` d'`undici` est `Bun.fetch`, qui ne se remplace pas, mais lui se remplace.
replace(undici, "fetch", guardedFetch);

// --- WebSocket -----------------------------------------------------------------------------------

const OriginalWebSocket = globalThis.WebSocket;
/** Les WebSocket dont l'hôte a déjà été vérifié par `GuardedWebSocket`. */
const checked = new WeakSet<object>();

/**
 * Le `WebSocket` gardé : la cible, puis l'option `proxy` propre à Bun. Bun prend ses options en
 * deuxième argument, à la place des sous-protocoles, quand ce n'est ni une chaîne ni un tableau.
 */
class GuardedWebSocket extends OriginalWebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    const href = String(url);
    const host = hostOf(href);
    if (attempt("WebSocket", host)) throw new EgressRefused("WebSocket", host);
    let options = protocols;
    if (
      protocols !== null &&
      typeof protocols === "object" &&
      !Array.isArray(protocols) &&
      "proxy" in protocols
    ) {
      const proxy = readProxy(protocols);
      if (proxy.host !== undefined && attempt("WebSocket.proxy", proxy.host)) {
        throw new EgressRefused("WebSocket.proxy", proxy.host);
      }
      options = { ...(protocols as object), proxy: proxy.value } as never;
    }
    super(href, options);
    checked.add(this);
  }
}
replace(globalThis, "WebSocket", GuardedWebSocket);
replace(http, "WebSocket", GuardedWebSocket);
replace(undici, "WebSocket", GuardedWebSocket);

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

/*
 * `tls.connect` est noté, pas refusé : la connexion passe ensuite par `net.Socket.prototype.connect`,
 * qui la refuse avant toute résolution et la signale par l'événement `error`, comme le ferait une
 * erreur réseau (mesuré pour `tls.connect`, `https.request` et `http2.connect` en `https:`). Le
 * refuser ici le ferait lever sur-le-champ, ce qu'un serveur qui écoute `error` ne rattrape pas.
 */
const originalTlsConnect = tls.connect;
(tls as { connect: unknown }).connect = function connect(
  this: unknown,
  ...args: unknown[]
) {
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

/** Vrai si la socket est connectée : elle n'envoie alors qu'à son pair, que `connect` a jugé. */
function isConnected(socket: import("node:dgram").Socket): boolean {
  try {
    socket.remoteAddress();
    return true;
  } catch {
    return false;
  }
}

const originalDgramSend = dgram.Socket.prototype.send as Callable;
replace(
  dgram.Socket.prototype,
  "send",
  function send(this: import("node:dgram").Socket, ...args: unknown[]) {
    if (isConnected(this)) return originalDgramSend.apply(this, args);
    // Comme Node : send(msg, offset, length, port, address?, cb?) quand une adresse, ou un port qui
    // n'est pas un rappel, suit la longueur ; send(msg, port, address?, cb?) sinon.
    const long =
      Boolean(args[4]) || (Boolean(args[3]) && typeof args[3] !== "function");
    const error = refusedUdp("dgram.send", long ? args[4] : args[2]);
    if (error) return refuseDgram(this, error, args.at(-1));
    return originalDgramSend.apply(this, args);
  },
);

const originalDgramConnect = dgram.Socket.prototype.connect as Callable;
replace(
  dgram.Socket.prototype,
  "connect",
  function connect(this: import("node:dgram").Socket, ...args: unknown[]) {
    // connect(port, address?, cb?) : comme chez Node, une erreur va au rappel s'il y en a un, sinon à
    // l'événement `error`. Sans adresse (rappel en deuxième), la cible est `localhost`.
    const error = refusedUdp("dgram.connect", args[1]);
    if (error) return refuseDgram(this, error, args[2]);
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
      remoteAddress?: unknown;
    };
    /*
     * Une socket qui a un pair envoie sans adresse, à ce pair : il a été jugé à sa création
     * (`connect`), ou par la garde de `dgram.connect`, que Bun relaie par une méthode interne. Rien
     * d'autre ne lui donne de pair : `reload({ connect })` n'en donne pas (mesuré).
     */
    const peer = () => Boolean(options?.connect || socket.remoteAddress);
    const send = socket.send.bind(socket);
    socket.send = (...args: unknown[]) => {
      if (!peer()) guardUdp("Bun.udpSocket.send", args[2] ?? "");
      return send(...args);
    };
    const sendMany = socket.sendMany.bind(socket);
    socket.sendMany = (packets: unknown) => {
      if (!peer() && Array.isArray(packets)) {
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
 * Bun) : il tourne alors aussi dans le `Worker`, qui note et refuse comme le serveur. Un `Worker`
 * lancé avec ses propres variables (`env: {}`) reçoit aussi `ESCOUADE_EGRESS_LOG`, sans quoi il
 * refuserait sans noter. On ne lui redonne pas les variables de proxy : son `Bun.fetch` passe quand
 * même par le proxy du processus (mesuré sous Linux et Windows, et vérifié par la sonde). Cette
 * mesure ne vaut que pour `Bun.fetch`. Un sous-processus lancé depuis un tel `Worker` hérite
 * peut-être de son `env: {}`, et ne passerait alors plus par le proxy : non mesuré. Le test exige
 * de toute façon qu'il n'y ait aucun `Worker`.
 */
function withThisPreload(args: unknown[]): unknown[] {
  const [target, options, ...rest] = args;
  const { preload: given, env } = (options ?? {}) as {
    preload?: string | string[];
    env?: unknown;
  };
  const preload = [
    import.meta.path,
    ...(given === undefined ? [] : [given].flat()),
  ];
  const withLog =
    log && env !== null && typeof env === "object"
      ? { env: { ...env, ESCOUADE_EGRESS_LOG: log } }
      : {};
  return [
    target,
    { ...(options as object | undefined), preload, ...withLog },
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
// Un royaume a ses propres `fetch`, `WebSocket` et `Bun`, d'origine : ce préchargement n'y tourne
// pas. Sa création est notée comme un `Worker`, et refusée : rien ne s'y exécute.
const shadowRealm = (globalThis as { ShadowRealm?: object }).ShadowRealm;
if (shadowRealm) {
  replace(
    globalThis,
    "ShadowRealm",
    new Proxy(shadowRealm, {
      construct() {
        note({ api: "ShadowRealm", command: "" });
        throw new EgressRefused("ShadowRealm", "");
      },
    }),
  );
}

// --- Variables de proxy : relevées ---------------------------------------------------------------

/*
 * Sous Linux et Windows, `Bun.fetch` relit les variables de proxy à chaque appel (mesuré sous
 * Bun 1.4.3) ; sous macOS, il garderait celles du démarrage. Un sous-processus reçoit
 * l'environnement du moment. Le serveur qui en change une, par `process.env`, `Bun.env` ou
 * `import.meta.env` (un seul et même objet), peut donc faire partir une connexion sans passer par le
 * proxy du test. Le préchargement
 * relève ces variables toutes les 20 ms et à la sortie du processus. Tout changement est noté comme
 * une tentative vers une destination illisible, ce qui fait échouer le test. Un changement défait
 * entre deux relevés, ou fait juste avant que le processus soit tué, échappe au relevé.
 */
const proxyVariables = new Map(
  PROXY_VARIABLES.map((name) => [name, process.env[name]]),
);
function noteProxyVariables(api: (name: string) => string): void {
  for (const name of PROXY_VARIABLES) {
    const value = process.env[name];
    if (value === proxyVariables.get(name)) continue;
    proxyVariables.set(name, value);
    note({ api: api(name), host: "" });
  }
}
setInterval(() => noteProxyVariables((name) => `env.${name}`), 20).unref();
process.on("exit", () =>
  noteProxyVariables((name) => `env.${name}, à la sortie`),
);
