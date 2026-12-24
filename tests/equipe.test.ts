// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import {
  type Check,
  ciLibre,
  commandeFichiers,
  commandeFusion,
  decider,
  type FileDeFusion,
  type JobCi,
  lireFichiers,
  lireRevue,
  METTRE_EN_FILE,
  memeQueMain,
  type Pr,
  passageActif,
} from "../scripts/equipe";

// La session qui écrit une PR la fusionne elle-même (`CLAUDE.md`, « Fusionner ») : le ruleset de `main`
// exige deux checks mais aucune revue, et le script est le seul verrou qui lit la revue d'agent.

const TETE = "abc1234def5678901234567890abcdef12345678";

const vert: Check[] = [
  {
    name: "contrôles (format, lint, types, migrations, chart, build)",
    state: "SUCCESS",
    workflow: "CI",
  },
  { name: "tests", state: "SUCCESS", workflow: "CI" },
  { name: "tests (part 1 sur 4)", state: "SUCCESS", workflow: "CI" },
  { name: "Vercel", state: "FAILURE", workflow: "" },
];

const revue = (
  lignes: string,
  createdAt = "2026-12-08T10:00:00Z",
  authorAssociation = "MEMBER",
) => ({
  body: `## Revue d'agent\n\n${lignes}`,
  createdAt,
  authorAssociation,
});

function pr(modifs: Partial<Pr> = {}): Pr {
  const files = modifs.files ?? [{ path: "server/src/routes/x.ts" }];
  return {
    number: 1,
    state: "OPEN",
    isDraft: false,
    baseRefName: "main",
    headRefName: "claude/1-sujet",
    headRefOid: TETE,
    mergeable: "MERGEABLE",
    labels: [],
    comments: [
      revue(
        "Tête : abc1234\nRelecteur : Claude (sous-agent neuf)\nVerdict : OK",
      ),
    ],
    commits: [{ committedDate: "2026-12-08T09:00:00Z" }],
    files,
    changedFiles: files.length,
    ...modifs,
  };
}

