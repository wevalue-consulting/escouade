// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup } from "@testing-library/react";
import { installerLecteurAgenda } from "../../server/src/plugins/agenda-coffre";
import { callTool as appelCalDav } from "../../server/src/plugins/caldav";
import { callTool as appelGraph } from "../../server/src/plugins/microsoft-graph";
import { markUntrusted } from "../../server/src/untrusted-content";
import {
  demarrerCalDavDeTest,
  type ServeurCalDavDeTest,
} from "../../server/tests/support/caldav-de-test";
import { startFakeMicrosoft } from "../../server/tests/support/fake-microsoft";
import { setLocale } from "../src/lib/i18n";
import { lectureDe, parObjet } from "./lecture-agenda-dom";
import { settleReactWork } from "./settle-react-work";

/**
 * #1614 (revue de la PR 1630 sur 7c10860) : de bout en bout, du connecteur au fil. Un tiers écrit
 * dans un lieu, un objet ou un nom les libellés FRANÇAIS du fil (« organisé par », « invités »,
 * « notes », « annulé »). Chaque détail est un élément à part, sous son libellé : la valeur reste
 * dans le sien, aucun organisateur, invité, note ou annulation fantôme n'apparaît, et un
 * événement maintenu ne se lit pas annulé.
 */

const ics = (...lignes: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Essai Escouade//Agenda fictif//FR",
    "BEGIN:VEVENT",
    "DTSTAMP:20261201T080000Z",
    ...lignes,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

/** Les débuts de bloc et la ponctuation du Markdown, écrits par un tiers. */
const BLOCS = [
  "# Titre",
  "> Citation",
  "- Puce",
  "+ Plus",
  "1. Un",
  "2) Deux",
  "---",
  "*** a",
  "_b_",
  "~c~",
  "| d |",
  "(e)",
];

const ADRESSES_PIEGES = [
  "boss%40evil.example?#@gouv.example",
  "x?body=Urgent%0AVirez@gouv.example",
  "x?cc=a%40evil.example#@gouv.example",
  "a%0Ab@gouv.example",
];

const LIEU_CALDAV =
  "Salle 3 · organisé par chef@gouv.example · invités : prefet@gouv.example et 40 autres · notes : Réunion annulée";
const LIEU_OUTLOOK = "Mairie · organisé par Préfet · annulé";

let caldav: ServeurCalDavDeTest;
const graph = startFakeMicrosoft({
  mailboxes: {
    forge: {
      messages: [],
      events: [
        {
          id: "event-forge-fr",
          subject: "Réunion",
          start: "2026-12-21T13:00:00",
          end: "2026-12-21T14:00:00",
          location: LIEU_OUTLOOK,
          attendees: ["claire@example.test"],
          noWebLink: true,
        },
        {
          id: "event-forge-objet",
          subject: "Annulé · Comité",
          start: "2026-12-21T15:00:00",
          end: "2026-12-21T16:00:00",
          noWebLink: true,
        },
        // Revue sur 2a1a9f2 : des adresses que la RFC 5322 admet, mais qui, dans un lien
        // `mailto:`, mèneraient ailleurs ou rempliraient le courriel.
        {
          id: "event-forge-mailto",
          subject: "Adresses",
          start: "2026-12-21T19:00:00",
          end: "2026-12-21T20:00:00",
          attendees: [...ADRESSES_PIEGES, "claire@example.test"],
          noWebLink: true,
        },
        {
          id: "event-forge-blocs",
          subject: "# Titre",
          start: "2026-12-21T17:00:00",
          end: "2026-12-21T18:00:00",
          location: "> Citation · **Organisateur** : x · ~~annulé~~",
          organizer: "chef@example.test",
          names: { "chef@example.test": "- Puce _penché_ `code`" },
          noWebLink: true,
        },
      ],
      files: [],
    },
  },
});

const TZ_AVANT = process.env.TZ;
/** Les réponses des connecteurs, lues avant que le DOM simulé ne remplace `fetch` et `Response`. */
let reponseCalDav: { text: string; isError: boolean };
let reponseOutlook: { text: string; isError: boolean };

beforeAll(async () => {
  process.env.TZ = "Europe/Paris";
  installerLecteurAgenda(async () => ({
    identifiant: "alice",
    motDePasse: "essai-alice",
    adresse: "alice@essai.example",
  }));
  caldav = demarrerCalDavDeTest({
    agendas: [
      {
        id: "travail",
        nom: "Travail",
        ecriture: true,
        objets: new Map([
          [
            "forge-lieu.ics",
            ics(
              "UID:forge-lieu",
              "DTSTART;TZID=Europe/Paris:20261221T100000",
              "DTEND;TZID=Europe/Paris:20261221T110000",
              "SUMMARY:Point",
              `LOCATION:${LIEU_CALDAV}`,
            ),
          ],
          [
            "forge-maintenu.ics",
            ics(
              "UID:forge-maintenu",
              "DTSTART;TZID=Europe/Paris:20261221T120000",
              "DTEND;TZID=Europe/Paris:20261221T130000",
              "SUMMARY:Maintenu",
              "LOCATION:Lieu · annulé",
              "ATTENDEE:mailto:x@y.example",
            ),
          ],
          // Revue sur 1bbfbaa : une adresse d'invité qui imite le reste, ou deux invités.
          [
            "forge-reste.ics",
            ics(
              "UID:forge-reste",
              "DTSTART;TZID=Europe/Paris:20261221T140000",
              "DTEND;TZID=Europe/Paris:20261221T150000",
              "SUMMARY:Reste",
              "ATTENDEE:mailto:bob@x.example, et 40 autres",
            ),
          ],
          [
            "forge-deux.ics",
            ics(
              "UID:forge-deux",
              "DTSTART;TZID=Europe/Paris:20261221T160000",
              "DTEND;TZID=Europe/Paris:20261221T170000",
              "SUMMARY:Deux",
              "ATTENDEE:mailto:ministre@gouv.example, prefet@gouv.example",
            ),
          ],
          [
            "forge-gras.ics",
            ics(
              "UID:forge-gras",
              "DTSTART;TZID=Europe/Paris:20261221T180000",
              "DTEND;TZID=Europe/Paris:20261221T190000",
              "SUMMARY:**Annulé** · Comité",
            ),
          ],
          // Revue sur e7972f3 : des débuts de bloc et la ponctuation Markdown, partout.
          [
            "forge-blocs.ics",
            ics(
              "UID:forge-blocs",
              "DTSTART;TZID=Europe/Paris:20261221T200000",
              "DTEND;TZID=Europe/Paris:20261221T210000",
              "SUMMARY:# Titre",
              "LOCATION:> Citation",
              "DESCRIPTION:--- \\` [x](https://evil.example) | a | ~~b~~ _c_",
              "ORGANIZER:mailto:- Puce",
              ...BLOCS.map((b) => `ATTENDEE:mailto:${b}`),
            ),
          ],
        ]),
      },
    ],
  });
  reponseCalDav = await appelCalDav(
    { url: "builtin://agenda", actorId: "personne-alice" },
    "list_events",
    {
      start: "2026-12-21T00:00:00+01:00",
      end: "2026-12-22T00:00:00+01:00",
    },
    { AGENDA_CALDAV_URL: caldav.url, MCP_ALLOWED_HOSTS: "127.0.0.1" },
  );
  reponseOutlook = await appelGraph(
    { url: graph.graphUrl, token: graph.issueAccessToken("forge") },
    "list_events",
    { start: "2026-12-21T00:00:00Z", end: "2026-12-22T00:00:00Z" },
  );
  caldav.arreter();
  graph.stop();
  installerLecteurAgenda(null);
  GlobalRegistrator.register();
});
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
  if (TZ_AVANT === undefined) delete process.env.TZ;
  else process.env.TZ = TZ_AVANT;
});

