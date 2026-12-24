// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Préchargement (`bun --preload`) du serveur lancé par un test de sortie réseau : il note chaque
 * tentative de connexion et REFUSE toute destination hors de la boucle locale (`boucle-locale.ts`).
 * Il travaille avec le proxy de `proxy-refusant.ts`, qui tourne dans le processus du test.
 *
 * Ce qu'il promet : attraper une sortie accidentelle, du serveur ou de ses dépendances, par les API
 * ordinaires de Bun et de Node. Il ne résiste pas à du code écrit pour le contourner ; les voies
 * connues qui lui échappent sont nommées dans « Non couvert », avec la raison mesurée.
 *
 * Chargé avant `src/index.ts`, il remplace les points d'entrée réseau avant qu'aucun module ne les
 * lise. Une destination refusée, ou qui ne se lit pas, reçoit `EgressRefused` :
 * - par le rappel ou l'événement `error`, comme une vraie erreur réseau : `node:net`,
 *   `node:http(s)`, `node:tls`, `node:http2`, `dgram`, `dns.lookup`, un `lookup` personnalisé, et
 *   les résolutions seules de `node:dns` à rappel (`resolve*`, `reverse`, `lookupService`) ;
 * - par une promesse rejetée : `fetch` (et celui d'`undici`), `Bun.connect`, `dns.promises.lookup`
 *   et les résolutions seules de `dns.promises`, `Bun.dns` (sauf `prefetch`), `Bun.udpSocket`
 *   connecté, `Bun.write` vers S3, les méthodes de `Bun.WebView`, un `Bun.$.Shell` lancé par
 *   `await`, `text()`, `json()`… ;
 * - levée sur-le-champ : `WebSocket`, `ws`, `fetch.preconnect`, l'envoi par `Bun.udpSocket`,
 *   `Bun.dns.prefetch`, `Bun.SQL` et `Bun.sql` (lecture d'une propriété comprise), les clients S3
 *   et Redis, `Bun.file` vers S3, `ShadowRealm`, les sous-processus (un `Bun.$.Shell` par `run`,
 *   `catch` ou `finally`),
 *   l'écriture d'une variable de proxy par `process.env`. Une vraie erreur réseau arriverait par
 *   un événement sur un `WebSocket`, et un serveur qui ne rattrape pas la levée tombe. La tentative
 *   est notée avant la levée : le test échoue alors aussi, et nomme d'abord la destination, au
 *   démarrage comme pendant la conversation.
 * `EgressRefused` porte le nom de la garde qui refuse (`api`). `egress-sonde.ts` dit, pour chaque
 * voie, la forme attendue et les gardes qui peuvent refuser, et `egress-recorder.test.ts` vérifie les
 * deux : une garde doublée par une autre, plus bas, ne passe pas inaperçue.
 *
 * Chaque tentative, refusée ou non, est ajoutée sur-le-champ au fichier `ESCOUADE_EGRESS_LOG`, une
 * ligne JSON par tentative : le relevé reste complet même si le processus est tué.
 *
 * Voies couvertes, mesurées sous Bun 1.4.3 (macOS, puis Windows le 04/12/2026, et Linux pour
 * `Bun.fetch` et pour les voies ajoutées par #51, dans l'image `oven/bun:1.4.3`, le même jour) par
 * un appel planté pour chacune vers une adresse non locale de la machine, où un
 * écouteur notait ce qui lui arrivait. `egress-sonde.ts` plante un appel pour chaque garde
 * ci-dessous, et `egress-recorder.test.ts` le rejoue à chaque passage, sous Linux en CI : il vérifie
 * que chaque voie laisse sa trace, que chaque voie refusée ici a reçu `EgressRefused` de la garde et
 * sous la forme attendues, et qu'aucune voie gardée ici n'arrive au proxy. Retirer une garde fait
 * échouer ce test.
 * - remplacées ici, notées `{ api, host }` et refusées, y compris par un import nommé
 *   (`import { WebSocket } from "node:http"`, `import { SQL } from "bun"`, voir le chargement des
 *   modules plus bas) :
 *   - le `fetch` global, son option `proxy` et `fetch.preconnect` ; le `fetch` d'`undici` ;
 *   - le `WebSocket` global, celui de `node:http` et celui d'`undici`, et leur option `proxy` ;
 *   - l'adresse donnée à `fetch` ou à `WebSocket`, et son option `proxy`, sont lues une fois, comme
 *     le code natif les lit : une `Request` par son adresse interne, toute autre forme par
 *     `String()`, ou par son `url` quand `String()` ne donne pas une adresse (`fetch({ url })`). La
 *     valeur lue est vérifiée, puis passée telle quelle au code natif : un `href` qui ment, ou une
 *     adresse ou un `proxy` qui change d'une lecture à l'autre, ne détourne rien ;
 *   - le `WebSocket` du module `ws`, que rien n'utilise ici : refusé avant de se connecter, même vers
 *     la boucle locale (mesuré sous Bun 1.4.3 et 1.4.5, Linux, le 24/12/2026). Un import par défaut
 *     (`import WebSocket from "ws"`) est refusé sans que sa destination soit lue (voir plus bas) ;
 *   - `net.Socket.prototype.connect`, où passent `node:net`, `node:http(s)`, `node:tls` et
 *     `node:http2`, vers une adresse comme vers un nom : un nom y est refusé avant d'être résolu
 *     (`localhost` passe). Ses options sont copiées, lues une seule fois, et un `lookup`
 *     personnalisé y est gardé : chaque adresse qu'il rend est jugée. `tls.connect` est noté en
 *     plus, et laisse `net.Socket.prototype.connect` refuser (voir plus bas) ;
 *   - `node:dns` : `lookup` et `promises.lookup`, jugés sur le nom ; les résolutions seules
 *     (`resolve*`, `reverse`, `lookupService`), refusées quel que soit le nom, car leur question part
 *     vers le résolveur, même pour `localhost`. Et `Bun.dns`, de même : `lookup` et `prefetch` sur
 *     le nom (`localhost` y est résolu sans question), le reste refusé ;
 *   - `Bun.connect`, avec une copie de ses options ;
 *   - UDP : `dgram` (`send`, `connect`, et le `lookup` personnalisé de `createSocket`), refusé avant
 *     que Bun ne résolve l'adresse par `dns.lookup`, qui la refuserait aussi (mesuré) ; un `dgram`
 *     connecté n'envoie qu'à son pair, que `connect` a jugé. Et `Bun.udpSocket` (`send`,
 *     `sendMany`, `connect`, avec une copie de ses options) ;
 *   - les clients natifs de Bun : `Bun.SQL`, par où passe la base du serveur, et `Bun.sql`
 *     (`Bun.postgres`), jugés sur chaque hôte qu'ils peuvent viser, variables d'environnement
 *     comprises ; S3 (`Bun.S3Client`, `Bun.s3`, `Bun.file` et `Bun.write` vers `s3://`) et Redis
 *     (`Bun.RedisClient`, `Bun.redis`), que rien n'utilise ici, refusés ;
 *   - `Bun.WebView` : chacune de ses méthodes, sauf `close` (sa création, elle, échappe : voir
 *     « Non couvert ») ;
 * - passées par le proxy du test : `Bun.fetch`, et ce qui passe par lui (`node-fetch`,
 *   `undici.request`). Sous Linux (image `oven/bun:1.4.3` du `Dockerfile`, celle de la production,
 *   même version de Bun que la CI, qui tourne sur `ubuntu-latest`) et sous Windows, `Bun.fetch`
 *   relit ces variables à chaque appel : après `NO_PROXY="*"`, `NO_PROXY`
 *   complété par `Bun.env` ou `HTTP_PROXY` effacé, il atteint en direct une adresse du réseau, avec
 *   ou sans ce préchargement (mesuré). Sous macOS, il garderait celles du démarrage (mesuré par une
 *   autre session). Ces variables sont donc relevées (voir plus bas), et tout changement est noté
 *   comme une destination illisible : le test échoue sur les trois systèmes. Par `process.env`, leur
 *   écriture est même refusée avant d'atteindre l'environnement ;
 * - notés `{ api, command }` : les `Worker` (global et `node:worker_threads`), où ce préchargement est
 *   ajouté à l'option `preload` pour qu'il y note et refuse comme ici, même lancés avec leurs propres
 *   variables. Notés et refusés (levée) : les royaumes (`ShadowRealm`), qui ont leurs propres
 *   `fetch`, `WebSocket` et `Bun`, d'origine ; les sous-processus (`Bun.spawn`, `Bun.spawnSync`,
 *   `Bun.$` et tout lancement d'un `Bun.$.Shell`, et `spawn`, `spawnSync`, `exec`, `execSync`,
 *   `execFile`, `execFileSync`, `fork` de `node:child_process`), où il ne tournerait pas. Rien ne
 *   s'y exécute. Le test exige qu'il n'y ait aucun des trois.
 *
 * Non couvert, mesuré sous Linux (image `oven/bun:1.4.3`) le 04/12/2026, sauf mention :
 * - un `Bun.fetch` qui reçoit son propre `proxy`, y compris par `node-fetch` ou `undici.request`,
 *   qui passent par lui, et `Bun.fetch.preconnect` : ni `Bun.fetch` ni son `preconnect` ne se
 *   remplacent (propriétés en lecture seule, non configurables) ;
 * - une variable de proxy changée par `Bun.env` ou `import.meta.env` : elle est notée au relevé
 *   suivant, donc le test échoue, mais un `Bun.fetch` lancé avant ce relevé part en direct (mesuré
 *   sous Linux et Windows). Changée puis rétablie entre deux relevés (20 ms), ou juste avant que le
 *   processus soit tué, elle n'est pas notée du tout. `Bun.env` ne se remplace pas, et l'objet qu'il
 *   partage avec `process.env` refuse un accesseur (voir plus bas) ;
 * - la création d'un `Bun.WebView` : `Bun.WebView` ne se remplace pas (propriété en lecture seule,
 *   non configurable), et sa création lance Chrome (« Failed to spawn Chrome » dans l'image, qui
 *   n'en a pas), où ce préchargement ne tourne pas. Ce que Chrome ferait de lui-même à son lancement
 *   échappe au relevé ;
 * - un `dgram.Socket` créé par `new` avec un `lookup` personnalisé (non mesuré) : seul
 *   `createSocket`, que la documentation de Node demande, garde le `lookup` ;
 * - le code natif (`bun:ffi`, modules `.node`) : ses connexions ne passent par aucune API que ce
 *   préchargement remplace. Le serveur s'en sert lui-même (`bun:ffi`, pour `flock`, dans
 *   `src/provider-oauth-lock.ts`) : un refus casserait cette voie, et une note ne dirait rien des
 *   connexions ;
 * - une propriété de `Bun.sql` lue par son descripteur (`Object.getOwnPropertyDescriptor`) plutôt
 *   que par une lecture ordinaire : son getter ou sa valeur d'origine crée l'instance par défaut
 *   sans jugement (relevé par la revue d'agent, sous Windows). Le getter d'`options` n'est pas
 *   configurable : un `Proxy` ne peut pas en rendre un autre. C'est du code écrit pour contourner ;
 * - ce que le serveur ferait après les quelque 5 s que le test observe. C'est une limite du scénario
 *   du test, pas une mesure : le préchargement note et refuse tant que le processus vit, mais le
 *   test l'arrête.
 */

import { appendFileSync } from "node:fs";
import net from "node:net";
import { isLoopback } from "./boucle-locale";

/*
 * Les modules dont un export est remplacé plus bas sont chargés par `require`, jamais par `import`.
 * Un `import` les fige : Bun construit les exports nommés d'un module intégré au premier `import`,
 * et un `import { WebSocket } from "node:http"` du serveur recevrait alors l'original.
 * `syncBuiltinESMExports()` n'y change rien sous Bun 1.4.3 (mesuré). Chargés par `require`, leurs
 * exports nommés ne sont construits qu'au premier `import` du serveur, après les remplacements. Les
 * exports nommés de `bun` suivent l'objet `Bun` : `import { connect, SQL, spawn } from "bun"`
 * reçoit les remplacements faits ici (mesuré sous Linux).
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
/** L'environnement du processus : `process.env` est remplacé plus bas (variables de proxy). */
const originalEnv = process.env;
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
  }
}
replace(globalThis, "WebSocket", GuardedWebSocket);
replace(http, "WebSocket", GuardedWebSocket);
replace(undici, "WebSocket", GuardedWebSocket);