describe("decider", () => {
  test("revue OK après le dernier commit, qui nomme la tête, et CI verte : fusion", () => {
    expect(decider(pr(), vert)).toEqual({
      fusion: true,
      tete: TETE,
      raisons: [],
    });
  });

  test("une revue postée avant le dernier commit ne compte pas", () => {
    const d = decider(
      pr({ commits: [{ committedDate: "2026-12-08T11:00:00Z" }] }),
      vert,
    );
    expect(d.fusion).toBe(false);
    expect(d.raisons).toContain(
      "la dernière revue date d'avant le dernier commit",
    );
  });

  test("une revue qui nomme une autre tête ne compte pas", () => {
    const d = decider(
      pr({ comments: [revue("Tête : 9999999\nVerdict : OK")] }),
      vert,
    );
    expect(d.fusion).toBe(false);
    expect(d.raisons.join()).toContain("ne nomme pas la tête abc1234");
  });

  test("seule la dernière revue compte", () => {
    const d = decider(
      pr({
        comments: [
          revue("Tête : abc1234\nVerdict : OK", "2026-12-08T10:00:00Z"),
          revue("Tête : abc1234\nVerdict : à corriger", "2026-12-08T10:30:00Z"),
        ],
      }),
      vert,
    );
    expect(d.fusion).toBe(false);
    expect(d.raisons.join()).toContain("à corriger");
  });

  test("la revue d'un compte extérieur au dépôt ne compte pas", () => {
    const d = decider(
      pr({
        comments: [
          revue("Tête : abc1234\nVerdict : OK", "2026-12-08T10:00:00Z", "NONE"),
        ],
      }),
      vert,
    );
    expect(d.raisons).toEqual(["aucune revue « ## Revue d'agent »"]);
  });

  test("un « à corriger » sur la tête la bloque, même suivi d'un OK", () => {
    const d = decider(
      pr({
        comments: [
          revue("Tête : abc1234\nVerdict : à corriger", "2026-12-08T10:00:00Z"),
          revue("Tête : abc1234\nVerdict : OK", "2026-12-08T10:30:00Z"),
        ],
      }),
      vert,
    );
    expect(d.fusion).toBe(false);
    expect(d.raisons.join()).toContain("vise déjà cette tête");
  });

  test("un « à corriger » sur une tête plus ancienne ne bloque pas la nouvelle", () => {
    const d = decider(
      pr({
        comments: [
          revue("Tête : 1111111\nVerdict : à corriger", "2026-12-08T08:00:00Z"),
          revue("Tête : abc1234\nVerdict : OK", "2026-12-08T10:00:00Z"),
        ],
      }),
      vert,
    );
    expect(d.fusion).toBe(true);
  });

  test("une zone sensible reconnue aux fichiers, sans le label : pas de fusion", () => {
    const d = decider(
      pr({
        headRefName: "chatgpt/1-sujet",
        files: [{ path: "server/src/auth/session.ts" }],
      }),
      vert,
    );
    expect(d.raisons).toEqual([
      "la PR touche une zone sensible (server/src/auth/session.ts) sans le label zone-sensible",
    ]);
    const avecLabel = decider(
      pr({
        labels: [{ name: "zone-sensible" }],
        files: [{ path: "scripts/equipe.ts" }],
      }),
      vert,
    );
    expect(avecLabel.fusion).toBe(true);
  });

  test("tous les fichiers ne sont pas lus : pas de fusion, même avec le label (#681)", () => {
    const files = Array.from({ length: 101 }, (_, i) => ({
      path: `docs/page-${i}.md`,
    }));
    expect(decider(pr({ files }), vert).fusion).toBe(true);
    for (const labels of [[], [{ name: "zone-sensible" }]]) {
      const d = decider(pr({ files, changedFiles: 102, labels }), vert);
      expect(d.fusion).toBe(false);
      expect(d.raisons).toHaveLength(1);
      expect(d.raisons[0]).toContain(
        "la PR change 102 fichiers, le script en a lu 101",
      );
    }
    // Le nombre absent de la réponse ne vaut pas « tout est lu ».
    expect(
      decider(pr({ files, changedFiles: undefined as unknown as number }), vert)
        .fusion,
    ).toBe(false);
  });

  test("un fichier sensible au-delà du centième est reconnu (#681)", () => {
    const sortie = [
      ...Array.from({ length: 100 }, (_, i) => `docs/page-${i}.md`),
      "supervisor/src/docker.ts",
    ]
      .map((path) => JSON.stringify({ path }))
      .join("\n");
    const files = lireFichiers(`${sortie}\n`);
    expect(files).toHaveLength(101);
    const d = decider(pr({ files }), vert);
    expect(d.raisons).toEqual([
      "la PR touche une zone sensible (supervisor/src/docker.ts) sans le label zone-sensible",
    ]);
    expect(lireFichiers("")).toEqual([]);
    expect(commandeFichiers("12")).toContain("--paginate");
  });

  test("une revue au verdict illisible bloque la tête, et se dit illisible (#681)", () => {
    const illisible = revue("Tête : abc1234\nVerdict : OK | à corriger");
    const ok = revue("Tête : abc1234\nVerdict : OK", "2026-12-08T11:00:00Z");
    const avant = decider(pr({ comments: [illisible, ok] }), vert);
    expect(avant.fusion).toBe(false);
    expect(avant.raisons).toHaveLength(1);
    expect(avant.raisons[0]).toContain(
      "verdict illisible vise déjà cette tête",
    );
    expect(avant.raisons[0]).not.toContain("à corriger");

    const derniere = decider(pr({ comments: [illisible] }), vert);
    expect(derniere.raisons).toEqual([
      "la dernière revue ne dit pas « Verdict : OK » (verdict illisible)",
    ]);
  });

  test("sans revue, pas de fusion", () => {
    const d = decider(pr({ comments: [] }), vert);
    expect(d.raisons).toEqual(["aucune revue « ## Revue d'agent »"]);
  });

  test("un check rouge ou en attente bloque, Vercel mis à part", () => {
    const d = decider(pr(), [
      ...vert,
      { name: "navigateur réel", state: "PENDING", workflow: "CI" },
    ]);
    expect(d.fusion).toBe(false);
    expect(d.raisons).toEqual(["checks pas verts : navigateur réel (PENDING)"]);
  });

  test("« tests » sauté ne vaut pas un « tests » vert", () => {
    const d = decider(
      pr(),
      vert.map((c) => (c.name === "tests" ? { ...c, state: "SKIPPED" } : c)),
    );
    expect(d.raisons).toEqual([
      "« tests » du workflow CI n'est pas vert sur la tête",
    ]);
  });

  test("sans aucun check, pas de fusion", () => {
    expect(decider(pr(), []).raisons).toContain("aucun check sur la tête");
  });

  test("une PR en conflit, en brouillon ou hors de main ne fusionne pas", () => {
    expect(decider(pr({ mergeable: "CONFLICTING" }), vert).raisons).toEqual([
      "la PR est en conflit avec main",
    ]);
    expect(decider(pr({ isDraft: true }), vert).raisons).toEqual([
      "la PR est en brouillon",
    ]);
    expect(decider(pr({ baseRefName: "autre" }), vert).fusion).toBe(false);
    expect(decider(pr({ mergeable: "UNKNOWN" }), vert).fusion).toBe(false);
  });

  test("zone sensible relue par la même famille : fusion, plus de revue croisée", () => {
    const d = decider(pr({ labels: [{ name: "zone-sensible" }] }), vert);
    expect(d.fusion).toBe(true);
  });

  test("zone sensible relue par l'autre famille : fusion", () => {
    const d = decider(
      pr({
        headRefName: "chatgpt/1-sujet",
        labels: [{ name: "zone-sensible" }],
      }),
      vert,
    );
    expect(d.fusion).toBe(true);
  });

  test("zone sensible sans ligne « Relecteur : » ou d'une branche sans préfixe : la revue OK suffit", () => {
    const sansRelecteur = decider(
      pr({
        labels: [{ name: "zone-sensible" }],
        comments: [revue("Tête : abc1234\nVerdict : OK")],
      }),
      vert,
    );
    expect(sansRelecteur.fusion).toBe(true);
    const sansPrefixe = decider(
      pr({ headRefName: "fix/1-sujet", labels: [{ name: "zone-sensible" }] }),
      vert,
    );
    expect(sansPrefixe.fusion).toBe(true);
  });

  test("zone sensible relue « à corriger » : pas de fusion", () => {
    const d = decider(
      pr({
        labels: [{ name: "zone-sensible" }],
        comments: [
          revue("Tête : abc1234\nRelecteur : Claude\nVerdict : à corriger"),
        ],
      }),
      vert,
    );
    expect(d.fusion).toBe(false);
  });
});

