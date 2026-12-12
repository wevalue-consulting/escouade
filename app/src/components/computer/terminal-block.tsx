import {
  IconArrowUpRight,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconTerminal2,
} from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { Badge, type Tone } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import { showComputerView } from "@/lib/computers/panel-view";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TERMINAL_BACKGROUND, TERMINAL_TEXT } from "./terminal-theme";

/**
 * A command the Bot ran, drawn as a terminal: the prompt and the command, what it printed, and how it
 * exited. In the chat, where each `computer_run_command` is one of these, and in the Activity pane
 * beside the screen. The chat can fold a long successful result into one disclosure.
 *
 * The frame is the one the chat's coding cards are drawn in (`coding-tool-cards.tsx`): a sidebar-
 * coloured card with a header row. The body is the live terminal's own dark ground and colours
 * (`terminal-theme.ts`), so a command in the chat reads as the terminal it ran in, and clicking it
 * opens that terminal in the Computer panel.
 */

/** Lines shown before the rest fold away. A line or two past it is shown rather than folded. */
const SHOWN_LINES = 4;
// Une seule ligne de JSON peut occuper tout l’écran une fois renvoyée à la ligne.
const CHAT_OUTPUT_LIMIT = 320;

export type TerminalBlockStatus =
  | { state: "running" }
  | { state: "starting" }
  | { state: "exited"; exitCode: number; timedOut?: boolean }
  | {
      state: "blocked" | "declined" | "by-you" | "failed" | "maybe-done";
      reason?: string;
    };

function linesOf(text: string): string[] {
  const trimmed = text.replace(/\s+$/, "");
  return trimmed ? trimmed.split("\n") : [];
}

/** How it ended, in the header: clear at a glance, and in words a person reads. */
function StatusBadge({ status }: { status: TerminalBlockStatus }) {
  const [tone, label, icon]: [Tone, string, ReactNode] =
    status.state === "running"
      ? ["neutral", t("En cours", "Running"), null]
      : status.state === "starting"
        ? ["caution", t("Démarrage de l'ordinateur", "Computer starting"), null]
        : status.state === "exited"
          ? status.timedOut
            ? ["caution", t("Arrêté : trop long", "Stopped: too long"), null]
            : status.exitCode === 0
              ? [
                  "positive",
                  t("Code 0", "Exit 0"),
                  <IconCheck aria-hidden className="size-3" key="ok" />,
                ]
              : [
                  "negative",
                  t(`Code ${status.exitCode}`, `Exit ${status.exitCode}`),
                  null,
                ]
          : status.state === "blocked"
            ? ["negative", t("Bloqué", "Blocked"), null]
            : status.state === "declined"
              ? ["neutral", t("Refusé", "Declined"), null]
              : status.state === "by-you"
                ? ["neutral", t("Fait par vous", "Done by you"), null]
                : status.state === "maybe-done"
                  ? ["caution", t("Peut-être exécuté", "Maybe run"), null]
                  : ["negative", t("Non exécuté", "Didn't run"), null];
  return (
    <span
      className={cn(
        "shrink-0",
        status.state === "running" ? "tool-line-running" : undefined,
      )}
    >
      <Badge tone={tone}>
        <span className="inline-flex items-center gap-1">
          {icon}
          {label}
        </span>
      </Badge>
    </span>
  );
}

