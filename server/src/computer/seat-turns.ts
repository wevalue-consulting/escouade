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
 *   Pris par un autre réplica, il se redemande toutes les {@link POLL_MS} ms. Aujourd'hui, le verrou
 *   d'instance (verrou-instance.ts) refuse un second serveur sur la base : la file du processus
 *   suffit, et ce verrou prépare plusieurs réplicas (#13). Il ne remplace pas la file : une session
 *   reprend sans attendre un verrou consultatif qu'elle tient déjà, et tous les appels d'un réplica
 *   passent par la même connexion.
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
 *   validation rejouée depuis une action, ou un instantané demandé pendant elle, par exemple) : il
 *   n'attend jamais sur lui-même ;
 * - la file de l'ordinateur (agent-computer/src/browser-turns.ts) n'attend jamais un tour de siège :
 *   un appel qui tient le tour peut l'attendre, sans que l'attente revienne sur lui ;
 * - une action qui attend une carte ne garde pas son tour : la porte rend la main aussitôt
 *   (`HeadlessToolSuspension`), le tour se rend, et la personne répond quand elle veut ;
 * - un réplica qui meurt ferme sa connexion, et Postgres rend aussitôt ses verrous ; un réplica figé
 *   qui la garde ouverte ne fait attendre les autres que {@link MAX_WAIT_MS} ms, après quoi l'action
 *   est refusée sans être faite ;
 * - le bouton Arrêter de la personne arrête aussi l'attente.
 *
 * Escouade (#845, relevé par l'autrice de la PR 843) : un instantané prend aussi son tour, mais
 * seulement dans la file du processus (`takeInProcess`). Il remplace l'instantané gardé, et avec lui
 * la marque du focus qu'une frappe note une fois faite. Lancé avec une frappe dans « Message » et
 * Entrée sans ref, et pris par l'ordinateur avant le `fill`, il était gardé entre la lecture de la
 * frappe et sa note : la note ne s'appliquait plus, la génération ayant changé, et Entrée se jugeait
 * sur le focus d'avant la frappe. Dans la file, il passe avant ou après la frappe, comme chez
 * l'ordinateur. Sans le verrou de Postgres : un instantané seul ne fait qu'enchaîner une promesse
 * déjà résolue, sans requête de plus ; entre réplicas (#13), la perte du focus, gardée dans le
 * processus (gateway.ts), ne serait pas vue non plus.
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
  /**
   * Escouade (#845) : comme `take`, dans la même file, mais sans le verrou du siège dans Postgres.
   * Pour un instantané, qui ne lit ni ne note le focus mais remplace l'instantané gardé : il passe
   * avant ou après une frappe ou une touche de ce processus, jamais pendant, et seul, il n'attend
   * rien.
   */
  takeInProcess: <T>(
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
 * La clé du verrou d'un siège, préfixée pour ne pas croiser les autres verrous consultatifs à une clé
 * (`bigint`) du serveur : ceux de audit-retention.ts et de admin/controls.ts, et les
 * `pg_advisory_xact_lock(hashtext…)` ou `hashtextextended(…)` des transactions. Le verrou d'instance
 * (verrou-instance.ts) est à deux clés `int4`, rangées dans un autre espace : il ne les croise pas.
 */
const LOCK_PREFIX = "escouade-tour-du-siege";

const STOPPED = "The action was stopped.";

/**
 * Les tours dans un seul processus : la file de chaque siège. Ce qu'une passerelle utilise sans base,
 * et la première couche de {@link createSeatTurns}.
 */
export function createInMemorySeatTurns(): SeatTurns {
  const local = inOrder();
  return { take: local, takeInProcess: local, close: async () => {} };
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
  /*
   * Les sièges dont ce processus tient le tour dans Postgres, pour dire au journal combien si la
   * connexion tombe. Avec, pour chacun, combien de fois la session a pris son verrou : un appel qui
   * tient déjà le siège le reprend (la session le compte, et le rend autant de fois), mais c'est
   * toujours un seul tour (revue de la PR 840).
   */
  const seatsHeld = new Map<string, number>();
  let closing = false;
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
    /*
     * Revue de la PR 840 : une connexion qui tombe (PostgreSQL redémarré, réseau coupé) rend ses
     * verrous sans prévenir, et postgres.js en rouvre une autre à la requête suivante. Les tours en
     * cours finissent sans verrou : le journal le dit. Pas à l'arrêt du serveur (`close`).
     */
    onclose: () => {
      if (closing) return;
      console.error(
        JSON.stringify({
          type: "computer-seat-turn-connection-closed",
          note: "The connection that holds the computer seat turns closed; Postgres released its locks, and the next turn opens a new one.",
          turnsHeld: seatsHeld.size,
        }),
      );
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
      if (row?.held) {
        seatsHeld.set(seat, (seatsHeld.get(seat) ?? 0) + 1);
        return;
      }
      if (Date.now() >= deadline) throw new ComputerUnavailableError(SEAT_BUSY);
      await pause(pollMs, signal);
    }
  }

  /*
   * Rendu même si l'action a échoué. Un échec ici veut dire que la connexion est tombée : Postgres a
   * rendu le verrou avec elle, et il n'y a plus rien à rendre.
   */
  async function release(seat: string): Promise<void> {
    const left = (seatsHeld.get(seat) ?? 1) - 1;
    if (left > 0) seatsHeld.set(seat, left);
    else seatsHeld.delete(seat);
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
  const take: SeatTurns["take"] = (seat, work, signal) =>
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
    );
  return {
    take,
    // Escouade (#845) : un instantané, dans la file seulement, sans requête au verrou.
    takeInProcess: local,
    close: async () => {
      closing = true;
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
      /*
       * La file du siège se retire quand tous ceux d'avant ont fini aussi, pas seulement celui-ci
       * (revue de la PR 840) : un appel arrêté en attendant sort pendant que celui qui tient le tour
       * court encore, et un appel arrivé après lui trouverait la file vide et passerait pendant lui.
       * `tail` ne rejette jamais.
       */
      void tail.then(() => {
        if (tails.get(seat) === tail) tails.delete(seat);
      });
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
