// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CALDAV,
  child,
  DAV,
  found,
  hrefIn,
  multistatus,
  parseXml,
} from "../src/plugins/caldav-xml";
import { lireObjet } from "../src/plugins/caldav-ics";

/**
 * #1051 : le XML de WebDAV lu par espace de noms, quels que soient les préfixes. Les réponses de
 * Radicale 3.9 sont celles enregistrées le 14 décembre 2026 (`fixtures/caldav/radicale-reponses`) ;
 * celles de SabreDAV (Calendars) et d'OX sont écrites d'après leurs formes publiées.
 */

const enregistree = (nom: string) =>
  readFileSync(
    join(import.meta.dir, "fixtures/caldav/radicale-reponses", nom),
    "utf8",
  );

describe("les réponses enregistrées de Radicale (espace par défaut, préfixe C:)", () => {
  test("le principal et le dossier des agendas", () => {
    const [principal] = multistatus(enregistree("principal.xml")) ?? [];
    expect(
      principal && hrefIn(found(principal, DAV, "current-user-principal")),
    ).toBe("/alice/");
    const [dossier] = multistatus(enregistree("dossier.xml")) ?? [];
    expect(dossier && hrefIn(found(dossier, CALDAV, "calendar-home-set"))).toBe(
      "/alice/",
    );
  });

  test("les agendas, leurs droits, et une propriété absente (404) qui ne compte pas", () => {
    const reponses = multistatus(enregistree("agendas.xml")) ?? [];
    expect(reponses.map((r) => r.href)).toEqual([
      "/alice/",
      "/alice/service/",
      "/alice/travail/",
    ]);
    const racine = reponses[0];
    expect(racine && found(racine, DAV, "displayname")).toBeUndefined();
    const service = reponses[1];
    const privileges =
      service && found(service, DAV, "current-user-privilege-set");
    const noms = privileges?.children.flatMap((p) =>
      p.children.map((c) => `${c.ns}${c.name}`),
    );
    expect(noms).toEqual(["DAV:read", `${CALDAV}read-free-busy`]);
    expect(
      service && child(found(service, DAV, "resourcetype"), CALDAV, "calendar"),
    ).toBeDefined();
  });

  test("les événements : le texte iCalendar intact, entités décodées", () => {
    const [objet] = multistatus(enregistree("evenements-travail.xml")) ?? [];
    const ics = objet && found(objet, CALDAV, "calendar-data")?.text;
    expect(ics).toContain("SUMMARY:Point d'équipe hebdomadaire");
    const lu = lireObjet(
      ics ?? "",
      Date.UTC(2026, 9, 19),
      Date.UTC(2026, 10, 17),
      "Europe/Paris",
    );
    expect(lu?.occurrences.length).toBe(4);
  });
});

describe("les autres écritures du même XML", () => {
  test("SabreDAV : préfixes d: et cal:, calendar-data en CDATA", () => {
    const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:cal="urn:ietf:params:xml:ns:caldav">
 <d:response><d:href>/dav/calendars/alice/travail/a.ics</d:href>
  <d:propstat><d:prop><d:getetag>"1"</d:getetag><cal:calendar-data><![CDATA[BEGIN:VCALENDAR
SUMMARY:R&D <budget>
END:VCALENDAR]]></cal:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
 </d:response>
</d:multistatus>`;
    const [r] = multistatus(xml) ?? [];
    expect(r?.href).toBe("/dav/calendars/alice/travail/a.ics");
    expect(r && found(r, CALDAV, "calendar-data")?.text).toContain(
      "SUMMARY:R&D <budget>",
    );
  });

  test("OX : préfixe D: majuscule, espaces redéclarés plus bas", () => {
    const xml = `<D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/caldav/</D:href><D:propstat><D:prop><D:current-user-principal><D:href>/dav/principals/users/12/</D:href></D:current-user-principal><x:calendar-home-set xmlns:x="urn:ietf:params:xml:ns:caldav"><D:href>/dav/caldav/</D:href></x:calendar-home-set></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;
    const [r] = multistatus(xml) ?? [];
    expect(r && hrefIn(found(r, DAV, "current-user-principal"))).toBe(
      "/dav/principals/users/12/",
    );
    expect(r && hrefIn(found(r, CALDAV, "calendar-home-set"))).toBe(
      "/dav/caldav/",
    );
  });

  test("un préfixe inconnu ne se fait passer pour aucun espace ; un corps qui n'est pas un multistatus est refusé", () => {
    const xml = `<D:multistatus xmlns:D="DAV:"><D:response><D:href>/x/</D:href><D:propstat><D:prop><Z:current-user-principal><D:href>/pirate/</D:href></Z:current-user-principal></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;
    const [r] = multistatus(xml) ?? [];
    expect(r && found(r, DAV, "current-user-principal")).toBeUndefined();
    expect(multistatus("<html><body>Erreur</body></html>")).toBeNull();
    expect(multistatus("")).toBeNull();
    expect(parseXml("<a xmlns='urn:x'><b/></a>")?.ns).toBe("urn:x");
  });

  test("une profondeur démesurée est refusée", () => {
    const profond = `${"<a>".repeat(200)}${"</a>".repeat(200)}`;
    expect(parseXml(profond)).toBeNull();
  });
});
