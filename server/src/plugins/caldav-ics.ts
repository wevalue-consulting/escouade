// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import ICAL from "ical.js";

/**
 * Les objets iCalendar d'un agenda CalDAV (#1051) : lus, dépliés en occurrences, et écrits.
 *
 * LE DÉPLIAGE EST FAIT ICI, et non par le serveur (`<C:expand>`, que les serveurs n'offrent pas tous).
 * Une requête `calendar-query` rend l'objet entier d'une série : l'événement maître, ses exceptions
 * (`RECURRENCE-ID`), ses dates retirées (`EXDATE`). ical.js (MPL-2.0) en tire les occurrences, en
 * heure murale : une réunion de 10 h reste à 10 h quand l'heure change.
 *
 * LES FUSEAUX. Le passage de l'heure murale à l'instant se fait ici, jamais par le registre global
 * des fuseaux d'ical.js : un fuseau écrit dans l'agenda d'une personne ne doit pas changer la lecture
 * d'une autre. Un `TZID` qui nomme un fuseau IANA est converti par `Intl`, à jour des règles ; un
 * autre `TZID` par le `VTIMEZONE` du même objet ; sinon l'occurrence est dite illisible, jamais lue
 * comme UTC. Une heure flottante (sans fuseau) est celle de l'agenda (`AGENDA_FUSEAU`). Une heure
 * qui n'existe pas (l'heure sautée au printemps) prend le décalage d'avant le changement ; une heure
 * qui existe deux fois (à l'automne), la première, comme le veut la RFC 5545.
 *
 * LA VIE PRIVÉE. Tout événement dont la classe n'est pas `PUBLIC` (absente, elle l'est) ne remonte
 * qu'en créneau occupé : ni objet, ni lieu, ni description, ni participants. Une classe inconnue
 * compte comme privée (RFC 5545, 3.8.1.3). Une série privée l'est pour toutes ses occurrences.
 */

export type Occurrence = {
  uid: string;
  /** Instants en millisecondes UTC ; null quand l'heure ne se lit pas (fuseau inconnu). */
  start: number | null;
  end: number | null;
  allDay: boolean;
  /** L'occurrence d'une série (RRULE, RDATE), et non un événement seul. */
  series: boolean;
  /** L'instant d'origine de cette occurrence dans sa série. */
  recurrenceId?: number | null;
  /**
   * #1614 : l'origine est une date (`RECURRENCE-ID;VALUE=DATE`, série en journées entières), et non
   * une heure : elle se dit comme un jour, sans conversion de fuseau.
   */
  recurrenceAllDay?: true;
  /** Une exception de la série dont l'horaire a été changé. */
  moved: boolean;
  cancelled: boolean;
  /** `TRANSP:TRANSPARENT` : affiché, mais ne rend pas la personne occupée. */
  transparent: boolean;
  tentative: boolean;
  private: boolean;
  summary?: string;
  location?: string;
  description?: string;
  organizer?: string;
  attendees?: string[];
};

export type Lecture = {
  occurrences: Occurrence[];
  /** Une série dont le dépliage a dépassé la borne : ses disponibilités ne sont pas sûres. */
  tronquee: boolean;
  /** Un objet qui ne se lit pas du tout. */
  illisibles: number;
};

/** La borne du dépliage d'une série, pour une règle sans fin ou à la seconde. */
export const MAX_ITERATIONS = 20_000;

/**
 * Le dépliage de toutes les séries d'une même lecture, borné ensemble : une série sans fin à la
 * minute coûte quelque 12 µs par occurrence (mesuré à la revue de la PR 1325, 243 ms pour 20 000), et
 * une lecture peut rapporter 1 000 objets. Au-delà, la disponibilité est dite incertaine.
 */
export const MAX_ITERATIONS_PAR_LECTURE = 100_000;

/** Le reste du dépliage d'une lecture, partagé par ses objets. */
export type BudgetDeDepliage = { restant: number };

// ---------------------------------------------------------------------------------------------
// Les fuseaux.
// ---------------------------------------------------------------------------------------------

const formatteurs = new Map<string, Intl.DateTimeFormat>();

