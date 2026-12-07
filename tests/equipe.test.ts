// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import {
  type Check,
  ciLibre,
  decider,
  familleDeBranche,
  lireRevue,
  memeQueMain,
  type Pr,
} from "../scripts/equipe";

// La session qui écrit une PR la fusionne elle-même (`CLAUDE.md`, « Fusionner ») : le script est le
// seul verrou entre une PR et `main` quand la CI et la revue ne sont pas exigées par GitHub.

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
    files: [{ path: "server/src/routes/x.ts" }],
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
    const memeFamille = decider(
      pr({
        labels: [{ name: "zone-sensible" }],
        files: [{ path: "scripts/equipe.ts" }],
      }),
      vert,
    );
    expect(memeFamille.raisons.join()).toContain("revue croisée");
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

  test("zone sensible relue par la même famille : pas de fusion", () => {
    const d = decider(pr({ labels: [{ name: "zone-sensible" }] }), vert);
    expect(d.raisons).toEqual([
      "zone sensible : relue par la même famille (claude), il faut une revue croisée",
    ]);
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

  test("zone sensible sans relecteur ou d'une branche sans famille : pas de fusion", () => {
    const sansRelecteur = decider(
      pr({
        labels: [{ name: "zone-sensible" }],
        comments: [revue("Tête : abc1234\nVerdict : OK")],
      }),
      vert,
    );
    expect(sansRelecteur.raisons).toEqual([
      "zone sensible : la revue ne dit pas « Relecteur : »",
    ]);
    const sansFamille = decider(
      pr({ headRefName: "fix/1-sujet", labels: [{ name: "zone-sensible" }] }),
      vert,
    );
    expect(sansFamille.fusion).toBe(false);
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
});

test("familleDeBranche", () => {
  expect(familleDeBranche("claude/12-x")).toBe("claude");
  expect(familleDeBranche("chatgpt/12-x")).toBe("chatgpt");
  expect(familleDeBranche("yacine/12-x")).toBeNull();
});

test("ciLibre : on pousse sous le plafond de 8 passages actifs", () => {
  const actifs = (n: number) => [
    ...Array(n).fill("in_progress"),
    "completed",
    "completed",
  ];
  expect(ciLibre(actifs(7))).toEqual({ actifs: 7, libre: true });
  expect(ciLibre(actifs(8))).toEqual({ actifs: 8, libre: false });
  expect(ciLibre(["queued", "waiting", "completed"]).actifs).toBe(2);
});
