// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Ce que le processus enfant de lecture d'un PDF (`pdf-text-child.ts`) se retire à lui-même avant de
 * toucher au PDF. À part pour qu'un test puisse le vérifier dans un enfant à lui, sans lire un PDF.
 */

/**
 * Ferme les points d'entrée réseau que pdf.js pourrait emprunter, et ceux de Bun qui se laissent
 * remplacer.
 *
 * pdf.js ne télécharge que si on lui donne une adresse (`url`, `cMapUrl`, `standardFontDataUrl`,
 * `wasmUrl`), par le `fetch` global, et on ne lui en donne aucune : fermer `fetch` le garantit même
 * si une version future en décidait autrement. `WebSocket`, `XMLHttpRequest`, `EventSource` et
 * `Worker` (un Worker a son propre `fetch`, intact) sont fermés pour la même raison ; `Bun.connect`,
 * `Bun.listen`, `Bun.serve`, `Bun.spawn` et `Bun.spawnSync` en plus, parce que cela ne coûte rien.
 *
 * CE N'EST PAS UNE COUPURE DU RÉSEAU. `Bun.fetch` est en lecture seule et ne se remplace pas, et les
 * modules de Bun (`node:net`, `node:http`, `node:child_process`) restent joignables par un code qui
 * irait les chercher. La garantie porte sur ce que pdf.js fait, pas sur ce qu'un code détourné
 * pourrait faire ; voir l'en-tête de `pdf-text-child.ts`.
 */
export function closeTheNetwork(): void {
  // Une `function` et pas une flèche : appelée avec `new` (`new WebSocket(…)`), elle doit lever la
  // même erreur, pas « n'est pas un constructeur ».
  const refuse = function refuse(): never {
    throw new Error("Pas de réseau dans la lecture d'un PDF.");
  };
  const globals = globalThis as Record<string, unknown>;
  for (const name of [
    "fetch",
    "WebSocket",
    "XMLHttpRequest",
    "EventSource",
    "Worker",
  ]) {
    globals[name] = refuse;
  }
  const bun = Bun as unknown as Record<string, unknown>;
  for (const name of ["connect", "listen", "serve", "spawn", "spawnSync"]) {
    bun[name] = refuse;
  }
}

/** Fait taire la console : rien d'autre que le résultat n'arrive sur la sortie standard. */
export function silenceTheConsole(): void {
  const quiet = () => {};
  console.log = quiet;
  console.info = quiet;
  console.warn = quiet;
  console.error = quiet;
  console.debug = quiet;
}
