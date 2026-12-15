// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  roleParDefautConnecte,
  roleParDefautIntegre,
} from "@openbot/shared/role-par-defaut";
import {
  type AloneConversation,
  type ColleagueFacts,
  type ColleagueProfile,
  colleagueRows,
  colleaguesFound,
  folded,
  roleText,
  searchPattern,
} from "../src/channels/collegues";

/**
 * Escouade (#506, spec 15 §3) : les règles d'une ligne par collègue IA, sans base. La lecture sur une
 * vraie base, la route et sa mesure sont dans `ligne-par-collegue.integration.test.ts`.
 */

const NOW = Date.parse("2026-12-08T10:00:00.000Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);

function conversation(
  overrides: Partial<AloneConversation> & { id: string; agentId: string },
): AloneConversation {
  return {
    threadId: `thread-${overrides.id}`,
    recency: at(60),
    lastMessageAt: null,
    unseen: false,
    pinned: false,
    turnRunning: false,
    ...overrides,
  };
}

function profile(overrides: Partial<ColleagueProfile> = {}): ColleagueProfile {
  return {
    name: "Albertine",
    active: true,
    pinned: false,
    hidden: false,
    assigned: false,
    ...overrides,
  };
}

function facts(overrides: Partial<ColleagueFacts>): ColleagueFacts {
  return {
    conversations: [],
    profiles: new Map(),
    current: new Map(),
    withWork: new Set(),
    pending: [],
    ...overrides,
  };
}

describe("qui a une ligne", () => {
  test("un collègue IA avec un sujet a une ligne, un seul pour tous ses sujets", () => {
    const rows = colleagueRows(
      facts({
        conversations: [
          conversation({ id: "a1", agentId: "albertine" }),
          conversation({ id: "a2", agentId: "albertine" }),
        ],
        profiles: new Map([
          ["albertine", profile()],
          ["bastien", profile({ name: "Bastien" })],
        ]),
      }),
    );
    expect(rows.map((row) => row.agentId)).toEqual(["albertine"]);
  });

  test("un collègue IA épinglé ou assigné a sa ligne sans sujet, s'il est encore là", () => {
    const rows = colleagueRows(
      facts({
        profiles: new Map([
          ["epingle", profile({ pinned: true })],
          ["assigne", profile({ assigned: true })],
          ["parti", profile({ pinned: true, active: false })],
          ["autre", profile()],
        ]),
      }),
    );
    expect(rows.map((row) => row.agentId).sort()).toEqual([
      "assigne",
      "epingle",
    ]);
    expect(rows.every((row) => row.currentChannelId === null)).toBe(true);
  });

  test("un collègue IA masqué n'a de ligne qu'avec un non-lu", () => {
    const profiles = new Map([
      ["masque", profile({ hidden: true })],
      ["masque-non-lu", profile({ hidden: true })],
    ]);
    const conversations = [
      conversation({ id: "m1", agentId: "masque" }),
      conversation({ id: "n1", agentId: "masque-non-lu" }),
      conversation({ id: "n2", agentId: "masque-non-lu", unseen: true }),
    ];
    expect(
      colleagueRows(facts({ conversations, profiles })).map(
        (row) => row.agentId,
      ),
    ).toEqual(["masque-non-lu"]);
    // La recherche les trouve tous par leur nom.
    expect(
      colleagueRows(facts({ conversations, profiles }), {
        includeHidden: true,
      }).map((row) => row.agentId),
    ).toEqual(["masque-non-lu", "masque"]);
  });

  test("à la recherche, tout collègue IA qu'elle peut utiliser, même sans sujet ni épingle (#1421)", () => {
    const profiles = new Map([
      ["sans-sujet", profile({ name: "Relecture de livrable" })],
      ["masque", profile({ name: "Archives", hidden: true })],
      ["parti", profile({ name: "Parti", active: false })],
    ]);
    // La barre ne les montre pas : ni sujet, ni épingle.
    expect(colleagueRows(facts({ profiles }))).toEqual([]);
    const found = colleagueRows(facts({ profiles }), {
      includeHidden: true,
      withoutSubject: true,
    });
    // Celui qu'elle ne peut plus utiliser, sans sujet, reste introuvable.
    expect(found.map((row) => row.agentId).sort()).toEqual([
      "masque",
      "sans-sujet",
    ]);
    expect(found.find((row) => row.agentId === "sans-sujet")).toMatchObject({
      active: true,
      pinned: false,
      currentChannelId: null,
      title: null,
      lastMessageAt: null,
      unread: [],
    });
  });

  test("un collègue IA masqué et épinglé reste masqué sans non-lu", () => {
    expect(
      colleagueRows(
        facts({
          conversations: [conversation({ id: "m1", agentId: "masque" })],
          profiles: new Map([
            ["masque", profile({ hidden: true, pinned: true })],
          ]),
        }),
      ),
    ).toEqual([]);
  });
});

describe("ce que dit la ligne, tous sujets confondus", () => {
  test("il travaille si l'un de ses sujets travaille : un tour, ou un relais", () => {
    const profiles = new Map([
      ["tour", profile()],
      ["relais", profile()],
      ["repos", profile()],
    ]);
    const rows = colleagueRows(
      facts({
        conversations: [
          conversation({ id: "t1", agentId: "tour" }),
          conversation({ id: "t2", agentId: "tour", turnRunning: true }),
          conversation({ id: "r1", agentId: "relais" }),
          conversation({ id: "p1", agentId: "repos" }),
        ],
        profiles,
        withWork: new Set(["r1"]),
      }),
    );
    const working = Object.fromEntries(
      rows.map((row) => [row.agentId, row.working]),
    );
    expect(working).toEqual({ tour: true, relais: true, repos: false });
  });

  test("il attend si une validation attend dans l'un de ses sujets, pas dans celui d'un autre", () => {
    const rows = colleagueRows(
      facts({
        conversations: [
          conversation({ id: "a1", agentId: "albertine" }),
          conversation({ id: "a2", agentId: "albertine" }),
          conversation({ id: "b1", agentId: "bastien" }),
        ],
        profiles: new Map([
          ["albertine", profile()],
          ["bastien", profile({ name: "Bastien" })],
        ]),
        pending: [
          // Dans un sujet d'Albertine, pas le premier.
          { botId: "albertine", threadId: "thread-a2" },
          // Bastien, mais dans le fil d'un groupe : pas dans l'un de ses sujets.
          { botId: "bastien", threadId: "thread-groupe" },
        ],
      }),
    );
    const waiting = Object.fromEntries(
      rows.map((row) => [row.agentId, row.waiting]),
    );
    expect(waiting).toEqual({ albertine: true, bastien: false });
  });

  test("une validation d'un autre collègue IA dans le fil de son sujet ne le fait pas attendre", () => {
    const [row] = colleagueRows(
      facts({
        conversations: [conversation({ id: "a1", agentId: "albertine" })],
        profiles: new Map([["albertine", profile()]]),
        pending: [{ botId: "bastien", threadId: "thread-a1" }],
      }),
    );
    expect(row?.waiting).toBe(false);
  });

  test("les non-lus de tous ses sujets, le dernier message de tous ses sujets, le titre du sujet en cours", () => {
    const [row] = colleagueRows(
      facts({
        conversations: [
          conversation({
            id: "a1",
            agentId: "albertine",
            unseen: true,
            lastMessageAt: at(30),
            recency: at(30),
          }),
          conversation({
            id: "a2",
            agentId: "albertine",
            lastMessageAt: at(5),
            recency: at(5),
          }),
          conversation({
            id: "a3",
            agentId: "albertine",
            unseen: true,
            recency: at(1),
          }),
        ],
        profiles: new Map([["albertine", profile()]]),
        current: new Map([
          ["albertine", { channelId: "a2", title: "Le courrier du jour" }],
        ]),
      }),
    );
    expect(row).toMatchObject({
      unread: ["a1", "a3"],
      currentChannelId: "a2",
      title: "Le courrier du jour",
    });
    // `toMatchObject` de bun ne compare pas deux dates : l'heure se compare à part.
    expect(row?.lastMessageAt?.toISOString()).toBe(at(5).toISOString());
  });
});

describe("ordre et épingles", () => {
  test("une ligne est épinglée si le collègue IA l'est, lui est assigné, ou si l'un de ses sujets l'est", () => {
    const rows = colleagueRows(
      facts({
        conversations: [
          conversation({ id: "s1", agentId: "sujet" }),
          conversation({ id: "s2", agentId: "sujet", pinned: true }),
          conversation({ id: "l1", agentId: "libre" }),
          conversation({ id: "c1", agentId: "collegue" }),
          conversation({ id: "a1", agentId: "assigne" }),
        ],
        profiles: new Map([
          ["sujet", profile()],
          ["libre", profile()],
          ["collegue", profile({ pinned: true })],
          ["assigne", profile({ assigned: true })],
        ]),
      }),
    );
    const pinned = Object.fromEntries(
      rows.map((row) => [row.agentId, row.pinned]),
    );
    expect(pinned).toEqual({
      sujet: true,
      libre: false,
      collegue: true,
      assigne: true,
    });
  });

  test("épinglées d'abord, puis par dernier message, la ligne sans sujet après les autres", () => {
    const rows = colleagueRows(
      facts({
        conversations: [
          conversation({ id: "v1", agentId: "vieux", recency: at(600) }),
          conversation({ id: "r1", agentId: "recent", recency: at(1) }),
          conversation({ id: "m1", agentId: "milieu", recency: at(60) }),
          conversation({ id: "e1", agentId: "epingle", recency: at(900) }),
          // Le plus récent de ses sujets compte, pas le premier lu.
          conversation({ id: "m2", agentId: "milieu", recency: at(30) }),
        ],
        profiles: new Map([
          ["vieux", profile()],
          ["recent", profile()],
          ["milieu", profile()],
          ["epingle", profile({ pinned: true })],
          ["sans-sujet", profile({ pinned: true })],
        ]),
      }),
    );
    expect(rows.map((row) => row.agentId)).toEqual([
      "epingle",
      "sans-sujet",
      "recent",
      "milieu",
      "vieux",
    ]);
  });
});

describe("la recherche", () => {
  const rows = colleagueRows(
    facts({
      conversations: [
        conversation({ id: "r1", agentId: "redaction" }),
        conversation({ id: "c1", agentId: "courrier" }),
      ],
      profiles: new Map([
        ["redaction", profile({ name: "Rédaction" })],
        ["courrier", profile({ name: "Courrier" })],
      ]),
    }),
  );

  test("trouve un collègue IA par son nom, sans casse ni accents", () => {
    expect(colleaguesFound(rows, "REDAC").map((row) => row.agentId)).toEqual([
      "redaction",
    ]);
    expect(colleaguesFound(rows, "rédac").map((row) => row.agentId)).toEqual([
      "redaction",
    ]);
    expect(colleaguesFound(rows, "  ")).toEqual([]);
  });

  test("le motif de la base : sans accents, ses signes lus tels quels", () => {
    expect(folded("  Élan Été ")).toBe("elan ete");
    // Les signes du clavier ne sont pas des accents : la base les garde, la recherche aussi.
    expect(folded("x^2 `code`")).toBe("x^2 `code`");
    expect(folded("́")).toBe("");
    expect(searchPattern("Été")).toBe("%ete%");
    expect(searchPattern("100%_\\")).toBe("%100\\%\\_\\\\%");
  });

  test("hors des lettres françaises : les accents latins partent, les autres écritures restent entières (#790)", () => {
    expect(folded("ŒUVRE")).toBe("œuvre");
    expect(folded("VITÆ")).toBe("vitæ");
    expect(folded("L'HAŸ")).toBe("l'hay");
    // Décomposé, tapé ou collé : le même texte, recomposé.
    expect(folded("Équipe")).toBe("equipe");
    // Les syllabes du coréen, que la décomposition sépare, se recomposent.
    expect(folded("한글")).toBe("한글");
    // La marque d'un signe japonais, ou la brève du й, ne sont pas des accents latins.
    expect(folded("が")).toBe("が");
    expect(folded("が")).toBe("が");
    expect(folded("Йога")).toBe("йога");
    // Une marque collée seule, sans lettre, part toujours.
    expect(folded("゙")).toBe("");
  });

  test("le nom d'un collègue IA se trouve dans son écriture (#790)", () => {
    const named = colleagueRows(
      facts({
        conversations: [
          conversation({ id: "k1", agentId: "coreen" }),
          conversation({ id: "j1", agentId: "japonais" }),
        ],
        profiles: new Map([
          ["coreen", profile({ name: "한글 비서" })],
          ["japonais", profile({ name: "がんばる" })],
        ]),
      }),
    );
    expect(colleaguesFound(named, "한글").map((row) => row.agentId)).toEqual([
      "coreen",
    ]);
    expect(colleaguesFound(named, "が").map((row) => row.agentId)).toEqual([
      "japonais",
    ]);
    expect(colleaguesFound(named, "か")).toEqual([]);
  });
});

describe("la recherche par le rôle (#1448)", () => {
  const VEILLE = roleText(
    "Veille réglementaire",
    "Repère les textes publiés qui concernent le service et en fait une synthèse.",
  );

  test("trouve un collègue IA par un mot de son rôle, sans casse ni accents", () => {
    const rows = colleagueRows(
      facts({
        profiles: new Map([
          ["veille", profile({ name: "Veille", role: VEILLE })],
          ["courrier", profile({ name: "Courrier", role: "Réponses" })],
        ]),
      }),
      { withoutSubject: true },
    );
    for (const typed of [
      "textes publiés",
      "TEXTES PUBLIES",
      "réglementaire",
      // Le rôle a ses blancs ramenés à une espace : le texte cherché aussi.
      "textes  publiés",
    ])
      expect(colleaguesFound(rows, typed).map((row) => row.agentId)).toEqual([
        "veille",
      ]);
    expect(colleaguesFound(rows, "réunion")).toEqual([]);
  });

  test("un collègue IA trouvé par son nom passe devant un trouvé par son rôle, même épinglé ou plus récent", () => {
    const rows = colleagueRows(
      facts({
        conversations: [
          conversation({ id: "r1", agentId: "prepa", recency: at(1) }),
          conversation({ id: "c1", agentId: "compte-rendu", recency: at(5) }),
          conversation({ id: "a1", agentId: "agenda", recency: at(90) }),
        ],
        profiles: new Map([
          [
            "prepa",
            profile({
              name: "Préparation",
              pinned: true,
              role: "Prépare l'ordre du jour d'une réunion.",
            }),
          ],
          [
            "compte-rendu",
            profile({
              name: "Compte rendu",
              role: "Rédige le compte rendu d'une réunion.",
            }),
          ],
          [
            "agenda",
            profile({ name: "Réunions", role: "Tient l'agenda des réunions." }),
          ],
        ]),
      }),
    );
    // Dans la barre : l'épinglé, puis le plus récent.
    expect(rows.map((row) => row.agentId)).toEqual([
      "prepa",
      "compte-rendu",
      "agenda",
    ]);
    // À la recherche : le nom d'abord, une seule fois, puis les rôles dans l'ordre de la barre.
    expect(colleaguesFound(rows, "reunion").map((row) => row.agentId)).toEqual([
      "agenda",
      "prepa",
      "compte-rendu",
    ]);
  });

  test("un collègue IA qu'elle ne peut plus utiliser se trouve par son nom, jamais par son rôle", () => {
    const rows = colleagueRows(
      facts({
        conversations: [conversation({ id: "p1", agentId: "parti" })],
        profiles: new Map([
          [
            "parti",
            profile({
              name: "Relecture",
              active: false,
              role: "Relit les livrables avant leur envoi.",
            }),
          ],
        ]),
      }),
      { includeHidden: true, withoutSubject: true },
    );
    expect(
      colleaguesFound(rows, "relecture").map((row) => row.agentId),
    ).toEqual(["parti"]);
    expect(colleaguesFound(rows, "livrables")).toEqual([]);
  });

  test("le rôle : son sous-titre et ce qu'il fait, sans ce qui le fait tourner, les blancs ramenés à une espace", () => {
    expect(VEILLE).toBe(
      "Veille réglementaire Repère les textes publiés qui concernent le service et en fait une synthèse.",
    );
    expect(roleText("Suivi", "Tient le suivi\n des   dossiers.")).toBe(
      "Suivi Tient le suivi des dossiers.",
    );
    // La forme que la fiche écrit sans sous-titre, et celle d'un cadre, ne disent pas ce qu'il fait.
    expect(roleText("Fonctionne avec Escouade", "Répond.")).toBe("Répond.");
    expect(roleText("Powered by LangChain", "Répond.")).toBe("Répond.");
    expect(roleText("Everyday life. Powered by Escouade.", "Répond.")).toBe(
      "Everyday life. Répond.",
    );
    const rows = colleagueRows(
      facts({
        profiles: new Map([
          [
            "ici",
            profile({
              name: "Courrier",
              role: roleText("Fonctionne avec Escouade", "Répond au courrier."),
            }),
          ],
        ]),
      }),
      { withoutSubject: true },
    );
    expect(colleaguesFound(rows, "fonctionne")).toEqual([]);
    expect(colleaguesFound(rows, "répond").map((row) => row.agentId)).toEqual([
      "ici",
    ]);
  });

  test("« Fonctionne avec » ne part qu'en tête du sous-titre ou d'une phrase, avec sa majuscule", () => {
    // Écrit par une personne, au fil d'une phrase : il dit ce que fait le collègue IA.
    expect(
      roleText("Comptes rendus, fonctionne avec l'agenda des réunions", ""),
    ).toBe("Comptes rendus, fonctionne avec l'agenda des réunions");
    expect(roleText("Notes de réunion Powered by Docs", "")).toBe(
      "Notes de réunion Powered by Docs",
    );
  });

  test("les phrases que « Nouveau collègue IA » écrit sans consignes ne sont pas lues, quel que soit le nom", () => {
    for (const phrase of [
      roleParDefautIntegre("Albert"),
      roleParDefautConnecte("LangChain"),
    ]) {
      expect(roleText("", phrase.fr)).toBe("");
      expect(roleText("", phrase.en)).toBe("");
    }
    // Renommé après sa création : sa phrase garde l'ancien nom, elle part quand même.
    expect(
      roleText("Courrier", roleParDefautIntegre("Ancien nom de 2025").fr),
    ).toBe("Courrier");
    // Ce que la personne a écrit autour reste.
    expect(
      roleText(
        "",
        `${roleParDefautIntegre("Albert").fr}\nPrépare les réunions du lundi.`,
      ),
    ).toBe("Prépare les réunions du lundi.");
    const rows = colleagueRows(
      facts({
        profiles: new Map([
          [
            "sans-consignes",
            profile({
              name: "Albert",
              role: roleText("", roleParDefautIntegre("Albert").fr),
            }),
          ],
          [
            "connecte",
            profile({
              name: "Bérénice",
              role: roleText("", roleParDefautConnecte("LangChain").fr),
            }),
          ],
        ]),
      }),
      { withoutSubject: true },
    );
    for (const typed of ["sujet", "réponses", "langchain", "connecté"])
      expect(colleaguesFound(rows, typed)).toEqual([]);
  });
});
