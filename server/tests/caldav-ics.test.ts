// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  evenementIcs,
  ianaDe,
  instantMural,
  lireDisponibilites,
  lireObjet,
  MAX_ITERATIONS_PAR_LECTURE,
  MAX_PERIODES,
  type Occurrence,
  relireEvenement,
} from "../src/plugins/caldav-ics";
import { objetFictif } from "./support/caldav-de-test";

/**
 * #1051 : les objets iCalendar dépliés en occurrences, dans le bon fuseau, et l'écriture d'un
 * événement. Les objets sont ceux de l'essai (`fixtures/caldav/objets`) ou écrits ici.
 */

const PARIS = "Europe/Paris";
const iso = (ms: number | null | undefined) =>
  ms === null || ms === undefined
    ? null
    : new Date(ms).toISOString().slice(0, 16);

function lire(ics: string, debut: string, fin: string, zone = PARIS) {
  const lu = lireObjet(ics, Date.parse(debut), Date.parse(fin), zone);
  if (!lu) throw new Error("objet illisible");
  return lu;
}

const enveloppe = (vevents: string, extra = "") =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//t//FR\r\n${extra}${vevents}END:VCALENDAR\r\n`;
const vevent = (lignes: string[]) =>
  `BEGIN:VEVENT\r\nDTSTAMP:20261201T000000Z\r\n${lignes.join("\r\n")}\r\nEND:VEVENT\r\n`;

describe("le dépliage d'une série", () => {
  test("automne : 10 h à Paris reste 10 h, l'instant UTC change le 25 octobre", () => {
    const { occurrences } = lire(
      objetFictif("serie-hebdo"),
      "2026-10-01T00:00Z",
      "2026-12-31T00:00Z",
    );
    expect(occurrences.map((o) => [iso(o.start), o.moved, o.summary])).toEqual([
      ["2026-10-19T08:00", false, "Point d'équipe hebdomadaire"],
      [
        "2026-10-26T13:00",
        true,
        "Point d'équipe hebdomadaire (déplacé l'après-midi)",
      ],
      // 2 novembre : date retirée (EXDATE).
      ["2026-11-09T09:00", false, "Point d'équipe hebdomadaire"],
      ["2026-11-16T09:00", false, "Point d'équipe hebdomadaire"],
      ["2026-11-23T09:00", false, "Point d'équipe hebdomadaire"],
      ["2026-11-30T09:00", false, "Point d'équipe hebdomadaire"],
      ["2026-12-07T09:00", false, "Point d'équipe hebdomadaire"],
    ]);
    const deplacee = occurrences[1] as Occurrence;
    expect(iso(deplacee.recurrenceId)).toBe("2026-10-26T09:00");
    expect(occurrences.every((o) => o.series && !o.private)).toBe(true);
  });

  test("printemps, sans VTIMEZONE : le TZID IANA suffit, 10 h avant et après le 28 mars", () => {
    const { occurrences } = lire(
      objetFictif("serie-printemps"),
      "2027-03-01T00:00Z",
      "2027-04-30T00:00Z",
    );
    expect(occurrences.map((o) => [iso(o.start), iso(o.end)])).toEqual([
      ["2027-03-22T09:00", "2027-03-22T09:30"],
      ["2027-03-29T08:00", "2027-03-29T08:30"],
      ["2027-04-05T08:00", "2027-04-05T08:30"],
    ]);
  });

  test("seules les occurrences qui touchent la période remontent", () => {
    const { occurrences } = lire(
      objetFictif("serie-hebdo"),
      "2026-11-08T00:00Z",
      "2026-11-17T00:00Z",
    );
    expect(occurrences.map((o) => iso(o.start))).toEqual([
      "2026-11-09T09:00",
      "2026-11-16T09:00",
    ]);
  });

  test("une exception annulée, une série annulée", () => {
    const serie = enveloppe(
      vevent([
        "UID:s",
        "DTSTART;TZID=Europe/Paris:20261207T090000",
        "DTEND;TZID=Europe/Paris:20261207T100000",
        "RRULE:FREQ=DAILY;COUNT=3",
        "SUMMARY:Permanence",
      ]) +
        vevent([
          "UID:s",
          "RECURRENCE-ID;TZID=Europe/Paris:20261208T090000",
          "DTSTART;TZID=Europe/Paris:20261208T090000",
          "DTEND;TZID=Europe/Paris:20261208T100000",
          "STATUS:CANCELLED",
          "SUMMARY:Permanence",
        ]),
    );
    const { occurrences } = lire(
      serie,
      "2026-12-01T00:00Z",
      "2026-12-31T00:00Z",
    );
    expect(occurrences.map((o) => o.cancelled)).toEqual([false, true, false]);
    const annulee = lire(
      serie.replace(
        "SUMMARY:Permanence\r\nEND",
        "STATUS:CANCELLED\r\nSUMMARY:Permanence\r\nEND",
      ),
      "2026-12-01T00:00Z",
      "2026-12-31T00:00Z",
    );
    expect(annulee.occurrences.every((o) => o.cancelled)).toBe(true);
  });

  test("une règle sans fin à la minute est bornée, et le dit", () => {
    const folle = enveloppe(
      vevent([
        "UID:f",
        "DTSTART:20000101T000000Z",
        "DTEND:20000101T000100Z",
        "RRULE:FREQ=MINUTELY",
      ]),
    );
    const lu = lire(folle, "2026-12-01T00:00Z", "2026-12-02T00:00Z");
    expect(lu.tronquee).toBe(true);
  });

  test("des exceptions sans maître : chacune est un événement", () => {
    const seules = enveloppe(
      vevent([
        "UID:x",
        "RECURRENCE-ID:20261210T090000Z",
        "DTSTART:20261210T100000Z",
        "DTEND:20261210T110000Z",
        "SUMMARY:Une occurrence où je suis invitée",
      ]),
    );
    const { occurrences } = lire(
      seules,
      "2026-12-01T00:00Z",
      "2026-12-31T00:00Z",
    );
    expect(occurrences.map((o) => [iso(o.start), o.series])).toEqual([
      ["2026-12-10T10:00", true],
    ]);
  });
});

