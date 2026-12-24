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

/**
 * #2016 : aucun outil ne déplace ni ne retire une entrée. Repousser une échéance en crée donc une
 * seconde. Sous la raison de la carte, dans l'agenda du service comme dans Outlook.
 */
export const ANCIENNE_ENTREE_RESTE =
  "Si cette entrée en remplace une autre, l'ancienne reste dans votre agenda : retirez-la vous-même.";
export const OLD_ENTRY_STAYS =
  "If this entry replaces another one, the old one stays in your calendar. Remove it yourself.";

/** La même limite, pour le modèle, dans la description de chaque outil qui crée une entrée. */
export const NO_MOVE_NO_CANCEL =
  "It only creates: no tool here can move, change or cancel an entry that already exists. When the person asks to move or change one, first tell them that the old entry will stay in their calendar and that they must remove it themselves, with its title, date and time; then propose the new one. When they ask to cancel one, say you cannot and name the entry for them to remove: never create an entry for that.";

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

/**
 * #1524 : les phrases du résultat d'une écriture d'agenda. Le connecteur les écrit pour le modèle, en
 * anglais (`server/src/plugins/caldav.ts`) ; le fil les relit pour les dire à la personne
 * (`app/src/lib/plugins/agenda-ecriture.ts`). Écrites une seule fois, ici, pour que les deux bouts
 * ne divergent pas. `agenda` est l'identifiant tel que le connecteur l'écrit (échappé pour le
 * Markdown).
 */
export type GenreEcritureAgenda = "reminder" | "invitation";

const QUOI: Record<GenreEcritureAgenda, string> = {
  reminder: "Reminder",
  invitation: "Invitation",
};

/** L'entrée créée, puis relue conforme. */
export function agendaInscrite(
  genre: GenreEcritureAgenda,
  agenda: string,
): string {
  return `${QUOI[genre]} created in calendar ${agenda} and read back.`;
}

/** L'entrée déjà présente : un essai précédent l'a créée, rien n'est écrit de nouveau. */
export function agendaDejaInscrite(
  genre: GenreEcritureAgenda,
  agenda: string,
): string {
  return `${QUOI[genre]} already in calendar ${agenda}: an earlier attempt created it. No new entry was written${genre === "invitation" ? " and no invitation was sent again" : ""}.`;
}

/** La ligne de l'entrée relue : objet, début, fin, invités. */
export function agendaLigneEntree(
  titre: string,
  debut: string,
  fin: string,
  invites: readonly string[],
): string {
  return `- ${titre} · ${debut} → ${fin}${invites.length ? ` · attendees: ${invites.join(", ")}` : " · no attendees"}`;
}

/** La référence de l'entrée : son UID et son adresse dans l'agenda. */
export function agendaReference(uid: string, chemin: string): string {
  return `- Reference: uid ${uid} · ${chemin}`;
}

/** Après une invitation créée : le serveur de l'agenda peut l'envoyer lui-même. */
export const AGENDA_ENVOI_INCONNU =
  "The calendar server may send the invitation to the attendees itself; this connector cannot tell whether it did.";

/** Un agenda que la personne ne peut que lire, d'après ses droits. */
export function agendaLectureSeule(agenda: string): string {
  return `Calendar ${agenda} is read only for the person.`;
}

/** Un agenda dont le serveur a refusé l'écriture. */
export function agendaEcritureRefusee(
  agenda: string,
  statut: number | string,
): string {
  return `The calendar server refused to write in calendar ${agenda} (${statut}): the person may only read it.`;
}

/** Rien n'est écrit : l'entrée à importer soi-même suit, dans un bloc `ics`. */
export function agendaAImporter(pourquoi: string, agenda: string): string {
  return `${pourquoi} Nothing was written in calendar ${agenda}. Tell the person plainly, and offer them this entry to import into their own calendar themselves (save it as a .ics file), exactly as below:`;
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
