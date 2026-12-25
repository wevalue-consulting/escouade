// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { AbstractAgent } from "@copilotkit/react-core/v2";

/**
 * Escouade (#2118) : la liaison qui porte une réponse, telle que ce navigateur l'entend.
 *
 * Une liaison peut mourir sans se fermer : portable mis en veille, Wi-Fi changé, VPN tombé. Le
 * navigateur ne le dit pas, et la lecture attend sans fin. Le client AG-UI ne montre que les
 * évènements ; ce module écoute les octets, dont le battement que le serveur envoie quand un tour se
 * tait (un commentaire SSE toutes les 15 s, `sse-keep-alive` du runtime CopilotKit).
 *
 * IL N'AJOUTE RIEN ET NE RETIENT RIEN : chaque morceau passe tel quel, à la demande de son lecteur.
 */
export type Line = {
  /** `Date.now()`, et non `performance.now()`, qui peut s'arrêter pendant une mise en veille. */
  openedAt: number;
  heardAt: number;
  /** Le serveur a commencé à répondre : la demande lui est arrivée. */
  answered: boolean;
  closed: boolean;
  cutHere: boolean;
  /**
   * Ferme la liaison ici, comme une coupure du réseau : le tour suit alors le chemin de #2117. Le
   * serveur n'en sait rien, et finit la réponse.
   */
  cut: () => void;
};

/** Après ce silence, la liaison est mise en doute : deux battements manqués, et 5 s de marge. */
export const SILENCE_MS = 35_000;
/** De même au réveil de la page ou au retour du réseau : un battement manqué, et 5 s de marge. */
export const SILENCE_AFTER_WAKE_MS = 20_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Fetching = { fetch: Fetch };

const listeners = new WeakMap<object, Set<(line: Line) => void>>();

/**
 * Dit à `opened` chaque flux que cet agent ouvre, jusqu'à l'appel de ce qui est rendu. CopilotKit
 * repose `fetch` sur ses agents quand il relit sa configuration, au milieu d'un tour aussi : la
 * propriété garde alors l'écoute et change ce qu'il y a dessous. Une copie de l'agent n'est pas
 * écoutée, bien qu'elle reçoive le même `fetch`.
 */
export function listenToLines(
  agent: AbstractAgent,
  opened: (line: Line) => void,
): () => void {
  const target = agent as unknown as Partial<Fetching>;
  if (typeof target.fetch !== "function") return () => undefined;
  let heard = listeners.get(target);
  if (!heard) {
    const all = new Set<(line: Line) => void>();
    heard = all;
    listeners.set(target, all);
    let inner = target.fetch;
    const listening: Fetch = function (this: unknown, url, init) {
      return this === target && all.size > 0 && isStream(init)
        ? overLine(inner, url, init, (line) => {
            for (const tell of all) tell(line);
          })
        : inner(url, init);
    };
    Object.defineProperty(target, "fetch", {
      configurable: true,
      enumerable: true,
      get: () => listening,
      set: (next: Fetch) => {
        inner = next;
      },
    });
  }
  const all = heard;
  all.add(opened);
  return () => {
    all.delete(opened);
  };
}

function isStream(init: RequestInit | undefined): boolean {
  return (
    new Headers(init?.headers).get("accept")?.includes("text/event-stream") ===
    true
  );
}

async function overLine(
  inner: Fetch,
  url: string,
  init: RequestInit,
  opened: (line: Line) => void,
): Promise<Response> {
  const controller = new AbortController();
  const abort = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) abort();
  else init.signal?.addEventListener("abort", abort, { once: true });

  // Les mots d'une vraie coupure (`isLostOnTheWay`).
  let severed: TypeError | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const unanswered = Promise.withResolvers<never>();
  // Coupée après la réponse, personne ne l'attend plus : sans cela, un rejet non traité.
  unanswered.promise.catch(() => undefined);
  const now = Date.now();
  const close = () => {
    line.closed = true;
    init.signal?.removeEventListener("abort", abort);
  };
  const line: Line = {
    openedAt: now,
    heardAt: now,
    answered: false,
    closed: false,
    cutHere: false,
    cut: () => {
      if (line.closed) return;
      close();
      line.cutHere = true;
      severed = new TypeError("network error");
      unanswered.reject(severed);
      // Rend la lecture en attente, puis lâche la requête.
      void reader?.cancel().catch(() => undefined);
      controller.abort();
    },
  };
  opened(line);
  try {
    const response = await Promise.race([
      inner(url, { ...init, signal: controller.signal }),
      unanswered.promise,
    ]);
    line.answered = true;
    line.heardAt = Date.now();
    if (!response.ok || !response.body) {
      close();
      return response;
    }
    const reading = response.body.getReader();
    reader = reading;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(stream) {
          try {
            const { done, value } = await reading.read();
            if (severed) throw severed;
            line.heardAt = Date.now();
            if (!done) return stream.enqueue(value);
            close();
            stream.close();
          } catch (error) {
            close();
            stream.error(severed ?? error);
          }
        },
        cancel(reason) {
          close();
          return reading.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    close();
    throw error;
  }
}
