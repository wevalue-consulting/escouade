// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Ce que le processus enfant de lecture d'un document (`pdf-text-child.ts`, `office-text-child.ts`)
 * se retire à lui-même avant de toucher au document. À part pour qu'un test puisse le vérifier dans
 * un enfant à lui, sans lire de document.
 */

import { writeSync } from "node:fs";
import { confineTheReader } from "./kernel-sandbox";

/**
 * Isole le processus qui lit, puis ferme les points d'entrée réseau de JavaScript.
 *
 * Escouade (#609) : d'abord l'isolement par le noyau (`confineTheReader`, `kernel-sandbox.ts`).
 * Sous Linux, c'est lui qui tient : ni socket, ni programme lancé, ni fichier lu hors du code et
 * des bibliothèques, ni écriture, ni `/proc` d'un autre processus, quelle que soit la voie
 * (`Bun.fetch`, `node:net`, `node:http`, `node:child_process`, le système de fichiers). Il relance
 * le processus une fois (voir son en-tête) : rien de ce qui précède cet appel ne doit avoir lu
 * l'entrée standard. Hors de Linux, il n'isole rien.
 *
 * S'il ne peut pas s'isoler, l'enfant s'arrête ici, sans avoir lu un octet du document, et le dit
 * par sa seule réponse : `{"ok":false,"reason":"unconfined"}` (`refuseUnconfined`). Le lanceur en
 * fait un refus à part, qui n'accuse pas le fichier, et l'écrit au journal du serveur
 * (`logUnconfinedReader`, `pdf-text.ts`). Lever l'erreur ferait sortir l'enfant en erreur, sans
 * trace : la personne lirait « le document est sans doute endommagé ».
 *
 * Ensuite, la fermeture en JavaScript (`closeTheWebApis`), qui vaut sur tout système : un appel par
 * une voie fermée échoue tout de suite, avec un message qui dit pourquoi.
 *
 * `confine` n'est un paramètre que pour les tests, qui y mettent un isolement qui échoue, sur tout
 * système. Les enfants l'appellent sans argument.
 */
export function closeTheNetwork(
  confine: () => unknown = confineTheReader,
): void {
  try {
    confine();
  } catch {
    refuseUnconfined();
  }
  closeTheWebApis();
}

/**
 * La seule réponse d'un enfant qui n'a pas pu s'isoler, écrite d'un trait sur la sortie standard
 * avant de quitter : rien d'autre ne tourne après, ni l'entrée standard lue, ni le lecteur chargé.
 */
export function refuseUnconfined(): never {
  writeSync(1, JSON.stringify({ ok: false, reason: "unconfined" }));
  process.exit(0);
}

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
 * Seule, ce n'est pas une coupure du réseau : `Bun.fetch` est en lecture seule et ne se remplace pas,
 * et les modules de Bun (`node:net`, `node:http`, `node:child_process`) restent joignables par un
 * code qui irait les chercher. Sous Linux, l'isolement par le noyau les ferme ; ailleurs, non.
 */
export function closeTheWebApis(): void {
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