describe("#1736 : les dates d'une série écrites dans une autre zone que son début", () => {
  /** Tous les jours de 10 h à 11 h, heure de Paris, à partir du lundi 14 décembre 2026. */
  const quotidienne = (debut: string[], lignes: string[], autres = "") =>
    enveloppe(
      vevent(["UID:q", ...debut, ...lignes, "SUMMARY:Point quotidien"]) +
        autres,
    );
  const PARIS_10H = [
    "DTSTART;TZID=Europe/Paris:20261214T100000",
    "DTEND;TZID=Europe/Paris:20261214T110000",
  ];
  const debuts = (ics: string, debut = "2026-12-01T00:00Z") =>
    lire(ics, debut, "2026-12-31T00:00Z").occurrences.map((o) => [
      iso(o.start),
      iso(o.end),
      o.moved,
    ]);

  test("une fin par UNTIL en UTC, comme la RFC l'exige : la dernière occurrence est lue, l'hiver comme l'été", () => {
    expect(
      debuts(
        quotidienne(PARIS_10H, ["RRULE:FREQ=DAILY;UNTIL=20261216T090000Z"]),
      ),
    ).toEqual([
      ["2026-12-14T09:00", "2026-12-14T10:00", false],
      ["2026-12-15T09:00", "2026-12-15T10:00", false],
      ["2026-12-16T09:00", "2026-12-16T10:00", false],
    ]);
    const ete = lire(
      quotidienne(
        [
          "DTSTART;TZID=Europe/Paris:20260601T100000",
          "DTEND;TZID=Europe/Paris:20260601T110000",
        ],
        ["RRULE:FREQ=DAILY;UNTIL=20260603T080000Z"],
      ),
      "2026-05-01T00:00Z",
      "2026-07-01T00:00Z",
    );
    expect(ete.occurrences.map((o) => iso(o.start))).toEqual([
      "2026-06-01T08:00",
      "2026-06-02T08:00",
      "2026-06-03T08:00",
    ]);
    // Une fin d'une seconde avant la dernière occurrence la retire toujours.
    expect(
      debuts(
        quotidienne(PARIS_10H, ["RRULE:FREQ=DAILY;UNTIL=20261216T085959Z"]),
      ).length,
    ).toBe(2);
  });

  test("une date retirée en UTC, ou dans un autre TZID, est retirée", () => {
    const attendu = [
      ["2026-12-14T09:00", "2026-12-14T10:00", false],
      ["2026-12-16T09:00", "2026-12-16T10:00", false],
    ];
    for (const exdate of [
      "EXDATE:20261215T090000Z",
      "EXDATE;TZID=Europe/London:20261215T090000",
      "EXDATE;TZID=Europe/Paris:20261215T100000",
    ])
      expect(
        debuts(quotidienne(PARIS_10H, ["RRULE:FREQ=DAILY;COUNT=3", exdate])),
      ).toEqual(attendu);
    // Une série en UTC, dont la date retirée est écrite à l'heure de Paris.
    expect(
      debuts(
        quotidienne(
          ["DTSTART:20261214T090000Z", "DTEND:20261214T100000Z"],
          [
            "RRULE:FREQ=DAILY;COUNT=3",
            "EXDATE;TZID=Europe/Paris:20261215T100000",
          ],
        ),
      ),
    ).toEqual(attendu);
  });

  test("une occurrence déplacée dont l'origine est en UTC quitte sa place d'origine", () => {
    const lu = lire(
      quotidienne(
        PARIS_10H,
        ["RRULE:FREQ=DAILY;COUNT=3"],
        vevent([
          "UID:q",
          "RECURRENCE-ID:20261215T090000Z",
          "DTSTART;TZID=Europe/Paris:20261215T150000",
          "DTEND;TZID=Europe/Paris:20261215T160000",
          "SUMMARY:Point quotidien (l'après-midi)",
        ]),
      ),
      "2026-12-01T00:00Z",
      "2026-12-31T00:00Z",
    );
    expect(
      lu.occurrences.map((o) => [
        iso(o.start),
        iso(o.recurrenceId),
        o.moved,
        o.summary,
      ]),
    ).toEqual([
      ["2026-12-14T09:00", "2026-12-14T09:00", false, "Point quotidien"],
      [
        "2026-12-15T14:00",
        "2026-12-15T09:00",
        true,
        "Point quotidien (l'après-midi)",
      ],
      ["2026-12-16T09:00", "2026-12-16T09:00", false, "Point quotidien"],
    ]);
  });

  test("une date ajoutée en UTC, et une série au fuseau Windows écrit par son VTIMEZONE", () => {
    expect(
      debuts(
        quotidienne(PARIS_10H, [
          "RRULE:FREQ=DAILY;COUNT=1",
          "RDATE:20261218T130000Z",
        ]),
      ),
    ).toEqual([
      ["2026-12-14T09:00", "2026-12-14T10:00", false],
      ["2026-12-18T13:00", "2026-12-18T14:00", false],
    ]);
    // Outlook écrit « Romance Standard Time » et son VTIMEZONE ; la fin reste en UTC.
    const windows = enveloppe(
      vevent([
        "UID:w",
        "DTSTART;TZID=Romance Standard Time:20261214T100000",
        "DTEND;TZID=Romance Standard Time:20261214T110000",
        "RRULE:FREQ=DAILY;UNTIL=20261216T090000Z",
        "EXDATE:20261215T090000Z",
      ]),
      "BEGIN:VTIMEZONE\r\nTZID:Romance Standard Time\r\nBEGIN:STANDARD\r\nDTSTART:16010101T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nRRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:16010101T020000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nRRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\n",
    );
    expect(debuts(windows)).toEqual([
      ["2026-12-14T09:00", "2026-12-14T10:00", false],
      ["2026-12-16T09:00", "2026-12-16T10:00", false],
    ]);
  });
});

