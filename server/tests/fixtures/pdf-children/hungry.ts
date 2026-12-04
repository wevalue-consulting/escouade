// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui prend de la mémoire, 16 Mo à la fois, écrits pour qu'ils comptent vraiment. Il
// s'arrête à 1 Go et attend : si le parent ne le tue pas, le test finit en délai dépassé, pas en
// machine à genoux.
const kept: Uint8Array[] = [];
const grab = () => {
  if (kept.length >= 64) return;
  kept.push(new Uint8Array(16 * 1024 * 1024).fill(1));
  setTimeout(grab, 5);
};
grab();
setTimeout(() => process.exit(0), 15_000);
