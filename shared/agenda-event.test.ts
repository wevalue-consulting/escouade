// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { AGENDA_INVITATION, AGENDA_REMINDER } from "./agenda-event";
import { appToolName, approvalDetails } from "./tool-name";

// #1051 : la carte de l'agenda CalDAV suit les règles de #1087 : en français, dans l'ordre, les heures
// avec leur décalage écrit, sans conversion dans le fuseau du navigateur.

test("le rappel et l'invitation sont nommés pour ce qu'ils font", () => {
  expect(appToolName("agenda", "create_reminder", "fr").label).toBe(
    "Inscrire un rappel dans votre agenda",
  );
  expect(appToolName("agenda", "create_invitation", "fr").label).toBe(
    "Créer une invitation",
  );
});

test("la carte d'une invitation : agenda, objet, invités, début, fin, lieu, description", () => {
  const lignes = approvalDetails(
    {
      description: "Ordre du jour joint",
      end: "2026-12-22T11:30:00+01:00",
      start: "2026-12-22T11:00:00+01:00",
      location: "Salle Jean Moulin",
      attendees: ["bruno@essai.example", "claire@essai.example"],
      title: "Point sur le marché",
      calendar: "travail",
    },
    "fr",
    AGENDA_INVITATION,
  );
  expect(lignes).toEqual([
    { label: "Agenda", value: "travail" },
    { label: "Objet", value: "Point sur le marché" },
    { label: "Invités", value: "bruno@essai.example\nclaire@essai.example" },
    { label: "Début", value: "mardi 22 décembre 2026 à 11:00 (UTC+01:00)" },
    { label: "Fin", value: "mardi 22 décembre 2026 à 11:30 (UTC+01:00)" },
    { label: "Lieu", value: "Salle Jean Moulin" },
    { label: "Description", value: "Ordre du jour joint" },
  ]);
});

test("la carte d'un rappel n'a pas de ligne d'invités ; un chevauchement accepté se lit", () => {
  const lignes = approvalDetails(
    {
      calendar: "travail",
      title: "Rendre l'avis",
      start: "2026-07-01T09:00:00+02:00",
      end: "2026-07-01T09:30:00+02:00",
      overlapAccepted: true,
      inconnu: "x",
      checkCalendars: ["collegue", "salle-12"],
    },
    "fr",
    AGENDA_REMINDER,
  );
  expect(lignes.map((l) => l.label)).toEqual([
    "Agenda",
    "Objet",
    "Début",
    "Fin",
    "Disponibilités aussi consultées",
    "Chevauchement accepté",
    "Autre champ « inconnu »",
  ]);
  expect(lignes[2]?.value).toBe("mercredi 1 juillet 2026 à 09:00 (UTC+02:00)");
  // #1330 : les agendas d'un collègue ou d'une salle, un par ligne.
  expect(lignes[4]?.value).toBe("collegue\nsalle-12");
  expect(lignes[5]?.value).toBe("Oui");
});
