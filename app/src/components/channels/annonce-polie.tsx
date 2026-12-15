// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useCallback, useEffect, useState } from "react";

/** Combien de temps la phrase reste dans la région avant qu'elle ne se vide. */
const EFFACER_MS = 10_000;

/** Une phrase à annoncer, et son numéro : une même phrase redite est un nouveau nœud, donc relue. */
type Annonce = { texte: string; id: number };

/**
 * #1569. Une phrase pour un lecteur d'écran, dans une région polie montée avant elle. Une région
 * insérée avec son texte n'est souvent pas lue (Modern Web Guidance, accessibilité, « Live
 * Regions ») : la région naît vide, puis reçoit la phrase. Elle se vide après dix secondes, pour ne
 * pas laisser en mode lecture une phrase déjà dite.
 */
export function useAnnonce() {
  const [annonce, poser] = useState<Annonce | null>(null);
  const annoncer = useCallback(
    (texte: string) => poser((avant) => ({ texte, id: (avant?.id ?? 0) + 1 })),
    [],
  );
  useEffect(() => {
    if (!annonce) return;
    const minuteur = window.setTimeout(() => poser(null), EFFACER_MS);
    return () => window.clearTimeout(minuteur);
  }, [annonce]);
  return [annonce, annoncer] as const;
}

export function RegionPolie({ annonce }: { annonce: Annonce | null }) {
  return (
    <div
      aria-atomic="true"
      aria-live="polite"
      className="sr-only"
      data-slot="annonce-polie"
    >
      {annonce ? <span key={annonce.id}>{annonce.texte}</span> : null}
    </div>
  );
}
