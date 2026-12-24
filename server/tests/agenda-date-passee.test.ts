// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { installerLecteurAgenda } from "../src/plugins/agenda-coffre";
import {
  callTool as appelCalDav,
  readBeforeApproval as avantCalDav,
} from "../src/plugins/caldav";
import {
  callTool as appelOutlook,
  readBeforeApproval as avantOutlook,
} from "../src/plugins/microsoft-graph";
import {
  agendasFictifs,
  demarrerCalDavDeTest,
  type ServeurCalDavDeTest,
} from "./support/caldav-de-test";
import { startFakeMicrosoft } from "./support/fake-microsoft";

/**
 * Après la réunion (#1052), les échéances : une entrée d'agenda dont la fin est déjà passée n'arrive
 * pas à la carte. Le modèle se trompe d'année (« le 21 décembre » écrit 2025), ou reprend telle
 * quelle une échéance de la transcription que la réunion a déjà dépassée : la personne validait un
 * rappel qui ne sonnerait jamais, ou une invitation partie pour une réunion finie. Le refus dit la
 * fin écrite et l'heure qu'il est, pour que le modèle demande la date à la personne.
 *
 * L'horloge est fixée : rien ne dépend du jour où la suite tourne.
 */

const ALICE = "personne-alice";
const MAINTENANT = new Date("2026-12-22T10:00:00+01:00");

const RAPPEL = {
  calendar: "travail",
  title: "Rendre l'avis sur le marché de nettoyage",
  start: "2026-12-21T09:00:00+01:00",
  end: "2026-12-21T09:30:00+01:00",
};

afterEach(() => setSystemTime());

describe("l'agenda CalDAV", () => {
  let serveur: ServeurCalDavDeTest;
  const environnement = () => ({
    AGENDA_CALDAV_URL: serveur.url,
    MCP_ALLOWED_HOSTS: "127.0.0.1",
  });
  const avant = (
    outil: string,
    args: Record<string, unknown>,
    etat: { answeredCall?: true; approvedCall?: true } = {},
  ) =>
    avantCalDav(
      outil,
      args,
      async () => ({ url: "builtin://agenda", actorId: ALICE, ...etat }),
      environnement(),
    );
  /** #1904 : l'appel passe à la carte, avec le nom de l'agenda « travail ». */
  const PASSE = { agendaNames: [{ id: "travail", name: "Travail" }] };
  const puts = () => serveur.requetes.filter((q) => q.methode === "PUT").length;

  beforeAll(() => {
    serveur = demarrerCalDavDeTest({
      style: "radicale",
      agendas: agendasFictifs(),
      adresses: [],
    });
    installerLecteurAgenda(async (personne) =>
      personne === ALICE
        ? {
            identifiant: "alice",
            motDePasse: "essai-alice",
            adresse: "alice@essai.example",
          }
        : null,
    );
  });
  afterAll(() => {
    serveur.arreter();
    installerLecteurAgenda(null);
  });

  test("un rappel dont la fin est passée est refusé avant la carte, rien n'est écrit", async () => {
    setSystemTime(MAINTENANT);
    const avantPuts = puts();
    const refus = await avant("create_reminder", RAPPEL);
    expect(refus?.refusal).toBe(
      "Cette entrée finit le 2026-12-21T09:30+01:00 et il est 2026-12-22T10:00+01:00 : elle serait inscrite dans le passé. Rien n'a été inscrit. Cet outil n'inscrit pas d'entrée passée. Vérifiez la date avec la personne, le jour et l'année : si l'échéance est déjà passée, dites-le-lui et demandez-lui la date à inscrire, sans en choisir une vous-même ; pour garder trace d'une réunion déjà tenue, elle l'inscrit elle-même dans son agenda.",
    );
    expect(puts()).toBe(avantPuts);
  });

  test("validé avant la fin et repris après : refusé après l'accord ; déjà répondu : jamais refusé pour sa date", async () => {
    setSystemTime(MAINTENANT);
    const apres = await avant("create_reminder", RAPPEL, {
      approvedCall: true,
    });
    expect(apres?.refusal).toContain(
      "Rien n'a été inscrit. L'accord donné sur la carte ne suffit plus : la fin de l'entrée est passée depuis.",
    );
    expect(apres?.refusal).not.toContain("ni soumis");
    expect(
      await avant("create_reminder", RAPPEL, { answeredCall: true }),
    ).toMatchObject(PASSE);
  });

  test("à la seconde près, l'heure qu'il est porte ses secondes", async () => {
    setSystemTime(new Date("2026-12-21T09:30:07+01:00"));
    expect((await avant("create_reminder", RAPPEL))?.refusal).toStartWith(
      "Cette entrée finit le 2026-12-21T09:30+01:00 et il est 2026-12-21T09:30:07+01:00 :",
    );
  });

  test("une invitation à une réunion finie est refusée aussi", async () => {
    setSystemTime(MAINTENANT);
    const refus = await avant("create_invitation", {
      ...RAPPEL,
      attendees: ["bruno@essai.example"],
    });
    expect(refus?.refusal).toContain("elle serait inscrite dans le passé");
  });

  test("une fin à venir passe, même si le début est déjà passé", async () => {
    setSystemTime(new Date("2026-12-21T09:10:00+01:00"));
    expect(await avant("create_reminder", RAPPEL)).toMatchObject(PASSE);
  });

  test("une entrée déjà inscrite se relit sans refus, même une fois passée", async () => {
    setSystemTime(new Date("2026-12-20T10:00:00+01:00"));
    const appel = () =>
      appelCalDav(
        { url: "builtin://agenda", actorId: ALICE },
        "create_reminder",
        { ...RAPPEL, title: "Relire la grille d'analyse" },
        environnement(),
      );
    expect((await appel()).isError).toBe(false);
    setSystemTime(MAINTENANT);
    // Rejouée après coup : même référence, pas de doublon, et pas de refus pour la date.
    expect(
      await avant("create_reminder", {
        ...RAPPEL,
        title: "Relire la grille d'analyse",
      }),
    ).toMatchObject(PASSE);
  });
});

