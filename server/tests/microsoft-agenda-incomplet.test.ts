// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import { callTool } from "../src/plugins/microsoft-graph";

// #1121 : succès HTTP et résultat de lecture sont deux choses distinctes.
const vide = { value: [] };
const destinataire = "marc@atlas.test";
const date = (hour: string) => ({
  dateTime: `2026-12-07T${hour}`,
  timeZone: "UTC",
});
const occupe = {
  start: date("08:30:00.0000000"),
  end: date("09:30:00"),
  showAs: "busy",
};
const fenetre = {
  start: "2026-12-07T08:00:00Z",
  end: "2026-12-07T09:00:00Z",
  durationMinutes: 60,
};
let agenda: unknown = vide;
let invites: unknown = vide;
let statut = 200;
const serveur = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const contenu = req.method === "GET" ? agenda : invites;
    return new Response(
      typeof contenu === "string" ? contenu : JSON.stringify(contenu),
      { status: statut },
    );
  },
});
afterAll(() => serveur.stop(true));
const connexion = { url: `http://127.0.0.1:${serveur.port}`, token: "fictif" };

async function verifier(
  lecture: unknown,
  personnes?: unknown,
  adresses = [destinataire],
) {
  agenda = lecture;
  invites = personnes;
  return callTool(connexion, "find_free_slots", {
    ...fenetre,
    attendees: personnes === undefined ? [] : adresses,
  });
}

test("un agenda tronqué, inexploitable ou sans dates fiables ne signifie jamais libre", async () => {
  for (const lecture of [
    "{",
    "",
    null,
    {},
    { value: null },
    { value: {} },
    { value: [null] },
    { value: [{ ...occupe, end: undefined }] },
    { value: [{ ...occupe, end: occupe.start }] },
    { value: [{ ...occupe, end: date("07:00:00") }] },
    { value: [{ ...occupe, start: date("08:75:00") }] },
    { value: [{ ...occupe, start: { dateTime: "2026-02-31T08:00:00" } }] },
    { value: [{ ...occupe, isCancelled: "false" }] },
    {
      value: [
        {
          ...occupe,
          start: { ...occupe.start, timeZone: "Pacific Standard Time" },
        },
      ],
    },
    { value: [{ ...occupe, attendees: {} }] },
    { value: [], "@odata.nextLink": 42 },
  ]) {
    const slots = await verifier(lecture);
    expect(slots.isError).toBe(true);
    expect(slots.text).not.toContain("→");
    const list = await callTool(connexion, "list_events", fenetre);
    expect(list.isError).toBe(true);
    expect(list.calendarAccessDenied).toBeUndefined();
  }
});

test("une première page permet une liste signalée comme partielle, aucun calcul de disponibilités", async () => {
  const slots = await verifier({
    value: [{ ...occupe, isCancelled: true }],
    "@odata.nextLink": "https://suite.invalid",
  });
  expect(slots.isError).toBe(true);
  expect(slots.text).not.toContain("→");
  const list = await callTool(connexion, "list_events", fenetre);
  expect(list.isError).toBe(false);
  expect(list.text).toContain("more events");
  expect(list.text).not.toContain("suite.invalid");
});

test("ne pas inventer la disponibilité d'un invité omis ou mal lu", async () => {
  const personne = { scheduleId: destinataire, scheduleItems: [] };
  for (const reponse of [
    "{",
    null,
    {},
    vide,
    { value: [null] },
    { value: [personne, personne] },
    { value: [{ scheduleId: destinataire }] },
    { value: [{ ...personne, scheduleId: "autre@atlas.test" }] },
    { value: [{ ...personne, scheduleItems: [{ start: occupe.start }] }] },
    { value: [{ ...personne, scheduleItems: [null] }] },
    { value: [personne], "@odata.nextLink": "https://suite.invalid" },
  ]) {
    const slots = await verifier(vide, reponse);
    expect(slots.isError).toBe(true);
    expect(slots.text).not.toContain("→");
    expect(slots.text).not.toContain("autre@");
  }
  expect(
    (
      await verifier(vide, { value: [personne] }, [
        destinataire,
        "lea@atlas.test",
      ])
    ).isError,
  ).toBe(true);
});

test("liste vide confirmée, annulation et rendez-vous marqué libre", async () => {
  for (const lecture of [
    vide,
    { value: [{ ...occupe, isCancelled: true }] },
    { value: [{ ...occupe, showAs: "free" }] },
  ]) {
    const slots = await verifier(lecture, {
      value: [{ scheduleId: destinataire.toUpperCase(), scheduleItems: [] }],
    });
    expect(slots.isError).toBe(false);
    expect(slots.text).toContain("08:00:00.000Z →");
    expect((await callTool(connexion, "list_events", fenetre)).isError).toBe(
      false,
    );
  }
  expect((await verifier({ value: [occupe] })).text).not.toContain("→");
  expect(
    (
      await verifier(vide, {
        value: [
          {
            scheduleId: destinataire,
            scheduleItems: [{ ...occupe, status: "tentative" }],
          },
        ],
      })
    ).text,
  ).not.toContain("→");
});

test("le contrat du refus Graph ne s'étend pas aux erreurs de lecture", async () => {
  try {
    for (const status of [403, 503]) {
      statut = status;
      agenda = "{";
      const list = await callTool(connexion, "list_events", fenetre);
      expect(list.isError).toBe(true);
      expect(list.calendarAccessDenied).toBe(status === 403 ? true : undefined);
    }
  } finally {
    statut = 200;
  }
});

test("une erreur non attribuable ne suffit pas à confirmer un créneau", async () => {
  const slots = await verifier(vide, {
    value: [
      { scheduleId: "autre@atlas.test", error: { message: "indisponible" } },
    ],
  });
  expect(slots.text).toContain("Free/busy unknown for: (someone)");
  expect(slots.text).not.toContain("autre@");
  expect(slots.text).not.toContain("→");
});
test("une indisponibilité explicite est distincte d'un calendrier vide", async () => {
  const slots = await verifier(vide, {
    value: [{ scheduleId: destinataire, error: { message: "indisponible" } }],
  });
  expect(slots.text).toContain("only the calendars that could be checked");
  expect(slots.text).toContain("Free/busy unknown for: marc@atlas.test");
});
