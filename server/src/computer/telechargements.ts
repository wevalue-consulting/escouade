// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1969) : ce que l'ordinateur dit d'un fichier que la page a fait télécharger
 * (`agent-computer/src/downloads.ts`), revérifié, et la phrase que le collègue IA en lit.
 *
 * Le nom vient de la page : il reste dans `downloads`, un champ que l'enveloppe des contenus non fiables
 * nomme, et n'entre jamais dans `downloadNote`, qui est de nous. Un ordinateur d'avant #1969 ne dit
 * rien, et la réponse ne change pas.
 */
export type ComputerDownloadReport =
  | { name: string; state: "ready"; id: string; bytes: number }
  | { name: string; state: "running" }
  | { name: string; state: "lost"; problem: DownloadProblem };

export type DownloadProblem = keyof typeof PROBLEMS;

const PROBLEMS = {
  too_large: "it is larger than the 1,000,000 bytes a workspace file may have",
  too_slow: "it took too long to arrive",
  too_many: "too many files came at once, and only five can wait",
  interrupted: "it was cut off before it finished",
} as const;

/** L'identifiant d'un fichier en attente, tel que l'ordinateur les fait. */
export const DOWNLOAD_ID = /^download-[0-9a-f]{8}$/;

export const DOWNLOAD_ALONE =
  "Give either contents, or download with the id of a downloaded file, never both. A downloaded file cannot be appended.";

const MAX_REPORTED = 20;

function checked(value: unknown): ComputerDownloadReport | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { name, state, id, bytes, problem } = value as Record<string, unknown>;
  if (typeof name !== "string") return undefined;
  const shown = name.replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 200);
  if (state === "running") return { name: shown, state };
  if (state === "lost")
    return {
      name: shown,
      state,
      problem:
        typeof problem === "string" && Object.hasOwn(PROBLEMS, problem)
          ? (problem as DownloadProblem)
          : "interrupted",
    };
  if (
    state === "ready" &&
    typeof id === "string" &&
    DOWNLOAD_ID.test(id) &&
    typeof bytes === "number" &&
    Number.isSafeInteger(bytes) &&
    bytes >= 0
  )
    return { name: shown, state, id, bytes };
  return undefined;
}

/** Ce que le collègue IA doit faire de chaque fichier. Rien de la page n'y entre. */
function noteFor(
  reports: readonly ComputerDownloadReport[],
  insteadOfPage: boolean,
  unlisted: number,
): string {
  const sentences = [
    insteadOfPage
      ? "That address is a file: the browser started a download and stayed on the page it was on."
      : "The page started a download.",
  ];
  for (const report of reports) {
    if (report.state === "ready")
      sentences.push(
        `The file ${report.id} (${report.bytes} bytes) is not in your workspace yet. To keep it, call computer_write_file with download set to "${report.id}" and a path you choose, then read it from there. Do it now: the file waits only until your browser closes or five newer files arrive. Do not say you have it before that.`,
      );
    else if (report.state === "running")
      sentences.push(
        "A file is still arriving, and you do not have it yet. Take a snapshot in a moment: the answer will say what became of it.",
      );
  }
  for (const problem of Object.keys(PROBLEMS) as DownloadProblem[]) {
    const count = reports.filter(
      (report) => report.state === "lost" && report.problem === problem,
    ).length;
    if (count === 1)
      sentences.push(
        `A file was not kept: ${PROBLEMS[problem]}. Tell the person you do not have it.`,
      );
    else if (count > 1)
      sentences.push(
        `${count} files were not kept: ${PROBLEMS[problem]}. Tell the person you do not have them.`,
      );
  }
  if (unlisted > 0)
    sentences.push(
      `More files came than are listed here: ${unlisted} not listed, and you do not have them. Tell the person.`,
    );
  if (reports.length === 0 && unlisted === 0)
    sentences.push(
      "The file was not kept. Tell the person you do not have it.",
    );
  return sentences.join(" ");
}

/**
 * La réponse de l'ordinateur, ses téléchargements revérifiés et dits. Sans téléchargement, la réponse
 * reste la même, au champ près d'un ordinateur qui enverrait autre chose qu'une liste.
 */
export function withDownloads<T extends object>(
  result: T,
): T & { downloads?: ComputerDownloadReport[]; downloadNote?: string } {
  const {
    downloads,
    moreDownloads,
    startedDownload,
    downloadNote: _ours,
    ...rest
  } = result as T & {
    downloads?: unknown;
    moreDownloads?: unknown;
    startedDownload?: unknown;
    downloadNote?: unknown;
  };
  const listed = Array.isArray(downloads) ? downloads : [];
  const reports = listed
    .slice(0, MAX_REPORTED)
    .map(checked)
    .filter((report) => report !== undefined);
  const unlisted =
    Math.max(0, listed.length - MAX_REPORTED) +
    (typeof moreDownloads === "number" &&
    Number.isSafeInteger(moreDownloads) &&
    moreDownloads > 0
      ? moreDownloads
      : 0);
  if (reports.length === 0 && unlisted === 0 && startedDownload !== true)
    return rest as T;
  return {
    ...(rest as T),
    ...(reports.length > 0 ? { downloads: reports } : {}),
    downloadNote: noteFor(reports, startedDownload === true, unlisted),
  };
}