// --- ws ------------------------------------------------------------------------------------------

/*
 * Le module `ws` est intégré à Bun : il ne passe ni par le `WebSocket` global ni par un paquet, et sa
 * réalisation change d'une version à l'autre. Sous Bun 1.4.3, sa classe crée un `WebSocket` natif et
 * règle son `binaryType` ; sous 1.4.5, elle appelle un client natif à elle, sans créer de `WebSocket`
 * (#799). La garde ne s'appuie donc sur rien de ce que la classe fait, seulement sur ce qu'elle est :
 * une classe dérivée, dont le constructeur appelle celui de sa classe mère avant toute connexion.
 * Cette classe mère est remplacée par une autre, qui refuse. Rien n'utilise `ws` ici : tout y est
 * refusé, la boucle locale comprise, sans juger les options (`proxy`, `agent`, `followRedirects`) qui
 * mènent ailleurs qu'à l'adresse. Sous 1.4.5, un `WebSocketServer` crée la même classe pour chaque
 * connexion reçue : elle est refusée aussi (mesuré).
 *
 * Devant elle, un `ws` gardé lit l'adresse pour la nommer au relevé. `require("ws")` et l'export
 * `WebSocket` le reçoivent ; l'import par défaut reçoit toujours la classe d'origine (mesuré), que
 * seule la classe mère arrête, sans connaître l'adresse.
 */