describe("lireRevue", () => {
  test("lit les lignes en gras et le sha long", () => {
    expect(
      lireRevue(
        "## Revue d'agent\n**Tête : `ABC1234DEF`**\n**Relecteur : ChatGPT**\n**Verdict : OK**",
      ),
    ).toEqual({ verdict: "OK", tete: "abc1234def", relecteur: "chatgpt" });
  });

  test("lit aussi « Tête relue : »", () => {
    expect(lireRevue("Tête relue : `abc1234`\nVerdict : OK").tete).toBe(
      "abc1234",
    );
  });

  test("le gabarit recopié ou un OK au fil d'une phrase ne valent pas un verdict", () => {
    expect(lireRevue("Verdict : OK | à corriger").verdict).toBeNull();
    expect(
      lireRevue(
        "Verdict : OK une fois corrigé le point 2.\nVerdict : à corriger",
      ).verdict,
    ).toBe("à corriger");
    expect(lireRevue("Verdict : OK\nVerdict : à corriger").verdict).toBeNull();
    expect(lireRevue("Le verdict : OK pour moi").verdict).toBeNull();
  });

  test("« à corriger » n'est pas un OK", () => {
    expect(lireRevue("Verdict : à corriger").verdict).toBe("à corriger");
  });
});

test("memeQueMain : seule la copie de main juge", () => {
  expect(memeQueMain("a", "a")).toBe(true);
  expect(memeQueMain("a", "b")).toBe(false);
  expect(memeQueMain("a", null)).toBe(false);
  // #681 : un checkout Windows (CRLF) est la même copie, un autre texte non.
  expect(memeQueMain("a\r\nb\r\n", "a\nb\n")).toBe(true);
  expect(memeQueMain("a\r\nc\r\n", "a\nb\n")).toBe(false);
  expect(memeQueMain("ab", "a\nb")).toBe(false);
});

