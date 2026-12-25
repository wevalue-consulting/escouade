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
 * La dernière écriture ratée d'une conversation porte aussi les tours manqués avant elle (`#missed`,
 * `postgres-agent-runner.ts`).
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
  /**
   * Par conversation, la dernière écriture ratée de chaque mémoire, de la plus ancienne à la plus
   * récente. Presque toujours une seule. Une conversation retirée de la mémoire y reste tenue jusqu'à
   * son écriture, hors des bornes du store : la perdre serait pire.
   */
  readonly #retards = new Map<string, EnRetard[]>();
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

  /** L'écriture a échoué. Elle remplace celle d'avant de la même mémoire, qu'elle contient. */
  noter(threadId: string, memoire: object, ecrire: Ecriture) {
    const retards = this.#retards.get(threadId);
    const deja = retards?.find((retard) => retard.memoire === memoire);
    if (deja) deja.ecrire = ecrire;
    else if (retards) retards.push({ memoire, ecrire });
    else {
      this.#retards.set(threadId, [{ memoire, ecrire }]);
      this.#options.surChangement?.(threadId);
    }
    this.#programmer();
  }

  /**
   * Avant d'écrire un tour : ceux des mémoires d'avant, retirées puis relues, passent d'abord, dans
   * l'ordre. Raté, chacun reste en retard.
   */
  async dAbord(threadId: string, memoire: object): Promise<void> {
    const retards = this.#retards.get(threadId) ?? [];
    const place = retards.findIndex((retard) => retard.memoire === memoire);
    for (const avant of place === -1 ? [...retards] : retards.slice(0, place))
      await this.#refaire(threadId, avant);
  }

  /** Cette mémoire est écrite, ses tours manqués compris. */
  rattrape(threadId: string, memoire: object) {
    const retards = this.#retards.get(threadId);
    if (!retards) return;
    const restent = retards.filter((retard) => retard.memoire !== memoire);
    if (restent.length > 0) this.#retards.set(threadId, restent);
    else this.oublier(threadId);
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
    // Relues à leur tour dans la file : un tour écrit entre-temps les a peut-être déjà rattrapées.
    for (const threadId of [...this.#retards.keys()])
      await this.#options.enFile(threadId, () => this.dAbord(threadId, {}));
    if (avant > 0)
      console.info(
        JSON.stringify({
          type: "tours-en-retard",
          retentes: avant,
          restent: this.#retards.size,
        }),
      );
  }

  /** L'échec est déjà au journal, avec son erreur : le passage n'en dit que le compte. */
  async #refaire(threadId: string, retard: EnRetard): Promise<void> {
    if (!this.#retards.get(threadId)?.includes(retard)) return;
    await retard.ecrire().then(
      () => this.rattrape(threadId, retard.memoire),
      () => undefined,
    );
  }

  /**
   * Le dernier essai, à l'arrêt, borné : une base muette ne le fait pas durer. Un passage déjà en route
   * a pu échouer juste avant que la base revienne : le dernier vient après lui.
   */
  async avantArret(ms: number = DERNIER_ESSAI_MS): Promise<void> {
    this.arreter();
    if (this.#retards.size === 0) return;
    let annuler = () => {};
    await Promise.race([
      Promise.resolve(this.#passage).then(() => this.retenter()),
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
