// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Ce que le processus enfant de lecture d'un PDF (`pdf-text-child.ts`) se retire à lui-même avant de
 * toucher au PDF. À part pour qu'un test puisse le vérifier dans un enfant à lui, sans lire un PDF.
 */

/**
 * Coupe les API réseau du web. pdf.js ne s'en sert que si on lui donne une adresse (`url`,
 * `cMapUrl`, `standardFontDataUrl`, `wasmUrl`) et on ne lui en donne aucune ; ceci le garantit même
 * si une version future en décidait autrement.
 */
export function closeTheNetwork(): void {
  const refuse = () => {
    throw new Error("Pas de réseau dans la lecture d'un PDF.");
  };
  const globals = globalThis as Record<string, unknown>;
  for (const name of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]) {
    globals[name] = refuse;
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
