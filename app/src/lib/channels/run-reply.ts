import type { Message } from "@ag-ui/core";
import { runReply as choisir, type RunReply } from "@openbot/shared/run-reply";
import { GALLERY_COMPONENTS } from "@/lib/copilot/gallery-registry";
import { t } from "@/lib/i18n";

/** The line for a drawing whose title can't be read. */
export const DREW_SOMETHING = t(
  "Ouvrez la conversation pour voir ce qu'il a dessiné.",
  "Open the conversation to see what it drew.",
);

/**
 * What a turn told the person, chosen as the server chooses it (`@openbot/shared/run-reply`), with
 * this build's gallery. `authored` names the components this deployment's people wrote, which a Bot
 * draws as tools of those names.
 */
export function runReply(
  messages: readonly Message[],
  before: ReadonlySet<string>,
  authored: ReadonlySet<string> = new Set(),
): RunReply | null {
  return choisir(messages, before, {
    sansTitre: DREW_SOMETHING,
    titreDuHtml: headingOf,
    titreDe(name) {
      const component = GALLERY_COMPONENTS.find((each) => each.name === name);
      if (component)
        return component.kind === "decision" ? null : component.title;
      return authored.has(name) ? DREW_SOMETHING : undefined;
    },
  });
}

const oneLine = (text: string | null | undefined): string | null =>
  text?.replace(/\s+/g, " ").trim() || null;

/**
 * The first heading of an interface the Bot wrote, read from its markup without running any of it:
 * a document `DOMParser` makes is inert, so its scripts never run and its images never load.
 */
function headingOf(html: string): string | null {
  if (html.trim() === "") return null;
  const page = new DOMParser().parseFromString(html, "text/html");
  return (
    oneLine(page.querySelector("h1, h2, h3")?.textContent) ??
    oneLine(page.querySelector("title")?.textContent)
  );
}

/**
 * Escouade (#2202) : la ligne que le serveur vient d'écrire est-elle la réponse que cette page a déjà
 * à l'écran ? Le serveur en retire le Markdown et la coupe : seuls les lettres et les chiffres sont
 * comparés. Dans le doute, non : la page relit la conversation, ce qui ne perd rien.
 */
export function memeReponse(reply: string, line: string): boolean {
  const nu = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");
  const lue = nu(line);
  return lue !== "" && nu(reply).startsWith(lue);
}
