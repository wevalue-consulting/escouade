// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { Fragment } from "react";
import { t } from "@/lib/i18n";
import type {
  ElementVue,
  LectureVue,
  ValeurVue,
} from "@/lib/plugins/agenda-evenements";

/**
 * #1614 : une lecture d'agenda, dite à la personne (revues de la PR 1630).
 *
 * Aucune valeur écrite par un tiers ne passe par le Markdown : chacune est un nœud de texte, dans
 * son seul élément, sous son libellé. Un lieu « Salle 3 · **Organisateur** : … · annulé » se lit
 * donc tel quel, sous « Lieu ». Les étiquettes en tête (Annulé, Provisoire…) et les libellés sont
 * écrits par le fil. Un lien n'est fait que d'une adresse vérifiée par la vue (`https:`, ou
 * `mailto:` d'une adresse validée par le connecteur).
 */

function Valeur({ valeur }: { valeur: ValeurVue }) {
  if (!valeur.lien) return valeur.texte;
  const externe = valeur.lien.startsWith("https:");
  return (
    <>
      {valeur.avant}
      <a
        className="text-link underline underline-offset-4 [overflow-wrap:anywhere]"
        href={valeur.lien}
        {...(externe ? { rel: "noopener noreferrer", target: "_blank" } : {})}
      >
        {valeur.texte}
      </a>
      {valeur.apres}
    </>
  );
}

/**
 * Un élément d'une liste : en tête, ses étiquettes et son titre ; dessous, une liste de
 * définitions, un détail par paire, les listes de valeurs (des invités) en sous-liste.
 * #1665 : à réutiliser pour les créneaux libres.
 */
export function ElementDetaille({ element }: { element: ElementVue }) {
  const details = element.details.filter(
    ([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0),
  );
  return (
    <li className="space-y-1">
      <p>
        {element.etiquettes.map((etiquette) => (
          <Fragment key={etiquette}>
            <strong className="font-semibold">{etiquette}</strong>
            {" · "}
          </Fragment>
        ))}
        {element.tete}
      </p>
      {details.length ? (
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 pl-3">
          {details.map(([libelle, valeur]) => (
            <Fragment key={libelle}>
              <dt className="text-muted-foreground">{libelle}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">
                {Array.isArray(valeur) ? (
                  <ul className="list-disc pl-4">
                    {(valeur as readonly ValeurVue[]).map((v, i) => (
                      // Les invités n'ont pas d'identifiant à eux ; leur ordre ne change pas.
                      // biome-ignore lint/suspicious/noArrayIndexKey: liste figée, rendue une fois
                      <li key={i}>
                        <Valeur valeur={v} />
                      </li>
                    ))}
                  </ul>
                ) : valeur ? (
                  <Valeur valeur={valeur as ValeurVue} />
                ) : null}
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

export function LectureAgenda({ vue }: { vue: LectureVue }) {
  return (
    <div className="space-y-2 [overflow-wrap:anywhere]">
      <p>{vue.entete}</p>
      {vue.genre === "evenements" && vue.agendasLus ? (
        <>
          <p>{t("Agendas lus :", "Calendars read:")}</p>
          <ul className="list-disc pl-4">
            {vue.agendasLus.map((a, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: liste figée, rendue une fois
              <li key={i}>{a}</li>
            ))}
          </ul>
        </>
      ) : null}
      {vue.genre === "evenements" && vue.vide ? <p>{vue.vide}</p> : null}
      {vue.elements.length ? (
        /*
         * Sans puces (préflight de Tailwind), Safari retire à une liste sa sémantique : `role="list"`
         * la lui rend (Modern Web Guidance, `accessibility`).
         */
        // biome-ignore lint/a11y/noRedundantRoles: rôle rendu à Safari, voir ci-dessus
        <ul className="space-y-2" role="list">
          {vue.elements.map((element, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: liste figée, rendue une fois
            <ElementDetaille element={element} key={i} />
          ))}
        </ul>
      ) : null}
      {vue.genre === "evenements"
        ? vue.notes.map((note, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: deux notes peuvent être identiques
            <p key={i}>{note}</p>
          ))
        : null}
    </div>
  );
}
