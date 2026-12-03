import { z } from "zod";
import { locale, t } from "@/lib/i18n";

/**
 * How often a routine made on the Routines page runs.
 *
 * The common schedules other assistants offer in their own Scheduled screens: every day, every
 * weekday, one day a week, one day a month, every hour. Anything stranger ("every other Tuesday")
 * is a conversation with the Bot, which writes any five-field schedule through the same store.
 */
export const REPEATS = [
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "hourly",
] as const;

export type Repeat = (typeof REPEATS)[number];

/** What each choice reads as in the picker. */
export const REPEAT_LABEL: Record<Repeat, string> = {
  daily: t("Tous les jours", "Every day"),
  weekdays: t("Tous les jours ouvrés", "Every weekday"),
  weekly: t("Toutes les semaines", "Every week"),
  monthly: t("Tous les mois", "Every month"),
  hourly: t("Toutes les heures", "Every hour"),
};

/** Sunday first, as cron counts them: the index is the day-of-week field. */
export const WEEKDAY_LABEL: readonly string[] = [
  t("Dimanche", "Sunday"),
  t("Lundi", "Monday"),
  t("Mardi", "Tuesday"),
  t("Mercredi", "Wednesday"),
  t("Jeudi", "Thursday"),
  t("Vendredi", "Friday"),
  t("Samedi", "Saturday"),
];

/**
 * The days of the month offered. Up to the 28th, so the routine runs in every month: a cron pinned
 * to the 31st skips the seven months that have no 31st, and says nothing about it.
 */
export const MONTH_DAYS = Array.from({ length: 28 }, (_, index) =>
  String(index + 1),
);

/** "A new conversation", in the Posts in picker. Not a channel id, so it cannot collide with one. */
export const NEW_CONVERSATION = "new";

export const routineFormSchema = z.object({
  agentId: z.string().min(1, t("Choisissez un collègue IA.", "Choose a Bot.")),
  instruction: z
    .string()
    .trim()
    .min(
      1,
      t(
        "Dites ce que le collègue IA doit faire.",
        "Say what the Bot should do.",
      ),
    ),
  title: z
    .string()
    .trim()
    .max(
      100,
      t(
        "Le nom doit faire moins de 100 caractères.",
        "Keep the name under 100 characters.",
      ),
    ),
  repeat: z.enum(REPEATS),
  /** `HH:MM`, 24-hour, as `<input type="time">` writes it. */
  time: z
    .string()
    .regex(
      /^([01]\d|2[0-3]):[0-5]\d$/,
      t("Choisissez une heure.", "Choose a time."),
    ),
  weekday: z.string().regex(/^[0-6]$/),
  monthDay: z.string().regex(/^([1-9]|1\d|2[0-8])$/),
  /** A channel id, or {@link NEW_CONVERSATION}. */
  channelId: z
    .string()
    .min(1, t("Choisissez où elle publie.", "Choose where it posts.")),
});

export type RoutineFormValues = z.infer<typeof routineFormSchema>;

type Schedule = Pick<
  RoutineFormValues,
  "repeat" | "time" | "weekday" | "monthDay"
>;

function hourAndMinute(time: string): [number, number] {
  const [hour, minute] = time.split(":").map((part) => Number(part));
  return [hour ?? 9, minute ?? 0];
}

/**
 * The five cron fields for a schedule picked on the page.
 *
 * Built from the picker's own choices and never parsed back: the list reads the schedule in words
 * from the server, which describes every routine the same way whoever made it.
 */
export function cronFrom(schedule: Schedule): string {
  const [hour, minute] = hourAndMinute(schedule.time);
  switch (schedule.repeat) {
    case "hourly":
      return "0 * * * *";
    case "weekdays":
      return `${minute} ${hour} * * 1-5`;
    case "weekly":
      return `${minute} ${hour} * * ${schedule.weekday}`;
    case "monthly":
      return `${minute} ${hour} ${schedule.monthDay} * *`;
    default:
      return `${minute} ${hour} * * *`;
  }
}

/** "9:00 AM", on the person's own clock. */
export function clockTime(time: string): string {
  const [hour, minute] = hourAndMinute(time);
  if (locale() === "fr") return `${hour} h ${String(minute).padStart(2, "0")}`;
  const period = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${period}`;
}

function ordinal(day: number): string {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  const suffix = teen
    ? "th"
    : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ??
      "th");
  return `${day}${suffix}`;
}

/**
 * The picked schedule as a sentence, shown under the picker so the person reads back what they
 * chose: "Every weekday at 9:00 AM".
 */
export function scheduleSentence(schedule: Schedule): string {
  const at = clockTime(schedule.time);
  switch (schedule.repeat) {
    case "hourly":
      return t("Toutes les heures, à l'heure pile", "Every hour, on the hour");
    case "weekdays":
      return t(`Tous les jours ouvrés à ${at}`, `Every weekday at ${at}`);
    case "weekly": {
      const day =
        WEEKDAY_LABEL[Number(schedule.weekday)] ?? t("Lundi", "Monday");
      return t(
        `Tous les ${day.toLowerCase()}s à ${at}`,
        `Every ${day} at ${at}`,
      );
    }
    case "monthly": {
      const day = Number(schedule.monthDay);
      return t(
        `Le ${day === 1 ? "1er" : day} de chaque mois à ${at}`,
        `On the ${ordinal(day)} of every month at ${at}`,
      );
    }
    default:
      return t(`Tous les jours à ${at}`, `Every day at ${at}`);
  }
}

/** The person's own time zone, as their browser says it. UTC when it says nothing. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
