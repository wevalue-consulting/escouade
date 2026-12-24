// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { eventDetailsFr } from "@openbot/shared/microsoft-event";
import { phraseAppelArrete } from "../src/plugins/arret-des-appels";
import {
  callTool,
  EVENEMENT_DEJA_LA,
  readBeforeApproval,
} from "../src/plugins/microsoft-graph";
import { type FakeEvent, startFakeMicrosoft } from "./support/fake-microsoft";

/**
 * Escouade (#2138) : la même invitation Outlook demandée deux fois ne part pas deux fois sans que la
 * personne le sache. Demandée à nouveau après une coupure, ou depuis un autre sujet, elle donnait une
 * seconde carte identique, un second événement, et une seconde invitation chez les invités.
 */
const events: FakeEvent[] = [];
const fake = startFakeMicrosoft({
  mailboxes: { zoe: { messages: [], events, files: [] } },
});
const zoe = { url: fake.graphUrl, token: fake.issueAccessToken("zoe") };
const invitation = {
  subject: "Point grille",
  start: "2027-03-28T10:00:00+02:00",
  end: "2027-03-28T10:30:00+02:00",
  attendees: ["hugo@example.test"],
};

/** La connexion que `calls.ts` passe avant la carte. */
const connexion = (
  ouvrir: () => Promise<{ url: string; token?: string; signal?: AbortSignal }>,
  reste: {
    peutLire?: () => Promise<boolean>;
    etatDeLAppel?: () => Promise<{ answeredCall?: true }>;
  } = {},
) => Object.assign(ouvrir, { peutLire: async () => true, ...reste });

/** Ce que fait un appel : la lecture avant la carte, l'accord, puis l'écriture, comme `calls.ts`. */
async function demander(args: Record<string, unknown>) {
  const avant = await readBeforeApproval(
    "create_event",
    args,
    connexion(async () => zoe),
  );
  if (avant && "refusal" in avant) return avant.refusal;
  const ecrits = avant?.args ?? args;
  const fait = await callTool(zoe, "create_event", ecrits);
  expect(fait.isError).toBe(false);
  // Le faux Graph ne range pas l'événement dans l'agenda qu'il rend : Outlook, si.
  const cree = fake.createdEvents.at(-1)?.body as {
    subject: string;
    start: { dateTime: string };
    end: { dateTime: string };
  };
  events.push({
    id: `cree-${events.length}`,
    subject: cree.subject,
    start: `${cree.start.dateTime}Z`,
    end: `${cree.end.dateTime}Z`,
  });
  return ecrits;
}

beforeEach(() => {
  events.length = 0;
  fake.createdEvents.length = 0;
  setSystemTime(new Date("2026-12-24T21:00:00Z"));
});
afterEach(() => setSystemTime());
afterAll(() => fake.stop());

test("la même invitation, demandée deux fois : une seule création, et le refus dit quoi faire", async () => {
  await demander(invitation);
  expect(await demander(invitation)).toBe(EVENEMENT_DEJA_LA);
  // Les mêmes instants écrits autrement, un objet recopié avec d'autres blancs ou majuscules.
  for (const autre of [
    { start: "2027-03-28T08:00:00Z", end: "2027-03-28T08:30:00Z" },
    { subject: " point  Grille " },
    { attendees: ["hugo@example.test", "paule@example.test"] },
  ])
    expect(await demander({ ...invitation, ...autre })).toBe(EVENEMENT_DEJA_LA);
  expect(fake.createdEvents).toHaveLength(1);
});

test("un objet échappé par le modèle est comparé tel qu'il s'écrira", async () => {
  await demander({ ...invitation, subject: "Point [EXT] R&D" });
  expect(
    await demander({ ...invitation, subject: "Point \\[EXT\\] R\\&D" }),
  ).toBe(EVENEMENT_DEJA_LA);
});

test("un second événement accepté se crée, et la carte le montre", async () => {
  await demander(invitation);
  const args = { ...invitation, duplicateAccepted: true };
  await demander(args);
  expect(fake.createdEvents).toHaveLength(2);
  expect(eventDetailsFr(args)).toContainEqual({
    label: "Second événement accepté",
    value: "Oui",
  });
  // L'argument est pour la carte : Graph ne le reçoit pas.
  expect(JSON.stringify(fake.createdEvents.at(-1)?.body)).not.toContain(
    "duplicateAccepted",
  );
});

test("un autre objet, une autre heure ou un événement annulé ne sont pas un doublon", async () => {
  await demander(invitation);
  await demander({ ...invitation, subject: "Point budget" });
  await demander({ ...invitation, end: "2027-03-28T11:00:00+02:00" });
  const premier = events[0];
  if (!premier) throw new Error("Événement absent.");
  events.splice(0, events.length, { ...premier, isCancelled: true });
  await demander(invitation);
  expect(fake.createdEvents).toHaveLength(4);
});

test("un appel déjà répondu n'est pas refusé par son propre événement, et n'ouvre pas le compte", async () => {
  await demander(invitation);
  let ouvertures = 0;
  const reprise = await readBeforeApproval(
    "create_event",
    invitation,
    connexion(
      async () => {
        ouvertures++;
        throw new Error("compte retiré");
      },
      { etatDeLAppel: async () => ({ answeredCall: true as const }) },
    ),
  );
  expect(reprise).toBeNull();
  expect(ouvertures).toBe(0);
});

test("sans le droit de lire l'agenda, rien n'est lu et rien n'est dit : la carte vient", async () => {
  await demander(invitation);
  const avant = fake.requests.length;
  for (const reste of [
    { peutLire: async () => false },
    { peutLire: undefined },
  ])
    expect(
      await readBeforeApproval(
        "create_event",
        invitation,
        Object.assign(async () => zoe, reste),
      ),
    ).toBeNull();
  expect(fake.requests.length).toBe(avant);
});

test("Stop pendant la lecture : l'appel est refusé, sans carte", async () => {
  await demander(invitation);
  const arret = new AbortController();
  const rendu = await readBeforeApproval(
    "create_event",
    invitation,
    connexion(async () => {
      arret.abort();
      return { ...zoe, signal: arret.signal };
    }),
  );
  expect(rendu).toEqual({ refusal: phraseAppelArrete("Microsoft 365") });
});

test("un agenda qui ne se lit pas ne bloque pas l'invitation : la carte vient", async () => {
  await demander(invitation);
  for (const ouvrir of [
    async () => ({ ...zoe, token: "inconnu" }),
    async () => ({ ...zoe, url: "http://127.0.0.1:1" }),
    async () => {
      throw new Error("jeton non renouvelé");
    },
  ])
    expect(
      await readBeforeApproval("create_event", invitation, connexion(ouvrir)),
    ).toBeNull();
});
