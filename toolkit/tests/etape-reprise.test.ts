// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import {
  appelsDuPas,
  avecLePassage,
  ecritDepuis,
  etapeRepriseEnDernier,
  jusquAuPassage,
  PASSAGE_PROP,
} from "../src/etape-reprise";
import { turnMessages } from "../src/run-turn";

const personne = (id: string): Message => ({ id, role: "user", content: id });
const dit = (id: string): Message => ({ id, role: "assistant", content: id });
const etape = (id: string, ...appels: string[]): Message => ({
  id,
  role: "assistant",
  toolCalls: appels.map((appel) => ({
    id: appel,
    type: "function",
    function: { name: "envoyer", arguments: "{}" },
  })),
});
const reponse = (toolCallId: string, id = `r-${toolCallId}`): Message => ({
  id,
  role: "tool",
  toolCallId,
  content: toolCallId,
});
const ids = (messages: readonly Message[]) => messages.map(({ id }) => id);
const reprise = (messages: Message[], toolCallId: string) => ({
  messageId: "resultat",
  snapshot: { messages, toolCallId },
});

describe("ce qui a été écrit depuis l'ouverture de la carte", () => {
  const instantane = [personne("u1"), etape("m", "a", "b"), reponse("b")];

  test("la suite du fil, sans les réponses provisoires de l'étape ni ce que l'instantané a déjà", () => {
    const fil = [
      ...instantane,
      reponse("a", "attente"),
      personne("u2"),
      etape("m2", "c"),
      reponse("c"),
      dit("m3"),
    ];
    expect(ids(ecritDepuis(reprise(instantane, "a"), fil))).toEqual([
      "u2",
      "m2",
      "r-c",
      "m3",
    ]);
  });

  test("rien quand personne n'a parlé ni agi depuis : la reprise reste celle d'avant", () => {
    for (const fil of [
      instantane,
      [...instantane, reponse("a", "attente")],
      [...instantane, reponse("a", "resultat"), reponse("ailleurs")],
    ])
      expect(ecritDepuis(reprise(instantane, "a"), fil)).toEqual([]);
  });

  test("rien quand le fil n'a plus l'étape", () => {
    expect(
      ecritDepuis(reprise(instantane, "a"), [personne("u1"), personne("u2")]),
    ).toEqual([]);
  });

  test("deux appels rendus en deux messages : le second, déjà dans l'instantané, n'est pas répété", () => {
    const deux = [personne("u1"), etape("m", "a"), etape("n", "b")];
    const fil = [...deux, reponse("a", "attente"), personne("u2")];
    expect(ids(ecritDepuis(reprise(deux, "a"), fil))).toEqual(["u2"]);
    expect(ecritDepuis(reprise(deux, "a"), fil.slice(0, 4))).toEqual([]);
  });

  test("un identifiant d'appel réemployé : la suite part de l'étape de la carte", () => {
    const fil = [...instantane, personne("u2"), etape("m2", "a"), reponse("a")];
    expect(ids(ecritDepuis(reprise(instantane, "a"), fil))).toEqual([
      "u2",
      "m2",
    ]);
  });
});

describe("l'étape reprise, lue en dernier", () => {
  const appels = new Set(["a"]);
  const fil = [
    personne("u1"),
    etape("m", "a", "b"),
    reponse("a"),
    reponse("b"),
    personne("u2"),
    dit("m2"),
  ];

  test("l'étape et toutes ses réponses passent après la suite, sans toucher à la liste reçue", () => {
    const avant = structuredClone(fil);
    expect(ids(etapeRepriseEnDernier(fil, appels))).toEqual([
      "u1",
      "u2",
      "m2",
      "m",
      "r-a",
      "r-b",
    ]);
    expect(fil).toEqual(avant);
  });

  test("la même liste quand rien ne suit l'étape, ou quand ce n'est pas une reprise", () => {
    const seule = fil.slice(0, 4);
    expect(etapeRepriseEnDernier(seule, appels)).toBe(seule);
    expect(etapeRepriseEnDernier(fil, new Set())).toBe(fil);
    expect(etapeRepriseEnDernier(fil, new Set(["inconnu"]))).toBe(fil);
    const sansReponse = fil.filter(({ id }) => id !== "r-a");
    expect(etapeRepriseEnDernier(sansReponse, appels)).toBe(sansReponse);
  });
});

