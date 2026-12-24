// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Page } from "playwright";

/**
 * Un document que le navigateur montre sans page HTML : un PDF, une image, un son, une vidéo (#1972).
 *
 * Il n'a ni titre, ni texte, ni élément à lire. L'ordinateur rendait donc une page vide, et le collègue IA
 * pouvait conclure que le document l'était. La phrase est la sienne, pas celle de la page : elle ne cite
 * rien d'elle.
 */
const HOW =
  "The page is not empty, but none of its content was read, so do not say what it contains or that it is blank. Read it another way, such as a connected app that opens documents, or ask the person to attach the file.";

export function unreadNotice(contentType: string): string | undefined {
  const type = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (type === "application/pdf")
    return `This address is a PDF document, which this browser shows but cannot read. ${HOW}`;
  // `application/ogg` est un son ou une vidéo : le type ne dit pas lequel, « un son » suffit.
  const kind =
    type === "application/ogg"
      ? "audio"
      : /^(image|audio|video)\//.exec(type)?.[1];
  // Un dessin SVG aussi : il n'a pas de page dont lire le texte, même quand il en dessine.
  if (kind)
    return `This address is ${kind === "video" ? "a video" : `an ${kind} file`}, which this browser shows but cannot read. ${HOW}`;
  return undefined;
}

/** Le type se lit en quelques millisecondes : au-delà, la page ne répond pas. */
const TYPE_TIMEOUT_MS = 2_000;

/** À étaler dans ce que l'ordinateur rend de la page : rien pour une page qui se lit. */
export async function unreadDocument(
  target: Page,
): Promise<{ unread?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const type = await Promise.race([
    target
      .evaluate(() => {
        const type: unknown = document.contentType;
        return typeof type === "string" ? type : undefined;
      })
      .catch(() => undefined),
    // Une page figée ne répond jamais à `evaluate`, qui n'a pas de délai : ce qui suit dira qu'elle l'est.
    new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, TYPE_TIMEOUT_MS, undefined);
    }),
  ]);
  clearTimeout(timer);
  const unread = type && unreadNotice(type);
  return unread ? { unread } : {};
}