function formatteur(zone: string): Intl.DateTimeFormat {
  let lu = formatteurs.get(zone);
  if (!lu) {
    lu = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatteurs.set(zone, lu);
  }
  return lu;
}

type Mur = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

/** L'heure murale d'un instant dans un fuseau IANA. */
export function murDe(ms: number, zone: string): Mur {
  const parts = formatteur(zone).formatToParts(new Date(ms));
  const lu = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? Number.NaN);
  return {
    year: lu("year"),
    month: lu("month"),
    day: lu("day"),
    hour: lu("hour") % 24,
    minute: lu("minute"),
    second: lu("second"),
  };
}

/** Le décalage d'un fuseau à un instant, en millisecondes (heure murale moins UTC). */
export function decalage(ms: number, zone: string): number {
  const seconde = Math.floor(ms / 1000) * 1000;
  const m = murDe(seconde, zone);
  return (
    Date.UTC(m.year, m.month - 1, m.day, m.hour, m.minute, m.second) - seconde
  );
}

/** L'instant d'une heure murale dans un fuseau IANA, selon la RFC 5545 pour les heures ambiguës. */
export function instantMural(mur: Mur, zone: string): number {
  const naif = Date.UTC(
    mur.year,
    mur.month - 1,
    mur.day,
    mur.hour,
    mur.minute,
    mur.second,
  );
  const avant = decalage(naif - 12 * 3600_000, zone);
  const apres = decalage(naif + 12 * 3600_000, zone);
  const valides = [...new Set([avant, apres])]
    .map((o) => naif - o)
    .filter((t) => decalage(t, zone) === naif - t);
  // Deux instants : l'heure existe deux fois, la première compte. Aucun : elle a été sautée, le
  // décalage d'avant le changement s'applique.
  return valides.length > 0 ? Math.min(...valides) : naif - avant;
}

const ianaConnus = new Map<string, string | null>();

/** Le fuseau IANA qu'un TZID nomme, ou null (`/mozilla.org/20050126_1/Europe/Paris` en est un). */
export function ianaDe(tzid: string): string | null {
  const ecrit = tzid.trim().replace(/^"|"$/g, "");
  if (ianaConnus.has(ecrit)) return ianaConnus.get(ecrit) ?? null;
  let trouve: string | null = null;
  const segments = ecrit.split("/").filter((s) => s !== "");
  for (let i = 0; i < segments.length && !trouve; i++) {
    const nom = segments.slice(i).join("/");
    if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(nom)) continue;
    try {
      trouve = new Intl.DateTimeFormat("en-US", {
        timeZone: nom,
      }).resolvedOptions().timeZone;
    } catch {
      trouve = null;
    }
  }
  if (ianaConnus.size < 500) ianaConnus.set(ecrit, trouve);
  return trouve;
}

function murDuTemps(time: ICAL.Time): Mur {
  return {
    year: time.year,
    month: time.month,
    day: time.day,
    hour: time.isDate ? 0 : time.hour,
    minute: time.isDate ? 0 : time.minute,
    second: time.isDate ? 0 : time.second,
  };
}

type Fuseaux = {
  vtimezones: Map<string, ICAL.Timezone>;
  /** Le fuseau des heures flottantes et des journées entières. */
  defaut: string;
};

/** L'instant d'une heure d'ical.js, avec le TZID écrit sur sa propriété, ou null. */
function instantDe(
  time: ICAL.Time,
  tzid: string | undefined,
  fuseaux: Fuseaux,
): number | null {
  const mur = murDuTemps(time);
  if (time.isDate) return instantMural(mur, fuseaux.defaut);
  if (time.zone?.tzid === "UTC")
    return Date.UTC(
      mur.year,
      mur.month - 1,
      mur.day,
      mur.hour,
      mur.minute,
      mur.second,
    );
  if (!tzid) return instantMural(mur, fuseaux.defaut);
  const iana = ianaDe(tzid);
  if (iana) return instantMural(mur, iana);
  const vtimezone = fuseaux.vtimezones.get(tzid);
  if (!vtimezone) return null;
  try {
    const flottant = ICAL.Time.fromData({ ...mur, isDate: false });
    const offset = vtimezone.utcOffset(flottant);
    if (!Number.isFinite(offset)) return null;
    return (
      Date.UTC(
        mur.year,
        mur.month - 1,
        mur.day,
        mur.hour,
        mur.minute,
        mur.second,
      ) -
      offset * 1000
    );
  } catch {
    return null;
  }
}