describe("la vie privée", () => {
  test("PRIVATE, CONFIDENTIAL, une classe inconnue, l'accès restreint : rien que le créneau", () => {
    for (const ligne of [
      "CLASS:PRIVATE",
      "CLASS:CONFIDENTIAL",
      "CLASS:X-SECRET-SERVICE",
      "X-CALENDARSERVER-ACCESS:CONFIDENTIAL",
    ]) {
      const ics = enveloppe(
        vevent([
          "UID:p",
          "DTSTART:20261217T080000Z",
          "DTEND:20261217T090000Z",
          ligne,
          "SUMMARY:Entretien",
          "LOCATION:Bureau 204",
          "DESCRIPTION:Motif",
          "ORGANIZER:mailto:bruno@essai.example",
          "ATTENDEE:mailto:claire@essai.example",
        ]),
      );
      const [o] = lire(
        ics,
        "2026-12-17T00:00Z",
        "2026-12-18T00:00Z",
      ).occurrences;
      if (!o) throw new Error(`aucune occurrence pour ${ligne}`);
      expect(o).toMatchObject({
        private: true,
        start: Date.parse("2026-12-17T08:00Z"),
      });
      // Ni objet, ni lieu, ni description, ni participants : les clés mêmes sont absentes.
      expect(Object.keys(o)).not.toContain("summary");
      for (const champ of ["location", "description", "organizer", "attendees"])
        expect(Object.keys(o)).not.toContain(champ);
    }
  });

  test("une série privée l'est pour chaque occurrence, même une exception publique", () => {
    const ics = objetFictif("serie-hebdo").replace(
      "RRULE:FREQ=WEEKLY;COUNT=8",
      "RRULE:FREQ=WEEKLY;COUNT=8\r\nCLASS:PRIVATE",
    );
    const { occurrences } = lire(ics, "2026-10-01T00:00Z", "2026-12-31T00:00Z");
    expect(occurrences.every((o) => o.private && o.summary === undefined)).toBe(
      true,
    );
  });

  test("PUBLIC ou sans classe : lisible", () => {
    const [o] = lire(
      objetFictif("comite"),
      "2026-12-17T00:00Z",
      "2026-12-18T00:00Z",
    ).occurrences;
    expect(o).toMatchObject({
      private: false,
      summary: "Comité de service",
      organizer: "bruno@essai.example",
    });
  });
});

