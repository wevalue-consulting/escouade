// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { QueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";

/** Combien de temps un essai attend les lectures du cadre avant de rouvrir la page sans elles. */
const FRAME_READS_MS = 1000;

/** Les routeurs dont une page se rouvre en ce moment : un essai à la fois. */
const enEssai = new WeakSet<AnyRouter>();

/** Un essai : l'adresse rouverte, ce qui dit qu'il est fini, et quand il l'a été. */
type Essai = { href: string; fini: Promise<void>; fin: number | null };

const dernierEssai = new WeakMap<AnyRouter, Essai>();

/** Une page rouverte lit d'abord, et peut casser un moment après : c'est encore le même essai. */
const SAME_TRY_MS = 10_000;

/**
 * L'essai dont vient un écran de panne qui se monte : celui de cette adresse, en cours (`fin` à null)
 * ou à peine fini. L'écran d'avant est parti avec son état, remplacé par la coquille d'attente ou par
 * la page elle-même. Fini, il a échoué, puisque la page casse encore ; en cours, on ne le sait pas.
 */
export function essaiDe(router: AnyRouter): Essai | null {
  const essai = dernierEssai.get(router);
  if (essai?.href !== router.state.location.href) return null;
  if (essai.fin !== null && Date.now() - essai.fin >= SAME_TRY_MS) return null;
  return essai;
}

/**
 * Un morceau de l'interface qui n'a pas pu se charger, avec les mots de Chrome, de Firefox, de Safari
 * (deux : le fichier manque, ou une page HTML répond à sa place) et de Vite pour une feuille de style.
 * D'ordinaire, une mise à jour a retiré ce fichier sous une page restée ouverte (#2068). Rouvrir
 * l'écran n'y ferait rien : seul un rechargement de la page entière prend la nouvelle interface.
 */
export function morceauManquant(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^(Failed to fetch|error loading) dynamically imported module|^Importing a module script failed|is not a valid JavaScript MIME type|^Unable to preload CSS/.test(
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
  { versAccueil = false } = {},
): Promise<void> {
  if (enEssai.has(router) && !versAccueil) return;
  enEssai.add(router);
  try {
    queryClient.removeQueries({
      predicate: (query) =>
        query.getObserversCount() === 0 && query.gcTime !== Infinity,
    });
    const relues = queryClient.invalidateQueries();
    // Pour l'accueil aussi : il lit parfois la donnée fautive que la barre de gauche affiche encore.
    await Promise.race([
      relues,
      new Promise((resolve) => setTimeout(resolve, FRAME_READS_MS)),
    ]);
    const href = versAccueil ? "/" : router.state.location.href;
    const { promise: fini, resolve } = Promise.withResolvers<void>();
    const essai: Essai = { href, fini, fin: null };
    dernierEssai.set(router, essai);
    try {
      await (versAccueil ? router.navigate({ to: "/" }) : router.invalidate());
    } finally {
      essai.fin = Date.now();
      resolve();
    }
  } finally {
    enEssai.delete(router);
  }
}
