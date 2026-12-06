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
  return headingsOf(page).find((title) => title === guide.section);
}

/**
 * Les titres d'une page Markdown, sans leurs `#`, dans l'ordre (#248). Une ligne `#` dans un bloc de
 * code (entre ``` ou ~~~, indenté ou non) est un commentaire de script, pas un titre. Un bloc se ferme
 * par une ligne du même caractère, au moins aussi longue ; laissé ouvert, il court jusqu'à la fin.
 */
export function headingsOf(markdown: string): string[] {
  const titles: string[] = [];
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const run = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence !== undefined) {
      const closes =
        run !== undefined &&
        run[0] === fence[0] &&
        run.length >= fence.length &&
        line.trim() === run;
      if (closes) fence = undefined;
      continue;
    }
    if (run !== undefined) {
      fence = run;
      continue;
    }
    const title = line.match(/^#{1,6} (.+?)\s*$/)?.[1];
    if (title !== undefined) titles.push(title);
  }
  return titles;
}
