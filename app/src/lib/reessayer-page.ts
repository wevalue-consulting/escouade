// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { QueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";

/** Combien de temps un essai attend les lectures du cadre avant de rouvrir la page sans elles. */
const FRAME_READS_MS = 1000;

/** Les routeurs dont une page se rouvre en ce moment : un essai à la fois. */
const enEssai = new WeakSet<AnyRouter>();

/** Le dernier essai : l'adresse rouverte, et quand. */
const dernierEssai = new WeakMap<AnyRouter, { href: string; fin: number }>();

/** Une page rouverte lit d'abord, et peut casser un moment après : c'est encore le même essai. */
const SAME_TRY_MS = 10_000;

/**
 * Un écran de panne qui se monte à l'adresse que l'on vient de rouvrir : l'essai a échoué. L'écran
 * d'avant est parti avec son état, remplacé par la coquille d'attente ou par la page elle-même.
 */
export function essaiEchoue(router: AnyRouter): boolean {
  const essai = dernierEssai.get(router);
  return (
    essai?.href === router.state.location.href &&
    Date.now() - essai.fin < SAME_TRY_MS
  );
}

/**
 * Un morceau de l'application qui n'a pas pu se charger, avec les mots de Chrome, de Firefox et de
 * Safari. Le navigateur peut garder cet échec tant que la page vit, et une version plus récente a pu
 * retirer ce fichier : seul un rechargement de la page le relit.
 */
function morceauManquant(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^(Failed to fetch|error loading) dynamically imported module|^Importing a module script failed/.test(
      error.message,
    )
  );
}

/**
 * Escouade (#2038) : rouvre la page en panne, en relisant ce qu'elle montre.
 *
 * Ce que plus aucun écran n'affiche quitte le cache de TanStack Query : une lecture en échec, ou une
 * donnée qui fait casser la page, reviendrait sinon aussitôt telle quelle. Reste ce que l'application
 * garde sans limite de durée (`gcTime: Infinity`) : un appel vocal pas encore enregistré n'existe que
 * là. Ce que le cadre affiche encore est relu sur place, sans le vider.
 *
 * `versAccueil` ouvre l'accueil au lieu de la page. Rien ne se lance pendant un essai, sauf partir à
 * l'accueil, qui le remplace.
 */
export async function reessayerPage(
  router: AnyRouter,
  queryClient: QueryClient,
  error: unknown,
  { versAccueil = false, recharger = () => window.location.reload() } = {},
): Promise<void> {
  if (enEssai.has(router) && !versAccueil) return;
  if (!versAccueil && morceauManquant(error)) {
    recharger();
    return;
  }
  enEssai.add(router);
  try {
    queryClient.removeQueries({
      predicate: (query) =>
        query.getObserversCount() === 0 && query.gcTime !== Infinity,
    });
    const relues = queryClient.invalidateQueries();
    if (versAccueil) {
      await router.navigate({ to: "/" });
      return;
    }
    await Promise.race([
      relues,
      new Promise((resolve) => setTimeout(resolve, FRAME_READS_MS)),
    ]);
    const { href } = router.state.location;
    dernierEssai.set(router, { href, fin: Number.POSITIVE_INFINITY });
    await router.invalidate();
    dernierEssai.set(router, { href, fin: Date.now() });
  } finally {
    enEssai.delete(router);
  }
}