function tzidDe(component: ICAL.Component, propriete: string) {
  const valeur = component.getFirstProperty(propriete)?.getParameter("tzid");
  return typeof valeur === "string" && valeur !== "" ? valeur : undefined;
}

function tzidDeLaPropriete(propriete: ICAL.Property) {
  const valeur = propriete.getParameter("tzid");
  return typeof valeur === "string" && valeur !== "" ? valeur : undefined;
}

/** La zone d'une heure, telle qu'elle est écrite : UTC, un TZID nommé, ou flottante. */
function zoneEcrite(time: ICAL.Time, tzid: string | undefined): string {
  if (time.zone?.tzid === "UTC") return "UTC";
  return tzid === undefined ? "flottante" : `TZID:${tzid}`;
}

/**
 * #1736 : les dates d'une série écrites dans une autre zone que son début, ramenées à l'heure murale
 * de ce début.
 *
 * ical.js ne trouve un fuseau nommé que dans le `VTIMEZONE` du même objet (le registre global n'est
 * pas touché, plus haut). Sans lui, il tient l'heure d'une série `DTSTART;TZID=Europe/Paris` pour
 * flottante, et la compare comme si elle était en UTC. La fin d'une série (`UNTIL`), que la RFC 5545 (3.3.10) exige en UTC quand le début
 * est daté dans un fuseau, ses dates retirées (`EXDATE`) et ajoutées (`RDATE`), et l'origine de ses
 * exceptions (`RECURRENCE-ID`), quand elles sont écrites en UTC ou dans un autre `TZID`, manqueraient
 * alors leur occurrence de l'écart entre les deux zones : la dernière occurrence disparaîtrait, une
 * date retirée resterait, une occurrence déplacée garderait son ancienne heure.
 *
 * Chacune passe donc par son instant (`instantDe`), puis par l'heure murale de la zone du début, et
 * prend le `TZID` du début. Une date seule (`VALUE=DATE`), une période (`RDATE;VALUE=PERIOD`) ou une
 * heure qui ne se lit pas restent telles quelles.
 */
function alignerSurLeDebut(
  maitre: ICAL.Component,
  exceptions: ICAL.Component[],
  fuseaux: Fuseaux,
) {
  const debut = maitre.getFirstPropertyValue("dtstart");
  if (!(debut instanceof ICAL.Time) || debut.isDate) return;
  const tzidMaitre = tzidDe(maitre, "dtstart");
  const zoneMaitre = zoneEcrite(debut, tzidMaitre);
  let murDansLaZone: (ms: number) => Mur | null;
  if (zoneMaitre === "UTC") {
    murDansLaZone = (ms) => murDe(ms, "UTC");
  } else if (tzidMaitre === undefined) {
    murDansLaZone = (ms) => murDe(ms, fuseaux.defaut);
  } else {
    const iana = ianaDe(tzidMaitre);
    const vtimezone = fuseaux.vtimezones.get(tzidMaitre);
    if (iana) murDansLaZone = (ms) => murDe(ms, iana);
    else if (vtimezone)
      murDansLaZone = (ms) => {
        const utc = ICAL.Time.fromData(
          { ...murDe(ms, "UTC"), isDate: false },
          ICAL.Timezone.utcTimezone,
        );
        return murDuTemps(utc.convertToZone(vtimezone));
      };
    // Le fuseau du début ne se lit pas : la série est dite illisible plus bas.
    else return;
  }
  /** L'heure ramenée à la zone du début, ou null quand elle y est déjà, ou ne se lit pas. */
  const ramener = (
    time: unknown,
    tzid: string | undefined,
  ): ICAL.Time | null => {
    if (!(time instanceof ICAL.Time) || time.isDate) return null;
    if (zoneEcrite(time, tzid) === zoneMaitre) return null;
    const ms = instantDe(time, tzid, fuseaux);
    if (ms === null) return null;
    const mur = murDansLaZone(ms);
    if (!mur || Object.values(mur).some((n) => !Number.isFinite(n)))
      return null;
    return ICAL.Time.fromData({ ...mur, isDate: false }, debut.zone);
  };
  const poserLaZone = (propriete: ICAL.Property) => {
    if (tzidMaitre !== undefined && zoneMaitre !== "UTC")
      propriete.setParameter("tzid", tzidMaitre);
    else propriete.removeParameter("tzid");
  };
  for (const regle of maitre.getAllProperties("rrule")) {
    const recur = regle.getFirstValue();
    if (!(recur instanceof ICAL.Recur) || !recur.until) continue;
    // `UNTIL` ne porte pas de TZID : il est en UTC, ou flottant comme le début.
    const fin = ramener(recur.until, undefined);
    if (fin) {
      recur.until = fin;
      regle.setValue(recur);
    }
  }
  for (const nom of ["exdate", "rdate"]) {
    for (const propriete of maitre.getAllProperties(nom)) {
      const tzid = tzidDeLaPropriete(propriete);
      const valeurs = propriete.getValues();
      const ramenees = valeurs.map((v) => ramener(v, tzid));
      if (ramenees.every((r) => r === null)) continue;
      // Une propriété dont une valeur ne se ramène pas (période, date) n'est pas touchée.
      if (ramenees.some((r) => r === null)) continue;
      propriete.setValues(ramenees as ICAL.Time[]);
      poserLaZone(propriete);
    }
  }
  for (const exception of exceptions) {
    const propriete = exception.getFirstProperty("recurrence-id");
    if (!propriete) continue;
    const origine = ramener(
      propriete.getFirstValue(),
      tzidDeLaPropriete(propriete),
    );
    if (!origine) continue;
    propriete.setValue(origine);
    poserLaZone(propriete);
  }
}

