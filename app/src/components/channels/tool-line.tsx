import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import type { Unfinished } from "@/lib/plugins/tool-result";

/**
 * One line for one thing a Bot did.
 *
 * Every tool call in the transcript draws through this, so a browser action, an MCP call and a
 * refusal read as the same kind of event. Detail stays behind a disclosure so the transcript keeps a
 * single-line action rhythm.
 *
 * While it is still running the text shimmers, which is the only signal that the Bot is working on
 * something with nothing to show yet.
 */
/** A label this short stays on one line: "Asked you", "Searched the web", "Fetch". */
const SHORT_LABEL = 32;

export function ToolLine({
  face,
  icon,
  label,
  attempted,
  detail,
  running,
  refused,
  declined,
  failed,
  notYet,
  byYou,
  unfinished,
  bare,
  children,
}: {
  /**
   * Escouade (#540) : qui fait l'étape, avant tout le reste et hors du scintillement : la tête d'un
   * collègue IA consulté, qui dit son état par elle-même. Cachée aux lecteurs d'écran : le libellé le
   * nomme.
   */
  face?: ReactNode;
  /** Drawn before the label, small and muted. A group of steps puts its kinds here. */
  icon?: ReactNode;
  /** What was done, in a couple of words: "Searched Slack", "Filled in", "Read the page". */
  label: string;
  /**
   * What was tried, for a step that was refused: "Save file", not "Saved file". A refused step did
   * not happen, so its line says what was attempted. Without it the label is used.
   */
  attempted?: string;
  /** What it was done to. Muted, and truncated rather than wrapped. */
  detail?: string;
  running?: boolean;
  /** A policy or a boundary said no. Final: nothing the Bot does differently will help. */
  refused?: boolean;
  /**
   * Escouade (#2208) : avec `refused`, c'est la personne qui a refusé. Dit « Refusé », en gris : c'est
   * son choix, pas un blocage.
   */
  declined?: boolean;
  /** It was permitted and did not work. A different request might. */
  failed?: boolean;
  /**
   * Nothing was done yet, for an ordinary reason: a computer still starting turned the call away
   * before it reached anything. Muted like a success, because nothing went wrong, and labelled so it
   * does not read as one.
   */
  notYet?: boolean;
  /**
   * The step was handed to the person and they did it themselves. Muted like a success, because it
   * was done, and labelled so it does not read as the Bot having done it.
   */
  byYou?: boolean;
  /**
   * Escouade (#454) : l'étape n'a pas de résultat, et sa réponse le dit : « non exécutée », ou
   * « peut-être faite » (partie, elle a pu avoir lieu, par exemple avant un Stop). Muette comme une
   * étape faite, parce que rien n'a échoué, et dite en mots pour ne pas se lire comme faite.
   */
  unfinished?: Unfinished;
  /** Shown when the line is expanded. Without it the line is not expandable. */
  children?: ReactNode;
  /**
   * The expanded part grows with what it holds instead of scrolling, for children that bound
   * themselves: a group's list of steps, each of which folds its own result. One scrolling box
   * inside another left two scrollbars side by side.
   */
  bare?: boolean;
}) {
  const tone =
    refused && !declined
      ? "text-destructive"
      : failed
        ? "text-warning"
        : "text-muted-foreground";

  const text = (
    <span
      className={`inline-flex min-w-0 max-w-full items-baseline gap-1.5 text-sm ${tone} ${
        running ? "tool-line-running" : ""
      }`}
    >
      {icon ? <span className="shrink-0 self-center">{icon}</span> : null}
      {/*
       * Free to shrink, so a long label (a folded run's "Read 1 file, searched for 2 patterns and
       * listed 1 directory") wraps in a phone-width column instead of running past it. The detail
       * shrinks a hundred times faster, but even a hundred times faster still took a few pixels from
       * the label, enough to break "Asked you" over two lines beside a long question. So a label of a
       * few words never shrinks at all, and only a long one is left free to wrap.
       */}
      <span
        className={
          label.length <= SHORT_LABEL ? "shrink-0 whitespace-nowrap" : "min-w-0"
        }
      >
        {refused && declined
          ? t(
              `Refusé : ${attempted ?? label}`,
              `Declined: ${attempted ?? label}`,
            )
          : refused
            ? t(
                `Bloqué : ${attempted ?? label}`,
                `Blocked: ${attempted ?? label}`,
              )
            : failed
              ? t(`${label}, sans succès`, `${label}, didn't work`)
              : notYet
                ? t(`${label}, pas encore fait`, `${label}, not done yet`)
                : byYou
                  ? t(`${label}, fait par vous`, `${label}, done by you`)
                  : unfinished === "maybe-run"
                    ? t(`${label}, peut-être fait`, `${label}, maybe done`)
                    : unfinished === "not-run"
                      ? t(`${label}, non exécuté`, `${label}, not run`)
                      : unfinished === "allowed"
                        ? t(`${label}, autorisé`, `${label}, allowed`)
                        : label}
      </span>
      {detail ? (
        <span className="min-w-0 shrink-[100] truncate opacity-70">
          {detail}
        </span>
      ) : null}
    </span>
  );

  const line = face ? (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <span aria-hidden="true" className="flex shrink-0 items-center">
        {face}
      </span>
      {text}
    </span>
  ) : (
    text
  );

  if (!children) return <div className="my-1.5">{line}</div>;

  return (
    <details className="tool-line my-1.5 min-w-0">
      {/*
       * Native <details> owns expansion because SDK tool renderers can be re-invoked independently
       * of this component's React state.
       */}
      <summary
        className={`flex cursor-pointer list-none gap-1.5 ${face ? "items-center" : "items-baseline"}`}
      >
        <span
          aria-hidden
          className="tool-line-chevron shrink-0 text-xs text-muted-foreground transition-transform"
        >
          ▸
        </span>
        {line}
      </summary>
      {/*
       * Headings are cut down to the size of the surrounding text. A tool result is markdown a
       * server wrote for a model, so its `#` is a section marker rather than a page title.
       */}
      <div
        className={`mt-2 border-l pl-3 text-xs ${bare ? "" : "max-h-80 overflow-auto"} [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium`}
      >
        {children}
      </div>
    </details>
  );
}

/**
 * Escouade (#251) : ce qu'ouvre une étape dont l'appel a été refusé par la validation des entrées,
 * avant toute exécution. Une phrase pour la personne, dans sa langue, et le texte exact du runtime
 * replié dessous : il est écrit pour le modèle, en anglais, et ne sert qu'à qui veut le lire.
 *
 * Un `<details>` natif, comme la ligne qui le contient. Son chevron tourne par un groupe nommé, et
 * non par `.tool-line[open]`, qui le ferait tourner dès que la ligne autour est ouverte.
 */
export function InvalidCallBody({
  sentence,
  detail,
}: {
  sentence: string;
  detail: string;
}) {
  return (
    <div className="space-y-1.5">
      <p>{sentence}</p>
      <details className="group/technique min-w-0">
        <summary className="flex cursor-pointer list-none items-baseline gap-1.5 text-muted-foreground">
          <span
            aria-hidden
            className="shrink-0 text-xs transition-transform group-open/technique:rotate-90 motion-reduce:transition-none"
          >
            ▸
          </span>
          {t("Détail technique", "Technical detail")}
        </summary>
        <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-muted-foreground">
          {detail}
        </pre>
      </details>
    </div>
  );
}
