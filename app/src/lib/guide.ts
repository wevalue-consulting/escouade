// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { GuidePage, GuideRef } from "@openbot/shared/guide";
import { t } from "@/lib/i18n";

/**
 * Escouade (#185, spec 10 §4) : la phrase qui renvoie à une page et à une section de la
 * documentation, sans lien. Les pages sont celles de `shared/guide.ts` ; le guide de
 * l'administrateur, section « Où trouver l'aide », dit où les lire.
 *
 * Le titre d'une section est cité tel que la page l'écrit, en français, dans les deux langues :
 * c'est ce que la personne cherche dans la page.
 */
function pageName(page: GuidePage): string {
  switch (page) {
    case "administrateurs":
      return t("le guide de l'administrateur", "the admin guide");
    case "configuration":
      return t(
        "la page Configuration de la documentation",
        "the Configuration page of the documentation",
      );
    case "routines":
      return t(
        "la page Routines de la documentation",
        "the Routines page of the documentation",
      );
  }
}

/** « Voir le guide de l'administrateur, section « Brancher Albert ». » */
export function guideSentence(guide: GuideRef): string {
  const page = pageName(guide.page);
  return guide.section
    ? t(
        `Voir ${page}, section « ${guide.section} ».`,
        `See ${page}, section “${guide.section}”.`,
      )
    : t(`Voir ${page}.`, `See ${page}.`);
}