// ---------------------------------------------------------------------------------------------
// La lecture.
// ---------------------------------------------------------------------------------------------

function texte(component: ICAL.Component, nom: string): string | undefined {
  const valeur = component.getFirstPropertyValue(nom);
  return typeof valeur === "string" && valeur.trim() !== ""
    ? valeur
    : undefined;
}

function majuscules(component: ICAL.Component, nom: string) {
  return texte(component, nom)?.trim().toUpperCase();
}

/**
 * L'accès restreint d'Apple et de SabreDAV (`X-CALENDARSERVER-ACCESS`, toute valeur autre que
 * PUBLIC). La spécification d'Apple le pose sur le VCALENDAR, pour tout l'objet ; on le lit aussi sur
 * un VEVENT, où certains clients l'écrivent.
 */
function accesRestreint(component: ICAL.Component): boolean {
  const acces = majuscules(component, "x-calendarserver-access");
  return acces !== undefined && acces !== "PUBLIC";
}

/** Privé : toute classe autre que PUBLIC, et l'accès restreint. */
function estPrive(component: ICAL.Component): boolean {
  const classe = majuscules(component, "class");
  if (classe !== undefined && classe !== "PUBLIC") return true;
  return accesRestreint(component);
}

function adresseDe(valeur: unknown): string | undefined {
  if (typeof valeur !== "string") return undefined;
  const nue = valeur.replace(/^mailto:/i, "").trim();
  return nue || undefined;
}

function participants(component: ICAL.Component) {
  const organizer = adresseDe(component.getFirstPropertyValue("organizer"));
  const attendees = component
    .getAllProperties("attendee")
    .map((p) => adresseDe(p.getFirstValue()))
    .filter((a): a is string => !!a);
  return { organizer, attendees };
}

type Gabarit = {
  component: ICAL.Component;
  prive: boolean;
};

