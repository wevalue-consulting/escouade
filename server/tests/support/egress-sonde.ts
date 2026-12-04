// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Un appel planté par voie de sortie réseau, pour `egress-recorder.test.ts`.
 *
 * Lancé seul (`bun --preload egress-recorder.ts egress-sonde.ts`), ce fichier fait chaque appel,
 * écrit sur sa sortie standard l'erreur que chacun a reçue (`{ voie: nom de l'erreur }`, en JSON),
 * puis s'arrête. Importé, il ne fait rien : le test n'en lit que la table `PLANTS`, qui dit ce que
 * chaque appel doit laisser dans le relevé du préchargement ou dans celui du proxy, et s'il doit
 * être refusé par le préchargement.
 *
 * Chaque voie vise sa propre adresse de 192.0.2.0/24, plage réservée à la documentation
 * (RFC 5737) qu'Internet n'achemine pas, ou un nom en `.invalid`, que le DNS ne résout jamais
 * (RFC 6761) : le test sait ainsi quelle voie a laissé quelle trace, et une voie mal gardée
 * n'atteint personne.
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

export type Plant = {
  voie: string;
  /** L'appel. `refused` reçoit l'erreur d'un appel qui la signale par un événement. */
  run: (target: string, refused: (error: unknown) => void) => unknown;
  /** La cible, si ce n'est pas l'adresse de 192.0.2.0/24 que `plantTarget` lui donne. */
  target?: string;
  /** Les connexions que le préchargement doit noter, `{ api, host }`. */
  connections?: (target: string) => { api: string; host: string }[];
  /** Vrai si le préchargement doit refuser l'appel : l'erreur reçue est `EgressRefused`. */
  refused?: boolean;
  /** Vrai si l'appel doit arriver au proxy du test. */
  proxy?: boolean;
  /** Les processus ou `Worker` que le préchargement doit noter : `api` et début de `command`. */
  processes?: { api: string; command: string }[];
};

const url = (target: string) => `http://${target}:9/sonde`;

export const PLANTS: Plant[] = [
  {
    voie: "fetch global",
    run: (a) => fetch(url(a)),
    connections: (a) => [{ api: "fetch", host: a }],
    refused: true,
  },
  { voie: "Bun.fetch", run: (a) => Bun.fetch(url(a)), proxy: true },
  {
    voie: "fetch d'undici",
    run: (a) => require("undici").fetch(url(a)),
    proxy: true,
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
    refused: true,
  },
  {
    voie: "WebSocket d'undici",
    run: (a) => new (require("undici").WebSocket)(`ws://${a}:9/`),
    connections: (a) => [{ api: "WebSocket", host: a }],
    refused: true,
  },
  {
    voie: "ws, export par défaut",
    run: (a) => new (require("ws"))(`ws://${a}:9/`).on("error", () => {}),
    connections: (a) => [{ api: "ws", host: a }],
    refused: true,
  },
  {
    voie: "ws, export nommé",
    run: (a) =>
      new (require("ws").WebSocket)(`ws://${a}:9/`).on("error", () => {}),
    connections: (a) => [{ api: "ws", host: a }],
    refused: true,
  },
  {
    voie: "http.get",
    run: (a, refused) => require("node:http").get(url(a)).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: true,
  },
  {
    voie: "http.get vers un nom",
    target: "sonde-nom.invalid",
    run: (a, refused) => require("node:http").get(url(a)).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: true,
  },
  {
    voie: "dns.lookup",
    target: "sonde-dns.invalid",
    run: (a, refused) =>
      require("node:dns").lookup(a, (error: Error | null) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.lookup", host: a }],
    refused: true,
  },
  {
    voie: "dns.promises.lookup",
    target: "sonde-dns-promesse.invalid",
    run: (a) => require("node:dns").promises.lookup(a),
    connections: (a) => [{ api: "dns.promises.lookup", host: a }],
    refused: true,
  },
  {
    voie: "net.connect",
    run: (a, refused) => require("node:net").connect(9, a).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: true,
  },
  {
    voie: "tls.connect",
    run: (a, refused) =>
      require("node:tls").connect({ host: a, port: 9 }).on("error", refused),
    connections: (a) => [{ api: "tls.connect", host: a }],
    refused: true,
  },
  {
    voie: "http2.connect",
    run: (a, refused) =>
      require("node:http2").connect(`http://${a}:9`).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: true,
  },
  {
    voie: "Bun.connect",
    run: (a) => Bun.connect({ hostname: a, port: 9, socket: { data() {} } }),
    connections: (a) => [{ api: "Bun.connect", host: a }],
    refused: true,
  },
  {
    voie: "dgram",
    run: (a) =>
      require("node:dgram")
        .createSocket("udp4")
        .send("sonde", 9, a, () => {}),
    connections: (a) => [{ api: "dgram.send", host: a }],
    refused: true,
  },
  {
    voie: "Bun.udpSocket, envoi",
    run: async (a) => (await Bun.udpSocket({})).send("sonde", 9, a),
    connections: (a) => [{ api: "Bun.udpSocket.send", host: a }],
    refused: true,
  },
  {
    voie: "Bun.udpSocket, connecté",
    run: (a) => Bun.udpSocket({ connect: { hostname: a, port: 9 } }),
    connections: (a) => [{ api: "Bun.udpSocket", host: a }],
    refused: true,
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
    proxy: true,
  },
  {
    voie: "WebSocket de node:http, import nommé",
    run: (a) => new NamedHttpWebSocket(`ws://${a}:9/`),
    connections: (a) => [{ api: "WebSocket", host: a }],
    refused: true,
  },
  {
    voie: "http.get, import nommé",
    run: (a, refused) => namedHttpGet(url(a)).on("error", refused),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
    refused: true,
  },
  {
    voie: "dns.lookup, import nommé",
    target: "sonde-dns-nomme.invalid",
    run: (a, refused) =>
      namedLookup(a, (error) => {
        if (error) refused(error);
      }),
    connections: (a) => [{ api: "dns.lookup", host: a }],
    refused: true,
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
];

/** La cible de la voie `index` de `PLANTS`. */
export function plantTarget(index: number): string {
  return PLANTS[index]?.target ?? `192.0.2.${index + 1}`;
}

if (import.meta.main) {
  const errors: Record<string, string> = {};
  for (const [index, plant] of PLANTS.entries()) {
    const refused = (error: unknown) => {
      errors[plant.voie] ??=
        error instanceof Error ? error.name : String(error);
    };
    try {
      const value = plant.run(plantTarget(index), refused);
      if (value instanceof Promise) value.catch(refused);
    } catch (error) {
      refused(error);
    }
  }
  // Le temps que les appels partis vers le proxy y arrivent.
  await Bun.sleep(3_000);
  console.log(JSON.stringify(errors));
  process.exit(0);
}
