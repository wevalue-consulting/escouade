// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installerLecteurAgenda } from "../src/plugins/agenda-coffre";
import { callTool, readBeforeApproval } from "../src/plugins/caldav";

/**
 * #1051 : l'agenda CalDAV contre un vrai serveur, Radicale, dans un conteneur jetable.
 *
 * Lancé par `bash scripts/essai-agenda-caldav.sh` (depuis `server/`), qui démarre le conteneur,
 * pose `CALDAV_LIVE_URL` et l'arrête à la fin. Sans cette variable, rien ne tourne : la CI n'a pas
 * de serveur CalDAV, et `caldav.test.ts` y joue les mêmes cas contre un serveur simulé.
 *
 * Trois agendas fictifs d'`alice` : `travail` (lecture et écriture), `service` (lecture seule,
 * droits de Radicale) et `collegue`, dont elle ne voit que les disponibilités (droit `f` de Radicale,
 * #1330). Les cas de l'issue : série et occurrence, changement d'heure à l'automne et au printemps,
 * exception déplacée, date retirée, événement annulé, journée entière, événement privé d'un tiers,
 * agenda en lecture seule, chevauchement, conflit apparu depuis la proposition, reprise sans doublon,
 * invitation, perte d'accès ; puis les disponibilités seules.
 *
 * Mesuré sur Radicale 3.9.3 (#1330) : son `free-busy-query` déplie une série sans suivre le
 * changement d'heure, et n'y retire ni la date d'un EXDATE ni l'heure d'origine d'une occurrence
 * déplacée. Ces créneaux sont calculés par le serveur et relayés tels quels : les cas ci-dessous
 * portent donc sur un événement seul, en décembre.
 */

const live = process.env.CALDAV_LIVE_URL?.trim();
const OBJETS = join(import.meta.dir, "fixtures/caldav/objets");
const ADMIN = `Basic ${Buffer.from("admin:essai-admin").toString("base64")}`;

const environment = {
  AGENDA_CALDAV_URL: live,
  MCP_ALLOWED_HOSTS: "127.0.0.1",
};
const ALICE = "personne-alice";
let secret = "essai-alice";

/*
 * #1658 : une entrée dont la fin est passée est refusée avant la carte. Les écritures de ce fichier
 * sont datées de décembre 2026 : l'horloge du processus est fixée avant elles (Radicale ne la lit pas).
 */
beforeAll(() => setSystemTime(new Date("2026-12-14T08:00:00+01:00")));
afterAll(() => setSystemTime());

async function admin(
  methode: string,
  chemin: string,
  corps?: string,
  type?: string,
) {
  const reponse = await fetch(new URL(chemin, live), {
    method: methode,
    headers: {
      Authorization: ADMIN,
      ...(type ? { "Content-Type": type } : {}),
    },
    ...(corps !== undefined ? { body: corps } : {}),
  });
  await reponse.text();
  return reponse.status;
}

const mkcalendar = (nom: string) =>
  `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>${nom}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`;

const crlf = (texte: string) => texte.replace(/\r?\n/g, "\r\n");

async function deposerFictif(agenda: string, fichier: string) {
  const ics = crlf(readFileSync(join(OBJETS, fichier), "utf8"));
  return admin(
    "PUT",
    `/alice/${agenda}/${fichier}`,
    ics,
    "text/calendar; charset=utf-8",
  );
}

/** Les objets d'un agenda, vus par l'administrateur, pas par le code vérifié. */
async function compter(agenda: string): Promise<number> {
  const reponse = await fetch(new URL(`/alice/${agenda}/`, live), {
    method: "PROPFIND",
    headers: { Authorization: ADMIN, Depth: "1" },
  });
  const corps = await reponse.text();
  return (corps.match(/\.ics<\/href>/g) ?? []).length;
}

const appel = (outil: string, args: Record<string, unknown> = {}) =>
  callTool(
    { url: "builtin://agenda", actorId: ALICE },
    outil,
    args,
    environment,
  );

const avant = (outil: string, args: Record<string, unknown>) =>
  readBeforeApproval(
    outil,
    args,
    async () => ({ url: "builtin://agenda", actorId: ALICE }),
    environment,
  );

/** Ce que rend la lecture d'avant la carte quand l'écriture dans « Travail » est admise (#1904). */
const ADMIS = { agendaNames: [{ id: "travail", name: "Travail" }] };

