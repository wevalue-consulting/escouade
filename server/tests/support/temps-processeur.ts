// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le temps processeur que ce fil a pris pour `faire`, en ms (#2076). Pour un seuil serré sur un calcul :
 * l'horloge compte aussi l'attente d'un cœur, et le test échouait sur une machine occupée sans que
 * le code ait ralenti. Pas pour une attente (délai, réseau, base) : elle ne prend pas de processeur.
 */
export function tempsProcesseur(faire: () => void): number {
  const debut = process.threadCpuUsage();
  faire();
  const { user, system } = process.threadCpuUsage(debut);
  return (user + system) / 1_000;
}