describe("l'accès restreint posé sur l'objet entier, comme Apple le spécifie (revue de la PR 1325)", () => {
  test("X-CALENDARSERVER-ACCESS sur le VCALENDAR : chaque événement est privé", () => {
    for (const valeur of ["PRIVATE", "CONFIDENTIAL", "RESTRICTED"]) {
      const ics = enveloppe(
        vevent([
          "UID:a",
          "DTSTART:20261217T080000Z",
          "DTEND:20261217T090000Z",
          "SUMMARY:Entretien",
          "LOCATION:Bureau 204",
          "DESCRIPTION:Motif",
        ]),
        `X-CALENDARSERVER-ACCESS:${valeur}\r\n`,
      );
      const [o] = lire(
        ics,
        "2026-12-17T00:00Z",
        "2026-12-18T00:00Z",
      ).occurrences;
      if (!o) throw new Error(`aucune occurrence pour ${valeur}`);
      expect(o.private).toBe(true);
      for (const champ of ["summary", "location", "description"])
        expect(Object.keys(o)).not.toContain(champ);
    }
    const publique = enveloppe(
      vevent([
        "UID:b",
        "DTSTART:20261217T080000Z",
        "DTEND:20261217T090000Z",
        "SUMMARY:Point",
      ]),
      "X-CALENDARSERVER-ACCESS:PUBLIC\r\n",
    );
    expect(
      lire(publique, "2026-12-17T00:00Z", "2026-12-18T00:00Z").occurrences[0]
        ?.summary,
    ).toBe("Point");
  });
});

