// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2001) : les prochains passages d'un horaire que `describeCron` ne sait pas dire en mots.
 *
 * Calculés par `cron-parser`, comme `nextOccurrence` (`server/src/routines/schedule.ts`) : la carte
 * annonce les heures où le serveur lancera la tâche, pas celles d'un second calcul.
 */
import { CronExpressionParser } from "cron-parser";

/**
 * Les `count` prochains passages, en mots, à l'heure de `timezone`. Sans fuseau donné, celui de
 * l'appareil : c'est celui que le serveur retient pour une personne dont il connaît le fuseau.
 * Une expression illisible, ou qui ne passe jamais, n'en a aucun ; le serveur la refuse.
 */
export function nextRuns(
  cron: string,
  timezone: string | undefined,
  language: "en" | "fr",
  count = 3,
): string[] {
  if (cron.trim().split(/\s+/).length !== 5) return [];
  try {
    const timeZone =
      timezone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const format = new Intl.DateTimeFormat(
      language === "fr" ? "fr-FR" : "en-US",
      {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone,
      },
    );
    return CronExpressionParser.parse(cron, { tz: timeZone })
      .take(count)
      .map((run) => format.format(run.toDate()));
  } catch {
    return [];
  }
}
