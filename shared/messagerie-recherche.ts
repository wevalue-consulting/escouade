// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2041) : la première ligne d'une recherche de courriels. Le connecteur l'écrit pour le
 * modèle, en anglais (`server/src/plugins/messagerie.ts`) ; le fil la relit pour la dire à la personne
 * (`app/src/lib/plugins/phrases-du-serveur.ts`). Écrite une seule fois, ici, pour que les deux bouts ne
 * divergent pas, comme `messagerie-ecriture.ts`.
 */
export const ISSUES_DE_RECHERCHE = ["trouves", "aucun", "partielle"] as const;
export type IssueDeRecherche = (typeof ISSUES_DE_RECHERCHE)[number];

/** Ce qui entoure le nom du dossier. */
const AUTOUR: Record<IssueDeRecherche, readonly [string, string]> = {
  trouves: ["Messages in ", " matching the search, newest first:"],
  aucun: ["No message in ", " matches the search."],
  partielle: [
    "Partial search in ",
    ". Some messages were not checked or shown. Narrow the date range or other filters.",
  ],
};

export function enteteDeRecherche(
  issue: IssueDeRecherche,
  dossier: string,
): string {
  const [avant, apres] = AUTOUR[issue];
  return `${avant}${dossier}${apres}`;
}

/** L'issue et le dossier d'une ligne écrite ci-dessus ; null pour toute autre ligne. */
export function lireEnteteDeRecherche(
  ligne: string,
): { issue: IssueDeRecherche; dossier: string } | null {
  for (const issue of ISSUES_DE_RECHERCHE) {
    const [avant, apres] = AUTOUR[issue];
    if (
      ligne.length > avant.length + apres.length &&
      ligne.startsWith(avant) &&
      ligne.endsWith(apres)
    )
      return { issue, dossier: ligne.slice(avant.length, -apres.length) };
  }
  return null;
}