export function TerminalBlock({
  computerId,
  command,
  output,
  status,
  truncated,
  compactSuccess = false,
  label = t("A lancé une commande", "Ran a command"),
  aside,
}: {
  /** Whose terminal clicking opens. Absent, the block is only a record. */
  computerId?: string;
  command: string;
  /** What it printed, or the reason it did not run. */
  output: string;
  status: TerminalBlockStatus;
  /** The far side cut the output short; this is the end of it. */
  truncated?: boolean;
  /** The chat opts in only for confirmed success without diagnostics. */
  compactSuccess?: boolean;
  /** The header's words: "Ran a command", or a time in the Activity pane. */
  label?: ReactNode;
  /** Beside the status: a time, in the Activity pane. */
  aside?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const lines = linesOf(output);
  const longOutput = lines.length > SHOWN_LINES + 2;
  const compact =
    compactSuccess &&
    status.state === "exited" &&
    status.exitCode === 0 &&
    !status.timedOut &&
    (longOutput || output.length > CHAT_OUTPUT_LIMIT);
  const folds = longOutput && !compact;
  const shown = folds && !open ? lines.slice(-SHOWN_LINES) : lines;
  const finished = status.state !== "running" && status.state !== "starting";
  const ran = status.state === "exited";
  const openTerminal = computerId
    ? () => showComputerView(computerId, "terminal")
    : undefined;

  const body = (
    <>
      <div className="flex min-w-0 gap-2">
        <span
          aria-hidden
          className="shrink-0 select-none"
          style={{ color: TERMINAL_TEXT.prompt }}
        >
          $
        </span>
        <span className="min-w-0 whitespace-pre-wrap break-all">{command}</span>
      </div>
      {folds && !open ? (
        <div className="select-none" style={{ color: TERMINAL_TEXT.muted }}>
          {t(
            `… ${lines.length - SHOWN_LINES} lignes précédentes`,
            `… ${lines.length - SHOWN_LINES} earlier lines`,
          )}
        </div>
      ) : null}
      {shown.length ? (
        <pre
          className="m-0 whitespace-pre-wrap break-words font-mono"
          style={{
            color: ran ? TERMINAL_TEXT.foreground : TERMINAL_TEXT.muted,
          }}
        >
          {compact ? output : shown.join("\n")}
        </pre>
      ) : finished && ran ? (
        <div className="italic" style={{ color: TERMINAL_TEXT.muted }}>
          {t("Rien ne s'est affiché.", "It printed nothing.")}
        </div>
      ) : null}
    </>
  );

  return (
    <section
      aria-label={typeof label === "string" ? label : t("Commande", "Command")}
      className="my-1.5 flex w-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-sidebar p-1.5 dark:border-white/10"
    >
      <header className="flex h-7 min-w-0 items-center gap-2 px-1 text-xs">
        <IconTerminal2
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {compact ? t("Commande réussie", "Command succeeded") : label}
        </span>
        {aside}
        {compact ? (
          <Button
            aria-expanded={open}
            aria-label={t("Détails de la commande", "Command details")}
            data-read-command={open ? undefined : ""}
            onClick={() => setOpen((was) => !was)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("Détails", "Details")}
            {open ? (
              <IconChevronUp aria-hidden />
            ) : (
              <IconChevronDown aria-hidden />
            )}
          </Button>
        ) : (
          <StatusBadge status={status} />
        )}
        {openTerminal ? (
          <Button
            aria-label={t("Ouvrir dans le terminal", "Open in the terminal")}
            className="text-muted-foreground"
            onClick={openTerminal}
            size="icon-xs"
            title={t("Ouvrir dans le terminal", "Open in the terminal")}
            variant="ghost"
          >
            <IconArrowUpRight />
          </Button>
        ) : null}
      </header>
      {compact && !open && truncated && (
        <span className="px-1 text-xs text-muted-foreground">
          {t(
            "Seule la fin du résultat est disponible.",
            "Only the end of the output is available.",
          )}
        </span>
      )}
      <div
        className="min-w-0 overflow-hidden rounded-lg ring-1 ring-black/10 dark:ring-white/15"
        hidden={compact && !open}
        style={{ background: TERMINAL_BACKGROUND }}
      >
        {openTerminal ? (
          <button
            className="block w-full cursor-pointer px-3 py-2 text-left font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openTerminal}
            style={{ color: TERMINAL_TEXT.foreground }}
            type="button"
          >
            {body}
          </button>
        ) : (
          <div
            className="px-3 py-2 font-mono text-xs leading-5"
            style={{ color: TERMINAL_TEXT.foreground }}
          >
            {body}
          </div>
        )}
        {compact || folds || truncated ? (
          <div className="flex items-center justify-between gap-2 border-white/10 border-t px-1.5 py-1">
            {compact ? (
              <StatusBadge status={status} />
            ) : folds ? (
              <Button
                aria-expanded={open}
                className="text-white/70 hover:bg-white/10 hover:text-white"
                onClick={() => setOpen((was) => !was)}
                size="xs"
                variant="ghost"
              >
                {open ? <IconChevronUp /> : <IconChevronDown />}
                {open
                  ? t("Afficher moins", "Show less")
                  : t(
                      `Afficher les ${lines.length} lignes`,
                      `Show all ${lines.length} lines`,
                    )}
              </Button>
            ) : (
              <span />
            )}
            {truncated ? (
              <span className="px-1.5 text-[11px] text-white/60">
                {t(
                  "Sortie longue. En voici la fin.",
                  "Long output. This is the end of it.",
                )}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** What a command's result says about how it ended, for the block's badge. */
export function commandStatus(input: {
  running: boolean;
  starting?: boolean;
  refused?: boolean;
  declined?: boolean;
  byYou?: boolean;
  exitCode?: number;
  timedOut?: boolean;
  failed?: boolean;
  /** Escouade (#454) : arrêtée par le Stop une fois partie, la commande a peut-être tourné. */
  maybeDone?: boolean;
}): TerminalBlockStatus {
  if (input.running) return { state: "running" };
  if (input.starting) return { state: "starting" };
  if (input.declined) return { state: "declined" };
  if (input.refused) return { state: "blocked" };
  if (input.byYou) return { state: "by-you" };
  if (typeof input.exitCode === "number")
    return {
      state: "exited",
      exitCode: input.exitCode,
      ...(input.timedOut ? { timedOut: true } : {}),
    };
  if (input.maybeDone) return { state: "maybe-done" };
  return input.failed ? { state: "failed" } : { state: "exited", exitCode: 0 };
}
