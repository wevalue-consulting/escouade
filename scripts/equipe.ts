// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// Les gestes partagés des sessions qui travaillent en même temps sur le dépôt
// (`CLAUDE.md`, « Travail en équipe ») :
//
//   bun scripts/equipe.ts verifier <PR>    dit si la PR peut fusionner, et sinon pourquoi
//   bun scripts/equipe.ts fusionner <PR>   la fusionne en squash, seulement si `verifier` dit oui
//   bun scripts/equipe.ts ci-libre         dit si l'on peut pousser : moins de 8 passages de la CI
//                                          en cours ou en file
//
// Le script empêche les erreurs, pas la triche : il lit ce que GitHub montre de la PR, et ne fusionne
// jamais une tête qu'il n'a pas vérifiée (`--match-head-commit`).

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const PLAFOND_CI = 8;
export const LABEL_SENSIBLE = "zone-sensible";

/** Seule la revue d'un membre du dépôt compte : le dépôt est public, tout compte peut commenter. */
export const ASSOCIATIONS_MEMBRES = ["OWNER", "MEMBER", "COLLABORATOR"];

/** Les zones sensibles de `CLAUDE.md`, reconnues aux fichiers même sans le label. */
export const FICHIERS_SENSIBLES = [
  "server/src/auth/",
  "server/src/identity/",
  "server/src/approvals/",
  "server/src/sovereign-defaults.ts",
  "server/src/computer/policy-network.ts",
  "server/src/admin/network-",
  "supervisor/",
  "server/drizzle/",
  ".github/",
  "scripts/test-ci.ts",
  "scripts/test-ci-aggregate.ts",
  "scripts/test-floor.ts",
  "tests/ci-checks-exiges.test.ts",
  "scripts/equipe.ts",
  "tests/equipe.test.ts",
];

export type Famille = "claude" | "chatgpt";

export type Check = { name: string; state: string; workflow: string };

export type Pr = {
  number: number;
  state: string;
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  labels: { name: string }[];
  comments: { body: string; createdAt: string; authorAssociation: string }[];
  commits: { committedDate: string }[];
  files: { path: string }[];
};

export type Revue = {
  verdict: "OK" | "à corriger" | null;
  tete: string | null;
  relecteur: Famille | null;
};

export type Decision = { fusion: boolean; tete: string; raisons: string[] };

const DEBUT_REVUE = /^\s*## Revue d['’]agent/;

/** La famille d'agents qui a écrit la PR, lue dans le préfixe de sa branche. */
export function familleDeBranche(branche: string): Famille | null {
  const prefixe = branche.split("/")[0]?.toLowerCase();
  return prefixe === "claude" || prefixe === "chatgpt" ? prefixe : null;
}

/**
 * Les trois lignes d'une revue : `Tête : <sha>`, `Relecteur : <famille>`, `Verdict : <verdict>`.
 * Le verdict est seul sur sa ligne : « Verdict : OK | à corriger » (le gabarit recopié) ou « OK une
 * fois corrigé » ne valent rien, et deux verdicts contraires n'en font aucun.
 */
