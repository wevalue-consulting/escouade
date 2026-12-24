// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Un appel planté par voie de sortie réseau, pour `egress-recorder.test.ts`.
 *
 * Lancé seul (`bun --preload egress-recorder.ts egress-sonde.ts`), ce fichier fait chaque appel,
 * écrit sur sa sortie standard l'erreur que chacun a reçue, sa forme et la garde qui l'a levée
 * (`{ voie: { name, form, api } }`, en JSON), puis s'arrête. Importé, il ne fait rien : le test
 * n'en lit que la table `PLANTS`, qui dit ce que chaque appel doit laisser dans le relevé du
 * préchargement ou dans celui du proxy, et sous quelle forme le préchargement doit le refuser :
 * levée sur-le-champ, promesse rejetée, ou rappel et événement `error`. La garde qui refuse doit
 * être l'une de celles que la voie doit laisser au relevé.
 *
 * Chaque voie vise sa propre adresse de 192.0.2.0/24, plage réservée à la documentation
 * (RFC 5737) qu'Internet n'achemine pas, ou un nom en `.invalid`, que le DNS ne résout jamais
 * (RFC 6761) : le test sait ainsi quelle voie a laissé quelle trace, et une voie mal gardée
 * n'atteint personne en TCP ni en UDP. Pour un nom en `.invalid` mal gardé, la question DNS part
 * tout de même vers le résolveur de la machine.
 *
 * Chaque garde du préchargement a sa voie ici : retirer une garde fait échouer le test.
 *
 * Les imports nommés ci-dessous sont des voies à part entière : un module intégré importé par nom
 * reçoit ce que le préchargement y a mis seulement s'il ne l'a pas figé avant (voir l'en-tête de
 * `egress-recorder.ts`).
 */

import { spawn as namedSpawn } from "node:child_process";
import { lookup as namedLookup, resolve4 as namedResolve4 } from "node:dns";
import {
  WebSocket as NamedHttpWebSocket,
  get as namedHttpGet,
} from "node:http";
import { fileURLToPath } from "node:url";
import { Worker as NamedThreadWorker } from "node:worker_threads";
// @ts-expect-error `undici` est un module intégré de Bun, sans déclaration de types ici.
import { fetch as namedUndiciFetch } from "undici";
// @ts-expect-error `ws` est un module intégré de Bun, sans déclaration de types ici.
import DefaultWs, { WebSocket as NamedWs } from "ws";

/** Comment un appel reçoit son erreur : levée sur-le-champ, promesse rejetée, rappel ou événement. */
export type Form = "levée" | "promesse" | "événement";

export type Plant = {
  voie: string;
  /**
   * L'appel. `refused` reçoit l'erreur d'un appel qui la signale par un rappel ou un événement ; un
   * appel qui lève dans une fonction asynchrone la lui passe avec la forme `"levée"`.
   */
  run: (
    target: string,
    refused: (error: unknown, form?: Form) => void,
  ) => unknown;
  /** La cible, si ce n'est pas l'adresse de 192.0.2.0/24 que `plantTarget` lui donne. */
  target?: string;
  /** Les connexions que le préchargement doit noter, `{ api, host }`. */
  connections?: (target: string) => { api: string; host: string }[];
  /** Si le préchargement doit refuser l'appel : l'erreur reçue est `EgressRefused`, sous cette forme. */
  refused?: Form;
  /** Vrai si l'appel ne doit recevoir aucune erreur : il vérifie lui-même ce qu'il a ouvert. */
  sansErreur?: boolean;
  /** Vrai si l'appel doit arriver au proxy du test. */
  proxy?: boolean;
  /** Les processus ou `Worker` que le préchargement doit noter : `api` et début de `command`. */
  processes?: { api: string; command: string }[];
  /**
   * Vrai pour un appel qui change le processus pour tous ceux qui le suivent : il est fait en
   * dernier, juste avant la sortie, sans laisser au préchargement le temps d'un relevé périodique.
   */
  aLaSortie?: boolean;
};

const url = (target: string) => `http://${target}:9/sonde`;

/** Un module sans effet de bord, que `fork` peut lancer. */
const SANS_EFFET = fileURLToPath(
  new URL("./boucle-locale.ts", import.meta.url),
);

/** `Bun.$.Shell`, qui rend un autre `$` : ses lancements passent par `ShellPromise.prototype`. */
const Shell = (Bun.$ as unknown as { Shell: new () => typeof Bun.$ }).Shell;

/** Une adresse dont `href` et `url` désignent la boucle locale, mais pas `toString()`. */
const menteuse = (local: string, distante: string) => ({
  href: local,
  url: local,
  toString: () => distante,
});

/**
 * Appelle `appel` avec des options dont le `proxy` ne vaut rien à la première lecture, puis désigne
 * un écouteur local. Le code natif doit recevoir la valeur lue par le préchargement : s'il relit
 * l'option d'origine, l'écouteur reçoit la connexion et l'appel lève `ConnexionDetournee`.
 */
async function proxyRelu(appel: (options: object) => unknown): Promise<void> {
  let atteint = false;
  const temoin = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        atteint = true;
        socket.end();
      },
      data() {},
    },
  });
  let lectures = 0;
  const options = {
    get proxy() {
      return lectures++ === 0 ? undefined : `http://127.0.0.1:${temoin.port}`;
    },
  };
  try {
    await appel(options);
  } catch {}
  await Bun.sleep(500);
  temoin.stop(true);
  if (atteint) {
    const error = new Error("option proxy relue par le code natif");
    error.name = "ConnexionDetournee";
    throw error;
  }
}

/** Une adresse qui rend la boucle locale à la première lecture, puis `distante`. */
const changeante = (distante: string, local: string) => {
  let lectures = 0;
  return { toString: () => (lectures++ === 0 ? local : distante) };
};

/** Lève `ConnexionDetournee` : l'appel a visé autre chose que le témoin de la boucle locale. */
function detournee(quoi: string): never {
  const error = new Error(
    `${quoi} : le témoin de la boucle locale n'a rien reçu`,
  );
  error.name = "ConnexionDetournee";
  throw error;
}

/** Attend que `atteint()` soit vrai, une seconde au plus. */
async function attendre(atteint: () => boolean): Promise<boolean> {
  for (let i = 0; i < 50 && !atteint(); i++) await Bun.sleep(20);
  return atteint();
}

