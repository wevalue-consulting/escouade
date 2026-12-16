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
import { callTool, readBeforeApproval } from "../src/plugins/microsoft-graph";
import { startFakeMicrosoft } from "./support/fake-microsoft";

/**
 * Une invitation Outlook (`create_event`) invite chaque personne une fois. Le collègue IA recopie
 * les invités d'une transcription, d'un courriel ou de `list_events` : la même adresse peut y venir
 * deux fois, écrite avec d'autres majuscules (`Directrice@Example.test`, `directrice@example.test`).
 * Une adresse ne distingue pas les majuscules de son domaine, et Exchange ne les distingue pas non
 * plus dans la partie locale. L'agenda CalDAV gardait déjà chaque invité une fois (`ecritureDe`,
 * `caldav.ts`) ; Outlook recevait la liste telle quelle, la carte la montrait deux fois, et le
 * résultat comptait deux personnes invitées.
 */

const fake = startFakeMicrosoft({
  mailboxes: { zoe: { messages: [], events: [], files: [] } },
});
const zoe = { url: fake.graphUrl, token: fake.issueAccessToken("zoe") };

afterEach(() => setSystemTime());
afterAll(() => fake.stop());

const invitation = (attendees: unknown) => ({
  subject: "Comité de suivi",
  start: "2027-01-12T09:00:00Z",
  end: "2027-01-12T10:00:00Z",
  attendees,
});

describe("chaque invité d'une invitation Outlook, une seule fois", () => {
  test("la carte montre chaque invité une fois, sous la première graphie écrite", async () => {
    setSystemTime(new Date("2026-12-16T09:00:00Z"));
    const args = invitation([
      "Directrice@Example.test",
      "adjoint@example.test",
      " directrice@example.test",
      "DIRECTRICE@EXAMPLE.TEST",
    ]);
    const avant = await readBeforeApproval("create_event", args);
    if (!avant || !("args" in avant))
      throw new Error(
        "Les invités en double doivent être retirés avant la carte.",
      );
    expect(avant.args.attendees).toEqual([
      "Directrice@Example.test",
      "adjoint@example.test",
    ]);
    expect(avant.args.subject).toBe("Comité de suivi");
    expect(
      eventDetailsFr(avant.args).find((l) => l.label === "Invités")?.value,
    ).toBe("Directrice@Example.test\nadjoint@example.test");
  });

  test("sans doublon, les arguments restent ceux du collègue IA", async () => {
    setSystemTime(new Date("2026-12-16T09:00:00Z"));
    for (const attendees of [
      ["directrice@example.test", "adjoint@example.test"],
      [],
      undefined,
      "directrice@example.test",
    ])
      expect(
        await readBeforeApproval("create_event", invitation(attendees)),
      ).toBeNull();
  });

  test("Outlook reçoit chaque invité une fois, et le résultat compte les personnes invitées", async () => {
    const result = await callTool(
      zoe,
      "create_event",
      invitation([
        "directrice@example.test",
        "Directrice@Example.TEST",
        "adjoint@example.test",
      ]),
    );
    expect(result.isError).toBe(false);
    const created = fake.createdEvents.at(-1);
    if (!created) throw new Error("Événement absent du calendrier de test.");
    expect((created.body as { attendees?: unknown }).attendees).toEqual([
      {
        emailAddress: { address: "directrice@example.test" },
        type: "required",
      },
      { emailAddress: { address: "adjoint@example.test" }, type: "required" },
    ]);
    expect(result.text).toEndWith("Outlook sent the invitation to 2 people.");
    expect(result.identifiers?.attendees).toEqual([
      "directrice@example.test",
      "adjoint@example.test",
    ]);
  });

  test("une adresse fautive est toujours refusée par sa place, avant tout envoi", async () => {
    const avant = fake.requests.length;
    const result = await callTool(
      zoe,
      "create_event",
      invitation(["directrice@example.test", "pas une adresse"]),
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("entry 2 of 2");
    expect(fake.requests.length).toBe(avant);
  });

  test("après un doublon, une adresse fautive est refusée à sa place dans la liste du collègue IA", async () => {
    setSystemTime(new Date("2026-12-16T09:00:00Z"));
    const args = invitation([
      "directrice@example.test",
      "Directrice@example.test",
      "pas une adresse",
    ]);
    // La carte garde la liste telle quelle : c'est elle que l'écriture refuse.
    const lu = await readBeforeApproval("create_event", args);
    expect(lu).toBeNull();
    setSystemTime();
    const avant = fake.requests.length;
    const result = await callTool(zoe, "create_event", args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("entry 3 of 3");
    expect(fake.requests.length).toBe(avant);
  });

  test("deux adresses qui ne se ressemblent qu'une fois repliées hors de l'ASCII restent deux invités", async () => {
    setSystemTime(new Date("2026-12-16T09:00:00Z"));
    // Le signe kelvin (U+212A), ohm (U+2126) et angström (U+212B) : toLowerCase() les replie sur k, ω, å.
    for (const [signe, lettre] of [
      ["K", "k"],
      ["Ω", "ω"],
      ["Å", "å"],
    ]) {
      const attendees = [`${signe}im@example.test`, `${lettre}im@example.test`];
      expect(
        await readBeforeApproval("create_event", invitation(attendees)),
      ).toBeNull();
    }
    setSystemTime();
    const result = await callTool(
      zoe,
      "create_event",
      invitation(["Kim@example.test", "kim@example.test"]),
    );
    expect(result.isError).toBe(false);
    expect(result.identifiers?.attendees).toEqual([
      "Kim@example.test",
      "kim@example.test",
    ]);
  });
});
