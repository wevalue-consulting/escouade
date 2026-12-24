// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1969) : les fichiers que la page fait télécharger au navigateur d'un collègue IA.
 *
 * Playwright range chaque téléchargement dans un dossier temporaire à lui, sous un nom au hasard, et
 * l'efface avec le navigateur. Le clic sur « Exporter » se disait réussi, et rien ne disait que le
 * fichier n'était nulle part où le collègue IA pouvait le lire.
 *
 * LE FICHIER RESTE HORS DE SON DOSSIER. Il attend ici, et la réponse au geste le dit : son nom, sa
 * taille et un identifiant. Pour le garder, le collègue IA appelle `computer_write_file` avec cet
 * identifiant et un chemin à lui : une écriture comme une autre, jugée, validée et inscrite au registre
 * pour elle-même. La poser d'office dans la suite du clic ferait dépendre un geste déjà parti d'une
 * validation : à son accord, c'est le clic qui serait refait.
 *
 * Sans Playwright à l'import (un type seulement), pour que les tests n'aient pas besoin d'un navigateur.
 */
import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import type { BrowserContext, Download } from "playwright";
import { MAX_COMPUTER_FILE_BYTES } from "../../shared/file-download";
import { boundDownloads } from "./download-size";
import { DEFAULT_WORKSPACE_LIMITS } from "./workspace";

/** Pourquoi un fichier n'est pas gardé. */
export type DownloadProblem =
  | "too_large"
  | "too_slow"
  | "too_many"
  | "interrupted";

/** Ce que la réponse d'un geste dit d'un téléchargement. Le nom vient de la page. */
export type DownloadReport =
  | { name: string; state: "ready"; id: string; bytes: number }
  | { name: string; state: "running" }
  | { name: string; state: "lost"; problem: DownloadProblem };

export type DownloadLimits = {
  /** Octets au plus d'un fichier gardé : ce qu'une écriture dans le dossier accepte. */
  maxBytes: number;
  /** Octets au plus de ce qu'une personne télécharge pendant qu'elle a la main. */
  personMaxBytes: number;
  /** Fichiers en attente au plus. Un nouveau remplace le plus ancien déjà reçu. */
  maxHeld: number;
  /** Un téléchargement plus long est annulé. */
  maxMs: number;
  /** L'attente d'un téléchargement après un geste. */
  startMs: number;
  /** L'attente de la fin d'un téléchargement commencé. Au-delà, la réponse suivante le dira. */
  finishMs: number;
};

export const DEFAULT_DOWNLOAD_LIMITS: DownloadLimits = {
  maxBytes: MAX_COMPUTER_FILE_BYTES,
  personMaxBytes: DEFAULT_WORKSPACE_LIMITS.downloadBytes,
  maxHeld: 5,
  maxMs: 60_000,
  startMs: 250,
  finishMs: 8_000,
};

/** Une annulation pour la taille explique la coupure qui la suit, pas une plus tardive. */
const CUT_EXPLAINS_MS = 5_000;

type Entry = {
  id: string;
  name: string;
  download: Pick<Download, "cancel" | "delete" | "path">;
  state: "running" | "ready" | "lost";
  problem?: DownloadProblem;
  path?: string;
  bytes?: number;
  /** Le dernier état dit au collègue IA. */
  said?: Entry["state"];
  settled: Promise<void>;
};

/** Le nom que la page propose, sur une ligne, sans dossier ni caractère invisible. Jamais un chemin. */
export function downloadName(suggested: string): string {
  const last = suggested.split(/[\\/]/).pop() ?? "";
  const clean = last
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(clean).slice(0, 120).join("") || "download";
}

export type BotDownloads = ReturnType<typeof createDownloads>;

