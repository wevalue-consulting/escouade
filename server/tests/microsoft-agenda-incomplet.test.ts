// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, spyOn, test } from "bun:test";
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
let statutInvites = 200;
const serveur = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const contenu = req.method === "GET" ? agenda : invites;
    return new Response(
      typeof contenu === "string" ? contenu : JSON.stringify(contenu),
      { status: req.method === "GET" ? statut : statutInvites },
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
    { value: [{ ...occupe, subject: 42 }] },
    { value: [], "@odata.count": 1 },
    { value: [], "@odata.nextLink": 42 },
  ]) {
    const slots = await verifier(lecture);
    expect(slots.isError).toBe(true);
    expect(slots.text).not.toContain("→");
    const list = await callTool(connexion, "list_events", fenetre);
    expect(list.isError).toBe(true);
    expect(list.calendarAccessDenied).toBeUndefined();
    expect(list.calendarTimedOut).toBeUndefined();
  }
});

test("les champs descriptifs nuls ne masquent ni la réunion ni les créneaux restants", async () => {
  for (const details of [
    {
      subject: null,
      location: null,
      organizer: null,
      attendees: null,
      webLink: null,
    },
    {
      location: { displayName: null },
      organizer: { emailAddress: null },
      attendees: [{ emailAddress: { name: null, address: destinataire } }],
    },
  ]) {
    agenda = { value: [{ ...occupe, ...details }], "@odata.count": 1 };
    const list = await callTool(connexion, "list_events", fenetre);
    expect(list.isError).toBe(false);
    expect(list.text).toContain("(no title)");
    expect(list.text).toContain("08:30:00");
    const slots = await callTool(connexion, "find_free_slots", {
      ...fenetre,
      durationMinutes: 30,
    });
    expect(slots.isError).toBe(false);
    expect(slots.text).toContain("08:00:00.000Z →");
    expect(slots.text).not.toContain("08:30:00.000Z →");
  }
});

