// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import {
  appelsDuPas,
  avecLePassage,
  avecLesEssais,
  ESSAI_PROP,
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
  /** Les messages par leur identifiant, les réponses par celui de leur appel. */
  const ordre = (messages: Message[]) =>
    messages.map((message) =>
      message.role === "tool" ? message.toolCallId : message.id,
    );
  /** La réponse de la carte est écrite la première. */
  const carteDAbord = (carte: string) => (un: string, autre: string) =>
    Number(autre === carte) - Number(un === carte);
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
      // L'API Chat Completions veut chaque réponse juste derrière le message de son appel.
      expect(ordre(etapeRepriseEnDernier(relus, new Set([carte])))).toEqual([
        "u0",
        "vieux",
        "z",
        "u1",
        "m",
        ...["a", "b"].toSorted(carteDAbord(carte)),
        "n",
        ...["c", "d"].toSorted(carteDAbord(carte)),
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
    expect(ordre(modele)).toEqual([
      "u0",
      "vieux",
      "z",
      "u1",
      "u2",
      "m2",
      "m",
      "a",
      "b",
      "n",
      "c",
      "d",
    ]);
  });

  test("les réponses des deux parties ne sont pas prises pour la suite de la conversation", () => {
    const fil = [
      ...instantane,
      reponse("a", "attente"),
      reponse("b"),
      reponse("c"),
      reponse("d"),
      personne("u2"),
    ];
    expect(ids(ecritDepuis(reprise(instantane, "a"), fil))).toEqual(["u2"]);
  });

  test("un pas coupé plus ancien se range aussi, sans toucher à la liste reçue", () => {
    const fil = [
      debut,
      fin,
      ...["d", "a", "c", "b"].map((id) => reponse(id)),
      personne("u2"),
    ];
    const recu = structuredClone(fil);
    expect(ordre(etapeRepriseEnDernier(fil, new Set()))).toEqual([
      "m",
      "a",
      "b",
      "n",
      "d",
      "c",
      "u2",
    ]);
    expect(fil).toEqual(recu);
  });

  test("une phrase après la dernière action : le modèle lit quand même une réponse en dernier", () => {
    const carte = etape("m", "a");
    for (const [pas, attendu] of [
      [
        [carte, dit("p")],
        ["p", "m", "a"],
      ],
      [
        [etape("l", "b"), carte, dit("p")],
        ["l", "b", "p", "m", "a"],
      ],
      [
        [dit("p0"), carte, dit("p1"), etape("l", "b"), dit("p2")],
        ["p0", "m", "a", "p1", "p2", "l", "b"],
      ],
    ] as [Message[], string[]][]) {
      const appels = pas.flatMap((message) =>
        message.role === "assistant"
          ? (message.toolCalls?.map(({ id }) => id) ?? [])
          : [],
      );
      // Hors reprise : les réponses arrivent après tout le pas, celle de la carte en dernier.
      const fil = [
        personne("u1"),
        ...pas,
        ...appels.toReversed().map((id) => reponse(id)),
      ];
      expect(ordre(etapeRepriseEnDernier(fil, new Set()))).toEqual([
        "u1",
        ...attendu,
      ]);
      // À la reprise, puis à une reprise après un autre échange.
      const autres = appels.filter((id) => id !== "a").map((id) => reponse(id));
      const debutDuFil = [personne("u1"), ...pas];
      for (const suite of [[], [personne("u2"), dit("m2")]]) {
        const relus = relire(
          "a",
          [...debutDuFil, reponse("a", "attente"), ...autres, ...suite],
          debutDuFil,
        );
        expect(ordre(etapeRepriseEnDernier(relus, new Set(["a"])))).toEqual([
          "u1",
          ...ids(suite),
          ...attendu,
        ]);
      }
    }
  });

  test("une phrase dite après les réponses reste la dernière", () => {
    const fil = [etape("m", "a"), reponse("a"), dit("p")];
    expect(etapeRepriseEnDernier(fil, new Set())).toBe(fil);
  });

  test("un identifiant d'appel réemployé : chaque réponse suit son propre appel", () => {
    const fil = [
      etape("m", "a"),
      reponse("a", "premiere"),
      personne("u2"),
      etape("n", "a"),
      reponse("a", "seconde"),
    ];
    expect(etapeRepriseEnDernier(fil, new Set())).toBe(fil);
  });
});