describe("le dépliage d'une lecture, borné pour tous ses objets", () => {
  test("le budget partagé s'épuise d'un objet à l'autre, et le dit", () => {
    expect(MAX_ITERATIONS_PAR_LECTURE).toBe(100_000);
    const budget = { restant: 5 };
    const premier = lireObjet(
      objetFictif("serie-hebdo"),
      Date.parse("2026-10-01T00:00Z"),
      Date.parse("2026-12-31T00:00Z"),
      PARIS,
      budget,
    );
    expect(premier?.tronquee).toBe(true);
    expect(budget.restant).toBeLessThan(0);
    const second = lireObjet(
      objetFictif("serie-printemps"),
      Date.parse("2027-03-01T00:00Z"),
      Date.parse("2027-04-30T00:00Z"),
      PARIS,
      budget,
    );
    expect(second?.tronquee).toBe(true);
    // Un événement simple ne se déplie pas : il se lit même budget épuisé.
    const simple = lireObjet(
      objetFictif("comite"),
      Date.parse("2026-12-17T00:00Z"),
      Date.parse("2026-12-18T00:00Z"),
      PARIS,
      budget,
    );
    expect(simple?.occurrences).toHaveLength(1);
  });
});

describe("les fuseaux", () => {
  test("un TZID à la manière de Mozilla, un TZID Windows avec son VTIMEZONE, un TZID inconnu", () => {
    expect(ianaDe("/mozilla.org/20050126_1/Europe/Paris")).toBe("Europe/Paris");
    expect(ianaDe("Romance Standard Time")).toBeNull();
    const windows = enveloppe(
      vevent([
        "UID:w",
        "DTSTART;TZID=Romance Standard Time:20261217T100000",
        "DTEND;TZID=Romance Standard Time:20261217T110000",
      ]),
      "BEGIN:VTIMEZONE\r\nTZID:Romance Standard Time\r\nBEGIN:STANDARD\r\nDTSTART:16010101T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nRRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:16010101T020000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nRRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\n",
    );
    expect(
      iso(
        lire(windows, "2026-12-17T00:00Z", "2026-12-18T00:00Z").occurrences[0]
          ?.start,
      ),
    ).toBe("2026-12-17T09:00");
    // Sans VTIMEZONE, un fuseau qu'on ne connaît pas n'est jamais lu comme UTC.
    const inconnu = enveloppe(
      vevent([
        "UID:i",
        "DTSTART;TZID=Fuseau Maison:20261217T100000",
        "DTEND;TZID=Fuseau Maison:20261217T110000",
      ]),
    );
    const [o] = lire(
      inconnu,
      "2026-12-17T00:00Z",
      "2026-12-18T00:00Z",
    ).occurrences;
    expect(o?.start).toBeNull();
  });

  test("une heure flottante et une journée entière sont celles du fuseau de l'agenda", () => {
    const flottante = enveloppe(
      vevent(["UID:f", "DTSTART:20261217T100000", "DTEND:20261217T110000"]),
    );
    expect(
      iso(
        lire(flottante, "2026-12-17T00:00Z", "2026-12-18T00:00Z").occurrences[0]
          ?.start,
      ),
    ).toBe("2026-12-17T09:00");
    expect(
      iso(
        lire(
          flottante,
          "2026-12-17T00:00Z",
          "2026-12-18T00:00Z",
          "America/Cayenne",
        ).occurrences[0]?.start,
      ),
    ).toBe("2026-12-17T13:00");
    const [journee] = lire(
      objetFictif("journee"),
      "2026-12-18T00:00Z",
      "2026-12-19T00:00Z",
    ).occurrences;
    expect(journee).toMatchObject({ allDay: true, transparent: true });
    expect(iso(journee?.start)).toBe("2026-12-17T23:00");
    expect(iso(journee?.end)).toBe("2026-12-18T23:00");
  });

  test("l'heure sautée prend le décalage d'avant ; l'heure doublée, la première", () => {
    expect(
      iso(
        instantMural(
          { year: 2027, month: 3, day: 28, hour: 2, minute: 30, second: 0 },
          PARIS,
        ),
      ),
    ).toBe("2027-03-28T01:30");
    expect(
      iso(
        instantMural(
          { year: 2026, month: 10, day: 25, hour: 2, minute: 30, second: 0 },
          PARIS,
        ),
      ),
    ).toBe("2026-10-25T00:30");
  });

  test("un objet qui n'est pas de l'iCalendar ne se lit pas", () => {
    expect(lireObjet("<html>", 0, 1, PARIS)).toBeNull();
  });
});

