// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#837, relevé par la revue de la PR 836) : une frappe ou une touche à la fois par siège,
 * de son jugement jusqu'à la note du focus qui la suit.
 *
 * Une touche sans ref se juge sur l'élément que l'instantané gardé dit avoir le focus, et une frappe
 * par ref y note le champ tapé une fois faite (`moveFocus`, snapshot-store.ts ; `govern`,
 * gateway.ts). Le SDK lance ensemble les outils d'une même étape (`toolkit/src/native-approval.ts`) :
 * une frappe dans « Message » et Entrée sans ref, envoyées dans le même tour, se jugeaient en même
 * temps. La touche lisait l'instantané avant que la frappe y soit notée, se jugeait sur la marque
 * d'avant, sans carte, et l'ordinateur, qui fait une action à la fois dans l'ordre d'arrivée
 * (`agent-computer/tests/parallel-actions-computer.test.ts`), la pressait dans la zone déjà remplie.
 * Le message partait sans carte. La passerelle fait donc comme l'ordinateur : sur un même siège, une
 * frappe ou une touche attend que la précédente ait été jugée, faite et notée.
 *
 * Deux couches, parce qu'il y a deux façons d'arriver ensemble :
 *
 * - dans un processus, une file par siège, dans l'ordre des appels. Les appels d'un même tour
 *   arrivent au processus qui fait tourner ce tour : c'est le cas de la revue, et il n'attend aucune
 *   requête de plus. Un seul appel ne fait qu'enchaîner une promesse déjà résolue ;
 * - entre réplicas, qui ne partagent que Postgres (la ligne de `computer_snapshot` l'est), un verrou
 *   consultatif de session par siège, sur une connexion à part que ce module garde ouverte
 *   (`createSeatTurns`). Il se prend par `pg_try_advisory_lock`, qui n'attend jamais dans la base,
 *   et se rend par `pg_advisory_unlock` : deux requêtes courtes par action, sans transaction ouverte.
 *   Pris par un autre réplica, il se redemande toutes les {@link POLL_MS} ms.
 *
 * Ni transaction ni verrou de ligne tenus pendant l'action : l'action attend l'ordinateur, parfois
 * son démarrage (deux minutes au plus), et une connexion du pool tenue tout ce temps manquerait aux
 * lignes du registre que la même action écrit. Le pool se viderait sous la charge, et l'action
 * attendrait une connexion que d'autres actions comme elle gardent (voir `db/client.ts`). La
 * connexion du verrou, elle, ne sert qu'à le prendre et à le rendre, et ne bloque jamais.
 *
 * Sans interblocage :
 * - un appel ne tient jamais qu'un siège, et ne demande rien d'autre pendant qu'il attend ;
 * - un appel qui le tient déjà, dans le même enchaînement asynchrone, passe sans attendre (une
 *   validation rejouée depuis une action, par exemple) : il n'attend jamais sur lui-même ;
 * - une action qui attend une carte ne garde pas son tour : la porte rend la main aussitôt
 *   (`HeadlessToolSuspension`), le tour se rend, et la personne répond quand elle veut ;
 * - un réplica qui meurt ferme sa connexion, et Postgres rend aussitôt ses verrous ; un réplica figé
 *   qui la garde ouverte ne fait attendre les autres que {@link MAX_WAIT_MS} ms, après quoi l'action
 *   est refusée sans être faite ;
 * - le bouton Arrêter de la personne arrête aussi l'attente.
 *
 * Les autres actions (un clic, un défilement, une commande, un fichier) ne lisent ni ne notent le
 * focus : elles ne prennent pas de tour, et une commande longue ne retient aucune touche.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import postgres from "postgres";
import { ComputerStoppedError, ComputerUnavailableError } from "./client";

export type SeatTurns = {
  /**
   * Fait `work` seul sur ce siège (`seatText`, computer-key.ts), après les appels déjà en cours ou en
   * attente sur lui, et rend son résultat. `signal` : le bouton Arrêter, qui interrompt l'attente.
   */
  take: <T>(
    seat: string,
    work: () => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  /** Rend la connexion du verrou, et avec elle les tours qu'elle tient. */
  close: () => Promise<void>;
};

/** Toutes les combien un réplica redemande un tour qu'un autre tient. */
export const POLL_MS = 25;

/**
 * Combien de temps un appel attend au plus un tour qu'un autre réplica tient : le démarrage de
 * l'ordinateur (deux minutes, supervisor.ts), l'action elle-même (45 s, client.ts), et de la marge.
 */
export const MAX_WAIT_MS = 180_000;

/** Ce que lit le collègue IA quand un autre réplica a gardé le tour trop longtemps. */
export const SEAT_BUSY =
  "Another action on this computer is still running, so this one was not performed. Try it again in a moment.";

/**
 * La clé du verrou d'un siège, préfixée pour ne pas croiser les autres verrous consultatifs du
 * serveur, qui sont à une clé (`bigint`) eux aussi (voir verrou-instance.ts).
 */
const LOCK_PREFIX = "escouade-tour-du-siege";

const STOPPED = "The action was stopped.";

/**
 * Les tours dans un seul processus : la file de chaque siège. Ce qu'une passerelle utilise sans base,
 * et la première couche de {@link createSeatTurns}.
 */
export function createInMemorySeatTurns(): SeatTurns {
  return { take: inOrder(), close: async () => {} };
}

/**
 * Les tours d'un déploiement : la file du processus, puis le verrou du siège dans Postgres, que tous
 * les réplicas voient. Une connexion à part, jamais partagée, comme celle du verrou d'instance
 * (verrou-instance.ts) : un verrou de session appartient à sa connexion, et un pool le prendrait sur
 * l'une pour le rendre sur une autre. `max_lifetime: null` et `idle_timeout: 0` : postgres.js
 * recycle sinon une connexion qu'il croit libre, verrous compris.
 */
export function createSeatTurns(
  databaseUrl: string,
  options: { pollMs?: number; maxWaitMs?: number } = {},
): SeatTurns {
  const pollMs = options.pollMs ?? POLL_MS;
  const maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
  const connection = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 0,
    max_lifetime: null,
    onnotice: () => undefined,
    connection: {
      application_name: "escouade-tour-du-siege",
      // Une connexion morte sans avoir été fermée rend ses verrous au bout d'une minute environ.
      tcp_keepalives_idle: 30,
      tcp_keepalives_interval: 10,
      tcp_keepalives_count: 3,
    },
  });
  const key = (seat: string) => `${LOCK_PREFIX}\u001f${seat}`;

  async function acquire(seat: string, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      if (signal?.aborted) throw new ComputerStoppedError(STOPPED);
      const [row] = await connection<{ held: boolean }[]>`
        select pg_try_advisory_lock(hashtextextended(${key(seat)}, 0)) as held
      `;
      if (row?.held) return;
      if (Date.now() >= deadline) throw new ComputerUnavailableError(SEAT_BUSY);
      await pause(pollMs, signal);
    }
  }

  /*
   * Rendu même si l'action a échoué. Un échec ici veut dire que la connexion est tombée : Postgres a
   * rendu le verrou avec elle, et il n'y a plus rien à rendre.
   */
  async function release(seat: string): Promise<void> {
    try {
      await connection`select pg_advisory_unlock(hashtextextended(${key(seat)}, 0))`;
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "computer-seat-turn-release-failed",
          note: "The connection that holds the computer seat turns failed; Postgres releases its locks with it.",
          error: String(error),
        }),
      );
    }
  }

  const local = inOrder();
  return {
    take: (seat, work, signal) =>
      local(
        seat,
        async () => {
          await acquire(seat, signal);
          try {
            return await work();
          } finally {
            await release(seat);
          }
        },
        signal,
      ),
    close: async () => {
      await connection.end({ timeout: 5 });
    },
  };
}

