// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// Les gestes partagés des sessions qui travaillent en même temps sur le dépôt
// (`CLAUDE.md`, « Travail en équipe ») :
//
//   bun scripts/equipe.ts verifier <PR>    dit si la PR peut fusionner, et sinon pourquoi
//   bun scripts/equipe.ts fusionner <PR>   seulement si `verifier` dit oui : la met dans la file de fusion
//                                          quand `main` l'exige, la fusionne en squash sinon
//   bun scripts/equipe.ts ci-libre         dit si l'on peut pousser : aucun job de la CI n'attend une
//                                          place chez GitHub depuis plus de 2 min
//
// Le script empêche les erreurs, pas la triche : il lit ce que GitHub montre de la PR, et ne fusionne
// ni ne met dans la file une tête qu'il n'a pas vérifiée (`--match-head-commit`, `expectedHeadOid`).

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// `ci-libre` ne compte plus les passages (#1372) : il regarde si GitHub fait attendre des jobs. Un
// plafond de passages était calé sur une capacité, 20 jobs au plan Free ; depuis le plan Team (60 jobs,
// le 14/12/2026), il faisait attendre les sessions alors que GitHub avait de la place, et il aurait
// fallu le recaler à chaque changement de plan ou de nombre de jobs. GitHub démarre un job en quelques
// secondes quand il a une place : un job encore en file au bout de 2 min dit que la CI est pleine.
export const ATTENTE_MAX_JOB_MS = 2 * 60 * 1000;
// Aucun job de la CI ne dure plus de 60 min (`timeout-minutes`) : un passage créé depuis plus de 6 h ne
// tourne plus. GitHub en laisse pourtant parfois en « queued » (deux du 07/12, restés une semaine) : ils
// ne comptent pas.
export const AGE_MAX_PASSAGE_MS = 6 * 60 * 60 * 1000;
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
  "tests/ci-concurrence.test.ts",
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
  /** Le nombre de fichiers que la PR change, d'après GitHub : `files` doit les tenir tous (#681). */
  changedFiles: number;
};

export type Revue = {
  verdict: "OK" | "à corriger" | null;
  tete: string | null;
  relecteur: Famille | null;
};

export type Decision = { fusion: boolean; tete: string; raisons: string[] };

const DEBUT_REVUE = /^\s*## Revue d['’]agent/;

/**
 * Les trois lignes d'une revue : `Tête : <sha>`, `Relecteur : <famille>`, `Verdict : <verdict>`.
 * Le relecteur est lu pour l'information : la fusion ne dépend plus de sa famille.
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
  // Une zone sensible n'exige que son label : elle se relit comme le reste, par un relecteur neuf de
  // n'importe quelle famille (plus de revue croisée depuis le 8 décembre 2026, #746).
  if (sensibles.length > 0 && !label)
    raisons.push(
      `la PR touche une zone sensible (${sensibles.join(", ")}) sans le label ${LABEL_SENSIBLE}`,
    );
  // Un fichier que le script n'a pas lu peut être sensible (#681) : GitHub n'en rend que 3 000.
  if (pr.changedFiles !== pr.files.length)
    raisons.push(
      `la PR change ${pr.changedFiles} fichiers, le script en a lu ${pr.files.length} : une zone sensible peut lui échapper. Relancer ; si l'écart reste, découper la PR`,
    );
  if (!commentaire) {
    raisons.push("aucune revue « ## Revue d'agent »");
  } else {
    const revue = lireRevue(commentaire.body);
    const dernierCommit = pr.commits.at(-1)?.committedDate;
    if (revue.verdict !== "OK")
      raisons.push(
        `la dernière revue ne dit pas « Verdict : OK » (${revue.verdict ?? "verdict illisible"})`,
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
    // Les revues d'avant qui visent cette tête sans dire OK. Un verdict illisible bloque aussi : il
    // peut cacher un « à corriger ». Il se dit pour ce qu'il est (#681).
    const vetos = revues
      .slice(0, -1)
      .map((c) => lireRevue(c.body))
      .filter(
        (r) => r.verdict !== "OK" && r.tete !== null && tete.startsWith(r.tete),
      );
    if (vetos.some((r) => r.verdict === null))
      raisons.push(
        "une revue au verdict illisible vise déjà cette tête : seule une nouvelle tête relue OK la débloque",
      );
    if (vetos.some((r) => r.verdict === "à corriger"))
      raisons.push(
        "une revue « à corriger » vise déjà cette tête : seule une nouvelle tête relue OK la débloque",
      );
  }

  return { fusion: raisons.length === 0, tete, raisons };
}

/**
 * Le script ne juge qu'avec la copie de `main` : une PR qui le change n'est pas jugée par son propre code.
 * Les fins de ligne ne comptent pas : un checkout Windows écrit CRLF là où git garde LF (#681).
 */
export function memeQueMain(local: string, main: string | null): boolean {
  const lf = (texte: string) => texte.replaceAll("\r\n", "\n");
  return main !== null && lf(local) === lf(main);
}

export type JobCi = { status: string; created_at: string };
export type Passage = { status: string; createdAt: string; jobs?: JobCi[] };

/** Un passage pas fini, créé depuis moins de `AGE_MAX_PASSAGE_MS`. Une date illisible compte. */
export function passageActif(p: Passage, maintenant: number): boolean {
  return (
    p.status !== "completed" &&
    !(maintenant - Date.parse(p.createdAt) > AGE_MAX_PASSAGE_MS)
  );
}

/**
 * On peut pousser si aucun job d'un passage actif n'attend une place depuis plus de
 * `ATTENTE_MAX_JOB_MS`. Un job dont la date est illisible compte comme en attente.
 */