function occurrence(
  uid: string,
  source: Gabarit,
  bornes: { start: number | null; end: number | null; allDay: boolean },
  details: {
    series: boolean;
    recurrenceId?: number | null;
    recurrenceAllDay?: boolean;
    moved: boolean;
    serieAnnulee: boolean;
  },
): Occurrence {
  const { component, prive } = source;
  const statut = majuscules(component, "status");
  const base: Occurrence = {
    uid,
    start: bornes.start,
    end: bornes.end,
    allDay: bornes.allDay,
    series: details.series,
    ...(details.recurrenceId !== undefined
      ? { recurrenceId: details.recurrenceId }
      : {}),
    ...(details.recurrenceAllDay ? { recurrenceAllDay: true as const } : {}),
    moved: details.moved,
    cancelled: details.serieAnnulee || statut === "CANCELLED",
    transparent: majuscules(component, "transp") === "TRANSPARENT",
    tentative: statut === "TENTATIVE",
    private: prive,
  };
  if (prive) return base;
  const { organizer, attendees } = participants(component);
  const summary = texte(component, "summary");
  const location = texte(component, "location");
  const description = texte(component, "description");
  return {
    ...base,
    ...(summary ? { summary } : {}),
    ...(location ? { location } : {}),
    ...(description ? { description } : {}),
    ...(organizer ? { organizer } : {}),
    ...(attendees.length ? { attendees } : {}),
  };
}

function bornesDe(
  event: ICAL.Event,
  component: ICAL.Component,
  fuseaux: Fuseaux,
) {
  const start = instantDe(
    event.startDate,
    tzidDe(component, "dtstart"),
    fuseaux,
  );
  let end: number | null = null;
  if (component.hasProperty("dtend"))
    end = instantDe(event.endDate, tzidDe(component, "dtend"), fuseaux);
  else if (start !== null) {
    // Sans DTEND : la durée, sinon un jour pour une date seule et zéro pour une heure.
    const duree = component.getFirstPropertyValue("duration");
    end =
      duree instanceof ICAL.Duration
        ? start + duree.toSeconds() * 1000
        : event.startDate.isDate
          ? instantDe(event.endDate, undefined, fuseaux)
          : start;
  }
  return { start, end, allDay: event.startDate.isDate };
}

/**
 * Les occurrences d'un objet iCalendar qui touchent [debut, fin[, ou null s'il ne se lit pas.
 * Un objet porte un UID ; ses VEVENT sont le maître et ses exceptions.
 */
