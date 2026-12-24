// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type ComponentProps, useLayoutEffect, useRef } from "react";
import type { ExtraProps } from "streamdown";
import { t } from "@/lib/i18n";
import { usePleinEcranAuClavier } from "@/lib/plein-ecran-tableau";
import { cn } from "@/lib/utils";

/** Ce que le nom d'un tableau reprend de ses en-têtes, au plus (comme `EXTRAIT_DU_NOM`, #823). */
const EXTRAIT_DU_NOM = 60;

/** Le nom de la zone : ses en-têtes, qui distinguent deux tableaux d'une même réponse. */
function nomDuTableau(tableau: HTMLTableElement): string {
  const entetes = [...tableau.querySelectorAll("thead th")]
    .map((cellule) => cellule.textContent?.trim())
    .filter(Boolean)
    .join(", ");
  const lettres = Array.from(entetes);
  const extrait =
    lettres.length > EXTRAIT_DU_NOM
      ? `${lettres
          .slice(0, EXTRAIT_DU_NOM - 1)
          .join("")
          .trimEnd()}…`
      : entetes;
  return extrait
    ? t(
        `Tableau « ${extrait} », faites défiler pour voir la suite`,
        `“${extrait}” table, scroll to see the rest`,
      )
    : t(
        "Tableau, faites défiler pour voir la suite",
        "Table, scroll to see the rest",
      );
}

/**
 * Escouade (#1813) : le tableau d'une réponse se fait défiler au clavier quand il dépasse de son cadre.
 *
 * POURQUOI. Un mot entier par ligne (`.conversation-reply` dans theme.css) élargit un tableau de quatre
 * colonnes au-delà de la colonne de lecture : il défile dans le cadre de Streamdown, qui défile aussi
 * au-delà de 300 px de haut. Chrome et Edge donnent d'eux-mêmes le focus à un tel cadre, sauf s'il contient
 * un lien ; Safari, jamais. D'où, comme pour le cadre d'une validation (`useScrolls`, #823) : une zone
 * nommée, dans l'ordre de tabulation, seulement tant qu'elle défile (Modern Web Guidance,
 * `responsive-table` et `accessibility`).
 *
 * POURQUOI PAR L'EN-TÊTE. Le cadre est à Streamdown, qui ne laisse remplacer que le tableau entier,
 * boutons compris, et n'exporte pas celui du plein écran. L'en-tête, lui, se remplace seul : il garde
 * ici la classe et l'attribut de Streamdown (2.6.0), et règle le cadre qui le contient. Aucun nœud
 * n'est ajouté : « Copier le tableau » et « Télécharger le tableau » relèvent le texte des cellules.
 *
 * UN CLIC N'Y MET PAS LE FOCUS, pas plus que dans un cadre que Chrome rend focalisable lui-même. Sinon,
 * après un clic dans une case, les chiffres ne choisissaient plus dans une carte de décision
 * (`decision-card.tsx`). De même quand Tab l'y avait mis (#1826) : le clic le lui reprend.
 *
 * EN PLEIN ÉCRAN, le même en-tête tient la fenêtre au clavier (`usePleinEcranAuClavier`, #1828).
 */
export function EnTeteDeTableau({
  node: _node,
  className,
  ...reste
}: ComponentProps<"thead"> & ExtraProps) {
  const entete = useRef<HTMLTableSectionElement>(null);
  usePleinEcranAuClavier(entete);
  useLayoutEffect(() => {
    const tableau = entete.current?.closest("table");
    const cadre = tableau?.parentElement;
    if (!tableau || !cadre) return;
    const mesurer = () => {
      // Un pixel de marge pour l'arrondi des mesures.
      if (
        cadre.scrollWidth > cadre.clientWidth + 1 ||
        cadre.scrollHeight > cadre.clientHeight + 1
      ) {
        cadre.tabIndex = 0;
        cadre.setAttribute("role", "region");
        cadre.setAttribute("aria-label", nomDuTableau(tableau));
      } else
        for (const attribut of ["tabindex", "role", "aria-label"])
          cadre.removeAttribute(attribut);
    };
    mesurer();
    // Le navigateur donne le focus juste après `mousedown` : l'arrêt s'efface le temps de ce clic.
    const auClic = () => {
      // Atteint au clavier, le cadre a déjà le focus : le clic le lui reprend (#1826).
      if (document.activeElement === cadre) cadre.blur();
      cadre.removeAttribute("tabindex");
      setTimeout(mesurer);
    };
    cadre.addEventListener("mousedown", auClic);
    const observateur =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(mesurer);
    observateur?.observe(cadre);
    observateur?.observe(tableau);
    return () => {
      cadre.removeEventListener("mousedown", auClic);
      observateur?.disconnect();
    };
  }, []);
  return (
    <thead
      {...reste}
      className={cn("bg-muted/80", className)}
      data-streamdown="table-header"
      ref={entete}
    />
  );
}

/**
 * L'en-tête d'un tableau partout ailleurs (une surface dessinée par un collègue IA, le résultat d'un outil) :
 * celui de Streamdown, dont le plein écran se tient au clavier (#1828).
 */
export function EnTeteSimple({
  node: _node,
  className,
  ...reste
}: ComponentProps<"thead"> & ExtraProps) {
  const entete = useRef<HTMLTableSectionElement>(null);
  usePleinEcranAuClavier(entete);
  return (
    <thead
      {...reste}
      className={cn("bg-muted/80", className)}
      data-streamdown="table-header"
      ref={entete}
    />
  );
}