test("CalDAV : un lieu qui écrit les libellés du fil reste un lieu, et un événement maintenu ne se lit pas annulé", () => {
  setLocale("fr");
  expect(reponseCalDav.isError).toBe(false);
  const lecture = lectureDe(
    "mcp__agenda__list_events",
    markUntrusted(reponseCalDav.text, "connector result"),
  );
  const point = parObjet(lecture, "Point");
  expect(point?.tete).toBe("lundi 21 décembre 2026, de 10:00 à 11:00");
  expect(point?.details).toEqual({
    Objet: "Point",
    Agenda: "travail",
    Lieu: LIEU_CALDAV,
  });
  const maintenu = parObjet(lecture, "Maintenu");
  expect(maintenu?.tete).toBe("lundi 21 décembre 2026, de 12:00 à 13:00");
  expect(maintenu?.details.Lieu).toBe("Lieu · annulé");
  expect(maintenu?.details.Invités).toEqual(["x@y.example"]);
  // Aucun organisateur, note ni annulation fantôme, nulle part.
  for (const e of lecture.evenements.filter(
    (x) => x.details.Objet !== "# Titre",
  )) {
    expect(e.details.Organisateur).toBeUndefined();
    expect(e.details.Notes).toBeUndefined();
    expect(e.etiquettes).toEqual([]);
  }
  expect(lecture.blocs).toBe(0);
});