export function lireObjet(
  ics: string,
  debut: number,
  fin: number,
  defaut: string,
  budget: BudgetDeDepliage = { restant: MAX_ITERATIONS_PAR_LECTURE },
): { occurrences: Occurrence[]; tronquee: boolean } | null {
  let racine: ICAL.Component;
  try {
    racine = new ICAL.Component(ICAL.parse(ics));
  } catch {
    return null;
  }
  if (racine.name !== "vcalendar") return null;
  // Un objet entier à accès restreint : chacun de ses événements est privé.
  const restreint = accesRestreint(racine);
  const privee = (component: ICAL.Component) =>
    restreint || estPrive(component);
  const vtimezones = new Map<string, ICAL.Timezone>();
  for (const vtz of racine.getAllSubcomponents("vtimezone")) {
    try {
      const tz = new ICAL.Timezone(vtz);
      if (tz.tzid) vtimezones.set(tz.tzid, tz);
    } catch {
      // Un VTIMEZONE illisible : les heures qui le nomment seront dites illisibles.
    }
  }
  const fuseaux: Fuseaux = { vtimezones, defaut };
  const parUid = new Map<
    string,
    { maitre?: ICAL.Component; exceptions: ICAL.Component[] }
  >();
  for (const vevent of racine.getAllSubcomponents("vevent")) {
    const uid = texte(vevent, "uid")?.trim() ?? "";
    const groupe = parUid.get(uid) ?? { exceptions: [] };
    if (vevent.hasProperty("recurrence-id")) groupe.exceptions.push(vevent);
    else if (!groupe.maitre) groupe.maitre = vevent;
    parUid.set(uid, groupe);
  }
  const occurrences: Occurrence[] = [];
  let tronquee = false;
  const touche = (o: Occurrence) =>
    o.start === null ||
    o.end === null ||
    (o.start < fin &&
      (o.end > debut || (o.end === o.start && o.start >= debut)));
  for (const [uid, { maitre, exceptions }] of parUid) {
    try {
      if (!maitre) {
        // Des exceptions seules (une invitation à une occurrence) : chacune est un événement.
        for (const exception of exceptions) {
          const event = new ICAL.Event(exception);
          const o = occurrence(
            uid,
            { component: exception, prive: privee(exception) },
            bornesDe(event, exception, fuseaux),
            {
              series: true,
              recurrenceId: instantDe(
                event.recurrenceId,
                tzidDe(exception, "recurrence-id"),
                fuseaux,
              ),
              recurrenceAllDay: event.recurrenceId?.isDate === true,
              moved: false,
              serieAnnulee: false,
            },
          );
          if (touche(o)) occurrences.push(o);
        }
        continue;
      }
      const priveMaitre = privee(maitre);
      const annuleeMaitre = majuscules(maitre, "status") === "CANCELLED";
      alignerSurLeDebut(maitre, exceptions, fuseaux);
      const event = new ICAL.Event(maitre, { strictExceptions: true });
      for (const exception of exceptions) {
        try {
          event.relateException(exception);
        } catch {
          // Une exception d'un autre UID n'est pas rattachée.
        }
      }
      if (!event.isRecurring()) {
        const o = occurrence(
          uid,
          { component: maitre, prive: priveMaitre },
          bornesDe(event, maitre, fuseaux),
          { series: false, moved: false, serieAnnulee: false },
        );
        if (touche(o)) occurrences.push(o);
        continue;
      }
      const tzidMaitre = tzidDe(maitre, "dtstart");
      const bornesMaitre = bornesDe(event, maitre, fuseaux);
      const dureeMaitre =
        bornesMaitre.start !== null && bornesMaitre.end !== null
          ? bornesMaitre.end - bornesMaitre.start
          : null;
      const iterateur = event.iterator();
      const vues = new Set<number>();
      let tours = 0;
      for (;;) {
        const suivante = iterateur.next();
        if (!suivante) break;
        if (++tours > MAX_ITERATIONS || --budget.restant < 0) {
          tronquee = true;
          break;
        }
        const origine = instantDe(suivante, tzidMaitre, fuseaux);
        if (origine === null) {
          // Le fuseau de la série ne se lit pas : une seule occurrence illisible suffit à le dire.
          occurrences.push(
            occurrence(
              uid,
              { component: maitre, prive: priveMaitre },
              { start: null, end: null, allDay: false },
              {
                series: true,
                recurrenceId: null,
                moved: false,
                serieAnnulee: annuleeMaitre,
              },
            ),
          );
          break;
        }
        // Au-delà de la fenêtre, avec la marge d'un jour qu'une exception déplacée peut couvrir.
        if (origine >= fin + 86_400_000) break;
        vues.add(origine);
        const details = event.getOccurrenceDetails(suivante);
        const exception = details.item !== event;
        const component = exception ? details.item.component : maitre;
        let bornes: {
          start: number | null;
          end: number | null;
          allDay: boolean;
        };
        if (exception && !details.item.modifiesFuture())
          bornes = bornesDe(details.item, component, fuseaux);
        else {
          const debutOccurrence = instantDe(
            details.startDate,
            exception ? tzidDe(component, "dtstart") : tzidMaitre,
            fuseaux,
          );
          bornes = {
            start: debutOccurrence,
            end:
              debutOccurrence !== null && dureeMaitre !== null
                ? debutOccurrence + dureeMaitre
                : null,
            allDay: details.startDate.isDate,
          };
        }
        const o = occurrence(
          uid,
          {
            component,
            prive: priveMaitre || (exception && privee(component)),
          },
          bornes,
          {
            series: true,
            recurrenceId: origine,
            recurrenceAllDay: suivante.isDate,
            moved: exception && bornes.start !== origine,
            serieAnnulee: annuleeMaitre,
          },
        );
        if (touche(o)) occurrences.push(o);
      }
      // Une exception déplacée dans la fenêtre depuis une date que le dépliage n'a pas atteinte.
      if (!tronquee)
        for (const exception of exceptions) {
          const ex = new ICAL.Event(exception);
          const origineEx = instantDe(
            ex.recurrenceId,
            tzidDe(exception, "recurrence-id"),
            fuseaux,
          );
          if (origineEx === null || vues.has(origineEx)) continue;
          const o = occurrence(
            uid,
            {
              component: exception,
              prive: priveMaitre || privee(exception),
            },
            bornesDe(ex, exception, fuseaux),
            {
              series: true,
              recurrenceId: origineEx,
              recurrenceAllDay: ex.recurrenceId?.isDate === true,
              moved: true,
              serieAnnulee: annuleeMaitre,
            },
          );
          if (o.start !== null && touche(o)) occurrences.push(o);
        }
    } catch {
      return null;
    }
  }
  return { occurrences, tronquee };
}

