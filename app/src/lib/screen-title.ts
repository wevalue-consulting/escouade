// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AnyRouteMatch } from "@tanstack/react-router";

/**
 * Escouade (#1998) : le titre du document de chaque écran, « Catalogue · Escouade » (RGAA 8.6).
 *
 * Chaque route d'écran le déclare dans `staticData.titre`, à côté de son composant, et
 * `ScreenTitle` (`components/layout/screen-title.tsx`), monté une fois à la racine, l'écrit.
 * `tests/titre-ecran.test.tsx` parcourt le routeur et échoue pour un écran sans titre.
 *
 * CE QUE LE TITRE NE PORTE JAMAIS : le nom ou les premiers mots d'un sujet, un résumé, un texte
 * cherché, le nom ou l'adresse d'une personne, le nom d'un groupe, d'une tâche, d'une compétence ou
 * d'une application. L'issue demandait aussi le sujet ; l'écart est voulu. Le titre part dans
 * l'historique du navigateur, y reste après la déconnexion, et se lit dans la barre des onglets et
 * pendant un partage d'écran, alors que la conversation, elle, n'est plus à l'écran. Un sujet dit
 * souvent de qui parle un dossier. Une conversation porte donc le nom de son collègue IA, et un
 * groupe un mot général. `ecran` ne reçoit rien : ni donnée lue, ni paramètre de l'adresse.
 *
 * POURQUOI `staticData`, ET PAS `head` DU ROUTEUR. `head` se calcule au chargement de la route : le
 * nom d'un collègue IA arrivé après la page, ou changé pendant qu'elle est ouverte, n'y entrerait
 * qu'en relançant la route. Et `HeadContent` ajoute un `<title>` à celui de `index.html`.
 */
export type TitreEcran = {
  /**
   * Le nom de l'écran, celui de la barre ou de son titre. Une fonction, lue à l'affichage, dans la
   * langue du moment.
   */
  ecran: () => string;
  /**
   * L'écran porte sur un collègue IA : où en lire l'identifiant. `agentId` et `channelId` sont des
   * paramètres du chemin ; `agent`, celui de la recherche, sinon le collègue IA par défaut.
   */
  collegue?: "agentId" | "channelId" | "agent";
  /**
   * Une conversation : le nom du collègue IA remplace celui de l'écran, qui ne sert que tant qu'il
   * manque. Sans cela, il le suit : « Mémoire · Démarches · Escouade ».
   */
  conversation?: boolean;
};

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    titre?: TitreEcran;
  }
}

/**
 * Ce qu'une route affichée dit d'elle. `_notFound` est la seule marque que le routeur pose sur une
 * adresse inconnue (1.170). Elle est à lui : renommée, elle casse ce type et le test de la page.
 */
type Affichee = Pick<
  AnyRouteMatch,
  "_notFound" | "params" | "staticData" | "status"
>;

/**
 * La route dont l'écran prend le titre : la plus profonde qui en déclare un. Une route en erreur ou
 * refusée reste dans la liste, et donne le sien plutôt que celui de l'écran d'avant. Quand c'est un
 * cadre qui échoue, le routeur retire l'écran de la liste : il reste le nom du produit.
 */
export function ecranAffiche<M extends Affichee>(
  matches: readonly M[],
): { introuvable: true } | { titre: TitreEcran; match: M } | undefined {
  if (matches.some((m) => m._notFound || m.status === "notFound"))
    return { introuvable: true };
  for (const match of matches.toReversed())
    if (match.staticData.titre) return { titre: match.staticData.titre, match };
  return undefined;
}

/** « Mémoire · Démarches · Escouade » : du plus précis au plus général, sans partie vide. */
export function titreDocument(
  produit: string,
  ...parties: readonly (string | undefined)[]
): string {
  return [...parties.map((partie) => partie?.trim()), produit]
    .filter(Boolean)
    .join(" · ");
}