describe("l'écriture", () => {
  test("en UTC, texte échappé, relu à l'identique ; un rappel n'a ni organisateur ni invité", () => {
    const debut = Date.parse("2026-12-21T08:00Z");
    const fin = Date.parse("2026-12-21T08:30Z");
    const rappel = evenementIcs({
      uid: "u-1",
      start: debut,
      end: fin,
      title: "Avis, marché; nettoyage",
      now: Date.parse("2026-12-14T10:00Z"),
    });
    expect(rappel).toContain("DTSTART:20261221T080000Z\r\n");
    expect(rappel).toContain("SUMMARY:Avis\\, marché\\; nettoyage\r\n");
    expect(rappel).not.toContain("ATTENDEE");
    expect(rappel).not.toContain("ORGANIZER");
    expect(relireEvenement(rappel, "u-1")).toEqual({
      start: debut,
      end: fin,
      title: "Avis, marché; nettoyage",
      attendees: [],
    });
    const invitation = evenementIcs({
      uid: "u-2",
      start: debut,
      end: fin,
      title: "Point",
      organizer: "alice@essai.example",
      attendees: ["bruno@essai.example"],
      now: 0,
    });
    expect(relireEvenement(invitation, "u-2")?.attendees).toEqual([
      "bruno@essai.example",
    ]);
    expect(relireEvenement(invitation, "autre")).toBeNull();
  });
});