// ---------------------------------------------------------------------------------------------
// Les disponibilités seules (#1330).
// ---------------------------------------------------------------------------------------------

/** Une période occupée d'un agenda en disponibilités seules, en millisecondes UTC. */
export type PeriodeOccupee = {
  start: number;
  end: number;
  /** `FBTYPE` : occupé (défaut, ou valeur inconnue), provisoire, indisponible. */
  genre: "busy" | "tentative" | "unavailable";
};

/** Au-delà, la réponse n'est pas lue : la disponibilité est dite inconnue. */
export const MAX_PERIODES = 5_000;

/**
 * Les périodes occupées d'une réponse `free-busy-query` (RFC 4791, 7.10 ; RFC 5545, 3.6.4 et
 * 3.8.2.6), coupées à [debut, fin[. Seules les propriétés `FREEBUSY` sont lues : rien d'autre du
 * serveur (commentaire, organisateur, extension `X-`) n'est rendu. `FBTYPE=FREE` ne compte pas ; un
 * type absent ou inconnu compte comme occupé (RFC 5545, 3.2.9). Une période se lit `début/fin` ou
 * `début/durée`, plusieurs par ligne.
 *
 * `null`, jamais « libre », quand la réponse ne se lit pas : pas d'objet iCalendar, aucun
 * `VFREEBUSY`, une heure qui n'est pas en UTC (la RFC l'exige ; une heure flottante serait devinée),
 * une période vide ou à rebours, trop de périodes, ou une plage (`DTSTART`, `DTEND`) qui ne couvre
 * pas toute la période demandée : sa fin passerait pour libre (revue de la PR 1361).
 */
