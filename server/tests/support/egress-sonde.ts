// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Un appel planté par voie de sortie réseau, pour `egress-recorder.test.ts`.
 *
 * Lancé seul (`bun --preload egress-recorder.ts egress-sonde.ts`), ce fichier fait chaque appel puis
 * s'arrête. Importé, il ne fait rien : le test n'en lit que la table `PLANTS`, qui dit ce que chaque
 * appel doit laisser dans le relevé du préchargement ou dans celui du proxy.
 *
 * Chaque voie vise sa propre adresse de 192.0.2.0/24, plage réservée à la documentation
 * (RFC 5737) qu'Internet n'achemine pas : le test sait ainsi quelle voie a laissé quelle trace, et
 * une voie mal gardée n'atteint personne.
 */

export type Plant = {
  voie: string;
  run: (address: string) => unknown;
  /** Les connexions que le préchargement doit noter, `{ api, host }`. */
  connections?: (address: string) => { api: string; host: string }[];
  /** Vrai si l'appel doit arriver au proxy du test. */
  proxy?: boolean;
  /** Les `api` des processus ou `Worker` que le préchargement doit noter. */
  processes?: string[];
};

const url = (address: string) => `http://${address}:9/sonde`;

export const PLANTS: Plant[] = [
  {
    voie: "fetch global",
    run: (a) => fetch(url(a)),
    connections: (a) => [{ api: "fetch", host: a }],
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
    proxy: true,
    processes: ["Worker"],
  },
  {
    voie: "curl par Bun.spawn",
    run: (a) => Bun.spawn(["curl", "-s", "-m", "3", url(a)]),
    proxy: true,
    processes: ["Bun.spawn"],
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
    processes: ["child_process.execFile"],
  },
  {
    voie: "curl par Bun.$",
    run: (a) => Bun.$`curl -s -m 3 ${url(a)}`.nothrow().quiet(),
    proxy: true,
    processes: ["Bun.$"],
  },
  {
    voie: "worker_threads",
    run: () => new (require("node:worker_threads").Worker)("0", { eval: true }),
    processes: ["worker_threads.Worker"],
  },
  {
    voie: "WebSocket global",
    run: (a) => new WebSocket(`ws://${a}:9/`),
    connections: (a) => [{ api: "WebSocket", host: a }],
  },
  {
    voie: "WebSocket d'undici",
    run: (a) => new (require("undici").WebSocket)(`ws://${a}:9/`),
    connections: (a) => [{ api: "WebSocket", host: a }],
  },
  {
    voie: "ws, export par défaut",
    run: (a) => new (require("ws"))(`ws://${a}:9/`).on("error", () => {}),
    connections: (a) => [{ api: "ws", host: a }],
  },
  {
    voie: "ws, export nommé",
    run: (a) =>
      new (require("ws").WebSocket)(`ws://${a}:9/`).on("error", () => {}),
    connections: (a) => [{ api: "ws", host: a }],
  },
  {
    voie: "http.get",
    run: (a) =>
      require("node:http")
        .get(url(a))
        .on("error", () => {}),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
  },
  {
    voie: "net.connect",
    run: (a) =>
      require("node:net")
        .connect(9, a)
        .on("error", () => {}),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
  },
  {
    voie: "tls.connect",
    run: (a) =>
      require("node:tls")
        .connect({ host: a, port: 9 })
        .on("error", () => {}),
    connections: (a) => [{ api: "tls.connect", host: a }],
  },
  {
    voie: "http2.connect",
    run: (a) =>
      require("node:http2")
        .connect(`http://${a}:9`)
        .on("error", () => {}),
    connections: (a) => [{ api: "net.Socket.connect", host: a }],
  },
  {
    voie: "Bun.connect",
    run: (a) => Bun.connect({ hostname: a, port: 9, socket: { data() {} } }),
    connections: (a) => [{ api: "Bun.connect", host: a }],
  },
  {
    voie: "dgram",
    run: (a) =>
      require("node:dgram")
        .createSocket("udp4")
        .send("sonde", 9, a, () => {}),
    connections: (a) => [{ api: "dgram.send", host: a }],
  },
  {
    voie: "Bun.udpSocket, envoi",
    run: async (a) => (await Bun.udpSocket({})).send("sonde", 9, a),
    connections: (a) => [{ api: "Bun.udpSocket.send", host: a }],
  },
  {
    voie: "Bun.udpSocket, connecté",
    run: (a) => Bun.udpSocket({ connect: { hostname: a, port: 9 } }),
    connections: (a) => [{ api: "Bun.udpSocket", host: a }],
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
];

/** L'adresse de la voie `index` de `PLANTS`. */
export function plantAddress(index: number): string {
  return `192.0.2.${index + 1}`;
}

if (import.meta.main) {
  for (const [index, plant] of PLANTS.entries()) {
    try {
      const value = plant.run(plantAddress(index));
      if (value instanceof Promise) value.catch(() => {});
    } catch {
      // Un refus levé sur-le-champ : le relevé l'a déjà noté.
    }
  }
  // Le temps que les appels partis vers le proxy y arrivent.
  await Bun.sleep(3_000);
  process.exit(0);
}