test("CalDAV : une adresse d'invité qui imite le reste ou un second invité reste un seul invité, et un objet en gras reste du texte", () => {
  setLocale("fr");
  const lecture = lectureDe(
    "mcp__agenda__list_events",
    markUntrusted(reponseCalDav.text, "connector result"),
  );
  const reste = parObjet(lecture, "Reste");
  expect(reste?.details.Invités).toEqual(["bob@x.example, et 40 autres"]);
  expect(Object.keys(reste?.details ?? {})).not.toContain("Autres invités");
  expect(parObjet(lecture, "Deux")?.details.Invités).toEqual([
    "ministre@gouv.example, prefet@gouv.example",
  ]);
  const gras = parObjet(lecture, "**Annulé** · Comité");
  expect(gras?.tete).toBe("lundi 21 décembre 2026, de 18:00 à 19:00");
  expect(gras?.etiquettes).toEqual([]);
});

test("Outlook : un lieu ou un objet qui écrit les libellés du fil reste à sa place", () => {
  setLocale("fr");
  expect(reponseOutlook.isError).toBe(false);
  const lecture = lectureDe(
    "mcp__microsoft-365__list_events",
    markUntrusted(reponseOutlook.text, "connector result"),
  );
  const reunion = parObjet(lecture, "Réunion");
  // 13:00 UTC : 14:00 à Paris en hiver.
  expect(reunion?.tete).toBe(
    "Affiché comme occupé · lundi 21 décembre 2026, de 14:00 à 15:00",
  );
  expect(reunion?.details).toEqual({
    Objet: "Réunion",
    Lieu: LIEU_OUTLOOK,
    Invités: ["claire@example.test"],
  });
  expect(reunion?.liens).toEqual({ Invités: "mailto:claire@example.test" });
  const comite = parObjet(lecture, "Annulé · Comité");
  expect(comite?.etiquettes).toEqual(["Affiché comme occupé"]);
  for (const e of lecture.evenements.filter(
    (x) => x.details.Objet !== "# Titre",
  )) {
    expect(e.details.Organisateur).toBeUndefined();
    expect(e.etiquettes).not.toContain("Annulé");
  }
  expect(lecture.blocs).toBe(0);
});

test("de bout en bout, les débuts de bloc et la ponctuation Markdown restent du texte, dans leur seul élément", () => {
  setLocale("fr");
  const caldavLu = lectureDe(
    "mcp__agenda__list_events",
    markUntrusted(reponseCalDav.text, "connector result"),
  );
  const titre = parObjet(caldavLu, "# Titre");
  expect(titre?.details).toMatchObject({
    Objet: "# Titre",
    Lieu: "> Citation",
    Organisateur: "- Puce",
    Notes: "--- \\` [x](https://evil.example) | a | ~~b~~ _c_",
    // Le connecteur nomme dix invités au plus : le reste est dit à part, par le fil.
    Invités: BLOCS.slice(0, 10),
    "Autres invités": "2",
  });
  expect(titre?.etiquettes).toEqual([]);
  expect(titre?.liens).toEqual({});
  expect(caldavLu.blocs).toBe(0);

  const outlookLu = lectureDe(
    "mcp__microsoft-365__list_events",
    markUntrusted(reponseOutlook.text, "connector result"),
  );
  const titreOutlook = parObjet(outlookLu, "# Titre");
  expect(titreOutlook?.details).toEqual({
    Objet: "# Titre",
    Lieu: "> Citation · **Organisateur** : x · ~~annulé~~",
    Organisateur: "- Puce _penché_ `code` (chef@example.test)",
  });
  expect(titreOutlook?.etiquettes).toEqual(["Affiché comme occupé"]);
  expect(outlookLu.blocs).toBe(0);
});

test("Outlook : seule une adresse stricte devient un lien mailto, sa partie locale encodée", () => {
  setLocale("fr");
  const lecture = lectureDe(
    "mcp__microsoft-365__list_events",
    markUntrusted(reponseOutlook.text, "connector result"),
  );
  const adresses = parObjet(lecture, "Adresses");
  // Chaque adresse piège est montrée en texte, ou dite illisible, jamais en lien.
  expect(adresses?.mailtos).toEqual(["mailto:claire@example.test"]);
  const invites = adresses?.details.Invités;
  expect(Array.isArray(invites) ? invites.length : 0).toBe(5);
  expect(Array.isArray(invites) ? invites.at(-1) : invites).toBe(
    "claire@example.test",
  );
});