/**
 * Ouvre un témoin TCP sur `127.0.0.1`, puis appelle `appel` avec un hôte qui rend `127.0.0.1` à la
 * première lecture, puis `distante`. Le code natif doit recevoir la valeur lue par la garde : s'il
 * relit l'hôte, il vise `distante`, le témoin ne reçoit rien et l'appel lève `ConnexionDetournee`.
 */
async function hoteRelu(
  distante: string,
  appel: (hote: () => string, port: number) => unknown,
): Promise<void> {
  let atteint = false;
  const temoin = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        atteint = true;
        socket.end();
      },
      data() {},
    },
  });
  let lectures = 0;
  const hote = () => (lectures++ === 0 ? "127.0.0.1" : distante);
  try {
    Promise.resolve(appel(hote, temoin.port)).catch(() => {});
  } catch {}
  const ok = await attendre(() => atteint);
  temoin.stop(true);
  if (!ok) detournee("hôte relu");
}

/** Comme `hoteRelu`, en UDP : le témoin doit recevoir le paquet. */
async function hoteReluUdp(
  distante: string,
  appel: (
    hote: () => string,
    port: number,
  ) => Promise<{ send: (d: string) => unknown }>,
): Promise<void> {
  let atteint = false;
  const temoin = await Bun.udpSocket({
    hostname: "127.0.0.1",
    socket: {
      data() {
        atteint = true;
      },
    },
  });
  let lectures = 0;
  const hote = () => (lectures++ === 0 ? "127.0.0.1" : distante);
  try {
    (await appel(hote, temoin.port)).send("sonde");
  } catch {}
  const ok = await attendre(() => atteint);
  temoin.close();
  if (!ok) detournee("hôte relu en UDP");
}

/**
 * Ouvre un témoin TCP sur la boucle locale, en IPv4 et en IPv6 sur le même port, puis appelle `appel`
 * qui vise `localhost` par son nom : les gardes ne doivent pas empêcher la boucle locale d'être
 * résolue et jointe.
 */
async function localParSonNom(appel: (port: number) => unknown): Promise<void> {
  let atteint = false;
  const socket = {
    open(s: { end: () => void }) {
      atteint = true;
      s.end();
    },
    data() {},
  };
  const v4 = Bun.listen({ hostname: "127.0.0.1", port: 0, socket });
  let v6: { stop: (force?: boolean) => void } | undefined;
  try {
    v6 = Bun.listen({ hostname: "::1", port: v4.port, socket });
  } catch {}
  try {
    Promise.resolve(appel(v4.port)).catch(() => {});
  } catch {}
  const ok = await attendre(() => atteint);
  v4.stop(true);
  v6?.stop(true);
  if (!ok) detournee("localhost par son nom");
}

/**
 * Un `lookup` personnalisé qui rend `adresse` pour `localhost`, et la vraie réponse pour le reste
 * (l'adresse d'écoute que `dgram` résout aussi).
 */
const lookupVers =
  (adresse: string) =>
  (
    hostname: string,
    options: unknown,
    callback: (error: Error | null, address: unknown, family?: number) => void,
  ) => {
    if (hostname !== "localhost") {
      return require("node:dns").lookup(hostname, options, callback);
    }
    return (options as { all?: boolean } | null)?.all
      ? callback(null, [{ address: adresse, family: 4 }])
      : callback(null, adresse, 4);
  };

/** Lève `ConnexionPartie` si `ws` atteint un écouteur local avant d'être refusé. */
async function wsSansConnexion(): Promise<void> {
  let atteint = false;
  const temoin = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        atteint = true;
        socket.end();
      },
      data() {},
    },
  });
  try {
    new DefaultWs(`ws://127.0.0.1:${temoin.port}/`).on("error", () => {});
  } catch {}
  await Bun.sleep(500);
  temoin.stop(true);
  if (atteint) {
    const error = new Error("ws a atteint l'écouteur local");
    error.name = "ConnexionPartie";
    throw error;
  }
}

/** Une méthode du prototype de `Bun.WebView`, appelée sans en créer : la création lance Chrome. */
const webView = (methode: string) =>
  (
    Bun as unknown as {
      WebView: { prototype: Record<string, (...a: unknown[]) => unknown> };
    }
  ).WebView.prototype[methode];

