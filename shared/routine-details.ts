// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2001) : ce que la carte de validation montre d'une tâche programmée à créer, à modifier ou
 * à supprimer.
 *
 * Elle montrait les arguments de l'outil : « Cron 0 9 * * 1 », « Timezone ». La personne validait un
 * horaire qu'elle ne pouvait pas lire. L'horaire se dit maintenant avec les mots de la page Tâches
 * programmées (`describeCron`). Une expression que ces mots ne savent pas dire reste entière, sous un
 * intitulé qui le dit, et la carte montre ses trois prochains passages.
 *
 * RIEN N'EST TU. Un argument que ces tables ne connaissent pas, ou d'un type inattendu, garde la ligne
 * qu'il avait : la personne ne valide pas ce qu'on ne lui a pas montré. Un fuseau absent est dit, parce
 * que l'heure en dépend.
 */
import { nextRuns } from "./next-runs";
import { describeCron } from "./schedule-words";

type Langue = "en" | "fr";

const CREER = "routines/create_routine";
const MODIFIER = "routines/update_routine";
const SUPPRIMER = "routines/delete_routine";

/** Les intitulés, dans l'ordre où la carte les montre. Ceux de la page Tâches programmées. */
const INTITULES: Record<Langue, ReadonlyMap<string, string>> = {
  fr: new Map([
    ["id", "Tâche programmée (identifiant)"],
    ["title", "Nom"],
    ["instruction", "Ce qu'il faut faire"],
    ["cron", "Quand"],
    ["prochains", "Prochains passages"],
    ["timezone", "Fuseau horaire"],
    ["enabled", "Activée"],
    ["goalId", "Objectif (identifiant)"],
    ["channelId", "Publie dans (identifiant)"],
  ]),
  en: new Map([
    ["id", "Routine (id)"],
    ["title", "Name"],
    ["instruction", "What to do"],
    ["cron", "When"],
    ["prochains", "Next runs"],
    ["timezone", "Time zone"],
    ["enabled", "On"],
    ["goalId", "Goal (id)"],
    ["channelId", "Posts in (id)"],
  ]),
};

const present = (value: unknown) => value !== undefined && value !== null;

/**
 * Les arguments d'une tâche programmée, prêts pour la carte : l'intitulé de chacun, et l'horaire en
 * mots. `null` pour tout autre outil. Les valeurs qui ne sont pas du texte sont rendues telles quelles :
 * `approvalDetails` les écrit comme celles de n'importe quel outil.
 */
export function routineEntries(
  toolRef: string | undefined,
  args: Record<string, unknown>,
  language: Langue,
): {
  labels: ReadonlyMap<string, string>;
  entries: [string, unknown][];
} | null {
  if (toolRef !== CREER && toolRef !== MODIFIER && toolRef !== SUPPRIMER)
    return null;
  const fr = language === "fr";
  const labels = new Map(INTITULES[language]);
  const fields = new Map(Object.entries(args));
  const cron = fields.get("cron");
  if (typeof cron === "string") {
    const words = describeCron(cron, language);
    fields.set("cron", words);
    if (words === cron) {
      labels.set(
        "cron",
        fr
          ? "Quand (expression cron, non traduite en mots)"
          : "When (cron expression, not put into words)",
      );
      const timezone = fields.get("timezone");
      const runs = nextRuns(
        cron,
        typeof timezone === "string" ? timezone : undefined,
        language,
      );
      // Un argument inventé sous ce nom garde sa propre ligne : la carte n'en remplace aucun.
      if (runs.length > 0 && !fields.has("prochains"))
        fields.set("prochains", runs.join(fr ? " ; " : "; "));
    }
  }
  if (present(cron) && !present(fields.get("timezone")))
    fields.set(
      "timezone",
      toolRef === MODIFIER
        ? fr
          ? "Inchangé"
          : "Unchanged"
        : fr
          ? "Le vôtre s'il est connu, sinon UTC"
          : "Yours when known, otherwise UTC",
    );
  // Les champs connus dans l'ordre de la carte, puis tout autre champ de l'appel.
  const keys = new Set([...labels.keys(), ...fields.keys()]);
  return {
    labels,
    entries: [...keys].flatMap((key): [string, unknown][] =>
      fields.has(key) ? [[key, fields.get(key)]] : [],
    ),
  };
}
