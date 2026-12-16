// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { CreneauxVue } from "@/lib/plugins/agenda-creneaux";
import { ElementDetaille } from "./lecture-agenda";

/**
 * #1665 : une recherche de créneaux libres, dite à la personne, comme une lecture d'agenda
 * (`LectureAgenda`, #1614). La phrase et les créneaux sont écrits par le fil ; les identifiants
 * d'agenda et les adresses, écrits par un tiers, sont des nœuds de texte sous leur libellé
 * (`ElementDetaille`), jamais du Markdown.
 */
export function CreneauxLibres({ vue }: { vue: CreneauxVue }) {
  return (
    <div className="space-y-2 [overflow-wrap:anywhere]">
      <p>{vue.entete}</p>
      {vue.creneaux.length ? (
        <ul className="list-disc pl-4">
          {vue.creneaux.map((creneau, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: liste figée ; deux créneaux à la seconde près se disent pareil
            <li key={i}>{creneau}</li>
          ))}
        </ul>
      ) : null}
      {vue.elements.length ? (
        // biome-ignore lint/a11y/noRedundantRoles: sans puces, Safari retire le rôle de liste ; il le garde ainsi pour un lecteur d'écran
        <ul className="space-y-2" role="list">
          {vue.elements.map((element) => (
            <ElementDetaille element={element} key={element.tete} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
