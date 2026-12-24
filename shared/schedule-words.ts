/**
 * A schedule in words, for the Routines page, the model and the approval card.
 *
 * Escouade (#2001) : sortie de `server/src/routines/schedule.ts`, qui la réexporte, pour que la carte de
 * validation dise l'horaire avec les mêmes mots que la page Tâches programmées.
 */

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

function ordinal(day: number): string {
  const remainder100 = day % 100;
  if (remainder100 >= 11 && remainder100 <= 13) {
    return `${day}th`;
  }
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

/** Joins names the way a person would say them: "A", "A and B", "A, B and C". */
function joinWords(words: string[]): string {
  if (words.length === 1) return words[0];
  const last = words[words.length - 1];
  const rest = words.slice(0, -1);
  return `${rest.join(", ")} and ${last}`;
}

/** Escouade : la langue d'une fréquence dite en mots. L'anglais reste celui d'origine. */
export type ScheduleLanguage = "en" | "fr";

const WEEKDAY_NAMES_FR = [
  "dimanche",
  "lundi",
  "mardi",
  "mercredi",
  "jeudi",
  "vendredi",
  "samedi",
];

/** « A », « A et B », « A, B et C ». */
function joinWordsFr(words: string[]): string {
  if (words.length === 1) return words[0];
  return `${words.slice(0, -1).join(", ")} et ${words[words.length - 1]}`;
}

/**
 * Escouade : chaque forme que {@link describeCron} reconnaît, dans chaque langue. Le français suit
 * le sélecteur de la page Tâches programmées (`app/src/lib/routines/form.ts`).
 */
const SCHEDULE_WORDS: Record<
  ScheduleLanguage,
  {
    everyMinutes: (step: number) => string;
    everyDayAt: (times: string[]) => string;
    everyHour: string;
    everyHourAt: (minute: number) => string;
    weekdaysAt: (time: string) => string;
    daysAt: (days: number[], time: string) => string;
    monthDayAt: (day: number, time: string) => string;
  }
> = {
  en: {
    everyMinutes: (step) => `Every ${step} minutes`,
    everyDayAt: (times) => `Every day at ${joinWords(times)}`,
    everyHour: "Every hour",
    everyHourAt: (minute) => `Every hour at ${pad2(minute)} past`,
    weekdaysAt: (time) => `Weekdays at ${time}`,
    daysAt: (days, time) =>
      `${joinWords(days.map((day) => `${WEEKDAY_NAMES[day]}s`))} at ${time}`,
    monthDayAt: (day, time) => `On the ${ordinal(day)} of the month at ${time}`,
  },
  fr: {
    everyMinutes: (step) => `Toutes les ${step} minutes`,
    everyDayAt: (times) => `Tous les jours à ${joinWordsFr(times)}`,
    everyHour: "Toutes les heures",
    everyHourAt: (minute) => `Toutes les heures, à la minute ${pad2(minute)}`,
    weekdaysAt: (time) => `Tous les jours ouvrés à ${time}`,
    daysAt: (days, time) =>
      `Tous les ${joinWordsFr(days.map((day) => `${WEEKDAY_NAMES_FR[day]}s`))} à ${time}`,
    monthDayAt: (day, time) =>
      `Le ${day === 1 ? "1er" : day} de chaque mois à ${time}`,
  },
};

/**
 * The days a plain day-of-week field names, or null when it is not one.
 *
 * SUNDAY IS 0 AND IT IS ALSO 7. Both are ordinary crontab, `cron-parser` fires on Sunday for either,
 * and `nextOccurrence` above accepts both — so a routine written `0 9 * * 7` is scheduled, fires on
 * Sunday, and was then described to its owner and back to the model as `0 9 * * 7`, because only the
 * 0 spelling was recognised here. That is not the raw-expression fallback doing its job on a shape
 * this cannot render; it is one of this function's own shapes arriving under the other of the two
 * names its own scheduler takes.
 *
 * De-duplicated, because 7 and 0 are one day and `0,7` would otherwise render as "Sundays and
 * Sundays", which is worse than the raw expression it replaced. Order is left as written, like the
 * weekday list always has been.
 */
function weekdays(field: string): number[] | null {
  if (!/^[0-7](,[0-7])*$/.test(field)) return null;
  return [
    ...new Set(field.split(",").map((digit) => Number.parseInt(digit, 10) % 7)),
  ];
}

function parsePlainInt(field: string, min: number, max: number): number | null {
  if (!/^\d{1,2}$/.test(field)) return null;
  const value = Number.parseInt(field, 10);
  if (value < min || value > max) return null;
  return value;
}

/**
 * "Weekdays at 09:00", "Every day at 18:30", or the raw expression when it is stranger than
 * words.
 *
 * This string gets read by a model mid-conversation and rendered on a page. A formatter that
 * throws on a weird expression would take a page down over a schedule nobody could read anyway,
 * so unrecognized shapes fall back to the raw expression rather than raising anything, and the
 * whole body is wrapped in a belt-and-suspenders try/catch to guarantee it.
 */
export function describeCron(
  cron: string,
  language: ScheduleLanguage = "en",
): string {
  const words = SCHEDULE_WORDS[language];
  try {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== 5) return cron;

    const [
      minuteField,
      hourField,
      dayOfMonthField,
      monthField,
      dayOfWeekField,
    ] = fields;

    const wideOpen =
      dayOfMonthField === "*" && monthField === "*" && dayOfWeekField === "*";

    // "*/20 * * * *": a step under the floor's shape but at or above the floor itself, e.g. */15
    // and up. Only when hour/day/month/weekday are all "*" — a step on any other field is stranger
    // than this narrow rendering is meant to cover.
    if (wideOpen && hourField === "*") {
      const stepMatch = /^\*\/(\d{1,2})$/.exec(minuteField);
      if (stepMatch) {
        const step = Number.parseInt(stepMatch[1] as string, 10);
        // A minute step restarts every hour rather than counting continuously from the first
        // firing, so it only actually recurs every N minutes when N divides the hour evenly
        // (e.g. */20 fires at :00, :20, :40 — a steady 20-minute gap). A step like */40 fires at
        // :00 and :40 and then wraps, a 20-minute gap the second time round, so "Every 40 minutes"
        // would be false. `step > 1` also rules out */1, which is reachable here even though the
        // create-time floor refuses it, and would otherwise render the ungrammatical "Every 1
        // minutes". Anything that fails this falls back to the raw expression.
        if (Number.isInteger(step) && step > 1 && 60 % step === 0) {
          return words.everyMinutes(step);
        }
      }
    }

    const minute = parsePlainInt(minuteField, 0, 59);
    const hour = parsePlainInt(hourField, 0, 23);

    // "0,30 9 * * *": a handful of plain minutes within one hour, every day. Only when the hour is
    // a single plain value and day/month/weekday are all "*" — anything with its own weekday or
    // day-of-month shape stays out of this narrow rendering.
    if (wideOpen && hour !== null && /^\d{1,2}(,\d{1,2})+$/.test(minuteField)) {
      const minutes = minuteField
        .split(",")
        .map((part) => parsePlainInt(part, 0, 59));
      if (minutes.every((value): value is number => value !== null)) {
        // De-duplicated like `weekdays`: cron fires once for `0,0`, so it must not read as
        // "09:00 and 09:00".
        const times = [...new Set(minutes)]
          .sort((a, b) => a - b)
          .map((value) => `${pad2(hour)}:${pad2(value)}`);
        return words.everyDayAt(times);
      }
    }

    // "0 * * * *": once an hour, at one plain minute. The Routines page offers it as Every hour.
    if (wideOpen && hourField === "*" && minute !== null) {
      return minute === 0 ? words.everyHour : words.everyHourAt(minute);
    }

    if (minute === null || hour === null) return cron;

    const time = `${pad2(hour)}:${pad2(minute)}`;

    if (dayOfMonthField === "*" && monthField === "*") {
      if (dayOfWeekField === "*") {
        return words.everyDayAt([time]);
      }
      if (dayOfWeekField === "1-5") {
        return words.weekdaysAt(time);
      }
      const days = weekdays(dayOfWeekField);
      if (days?.length === 1) {
        return words.daysAt(days, time);
      }
      if (days && days.length > 1) {
        return words.daysAt(days, time);
      }
    }

    if (monthField === "*" && dayOfWeekField === "*") {
      const day = parsePlainInt(dayOfMonthField, 1, 31);
      if (day !== null) {
        return words.monthDayAt(day, time);
      }
    }

    return cron;
  } catch {
    return cron;
  }
}