const MAINTENANT = Date.parse("2026-12-14T20:00:00Z");
const RECENT = "2026-12-14T19:50:00Z";
const job = (status: string, created_at = RECENT) => ({ status, created_at });
const passage = (status: string, jobs: JobCi[] = [], createdAt = RECENT) => ({
  status,
  createdAt,
  jobs,
});

test("ciLibre : on pousse tant qu'aucun job n'attend une place depuis plus de 2 min", () => {
  // Trente passages qui tournent sans faire attendre personne : la place ne manque pas.
  const occupes = Array.from({ length: 30 }, () =>
    passage("in_progress", [job("in_progress"), job("completed")]),
  );
  expect(ciLibre(occupes, MAINTENANT)).toEqual({
    actifs: 30,
    enAttente: 0,
    libre: true,
  });
  // Un job en file depuis 2 min tout juste : GitHub le démarre encore.
  expect(
    ciLibre(
      [passage("queued", [job("queued", "2026-12-14T19:58:00Z")])],
      MAINTENANT,
    ).libre,
  ).toBe(true);
  // Depuis 2 min et une seconde : la CI est pleine.
  expect(
    ciLibre(
      [passage("queued", [job("queued", "2026-12-14T19:57:59Z")])],
      MAINTENANT,
    ),
  ).toEqual({ actifs: 1, enAttente: 1, libre: false });
  // Un job à la date illisible compte comme en attente.
  expect(
    ciLibre(
      [passage("in_progress", [job("queued", "pas une date")])],
      MAINTENANT,
    ).libre,
  ).toBe(false);
});

test("ciLibre : un passage fini ou créé depuis plus de 6 h ne compte pas, une date illisible compte", () => {
  const vieux = [job("queued", "2026-12-07T19:55:41Z")];
  const passages = [
    passage("queued", vieux, "2026-12-07T19:55:41Z"), // bloqué depuis une semaine
    passage("queued", vieux, "2026-12-14T13:59:59Z"), // 6 h et une seconde
    passage("completed", vieux),
    passage("in_progress", [], "2026-12-14T14:00:00Z"), // 6 h tout juste : compte
    passage("queued", [], "pas une date"),
  ];
  expect(ciLibre(passages, MAINTENANT)).toEqual({
    actifs: 2,
    enAttente: 0,
    libre: true,
  });
  expect(passageActif(passage("queued", [], "pas une date"), MAINTENANT)).toBe(
    true,
  );
});

// Escouade (#1371) : quand `main` exige la file de fusion, la PR vérifiée y entre par
// `enqueuePullRequest`, à la tête vérifiée ; sinon elle fusionne en squash, comme avant.
describe("commandeFusion", () => {
  const sansFile: FileDeFusion = { id: "PR_x", exigee: false, dedans: false };
  const avecFile: FileDeFusion = { id: "PR_x", exigee: true, dedans: false };

  test("sans file exigée : squash direct, à la tête vérifiée", () => {
    expect(commandeFusion("12", TETE, sansFile)).toEqual([
      "pr",
      "merge",
      "12",
      "--squash",
      "--match-head-commit",
      TETE,
    ]);
  });

  test("file exigée : mise en file par enqueuePullRequest, à la tête vérifiée", () => {
    const args = commandeFusion("12", TETE, avecFile);
    expect(args.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(args).toContain(`query=${METTRE_EN_FILE}`);
    expect(args).toContain("pr=PR_x");
    expect(args).toContain(`tete=${TETE}`);
    expect(METTRE_EN_FILE).toContain("enqueuePullRequest");
    expect(METTRE_EN_FILE).toContain("expectedHeadOid: $tete");
    expect(METTRE_EN_FILE).not.toContain("jump");
  });

  test("ni --auto, ni --admin, avec ou sans file", () => {
    for (const file of [sansFile, avecFile]) {
      const args = commandeFusion("12", TETE, file).join(" ");
      expect(args).not.toContain("--auto");
      expect(args).not.toContain("--admin");
      expect(args).not.toContain("enablePullRequestAutoMerge");
    }
  });
});