describe("le passage que la reprise finit", () => {
  const instantane = [personne("p1"), etape("m", "a")];
  const suite = [...instantane, reponse("a"), personne("p2"), dit("m2")];

  test("nommé si la personne a réécrit depuis, et gardé par une seconde carte", () => {
    const props = avecLePassage({ autre: 1 }, instantane, suite);
    expect(props).toEqual({ autre: 1, [PASSAGE_PROP]: "p1" });
    expect(avecLePassage(props, suite, [...suite, personne("p3")])).toBe(props);
    expect(ids(jusquAuPassage(suite, props))).toEqual(["p1"]);
    expect(avecLePassage(undefined, instantane, suite)).toEqual({
      [PASSAGE_PROP]: "p1",
    });
  });

  test("rien n'est ajouté quand la conversation n'a pas continué", () => {
    const props = { autre: 1 };
    expect(avecLePassage(props, instantane, instantane)).toBe(props);
    expect(avecLePassage(props, [etape("m", "a")], suite)).toBe(props);
  });

  test("la conversation entière sans passage, ou s'il n'y est pas", () => {
    for (const props of [
      undefined,
      {},
      { [PASSAGE_PROP]: "absent" },
      { [PASSAGE_PROP]: "m" },
    ])
      expect(jusquAuPassage(suite, props)).toBe(suite);
  });
});

/** #2156. Le modèle écrit une phrase entre deux actions : le même pas tient en deux messages. */
describe("un pas coupé en deux par une phrase", () => {
  const debut = etape("m", "a", "b");
  const fin: Message = { ...etape("n", "c", "d"), content: "Je continue." };
  const avant = [personne("u0"), etape("vieux", "z"), reponse("z")];
  const instantane = [...avant, personne("u1"), debut, fin];

  /** Les appels, puis leur réponse, tels que le modèle les relit. */
  const relire = (
    toolCallId: string,
    stored: Message[],
    messages: Message[] = instantane,
  ) =>
    turnMessages({
      seeded: [],
      historicIds: new Set(),
      turn: personne("tour"),
      stored,
      continuation: {
        messageId: "resultat",
        result: { content: "accordé" },
        snapshot: {
          runId: "run",
          threadId: "fil",
          toolCallId,
          toolName: "envoyer",
          args: {},
          messages,
          state: {},
          context: [],
          forwardedProps: undefined,
        },
      },
    }).messages;
  const contenus = (messages: Message[]) =>
    Object.fromEntries(
      messages.flatMap((message) =>
        message.role === "tool" ? [[message.toolCallId, message.content]] : [],
      ),
    );

  test("les appels du pas entier, et d'aucun autre", () => {
    for (const appel of ["a", "d"])
      expect(appelsDuPas(instantane, appel).map(({ id }) => id)).toEqual([
        "a",
        "b",
        "c",
        "d",
      ]);
    expect(appelsDuPas(instantane, "z").map(({ id }) => id)).toEqual(["z"]);
    expect(appelsDuPas(instantane, "ailleurs")).toEqual([]);
  });

  for (const carte of ["a", "d"])
    test(`la carte est sur ${carte} : chaque action faite se relit avec sa réponse, le message dans son ordre`, () => {
      const autres = ["a", "b", "c", "d"].filter((id) => id !== carte);
      const relus = relire(carte, [
        ...instantane,
        ...autres.map((id) => reponse(id)),
      ]);
      expect(contenus(relus)).toEqual({
        z: "z",
        a: "a",
        b: "b",
        c: "c",
        d: "d",
        [carte]: "accordé",
      });
      const modele = etapeRepriseEnDernier(relus, new Set([carte]));
      expect(modele).toBe(relus);
      expect(ids(modele.filter(({ role }) => role === "assistant"))).toEqual([
        "vieux",
        "m",
        "n",
      ]);
    });

  test("sans réponse gardée : « peut-être faite » pour une écriture, dite pour une lecture", () => {
    const autre = (id: string, name: string): Message => ({
      id: `m-${id}`,
      role: "assistant",
      toolCalls: [
        { id, type: "function", function: { name, arguments: "{}" } },
      ],
    });
    const ecriture = autre("b", "mcp__messagerie__send");
    const lecture = autre("c", "search_memory");
    const lus = contenus(
      relire("a", [], [personne("u1"), etape("m", "a"), ecriture, lecture]),
    );
    expect(lus.b).toStartWith("Maybe run");
    expect(lus.c).toStartWith("Not run");
  });

  test("la conversation a continué depuis : le pas entier passe après la suite, avec ses réponses, une fois", () => {
    const suite = [personne("u2"), dit("m2")];
    const relus = relire("a", [
      ...instantane,
      reponse("a", "attente"),
      reponse("b"),
      reponse("c"),
      reponse("d"),
      ...suite,
    ]);
    const modele = etapeRepriseEnDernier(relus, new Set(["a"]));
    expect(ids(modele.filter(({ role }) => role !== "tool"))).toEqual([
      "u0",
      "vieux",
      "u1",
      "u2",
      "m2",
      "m",
      "n",
    ]);
    expect(
      modele
        .filter(({ role }) => role === "tool")
        .map((message) => (message as { toolCallId: string }).toolCallId)
        .toSorted(),
    ).toEqual(["a", "b", "c", "d", "z"]);
  });
});
