// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { eventDetailsFr } from "@openbot/shared/microsoft-event";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { callTool, readBeforeApproval } from "../src/plugins/microsoft-graph";
import { startFakeMicrosoft } from "./support/fake-microsoft";

/**
 * L'heure d'une invitation Outlook (`create_event`) est celle que la carte montre, dans le fuseau de
 * la personne. La carte lit l'heure et le décalage tels que le modèle les écrit
 * (`eventTime`, `shared/microsoft-event.ts`) ; Graph reçoit l'instant, et Outlook le montre dans le
 * fuseau de la personne. Un décalage qui n'est pas celui de ce fuseau à cette date (l'heure d'hiver
 * pour une date d'été, ou `Z` pour une heure de Paris) faisait valider « 14:00 » et inscrire 15 h.
 * L'agenda CalDAV refusait déjà ce cas (`ecritureDe`, `caldav.ts`).
 *
 * L'horloge est fixée, et le fuseau du serveur aussi (`TZ`) : rien ne doit en dépendre.
 */

const fake = startFakeMicrosoft({
  mailboxes: { zoe: { messages: [], events: [], files: [] } },
});
const zoe = { url: fake.graphUrl, token: fake.issueAccessToken("zoe") };
const tzAvant = process.env.TZ;

afterEach(() => {
  setSystemTime();
  if (tzAvant === undefined) delete process.env.TZ;
  else process.env.TZ = tzAvant;
});
afterAll(() => fake.stop());

/** Un appel fait dans le tour d'une personne dont le navigateur dit le fuseau. */
const dansLeTour = <T>(zone: string | undefined, appel: () => Promise<T>) =>
  withApprovalContext(
    {
      runId: "run_1",
      threadId: "thread_1",
      toolCallId: "call_1",
      toolName: "create_event",
      args: {},
      messages: [],
      state: {},
      context: [],
      forwardedProps: zone ? { openbotTimeZone: zone } : {},
    },
    appel,
  );

const invitation = (start: string, end: string) => ({
  subject: "Rendu du rapport",
  start,
  end,
  attendees: ["directrice@example.test"],
});

describe("l'heure d'une invitation Outlook, dans le fuseau de la personne", () => {
  for (const tzServeur of ["UTC", "America/New_York"]) {
    test(`un décalage d'hiver pour une date d'été est refusé avant la carte (serveur en ${tzServeur})`, async () => {
      process.env.TZ = tzServeur;
      setSystemTime(new Date("2027-03-20T10:00:00Z"));
      // « le 3 avril à 14 h » : à Paris, le 3 avril 2027 est en heure d'été (+02:00).
      const args = invitation(
        "2027-04-03T14:00:00+01:00",
        "2027-04-03T15:00:00+01:00",
      );
      // Ce que la carte aurait montré : 14:00, alors qu'Outlook aurait inscrit 15 h à Paris.
      expect(eventDetailsFr(args).find((l) => l.label === "Début")?.value).toBe(
        "samedi 3 avril 2027 à 14:00 (UTC+01:00)",
      );
      const avant = await dansLeTour("Europe/Paris", () =>
        readBeforeApproval("create_event", args),
      );
      expect(avant).toEqual({
        refusal:
          "start is written with a UTC offset that is not the person's (Europe/Paris) on that date (+02:00): as written, it is 2027-04-03T15:00+02:00 there, which is what Outlook would show them. Write the time with +02:00, keeping the time of day the person gave; if the time came from a tool in UTC, write 2027-04-03T15:00+02:00. If the person named another time zone, convert the time into theirs.",
      });
      // Même refus à l'écriture : rien n'est créé.
      const avantEcriture = fake.createdEvents.length;
      const cree = await dansLeTour("Europe/Paris", () =>
        callTool(zoe, "create_event", args),
      );
      expect(cree.isError).toBe(true);
      expect(cree.text).toContain("not the person's (Europe/Paris)");
      expect(fake.createdEvents.length).toBe(avantEcriture);
    });
  }

  test("une heure en UTC (`Z`) pour une personne à Paris est refusée, l'heure de Paris donnée", async () => {
    process.env.TZ = "UTC";
    setSystemTime(new Date("2026-12-30T17:00:00Z"));
    // Passage d'année : « le 2 à 9 h », écrit comme une heure UTC.
    const refus = await dansLeTour("Europe/Paris", () =>
      readBeforeApproval(
        "create_event",
        invitation("2027-01-02T09:00:00Z", "2027-01-02T09:30:00Z"),
      ),
    );
    expect(refus && "refusal" in refus ? refus.refusal : "").toContain(
      "write 2027-01-02T10:00+01:00",
    );
  });

  test("le décalage du fuseau de la personne passe, et Graph reçoit l'instant montré", async () => {
    process.env.TZ = "America/New_York";
    setSystemTime(new Date("2027-03-20T10:00:00Z"));
    const args = invitation(
      "2027-04-03T14:00:00+02:00",
      "2027-04-03T15:00:00+02:00",
    );
    const carte = await dansLeTour("Europe/Paris", () =>
      readBeforeApproval("create_event", args),
    );
    expect(carte).toBeNull();
    const cree = await dansLeTour("Europe/Paris", () =>
      callTool(zoe, "create_event", args),
    );
    expect(cree.isError).toBe(false);
    expect(fake.createdEvents.at(-1)?.body).toMatchObject({
      start: { dateTime: "2027-04-03T12:00:00", timeZone: "UTC" },
      end: { dateTime: "2027-04-03T13:00:00", timeZone: "UTC" },
    });
    // Le jour du passage à l'heure d'été : 1 h 30 est encore en +01:00, 3 h 30 déjà en +02:00.
    for (const [start, end] of [
      ["2027-03-28T01:30:00+01:00", "2027-03-28T01:45:00+01:00"],
      ["2027-03-28T03:30:00+02:00", "2027-03-28T03:45:00+02:00"],
    ] as const)
      expect(
        await dansLeTour("Europe/Paris", () =>
          readBeforeApproval("create_event", invitation(start, end)),
        ),
      ).toBeNull();
  });

  test("la fin est vérifiée aussi : une réunion qui enjambe le changement d'heure", async () => {
    process.env.TZ = "UTC";
    // Du samedi 30 octobre 2027 au dimanche 31 : l'heure d'hiver revient le 31 à 3 h.
    const refus = await dansLeTour("Europe/Paris", () =>
      readBeforeApproval(
        "create_event",
        invitation("2027-10-30T22:00:00+02:00", "2027-10-31T10:00:00+02:00"),
      ),
    );
    expect(refus && "refusal" in refus ? refus.refusal : "").toStartWith(
      "end is written with a UTC offset that is not the person's (Europe/Paris) on that date (+01:00)",
    );
  });

  test("sans fuseau dit par le tour, l'heure écrite reste acceptée telle quelle", async () => {
    process.env.TZ = "UTC";
    setSystemTime(new Date("2027-03-20T10:00:00Z"));
    const args = invitation(
      "2027-04-03T14:00:00+01:00",
      "2027-04-03T15:00:00+01:00",
    );
    for (const zone of [undefined, "Mars/Olympus_Mons"])
      expect(
        await dansLeTour(zone, () => readBeforeApproval("create_event", args)),
      ).toBeNull();
    // Hors de tout tour non plus.
    expect(await readBeforeApproval("create_event", args)).toBeNull();
  });
});
