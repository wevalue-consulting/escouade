// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type AccesAbsent,
  accesAbsent,
  accesAbsentPourPersonne,
} from "@openbot/shared/acces-absent";
import { locale } from "@/lib/i18n";
import { asText, refusalOf } from "@/lib/plugins/tool-result";

type Etape = {
  result?: string | undefined;
  toolCall: { function: { name: string } };
};

/** Seul le connecteur lui-même dit que son accès manque. */
const OUTILS: Readonly<Record<AccesAbsent, string>> = {
  messagerie: "mcp__messagerie__",
  agenda: "mcp__agenda__",
};

/**
 * Escouade (#2216) : ce que lit, sous ces étapes, une personne dont l'accès à la messagerie ou à
 * l'agenda n'est pas posé. L'étape disait « Bloqué », sans raison ni suite. Hors du repli, et une seule
 * fois par accès : elle ne peut rien sans lui.
 */
export function AccesAbsents({ steps }: { steps: readonly Etape[] }) {
  const absents = new Set<AccesAbsent>();
  for (const { result, toolCall } of steps) {
    if (result === undefined) continue;
    const acces = accesAbsent(refusalOf(asText(result)));
    if (acces && toolCall.function.name.startsWith(OUTILS[acces]))
      absents.add(acces);
  }
  return [...absents].map((acces) => (
    <p className="py-1 text-sm" key={acces}>
      {accesAbsentPourPersonne(acces, locale() === "fr" ? "fr" : "en")}
    </p>
  ));
}
