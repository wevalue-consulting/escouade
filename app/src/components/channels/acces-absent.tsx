// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { AccesAbsent } from "@openbot/shared/acces-absent";
import { t } from "@/lib/i18n";

/**
 * Escouade (#2216) : ce que lit une personne dont l'accès à la messagerie ou à l'agenda n'est pas posé.
 * L'étape disait « Bloqué », sans raison ni suite. Elle n'a rien à faire dans l'application : la phrase
 * dit à qui le demander, et que rien n'est parti.
 */
export function AccesAbsentNote({ acces }: { acces: AccesAbsent }) {
  return (
    <p className="py-1 text-sm">
      {acces === "messagerie"
        ? t(
            "Votre accès à la messagerie n'est pas ouvert dans Escouade. Demandez-le à l'administrateur. Rien n'a été lu ni envoyé.",
            "You don't have access to email in Escouade. Ask an admin for it. Nothing was read or sent.",
          )
        : t(
            "Votre accès à l'agenda n'est pas ouvert dans Escouade. Demandez-le à l'administrateur. Rien n'a été lu ni inscrit.",
            "You don't have access to the calendar in Escouade. Ask an admin for it. Nothing was read or added.",
          )}
    </p>
  );
}