const originalWs = require("ws") as unknown as new (url: string) => object;

function refuseWs(host: string): never {
  // Une cible locale ne passe pas pour une connexion locale au relevé : une option `proxy`, qui n'est
  // pas lue, l'enverrait ailleurs.
  const named = isLoopback(host) ? `${host} (options non lues)` : host;
  note({ api: "ws", host: named });
  throw new EgressRefused("ws", named);
}

let wsProbed = false;
Object.setPrototypeOf(
  originalWs,
  new Proxy(Object.getPrototypeOf(originalWs) as new () => object, {
    construct() {
      if (!wsProbed) throw new EgressRefused("ws", "");
      return refuseWs("");
    },
  }),
);
// Une version de Bun où `ws` n'appellerait plus sa classe mère arrête le serveur ici, au lieu de
// laisser passer la connexion. L'essai vise la boucle locale, et n'est pas noté.
try {
  new originalWs("ws://127.0.0.1:9/");
} catch (error) {
  wsProbed = error instanceof EgressRefused;
}
if (!wsProbed) {
  throw new Error(
    `egress-recorder : le module ws de Bun ${Bun.version} échappe à sa garde.`,
  );
}

const guardedWs = new Proxy(originalWs, {
  construct: (_target, args) => refuseWs(hostOf(args[0])),
});
replace(originalWs, "WebSocket", guardedWs);
require.cache.ws = { exports: guardedWs } as unknown as NodeJS.Module;
if (require("ws") !== guardedWs) {
  throw new Error('egress-recorder : require("ws") n\'a pas pu être remplacé.');
}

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

/*
 * Les résolutions seules (`resolve*`, `reverse`, `lookupService`) n'ouvrent aucune connexion, mais
 * leur question part vers le résolveur de la machine, même pour `localhost` (mesuré sous Linux : un
 * résolveur local, désigné par `setServers`, reçoit la question `localhost`). Elles sont donc toutes
 * notées et refusées, quel que soit le nom, sous la forme de l'appel : rappel, ou promesse rejetée.
 * `node:dns` les a à quatre endroits, que Bun ne relie pas entre eux : le module, `promises`, et les
 * prototypes de `Resolver` et de `promises.Resolver` (`dns.resolve4` et
 * `Resolver.prototype.resolve4` sont une même fonction, rangée à deux places).
 */
const RESOLUTIONS = [
  "resolve",
  "resolve4",
  "resolve6",
  "resolveAny",
  "resolveCaa",
  "resolveCname",
  "resolveMx",
  "resolveNaptr",
  "resolveNs",
  "resolvePtr",
  "resolveSoa",
  "resolveSrv",
  "resolveTxt",
  "reverse",
  "lookupService",
];

