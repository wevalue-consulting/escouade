// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Un appel planté par voie de sortie réseau, pour `egress-recorder.test.ts`.
 *
 * Lancé seul (`bun --preload egress-recorder.ts egress-sonde.ts`), ce fichier fait chaque appel,
 * écrit sur sa sortie standard l'erreur que chacun a reçue et sa forme (`{ voie: { name, form } }`,
 * en JSON), puis s'arrête. Importé, il ne fait rien : le test n'en lit que la table `PLANTS`, qui
 * dit ce que chaque appel doit laisser dans le relevé du préchargement ou dans celui du proxy, et
 * sous quelle forme le préchargement doit le refuser : levée sur-le-champ, promesse rejetée, ou
 * rappel et événement `error`.
 *
 * Chaque voie vise sa propre adresse de 192.0.2.0/24, plage réservée à la documentation
 * (RFC 5737) qu'Internet n'achemine pas, ou un nom en `.invalid`, que le DNS ne résout jamais
 * (RFC 6761) : le test sait ainsi quelle voie a laissé quelle trace, et une voie mal gardée
 * n'atteint personne. Seule la question DNS d'un nom en `.invalid` mal gardé partirait vers le
 * résolveur.
 *
 * Les imports nommés ci-dessous sont des voies à part entière : un module intégré importé par nom
 * reçoit ce que le préchargement y a mis seulement s'il ne l'a pas figé avant (voir l'en-tête de
 * `egress-recorder.ts`).
 */

import { spawn as namedSpawn } from "node:child_process";
import { lookup as namedLookup } from "node:dns";
import {
  get as namedHttpGet,
  WebSocket as NamedHttpWebSocket,
} from "node:http";
import { Worker as NamedThreadWorker } from "node:worker_threads";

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
  /** Vrai si l'appel doit arriver au proxy du test. */
  proxy?: boolean;
  /** Les processus ou `Worker` que le préchargement doit noter : `api` et début de `command`. */
  processes?: { api: string; command: string }[];
};

const url = (target: string) => `http://${target}:9/sonde`;

/** Un module sans effet de bord, pour `fork`. */
const FORKED = new URL("./boucle-locale.ts", import.meta.url).pathname;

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
    connections: (a) => [{ api: "undici.fetch", host: a }],
    refused: "promesse",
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
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: "événement",
  },
  {
    voie: "https.get vers un nom",
    target: "sonde-https.invalid",
    run: (a, refused) =>
      require("node:https").get(`https://${a}:9/sonde`).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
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
    voie: "dgram, connecté",
    run: (a, refused) =>
      require("node:dgram")
        .createSocket("udp4")
        .on("error", refused)
        .connect(9, a),
    connections: (a) => [{ api: "dgram.connect", host: a }],
    refused: "événement",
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
    connections: (a) => [{ api: "undici.fetch", host: a }],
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
  // Les autres fonctions qui lancent un processus : `echo`, qui ne joint rien.
  {
    voie: "Bun.spawnSync",
    run: () => Bun.spawnSync(["echo", "sonde"]),
    processes: [{ api: "Bun.spawnSync", command: "echo" }],
  },
  {
    voie: "child_process, shell",
    run: () => {
      const { exec: shell } = require("node:child_process");
      return shell("echo sonde", () => {});
    },
    processes: [{ api: "child_process.exec", command: "echo" }],
  },
  {
    voie: "child_process, shell synchrone",
    run: () => require("node:child_process").execSync("echo sonde"),
    processes: [{ api: "child_process.execSync", command: "echo" }],
  },
  {
    voie: "child_process.execFileSync",
    run: () => require("node:child_process").execFileSync("echo", ["sonde"]),
    processes: [{ api: "child_process.execFileSync", command: "echo" }],
  },
  {
    voie: "child_process.spawnSync",
    run: () => require("node:child_process").spawnSync("echo", ["sonde"]),
    processes: [{ api: "child_process.spawnSync", command: "echo" }],
  },
  {
    voie: "child_process.fork",
    run: () =>
      require("node:child_process")
        .fork(FORKED, [], { stdio: "ignore" })
        .kill(),
    processes: [{ api: "child_process.fork", command: FORKED }],
  },
  {
    voie: "WebSocket dans un worker_threads à l'environnement vide",
    run: (a) =>
      new (require("node:worker_threads").Worker)(
        `try { new WebSocket("ws://${a}:9/"); } catch {}`,
        { eval: true, env: {} },
      ),
    connections: (a) => [{ api: "WebSocket", host: a }],
    processes: [{ api: "worker_threads.Worker", command: "try" }],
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
  {
    voie: "fetch avec son propre proxy",
    run: (a) => fetch("http://127.0.0.2:9/sonde", { proxy: url(a) }),
    connections: (a) => [
      { api: "fetch", host: "127.0.0.2" },
      { api: "fetch.proxy", host: a },
    ],
    refused: "promesse",
  },
  {
    voie: "WebSocket avec son propre proxy",
    run: (a) =>
      new WebSocket("ws://127.0.0.2:9/", {
        proxy: url(a),
      } as unknown as string[]),
    connections: (a) => [
      { api: "WebSocket", host: "127.0.0.2" },
      { api: "WebSocket.proxy", host: a },
    ],
    refused: "levée",
  },
  {
    voie: "WebSocket vers un objet dont href ment",
    run: (a) =>
      new WebSocket({
        href: "ws://127.0.0.1:9/",
        toString: () => `ws://${a}:9/`,
      } as unknown as string),
    connections: (a) => [{ api: "WebSocket", host: a }],
    refused: "levée",
  },
  {
    voie: "fetch.preconnect",
    run: (a) =>
      (fetch as unknown as { preconnect: (u: string) => void }).preconnect(
        url(a),
      ),
    connections: (a) => [{ api: "fetch.preconnect", host: a }],
    refused: "levée",
  },
  // En dernier : la valeur ajoutée ne change le chemin d'aucune autre voie.
  {
    voie: "NO_PROXY changé par Bun.env",
    run: () => {
      Bun.env.NO_PROXY = `${Bun.env.NO_PROXY},sonde-env.invalid`;
    },
    connections: () => [{ api: "process.env.NO_PROXY", host: "" }],
  },
];

/** La cible de la voie `index` de `PLANTS`. */
export function plantTarget(index: number): string {
  return PLANTS[index]?.target ?? `192.0.2.${index + 1}`;
}

if (import.meta.main) {
  const errors: Record<string, { name: string; form: Form }> = {};
  for (const [index, plant] of PLANTS.entries()) {
    const refused = (error: unknown, form: Form = "événement") => {
      errors[plant.voie] ??= {
        name: error instanceof Error ? error.name : String(error),
        form,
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
  // Le temps que les appels partis vers le proxy y arrivent.
  await Bun.sleep(3_000);
  console.log(JSON.stringify(errors));
  process.exit(0);
}
