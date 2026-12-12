// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

export const GRIST_ADD = "grist/add_records";
export const GRIST_UPDATE = "grist/update_records";
export const GRIST_ADD_TOOL = "mcp__grist__add_records";
export const GRIST_UPDATE_TOOL = "mcp__grist__update_records";

export const GRIST_WRITE_REASON =
  "L'enregistrement est écrit dans Grist et aussitôt visible de toutes les personnes qui ont accès au document. Chaque écriture vous est soumise.";

// #1095 : le refus personnel et la reprise en main sont des décisions,
// jamais des résultats du connecteur.
export type GristAddOutcome = "blocked" | "confirmed" | "uncertain";
export type GristUpdateOutcome =
  | "conflict"
  | "unmatched"
  | "blocked"
  | "confirmed"
  | "uncertain";

export function validAddedIds(ids: unknown, count: number): ids is number[] {
  return (
    Array.isArray(ids) &&
    count > 0 &&
    ids.length === count &&
    ids.every((id) => Number.isSafeInteger(id) && id > 0) &&
    new Set(ids).size === count
  );
}