test("une première page permet une liste signalée comme partielle, aucun calcul de disponibilités", async () => {
  const slots = await verifier({
    value: [{ ...occupe, isCancelled: true }],
    "@odata.count": 2,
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
    { value: [{ ...personne, "scheduleItems@odata.count": 1 }] },
    {
      value: [
        {
          ...personne,
          "scheduleItems@odata.nextLink": "https://suite.invalid",
        },
      ],
    },
    { value: [personne], "@odata.count": 2 },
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

test("#1044 : délai après les en-têtes, refus 403 et arrêt du tour restent distincts", async () => {
  for (const cas of ["délai", "refus", "arrêt"]) {
    const tour = new AbortController();
    const delai = new AbortController();
    const horloge = spyOn(AbortSignal, "timeout").mockReturnValue(delai.signal);
    const transport = spyOn(globalThis, "fetch").mockImplementation((async (
      _url: unknown,
      init?: RequestInit,
    ) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"value":['));
          init?.signal?.addEventListener("abort", () =>
            controller.error(init.signal?.reason),
          );
        },
        pull() {
          // L’arrêt peut lui aussi porter le nom TimeoutError.
          const source = cas === "arrêt" ? tour : delai;
          source.abort(new DOMException("Délai", "TimeoutError"));
        },
      });
      return new Response(body, { status: cas === "refus" ? 403 : 200 });
    }) as typeof fetch);
    try {
      const result = await callTool(
        { ...connexion, signal: tour.signal },
        "list_events",
        fenetre,
      );
      expect(horloge.mock.calls).toEqual([[30_000]]);
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.calendarTimedOut).toBe(cas === "délai" ? true : undefined);
      expect(result.calendarAccessDenied).toBe(
        cas === "refus" ? true : undefined,
      );
      if (cas === "arrêt") {
        expect(result.text).toContain("arrêté");
        expect(result.note).toBeUndefined();
      } else {
        expect(result.note).toContain("Ne suppose aucun créneau libre");
        expect(result.note).toContain("une seule question utile");
      }
    } finally {
      transport.mockRestore();
      horloge.mockRestore();
    }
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
  expect(slots.text).not.toContain("→");
  expect(slots.text).toContain("Do not propose a time");
  expect(slots.text).toContain("Free/busy unknown for: marc@atlas.test");
});

test("une lecture HTTP partielle avec du JSON valide ne prouve aucune disponibilité", async () => {
  try {
    statut = 206;
    expect((await verifier(vide)).isError).toBe(true);
    expect((await callTool(connexion, "list_events", fenetre)).isError).toBe(
      true,
    );
    statut = 200;
    statutInvites = 206;
    expect(
      (
        await verifier(vide, {
          value: [{ scheduleId: destinataire, scheduleItems: [] }],
        })
      ).isError,
    ).toBe(true);
  } finally {
    statut = statutInvites = 200;
  }
});

test("l'erreur explicite reste associée à la personne quand ses données sont nulles", async () => {
  const result = await verifier(vide, {
    value: [
      {
        scheduleId: destinataire,
        scheduleItems: null,
        availabilityView: null,
        error: { message: "inconnu" },
      },
    ],
  });
  expect(result.text).toContain("Free/busy unknown for: marc@atlas.test");
});

test("la synthèse par demi-heure ne doit pas masquer une occupation absente du détail", async () => {
  for (const availabilityView of [
    "01",
    "02",
    "03",
    "20",
    "",
    "0",
    "000",
    "0x",
    null,
  ]) {
    const result = await verifier(vide, {
      value: [
        { scheduleId: destinataire, availabilityView, scheduleItems: [] },
      ],
    });
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain("→");
  }
  const reunion = {
    scheduleId: destinataire,
    scheduleItems: [{ ...occupe, status: "busy" }],
  };
  // La réunion commence à 08 h 30. Elle n'explique pas une occupation à 08 h.
  expect(
    (await verifier(vide, { value: [{ ...reunion, availabilityView: "22" }] }))
      .isError,
  ).toBe(true);
  const reponse = await verifier(vide, {
    value: [{ ...reunion, availabilityView: "02" }],
  });
  expect(reponse.isError).toBe(false);
  expect(reponse.text).not.toContain("→");
  const libre = await verifier(vide, {
    value: [{ ...reunion, scheduleItems: [], availabilityView: "00" }],
  });
  expect(libre.text).toContain("08:00:00.000Z →");
});

test("chaque occupation annoncée doit correspondre au statut du détail de cette personne", async () => {
  agenda = vide;
  async function verifierStatuts(
    availabilityView: string,
    ...statuts: string[]
  ) {
    const scheduleItems = statuts.map((status) => ({
      start: date("08:20:00"),
      end: date("08:25:00"),
      status,
    }));
    invites = {
      value: [{ scheduleId: destinataire, availabilityView, scheduleItems }],
    };
    return callTool(connexion, "find_free_slots", {
      ...fenetre,
      attendees: [destinataire],
      durationMinutes: 15,
    });
  }
  for (const status of [
    "workingElsewhere",
    "tentative",
    "oof",
    "unknown",
    "free",
  ]) {
    const slots = await verifierStatuts("20", status);
    expect(slots.isError).toBe(true);
    expect(slots.text).not.toContain("→");
  }
  for (const [view, status] of [
    ["00", "workingElsewhere"],
    ["10", "tentative"],
    ["20", "busy"],
    ["30", "oof"],
  ]) {
    const slots = await verifierStatuts(view, status);
    expect(slots.isError).toBe(false);
    expect(slots.text).toContain("08:00:00.000Z →");
  }
  const simultanes = await verifierStatuts(
    "20",
    "workingElsewhere",
    "tentative",
    "busy",
  );
  expect(simultanes.isError).toBe(false);
  expect(simultanes.text).toContain("08:00:00.000Z →");
});

test("un statut nul ne libère pas l'intervalle et ne masque pas les autres horaires", async () => {
  for (const champ of [{ showAs: null }, { isCancelled: null }]) {
    agenda = { value: [{ ...occupe, ...champ }] };
    const liste = await callTool(connexion, "list_events", fenetre);
    expect(liste.isError).toBe(false);
    expect(liste.text).toContain("08:30:00");
    const slots = await callTool(connexion, "find_free_slots", {
      ...fenetre,
      durationMinutes: 30,
    });
    expect(slots.text).toContain("08:00:00.000Z →");
    expect(slots.text).not.toContain("08:30:00.000Z →");
  }
});

test("les statuts de Graph avec majuscule et le statut nul restent bloquants", async () => {
  agenda = vide;
  for (const [status, availabilityView] of [
    ["Busy", "02"],
    ["Tentative", "01"],
    ["Oof", "03"],
    [null, undefined],
  ]) {
    const personne = {
      scheduleId: destinataire,
      scheduleItems: [{ ...occupe, status }],
    };
    invites = { value: [{ ...personne, availabilityView }] };
    const slots = await callTool(connexion, "find_free_slots", {
      ...fenetre,
      attendees: [destinataire],
      durationMinutes: 30,
    });
    expect(slots.text).toContain("08:00:00.000Z →");
    expect(slots.text).not.toContain("08:30:00.000Z →");
    const contradictoire = await verifier(vide, {
      value: [
        { ...personne, availabilityView: status === "Busy" ? "01" : "02" },
      ],
    });
    expect(contradictoire.isError).toBe(true);
  }
});

test("une liste incomplète garde le rang demandé de la personne en erreur, sans adresse", async () => {
  const refus = {
    scheduleId: destinataire.toUpperCase(),
    error: { message: "texte externe" },
  };
  const manquant = "lea@atlas.test";
  const illisible = {
    scheduleId: manquant,
    scheduleItems: [{ start: occupe.start }],
  };
  for (const reponse of [
    { value: [refus] },
    { value: [refus], "@odata.count": 2 },
    { value: [refus, illisible] },
    { value: [illisible, refus] },
    { value: [illisible, refus, refus] },
    {
      value: [illisible, { ...refus, scheduleId: "inconnu@atlas.test" }, refus],
    },
  ]) {
    const result = await verifier(vide, reponse, [manquant, destinataire]);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("attendee #2");
    expect(result.text.match(/attendee #\d+/g)).toEqual(["attendee #2"]);
    expect(result.text).not.toContain("→");
    expect(result.text).not.toContain("@");
    expect(result.text).not.toContain("texte externe");
  }
});

test("deux erreurs pour le même invité ne le font apparaître qu'une fois", async () => {
  const refus = {
    scheduleId: destinataire,
    error: { message: "texte externe" },
  };
  const result = await verifier(vide, { value: [refus, refus] }, [
    destinataire,
  ]);
  expect(result.isError).toBe(true);
  expect(result.text.match(/attendee #\d+/g)).toEqual(["attendee #1"]);
  expect(result.text).not.toContain("texte externe");
  expect(result.text).not.toContain("@");
  expect(result.text).not.toContain("→");
});

test("une autre période ne prouve aucune disponibilité, un chevauchement reste valable", async () => {
  const avant = { start: date("07:00:00"), end: date("07:45:00") };
  const apres = { start: date("09:15:00"), end: date("10:00:00") };
  for (const horaire of [avant, apres]) {
    expect((await verifier({ value: [horaire] })).isError).toBe(true);
    expect((await callTool(connexion, "list_events", fenetre)).isError).toBe(
      true,
    );
    const reponse = await verifier(vide, {
      value: [{ scheduleId: destinataire, scheduleItems: [horaire] }],
    });
    expect(reponse.isError).toBe(true);
  }
  const chevauche = { start: avant.start, end: apres.end };
  const inclus = await verifier({ value: [chevauche] });
  expect(inclus.isError).toBe(false);
  expect(inclus.text).not.toContain("→");
});

test("une fin après la demi-heure, même de moins d'une milliseconde, la bloque", async () => {
  for (const fraction of ["0000000", "0000001"]) {
    const reunion = {
      start: date("08:00:00"),
      end: date(`08:30:00.${fraction}`),
    };
    for (const invite of [false, true]) {
      agenda = invite ? vide : { value: [reunion] };
      invites = {
        value: [{ scheduleId: destinataire, scheduleItems: [reunion] }],
      };
      const slots = await callTool(connexion, "find_free_slots", {
        ...fenetre,
        durationMinutes: 30,
        attendees: invite ? [destinataire] : [],
      });
      expect(slots.isError).toBe(false);
      expect(slots.text.includes("08:30:00.000Z →")).toBe(
        fraction === "0000000",
      );
    }
  }
});

test("seul le statut exact free libère une occurrence, même avec une synthèse à zéro", async () => {
  for (const status of ["free", "Free", "FREE"]) {
    const personnel = await verifier({
      value: [{ ...occupe, showAs: status }],
    });
    const invite = await verifier(vide, {
      value: [
        {
          scheduleId: destinataire,
          availabilityView: "00",
          scheduleItems: [{ ...occupe, status }],
        },
      ],
    });
    for (const result of [personnel, invite]) {
      expect(result.isError).toBe(false);
      expect(result.text.includes("→")).toBe(status === "free");
    }
  }
});
