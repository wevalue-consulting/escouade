// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Un proxy HTTP qui note et refuse, dans le processus du test, pour le serveur lancé en sous-processus
 * sous `egress-recorder.ts`.
 *
 * Une voie du serveur ne passe par aucun point que le préchargement peut remplacer : `Bun.fetch`
 * (propriété en lecture seule), avec ce qui passe par lui (`node-fetch`, `undici.request`). Il lit
 * les variables de proxy : à chaque appel sous Linux et Windows, au démarrage sous macOS. Le
 * préchargement refuse qu'on les change par `process.env`, et note tout changement par `Bun.env`
 * (voir son en-tête). `env` les pointe sur ce proxy, en majuscules et en minuscules, et `NO_PROXY`
 * laisse en direct la boucle locale, où sont la base et le faux modèle du test. Le proxy note
 * l'hôte de chaque requête, au premier octet reçu, répond 403 et n'ouvre jamais de connexion vers
 * lui.
 *
 * Il tourne dans le processus du test et non dans le serveur : son relevé reste lisible même si le
 * serveur est tué. Un sous-processus du serveur, que le préchargement ne garderait pas, n'est pas
 * lancé : le préchargement le note et le refuse.
 */

export type ProxyAttempt = { api: "proxy"; host: string };

export type RefusingProxy = {
  /** Les variables à passer au serveur. */
  env: Record<string, string>;
  /** Une entrée par connexion reçue ; `host` est vide si la requête ne se lit pas. */
  attempts: ProxyAttempt[];
  stop: () => void;
};

/** L'hôte visé par la première ligne d'une requête faite à un proxy ; vide si elle ne se lit pas. */
export function proxiedHost(head: string): string {
  const [method = "", target = ""] = head.split("\r\n", 1)[0].split(" ");
  try {
    return method === "CONNECT"
      ? new URL(`http://${target}`).hostname
      : new URL(target).hostname;
  } catch {
    return "";
  }
}

export function startRefusingProxy(): RefusingProxy {
  const attempts: ProxyAttempt[] = [];
  const listener = Bun.listen<{ read: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { read: false };
      },
      data(socket, chunk) {
        if (socket.data.read) return;
        socket.data.read = true;
        attempts.push({
          api: "proxy",
          host: proxiedHost(chunk.toString("latin1")),
        });
        socket.end(
          "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
      },
    },
  });
  const proxy = `http://127.0.0.1:${listener.port}`;
  const direct = "localhost,127.0.0.1,::1,[::1]";
  const env: Record<string, string> = {};
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    env[name] = proxy;
    env[name.toLowerCase()] = proxy;
  }
  env.NO_PROXY = direct;
  env.no_proxy = direct;
  return { env, attempts, stop: () => listener.stop(true) };
}