describe("les disponibilités seules (#1330)", () => {
  const vfreebusy = (
    lignes: string[],
    plage = "DTSTART:20261216T000000Z\r\nDTEND:20261218T000000Z\r\n",
  ) =>
    enveloppe(
      `BEGIN:VFREEBUSY\r\nDTSTAMP:20261201T080000Z\r\n${plage}${lignes.join("\r\n")}\r\nEND:VFREEBUSY\r\n`,
    );
  const debut = Date.parse("2026-12-16T00:00Z");
  const fin = Date.parse("2026-12-18T00:00Z");
  const lues = (lignes: string[], d = debut, f = fin) => {
    const lu = lireDisponibilites(vfreebusy(lignes), d, f);
    return lu?.map((p) => `${iso(p.start)} ${iso(p.end)} ${p.genre}`) ?? null;
  };

  test("début/fin et début/durée, plusieurs par ligne, une ligne repliée ; FREE ne compte pas", () => {
    expect(
      lues([
        "FREEBUSY;FBTYPE=BUSY:20261217T080000Z/20261217T090000Z,20261217T130000Z/PT1H30M",
        "FREEBUSY:20261216T100000Z",
        " /PT30M",
        "FREEBUSY;FBTYPE=FREE:20261216T120000Z/PT2H",
        "FREEBUSY;FBTYPE=BUSY-TENTATIVE:20261216T150000Z/PT1H",
        "FREEBUSY;FBTYPE=BUSY-UNAVAILABLE:20261216T170000Z/PT1H",
        "FREEBUSY;FBTYPE=X-INCONNU:20261216T190000Z/PT1H",
      ]),
    ).toEqual([
      "2026-12-16T10:00 2026-12-16T10:30 busy",
      "2026-12-16T15:00 2026-12-16T16:00 tentative",
      "2026-12-16T17:00 2026-12-16T18:00 unavailable",
      "2026-12-16T19:00 2026-12-16T20:00 busy",
      "2026-12-17T08:00 2026-12-17T09:00 busy",
      "2026-12-17T13:00 2026-12-17T14:30 busy",
    ]);
  });

  test("rien d'autre que les heures : ni commentaire, ni organisateur, ni extension", () => {
    const lu = lireDisponibilites(
      vfreebusy([
        "ORGANIZER:mailto:bruno@essai.example",
        "COMMENT:Entretien confidentiel",
        "X-SECRET:Bureau 204",
        "FREEBUSY:20261217T080000Z/20261217T090000Z",
      ]),
      debut,
      fin,
    );
    expect(lu).toEqual([
      {
        start: Date.parse("2026-12-17T08:00Z"),
        end: Date.parse("2026-12-17T09:00Z"),
        genre: "busy",
      },
    ]);
  });

  test("coupées à la période demandée ; hors période, ignorées", () => {
    expect(
      lues(
        [
          "FREEBUSY:20261216T060000Z/20261216T100000Z",
          "FREEBUSY:20261216T170000Z/20261216T200000Z",
          "FREEBUSY:20261216T200000Z/20261216T210000Z",
        ],
        Date.parse("2026-12-16T08:00Z"),
        Date.parse("2026-12-16T18:00Z"),
      ),
    ).toEqual([
      "2026-12-16T08:00 2026-12-16T10:00 busy",
      "2026-12-16T17:00 2026-12-16T18:00 busy",
    ]);
    // Aucune période : libre, et ce n'est pas un échec.
    expect(lues([])).toEqual([]);
  });

  test("illisible, jamais libre : heure flottante, durée négative, période vide, pas de VFREEBUSY", () => {
    expect(lues(["FREEBUSY:20261217T080000/PT1H"])).toBeNull();
    expect(
      lues(["FREEBUSY;FBTYPE=FREE:20261217T080000/20261217T090000"]),
    ).toBeNull();
    expect(lues(["FREEBUSY:20261217T080000Z/-PT1H"])).toBeNull();
    expect(lues(["FREEBUSY:20261217T090000Z/20261217T080000Z"])).toBeNull();
    expect(lues(["FREEBUSY:pas une période"])).toBeNull();
    expect(lireDisponibilites(enveloppe(""), debut, fin)).toBeNull();
    expect(lireDisponibilites("<html>erreur</html>", debut, fin)).toBeNull();
    expect(lireDisponibilites("", debut, fin)).toBeNull();
  });

  test("trop de périodes : illisible", () => {
    const lignes = Array.from(
      { length: MAX_PERIODES + 1 },
      (_, i) =>
        `FREEBUSY:${new Date(debut + i * 60_000)
          .toISOString()
          .replace(/[-:]/g, "")
          .replace(/\.\d{3}/, "")}/PT1M`,
    );
    const dix = debut + 10 * 86_400_000;
    const sansPlage = (l: string[]) =>
      lireDisponibilites(vfreebusy(l, ""), debut, dix);
    expect(sansPlage(lignes)).toBeNull();
    expect(sansPlage(lignes.slice(0, MAX_PERIODES))).toHaveLength(MAX_PERIODES);
  });

  test("une plage qui ne couvre pas la période demandée : illisible, sa fin n'est pas libre (revue de la PR 1361)", () => {
    const une = ["FREEBUSY:20261216T100000Z/PT1H"];
    const plage = (dtstart: string, dtend: string) =>
      lireDisponibilites(
        vfreebusy(une, `DTSTART:${dtstart}\r\nDTEND:${dtend}\r\n`),
        debut,
        fin,
      );
    expect(plage("20261216T000000Z", "20261218T000000Z")).toHaveLength(1);
    expect(plage("20261215T000000Z", "20261219T000000Z")).toHaveLength(1);
    expect(plage("20261216T000000Z", "20261217T000000Z")).toBeNull();
    expect(plage("20261216T080000Z", "20261218T000000Z")).toBeNull();
    expect(plage("20261216T000000", "20261218T000000Z")).toBeNull();
    // Une période demandée à la milliseconde : la plage est à la seconde, comme la requête.
    expect(
      lireDisponibilites(vfreebusy(une), debut + 400, fin + 400),
    ).toHaveLength(1);
    // Sans plage écrite, les périodes suffisent.
    expect(lireDisponibilites(vfreebusy(une, ""), debut, fin)).toHaveLength(1);
  });
});
