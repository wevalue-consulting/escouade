// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/** #1087 : uniquement l'outil Outlook dont Escouade définit les arguments. */
export const MICROSOFT_EVENT = "microsoft-365/create_event";

/** Le texte historique de la porte, parfois suivi d'un avertissement sur un site externe. */
export const INVITATION_REASON =
  "Une invitation part chez les invités dès que l'événement est créé : elle vous est soumise à chaque fois.";

export const NO_INVITATION_REASON =
  "Chaque création d'événement demande votre accord. Outlook n'enverra aucune invitation.";

/** Comme addresses() dans microsoft-graph.ts. Une valeur illisible ne vaut pas une liste vide. */
function withoutGuests(args: unknown): boolean {
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  const guests = Object.hasOwn(args, "attendees")
    ? (args as Record<string, unknown>).attendees
    : undefined;
  return (
    guests === undefined ||
    guests === null ||
    (Array.isArray(guests) && guests.length === 0)
  );
}

/** Affichage seul. Une raison de la porte peut comporter un avertissement supplémentaire. */
export function eventReason(reason: string, args: unknown): string {
  if (!reason?.startsWith(INVITATION_REASON) || !withoutGuests(args))
    return reason;
  return reason.replace(INVITATION_REASON, NO_INVITATION_REASON);
}

const fields = new Map([
  ["subject", "Objet"],
  ["attendees", "Invités"],
  ["start", "Début"],
  ["end", "Fin"],
  ["location", "Lieu"],
  ["teams", "Lien Teams"],
  ["body", "Description"],
  ["duplicateAccepted", "Second événement accepté"],
]);

/**
 * Lire la date civile et le décalage écrits, sans les convertir dans le fuseau du navigateur.
 * UTC ne sert qu'à vérifier et nommer le jour. Un jour impossible, une heure sans fuseau ou
 * un décalage inconnu (-00:00) restent tels quels.
 */
export function eventTime(value: string): string {
  const match =
    /^(\d{4}-\d{2}-\d{2})[Tt]((?:[01]\d|2[0-3]):[0-5]\d)(:[0-5]\d(?:\.\d+)?)?([Zz]|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.exec(
      value,
    );
  if (!match) return value;
  const [, date, time, seconds, zone] = match;
  const day = new Date(`${date}T00:00:00Z`);
  if (
    !Number.isFinite(day.getTime()) ||
    day.toISOString().slice(0, 10) !== date ||
    date.startsWith("0000") ||
    /^-00:?00$/.test(zone)
  )
    return value;
  const offset =
    zone.length === 1 ? "" : zone.replace(/(\d\d)(\d\d)$/, "$1:$2");
  const clock = time + (seconds && seconds !== ":00" ? seconds : "");
  return `${day.toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "UTC" })} à ${clock} (UTC${offset})`;
}

function fieldText(key: string, value: unknown): string {
  if (typeof value === "string")
    return key === "start" || key === "end" ? eventTime(value) : value;
  if (
    (key === "teams" || key === "duplicateAccepted") &&
    typeof value === "boolean"
  )
    return value ? "Oui" : "Non";
  if (
    key === "attendees" &&
    Array.isArray(value) &&
    value.every((guest) => typeof guest === "string" && guest.trim())
  )
    return value.join("\n");
  return JSON.stringify(value, null, 2);
}

/** La carte et l'étape relue partagent les mêmes intitulés. Ne réordonner qu'une copie. */
export function eventDetailsFr(
  args: unknown,
): { label: string; value: string }[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const values = new Map(Object.entries(args));
  if (!values.size) return [];
  if (withoutGuests(args)) values.set("attendees", "Aucun");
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

// #1270. Conserver le minimum pour rouvrir le créneau. Aucun lien libre
// du fournisseur, du modèle ou du fil n'est repris comme destination.
export type EventReceipt = {
  id: string;
  host?: "outlook.office365.com" | "outlook.live.com";
};

export function eventId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 2048 &&
    /^[a-zA-Z0-9_+/-]+={0,2}$/.test(value)
  );
}

/** Les deux formes publiées par Microsoft Graph pour event.webLink.
 * https://learn.microsoft.com/graph/api/resources/event#properties */
export function eventReceipt(
  id: unknown,
  webLink: unknown,
): EventReceipt | undefined {
  if (!eventId(id)) return;
  if (typeof webLink !== "string") return { id };
  const item = encodeURIComponent(id);
  for (const host of ["outlook.office365.com", "outlook.live.com"] as const) {
    const origin = `https://${host}`;
    if (
      webLink ===
        `${origin}/owa/?itemid=${item}&exvsurl=1&path=/calendar/item` ||
      webLink === `${origin}/calendar/item/${item}`
    )
      return { id, host };
  }
  // Un 201 avec identifiant suffit à confirmer la création, pas le lien.
  return { id };
}

/**
 * Revalider le reçu à la lecture. Ne jamais reprendre les paramètres d'Outlook.
 *
 * #1270 : la forme rendue est celle que Graph publie lui-même dans `webLink` (« The URL to open the
 * event in Outlook on the web »), reconstruite depuis l'identifiant et l'hôte du reçu, aux
 * paramètres fixes. La forme `/calendar/item/{id}`, que la page de Graph conseille pour la version
 * actuelle d'Outlook sur le web, a été mesurée le 14 décembre 2026 sur v0.2.28 : deux ouvertures,
 * dont une après rechargement, ont montré la bonne semaine, jamais la fiche. Le lien est calculé à
 * la lecture : un reçu déjà gardé prend cette forme sans nouvelle création.
 */
export function outlookEventUrl(value: unknown): string | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, "id") ||
    !Object.hasOwn(value, "host")
  )
    return;
  const { id, host } = value as Record<string, unknown>;
  if (
    !eventId(id) ||
    (host !== "outlook.office365.com" && host !== "outlook.live.com")
  )
    return;
  return `https://${host}/owa/?itemid=${encodeURIComponent(id)}&exvsurl=1&path=/calendar/item`;
}
