// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { ComponentProps } from "react";
import type { ExtraProps } from "streamdown";
import { cn } from "@/lib/utils";

/** La taille de Streamdown (2.6.0) pour chaque niveau écrit : l'aspect d'une réponse ne change pas. */
const TAILLES = {
  1: "text-3xl",
  2: "text-2xl",
  3: "text-xl",
  4: "text-lg",
  5: "text-base",
  6: "text-sm",
} as const;
type Niveau = keyof typeof TAILLES;

/**
 * Escouade (#2194) : un titre écrit par un collègue IA se range sous ceux de la page.
 *
 * Il écrit « # Brouillon de compte rendu » sans savoir où sa réponse s'affiche, et ce titre devenait
 * celui de la page. La conversation tient le niveau 1 et le sujet le niveau 2 : une réponse commence
 * au 3 (RGAA 9.1). Seul le niveau change. « Copier » donne toujours le Markdown écrit.
 */
function titre(ecrit: Niveau) {
  const Balise = (["h3", "h4", "h5", "h6", "h6", "h6"] as const)[ecrit - 1];
  return function TitreDeReponse({
    node: _node,
    className,
    ...reste
  }: ComponentProps<"h3"> & ExtraProps) {
    return (
      <Balise
        {...reste}
        className={cn(
          "mt-6 mb-2 font-semibold",
          TAILLES[ecrit],
          // Ce que `theme.css` donne aux balises h1 à h3.
          ecrit <= 3 && "font-heading tracking-[-0.02em]",
          className,
        )}
        data-streamdown={`heading-${ecrit}`}
      />
    );
  };
}

export const titresDeReponse = {
  h1: titre(1),
  h2: titre(2),
  h3: titre(3),
  h4: titre(4),
  h5: titre(5),
  h6: titre(6),
};