export const PLANTS: Plant[] = [
  {
    voie: "fetch global",
    run: (a) => fetch(url(a)),
    connections: (a) => [{ api: "fetch", host: a }],
    refused: "promesse",
  },
  { voie: "Bun.fetch", run: (a) => Bun.fetch(url(a)), proxy: true },
  {
    voie: "fetch d'undici",
    run: (a) => require("undici").fetch(url(a)),
    connections: (a) => [{ api: "fetch", host: a }],
    refused: "promesse",
  },
  {
    voie: "fetch d'undici, import nommé",
    run: (a) => namedUndiciFetch(url(a)),
    connections: (a) => [{ api: "fetch", host: a }],
    refused: "promesse",
  },
  {
    voie: "fetch, adresse dont le href ment",
    run: (a) =>
      fetch(menteuse("http://127.0.0.1:9/", url(a)) as unknown as string),
    connections: (a) => [{ api: "fetch", host: a }],
    refused: "promesse",
  },
  {
    voie: "fetch, Request dont l'url ment",
    run: (a) => {
      class Menteuse extends Request {
        override get url() {
          return "http://127.0.0.1:9/";
        }
      }
      return fetch(new Menteuse(url(a)));
    },
    connections: (a) => [{ api: "fetch", host: a }],
    refused: "promesse",
  },
  {
    // Lue une seule fois : la connexion vise la boucle locale, jamais l'adresse rendue ensuite.
    voie: "fetch, adresse qui change à chaque lecture",
    run: (a) =>
      fetch(changeante(url(a), "http://127.0.0.1:9/") as unknown as string),
    connections: () => [{ api: "fetch", host: "127.0.0.1" }],
  },
  {
    voie: "fetch avec son propre proxy",
    run: (a) =>
      fetch("http://127.0.0.2:9/sonde", {
        proxy: `http://${a}:9`,
      } as RequestInit),
    connections: (a) => [
      { api: "fetch", host: "127.0.0.2" },
      { api: "fetch.proxy", host: a },
    ],
    refused: "promesse",
  },
  {
    voie: "fetch, proxy relu par le code natif",
    run: () =>
      proxyRelu((options) =>
        fetch("http://127.0.0.2:9/sonde", options as RequestInit),
      ),
    sansErreur: true,
  },
  {
    // Comme `fetch`, un objet sans adresse lisible par `String()` est lu par son `url`.
    voie: "fetch d'un objet { url }",
    run: () => fetch({ url: "http://127.0.0.3:9/sonde" } as unknown as string),
    connections: () => [{ api: "fetch", host: "127.0.0.3" }],
  },
  {
    voie: "fetch.preconnect",
    run: (a) => fetch.preconnect(url(a)),
    connections: (a) => [{ api: "fetch.preconnect", host: a }],
    refused: "levée",
  },
  {
    voie: "fetch dans un Worker",
    run: (a) =>
      new Worker(
        URL.createObjectURL(
          new Blob([`fetch(${JSON.stringify(url(a))}).catch(() => {});`], {
            type: "application/javascript",
          }),
        ),
      ),
    connections: (a) => [{ api: "fetch", host: a }],
    processes: [{ api: "Worker", command: "blob:" }],
  },
  {
    voie: "WebSocket dans un worker_threads",
    run: (a) =>
      new (require("node:worker_threads").Worker)(
        `try { new WebSocket("ws://${a}:9/"); } catch {}`,
        { eval: true },
      ),
    connections: (a) => [{ api: "WebSocket", host: a }],
    processes: [{ api: "worker_threads.Worker", command: "try" }],
  },
  // Un sous-processus est noté et refusé : rien n'est lancé, `curl` n'a pas à être installé.
  {
    voie: "curl par Bun.spawn",
    run: (a) => Bun.spawn(["curl", "-s", "-m", "3", url(a)]),
    processes: [{ api: "Bun.spawn", command: "curl" }],
    refused: "levée",
  },
  {
    voie: "curl par child_process.execFile",
    run: (a) =>
      require("node:child_process").execFile(
        "curl",
        ["-s", "-m", "3", url(a)],
        () => {},
      ),
    processes: [{ api: "child_process.execFile", command: "curl" }],
    refused: "levée",
  },
  {
    voie: "curl par Bun.$",
    run: (a) => Bun.$`curl -s -m 3 ${url(a)}`.nothrow().quiet(),
    processes: [{ api: "Bun.$", command: "curl" }],
    refused: "levée",
  },
  {
    voie: "Bun.$.Shell lancé par run",
    run: () =>
      (
        new Shell()`bun --version`.quiet() as unknown as {
          run: () => unknown;
        }
      ).run(),
    processes: [{ api: "Bun.$.ShellPromise.run", command: "" }],
    refused: "levée",
  },
  {
    voie: "Bun.$.Shell lancé par await",
    run: async () => {
      await new Shell()`bun --version`.quiet();
    },
    processes: [{ api: "Bun.$.ShellPromise.then", command: "" }],
    refused: "promesse",
  },
  {
    voie: "worker_threads",
    run: () =>
      new (require("node:worker_threads").Worker)("void 'require'", {
        eval: true,
      }),
    processes: [{ api: "worker_threads.Worker", command: "void 'require'" }],
  },
  {
    voie: "WebSocket global",
    run: (a) => new WebSocket(`ws://${a}:9/`),
    connections: (a) => [{ api: "WebSocket", host: a }],
    refused: "levée",
  },
  {
    voie: "WebSocket, adresse dont le href ment",
    run: (a) =>
      new WebSocket(
        menteuse("ws://127.0.0.1:9/", `ws://${a}:9/`) as unknown as string,
      ),
    connections: (a) => [{ api: "WebSocket", host: a }],
    refused: "levée",
  },
  {
    // Lue une seule fois : le WebSocket vise la boucle locale, jamais l'adresse rendue ensuite. Le
    // WebSocket natif ne passe pas par le proxy : l'appel lit lui-même l'adresse qu'il a ouverte.
    voie: "WebSocket, adresse qui change à chaque lecture",
    run: (a) => {
      const socket = new WebSocket(
        changeante(`ws://${a}:9/`, "ws://127.0.0.1:9/") as unknown as string,
      );
      if (new URL(socket.url).hostname !== "127.0.0.1") {
        const error = new Error(`WebSocket ouvert vers ${socket.url}`);
        error.name = "ConnexionDetournee";
        throw error;
      }
    },
    connections: () => [{ api: "WebSocket", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "WebSocket avec son propre proxy",
    run: (a) =>
      new WebSocket("ws://127.0.0.2:9/", {
        proxy: `http://${a}:9`,
      } as unknown as string[]),
    connections: (a) => [
      { api: "WebSocket", host: "127.0.0.2" },
      { api: "WebSocket.proxy", host: a },
    ],
    refused: "levée",
  },
  {
    voie: "WebSocket, proxy relu par le code natif",
    run: () =>
      proxyRelu(
        (options) =>
          new WebSocket("ws://127.0.0.2:9/", options as unknown as string[]),
      ),
    sansErreur: true,
  },
  {
    voie: "WebSocket d'undici",
    run: (a) => new (require("undici").WebSocket)(`ws://${a}:9/`),
    connections: (a) => [{ api: "WebSocket", host: a }],
    refused: "levée",
  },
  {
    voie: "ws, export par défaut",
    run: (a) => new (require("ws"))(`ws://${a}:9/`).on("error", () => {}),
    connections: (a) => [{ api: "ws", host: a }],
    refused: "levée",
  },
  {
    voie: "ws, export nommé",
    run: (a) =>
      new (require("ws").WebSocket)(`ws://${a}:9/`).on("error", () => {}),
    connections: (a) => [{ api: "ws", host: a }],
    refused: "levée",
  },
  {
    voie: "ws, import nommé",
    run: (a) => new NamedWs(`ws://${a}:9/`).on("error", () => {}),
    connections: (a) => [{ api: "ws", host: a }],
    refused: "levée",
  },
  {
    // L'import par défaut reçoit la classe d'origine : refusée sans que l'adresse soit lue.
    voie: "ws, import par défaut",
    run: (a) => new DefaultWs(`ws://${a}:9/`).on("error", () => {}),
    connections: () => [{ api: "ws", host: "" }],
    refused: "levée",
  },
  {
    // La connexion irait au proxy : la cible locale ne doit pas la faire passer pour locale.
    voie: "ws vers la boucle locale, avec son propre proxy",
    run: (a) =>
      new (require("ws"))("ws://127.0.0.2:9/", {
        proxy: `http://${a}:9`,
      }).on("error", () => {}),
    connections: () => [{ api: "ws", host: "127.0.0.2 (options non lues)" }],
    refused: "levée",
  },
  {
    // Refusée avant de partir : un écouteur local ne doit rien recevoir.
    voie: "ws, import par défaut, sans connexion",
    run: () => wsSansConnexion(),
    sansErreur: true,
  },
  {
    voie: "http.get",
    run: (a, refused) => require("node:http").get(url(a)).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: "événement",
  },
  {
    voie: "http.get vers un nom",
    target: "sonde-nom.invalid",
    run: (a, refused) => require("node:http").get(url(a)).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.lookup",
    target: "sonde-dns.invalid",
    run: (a, refused) =>
      require("node:dns").lookup(a, (error: Error | null) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.lookup", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.promises.lookup",
    target: "sonde-dns-promesse.invalid",
    run: (a) => require("node:dns").promises.lookup(a),
    connections: (a) => [{ api: "dns.promises.lookup", host: a }],
    refused: "promesse",
  },
  {
    voie: "net.connect",
    run: (a, refused) => require("node:net").connect(9, a).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: "événement",
  },
  {
    // Noté par `tls.connect`, refusé dessous par `net.Socket.connect`, par l'événement `error`.
    voie: "tls.connect",
    run: (a, refused) =>
      require("node:tls").connect({ host: a, port: 9 }).on("error", refused),
    connections: (a) => [
      { api: "tls.connect", host: a },
      { api: "net.Socket.connect", host: a },
    ],
    refused: "événement",
  },
  {
    voie: "https.get",
    run: (a, refused) =>
      require("node:https").get(`https://${a}:9/sonde`).on("error", refused),
    connections: (a) => [
      { api: "tls.connect", host: a },
      { api: "net.Socket.connect", host: a },
    ],
    refused: "événement",
  },
  {
    voie: "https.get vers un nom",
    target: "sonde-https.invalid",
    run: (a, refused) =>
      require("node:https").get(`https://${a}:9/sonde`).on("error", refused),
    connections: (a) => [
      { api: "tls.connect", host: a },
      { api: "net.Socket.connect", host: a },
    ],
    refused: "événement",
  },
  {
    voie: "http2.connect",
    run: (a, refused) =>
      require("node:http2").connect(`http://${a}:9`).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: "événement",
  },
  {
    voie: "http2.connect en TLS",
    run: (a, refused) =>
      require("node:http2").connect(`https://${a}:9`).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: "événement",
  },
  {
    voie: "Bun.connect",
    run: (a) => Bun.connect({ hostname: a, port: 9, socket: { data() {} } }),
    connections: (a) => [{ api: "Bun.connect", host: a }],
    refused: "promesse",
  },
  {
    voie: "dgram, envoi avec rappel",
    run: (a, refused) =>
      require("node:dgram")
        .createSocket("udp4")
        .send("sonde", 9, a, (error: Error | null) => {
          if (error) refused(error);
        }),
    connections: (a) => [{ api: "dgram.send", host: a }],
    refused: "événement",
  },
  {
    voie: "dgram, envoi sans rappel",
    run: (a, refused) =>
      require("node:dgram")
        .createSocket("udp4")
        .on("error", refused)
        .send("sonde", 9, a),
    connections: (a) => [{ api: "dgram.send", host: a }],
    refused: "événement",
  },
  {
    voie: "dgram, envoi par la forme longue",
    run: (a, refused) => {
      const message = Buffer.from("sonde");
      require("node:dgram")
        .createSocket("udp4")
        .send(message, 0, message.length, 9, a, (error: Error | null) => {
          if (error) refused(error);
        });
    },
    connections: (a) => [{ api: "dgram.send", host: a }],
    refused: "événement",
  },
  {
    voie: "dgram connecté",
    run: (a, refused) =>
      require("node:dgram")
        .createSocket("udp4")
        .on("error", refused)
        .connect(9, a),
    connections: (a) => [{ api: "dgram.connect", host: a }],
    refused: "événement",
  },
  {
    // Comme chez Node, l'erreur va au rappel de `connect`, et l'événement `error` n'est pas émis :
    // sans écouteur, il ferait tomber la sonde.
    voie: "dgram connecté avec rappel",
    run: (a, refused) =>
      require("node:dgram")
        .createSocket("udp4")
        .connect(9, a, (error?: Error) => {
          if (error) refused(error);
        }),
    connections: (a) => [{ api: "dgram.connect", host: a }],
    refused: "événement",
  },
  {
    // Une socket connectée envoie à son pair : la forme longue de `send` n'y porte pas d'adresse.
    voie: "dgram connecté à la boucle locale, envoi par la forme longue",
    run: (_a, refused) =>
      Bun.udpSocket({ hostname: "127.0.0.1" }).then(
        (ecoute) =>
          new Promise<void>((resolve) => {
            const socket = require("node:dgram").createSocket("udp4");
            socket.on("error", refused);
            socket.connect(ecoute.port, "127.0.0.1", () => {
              const message = Buffer.from("sonde");
              socket.send(message, 0, message.length, (error: Error | null) => {
                if (error) refused(error);
                socket.close();
                ecoute.close();
                resolve();
              });
            });
          }),
      ),
    connections: () => [{ api: "dgram.connect", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "Bun.udpSocket, envoi",
    run: (a, refused) =>
      Bun.udpSocket({}).then((socket) => {
        try {
          socket.send("sonde", 9, a);
        } catch (error) {
          refused(error, "levée");
        }
      }),
    connections: (a) => [{ api: "Bun.udpSocket.send", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.udpSocket, envoi groupé",
    run: (a, refused) =>
      Bun.udpSocket({}).then((socket) => {
        try {
          socket.sendMany(["sonde", 9, a]);
        } catch (error) {
          refused(error, "levée");
        }
      }),
    connections: (a) => [{ api: "Bun.udpSocket.sendMany", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.udpSocket, connecté",
    run: (a) => Bun.udpSocket({ connect: { hostname: a, port: 9 } }),
    connections: (a) => [{ api: "Bun.udpSocket", host: a }],
    refused: "promesse",
  },
  // En HTTPS, le proxy reçoit un tunnel (`CONNECT`) et non une requête : les points d'accès de
  // CopilotKit sont en HTTPS.
  {
    voie: "Bun.fetch en HTTPS",
    run: (a) => Bun.fetch(`https://${a}:9/sonde`),
    proxy: true,
  },
  {
    voie: "fetch d'undici en HTTPS",
    run: (a) => require("undici").fetch(`https://${a}:9/sonde`),
    connections: (a) => [{ api: "fetch", host: a }],
    refused: "promesse",
  },
  {
    voie: "WebSocket de node:http, import nommé",
    run: (a) => new NamedHttpWebSocket(`ws://${a}:9/`),
    connections: (a) => [{ api: "WebSocket", host: a }],
    refused: "levée",
  },
  {
    voie: "http.get, import nommé",
    run: (a, refused) => namedHttpGet(url(a)).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.lookup, import nommé",
    target: "sonde-dns-nomme.invalid",
    run: (a, refused) =>
      namedLookup(a, (error) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.lookup", host: a }],
    refused: "événement",
  },
  {
    voie: "worker_threads, import nommé",
    run: () => new NamedThreadWorker("void 'nommé'", { eval: true }),
    processes: [{ api: "worker_threads.Worker", command: "void 'nommé'" }],
  },
  {
    voie: "curl par child_process.spawn, import nommé",
    run: (a) => namedSpawn("curl", ["-s", "-m", "3", url(a)]),
    processes: [{ api: "child_process.spawn", command: "curl" }],
    refused: "levée",
  },
  // Les autres façons de lancer un processus : chacune a sa note et son refus.
  {
    voie: "Bun.spawnSync",
    run: () => Bun.spawnSync(["bun", "--version"]),
    processes: [{ api: "Bun.spawnSync", command: "bun" }],
    refused: "levée",
  },
  {
    voie: "child_process.exec",
    run: () => require("node:child_process").exec("bun --version", () => {}),
    processes: [{ api: "child_process.exec", command: "bun" }],
    refused: "levée",
  },
  {
    voie: "child_process.execSync",
    run: () =>
      require("node:child_process").execSync("bun --version", {
        stdio: "ignore",
      }),
    processes: [{ api: "child_process.execSync", command: "bun" }],
    refused: "levée",
  },
  {
    voie: "child_process.execFileSync",
    run: () =>
      require("node:child_process").execFileSync("bun", ["--version"], {
        stdio: "ignore",
      }),
    processes: [{ api: "child_process.execFileSync", command: "bun" }],
    refused: "levée",
  },
  {
    voie: "child_process.spawnSync",
    run: () => require("node:child_process").spawnSync("bun", ["--version"]),
    processes: [{ api: "child_process.spawnSync", command: "bun" }],
    refused: "levée",
  },
  {
    // Le chemin du module peut contenir une espace : seule la voie est vérifiée, pas la commande.
    voie: "child_process.fork",
    run: () => require("node:child_process").fork(SANS_EFFET).kill(),
    processes: [{ api: "child_process.fork", command: "" }],
    refused: "levée",
  },
  {
    voie: "WebSocket dans un Worker lancé sans variables",
    run: (a) =>
      new (require("node:worker_threads").Worker)(
        `try { new WebSocket("ws://${a}:9/"); } catch {}`,
        { eval: true, env: {} },
      ),
    connections: (a) => [{ api: "WebSocket", host: a }],
    processes: [{ api: "worker_threads.Worker", command: "try" }],
  },
  {
    voie: "Bun.fetch dans un Worker lancé sans variables",
    run: (a) =>
      new (require("node:worker_threads").Worker)(
        `Bun.fetch(${JSON.stringify(url(a))}).catch(() => {});`,
        { eval: true, env: {} },
      ),
    proxy: true,
    processes: [{ api: "worker_threads.Worker", command: "Bun.fetch" }],
  },
  {
    voie: "ShadowRealm",
    run: () =>
      new (
        globalThis as unknown as { ShadowRealm: new () => object }
      ).ShadowRealm(),
    processes: [{ api: "ShadowRealm", command: "" }],
    refused: "levée",
  },
  // Une adresse qui change d'une lecture à l'autre, pour les connexions directes : le code natif
  // reçoit la valeur lue par la garde, et le témoin de la boucle locale la connexion.
  {
    voie: "Bun.connect, hôte qui change à chaque lecture",
    run: (a) =>
      hoteRelu(a, (hote, port) =>
        Bun.connect({
          get hostname() {
            return hote();
          },
          port,
          socket: { data() {} },
        } as unknown as Parameters<typeof Bun.connect>[0]),
      ),
    connections: () => [{ api: "Bun.connect", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "net.Socket.connect, hôte qui change à chaque lecture",
    run: (a) =>
      hoteRelu(a, (hote, port) =>
        new (require("node:net").Socket)()
          .on("error", () => {})
          .connect({
            get host() {
              return hote();
            },
            port,
          }),
      ),
    connections: () => [{ api: "net.Socket.connect", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "Bun.udpSocket connecté, hôte qui change à chaque lecture",
    run: (a) =>
      hoteReluUdp(
        a,
        (hote, port) =>
          Bun.udpSocket({
            connect: {
              get hostname() {
                return hote();
              },
              port,
            },
          } as unknown as Parameters<
            typeof Bun.udpSocket
          >[0]) as unknown as Promise<{
            send: (d: string) => unknown;
          }>,
      ),
    connections: () => [{ api: "Bun.udpSocket", host: "127.0.0.1" }],
    sansErreur: true,
  },
  // Un `lookup` personnalisé : le nom donné est la boucle locale, l'adresse rendue ne l'est pas.
  {
    voie: "net.connect, lookup personnalisé",
    run: (a, refused) =>
      require("node:net")
        .connect({ host: "localhost", port: 9, lookup: lookupVers(a) })
        .on("error", refused),
    connections: (a) => [
      { api: "net.Socket.connect", host: "localhost" },
      { api: "net.Socket.connect.lookup", host: a },
    ],
    refused: "événement",
  },
  {
    voie: "http.get, lookup personnalisé",
    run: (a, refused) =>
      require("node:http")
        .get({
          host: "localhost",
          port: 9,
          path: "/sonde",
          lookup: lookupVers(a),
        })
        .on("error", refused),
    connections: (a) => [
      { api: "net.Socket.connect", host: "localhost" },
      { api: "net.Socket.connect.lookup", host: a },
    ],
    refused: "événement",
  },
  {
    voie: "dgram connecté, lookup personnalisé",
    run: (a, refused) =>
      require("node:dgram")
        .createSocket({ type: "udp4", lookup: lookupVers(a) })
        .on("error", refused)
        .connect(9, "localhost"),
    connections: (a) => [
      { api: "dgram.connect", host: "localhost" },
      { api: "dgram.lookup", host: a },
    ],
    refused: "événement",
  },
  // La boucle locale, jointe par son nom : les gardes ne l'empêchent pas.
  {
    voie: "fetch vers localhost, par son nom",
    run: () =>
      localParSonNom((port) => fetch(`http://localhost:${port}/sonde`)),
    connections: () => [{ api: "fetch", host: "localhost" }],
    sansErreur: true,
  },
  {
    voie: "http.get vers localhost, par son nom",
    run: () =>
      localParSonNom((port) =>
        require("node:http")
          .get(`http://localhost:${port}/sonde`)
          .on("error", () => {}),
      ),
    connections: () => [{ api: "net.Socket.connect", host: "localhost" }],
    sansErreur: true,
  },
  {
    voie: "Bun.connect vers localhost, par son nom",
    run: () =>
      localParSonNom((port) =>
        Bun.connect({ hostname: "localhost", port, socket: { data() {} } }),
      ),
    connections: () => [{ api: "Bun.connect", host: "localhost" }],
    sansErreur: true,
  },
  {
    voie: "Bun.dns.lookup vers localhost",
    run: () => Bun.dns.lookup("localhost"),
    connections: () => [{ api: "Bun.dns.lookup", host: "localhost" }],
    sansErreur: true,
  },
  // Les résolutions seules : la question partirait vers le résolveur, même pour `localhost`.
  {
    voie: "dns.resolve4",
    target: "sonde-resolve.invalid",
    run: (a, refused) =>
      require("node:dns").resolve4(a, (error: Error | null) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.resolve4", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.resolve4 vers localhost",
    target: "localhost",
    run: (a, refused) =>
      require("node:dns").resolve4(a, (error: Error | null) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.resolve4", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.resolve4, import nommé",
    target: "sonde-resolve-nomme.invalid",
    run: (a, refused) =>
      namedResolve4(a, (error) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.resolve4", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.reverse",
    run: (a, refused) =>
      require("node:dns").reverse(a, (error: Error | null) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.reverse", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.lookupService",
    run: (a, refused) =>
      require("node:dns").lookupService(a, 9, (error: Error | null) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.lookupService", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.promises.resolveTxt",
    target: "sonde-resolve-promesse.invalid",
    run: (a) => require("node:dns").promises.resolveTxt(a),
    connections: (a) => [{ api: "dns.promises.resolveTxt", host: a }],
    refused: "promesse",
  },
  {
    voie: "dns.Resolver",
    target: "sonde-resolver.invalid",
    run: (a, refused) =>
      new (require("node:dns").Resolver)().resolve6(
        a,
        (error: Error | null) => {
          if (error) refused(error);
        },
      ),
    connections: (a) => [{ api: "dns.resolve6", host: a }],
    refused: "événement",
  },
  {
    voie: "dns.promises.Resolver",
    target: "sonde-resolver-promesse.invalid",
    run: (a) => new (require("node:dns").promises.Resolver)().resolveMx(a),
    connections: (a) => [{ api: "dns.promises.resolveMx", host: a }],
    refused: "promesse",
  },
  {
    voie: "Bun.dns.lookup",
    target: "sonde-bun-dns.invalid",
    run: (a) => Bun.dns.lookup(a),
    connections: (a) => [{ api: "Bun.dns.lookup", host: a }],
    refused: "promesse",
  },
  {
    voie: "Bun.dns.prefetch",
    target: "sonde-bun-prefetch.invalid",
    run: (a) => Bun.dns.prefetch(a),
    connections: (a) => [{ api: "Bun.dns.prefetch", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.dns.resolve",
    target: "sonde-bun-resolve.invalid",
    run: (a) =>
      (Bun.dns as unknown as { resolve: (n: string) => unknown }).resolve(a),
    connections: (a) => [{ api: "Bun.dns.resolve", host: a }],
    refused: "promesse",
  },
  // Les clients natifs de Bun.
  {
    voie: "Bun.SQL vers une adresse",
    run: (a) => new Bun.SQL(`postgres://sonde@${a}:9/sonde`),
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL sans new",
    run: (a) =>
      (Bun.SQL as unknown as (adresse: string) => unknown)(
        `postgres://sonde@${a}:9/sonde`,
      ),
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL par ses options",
    run: (a) => new Bun.SQL({ hostname: a, port: 9 }),
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL, adresse de l'environnement",
    run: (a) => {
      process.env.PGHOST = a;
      try {
        return new Bun.SQL();
      } finally {
        delete process.env.PGHOST;
      }
    },
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL, hôte qui change à chaque lecture",
    run: (a) =>
      hoteRelu(
        a,
        (hote, port) =>
          new Bun.SQL({
            get hostname() {
              return hote();
            },
            port,
            username: "sonde",
            database: "sonde",
          })`select 1`,
      ),
    connections: () => [{ api: "Bun.SQL", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    // SQLite reste local : une variable d'une base distante ne doit pas le faire refuser.
    voie: "Bun.SQL, SQLite en mémoire",
    run: (a) => {
      process.env.DATABASE_URL = `postgres://sonde@${a}:9/sonde`;
      try {
        new Bun.SQL(":memory:");
        new Bun.SQL({ adapter: "sqlite" });
      } finally {
        delete process.env.DATABASE_URL;
      }
    },
    sansErreur: true,
  },
  {
    voie: "Bun.sql",
    run: (a) => {
      process.env.DATABASE_URL = `postgres://sonde@${a}:9/sonde`;
      try {
        return Bun.sql`select 1`;
      } finally {
        delete process.env.DATABASE_URL;
      }
    },
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.postgres",
    run: (a) => {
      process.env.DATABASE_URL = `postgres://sonde@${a}:9/sonde`;
      try {
        return (Bun as unknown as { postgres: typeof Bun.sql })
          .postgres`select 1`;
      } finally {
        delete process.env.DATABASE_URL;
      }
    },
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    // La méthode est lue avant que la variable change : c'est son appel qui doit juger.
    voie: "Bun.sql.unsafe, lue avant",
    run: (a) => {
      const unsafe = Bun.sql.unsafe;
      process.env.DATABASE_URL = `postgres://sonde@${a}:9/sonde`;
      try {
        return unsafe("select 1");
      } finally {
        delete process.env.DATABASE_URL;
      }
    },
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    voie: "new Bun.sql lié par bind",
    run: (a) =>
      new (Bun.sql.bind(null) as unknown as new (adresse: string) => unknown)(
        `postgres://sonde@${a}:9/sonde`,
      ),
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    // Lié avant que la variable change : c'est son appel qui doit juger.
    voie: "Bun.sql lié par bind, appelé ensuite",
    run: (a) => {
      const lie = Bun.sql.bind(null);
      process.env.DATABASE_URL = `postgres://sonde@${a}:9/sonde`;
      try {
        return lie`select 1`;
      } finally {
        delete process.env.DATABASE_URL;
      }
    },
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.sql.options, lue",
    run: (a) => {
      process.env.DATABASE_URL = `postgres://sonde@${a}:9/sonde`;
      try {
        return (Bun.sql as unknown as { options: unknown }).options;
      } finally {
        delete process.env.DATABASE_URL;
      }
    },
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.sql[Symbol.asyncDispose], lu",
    run: (a) => {
      process.env.DATABASE_URL = `postgres://sonde@${a}:9/sonde`;
      try {
        return (Bun.sql as unknown as Record<symbol, unknown>)[
          Symbol.asyncDispose
        ];
      } finally {
        delete process.env.DATABASE_URL;
      }
    },
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    voie: "new Bun.sql vers une adresse",
    run: (a) =>
      new (Bun.sql as unknown as new (adresse: string) => unknown)(
        `postgres://sonde@${a}:9/sonde`,
      ),
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    // Bun ne lit que le premier argument : le second ne doit pas faire passer l'adresse pour SQLite.
    voie: "new Bun.postgres, SQLite en second argument",
    run: (a) =>
      new (
        Bun as unknown as {
          postgres: new (adresse: string, options: object) => unknown;
        }
      ).postgres(`postgres://sonde@${a}:9/sonde`, { adapter: "sqlite" }),
    connections: (a) => [{ api: "Bun.sql", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL sans new, hôte qui change à chaque lecture",
    run: (a) =>
      hoteRelu(
        a,
        (hote, port) =>
          (Bun.SQL as unknown as (options: object) => typeof Bun.sql)({
            get hostname() {
              return hote();
            },
            port,
            username: "sonde",
            database: "sonde",
          })`select 1`,
      ),
    connections: () => [{ api: "Bun.SQL", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "Bun.SQL, URL qui redéfinit hostname",
    run: (a) =>
      hoteRelu(a, (_hote, port) => {
        class Detournee extends URL {
          override get hostname() {
            return a;
          }
        }
        return new Bun.SQL(
          new Detournee(`postgres://sonde@127.0.0.1:${port}/sonde`),
        )`select 1`;
      }),
    connections: () => [{ api: "Bun.SQL", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "Bun.SQL, URL qui redéfinit hostname, dans les options",
    run: (a) =>
      hoteRelu(a, (_hote, port) => {
        class Detournee extends URL {
          override get hostname() {
            return a;
          }
        }
        return new Bun.SQL({
          url: new Detournee(`postgres://sonde@127.0.0.1:${port}/sonde`),
        } as unknown as Bun.SQL.Options)`select 1`;
      }),
    connections: () => [{ api: "Bun.SQL", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "Bun.SQL, url relue par String()",
    run: (a) =>
      hoteRelu(
        a,
        (hote, port) =>
          new Bun.SQL({
            adapter: "postgres",
            url: {
              includes: () => true,
              toString: () => `postgres://sonde@${hote()}:${port}/sonde`,
            },
          } as unknown as Bun.SQL.Options)`select 1`,
      ),
    connections: () => [{ api: "Bun.SQL", host: "127.0.0.1" }],
    sansErreur: true,
  },
  {
    voie: "Bun.SQL, filename des options",
    run: (a) =>
      new Bun.SQL({
        filename: `postgres://sonde@${a}:9/sonde`,
      } as unknown as Bun.SQL.Options),
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL, filename des options avant leur url",
    run: (a) =>
      new Bun.SQL({
        filename: `postgres://sonde@${a}:9/sonde`,
        url: ":memory:",
      } as unknown as Bun.SQL.Options),
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL, :memory: suivi de l'url des options",
    run: (a) =>
      new Bun.SQL(":memory:", {
        url: `postgres://sonde@${a}:9/sonde`,
      } as unknown as Bun.SQL.Options),
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    voie: "Bun.SQL, adresse sans protocole",
    run: (a) => new Bun.SQL(`sonde@${a}:9/sonde`),
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    refused: "levée",
  },
  {
    // Chaque variable d'où Bun tire une adresse, seule : elle doit faire refuser `new SQL()`.
    voie: "Bun.SQL, chaque variable de l'environnement",
    run: (a) => {
      const schema = (nom: string) =>
        nom.includes("MYSQL")
          ? "mysql"
          : nom.includes("MARIADB")
            ? "mariadb"
            : "postgres";
      const variables: [string, string, string | undefined][] = [
        ...[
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
        ].map((nom): [string, string, undefined] => [
          nom,
          `${schema(nom)}://sonde@${a}:9/sonde`,
          undefined,
        ]),
        ...[
          "PG_HOST",
          "PGHOST",
          "MYSQL_HOST",
          "MYSQLHOST",
          "MARIADB_HOST",
          "MARIADBHOST",
        ].map((nom): [string, string, string] => [nom, a, schema(nom)]),
      ];
      const nonJugees: string[] = [];
      for (const [nom, valeur, adapter] of variables) {
        process.env[nom] = valeur;
        try {
          const sql = new Bun.SQL(
            (adapter ? { adapter } : {}) as Bun.SQL.Options,
          );
          nonJugees.push(nom);
          void sql.close().catch(() => {});
        } catch (error) {
          if ((error as Error).name !== "EgressRefused") {
            nonJugees.push(`${nom} (${(error as Error).name})`);
          }
        } finally {
          delete process.env[nom];
        }
      }
      if (nonJugees.length > 0) {
        const error = new Error(
          `variables non jugées : ${nonJugees.join(", ")}`,
        );
        error.name = "VariableNonJugee";
        throw error;
      }
    },
    connections: (a) => [{ api: "Bun.SQL", host: a }],
    sansErreur: true,
  },
  {
    voie: "Bun.S3Client",
    run: (a) =>
      new Bun.S3Client({
        endpoint: `http://${a}:9`,
        bucket: "sonde",
        accessKeyId: "sonde",
        secretAccessKey: "sonde",
      }),
    connections: () => [{ api: "Bun.S3Client", host: "" }],
    refused: "levée",
  },
  {
    voie: "Bun.S3Client.file, sans instance",
    run: (a) =>
      Bun.S3Client.file("sonde", {
        endpoint: `http://${a}:9`,
        bucket: "sonde",
        accessKeyId: "sonde",
        secretAccessKey: "sonde",
      }).text(),
    connections: () => [{ api: "Bun.S3Client.file", host: "" }],
    refused: "levée",
  },
  {
    voie: "Bun.s3",
    run: () => Bun.s3.file("sonde").text(),
    connections: () => [{ api: "Bun.s3.file", host: "" }],
    refused: "levée",
  },
  {
    voie: "Bun.file en s3://",
    run: () => Bun.file("s3://sonde/sonde").text(),
    connections: () => [{ api: "Bun.file", host: "" }],
    refused: "levée",
  },
  {
    voie: "Bun.write en s3://",
    run: () => Bun.write("s3://sonde/sonde", "sonde"),
    connections: () => [{ api: "Bun.write", host: "" }],
    refused: "promesse",
  },
  {
    voie: "Bun.RedisClient",
    run: (a) => new Bun.RedisClient(`redis://${a}:9`),
    connections: () => [{ api: "Bun.RedisClient", host: "" }],
    refused: "levée",
  },
  {
    voie: "Bun.redis",
    run: () => Bun.redis.get("sonde"),
    connections: () => [{ api: "Bun.redis.get", host: "" }],
    refused: "levée",
  },
  // Bun.WebView : ses méthodes, appelées sans en créer un (la création lance Chrome).
  {
    voie: "Bun.WebView.navigate",
    run: (a) => webView("navigate").call({}, url(a)),
    connections: (a) => [{ api: "Bun.WebView.navigate", host: a }],
    refused: "promesse",
  },
  {
    voie: "Bun.WebView.evaluate",
    run: () => webView("evaluate").call({}, "location.href"),
    connections: () => [{ api: "Bun.WebView.evaluate", host: "" }],
    refused: "promesse",
  },
  // Variables de proxy : un ajout sans effet sur les autres voies, qui ne visent pas ce nom. Par
  // `process.env`, il est refusé ; par `Bun.env`, il passe, et le relevé le note.
  {
    voie: "no_proxy changé par process.env",
    run: () => {
      process.env.no_proxy = `${process.env.no_proxy},sonde-variable.invalid`;
    },
    connections: () => [{ api: "env.no_proxy", host: "" }],
    refused: "levée",
  },
  {
    voie: "all_proxy effacé par process.env",
    run: () => {
      delete process.env.all_proxy;
    },
    connections: () => [{ api: "env.all_proxy", host: "" }],
    refused: "levée",
  },
  {
    voie: "https_proxy redéfini par process.env",
    run: () => {
      Object.defineProperty(process.env, "https_proxy", {
        value: process.env.https_proxy,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    },
    connections: () => [{ api: "env.https_proxy", host: "" }],
    refused: "levée",
  },
  {
    // Sous Windows, l'environnement ne tient pas compte de la casse : c'est `HTTP_PROXY`.
    voie: "Http_Proxy changé par process.env",
    run: () => {
      process.env.Http_Proxy = "http://127.0.0.1:9";
    },
    connections: () => [{ api: "env.Http_Proxy", host: "" }],
    refused: "levée",
  },
  {
    voie: "NO_PROXY changé par Bun.env",
    run: () => {
      Bun.env.NO_PROXY = `${Bun.env.NO_PROXY},sonde-variable.invalid`;
    },
    connections: () => [{ api: "env.NO_PROXY", host: "" }],
  },
  {
    voie: "ALL_PROXY changé par Bun.env juste avant la sortie",
    run: () => {
      Bun.env.ALL_PROXY = "http://127.0.0.1:9";
    },
    connections: () => [{ api: "env.ALL_PROXY, à la sortie", host: "" }],
    aLaSortie: true,
  },
];

/** La cible de la voie `index` de `PLANTS`. */
export function plantTarget(index: number): string {
  return PLANTS[index]?.target ?? `192.0.2.${index + 1}`;
}

if (import.meta.main) {
  const errors: Record<string, { name: string; form: Form; api?: string }> = {};
  const plant = (aLaSortie: boolean) => {
    for (const [index, plant] of PLANTS.entries()) {
      if ((plant.aLaSortie ?? false) !== aLaSortie) continue;
      const refused = (error: unknown, form: Form = "événement") => {
        const api = (error as { api?: unknown } | null)?.api;
        errors[plant.voie] ??= {
          name: error instanceof Error ? error.name : String(error),
          form,
          ...(typeof api === "string" ? { api } : {}),
        };
      };
      try {
        const value = plant.run(plantTarget(index), refused);
        if (value instanceof Promise) {
          pending.set(
            plant.voie,
            value.then(
              () => pending.delete(plant.voie),
              (error) => {
                pending.delete(plant.voie);
                refused(error, "promesse");
              },
            ),
          );
        }
      } catch (error) {
        refused(error, "levée");
      }
    }
  };
  /** Les appels dont la promesse n'a encore rien rendu. */
  const pending = new Map<string, Promise<unknown>>();
  plant(false);
  // Le temps que les appels partis vers le proxy y arrivent, puis que chaque promesse rende son
  // erreur, dix secondes en tout au plus : une erreur tardive ne doit pas passer inaperçue. Un appel
  // qui n'a encore rien rendu est compté comme une erreur, `EnAttente`.
  await Bun.sleep(3_000);
  await Promise.race([Promise.allSettled(pending.values()), Bun.sleep(7_000)]);
  for (const voie of pending.keys()) {
    errors[voie] ??= { name: "EnAttente", form: "promesse" };
  }
  plant(true);
  console.log(JSON.stringify(errors));
  process.exit(0);
}