/**
 * La file de chaque siège dans ce processus. Chaque appel attend la fin de ceux qui l'ont précédé sur
 * le même siège, dans l'ordre des appels ; les autres sièges ne l'attendent pas.
 */
function inOrder(): SeatTurns["take"] {
  const tails = new Map<string, Promise<void>>();
  // Les sièges dont l'enchaînement asynchrone courant tient déjà le tour.
  const held = new AsyncLocalStorage<ReadonlySet<string>>();
  return async (seat, work, signal) => {
    const holding = held.getStore();
    if (holding?.has(seat)) return work();
    const before = tails.get(seat) ?? Promise.resolve();
    let done = () => {};
    const mine = new Promise<void>((resolve) => {
      done = resolve;
    });
    // Le suivant attend celui-ci et tous ceux d'avant, même si celui-ci a renoncé en attendant.
    const tail = before.then(() => mine);
    tails.set(seat, tail);
    try {
      await waitFor(before, signal);
      return await held.run(new Set([...(holding ?? []), seat]), work);
    } finally {
      done();
      if (tails.get(seat) === tail) tails.delete(seat);
    }
  };
}

/** `promise`, ou l'arrêt demandé par la personne avant. */
async function waitFor(
  promise: Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) throw new ComputerStoppedError(STOPPED);
  let onAbort = () => {};
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new ComputerStoppedError(STOPPED));
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return waitFor(
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
    signal,
  ).finally(() => clearTimeout(timer));
}
