// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2151) : les conversations dont la base n'a pas pu enregistrer le dernier tour, et leur
 * rattrapage.
 *
 * Disque plein, base arrêtée : le tour reste en mémoire, la personne lit sa réponse, et un
 * redémarrage la perdait, même une fois la base remise en état. L'écriture est donc refaite à
 * intervalles, et une dernière fois à l'arrêt. Seule l'écriture est refaite : aucun tour n'est relancé.
 *
 * Une entrée par conversation, la dernière écriture ratée : elle porte aussi les tours manqués avant
 * elle (`#missed`, `postgres-agent-runner.ts`).
 */

import { classeDeLEchec } from "../db/query-failure";

/** Le premier nouvel essai, puis le double à chaque échec, jusqu'à {@link ESSAI_MAX_MS}. */
export const ESSAI_MS = 5_000;
export const ESSAI_MAX_MS = 60_000;

/**
 * Ce que l'arrêt laisse au dernier essai. Moins que les 5 secondes de la perte du verrou
 * (`VIDAGE_SUR_PERTE_MS`, `index.ts`) et que les 10 secondes après lesquelles Docker tue le serveur.
 */
export const DERNIER_ESSAI_MS = 4_000;

/**
 * Vrai quand c'est la base qui ne peut pas écrire, et non ce tour qui ne s'écrit pas : disque plein
 * (53), serveur arrêté ou qui s'arrête (57), erreur du système ou interne (58, XX), connexion perdue
 * (08, ou une erreur du pilote sans SQLSTATE), conflit entre transactions (25, 40).
 */
export function baseEnPanne(error: unknown): boolean {
  const { sqlState } = classeDeLEchec(error);
  if (sqlState) return /^(08|25|40|53|57|58|XX)/.test(sqlState);
  const code = (error as { cause?: { code?: unknown } } | undefined)?.cause
    ?.code;
  return typeof code === "string" && /^(ERR_POSTGRES_|E[A-Z]+$)/.test(code);
}

type Ecriture = () => Promise<void>;
/** `memoire` : l'objet du store. Une conversation retirée de la mémoire puis relue en a un autre. */
type EnRetard = { memoire: object; ecrire: Ecriture };

export type ToursEnRetardOptions = {
  /** Passe par la file d'écriture de la conversation, pour garder l'ordre des tours. */
  enFile: (threadId: string, ecrire: Ecriture) => Promise<void>;
  /** La conversation vient d'entrer en retard, ou d'en sortir. */
  surChangement?: (threadId: string) => void;
  dans?: (run: () => void, ms: number) => () => void;
};

const plusTard = (run: () => void, ms: number) => {
  const minuteur = setTimeout(run, ms);
  minuteur.unref?.();
  return () => clearTimeout(minuteur);
};

export class ToursEnRetard {
  readonly #retards = new Map<string, EnRetard>();
  readonly #options: ToursEnRetardOptions;
  #attente = ESSAI_MS;
  #arreter: (() => void) | undefined;
  #passage: Promise<void> | undefined;

  constructor(options: ToursEnRetardOptions) {
    this.#options = options;
  }

  enRetard(threadId: string): boolean {
    return this.#retards.has(threadId);
  }

  /** L'écriture a échoué. Elle remplace celle d'avant, qu'elle contient. */
  noter(threadId: string, memoire: object, ecrire: Ecriture) {
    const avant = this.#retards.get(threadId);
    this.#retards.set(threadId, {
      memoire,
      // Une autre mémoire ne contient pas l'écriture d'avant : les deux, dans l'ordre.
      ecrire:
        avant && avant.memoire !== memoire
          ? async () => {
              await avant.ecrire();
              await ecrire();
            }
          : ecrire,
    });
    if (!avant) this.#options.surChangement?.(threadId);
    this.#programmer();
  }

  /**
   * Avant d'écrire un tour : celui d'une mémoire d'avant, retirée puis relue, passe d'abord. Raté, il
   * reste en retard.
   */
  async dAbord(threadId: string, memoire: object): Promise<void> {
    const avant = this.#retards.get(threadId);
    if (!avant || avant.memoire === memoire) return;
    await avant.ecrire().then(
      () => this.oublier(threadId),
      () => undefined,
    );
  }

  /** Cette mémoire est écrite, ses tours manqués compris. */
  rattrape(threadId: string, memoire: object) {
    if (this.#retards.get(threadId)?.memoire === memoire)
      this.oublier(threadId);
  }

  /** La conversation est supprimée, ou à quelqu'un d'autre : plus rien d'elle ne s'écrit. */
  oublier(threadId: string) {
    if (this.#retards.delete(threadId)) this.#options.surChangement?.(threadId);
  }

  /** Refait chaque écriture en retard, une fois. Un échec n'arrête pas les autres. */
  retenter(): Promise<void> {
    this.#passage ??= this.#passer().finally(() => {
      this.#passage = undefined;
    });
    return this.#passage;
  }

  async #passer(): Promise<void> {
    const avant = this.#retards.size;
    for (const threadId of [...this.#retards.keys()])
      await this.#options.enFile(threadId, async () => {
        // Relue à son tour dans la file : un tour écrit entre-temps l'a peut-être déjà rattrapée.
        const retard = this.#retards.get(threadId);
        if (!retard) return;
        // L'échec est déjà au journal, avec son erreur : ce passage n'en dit que le compte.
        const ecrit = await retard.ecrire().then(
          () => true,
          () => false,
        );
        if (!ecrit) {
          // `ecrire` a pu se noter elle-même, sans l'écriture d'avant qu'elle portait.
          this.#retards.set(threadId, retard);
        } else if (this.#retards.get(threadId) === retard)
          this.oublier(threadId);
      });
    const restent = this.#retards.size;
    if (avant > 0)
      console.info(
        JSON.stringify({ type: "tours-en-retard", retentes: avant, restent }),
      );
  }

  /** Le dernier essai, à l'arrêt : borné, pour que l'arrêt ne dépende pas d'une base muette. */
  async avantArret(ms: number = DERNIER_ESSAI_MS): Promise<void> {
    this.arreter();
    if (this.#retards.size === 0) return;
    let annuler = () => {};
    await Promise.race([
      this.retenter(),
      new Promise<void>((resolve) => {
        annuler = (this.#options.dans ?? plusTard)(resolve, ms);
      }),
    ]);
    annuler();
  }

  arreter() {
    this.#arreter?.();
    this.#arreter = undefined;
  }

  #programmer() {
    if (this.#arreter) return;
    this.#arreter = (this.#options.dans ?? plusTard)(() => {
      void this.retenter().finally(() => {
        this.#arreter = undefined;
        this.#attente =
          this.#retards.size === 0
            ? ESSAI_MS
            : Math.min(this.#attente * 2, ESSAI_MAX_MS);
        if (this.#retards.size > 0) this.#programmer();
      });
    }, this.#attente);
  }
}
