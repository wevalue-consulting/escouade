// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1016) : écrit ce que la bibliothèque C rend pour `DO_NOT_TRACK` dans un `bun test`, comme
 * Bun le lit au moment d'un plantage. Lancé par `tests/do-not-track.test.ts` ; vert dans tous les cas.
 */
import { test } from "bun:test";
import { dlopen, FFIType } from "bun:ffi";

test("DO_NOT_TRACK, par getenv(3)", () => {
  const { symbols } = dlopen(
    process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6",
    { getenv: { args: [FFIType.cstring], returns: FFIType.cstring } },
  );
  const lu = symbols.getenv(Buffer.from("DO_NOT_TRACK\0"));
  console.log(`GETENV ${lu ? String(lu) : "absente"}`);
});
