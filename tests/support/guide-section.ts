// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDE_PAGES, type GuideRef } from "../../shared/guide";

/**
 * Ce qu'une aide nomme, lu dans la documentation (#185) : la page doit exister, et la section, s'il y
 * en a une, être le titre d'une de ses sections, écrit à l'identique. Rend ce titre, ou `undefined`
 * quand l'aide ne nomme que la page. Une page absente lève une erreur.
 */
export function sectionOf(guide: GuideRef): string | undefined {
  const page = readFileSync(
    join(import.meta.dir, "..", "..", GUIDE_PAGES[guide.page]),
    "utf8",
  );
  if (guide.section === undefined) return undefined;
  return page
    .split("\n")
    .map((line) => /^#{1,6} (.+?)\s*$/.exec(line)?.[1])
    .find((title) => title === guide.section);
}
