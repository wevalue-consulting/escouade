// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Chargé avant `scripts/messagerie-acces.ts` par son test (`bun --preload`) : l'entrée standard s'y
 * dit un terminal, comme quand l'exploitant lance le script sans tube. Un test ne peut pas ouvrir de
 * vrai terminal partout où la CI tourne ; c'est ce que le script lit qui est simulé, pas sa règle.
 */
Object.defineProperty(process.stdin, "isTTY", {
  value: true,
  configurable: true,
});
