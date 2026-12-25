// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useMemo } from "react";
import { intlLocale, t } from "@/lib/i18n";
import { type TotalFaux, totauxFaux } from "@/lib/total-du-tableau";

/** La somme refaite, écrite comme la personne la lit, avec l'unité de la colonne. */
function sommeLisible({ somme, unite, decimales }: TotalFaux): string {
  const nombre = new Intl.NumberFormat(intlLocale(), {
    minimumFractionDigits: decimales,
    maximumFractionDigits: 2,
  }).format(somme);
  return unite ? `${nombre}\u00a0${unite}` : nombre;
}

/**
 * Escouade (#2220) : sous une réponse terminée, le total écrit que l'addition des lignes ne confirme
 * pas (`totauxFaux`). Écrite par l'application, hors de la réponse, comme la note des destinataires
 * d'un compte rendu (#1833) : ni « Copier » ni une sélection à la souris ne l'emportent, et un lecteur
 * d'écran la lit avec la réponse, dans le journal du fil.
 */
export function NoteTotal({ text }: { text: string }) {
  const faux = useMemo(() => totauxFaux(text), [text]);
  if (faux.length === 0) return null;
  return (
    <div className="select-none pt-2 text-sm text-foreground">
      {faux.map((total, rang) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: la liste se recalcule d'un bloc avec le texte.
        <p key={rang}>
          {t(
            `Total à vérifier : la réponse écrit ${total.ecrit}, mais les lignes de la colonne « ${total.colonne} » font ${sommeLisible(total)}.`,
            `Check this total: the answer says ${total.ecrit}, but the rows of the “${total.colonne}” column add up to ${sommeLisible(total)}.`,
          )}
        </p>
      ))}
    </div>
  );
}
