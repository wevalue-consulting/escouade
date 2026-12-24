// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1969) : une limite de taille s'applique pendant le téléchargement.
 *
 * Le navigateur range ses téléchargements dans un dossier choisi au lancement (`downloadsPath`), chacun
 * sous son identifiant : `<identifiant>.crdownload` tant qu'il arrive, puis `<identifiant>`. On suit la
 * taille de ces fichiers, et l'identifiant suffit à l'annuler (`Browser.cancelDownload`). Tous y passent,
 * une fenêtre ouverte par la page comprise.
 *
 * Les événements de Chromium (`Browser.downloadProgress`) disent aussi la taille, mais les recevoir
 * demande de reprendre à Playwright le réglage des téléchargements. `downloads.ts` vérifie aussi la
 * taille du fichier reçu.
 */
import { type FSWatcher, watch } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const ARRIVING = ".crdownload";
/** Au plus une lecture du dossier par intervalle, et aucune quand rien n'arrive. */
const LOOK_EVERY_MS = 50;

/** Ce qu'un téléchargement peut faire, décidé quand il commence. */
export type DownloadBound = {
  maxBytes: number;
  /** Annulé pour sa taille. Rend de quoi le retirer, si l'annulation n'a pas pris. */
  tooLarge?: () => () => void;
  /** Efface aussi un fichier trop gros déjà fini. Faux quand un autre s'en charge. */
  removeFinished: boolean;
};

export function boundDownloads(options: {
  folder: string;
  boundFor: () => DownloadBound;
  cancel: (guid: string) => Promise<unknown>;
}): () => void {
  const { folder } = options;
  const known = new Map<string, DownloadBound & { stopping?: boolean }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: FSWatcher | undefined;
  /** Un changement arrivé pendant un regard en demande un autre. */
  let changed = false;

  async function look(): Promise<void> {
    const names = await readdir(folder);
    const here = new Set(names.map(guidOf));
    for (const guid of [...known.keys()])
      if (!here.has(guid)) known.delete(guid);
    for (const name of names) {
      const guid = guidOf(name);
      let bound = known.get(guid);
      if (!bound) {
        bound = options.boundFor();
        known.set(guid, bound);
      }
      if (bound.stopping) continue;
      const path = join(folder, name);
      const size = (await stat(path).catch(() => undefined))?.size ?? 0;
      if (size <= bound.maxBytes) continue;
      if (name.endsWith(ARRIVING)) void stop(guid, bound);
      else if (bound.removeFinished)
        await rm(path, { force: true }).catch(() => undefined);
    }
  }

  async function stop(
    guid: string,
    bound: DownloadBound & { stopping?: boolean },
  ): Promise<void> {
    bound.stopping = true;
    const undo = bound.tooLarge?.();
    try {
      await options.cancel(guid);
    } catch {
      // Fini entre-temps, ou navigateur parti : le prochain regard le dira.
      undo?.();
      bound.stopping = false;
      soon();
    }
  }

  function soon(): void {
    if (timer || !watcher) return;
    timer = setTimeout(() => {
      void look()
        .catch(() => undefined)
        .finally(() => {
          timer = undefined;
          if (changed) {
            changed = false;
            soon();
          }
        });
    }, LOOK_EVERY_MS);
  }

  const end = () => {
    watcher?.close();
    watcher = undefined;
    clearTimeout(timer);
  };
  try {
    watcher = watch(folder, () => {
      if (timer) changed = true;
      else soon();
    });
    watcher.on("error", end);
  } catch (error) {
    console.warn(
      JSON.stringify({ type: "downloads-not-watched", error: String(error) }),
    );
  }
  return end;
}

function guidOf(name: string): string {
  return name.endsWith(ARRIVING) ? name.slice(0, -ARRIVING.length) : name;
}
