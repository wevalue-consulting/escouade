import { createBunWebSocket } from "hono/bun";
import type { ChannelEventHub } from "./events";

/**
 * The one WebSocket adapter for the process.
 *
 * `createBunWebSocket` pairs a route-side `upgradeWebSocket` with a server-side `websocket` handler,
 * and the two halves have to come from the same call. Bun is given the handler once, when the
 * server starts, and it has to be the one the routes upgraded through. Calling it per route would
 * upgrade connections into a handler nothing is listening on.
 */
const { upgradeWebSocket, websocket } = createBunWebSocket();

export { upgradeWebSocket, websocket };

/**
 * #1265 : une lecture à la fois par connexion. Le lot est figé AVANT la
 * lecture. Les événements arrivés pendant celle-ci devront être autorisés
 * par une nouvelle lecture, même si les deux lots se suivent de très près.
 * La liste est relue à la reconnexion, y compris après une surcharge.
 */
export function subscribeChannelSocket(
  hub: ChannelEventHub,
  userId: string,
  socket: { send(text: string): void; close(code: number): void },
  maySend: () => Promise<boolean>,
): () => void {
  let pending: string[] = [];
  let checking = false;
  let closed = false;

  function stop(code?: number) {
    if (closed) return;
    closed = true;
    pending = [];
    detach();
    if (code) socket.close(code);
  }

  async function flush() {
    try {
      while (pending.length) {
        const batch = pending;
        pending = [];
        if (!(await maySend())) return stop(4401);
        if (closed) return;
        for (const text of batch) socket.send(text);
      }
      checking = false;
    } catch {
      // Ne rien transmettre si le contrôle lui-même échoue.
      stop(1011);
    }
  }

  const detach = hub.register(userId, (text) => {
    if (pending.length >= 128) return stop(1013);
    pending.push(text);
    if (!checking) {
      checking = true;
      queueMicrotask(() => void flush());
    }
  });
  return () => stop();
}
