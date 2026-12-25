// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

const NUL = "\u0000";
/** Chaque échappement JSON, pris entier : dans `\\u0000`, une barre puis six lettres, rien à changer. */
const ECHAPPEMENTS = /\\(?:u(?:0000|d[89a-f][0-9a-f]{2})|.)/g;

/** Si la valeur, telle que `JSON.stringify` la lit, porte un caractère refusé, clés comprises. */
function porteUnRefuse(value: unknown): boolean {
  if (typeof value === "string")
    return value.includes(NUL) || !value.isWellFormed();
  if (typeof value !== "object" || value === null) return false;
  const { toJSON } = value as { toJSON?: unknown };
  if (typeof toJSON !== "function") return contenuPorteUnRefuse(value);
  // Comme `JSON.stringify` : ce que `toJSON` rend se lit tel quel, sans le rappeler dessus.
  const rendu: unknown = toJSON.call(value);
  return typeof rendu === "object" && rendu !== null
    ? contenuPorteUnRefuse(rendu)
    : porteUnRefuse(rendu);
}

function contenuPorteUnRefuse(value: object): boolean {
  if (Array.isArray(value)) return value.some(porteUnRefuse);
  for (const key in value)
    if (
      porteUnRefuse(key) ||
      porteUnRefuse((value as Record<string, unknown>)[key])
    )
      return true;
  return false;
}

/**
 * Escouade (#1928) : une valeur telle que Postgres l'accepte. Il refuse U+0000 partout, et une moitié
 * de paire UTF-16 dans un `jsonb` : la requête échoue entière. Les deux deviennent U+FFFD, clés
 * comprises, comme dans `cleanText` ; rien d'autre ne change.
 *
 * Rend la valeur reçue, la même, quand elle n'a aucun de ces caractères : le cas de presque toutes,
 * qui ne coûte qu'une lecture. Sinon, sa copie JSON, ce que le pilote aurait envoyé. Pour une colonne
 * `jsonb` ou un texte, pas pour une ligne entière : ses dates deviendraient des chaînes.
 */
export function pourPostgres<T>(value: T): T {
  if (!porteUnRefuse(value)) return value;
  if (typeof value === "string")
    return value.replaceAll(NUL, "\ufffd").toWellFormed() as T;
  // `JSON.stringify` écrit U+0000 `\u0000`, et n'échappe une moitié de paire que si elle est seule.
  const json = JSON.stringify(value).replace(ECHAPPEMENTS, (echappement) =>
    echappement.length === 6 ? "\\ufffd" : echappement,
  );
  return JSON.parse(json) as T;
}
