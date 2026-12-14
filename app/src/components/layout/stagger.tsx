import type * as React from "react";

import { useEntrance } from "@/lib/entrance";
import { cn } from "@/lib/utils";

/**
 * A row or card arriving as part of a list.
 *
 * WHY A LIST ANIMATES AT ALL. A configuration screen is a stack of unrelated decisions, and when
 * they all appear on the same frame there is nothing telling the eye where to start. A short
 * cascade down the list does that, and nothing else — it is not decoration, and it is not here to
 * be noticed.
 *
 * 40ms apart, which is the middle of the 30–80ms that reads as one movement rather than as items
 * queueing. Past that it stops being a cascade and starts being a wait.
 *
 * CAPPED, because the cost of a stagger is paid by whatever is last. Twelve items at 40ms is 480ms
 * before the final one starts; a list of forty would leave the bottom half sitting blank for two
 * seconds while somebody is already trying to read it. Past the cap everything arrives together.
 */
const STAGGER_MS = 40;
const STAGGER_CAP = 12;

/**
 * ONLY ON MOUNT, AND THIS IS THE LOAD-BEARING PART. These lists re-render constantly — a grant
 * toggled, a query refetched, a filter typed. If the entrance replayed on those, granting a plugin
 * would make the whole page flicker. React keeps the elements mounted across those renders, so it
 * does not.
 *
 * The corollary is that anything which REMOUNTS a list must not use this: switching a tab, or
 * paging a table, would replay the cascade every time. Those lists are left alone deliberately.
 *
 * Escouade (#536) : l'entrée calme du mouvement « Signature » (`.signature-enter`, par
 * `@starting-style`), sans JavaScript à chaque image. `@starting-style` rejouerait à chaque
 * insertion, et React réinsère une ligne qu'il déplace quand la liste change d'ordre : la classe
 * s'en va donc dès que l'entrée a joué (`useEntrance`), et la garantie ci-dessus tient toujours.
 * Le décalage est un `transition-delay` : pendant ce temps, la ligne attend, transparente, à son
 * état de départ, 480 ms au plus. Elle est déjà là : on peut la cliquer et la lire au lecteur
 * d'écran. Il passe par `--enter-delay`, que seule la règle de `.signature-enter` lit, sous
 * `prefers-reduced-motion: no-preference` : posé en ligne, il retarderait aussi, sous mouvement
 * réduit, tout changement de style de la ligne (un thème, une couleur héritée), puisque la
 * transition n'y finit jamais et que la classe reste. Sous mouvement réduit, rien ne bouge et rien
 * n'attend.
 */
export function StaggerItem({
  children,
  className,
  index,
}: {
  children: React.ReactNode;
  className?: string;
  /** Position in the list. Delay is derived from it, so it must be the render index. */
  index: number;
}) {
  const delay = Math.min(index, STAGGER_CAP) * STAGGER_MS;
  const { entered, onTransitionEnd } = useEntrance();

  return (
    <div
      className={cn(!entered && "signature-enter", className)}
      onTransitionEnd={onTransitionEnd}
      style={
        delay > 0 && !entered
          ? ({ "--enter-delay": `${delay}ms` } as React.CSSProperties)
          : undefined
      }
    >
      {children}
    </div>
  );
}
