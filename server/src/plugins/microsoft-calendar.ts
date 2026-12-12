// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { z } from "zod";

// #1121 : Graph a été interrogé en UTC. Une date sans suffixe est donc UTC,
// sauf si la réponse déclare un autre fuseau. Refuser les dates impossibles
// avant que Date.parse ne les reporte au mois suivant.
const utc = z.object({
  dateTime: z.iso
    .datetime({ local: true })
    .transform((s) => s.replace(/Z$/, "")),
  timeZone: z.literal("UTC").optional(),
});

const period = z.object({ start: utc, end: utc });
type Period = z.infer<typeof period>;
export function interval({ start, end }: Period): [number, number] {
  return [Date.parse(`${start.dateTime}Z`), Date.parse(`${end.dateTime}Z`)];
}
function ordered(p: Period) {
  const [from, to] = interval(p);
  return from < to;
}

const recipient = z.object({
  emailAddress: z
    .object({ name: z.string().optional(), address: z.string().optional() })
    .optional(),
});
const event = period
  .extend({
    id: z.string().optional(),
    subject: z.string().optional(),
    location: z.object({ displayName: z.string().optional() }).optional(),
    organizer: recipient.optional(),
    attendees: z.array(recipient).optional(),
    showAs: z.string().optional(),
    isCancelled: z.boolean().optional(),
    webLink: z.string().optional(),
  })
  .refine(ordered);

const page = z.object({
  value: z.array(z.unknown()),
  "@odata.nextLink": z.string().trim().min(1).nullish(),
  error: z.null().optional(),
});

export type CalendarEvent = z.infer<typeof event>;

export function calendarPage(response: unknown) {
  const result = page.safeParse(response);
  if (!result.success) return null;
  const events: CalendarEvent[] = [];
  for (const raw of result.data.value) {
    const parsed = event.safeParse(raw);
    if (!parsed.success) return null;
    events.push(parsed.data);
  }
  return { events, more: !!result.data["@odata.nextLink"] };
}

const schedule = z.object({
  scheduleId: z.string().min(1),
  error: z.object({}).nullish(),
  scheduleItems: z.array(z.unknown()).optional(),
});
const item = period.extend({ status: z.string().optional() }).refine(ordered);

/** Une erreur explicite sur une personne reste signalée séparément.
 * Une liste tronquée ou mal formée ne permet aucun calcul. On ne reprend
 * jamais une adresse issue de la réponse à la place de l'adresse demandée. */
export function calendarBusy(response: unknown, requested: string[]) {
  const result = page.safeParse(response);
  if (
    !result.success ||
    result.data["@odata.nextLink"] ||
    result.data.value.length !== requested.length
  )
    return null;
  const askedById = new Map(
    requested.map((address) => [address.toLowerCase(), address]),
  );
  if (askedById.size !== requested.length) return null;
  const seen = new Set<string>();
  const busy: [number, number][] = [];
  const unknown: (string | undefined)[] = [];
  for (const raw of result.data.value) {
    const parsed = schedule.safeParse(raw);
    if (!parsed.success) return null;
    const person = parsed.data;
    const id = person.scheduleId.toLowerCase();
    if (seen.has(id)) return null;
    seen.add(id);
    const asked = askedById.get(id);
    if (person.error) {
      unknown.push(asked);
      continue;
    }
    if (!asked || !person.scheduleItems) return null;
    for (const entry of person.scheduleItems) {
      const read = item.safeParse(entry);
      if (!read.success) return null;
      if (read.data.status !== "free") busy.push(interval(read.data));
    }
  }
  return { busy, unknown };
}
