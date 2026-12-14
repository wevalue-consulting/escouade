// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { eventTime } from "./microsoft-event";

/**
 * #1051 : les deux écritures de l'agenda CalDAV, et leur carte en français.
 *
 * Deux outils et non un : le rappel personnel n'a pas d'invités, l'invitation en a toujours. La
 * phrase de la carte (`alwaysAskReasons` de l'entrée `agenda`) est donc celle de l'outil, sans
 * lecture des arguments : l'absence d'invités ne laisse jamais croire qu'un courriel part, et
 * l'avertissement d'envoi reste sur chaque invitation (#1087).
 */
export const AGENDA_REMINDER = "agenda/create_reminder";
export const AGENDA_INVITATION = "agenda/create_invitation";

export function isAgendaEvent(toolRef: string | undefined): boolean {
  return toolRef === AGENDA_REMINDER || toolRef === AGENDA_INVITATION;
}

/**
 * L'ordre de #1087 : l'agenda, l'objet, les invités, le début puis la fin, le lieu, le texte. Puis
 * les agendas en disponibilités seules où le chevauchement a aussi été cherché (#1330), et l'accord
 * pour un chevauchement.
 */
const fields = new Map([
  ["calendar", "Agenda"],
  ["title", "Objet"],
  ["attendees", "Invités"],
  ["start", "Début"],
  ["end", "Fin"],
  ["location", "Lieu"],
  ["description", "Description"],
  ["checkCalendars", "Disponibilités aussi consultées"],
  ["overlapAccepted", "Chevauchement accepté"],
]);

function fieldText(key: string, value: unknown): string {
  if (typeof value === "string")
    return key === "start" || key === "end" ? eventTime(value) : value;
  if (typeof value === "boolean") return value ? "Oui" : "Non";
  if (
    (key === "attendees" || key === "checkCalendars") &&
    Array.isArray(value) &&
    value.every((guest) => typeof guest === "string" && guest.trim())
  )
    return value.join("\n");
  return JSON.stringify(value, null, 2);
}

/** Les lignes de la carte. Une valeur inconnue reste montrée, sous son nom. */
export function agendaEventDetailsFr(
  args: unknown,
): { label: string; value: string }[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const values = new Map(Object.entries(args));
  const keys = new Set([...fields.keys(), ...values.keys()]);
  return Array.from(keys).flatMap((key) => {
    const value = values.get(key);
    if (value === undefined) return [];
    return [
      {
        label: fields.get(key) ?? `Autre champ « ${key} »`,
        value: fieldText(key, value),
      },
    ];
  });
}
