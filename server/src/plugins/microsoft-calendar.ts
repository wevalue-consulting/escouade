// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { z } from "zod";

// #1044 : une seule tentative pour ces deux issues, à connexion et période égales.
export type EchecAgenda = {
  connexion: string;
  motif: "calendar_access_denied" | "calendar_timeout";
};

export const REPLI_AGENDA =
  "Ne relance pas cette lecture. Ne suppose aucun créneau libre. Propose une trame sans créer de rendez-vous ou pose une seule question utile.";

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
const millis = (value: string) => Date.parse(`${value}Z`);
function ordered({ start, end }: Period) {
  return millis(start.dateTime) < millis(end.dateTime);
}
export function interval({ start, end }: Period): [number, number] {
  // Graph fournit jusqu'à sept décimales. Date.parse en tronque quatre.
  // Une fin à 08:30:00.0000001 occupe encore le début du créneau de 08:30.
  const remainder = /\.\d{3}0*[1-9]/.test(end.dateTime);
  return [millis(start.dateTime), millis(end.dateTime) + (remainder ? 1 : 0)];
}

function inWindow(p: Period, start: number, end: number) {
  const [from, to] = interval(p);
  // Tolérer une borne commune et les événements qui débordent de la fenêtre.
  return from <= end && to >= start;
}

// Graph peut rendre null pour les champs descriptifs d'une invitation.
// Les traiter comme absents sans relâcher la validation de ses horaires.
function metadata<T extends z.ZodType>(schema: T) {
  return schema.nullish().transform((value) => value ?? undefined);
}
const label = metadata(z.string());
const recipient = z.object({
  emailAddress: metadata(z.object({ name: label, address: label })),
});
const event = period
  .extend({
    id: z.string().optional(),
    subject: label,
    location: metadata(z.object({ displayName: label })),
    organizer: metadata(recipient),
    attendees: metadata(z.array(recipient)),
    showAs: z.string().nullish(),
    isCancelled: z.boolean().nullish(),
    webLink: label,
  })
  .refine(ordered);

const count = z.int().nonnegative().optional();
const collection = z.object({ value: z.array(z.unknown()) });
const page = collection
  .extend({
    "@odata.count": count,
    "@odata.nextLink": z.string().trim().min(1).nullish(),
    error: z.null().optional(),
  })
  .refine(
    (p) =>
      p["@odata.count"] === undefined ||
      p["@odata.count"] === p.value.length ||
      !!p["@odata.nextLink"],
  );

export type CalendarEvent = z.infer<typeof event>;

export function calendarPage(response: unknown, start: Date, end: Date) {
  const result = page.safeParse(response);
  if (!result.success) return null;
  const events: CalendarEvent[] = [];
  for (const raw of result.data.value) {
    const parsed = event.safeParse(raw);
    if (
      !parsed.success ||
      !inWindow(parsed.data, start.getTime(), end.getTime())
    )
      return null;
    events.push(parsed.data);
  }
  return { events, more: !!result.data["@odata.nextLink"] };
}

export const VIEW_MINUTES = 30;
const viewStep = VIEW_MINUTES * 60_000;
const schedule = z.object({
  scheduleId: z.string().min(1),
  error: z.object({}).nullish(),
  scheduleItems: z.array(z.unknown()).nullish(),
  "scheduleItems@odata.count": count,
  "scheduleItems@odata.nextLink": z.null().optional(),
  availabilityView: z.string().nullish(),
});
// Une réponse incomplète interdit le calcul, mais une erreur attribuable
// reste utile. Le registre conserve le message d'échec, donc uniquement
// le rang de la personne dans la demande, jamais son adresse ni l'écho Graph.
const reportedError = schedule.pick({ scheduleId: true, error: true });
export function unavailableAttendees(response: unknown, requested: string[]) {
  const result = collection.safeParse(response);
  if (!result.success) return [];
  // Les doublons et les lignes étrangères invalident le calcul, sans
  // effacer une erreur explicite sur une personne effectivement demandée.
  const expected = new Set(requested.map((address) => address.toLowerCase()));
  const failed = new Set<string>();
  for (const raw of result.data.value) {
    const person = reportedError.safeParse(raw);
    if (person.success && person.data.error) {
      const id = person.data.scheduleId.toLowerCase();
      if (expected.has(id)) failed.add(id);
      if (failed.size === expected.size) break;
    }
  }
  return requested.flatMap((address, i) =>
    failed.has(address.toLowerCase()) ? [i + 1] : [],
  );
}

const item = period.extend({ status: z.string().nullish() }).refine(ordered);

// Chaque code non nul doit être expliqué par un événement du même statut
// chez cette personne. Graph regroupe le travail ailleurs et le temps libre
// sous le code 0. Le travail ailleurs reste bloquant pour nos propositions.
// https://learn.microsoft.com/graph/api/resources/scheduleinformation
const viewCodes = { tentative: "1", busy: "2", oof: "3" };
function consistent(
  view: string,
  start: number,
  end: number,
  entries: z.infer<typeof item>[],
) {
  if (
    view.length !== Math.ceil((end - start) / viewStep) ||
    /[^0-3]/.test(view)
  )
    return false;
  for (const [status, code] of Object.entries(viewCodes)) {
    if (!view.includes(code)) continue;
    const ranges = entries
      .filter((entry) => entry.status?.toLowerCase() === status)
      .map(interval)
      .sort(([a], [b]) => a - b);
    let index = 0;
    for (let i = 0; i < view.length; i++) {
      if (view[i] !== code) continue;
      const from = start + i * viewStep;
      let next = ranges[index];
      while (next && next[1] <= from) next = ranges[++index];
      if (!next || next[0] >= Math.min(from + viewStep, end)) return false;
    }
  }
  return true;
}

/** Une erreur explicite sur une personne reste signalée séparément.
 * Une liste tronquée ou mal formée ne permet aucun calcul. On ne reprend
 * jamais une adresse issue de la réponse à la place de l'adresse demandée. */
export function calendarBusy(
  response: unknown,
  requested: string[],
  span: { start: Date; end: Date },
) {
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
  // graphDateTime envoie les bornes à la seconde.
  const start = Math.floor(span.start.getTime() / 1000) * 1000;
  const end = Math.floor(span.end.getTime() / 1000) * 1000;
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
    const expected = person["scheduleItems@odata.count"];
    if (expected !== undefined && expected !== person.scheduleItems.length)
      return null;
    const entries: z.infer<typeof item>[] = [];
    for (const entry of person.scheduleItems) {
      const read = item.safeParse(entry);
      if (!read.success || !inWindow(read.data, start, end)) return null;
      if (read.data.status !== "free") entries.push(read.data);
    }
    const view = person.availabilityView;
    if (
      view === null ||
      (view !== undefined && !consistent(view, start, end, entries))
    )
      return null;
    for (const entry of entries) busy.push(interval(entry));
  }
  return { busy, unknown };
}