export function createDownloads(
  options: {
    limits?: Partial<DownloadLimits>;
    /** Faux pendant qu'une personne tient le navigateur : ce qu'elle télécharge n'est pas dit au collègue IA. */
    botIsDriving?: () => boolean;
  } = {},
) {
  const limits = { ...DEFAULT_DOWNLOAD_LIMITS, ...options.limits };
  const watched = new WeakSet<object>();
  const entries: Entry[] = [];
  const starts = new Set<() => void>();
  /** Fichiers annulés sans être gardés en liste, pas encore dits. */
  let unlisted = 0;
  /** Quand un téléchargement du collègue IA a été annulé pour sa taille, faute de savoir lequel. */
  const cuts: { at: number }[] = [];

  const drop = (entry: Entry) =>
    void entry.download.delete().catch(() => undefined);

  const lose = (entry: Entry, problem: DownloadProblem) => {
    entry.state = "lost";
    entry.problem = problem;
  };

  async function receive(entry: Entry): Promise<void> {
    let late: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"late">((resolve) => {
      late = setTimeout(() => resolve("late"), limits.maxMs);
    });
    try {
      // `path` attend la fin, et rejette un téléchargement coupé ou annulé.
      const done = await Promise.race([entry.download.path(), timedOut]);
      if (done === "late") {
        lose(entry, "too_slow");
        void entry.download.cancel().catch(() => undefined);
        drop(entry);
        return;
      }
      const { size } = await stat(done);
      if (size > limits.maxBytes) {
        lose(entry, "too_large");
        drop(entry);
        return;
      }
      entry.path = done;
      entry.bytes = size;
      entry.state = "ready";
      const ready = entries.filter((each) => each.state === "ready");
      // Jamais une fin négative : `slice` compterait depuis la fin, et effacerait bien avant la limite.
      const excess = Math.max(0, ready.length - limits.maxHeld);
      for (const oldest of ready.slice(0, excess)) {
        // Déjà dit, avec son échéance : il s'en va. Jamais dit : le collègue IA lira qu'il est perdu.
        if (oldest.said === "ready") entries.splice(entries.indexOf(oldest), 1);
        else lose(oldest, "too_many");
        drop(oldest);
      }
    } catch {
      const now = Date.now();
      const cut = cuts.findIndex(({ at }) => now - at < CUT_EXPLAINS_MS);
      lose(entry, cut === -1 ? "interrupted" : "too_large");
      cuts.splice(0, cut + 1);
      drop(entry);
    } finally {
      clearTimeout(late);
    }
  }

  function started(download: Download): void {
    if (options.botIsDriving && !options.botIsDriving()) return;
    // Au-delà d'un certain nombre de fichiers, un compte suffit.
    if (entries.length >= limits.maxHeld * 4) {
      unlisted += 1;
      void download.cancel().catch(() => undefined);
      return;
    }
    const entry: Entry = {
      id: `download-${randomBytes(4).toString("hex")}`,
      name: downloadName(download.suggestedFilename()),
      download,
      state: "running",
      settled: Promise.resolve(),
    };
    const running = entries.filter((each) => each.state === "running").length;
    if (running >= limits.maxHeld) {
      lose(entry, "too_many");
      void download.cancel().catch(() => undefined);
    } else entry.settled = receive(entry);
    entries.push(entry);
    for (const wake of [...starts]) wake();
  }

  return {
    /** Écoute ce navigateur, une fois. Le contexte couvre ses pages et celles qu'il ouvrira. */
    watch(context: Pick<BrowserContext, "on">): void {
      if (watched.has(context)) return;
      watched.add(context);
      context.on("download", started);
    },

    /**
     * Applique la limite de taille pendant le téléchargement, à ce que ce navigateur range dans ce dossier.
     * Rend de quoi arrêter.
     */
    bound(
      folder: string,
      cancel: (guid: string) => Promise<unknown>,
    ): () => void {
      return boundDownloads({
        folder,
        cancel,
        boundFor: () =>
          options.botIsDriving && !options.botIsDriving()
            ? { maxBytes: limits.personMaxBytes, removeFinished: true }
            : {
                maxBytes: limits.maxBytes,
                // Fini, c'est `receive` qui en vérifie la taille et l'efface.
                removeFinished: false,
                tooLarge: () => {
                  const cut = { at: Date.now() };
                  cuts.push(cut);
                  return () => {
                    const index = cuts.indexOf(cut);
                    if (index !== -1) cuts.splice(index, 1);
                  };
                },
              },
      });
    },

    /**
     * Après un geste : laisse un téléchargement commencer, puis finir, sans jamais attendre longtemps.
     * L'arrêt de la personne coupe l'attente.
     */
    async settle(signal?: AbortSignal): Promise<void> {
      const unsaid = () => entries.some((entry) => entry.said === undefined);
      if (!unsaid()) await pause(limits.startMs, starts, signal);
      // Un fichier déjà dit en route ne retient pas les gestes suivants.
      const running = entries.filter(
        (entry) => entry.state === "running" && entry.said === undefined,
      );
      if (running.length === 0) return;
      const finished = new Set<() => void>();
      void Promise.all(running.map((entry) => entry.settled)).then(() => {
        for (const wake of [...finished]) wake();
      });
      await pause(limits.finishMs, finished, signal);
    },

    /** Ce qui a changé depuis la dernière réponse, une fois chacun. Vide presque toujours. */
    report(): DownloadReport[] {
      const news: DownloadReport[] = [];
      for (const entry of [...entries]) {
        if (entry.said === entry.state) continue;
        entry.said = entry.state;
        const { name } = entry;
        if (entry.state === "ready")
          news.push({
            name,
            state: "ready",
            id: entry.id,
            bytes: entry.bytes ?? 0,
          });
        else if (entry.state === "lost") {
          news.push({
            name,
            state: "lost",
            problem: entry.problem ?? "interrupted",
          });
          entries.splice(entries.indexOf(entry), 1);
        } else news.push({ name, state: "running" });
      }
      return news;
    },

    /** Combien de fichiers ont été annulés sans détail depuis la dernière réponse. */
    unlisted(): number {
      const count = unlisted;
      unlisted = 0;
      return count;
    },

    /** Le fichier en attente sous cet identifiant, chez Playwright, ou rien. */
    held(id: string): string | undefined {
      return entries.find((entry) => entry.id === id && entry.state === "ready")
        ?.path;
    },

    /** Posé dans le dossier : l'exemplaire en attente s'efface. */
    release(id: string): void {
      const index = entries.findIndex((entry) => entry.id === id);
      const [entry] = index === -1 ? [] : entries.splice(index, 1);
      if (entry) drop(entry);
    },
  };
}

/** Attend `ms`, ou qu'on la réveille, ou l'arrêt. */
function pause(
  ms: number,
  wakes: Set<() => void>,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wakes.delete(done);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    wakes.add(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}
