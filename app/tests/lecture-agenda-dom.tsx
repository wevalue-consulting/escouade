// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { ServerToolLine } from "../src/components/channels/chat-transcript";

/**
 * #1614 : une lecture d'agenda telle que le DOM du fil la montre. Chaque événement : sa tête (les
 * étiquettes écrites par le fil, puis le moment), et ses détails, libellé par libellé (`dt`), la
 * valeur (`dd`) en texte, ou en liste pour les invités. Les liens sont relevés à part.
 */
export type EvenementVu = {
  tete: string;
  etiquettes: string[];
  details: Record<string, string | string[]>;
  liens: Record<string, string>;
  /** Tous les liens `mailto:` de l'événement, dans l'ordre. */
  mailtos: string[];
  /** Le texte de chacun de ces liens. */
  textesMailto: string[];
};

export type LectureVue = {
  texte: string;
  evenements: EvenementVu[];
  /** Les éléments du DOM qu'une valeur ne doit jamais créer. */
  blocs: number;
};

export function lectureDe(name: string, reponse: string): LectureVue {
  const vue = render(
    <QueryClientProvider client={new QueryClient()}>
      <ServerToolLine args="{}" name={name} result={reponse} />
    </QueryClientProvider>,
  );
  const racine = vue.container;
  const evenements = Array.from(racine.querySelectorAll("li"))
    .filter((li) => li.querySelector(":scope > p") !== null)
    .map((li) => {
      const tete = li.querySelector(":scope > p");
      const details: Record<string, string | string[]> = {};
      const liens: Record<string, string> = {};
      for (const dt of Array.from(li.querySelectorAll(":scope > dl > dt"))) {
        const dd = dt.nextElementSibling;
        const libelle = (dt.textContent ?? "").trim();
        const liste = dd?.querySelector(":scope > ul");
        details[libelle] = liste
          ? Array.from(liste.querySelectorAll(":scope > li")).map(
              (x) => x.textContent ?? "",
            )
          : (dd?.textContent ?? "");
        const a = dd?.querySelector("a");
        if (a) liens[libelle] = a.getAttribute("href") ?? "";
      }
      return {
        tete: (tete?.textContent ?? "").trim(),
        etiquettes: Array.from(tete?.querySelectorAll("strong") ?? []).map(
          (s) => s.textContent ?? "",
        ),
        details,
        liens,
        mailtos: Array.from(li.querySelectorAll('a[href^="mailto:"]')).map(
          (a) => a.getAttribute("href") ?? "",
        ),
        textesMailto: Array.from(li.querySelectorAll('a[href^="mailto:"]')).map(
          (a) => a.textContent ?? "",
        ),
      };
    });
  const resultat = {
    texte: racine.textContent ?? "",
    evenements,
    blocs: racine.querySelectorAll(
      "h1, h2, h3, h4, h5, h6, blockquote, hr, table, pre, code, img, em, del, ol",
    ).length,
  };
  vue.unmount();
  return resultat;
}

/** L'événement dont l'objet est celui-ci. */
export const parObjet = (lecture: LectureVue, objet: string) =>
  lecture.evenements.find((e) => e.details.Objet === objet);
