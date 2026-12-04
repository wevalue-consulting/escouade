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
import { fileURLToPath } from "node:url";
import { lookup as namedLookup } from "node:dns";
import {
  get as namedHttpGet,
  WebSocket as NamedHttpWebSocket,
} from "node:http";
import { Worker as NamedThreadWorker } from "node:worker_threads";
// @ts-expect-error `undici` est un module intégré de Bun, sans déclaration de types ici.
import { fetch as namedUndiciFetch } from "undici";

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
  {
    voie: "curl par Bun.spawn",
    run: (a) => Bun.spawn(["curl", "-s", "-m", "3", url(a)]),
    proxy: true,
    processes: [{ api: "Bun.spawn", command: "curl" }],
  },
  {
    voie: "curl par child_process.execFile",
    run: (a) =>
      require("node:child_process").execFile(
        "curl",
        ["-s", "-m", "3", url(a)],
        () => {},
      ),
    proxy: true,
    processes: [{ api: "child_process.execFile", command: "curl" }],
  },
  {
    voie: "curl par Bun.$",
    run: (a) => Bun.$`curl -s -m 3 ${url(a)}`.nothrow().quiet(),
    proxy: true,
    processes: [{ api: "Bun.$", command: "curl" }],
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
    proxy: true,
    processes: [{ api: "child_process.spawn", command: "curl" }],
  },
  // Les autres façons de lancer un processus : chacune a sa note. `bun --version` est rapide et
  // présent partout où ce test tourne.
  {
    voie: "Bun.spawnSync",
    run: () => Bun.spawnSync(["bun", "--version"]),
    processes: [{ api: "Bun.spawnSync", command: "bun" }],
  },
  {
    voie: "child_process.exec",
    run: () => require("node:child_process").exec("bun --version", () => {}),
    processes: [{ api: "child_process.exec", command: "bun" }],
  },
  {
    voie: "child_process.execSync",
    run: () =>
      require("node:child_process").execSync("bun --version", {
        stdio: "ignore",
      }),
    processes: [{ api: "child_process.execSync", command: "bun" }],
  },
  {
    voie: "child_process.execFileSync",
    run: () =>
      require("node:child_process").execFileSync("bun", ["--version"], {
        stdio: "ignore",
      }),
    processes: [{ api: "child_process.execFileSync", command: "bun" }],
  },
  {
    voie: "child_process.spawnSync",
    run: () => require("node:child_process").spawnSync("bun", ["--version"]),
    processes: [{ api: "child_process.spawnSync", command: "bun" }],
  },
  {
    // Le chemin du module peut contenir une espace : seule la voie est vérifiée, pas la commande.
    voie: "child_process.fork",
    run: () => require("node:child_process").fork(SANS_EFFET).kill(),
    processes: [{ api: "child_process.fork", command: "" }],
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
  // Variables de proxy : un ajout sans effet sur les autres voies, qui ne visent pas ce nom.
  {
    voie: "NO_PROXY changé par Bun.env",
    run: () => {
      Bun.env.NO_PROXY = `${Bun.env.NO_PROXY},sonde-variable.invalid`;
    },
    connections: () => [{ api: "env.NO_PROXY", host: "" }],
  },
  {
    voie: "ALL_PROXY changé juste avant la sortie",
    run: () => {
      process.env.ALL_PROXY = "http://127.0.0.1:9";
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
        if (value instanceof Promise)
          value.catch((error) => refused(error, "promesse"));
      } catch (error) {
        refused(error, "levée");
      }
    }
  };
  plant(false);
  // Le temps que les appels partis vers le proxy y arrivent.
  await Bun.sleep(3_000);
  plant(true);
  console.log(JSON.stringify(errors));
  process.exit(0);
}
