// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui écrit sans fin, 1 Mo toutes les 10 ms, bien plus qu'un résultat ne peut peser. Avec le
// plafond de sortie, le parent le tue au premier morceau ; sans lui, il lirait jusqu'au délai.
const chunk = "x".repeat(1024 * 1024);
const end = Date.now() + 15_000;
while (Date.now() < end) {
  await Bun.write(Bun.stdout, chunk);
  await Bun.sleep(10);
}

export {};