/** #2185. Le modèle échoue après que la reprise a agi : le serveur réessaie, et le fil garde l'essai. */
describe("un essai raté de la reprise", () => {
  const carte = new Set(["a"]);
  const pas = [personne("u1"), etape("m", "a", "b")];
  const reponses = [reponse("a"), reponse("b")];
  const parole = [personne("u2"), dit("m2")];
  const c = [etape("e1", "c"), reponse("c")];
  const d = [etape("e2", "d"), reponse("d")];
  const phrase = dit("p");
  const lire = (fil: Message[], essais: Message[]) =>
    ids(
      etapeRepriseEnDernier(
        fil,
        carte,
        avecLesEssais({ autre: 1 }, ids(essais)),
      ),
    );

  test.each([
    ["une action", c, c],
    ["une phrase, puis une action", [phrase, ...c], [phrase, ...c]],
    // Une parole en dernier serait refusée par des fournisseurs : elle passe avant l'action.
    ["une action, puis une phrase", [...c, phrase], [phrase, ...c]],
    [
      "une phrase entre deux actions",
      [...c, phrase, ...d],
      [...c, phrase, ...d],
    ],
    [
      "deux essais de suite",
      [...c, phrase, ...d, dit("q")],
      [...c, phrase, dit("q"), ...d],
    ],
  ])("%s : lu après l'étape de la carte", (_nom, essai, lu) => {
    expect(lire([...pas, ...reponses, ...essai], essai)).toEqual(
      ids([...pas, ...reponses, ...lu]),
    );
    // La personne avait écrit avant de répondre : l'échange, l'étape de la carte, puis l'essai.
    expect(lire([...pas, ...reponses, ...parole, ...essai], essai)).toEqual(
      ids([personne("u1"), ...parole, ...pas.slice(1), ...reponses, ...lu]),
    );
    // Ou entre deux essais.
    expect(lire([...pas, ...reponses, ...essai, ...parole], essai)).toEqual(
      ids([personne("u1"), ...parole, ...pas.slice(1), ...reponses, ...lu]),
    );
  });

  test("un essai coupé avant sa première action : sa phrase ne finit pas la lecture", () => {
    expect(lire([...pas, ...reponses, phrase], [phrase])).toEqual([
      "u1",
      "p",
      "m",
      "r-a",
      "r-b",
    ]);
  });

  test("sans essai raté, l'étape de la carte passe après la suite, même un tour raté de la personne", () => {
    expect(lire([...pas, ...reponses, personne("u2"), ...c], [])).toEqual(
      ids([personne("u1"), personne("u2"), ...c, ...pas.slice(1), ...reponses]),
    );
  });

  test("la personne écrit pendant un essai, puis entre deux : ce qui est fait reste après la carte", () => {
    const remis = personne("remis");
    const essais = [...c, remis, ...d];
    expect(lire([...pas, ...reponses, ...c, remis, ...d], essais)).toEqual(
      ids([...pas, ...reponses, ...essais]),
    );
    expect(
      lire([...pas, ...reponses, ...c, ...parole, ...d], [...c, ...d]),
    ).toEqual(
      ids([
        personne("u1"),
        ...parole,
        ...pas.slice(1),
        ...reponses,
        ...c,
        ...d,
      ]),
    );
  });

  /*
   * Coupé pendant qu'une écriture tourne : l'appel reste sans réponse dans le fil, et la relecture
   * (`turnMessages`) lui en ajoute une, sous un identifiant qu'aucun essai n'a noté.
   */
  test.each([
    ["avant la réponse à la carte", [...parole, c[0]], [c[0]]],
    ["entre deux essais", [c[0], ...parole, ...d], [c[0], ...d]],
  ])(
    "une action coupée en route, la personne ayant écrit %s : la réponse suit son appel",
    (_nom, suite, essais) => {
      const instantane = [personne("u1"), etape("m", "a")];
      // Une application : la relecture retire un appel sans réponse qui n'a rien pu écrire.
      const ecriture = (message: Message): Message =>
        message.role === "assistant" && message.toolCalls
          ? {
              ...message,
              toolCalls: message.toolCalls.map((appel) => ({
                ...appel,
                function: {
                  ...appel.function,
                  name: "mcp__agenda__create_event",
                },
              })),
            }
          : message;
      const { messages } = turnMessages({
        seeded: [],
        historicIds: new Set(),
        turn: personne("inutile"),
        continuation: {
          ...reprise(instantane, "a"),
          result: { content: "fait" },
        },
        stored: [
          ...instantane,
          reponse("a", "attente"),
          ...suite.map(ecriture),
        ],
      });
      expect(lire(messages, essais)).toEqual([
        "u1",
        ...ids(parole),
        "m",
        "resultat",
        "e1",
        "maybe-run:c",
        ...ids(essais.slice(1)),
      ]);
    },
  );

  test("un appel d'avant qui a le même identifiant garde sa réponse", () => {
    const avant = [etape("vieux", "c"), reponse("c", "r-vieux")];
    expect(lire([...avant, ...pas, ...reponses, ...parole, ...c], c)).toEqual(
      ids([
        ...avant,
        personne("u1"),
        ...parole,
        ...pas.slice(1),
        ...reponses,
        ...c,
      ]),
    );
  });

  test("un essai qui réemploie l'identifiant d'une action de la carte n'est pas lu deux fois", () => {
    const encore = [etape("e1", "b"), reponse("b", "r-b2")];
    expect(lire([...pas, ...reponses, ...parole, ...encore], encore)).toEqual(
      ids([personne("u1"), ...parole, ...pas.slice(1), ...reponses, ...encore]),
    );
  });

  test("un essai collé à l'étape de la carte n'en fait pas partie", () => {
    const [mots, appel] = [dit("p"), etape("e1", "c")];
    expect(
      lire(
        [...pas, mots, appel, ...reponses, reponse("c"), ...parole],
        [mots, appel, reponse("c")],
      ),
    ).toEqual(
      ids([
        personne("u1"),
        ...parole,
        ...pas.slice(1),
        ...reponses,
        mots,
        appel,
        reponse("c"),
      ]),
    );
  });

  test("rien qu'un essai depuis la carte : l'ordre du fil reste", () => {
    const consigne: Message = { id: "s", role: "system", content: "s" };
    const fil = [...pas, ...reponses, consigne, ...c];
    expect(lire(fil, c)).toEqual(ids(fil));
  });

  test("les essais d'une autre reprise ne restent pas dans l'instantané suivant", () => {
    const props = avecLesEssais({ autre: 1 }, ["e1"]);
    expect(props).toEqual({ autre: 1, [ESSAI_PROP]: ["e1"] });
    expect(avecLesEssais(props, [])).toEqual({ autre: 1 });
    expect(avecLesEssais(undefined, [])).toBeUndefined();
  });
});
