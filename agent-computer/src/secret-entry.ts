// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Locator } from "playwright";
import type { SecretProblem } from "../../shared/computer-control";
import { markElementSecret, SECRET_ATTRIBUTE } from "./secret-masking";

/**
 * Escouade (#1872) : ce que l'ordinateur répond quand la saisie d'un secret échoue. Une phrase fixe par
 * cas, jamais le message du navigateur : la suite se décide sur `problem`, pas sur ces mots.
 */
export const SECRET_NOT_ENTERED: Record<SecretProblem, string> = {
  "field-gone": "Nothing was entered: the field is no longer on the page.",
  "field-refused":
    "Nothing was entered: the field is on the page but did not take the value.",
  unknown: "The browser did not confirm that the value was entered.",
};

/** Combien de temps on demande au navigateur si le champ est encore là, une fois la saisie échouée. */
const RECHERCHE_MS = 2_000;

/** Le champ est-il encore sur la page ? Un navigateur fermé ou une page figée ne le disent pas. */
async function ceQuiAEchoue(
  field: Pick<Locator, "count">,
): Promise<SecretProblem> {
  const restants = await Promise.race([
    field.count().catch(() => undefined),
    Bun.sleep(RECHERCHE_MS).then(() => undefined),
  ]);
  if (restants === undefined) return "unknown";
  return restants === 0 ? "field-gone" : "field-refused";
}

/**
 * Tape le secret d'une personne dans le champ que le collègue IA a désigné. Rend ce qui a échoué, ou
 * rien si le champ l'a reçu. Aucune erreur du navigateur n'en sort.
 *
 * Le champ est marqué avant la saisie : l'instantané, les captures et l'écran en direct ne le montrent
 * jamais, même quand la saisie s'arrête en route. Et marqué encore après, car une page peut le refaire
 * en le recevant.
 */
export async function enterSecret(
  field: Pick<Locator, "click" | "evaluate" | "fill" | "count">,
  text: string,
  timeout: number,
): Promise<SecretProblem | undefined> {
  const marquer = () =>
    field.evaluate(markElementSecret, SECRET_ATTRIBUTE, { timeout });
  try {
    await field.click({ timeout });
    await marquer();
    await field.fill(text, { timeout });
  } catch {
    return ceQuiAEchoue(field);
  }
  await marquer().catch(() => undefined);
}