export function ciLibre(
  passages: Passage[],
  maintenant: number = Date.now(),
): { actifs: number; enAttente: number; libre: boolean } {
  const actifs = passages.filter((p) => passageActif(p, maintenant));
  const enAttente = actifs
    .flatMap((p) => p.jobs ?? [])
    .filter(
      (j) =>
        j.status === "queued" &&
        !(maintenant - Date.parse(j.created_at) <= ATTENTE_MAX_JOB_MS),
    ).length;
  return { actifs: actifs.length, enAttente, libre: enAttente === 0 };
}

/**
 * Escouade (#1371) : la mise dans la file de fusion. `expectedHeadOid` fait refuser la mise en file si
 * la tête de la PR n'est plus celle que le script vient de vérifier, comme `--match-head-commit` pour
 * une fusion directe. GitHub refuse aussi une PR dont les checks exigés ne sont pas verts : ce n'est
 * pas `--auto`, rien n'attend qu'ils le deviennent.
 */
export const METTRE_EN_FILE =
  "mutation($pr: ID!, $tete: GitObjectID!) { enqueuePullRequest(input: {pullRequestId: $pr, expectedHeadOid: $tete}) { mergeQueueEntry { position } } }";

/** Ce que GitHub dit de la PR face à la file de fusion de sa branche. */
export type FileDeFusion = { id: string; exigee: boolean; dedans: boolean };

/**
 * Les arguments de `gh` qui font entrer une PR vérifiée dans `main` : la file de fusion quand sa
 * branche l'exige, un squash direct sinon. Jamais `--auto` ni `--admin` (`CLAUDE.md`, « Fusionner »).
 */
export function commandeFusion(
  numero: string,
  tete: string,
  file: FileDeFusion,
): string[] {
  if (file.exigee)
    return [
      "api",
      "graphql",
      "-f",
      `query=${METTRE_EN_FILE}`,
      "-f",
      `pr=${file.id}`,
      "-f",
      `tete=${tete}`,
    ];
  return ["pr", "merge", numero, "--squash", "--match-head-commit", tete];
}

function gh(args: string[]): string {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  if (r.error) throw r.error;
  // `gh pr checks` sort en erreur quand un check est rouge ou en attente : sa sortie reste valable.
  if (r.stdout.trim() === "" && r.status !== 0)
    throw new Error(`gh ${args.join(" ")} : ${r.stderr.trim()}`);
  return r.stdout;
}

/** Les fichiers d'une PR, un objet JSON par ligne, tels que `commandeFichiers` les fait écrire à `gh`. */
export function lireFichiers(sortie: string): { path: string }[] {
  return sortie
    .split("\n")
    .filter((ligne) => ligne.trim() !== "")
    .map((ligne) => JSON.parse(ligne) as { path: string });
}

/** Toutes les pages : `gh pr view --json files` s'arrête aux 100 premiers fichiers (#681). */
export function commandeFichiers(numero: string): string[] {
  return [
    "api",
    "--paginate",
    `repos/{owner}/{repo}/pulls/${numero}/files?per_page=100`,
    "--jq",
    ".[] | {path: .filename} | tojson",
  ];
}

function lirePr(numero: string): Decision {
  const lue = JSON.parse(
    gh([
      "pr",
      "view",
      numero,
      "--json",
      "number,state,isDraft,baseRefName,headRefName,headRefOid,mergeable,labels,comments,commits,changedFiles",
    ]),
  ) as Omit<Pr, "files">;
  const pr: Pr = {
    ...lue,
    files: lireFichiers(gh(commandeFichiers(numero))),
  };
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
    const maintenant = Date.now();
    const passages = (
      JSON.parse(
        gh([
          "run",
          "list",
          "--workflow",
          "ci.yml",
          "--limit",
          "100",
          "--json",
          "databaseId,status,createdAt",
        ]),
      ) as (Passage & { databaseId: number })[]
    ).filter((p) => passageActif(p, maintenant));
    for (const p of passages) {
      p.jobs = JSON.parse(
        gh([
          "api",
          `repos/{owner}/{repo}/actions/runs/${p.databaseId}/jobs?per_page=100&filter=latest`,
          "--jq",
          "[.jobs[] | {status, created_at}]",
        ]),
      ) as JobCi[];
    }
    const { actifs, enAttente, libre } = ciLibre(passages, maintenant);
    console.log(
      `${actifs} passages de la CI en cours ou en file, ${enAttente} job(s) en attente d'une place depuis plus de 2 min : ${libre ? "on peut pousser" : "attendre avant de pousser"}`,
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
    const lu = JSON.parse(
      gh([
        "api",
        "graphql",
        "-F",
        "owner={owner}",
        "-F",
        "name={repo}",
        "-F",
        `numero=${numero}`,
        "-f",
        "query=query($owner: String!, $name: String!, $numero: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $numero) { id isMergeQueueEnabled isInMergeQueue } } }",
      ]),
    ).data.repository.pullRequest;
    const file: FileDeFusion = {
      id: lu.id,
      exigee: lu.isMergeQueueEnabled === true,
      dedans: lu.isInMergeQueue === true,
    };
    if (file.dedans) {
      console.log(
        `PR ${numero} : déjà dans la file de fusion ; elle entre dans main quand son passage de la file est vert.`,
      );
      process.exit(0);
    }
    const r = spawnSync("gh", commandeFusion(numero, decision.tete, file), {
      stdio: "inherit",
    });
    if (r.status === 0 && file.exigee)
      console.log(
        `PR ${numero}, tête ${decision.tete.slice(0, 7)} : mise dans la file de fusion. Elle entre dans main quand le passage de la file est vert ; sinon elle en sort, se corrige et y retourne. Suivre : gh pr view ${numero} --json state`,
      );
    process.exit(r.status ?? 1);
  }
}
