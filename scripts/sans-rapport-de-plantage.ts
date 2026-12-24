// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1016) : aucun rapport de plantage de Bun vers bun.report pendant les tests, préchargé par
 * chaque `bunfig.toml` (`[test] preload`).
 *
 * Bun envoie de lui-même un rapport quand il plante, sous macOS et Windows. `telemetry = false`, dans le
 * `bunfig.toml` du dossier courant, l'en empêche pour `bun <fichier>` et `bun run`, mais pas pour
 * `bun test` (mesuré le 24/12/2026 avec les versions canary 1.4.4 et 1.5.1, qui envoient aussi sous
 * Linux). `DO_NOT_TRACK` l'en empêche partout, mais Bun la lit par `getenv(3)` : l'écrire dans
 * `process.env` n'y change rien. Elle est donc posée ici dans l'environnement du processus lui-même,
 * par la bibliothèque C.
 *
 * `process.env` n'est pas touché : les tests qui regardent ce qu'une commande hérite voient le leur.
 * Sous Windows (hors WSL), rien n'est posé.
 */
import { dlopen, FFIType } from "bun:ffi";

const BIBLIOTHEQUES: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ["libSystem.B.dylib"],
  // La glibc, puis musl (images Alpine).
  linux: [
    "libc.so.6",
    `libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`,
  ],
};

/** La fonction `setenv` de la bibliothèque C, ou null si aucune ne s'ouvre. */
function ouvrirSetenv() {
  for (const nom of BIBLIOTHEQUES[process.platform] ?? []) {
    try {
      return dlopen(nom, {
        setenv: {
          args: [FFIType.cstring, FFIType.cstring, FFIType.i32],
          returns: FFIType.i32,
        },
      }).symbols.setenv;
    } catch {
      // La bibliothèque suivante.
    }
  }
  return null;
}

const setenv = ouvrirSetenv();
if (setenv) setenv(Buffer.from("DO_NOT_TRACK\0"), Buffer.from("1\0"), 1);
else if (process.platform !== "win32")
  console.warn(
    "DO_NOT_TRACK n'a pas pu être posé : si Bun plante pendant ces tests, il peut envoyer un rapport à bun.report.",
  );