export function lireRevue(corps: string): Revue {
  const verdicts = new Set(
    [
      ...corps.matchAll(
        /^[ \t]*\**[ \t]*Verdict[ \t]*:[ \t]*\**[ \t]*(OK|à corriger)[ \t]*\**[ \t]*\.?[ \t]*$/gim,
      ),
    ].map((m) => (m[1]?.toUpperCase() === "OK" ? "OK" : "à corriger")),
  );
  const tete = corps.match(
    /^[ \t]*\**[ \t]*Tête(?: relue)?[ \t]*:[ \t]*\**[ \t]*`?([0-9a-f]{7,40})/im,
  )?.[1];
  const relecteur = corps
    .match(
      /^[ \t]*\**[ \t]*Relecteur[ \t]*:[ \t]*\**[ \t]*(Claude|ChatGPT)\b/im,
    )?.[1]
    ?.toLowerCase();
  return {
    verdict:
      verdicts.size === 1 ? ([...verdicts][0] as Revue["verdict"]) : null,
    tete: tete ? tete.toLowerCase() : null,
    relecteur:
      relecteur === "claude" || relecteur === "chatgpt" ? relecteur : null,
  };
}

/** Les conditions de fusion de `CLAUDE.md`, « Fusionner ». Pure : les données viennent de `gh`. */
export function decider(pr: Pr, checks: Check[]): Decision {
  const raisons: string[] = [];
  const tete = pr.headRefOid.toLowerCase();

  if (pr.state !== "OPEN") raisons.push(`la PR est ${pr.state}, pas ouverte`);
  if (pr.isDraft) raisons.push("la PR est en brouillon");
  if (pr.baseRefName !== "main")
    raisons.push(`la PR vise ${pr.baseRefName}, pas main`);
  if (pr.mergeable !== "MERGEABLE")
    raisons.push(
      pr.mergeable === "CONFLICTING"
        ? "la PR est en conflit avec main"
        : `GitHub ne dit pas encore si la PR fusionne (${pr.mergeable}) : relancer`,
    );

  const ci = checks.filter((c) => !c.name.startsWith("Vercel"));
  const pasVerts = ci
    .filter((c) => !["SUCCESS", "SKIPPED", "NEUTRAL"].includes(c.state))
    .map((c) => `${c.name} (${c.state})`);
  const reussi = (nom: (n: string) => boolean) =>
    ci.some((c) => c.workflow === "CI" && nom(c.name) && c.state === "SUCCESS");
  if (ci.length === 0) raisons.push("aucun check sur la tête");
  if (pasVerts.length > 0)
    raisons.push(`checks pas verts : ${pasVerts.join(", ")}`);
  if (!reussi((n) => n.startsWith("contrôles")))
    raisons.push("« contrôles » du workflow CI n'est pas vert sur la tête");
  if (!reussi((n) => n === "tests"))
    raisons.push("« tests » du workflow CI n'est pas vert sur la tête");

  const revues = pr.comments.filter(
    (c) =>
      DEBUT_REVUE.test(c.body) &&
      ASSOCIATIONS_MEMBRES.includes(c.authorAssociation),
  );
  const commentaire = revues.at(-1);
  const sensibles = pr.files
    .map((f) => f.path)
    .filter((f) => FICHIERS_SENSIBLES.some((z) => f.startsWith(z)));
  const label = pr.labels.some((l) => l.name === LABEL_SENSIBLE);
  if (sensibles.length > 0 && !label)
    raisons.push(
      `la PR touche une zone sensible (${sensibles.join(", ")}) sans le label ${LABEL_SENSIBLE}`,
    );
  if (!commentaire) {
    raisons.push("aucune revue « ## Revue d'agent »");
  } else {
    const revue = lireRevue(commentaire.body);
    const dernierCommit = pr.commits.at(-1)?.committedDate;
    if (revue.verdict !== "OK")
      raisons.push(
        `la dernière revue ne dit pas « Verdict : OK » (${revue.verdict ?? "aucun verdict"})`,
      );
    if (!revue.tete || !tete.startsWith(revue.tete))
      raisons.push(
        `la dernière revue ne nomme pas la tête ${tete.slice(0, 7)} (« Tête : ${revue.tete ?? "absente"} »)`,
      );
    if (
      !dernierCommit ||
      Date.parse(commentaire.createdAt) <= Date.parse(dernierCommit)
    )
      raisons.push("la dernière revue date d'avant le dernier commit");
    const veto = revues.slice(0, -1).some((c) => {
      const r = lireRevue(c.body);
      return r.verdict !== "OK" && r.tete !== null && tete.startsWith(r.tete);
    });
    if (veto)
      raisons.push(
        "une revue « à corriger » vise déjà cette tête : seule une nouvelle tête relue OK la débloque",
      );
    if (label || sensibles.length > 0) {
      const auteur = familleDeBranche(pr.headRefName);
      if (!auteur)
        raisons.push(
          `zone sensible : la branche ${pr.headRefName} ne commence ni par claude/ ni par chatgpt/, la revue croisée ne se vérifie pas`,
        );
      else if (!revue.relecteur)
        raisons.push("zone sensible : la revue ne dit pas « Relecteur : »");
      else if (revue.relecteur === auteur)
        raisons.push(
          `zone sensible : relue par la même famille (${auteur}), il faut une revue croisée`,
        );
    }
  }

  return { fusion: raisons.length === 0, tete, raisons };
}

/** Le script ne juge qu'avec la copie de `main` : une PR qui le change n'est pas jugée par son propre code. */
export function memeQueMain(local: string, main: string | null): boolean {
  return main !== null && local === main;
}

/** Moins de `PLAFOND_CI` passages de la CI en cours ou en file : on peut pousser. */
export function ciLibre(statuts: string[]): { actifs: number; libre: boolean } {
  const actifs = statuts.filter((s) => s !== "completed").length;
  return { actifs, libre: actifs < PLAFOND_CI };
}

function gh(args: string[]): string {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  if (r.error) throw r.error;
  // `gh pr checks` sort en erreur quand un check est rouge ou en attente : sa sortie reste valable.
  if (r.stdout.trim() === "" && r.status !== 0)
    throw new Error(`gh ${args.join(" ")} : ${r.stderr.trim()}`);
  return r.stdout;
}

function lirePr(numero: string): Decision {
  const pr = JSON.parse(
    gh([
      "pr",
      "view",
      numero,
      "--json",
      "number,state,isDraft,baseRefName,headRefName,headRefOid,mergeable,labels,comments,commits,files",
    ]),
  ) as Pr;
  let checks: Check[] = [];
  try {
    checks = JSON.parse(
      gh(["pr", "checks", numero, "--json", "name,state,workflow"]),
    ) as Check[];
  } catch {
    checks = [];
  }
  return decider(pr, checks);
}

if (import.meta.main) {
  const [commande, numero] = process.argv.slice(2);
  if (commande === "ci-libre") {
    const statuts = JSON.parse(
      gh([
        "run",
        "list",
        "--workflow",
        "ci.yml",
        "--limit",
        "100",
        "--json",
        "status",
      ]),
    ) as { status: string }[];
    const { actifs, libre } = ciLibre(statuts.map((s) => s.status));
    console.log(
      `${actifs} passages de la CI en cours ou en file (plafond ${PLAFOND_CI}) : ${libre ? "on peut pousser" : "attendre avant de pousser"}`,
    );
    process.exit(libre ? 0 : 1);
  }
  if (
    (commande !== "verifier" && commande !== "fusionner") ||
    !numero ||
    !/^\d+$/.test(numero)
  ) {
    console.error(
      "Usage : bun scripts/equipe.ts verifier <PR> | fusionner <PR> | ci-libre",
    );
    process.exit(2);
  }
  spawnSync("git", ["fetch", "-q", "origin", "main"], { stdio: "inherit" });
  const main = spawnSync("git", ["show", "origin/main:scripts/equipe.ts"], {
    encoding: "utf8",
  });
  if (
    !memeQueMain(
      readFileSync(import.meta.path, "utf8"),
      main.status === 0 ? main.stdout : null,
    )
  ) {
    console.error(
      "Ce script n'est pas celui de origin/main : c'est celui de main qui juge. Lancer :\n" +
        `  git show origin/main:scripts/equipe.ts > "\${TMPDIR:-/tmp}/equipe.ts" && bun "\${TMPDIR:-/tmp}/equipe.ts" ${commande} ${numero}`,
    );
    process.exit(2);
  }
  const decision = lirePr(numero);
  if (!decision.fusion) {
    console.log(
      `PR ${numero}, tête ${decision.tete.slice(0, 7)} : pas de fusion`,
    );
    for (const r of decision.raisons) console.log(`- ${r}`);
    process.exit(1);
  }
  console.log(
    `PR ${numero}, tête ${decision.tete.slice(0, 7)} : fusion possible`,
  );
  if (commande === "fusionner") {
    const r = spawnSync(
      "gh",
      ["pr", "merge", numero, "--squash", "--match-head-commit", decision.tete],
      { stdio: "inherit" },
    );
    process.exit(r.status ?? 1);
  }
}
