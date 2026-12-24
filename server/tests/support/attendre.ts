// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#986) : attendre un effet, pas un délai. Rend la main dès que `condition` est vraie.
 *
 * La limite n'est là que pour dire ce qui n'est pas venu, au lieu de laisser le test dépasser le
 * délai de Bun sans un mot. Elle ne sert jamais à prouver une absence : pour cela, le test garde un
 * témoin.
 */
export async function attendre(
  condition: () => boolean | Promise<boolean>,
  quoi: string,
  limiteMs = 4_000,
): Promise<void> {
  const fin = performance.now() + limiteMs;
  while (!(await condition())) {
    if (performance.now() > fin) throw new Error(`Pas venu : ${quoi}.`);
    await Bun.sleep(5);
  }
}