describe("l'agenda Outlook", () => {
  const fake = startFakeMicrosoft({
    mailboxes: { zoe: { messages: [], events: [], files: [] } },
  });
  const zoe = { url: fake.graphUrl, token: fake.issueAccessToken("zoe") };
  afterAll(() => fake.stop());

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
  const invitation = {
    subject: "Rendu du rapport",
    start: "2025-12-21T09:00:00+01:00",
    end: "2025-12-21T09:30:00+01:00",
    attendees: ["directrice@example.test"],
  };

  test("une invitation datée de l'an passé est refusée avant la carte, à l'heure de la personne", async () => {
    setSystemTime(MAINTENANT);
    const refus = await dansLeTour("Europe/Paris", () =>
      avantOutlook("create_event", invitation),
    );
    expect(refus && "refusal" in refus ? refus.refusal : "").toStartWith(
      "Cette entrée finit le 2025-12-21T09:30+01:00 et il est 2026-12-22T10:00+01:00 : elle serait inscrite dans le passé.",
    );
    // Sans fuseau dit par le tour : les heures en UTC.
    const sansFuseau = await avantOutlook("create_event", invitation);
    expect(
      sansFuseau && "refusal" in sansFuseau ? sansFuseau.refusal : "",
    ).toStartWith(
      "Cette entrée finit le 2025-12-21T08:30Z et il est 2026-12-22T09:00Z :",
    );
  });

  /** La connexion du magasin : elle ne s'ouvre jamais pour une date, seul son état est lu. */
  const connexion = (
    etatDeLAppel: () => Promise<{ answeredCall?: true; approvedCall?: true }>,
  ) =>
    Object.assign(
      async () => {
        throw new Error("la connexion ne s'ouvre pas pour une date");
      },
      { etatDeLAppel },
    );

  test("passée : l'état de la demande dit si l'appel est déjà répondu ou validé, sans ouvrir la connexion", async () => {
    setSystemTime(MAINTENANT);
    const etat =
      (e: { answeredCall?: true; approvedCall?: true }) => async () =>
        e;
    const repondu = await avantOutlook(
      "create_event",
      invitation,
      connexion(etat({ answeredCall: true })),
    );
    expect(repondu !== null && "refusal" in repondu).toBe(false);
    const valide = await avantOutlook(
      "create_event",
      invitation,
      connexion(etat({ approvedCall: true })),
    );
    expect(valide && "refusal" in valide ? valide.refusal : "").toContain(
      "L'accord donné sur la carte ne suffit plus",
    );
  });

  test("à venir : ni la connexion ni l'état de la demande", async () => {
    setSystemTime(MAINTENANT);
    let lectures = 0;
    await avantOutlook(
      "create_event",
      {
        ...invitation,
        start: "2027-01-12T09:00:00+01:00",
        end: "2027-01-12T09:30:00+01:00",
      },
      connexion(async () => {
        lectures += 1;
        return {};
      }),
    );
    expect(lectures).toBe(0);
  });

  test("une invitation à venir arrive à la carte, et s'inscrit", async () => {
    setSystemTime(MAINTENANT);
    const args = {
      ...invitation,
      start: "2027-01-12T09:00:00+01:00",
      end: "2027-01-12T09:30:00+01:00",
    };
    const carte = await dansLeTour("Europe/Paris", () =>
      avantOutlook("create_event", args),
    );
    expect(carte !== null && "refusal" in carte).toBe(false);
    const cree = await dansLeTour("Europe/Paris", () =>
      appelOutlook(zoe, "create_event", args),
    );
    expect(cree.isError).toBe(false);
  });
});
