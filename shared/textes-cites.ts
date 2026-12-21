// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1787, spec 25 §3) : les versions de Légifrance qu'une réponse cite, pour une conversation
 * de groupe. L'écran d'un groupe ne reçoit que des réponses, jamais les résultats d'outil : ils sont
 * dans le fil que chaque collègue IA a sur le serveur. Le serveur joint donc à chaque réponse les
 * versions que ce fil a lues ou vérifiées, et l'écran pose les mentions comme ailleurs.
 *
 * SEULEMENT CELLES QUE LA RÉPONSE CITE. Tout le groupe reçoit cette liste, alors que le fil est celui
 * d'une personne : ce que son collègue IA a lu sans l'écrire dans sa réponse reste là-bas. Ce tri est
 * large, sur la fin de l'adresse : la mention, elle, compare l'adresse exacte.
 *
 * UNE VERSION LUE PUIS VÉRIFIÉE Y EST DEUX FOIS (#1796), sa dernière lecture et sa dernière vérification :
 * l'écran les réunit avec celles des autres réponses. Réunies ici, la réserve de la vérification passerait
 * pour celle de la lecture : la lecture d'un autre collègue IA l'effacerait, et la vérification d'un autre
 * ne la lèverait pas.
 */
import { appelsDuFil } from "./sources-lues";
import {
  ligneDesTextesLus,
  OUTILS_LEGIFRANCE,
  OUTILS_LEGIFRANCE_PREFIXE,
  type TexteLu,
  textesLusDuFil,
} from "./textes-lus";

export function textesCites(
  messages: Parameters<typeof appelsDuFil>[0],
  reponse: string,
): TexteLu[] {
  const appels = appelsDuFil(messages);
  return [OUTILS_LEGIFRANCE.lireArticle, OUTILS_LEGIFRANCE.verifier]
    .flatMap((outil) => [
      ...textesLusDuFil(
        appels.filter(
          ({ nom }) => nom === `${OUTILS_LEGIFRANCE_PREFIXE}${outil}`,
        ),
      ).values(),
    ])
    .filter(({ lien }) =>
      reponse.includes(lien.slice(lien.lastIndexOf("/") + 1)),
    );
}

/**
 * Les versions de toutes les réponses d'un groupe, lien par lien. Relues par `textesLusDuFil`, comme les
 * résultats d'un seul fil : une version lue le reste, un nota déjà vu aussi, et rien d'autre que
 * Légifrance ne passe. Une seule règle pour les trois écrans, tenue dans `textes-lus.ts`.
 */
export function textesDesReponses(
  reponses: Iterable<readonly TexteLu[] | undefined>,
): Map<string, TexteLu> {
  return textesLusDuFil(
    [...reponses].flatMap((textes) =>
      (textes ?? []).map((texte) => ({
        nom: `${OUTILS_LEGIFRANCE_PREFIXE}${
          texte.lecture === "lu"
            ? OUTILS_LEGIFRANCE.lireArticle
            : OUTILS_LEGIFRANCE.verifier
        }`,
        resultat: `${ligneDesTextesLus([texte])}\n</untrusted_data>`,
      })),
    ),
  );
}
