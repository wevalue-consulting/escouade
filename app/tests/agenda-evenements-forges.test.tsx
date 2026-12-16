// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { installerLecteurAgenda } from "../../server/src/plugins/agenda-coffre";
import { callTool as appelCalDav } from "../../server/src/plugins/caldav";
import { callTool as appelGraph } from "../../server/src/plugins/microsoft-graph";
import { markUntrusted } from "../../server/src/untrusted-content";
import {
  demarrerCalDavDeTest,
  type ServeurCalDavDeTest,
} from "../../server/tests/support/caldav-de-test";
import { startFakeMicrosoft } from "../../server/tests/support/fake-microsoft";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import { setLocale } from "../src/lib/i18n";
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

/**
 * Un événement tel que le DOM le montre : sa tête, puis ses détails (« Libellé : valeur »), et, pour
 * un détail qui est une liste (« Invités »), ses valeurs, une par élément.
 */
type Evenement = {
  tete: string;
  details: string[];
  listes: Record<string, string[]>;
};

/** Le texte d'un élément, sans celui de ses listes imbriquées. */
function texteSeul(li: Element): string {
  const copie = li.cloneNode(true) as HTMLElement;
  for (const liste of Array.from(copie.querySelectorAll("ul, ol")))
    liste.remove();
  return (copie.textContent ?? "").trim();
}

/** Les événements tels que le DOM les montre : la tête de chaque élément, puis ses détails. */
function elementsDe(name: string, reponse: string): Evenement[] {
  const vue = render(
    <QueryClientProvider client={new QueryClient()}>
      <ServerToolLine args="{}" name={name} result={reponse} />
    </QueryClientProvider>,
  );
  const elements = Array.from(vue.container.querySelectorAll("li"))
    .filter((li) => !li.parentElement?.closest("li"))
    .map((li) => {
      const details = Array.from(li.querySelectorAll(":scope > ul > li"));
      const listes: Record<string, string[]> = {};
      for (const d of details) {
        const valeurs = Array.from(d.querySelectorAll(":scope > ul > li"));
        if (valeurs.length)
          listes[texteSeul(d).replace(/ :$/, "")] = valeurs.map(texteSeul);
      }
      return { tete: texteSeul(li), details: details.map(texteSeul), listes };
    });
  vue.unmount();
  return elements;
}

/** Le détail sous ce libellé, ou undefined. */
const detail = (e: Evenement | undefined, libelle: string) =>
  e?.details.find((d) => d.startsWith(`${libelle} : `));

test("CalDAV : un lieu qui écrit les libellés du fil reste un lieu, et un événement maintenu ne se lit pas annulé", () => {
  setLocale("fr");
  const r = reponseCalDav;
  expect(r.isError).toBe(false);
  const elements = elementsDe(
    "mcp__agenda__list_events",
    markUntrusted(r.text, "connector result"),
  );
  const point = elements.find((e) => detail(e, "Objet") === "Objet : Point");
  expect(point?.details).toEqual([
    "Objet : Point",
    "Agenda : travail",
    `Lieu : ${LIEU_CALDAV}`,
  ]);
  expect(point?.tete).toBe("lundi 21 décembre 2026, de 10:00 à 11:00");

  const maintenu = elements.find(
    (e) => detail(e, "Objet") === "Objet : Maintenu",
  );
  expect(maintenu?.tete).toBe("lundi 21 décembre 2026, de 12:00 à 13:00");
  expect(maintenu?.tete).not.toContain("Annulé");
  expect(detail(maintenu, "Lieu")).toBe("Lieu : Lieu · annulé");
  expect(maintenu?.listes.Invités).toEqual(["x@y.example"]);

  // Aucun organisateur ni note fantôme, nulle part.
  for (const e of elements) {
    expect(detail(e, "Organisateur")).toBeUndefined();
    expect(detail(e, "Notes")).toBeUndefined();
    expect(e.tete).not.toContain("Annulé");
  }
});

test("CalDAV : une adresse d'invité qui imite le reste ou un second invité reste un seul invité", () => {
  setLocale("fr");
  const elements = elementsDe(
    "mcp__agenda__list_events",
    markUntrusted(reponseCalDav.text, "connector result"),
  );
  const reste = elements.find((e) => detail(e, "Objet") === "Objet : Reste");
  expect(reste?.listes.Invités).toEqual(["bob@x.example, et 40 autres"]);
  expect(detail(reste, "Autres invités")).toBeUndefined();
  const deux = elements.find((e) => detail(e, "Objet") === "Objet : Deux");
  expect(deux?.listes.Invités).toEqual([
    "ministre@gouv.example, prefet@gouv.example",
  ]);
  // Un objet en gras ne prend pas le style des étiquettes de tête.
  const gras = elements.find((e) =>
    e.details.includes("Objet : **Annulé** · Comité"),
  );
  expect(gras?.tete).toBe("lundi 21 décembre 2026, de 18:00 à 19:00");
});

test("Outlook : un lieu ou un objet qui écrit les libellés du fil reste à sa place", () => {
  setLocale("fr");
  const r = reponseOutlook;
  expect(r.isError).toBe(false);
  const elements = elementsDe(
    "mcp__microsoft-365__list_events",
    markUntrusted(r.text, "connector result"),
  );
  const reunion = elements.find(
    (e) => detail(e, "Objet") === "Objet : Réunion",
  );
  // 13:00 UTC : 14:00 à Paris en hiver.
  expect(reunion?.tete).toBe(
    "Affiché comme occupé · lundi 21 décembre 2026, de 14:00 à 15:00",
  );
  expect(reunion?.details).toEqual([
    "Objet : Réunion",
    `Lieu : ${LIEU_OUTLOOK}`,
    "Invités :",
  ]);
  const comite = elements.find((e) =>
    e.details.includes("Objet : Annulé · Comité"),
  );
  expect(comite?.tete).toBe(
    "Affiché comme occupé · lundi 21 décembre 2026, de 16:00 à 17:00",
  );
  for (const e of elements) {
    expect(detail(e, "Organisateur")).toBeUndefined();
    expect(e.tete).not.toContain("Annulé");
  }
});