describe.skipIf(!live)("l'agenda CalDAV contre Radicale (#1051)", () => {
  beforeAll(async () => {
    installerLecteurAgenda(async (personne) =>
      personne === ALICE
        ? {
            identifiant: "alice",
            motDePasse: secret,
            adresse: "alice@essai.example",
          }
        : null,
    );
    expect(await admin("MKCOL", "/alice/")).toBe(201);
    expect(
      await admin("MKCALENDAR", "/alice/travail/", mkcalendar("Travail")),
    ).toBe(201);
    expect(
      await admin("MKCALENDAR", "/alice/service/", mkcalendar("Service")),
    ).toBe(201);
    expect(
      await admin("MKCALENDAR", "/alice/collegue/", mkcalendar("Collègue")),
    ).toBe(201);
    for (const f of [
      "serie-hebdo.ics",
      "serie-printemps.ics",
      "annule.ics",
      "journee.ics",
    ])
      expect(await deposerFictif("travail", f)).toBe(201);
    for (const f of ["prive-tiers.ics", "comite.ics"])
      expect(await deposerFictif("service", f)).toBe(201);
    expect(await deposerFictif("collegue", "collegue.ics")).toBe(201);
  });
  afterAll(() => installerLecteurAgenda(null));

  test("les deux agendas, découverts depuis l'adresse du serveur, avec leurs droits", async () => {
    const r = await appel("list_calendars");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Europe/Paris");
    expect(r.text).toMatch(/- service · Service · read only/);
    expect(r.text).toMatch(/- travail · Travail · read and write/);
    expect(r.text).toContain(
      "- collegue · Collègue · free/busy only: only its busy times are read, without any detail",
    );
  });

  test("disponibilités seules : ses heures occupées, sans rien d'autre (#1330)", async () => {
    // Radicale refuse bien les événements eux-mêmes à alice.
    const brut = await fetch(new URL("/alice/collegue/collegue.ics", live), {
      headers: {
        Authorization: `Basic ${Buffer.from(`alice:${secret}`).toString("base64")}`,
      },
    });
    await brut.text();
    expect(brut.status).toBe(403);
    const r = await appel("list_events", {
      start: "2026-12-16T00:00:00+01:00",
      end: "2026-12-17T00:00:00+01:00",
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(
      "- 2026-12-16T10:00+01:00 → 2026-12-16T11:30+01:00 · busy (free/busy only: no details) · calendar collegue",
    );
    for (const mot of [
      "Réunion budgétaire",
      "Condorcet",
      "Arbitrages",
      "bruno@",
      "claire@",
    ])
      expect(r.text).not.toContain(mot);
    expect(r.text).not.toContain("was not read");
    const libres = await appel("find_free_slots", {
      start: "2026-12-16T09:00:00+01:00",
      end: "2026-12-16T12:30:00+01:00",
      durationMinutes: 60,
    });
    expect(libres.isError).toBe(false);
    expect(libres.text).toContain(
      "- 2026-12-16T09:00+01:00 → 2026-12-16T10:00+01:00",
    );
    expect(libres.text).not.toContain("- 2026-12-16T10:");
    expect(libres.text).not.toContain("- 2026-12-16T11:00");
    expect(libres.text).toContain(
      "- 2026-12-16T11:30+01:00 → 2026-12-16T12:30+01:00",
    );
  });

  test("disponibilités seules : le chevauchement ne les compte que nommées (#1330)", async () => {
    const creneau = {
      calendar: "travail",
      title: "Préparer la note",
      start: "2026-12-16T11:00:00+01:00",
      end: "2026-12-16T12:00:00+01:00",
    };
    expect(await avant("create_reminder", creneau)).toMatchObject(ADMIS);
    const refus = await avant("create_reminder", {
      ...creneau,
      checkCalendars: ["collegue"],
    });
    expect(refus?.refusal).toContain("chevauche");
    expect(refus?.refusal).toContain(
      "- 2026-12-16T11:00+01:00 → 2026-12-16T11:30+01:00 · busy · calendar collegue",
    );
    expect(refus?.refusal).not.toContain("Réunion");
  });

  test("une série à l'automne : chaque occurrence à 10 h, l'exception déplacée, la date retirée", async () => {
    const r = await appel("list_events", {
      start: "2026-10-19T00:00:00+02:00",
      end: "2026-11-17T00:00:00+01:00",
      calendar: "travail",
    });
    expect(r.isError).toBe(false);
    // Avant le 25 octobre, 10 h à Paris est à +02:00 ; après, à +01:00.
    expect(r.text).toContain("2026-10-19T10:00+02:00 → 2026-10-19T11:00+02:00");
    expect(r.text).toContain("2026-11-09T10:00+01:00 → 2026-11-09T11:00+01:00");
    expect(r.text).toContain("2026-11-16T10:00+01:00");
    expect(r.text).toContain(
      "2026-10-26T14:00+01:00 → 2026-10-26T15:00+01:00 · Point d'équipe hebdomadaire (déplacé l'après-midi)",
    );
    expect(r.text).toContain("moved from 2026-10-26T10:00+01:00");
    expect(r.text).not.toContain("2026-11-02T10:00");
    expect(r.text).toContain("occurrence of a recurring series");
  });

  test("une série au printemps : 10 h avant et après le 28 mars", async () => {
    const r = await appel("list_events", {
      start: "2027-03-20T00:00:00+01:00",
      end: "2027-04-10T00:00:00+02:00",
      calendar: "travail",
    });
    expect(r.text).toContain("2027-03-22T10:00+01:00 → 2027-03-22T10:30+01:00");
    expect(r.text).toContain("2027-03-29T10:00+02:00 → 2027-03-29T10:30+02:00");
    expect(r.text).toContain("2027-04-05T10:00+02:00");
  });

  test("l'événement privé d'un tiers ne remonte qu'en « occupé »", async () => {
    const r = await appel("list_events", {
      start: "2026-12-17T00:00:00+01:00",
      end: "2026-12-18T00:00:00+01:00",
    });
    expect(r.text).toContain(
      "2026-12-17T09:00+01:00 → 2026-12-17T10:00+01:00 · busy (private event: no details) · calendar service",
    );
    expect(r.text).not.toContain("Entretien individuel");
    expect(r.text).not.toContain("Bureau 204");
    expect(r.text).not.toContain("Motif personnel");
    expect(r.text).not.toContain("claire@");
    expect(r.text).toContain("Comité de service");
  });

  test("l'annulé et la journée « libre » ne prennent pas de créneau ; le privé en prend un", async () => {
    const r = await appel("find_free_slots", {
      start: "2026-12-16T13:00:00+01:00",
      end: "2026-12-16T15:00:00+01:00",
      durationMinutes: 60,
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(
      "- 2026-12-16T13:00+01:00 → 2026-12-16T14:00+01:00",
    );
    const prive = await appel("find_free_slots", {
      start: "2026-12-17T08:00:00+01:00",
      end: "2026-12-17T12:00:00+01:00",
      durationMinutes: 60,
    });
    expect(prive.text).toContain(
      "- 2026-12-17T08:00+01:00 → 2026-12-17T09:00+01:00",
    );
    expect(prive.text).not.toContain(
      "2026-12-17T09:00+01:00 → 2026-12-17T10:00+01:00",
    );
    expect(prive.text).toContain(
      "- 2026-12-17T10:00+01:00 → 2026-12-17T11:00+01:00",
    );
    const journee = await appel("list_events", {
      start: "2026-12-18T00:00:00+01:00",
      end: "2026-12-19T00:00:00+01:00",
      calendar: "travail",
    });
    expect(journee.text).toContain(
      "2026-12-18 (all day) · Formation hors site",
    );
    expect(journee.text).toContain("shown as free");
  });

  const rappel = {
    calendar: "travail",
    title: "Rendre l'avis sur le marché de nettoyage",
    start: "2026-12-21T09:00:00+01:00",
    end: "2026-12-21T09:30:00+01:00",
  };

  test("lecture seule : rien n'est écrit, un .ics est proposé, avant la carte comme après", async () => {
    const avantN = await compter("service");
    const refus = await avant("create_reminder", {
      ...rappel,
      calendar: "service",
    });
    expect(refus?.refusal).toContain("read only");
    expect(refus?.refusal).toContain("BEGIN:VCALENDAR");
    const r = await appel("create_reminder", {
      ...rappel,
      calendar: "service",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("BEGIN:VEVENT");
    expect(await compter("service")).toBe(avantN);
  });

  test("un rappel : inscrit, relu, et une reprise ne crée ni doublon ni nouvelle écriture", async () => {
    expect(await avant("create_reminder", rappel)).toMatchObject(ADMIS);
    const avantN = await compter("travail");
    const r = await appel("create_reminder", rappel);
    expect(r.isError).toBe(false);
    expect(r.text).toContain(
      "Reminder created in calendar travail and read back.",
    );
    expect(r.text).toContain("no attendees");
    expect(r.text).toMatch(/Reference: uid escouade-[0-9a-f]{40}/);
    expect(await compter("travail")).toBe(avantN + 1);
    const reprise = await appel("create_reminder", rappel);
    expect(reprise.isError).toBe(false);
    expect(reprise.text).toContain("already in calendar travail");
    expect(await compter("travail")).toBe(avantN + 1);
    // La carte d'une reprise n'est pas refusée pour chevauchement avec elle-même.
    expect(await avant("create_reminder", rappel)).toMatchObject(ADMIS);
  });

  test("une invitation : organisateur et invité écrits, relus", async () => {
    const r = await appel("create_invitation", {
      ...rappel,
      title: "Point sur le marché de nettoyage",
      start: "2026-12-22T11:00:00+01:00",
      end: "2026-12-22T11:30:00+01:00",
      attendees: ["Bruno@essai.example"],
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Invitation created in calendar travail");
    expect(r.text).toContain("attendees: bruno@essai.example");
    const uid = r.text.match(/uid (escouade-[0-9a-f]{40})/)?.[1];
    const lu = await fetch(new URL(`/alice/travail/${uid}.ics`, live), {
      headers: { Authorization: ADMIN },
    })
      .then((x) => x.text())
      // Les lignes longues sont repliées (RFC 5545, 3.1) : les déplier avant de les lire.
      .then((t) => t.replace(/\r\n[ \t]/g, ""));
    expect(lu).toContain("ORGANIZER:mailto:alice@essai.example");
    expect(lu).toMatch(/ATTENDEE;[^\r\n]*:mailto:bruno@essai\.example/);
  });

  test("un décalage qui n'est pas celui de Paris à cette date est refusé avant la carte", async () => {
    const refus = await avant("create_reminder", {
      ...rappel,
      start: "2026-11-02T10:00:00+02:00",
      end: "2026-11-02T10:30:00+02:00",
    });
    expect(refus?.refusal).toContain("+01:00");
    expect(refus?.refusal).toContain("2026-11-02T09:00+01:00");
  });

  test("un chevauchement est refusé avant la carte, sauf accepté par la personne", async () => {
    const chevauche = {
      ...rappel,
      start: "2026-12-17T09:30:00+01:00",
      end: "2026-12-17T10:00:00+01:00",
    };
    const refus = await avant("create_reminder", chevauche);
    expect(refus?.refusal).toContain("chevauche");
    // Les heures et l'agenda seulement : ni l'objet d'un événement privé, ni celui d'un public.
    expect(refus?.refusal).toContain(
      "- 2026-12-17T09:00+01:00 → 2026-12-17T10:00+01:00 · busy · calendar service",
    );
    expect(refus?.refusal).not.toContain("Entretien");
    expect(
      await avant("create_reminder", { ...chevauche, overlapAccepted: true }),
    ).toMatchObject(ADMIS);
  });

  test("un conflit apparu depuis la proposition refuse l'écriture, l'agenda reste intact", async () => {
    const creneau = {
      ...rappel,
      title: "Relire la convention",
      start: "2026-12-23T15:00:00+01:00",
      end: "2026-12-23T16:00:00+01:00",
    };
    expect(await avant("create_reminder", creneau)).toMatchObject(ADMIS);
    const conflit = crlf(
      readFileSync(join(OBJETS, "comite.ics"), "utf8")
        .replace("essai-comite", "essai-conflit-tardif")
        .replace("20261217T140000", "20261223T143000")
        .replace("20261217T153000", "20261223T153000"),
    );
    expect(
      await admin(
        "PUT",
        "/alice/service/conflit.ics",
        conflit,
        "text/calendar",
      ),
    ).toBe(201);
    const avantN = await compter("travail");
    const r = await appel("create_reminder", creneau);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("apparu depuis la proposition");
    expect(await compter("travail")).toBe(avantN);
  });

  test("la perte d'accès : refusée, dite, rien n'est lu ni écrit", async () => {
    secret = "revoque";
    try {
      const r = await appel("list_events", {
        start: "2026-12-17T00:00:00+01:00",
        end: "2026-12-18T00:00:00+01:00",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("refusé l'accès");
      const avantN = await compter("travail");
      const w = await appel("create_reminder", {
        ...rappel,
        start: "2026-12-28T09:00:00+01:00",
        end: "2026-12-28T09:30:00+01:00",
      });
      expect(w.isError).toBe(true);
      expect(w.text).toContain("Rien n'a été inscrit");
      expect(await compter("travail")).toBe(avantN);
    } finally {
      secret = "essai-alice";
    }
  });
});