/** Remplace la résolution `key` de `owner` par un refus, noté vers le nom ou l'adresse demandés. */
function refuseResolution(
  owner: object,
  key: string,
  api: string,
  form: "rappel" | "promesse",
): void {
  if (typeof (owner as Record<string, unknown>)[key] !== "function") return;
  replace(owner, key, function refused(...args: unknown[]) {
    const host = typeof args[0] === "string" ? args[0] : "";
    note({ api, host });
    const error = new EgressRefused(api, host);
    if (form === "promesse") return Promise.reject(error);
    const callback = args.at(-1);
    if (form === "rappel" && typeof callback === "function") {
      queueMicrotask(() => callback(error));
      return undefined;
    }
    throw error;
  });
}
for (const key of RESOLUTIONS) {
  refuseResolution(dns, key, `dns.${key}`, "rappel");
  refuseResolution(dns.Resolver.prototype, key, `dns.${key}`, "rappel");
  refuseResolution(dns.promises, key, `dns.promises.${key}`, "promesse");
  refuseResolution(
    dns.promises.Resolver.prototype,
    key,
    `dns.promises.${key}`,
    "promesse",
  );
}

/*
 * `Bun.dns` ne se remplace pas, mais ses fonctions si. `lookup` et `prefetch` sont jugés comme
 * `dns.lookup`, sur le nom ; le reste est refusé comme les résolutions seules de `node:dns`.
 */
const bunDns = Bun.dns as unknown as Record<string, Callable>;
const originalBunLookup = bunDns.lookup;
replace(bunDns, "lookup", (...args: unknown[]) => {
  if (attempt("Bun.dns.lookup", args[0])) {
    return Promise.reject(new EgressRefused("Bun.dns.lookup", String(args[0])));
  }
  return originalBunLookup(...args);
});
const originalBunPrefetch = bunDns.prefetch;
replace(bunDns, "prefetch", (...args: unknown[]) => {
  if (attempt("Bun.dns.prefetch", args[0])) {
    throw new EgressRefused("Bun.dns.prefetch", String(args[0]));
  }
  return originalBunPrefetch(...args);
});
for (const key of RESOLUTIONS) {
  refuseResolution(bunDns, key, `Bun.dns.${key}`, "promesse");
}

/**
 * Un `lookup` personnalisé, gardé : chaque adresse qu'il rend est notée et jugée avant que Bun ne
 * s'y connecte. Bun l'appelle avec `{ all: true }` pour `node:net` (une liste d'adresses), et avec
 * une famille pour `dgram`, y compris pour l'adresse d'écoute (`0.0.0.0`) ; mesuré sous Linux. Une
 * adresse refusée arrive comme une erreur de résolution : au rappel de Bun, qui la signale par
 * l'événement `error` ou par le rappel de l'appel.
 */
function guardedLookup(api: string, lookup: Callable): Callable {
  return function lookupGuarded(
    this: unknown,
    hostname: unknown,
    options: unknown,
    callback?: unknown,
  ) {
    const done = (typeof options === "function" ? options : callback) as
      | Callable
      | undefined;
    const answer = (error: unknown, address: unknown, family?: unknown) => {
      if (!error) {
        const addresses = Array.isArray(address)
          ? address.map((entry) =>
              typeof entry === "object" && entry !== null
                ? (entry as { address?: unknown }).address
                : entry,
            )
          : [address];
        for (const each of addresses) {
          if (attempt(api, each)) {
            return done?.(new EgressRefused(api, String(each)));
          }
        }
      }
      return done?.(error, address, family);
    };
    return typeof options === "function"
      ? lookup.call(this, hostname, answer)
      : lookup.call(this, hostname, options, answer);
  };
}

/**
 * Remplace l'objet d'options de `connect` par une copie, lue une seule fois : le code natif reçoit
 * l'hôte jugé ici, pas un getter qu'il relirait (mesuré sous Linux : `new net.Socket().connect`
 * relit l'hôte après la garde). Un `lookup` personnalisé y est gardé. Le tableau normalisé que
 * `node:net` se passe à lui-même est modifié sur place : il garde ses marques internes.
 */
function copyConnectOptions(args: unknown[]): void {
  const holder = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  const first = holder[0];
  if (first === null || typeof first !== "object") return;
  const copy = { ...first } as { lookup?: unknown };
  if (typeof copy.lookup === "function") {
    copy.lookup = guardedLookup(
      "net.Socket.connect.lookup",
      copy.lookup as Callable,
    );
  }
  holder[0] = copy;
}

const originalSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(
  this: net.Socket,
  ...args: unknown[]
) {
  copyConnectOptions(args);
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

/*
 * `Bun.connect` reçoit une copie de ses options, lue une seule fois : un getter qui rendrait la
 * boucle locale à la garde, puis une autre adresse au code natif, ne détourne rien (mesuré sous
 * Linux : sans la copie, la connexion atteint l'adresse rendue à la seconde lecture). Avec `unix`
 * et `hostname` à la fois, Bun suit `unix` (mesuré sous Linux) : c'est lui qui est jugé.
 */
const originalBunConnect = Bun.connect;
replace(Bun, "connect", (given: Parameters<typeof Bun.connect>[0]) => {
  const options = (given === null || typeof given !== "object"
    ? given
    : { ...given }) as unknown as { unix?: string; hostname?: string };
  const host = options?.unix ?? options?.hostname;
  if (attempt("Bun.connect", host)) {
    return Promise.reject(new EgressRefused("Bun.connect", String(host)));
  }
  return originalBunConnect(options as Parameters<typeof Bun.connect>[0]);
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

/*
 * `dgram.createSocket` reçoit une copie de ses options, où un `lookup` personnalisé est gardé : Bun
 * s'en sert pour l'adresse que `send` et `connect` ont jugée par son nom (mesuré sous Linux : un
 * `lookup` qui rend une adresse du réseau pour `localhost` y fait partir le paquet). Une socket se
 * crée par `createSocket`, comme le dit la documentation de Node.
 */
const originalCreateSocket = dgram.createSocket as unknown as Callable;
replace(
  dgram,
  "createSocket",
  function createSocket(this: unknown, ...args: unknown[]) {
    const first = args[0];
    if (first !== null && typeof first === "object") {
      const copy = { ...first } as { lookup?: unknown };
      if (typeof copy.lookup === "function") {
        copy.lookup = guardedLookup("dgram.lookup", copy.lookup as Callable);
      }
      args[0] = copy;
    }
    return originalCreateSocket.apply(this, args);
  },
);

/*
 * `Bun.udpSocket` reçoit une copie de ses options et de `connect`, lue une seule fois, comme
 * `Bun.connect` (mesuré sous Linux : sans la copie, un getter fait partir le paquet vers l'adresse
 * rendue à la seconde lecture).
 */
const originalUdpSocket = Bun.udpSocket as unknown as Callable;
replace(
  Bun,
  "udpSocket",
  async (given: { connect?: { hostname?: unknown } }) => {
    const options =
      given === null || typeof given !== "object" ? given : { ...given };
    if (options?.connect) {
      options.connect = { ...options.connect };
      guardUdp("Bun.udpSocket", options.connect.hostname ?? "");
    }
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

// --- Clients natifs de Bun et WebView --------------------------------------------------------------

/**
 * Les variables d'où `Bun.SQL` tire une adresse complète (`postgres://…`, `mysql://…`) quand on ne
 * lui en donne pas, selon l'adaptateur. La liste vient du source de `Bun.SQL` que porte Bun 1.4.3
 * (`getConnectionDetailsFromEnvironment`), et chaque variable a été mesurée sous Linux : seule, elle
 * fait partir `new SQL()` vers l'hôte qu'elle nomme. `SQLITE_URL` et `SQLITEURL` mènent à SQLite
 * (mesuré) et n'y sont pas.
 */
const SQL_URL_VARIABLES = [
  "DATABASE_URL",
  "DATABASEURL",
  "TLS_DATABASE_URL",
  "POSTGRES_URL",
  "PGURL",
  "PG_URL",
  "TLS_POSTGRES_DATABASE_URL",
  "MYSQL_URL",
  "MYSQLURL",
  "TLS_MYSQL_DATABASE_URL",
  "MARIADB_URL",
  "MARIADBURL",
  "TLS_MARIADB_DATABASE_URL",
];
/**
 * Celles d'un hôte seul, quand l'adresse n'en donne pas. Même source, même mesure : celles de
 * PostgreSQL valent aussi sans adaptateur, celles de MySQL et de MariaDB avec le leur.
 */
const SQL_HOST_VARIABLES = [
  "PG_HOST",
  "PGHOST",
  "MYSQL_HOST",
  "MYSQLHOST",
  "MARIADB_HOST",
  "MARIADBHOST",
];
/** Les adresses que Bun prend pour SQLite sans les lire (`parseDefinitelySqliteUrl`). */
const SQLITE_MEMORY = [":memory:", "sqlite://:memory:", "sqlite:memory"];
const SQLITE_PREFIXES = ["sqlite://", "sqlite:", "file://", "file:"];
const definitelySqlite = (address: unknown) => {
  const text = String(address);
  return (
    SQLITE_MEMORY.includes(text) ||
    SQLITE_PREFIXES.some((prefix) => text.startsWith(prefix))
  );
};

/**
 * L'hôte d'une adresse de base de données, lue comme Bun la lit : sans `://`, il la préfixe de
 * `postgres://` (mesuré : `sonde@hôte:port/base` part vers l'hôte). Vide si elle ne se lit pas, et
 * Bun lève alors, ou si elle ne nomme pas d'hôte, et Bun prend alors celui des options, des
 * variables ou `localhost`, tous jugés.
 */
function databaseHost(address: unknown): string {
  const text = String(address);
  try {
    return new URL(text.includes("://") ? text : `postgres://${text}`).hostname;
  } catch {
    return "";
  }
}

/** Les hôtes que nomment les variables de `SQL_URL_VARIABLES` et de `SQL_HOST_VARIABLES`. */
function sqlHostsFromEnvironment(): string[] {
  const hosts: string[] = [];
  for (const name of SQL_URL_VARIABLES) {
    const value = originalEnv[name];
    if (value) hosts.push(databaseHost(value));
  }
  for (const name of SQL_HOST_VARIABLES) {
    const value = originalEnv[name];
    if (value) hosts.push(value);
  }
  return hosts;
}

/**
 * Note chaque hôte nommé, ou `localhost`, où Bun va sans hôte nommé ; lève le refus du premier qui
 * sort de la boucle locale.
 */
function judgeAll(api: string, hosts: string[]): void {
  const named = hosts.filter((host) => host !== "");
  for (const host of named.length > 0 ? named : ["localhost"]) {
    if (attempt(api, host)) throw new EgressRefused(api, host);
  }
}

/** Une valeur lue une seule fois : une `URL` par son adresse interne, un autre objet par `String()`. */
function readOnce(value: unknown): unknown {
  if (value instanceof URL) return new URL(URL.prototype.toString.call(value));
  return value !== null && typeof value === "object" ? String(value) : value;
}
const SQL_ADDRESS_KEYS = ["url", "filename", "hostname", "host", "path"];
/** Les arguments de `Bun.SQL`, copiés : ses options, et leurs adresses lues une seule fois. */
function copySqlArguments(args: unknown[]): unknown[] {
  return args.map((argument) => {
    if (argument instanceof URL) return readOnce(argument);
    if (argument === null || typeof argument !== "object") return argument;
    const copy: Record<string, unknown> = { ...argument };
    for (const key of SQL_ADDRESS_KEYS) {
      if (key in copy) copy[key] = readOnce(copy[key]);
    }
    return copy;
  });
}

/*
 * `Bun.SQL`, par où passe la base du serveur (`src/db/client.ts`), ouvre ses connexions dans le code
 * natif. Il n'a pas de prototype : il ne se dérive pas, mais se remplace par un `Proxy` (mesuré). À
 * sa création, avec ou sans `new`, chaque hôte qu'il peut viser est noté et jugé :
 * - l'adresse donnée, `url` et `filename` des options, leurs `hostname`, `host` et `path` ;
 * - les variables de `SQL_URL_VARIABLES` et `SQL_HOST_VARIABLES`, toutes, quel que soit
 *   l'adaptateur et même quand une adresse est donnée.
 *
 * Bun ne lit qu'une partie de ces variables, selon ce qu'on lui donne. Mais `src/db/client.ts` a vu
 * le serveur, lancé avec `--env-file`, préférer `DATABASE_URL`. Une variable hors de la boucle
 * locale fait donc refuser, au risque d'un refus de trop.
 *
 * Ses arguments sont copiés par `copySqlArguments` : les options, dont un accesseur pourrait rendre
 * une autre valeur au code natif, et leurs adresses. Une `URL` est lue par son adresse interne,
 * car une sous-classe peut redéfinir `hostname`, que Bun lit.
 *
 * SQLite reste local et passe sans note dans les cas où Bun le choisit sans lire l'adresse (source
 * de Bun 1.4.3) : `adapter: "sqlite"`, ou, sans adaptateur, une adresse retenue en `:memory:`,
 * `sqlite:` ou `file:`. L'adresse retenue est celle que Bun retient : `filename` des options sans
 * adaptateur, sinon leur `url`, sinon l'adresse donnée. Avec `":memory:"` et une `url` dans les
 * options, Bun suit l'`url` (mesuré).
 */
function sqlHosts(args: unknown[]): string[] | null {
  const [first, second] = args;
  const given =
    typeof first === "string" || first instanceof URL ? first : undefined;
  const options = ((given === undefined && first
    ? { ...(first as object), ...(second as object | undefined) }
    : second) ?? {}) as Record<string, unknown>;
  const adapter = options.adapter;
  if (adapter === "sqlite") return null;
  let address: unknown = given;
  if (!adapter && options.filename) address = options.filename;
  else if (options.url) address = options.url;
  if (!adapter && address !== undefined && definitelySqlite(address)) {
    return null;
  }
  const hosts = [given, options.url, options.filename]
    .filter((value) => value !== undefined && value !== null && value !== "")
    .map(databaseHost);
  for (const key of ["hostname", "host", "path"]) {
    if (options[key]) hosts.push(String(options[key]));
  }
  hosts.push(...sqlHostsFromEnvironment());
  return hosts;
}
/** Juge les hôtes d'une création de client SQL ; rend les arguments copiés à passer au code natif. */
function judgeSql(api: string, args: unknown[]): unknown[] {
  const copies = copySqlArguments(args);
  const hosts = sqlHosts(copies);
  if (hosts) judgeAll(api, hosts);
  return copies;
}
const originalSql = Bun.SQL as unknown as Callable;
replace(
  Bun,
  "SQL",
  new Proxy(originalSql, {
    apply: (target, self, args) =>
      Reflect.apply(target, self, judgeSql("Bun.SQL", args)),
    construct: (target, args, newTarget) =>
      Reflect.construct(
        target as unknown as new (
          ...a: unknown[]
        ) => object,
        judgeSql("Bun.SQL", args),
        newTarget,
      ),
  }),
);
/*
 * `Bun.sql` est le même objet que `Bun.postgres`. Son instance par défaut se crée, et lit alors ses
 * variables, au premier usage (source de Bun 1.4.3) : un appel, une méthode (`unsafe`, `begin`,
 * `reserve`…), ou la lecture d'`options` ou de `Symbol.asyncDispose`. Lire `Bun.sql` seul ne la
 * crée pas : changer `DATABASE_URL` ensuite la fait partir vers la nouvelle adresse (mesuré sous
 * Linux). Les variables sont donc jugées à chaque appel et à chaque lecture d'une propriété, quelle
 * qu'en soit la clé, avant que Bun ne la crée ; une méthode lue les juge encore à son appel.
 * Elle est appelée sur le `Proxy`, pas sur l'objet d'origine : `Bun.sql.bind(null)` rend ainsi une
 * fonction liée au `Proxy`, dont l'appel et le `new` restent jugés (relevé par la revue d'agent).
 *
 * `new Bun.sql(adresse)` crée un autre client, d'après son seul premier argument (`SQL(strings)`
 * dans le source). Il est jugé comme `Bun.SQL`, sur ce seul argument : juger aussi le second
 * laisserait passer `new Bun.sql(adresse, { adapter: "sqlite" })`, que Bun ne lit pas comme SQLite.
 * Les deux noms sont remplacés.
 */
const judgeDefaultSql = () => judgeAll("Bun.sql", sqlHostsFromEnvironment());
const guardedSql = new Proxy(Bun.sql as unknown as Callable, {
  apply(target, self, args) {
    judgeDefaultSql();
    return Reflect.apply(target, self, args);
  },
  construct: (target, args, newTarget) =>
    Reflect.construct(
      target as unknown as new (
        ...a: unknown[]
      ) => object,
      judgeSql("Bun.sql", args.slice(0, 1)),
      newTarget,
    ),
  get(target, key, receiver) {
    judgeDefaultSql();
    const value = Reflect.get(target, key);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => {
      judgeDefaultSql();
      return Reflect.apply(value, receiver, args);
    };
  },
});
replace(Bun, "sql", guardedSql);
replace(Bun, "postgres", guardedSql);

/**
 * Un client natif que rien n'utilise ici, S3 ou Redis : sa création et ses méthodes sont notées
 * vers une destination illisible et refusées (levée), comme un `ShadowRealm`, sans chercher où il
 * se connecterait. `statiques` : seules les méthodes propres de la classe (`S3Client.file`,
 * `S3Client.presign`…), qui atteignent le réseau sans instance ; sinon toutes celles de l'instance.
 */
function refusedClient<T extends object>(
  api: string,
  original: T,
  statiques: boolean,
): T {
  const refuse = (name: string): never => {
    note({ api: name, host: "" });
    throw new EgressRefused(name, "");
  };
  return new Proxy(original, {
    apply: () => refuse(api),
    construct: () => refuse(api),
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof key !== "string" || typeof value !== "function") return value;
      if (statiques && !Object.hasOwn(target, key)) return value;
      return () => refuse(`${api}.${key}`);
    },
  });
}
const bun = Bun as unknown as Record<string, object>;
replace(Bun, "S3Client", refusedClient("Bun.S3Client", bun.S3Client, true));
replace(Bun, "s3", refusedClient("Bun.s3", bun.s3, false));
replace(
  Bun,
  "RedisClient",
  refusedClient("Bun.RedisClient", bun.RedisClient, true),
);
replace(Bun, "redis", refusedClient("Bun.redis", bun.redis, false));

/** Vrai pour un chemin S3 (`s3://…`), que `Bun.file` et `Bun.write` lisent ou écrivent sur le réseau. */
const isS3 = (path: unknown) =>
  (typeof path === "string" && /^s3:/i.test(path)) ||
  (path instanceof URL && path.protocol === "s3:");
const originalFile = Bun.file as unknown as Callable;
replace(Bun, "file", function file(this: unknown, ...args: unknown[]) {
  if (isS3(args[0])) {
    note({ api: "Bun.file", host: "" });
    throw new EgressRefused("Bun.file", "");
  }
  return Reflect.apply(originalFile, this, args);
});
const originalWrite = Bun.write as unknown as Callable;
replace(Bun, "write", function write(this: unknown, ...args: unknown[]) {
  if (isS3(args[0])) {
    note({ api: "Bun.write", host: "" });
    return Promise.reject(new EgressRefused("Bun.write", ""));
  }
  return Reflect.apply(originalWrite, this, args);
});

/*
 * `Bun.WebView` ne se remplace pas (propriété en lecture seule, non configurable, mesuré) : sa
 * création, qui lance Chrome sous Linux, échappe à ce préchargement (voir « Non couvert »). Ses
 * méthodes, si : chacune, sauf `close`, est notée et refusée (promesse rejetée). Une page, même
 * locale, charge ce qu'elle cite par la pile réseau de Chrome, et un script, un clic ou une commande
 * CDP peut la faire partir ailleurs. `navigate` est noté vers son adresse, le reste vers une
 * destination illisible. `close` ne fait que fermer la page : le refuser n'empêcherait aucune
 * sortie, et laisserait Chrome tourner. Aucun mutant ne vérifie qu'il reste permis : il faudrait un
 * vrai `WebView`, donc Chrome, que l'image n'a pas.
 */
const webView = (Bun as unknown as { WebView?: { prototype: object } }).WebView
  ?.prototype;
for (const key of webView ? Object.getOwnPropertyNames(webView) : []) {
  const descriptor = Object.getOwnPropertyDescriptor(webView, key);
  if (
    key === "constructor" ||
    key === "close" ||
    typeof descriptor?.value !== "function"
  ) {
    continue;
  }
  const api = `Bun.WebView.${key}`;
  Object.defineProperty(webView, key, {
    ...descriptor,
    value(...args: unknown[]) {
      const host = key === "navigate" ? hostOf(args[0]) : "";
      note({ api, host });
      return Promise.reject(new EgressRefused(api, host));
    },
  });
}

// --- Sous-processus : notés et refusés ; Worker : notés ------------------------------------------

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
 * Un sous-processus, noté puis refusé : rien n'est lancé. Ce préchargement n'y tournerait pas, et une
 * connexion qui ne lit pas les variables de proxy y partirait sans passer par le proxy du test. Le
 * test exige qu'il n'y en ait aucun : le refus ne change pas son verdict, il empêche seulement la
 * connexion de partir avant.
 */
function refusedProcess<T extends object>(
  api: string,
  original: T,
  command: (args: unknown[]) => string,
): T {
  const refuse = (args: unknown[]): never => {
    const launched = command(args);
    note({ api, command: launched });
    throw new EgressRefused(api, launched);
  };
  return new Proxy(original, {
    apply: (_target, _self, args) => refuse(args),
    construct: (_target, args) => refuse(args),
  });
}

/**
 * Les arguments d'un `Worker`, avec ce préchargement en tête de son option `preload` (propre à
 * Bun) : il tourne alors aussi dans le `Worker`, qui note et refuse comme le serveur. Un `Worker`
 * lancé avec ses propres variables (`env: {}`) reçoit aussi `ESCOUADE_EGRESS_LOG`, sans quoi il
 * refuserait sans noter. On ne lui redonne pas les variables de proxy : son `Bun.fetch` passe quand
 * même par le proxy du processus (mesuré sous Linux et Windows, et vérifié par la sonde). Un
 * sous-processus lancé depuis un tel `Worker` y est refusé comme ailleurs, puisque ce préchargement
 * y tourne. Le test exige de toute façon qu'il n'y ait aucun `Worker`.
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
  refusedProcess("Bun.spawn", Bun.spawn, (args) => commandOf(args[0])),
);
replace(
  Bun,
  "spawnSync",
  refusedProcess("Bun.spawnSync", Bun.spawnSync, (args) => commandOf(args[0])),
);
replace(
  Bun,
  "$",
  refusedProcess("Bun.$", Bun.$, (args) => {
    const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]];
    return commandOf(
      Array.isArray(strings)
        ? String.raw({ raw: strings }, ...values)
        : strings,
    );
  }),
);
/*
 * `new Bun.$.Shell()` rend un autre `$`, que le `Proxy` de `Bun.$` ne voit pas. Et `Bun.$.Shell` ne
 * se remplace pas : propriété en lecture seule, non configurable (mesuré). Mais tout lancement, par
 * n'importe quel `$`, passe par `run` ou `then` de `ShellPromise.prototype` (source de Bun 1.4.3) :
 * `await`, `text()`, `json()`… appellent `then`. Les deux sont remplacés, et tout lancement est noté
 * puis refusé, sans la commande, que la promesse garde pour elle (mesuré sous Linux).
 */
const shellPromise = (
  Bun.$ as unknown as { ShellPromise: { prototype: object } }
).ShellPromise.prototype;
for (const key of ["run", "then"]) {
  const api = `Bun.$.ShellPromise.${key}`;
  replace(shellPromise, key, () => {
    note({ api, command: "" });
    throw new EgressRefused(api, "");
  });
}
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
    refusedProcess(
      `child_process.${key}`,
      childProcess[key] as Callable,
      (args) => commandOf(args[0]),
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

// --- Variables de proxy : refusées par `process.env`, relevées ----------------------------------

/*
 * Sous Linux et Windows, `Bun.fetch` relit les variables de proxy à chaque appel (mesuré sous
 * Bun 1.4.3) ; sous macOS, il garderait celles du démarrage. Le serveur qui en change une peut donc
 * faire partir une connexion sans passer par le proxy du test.
 *
 * Par `process.env`, l'écriture est refusée avant d'atteindre l'environnement : `process.env` est
 * remplacé par un `Proxy` qui note, puis refuse (levée), l'écriture, l'effacement ou la redéfinition
 * de ces variables. Un accesseur sur l'objet d'origine aurait aussi couvert `Bun.env`, mais
 * `process.env` le refuse (`ERR_INVALID_OBJECT_DEFINE_PROPERTY`, mesuré sous Linux). Le reste passe
 * à l'objet d'origine, qui tient l'environnement du processus.
 *
 * `Bun.env` et `import.meta.env` restent cet objet d'origine : `Bun.env` ne se remplace pas
 * (propriété en lecture seule, non configurable). Une écriture par eux fait partir `Bun.fetch` en
 * direct (mesuré sous Linux). Elle est rattrapée par un relevé de ces variables, toutes les 20 ms et
 * à la sortie du processus : tout changement est noté comme une tentative vers une destination
 * illisible, ce qui fait échouer le test. Un `Bun.fetch` lancé avant le relevé part en direct, et un
 * changement défait entre deux relevés, ou fait juste avant que le processus soit tué, échappe au
 * relevé.
 */
/*
 * Le nom est comparé sans la casse : sous Windows, l'environnement n'en tient pas compte, et
 * `process.env.Http_Proxy` y change `HTTP_PROXY` (relevé par la revue d'agent). Sous Linux, ce
 * serait une autre variable : la refuser est de trop, sans effet.
 */
const PROXY_KEYS = new Set(PROXY_VARIABLES.map((name) => name.toLowerCase()));
function refuseProxyWrite(key: string | symbol): void {
  if (typeof key !== "string" || !PROXY_KEYS.has(key.toLowerCase())) return;
  note({ api: `env.${String(key)}`, host: "" });
  throw new EgressRefused(`env.${String(key)}`, "");
}
process.env = new Proxy(originalEnv, {
  set(target, key, value) {
    refuseProxyWrite(key);
    return Reflect.set(target, key, value);
  },
  deleteProperty(target, key) {
    refuseProxyWrite(key);
    return Reflect.deleteProperty(target, key);
  },
  defineProperty(target, key, descriptor) {
    refuseProxyWrite(key);
    return Reflect.defineProperty(target, key, descriptor);
  },
});
if (process.env === originalEnv) {
  throw new Error("egress-recorder : process.env n'a pas pu être remplacé.");
}

const proxyVariables = new Map(
  PROXY_VARIABLES.map((name) => [name, originalEnv[name]]),
);
function noteProxyVariables(api: (name: string) => string): void {
  for (const name of PROXY_VARIABLES) {
    const value = originalEnv[name];
    if (value === proxyVariables.get(name)) continue;
    proxyVariables.set(name, value);
    note({ api: api(name), host: "" });
  }
}
setInterval(() => noteProxyVariables((name) => `env.${name}`), 20).unref();
process.on("exit", () =>
  noteProxyVariables((name) => `env.${name}, à la sortie`),
);
