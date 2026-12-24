// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { MouseEvent } from "react";
import { buttonVariants } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { focusArrival, SCREEN_ID, screenTarget } from "@/lib/screen-focus";
import { cn } from "@/lib/utils";

/**
 * Escouade (#1999) : « Aller au contenu », le premier arrêt de Tab de chaque page (RGAA 12.7). Il
 * n'est dessiné que quand il a le focus, et mène là où va le focus à un changement d'écran (#832) :
 * le titre de l'écran, ou à défaut son `<main>`. Tab suivant est alors dans le contenu.
 *
 * Le clic ne laisse pas faire le navigateur : suivre `#contenu` ajouterait une entrée à l'historique,
 * et le routeur la prendrait pour une navigation. L'adresse reste vraie (un `<main>` porte cet
 * identifiant) pour qui lit la page. Ouvert dans un autre onglet (Ctrl, ⌘, Maj), c'est un lien comme
 * un autre.
 *
 * Centré en haut : dans OpenBot Desktop, les boutons de la fenêtre d'un Mac sont en haut à gauche.
 */
export function SkipLink() {
  return (
    <a
      className={cn(
        buttonVariants({ size: "lg" }),
        "fixed top-3 left-1/2 z-60 -translate-x-1/2 shadow-lg not-focus:sr-only",
      )}
      data-slot="skip-link"
      href={`#${SCREEN_ID}`}
      onClick={skip}
    >
      {t("Aller au contenu", "Skip to content")}
    </a>
  );
}

function skip(event: MouseEvent<HTMLAnchorElement>) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const target = screenTarget(event.currentTarget.ownerDocument);
  if (!target) return;
  focusArrival(target);
  // `focusArrival` ne fait rien défiler : le titre d'une page déjà descendue serait hors de l'écran.
  target.scrollIntoView({ block: "nearest" });
}