export function lireDisponibilites(
  ics: string,
  debut: number,
  fin: number,
): PeriodeOccupee[] | null {
  let racine: ICAL.Component;
  try {
    racine = new ICAL.Component(ICAL.parse(ics));
  } catch {
    return null;
  }
  if (racine.name !== "vcalendar") return null;
  const composants = racine.getAllSubcomponents("vfreebusy");
  if (!composants.length) return null;
  const periodes: PeriodeOccupee[] = [];
  try {
    // La plage que le serveur dit couvrir, à la seconde près comme la requête (`dateCalDav`).
    const bornes = (nom: "dtstart" | "dtend") =>
      composants.flatMap((c) => {
        const valeur = c.getFirstPropertyValue(nom);
        if (valeur === null || valeur === undefined) return [];
        if (!(valeur instanceof ICAL.Time) || valeur.zone?.tzid !== "UTC")
          return [Number.NaN];
        return [valeur.toUnixTime() * 1000];
      });
    const debuts = bornes("dtstart");
    const fins = bornes("dtend");
    if (
      debuts.some(Number.isNaN) ||
      fins.some(Number.isNaN) ||
      (debuts.length &&
        Math.min(...debuts) > Math.floor(debut / 1000) * 1000) ||
      (fins.length && Math.max(...fins) < Math.floor(fin / 1000) * 1000)
    )
      return null;
    for (const vfreebusy of composants)
      for (const propriete of vfreebusy.getAllProperties("freebusy")) {
        const type = String(propriete.getParameter("fbtype") ?? "BUSY")
          .trim()
          .toUpperCase();
        for (const valeur of propriete.getValues()) {
          if (!(valeur instanceof ICAL.Period)) return null;
          const jusqua = valeur.getEnd();
          if (
            valeur.start.zone?.tzid !== "UTC" ||
            jusqua.zone?.tzid !== "UTC" ||
            valeur.duration?.isNegative
          )
            return null;
          const start = valeur.start.toUnixTime() * 1000;
          const end = jusqua.toUnixTime() * 1000;
          if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
            return null;
          if (type === "FREE") continue;
          if (periodes.length >= MAX_PERIODES) return null;
          const s = Math.max(start, debut);
          const e = Math.min(end, fin);
          if (e <= s) continue;
          periodes.push({
            start: s,
            end: e,
            genre:
              type === "BUSY-TENTATIVE"
                ? "tentative"
                : type === "BUSY-UNAVAILABLE"
                  ? "unavailable"
                  : "busy",
          });
        }
      }
  } catch {
    return null;
  }
  return periodes.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------------------------
// L'écriture.
// ---------------------------------------------------------------------------------------------

export type NouvelEvenement = {
  uid: string;
  start: number;
  end: number;
  title: string;
  location?: string;
  description?: string;
  /** L'organisateur d'une invitation : l'adresse de la personne, jamais choisie par le modèle. */
  organizer?: string;
  attendees?: readonly string[];
  /** L'instant de l'écriture (DTSTAMP). */
  now: number;
};

const enUtc = (ms: number) => ICAL.Time.fromJSDate(new Date(ms), true);

/** Le texte `.ics` d'un événement, en UTC : aucun VTIMEZONE à joindre ni à croire. */
export function evenementIcs(e: NouvelEvenement): string {
  const calendrier = new ICAL.Component(["vcalendar", [], []]);
  calendrier.updatePropertyWithValue("prodid", "-//Escouade//Agenda//FR");
  calendrier.updatePropertyWithValue("version", "2.0");
  calendrier.updatePropertyWithValue("calscale", "GREGORIAN");
  const vevent = new ICAL.Component("vevent");
  vevent.updatePropertyWithValue("uid", e.uid);
  vevent.updatePropertyWithValue("dtstamp", enUtc(e.now));
  vevent.updatePropertyWithValue("dtstart", enUtc(e.start));
  vevent.updatePropertyWithValue("dtend", enUtc(e.end));
  vevent.updatePropertyWithValue("summary", e.title);
  if (e.location) vevent.updatePropertyWithValue("location", e.location);
  if (e.description)
    vevent.updatePropertyWithValue("description", e.description);
  vevent.updatePropertyWithValue("status", "CONFIRMED");
  vevent.updatePropertyWithValue("transp", "OPAQUE");
  vevent.updatePropertyWithValue("sequence", 0);
  if (e.organizer && e.attendees?.length) {
    vevent.updatePropertyWithValue("organizer", `mailto:${e.organizer}`);
    for (const adresse of e.attendees) {
      const attendee = vevent.addPropertyWithValue(
        "attendee",
        `mailto:${adresse}`,
      );
      attendee.setParameter("role", "REQ-PARTICIPANT");
      attendee.setParameter("partstat", "NEEDS-ACTION");
      attendee.setParameter("rsvp", "TRUE");
    }
  }
  calendrier.addSubcomponent(vevent);
  return calendrier.toString().replace(/\r?\n/g, "\r\n");
}

/** Ce qu'un objet relu dit de l'événement d'un UID : ses instants, son objet et ses invités. */
export function relireEvenement(
  ics: string,
  uid: string,
): {
  start: number | null;
  end: number | null;
  title?: string;
  location?: string;
  description?: string;
  attendees: string[];
} | null {
  let racine: ICAL.Component;
  try {
    racine = new ICAL.Component(ICAL.parse(ics));
  } catch {
    return null;
  }
  const vevent = racine
    .getAllSubcomponents("vevent")
    .find(
      (v) => texte(v, "uid")?.trim() === uid && !v.hasProperty("recurrence-id"),
    );
  if (!vevent) return null;
  const event = new ICAL.Event(vevent);
  const fuseaux: Fuseaux = { vtimezones: new Map(), defaut: "UTC" };
  for (const vtz of racine.getAllSubcomponents("vtimezone")) {
    try {
      const tz = new ICAL.Timezone(vtz);
      if (tz.tzid) fuseaux.vtimezones.set(tz.tzid, tz);
    } catch {}
  }
  const bornes = bornesDe(event, vevent, fuseaux);
  const title = texte(vevent, "summary");
  const location = texte(vevent, "location");
  const description = texte(vevent, "description");
  return {
    start: bornes.start,
    end: bornes.end,
    ...(title ? { title } : {}),
    ...(location ? { location } : {}),
    ...(description ? { description } : {}),
    attendees: participants(vevent).attendees.map((a) => a.toLowerCase()),
  };
}
