import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal as ScreenModel } from "@xterm/headless";
import {
  CONTINUED_PREFIX,
  createMarkScanner,
  MARK_OSC,
  type ShellMark,
  STARTED,
} from "./shell-marks";

/**
 * The Bot's live shell: one bash in a pseudo-terminal for each Bot's computer.
 *
 * WHY ONE. A command used to be a throwaway `bash -c`, and its output was text on a web page. A
 * person could neither watch it as a terminal nor take the keyboard. Here the Bot's commands are
 * typed into one shell that stays up, so whoever watches sees each command typed and its output as
 * it streams, `cd` and the environment carry over from one command to the next, and a person holding
 * the wheel types into the same shell the Bot carries on in once they hand it back.
 *
 * THE BOT STILL GETS AN ANSWER. Each command's output and real exit code come back as before, with
 * the same limits on time and size. The shell marks where each command starts and ends with escape
 * sequences only the computer can predict (shell-marks.ts).
 *
 * WHAT IT IS NOT. Nothing here decides whether a command may run or who may type. The gateway judges
 * the Bot's commands, and the computer's wheel (control.ts) decides who holds the keyboard. This file
 * is the hands.
 *
 * WHO WATCHES. Any number of viewers, each sent the screen as it is now (rebuilt from a headless
 * xterm.js with its serialize add-on, the way xterm.js recommends restoring a terminal on reconnect)
 * and then the live bytes. A viewer that falls behind is not allowed to slow the shell down: it stops
 * being sent bytes, and once it has caught up it is sent the screen again.
 */

/** Columns and rows before any viewer has said how big its terminal is. */
const DEFAULT_COLS = 100;
const DEFAULT_ROWS = 30;
/** The range a viewer may resize to. Outside it is a broken client, not a terminal. */
const MIN_COLS = 20;
const MAX_COLS = 400;
const MIN_ROWS = 5;
const MAX_ROWS = 200;

/** Lines of history a viewer who arrives late is sent. */
const SCROLLBACK_LINES = 2_000;

/**
 * Flow control for viewers, after xterm.js's own guide: a viewer acknowledges what it has drawn, and
 * past the high mark it is sent nothing until it is back under the low one. Then it is sent the
 * screen as it is, which costs less than every byte it missed and ends in the same place.
 */
export const VIEWER_HIGH_WATER = 512 * 1024;
export const VIEWER_LOW_WATER = 64 * 1024;

/** How long a shell may take to show its first prompt before starting it is called a failure. */
const START_TIMEOUT_MS = 15_000;
/** How long the Bot waits for a shell a person was using to come back to its prompt. */
const PROMPT_GRACE_MS = 750;
/** Between asking a command to stop and making it. */
const INTERRUPT_GRACE_MS = 2_000;
/**
 * An unfinished command is dropped with Ctrl-C, and bash can leave that Ctrl-C half done (#135; see
 * `abandon` in `execute`). Until the end mark comes, bash is woken this often, and past the limit the
 * shell is ended, as for a command that would not stop.
 */
const ABANDON_NUDGE_MS = 200;
const ABANDON_LIMIT_MS = 2_000;
/** A shell nobody is watching or using is stopped after this, and starts again when it is next needed. */
const IDLE_MS = 60 * 60 * 1000;
/** A command's output kept while it arrives, trimmed from the start past twice this. */
const MAX_KEPT_OUTPUT = 64 * 1024;
const MAX_HELD_OUTPUT = MAX_KEPT_OUTPUT * 2;

/** What the terminal says when its shell ends. A person watching reads these. */
const SHELL_ENDED = "The shell ended. A new one starts when it's next used.";
const COMMAND_WOULD_NOT_STOP =
  "The command didn't stop, so the shell ended. A new one starts when it's next used.";
const INCOMPLETE_WOULD_NOT_DROP =
  "The shell kept waiting for the rest of a command, so it ended. A new one starts when it's next used.";

/** What a command's run reports, before the shell module shapes it for the HTTP answer. */
export type CommandOutcome = {
  /** What the command printed, as raw terminal text. */
  raw: string;
  /** Text was dropped from the start while it arrived, so `raw` is the end of it. */
  dropped: boolean;
  exitCode: number;
  timedOut: boolean;
  stopped: boolean;
  /** The command was never typed: the shell was busy with something a person started. */
  busy: boolean;
  /** The shell was still waiting for the rest of the command, so it was abandoned. */
  incomplete: boolean;
  /**
   * Escouade (#149) : le shell qui a reçu la commande s'est terminé sous elle, tué par un signal.
   * Remplacé par `stopShell`, qui envoie SIGKILL (une commande inachevée qu'il ne lâchait pas, une
   * commande qui ne s'arrêtait pas, un redémarrage), ou planté, y compris par un `kill -9 $$` de la
   * commande elle-même. La commande suivante part d'un shell neuf : le dossier courant, les
   * variables, les fonctions et les alias d'avant sont perdus. Une fin avec un code n'en est pas
   * une : un `exit`, mais aussi un `set -e` suivi d'un échec, ou un `source` d'un fichier qui fait
   * `exit`.
   */
  ended: boolean;
};

/** Where a viewer's bytes go. Binary is terminal output; text is a JSON message. */
export type ViewerSink = {
  binary(bytes: Uint8Array): void;
  text(message: Record<string, unknown>): void;
};

export type ViewerHandle = {
  /** The viewer has drawn this many more bytes. */
  ack(bytes: number): void;
  detach(): void;
};

type Viewer = {
  sink: ViewerSink;
  /** Waiting for its first screen. Bytes that arrive meanwhile are kept to follow it. */
  syncing: boolean;
  pending: Uint8Array[];
  pendingBytes: number;
  /** Sent and not yet acknowledged. */
  unacked: number;
  /** Past the high mark: sent nothing until it is back under the low one. */
  behind: boolean;
};

type Run = {
  nonce: string;
  /** Escouade (#302) : `ended` dès sa marque de fin. Plus rien ne s'ajoute alors à sa sortie. */
  phase: "echo" | "output" | "ended";
  out: string;
  dropped: boolean;
  incomplete: boolean;
  timedOut: boolean;
  stopped: boolean;
  /** Its shell ended under it, and not by an `exit`: see `CommandOutcome.ended`. */
  ended: boolean;
  finish: (status: number) => void;
  /** The shell is waiting for the rest of this command: drop it. */
  abandon: () => void;
};

type Running = {
  process: Bun.Subprocess;
  terminal: Bun.Terminal;
  directory: string;
  turnFile: string;
  startedAt: number;
  /** Resolves once the shell has drawn its first prompt. */
  ready: Promise<void>;
};

export type LiveShellOptions = {
  /** Where the shell starts. The Bot's workspace. */
  cwd: string;
  /** The environment it starts with, asked each time a shell starts. */
  env: () => Record<string, string>;
  /** The bash to run. Found on PATH when absent; see `findBash`. */
  bash?: string;
};

/**
 * A bash new enough for the marks: `PS0` arrived in 4.4. The image's is 5.2. A Mac's own
 * `/bin/bash` is 3.2, so on a developer's machine this finds a newer one on PATH.
 *
 * Escouade (#301) : chaque `bash` du PATH est essayé, dans l'ordre, et plus seulement le premier.
 * Un Mac dont le PATH met `/bin` avant `/opt/homebrew/bin` (celui d'une session d'agent, par
 * exemple) n'y trouvait que le bash 3.2, et aucun shell ne démarrait.
 */
let foundBash: string | undefined;
export function findBash(): string {
  foundBash ??= findBashOn(process.env.PATH ?? "");
  return foundBash;
}

/**
 * Escouade (#301) : le premier bash en 4.4 ou plus, parmi `tryFirst` puis chaque `bash` de `path`,
 * dans l'ordre de ses dossiers. `/bin/bash` passe en premier, comme avant : sous Linux, l'image
 * garde le même bash. Sur un Mac, c'est le 3.2, et le PATH décide.
 *
 * Sans cache, et sans lire l'environnement : un test lui donne son propre PATH, sans le bash de la
 * machine. Un candidat qui ne démarre pas, ne répond pas dans le délai de la sonde, ou ne dit pas
 * sa version, est passé. Faute d'un bash assez récent, l'erreur nomme chaque bash trouvé et sa
 * version.
 *
 * Escouade (#374) : un candidat qui a dépassé le délai est dit en retard, avec le délai, et non
 * muet. L'erreur ne conseille plus alors d'installer un bash : celui qui n'a pas répondu à temps
 * peut n'être que lent (une machine chargée), et le shell suivant refait la recherche, puisque
 * `findBash` ne garde pas un échec.
 */
export function findBashOn(
  path: string,
  tryFirst: readonly string[] = ["/bin/bash"],
): string {
  const onPath = path
    .split(delimiter)
    // Un dossier vide vaut le dossier courant : rien à y chercher.
    .filter((directory) => directory !== "")
    .map((directory) => Bun.which("bash", { PATH: directory }));
  const candidates = [
    ...new Set(
      [...tryFirst, ...onPath].filter(
        (candidate): candidate is string => typeof candidate === "string",
      ),
    ),
  ];
  const found: string[] = [];
  let late = false;
  for (const candidate of candidates) {
    const version = bashVersion(candidate);
    if (version === "late") {
      late = true;
      found.push(
        `${candidate} did not answer within ${BASH_PROBE_TIMEOUT_MS / 1000} s`,
      );
      continue;
    }
    if (
      version &&
      (version.major > 4 || (version.major === 4 && version.minor >= 4))
    )
      return candidate;
    found.push(
      version
        ? `${candidate} is ${version.major}.${version.minor}`
        : `${candidate} did not give its version`,
    );
  }
  const tried = found.length > 0 ? ` (${found.join("; ")})` : "";
  const advice = late
    ? "A bash that did not answer in time may only be slow; the next shell to start will look again."
    : "Put one on PATH.";
  throw new Error(
    `The computer's shell needs bash 4.4 or newer, and none was found${tried}. ${advice}`,
  );
}

/**
 * Escouade (#301) : le temps que la sonde laisse à un bash, qui répond en quelques millisecondes.
 * La sonde bloque le processus de l'ordinateur : un candidat qui ne répond pas ne doit pas le figer.
 */
const BASH_PROBE_TIMEOUT_MS = 3_000;

/**
 * Escouade (#301) : la version d'un bash, `"late"` s'il a dépassé le délai, ou rien s'il ne démarre
 * pas ou ne la dit pas.
 *
 * Au-delà du délai, le candidat est tué par SIGKILL, qu'on ne peut ni ignorer ni intercepter, et
 * Bun rend `exitedDueToTimeout` : il est passé. La sonde tourne sans `BASH_ENV`, car `bash -c`
 * exécuterait d'abord le fichier qu'il nomme, et ce que ce fichier écrit se mêlerait à la version.
 *
 * Escouade (#374) : le délai dépassé se lit avant le code de sortie. Bun le dépasse aussi quand le
 * candidat a dit une version et fini, mais qu'un processus qu'il a lancé garde sa sortie ouverte :
 * `exitCode` vaut alors 0 (mesuré avec Bun 1.4.3). Un tel candidat a tenu l'ordinateur tout le
 * délai, et ce n'est pas un bash : il est passé comme les autres.
 *
 * Escouade (#374) : la sonde tourne dans son propre groupe de processus (`detached`, soit `setsid`),
 * et ce groupe est tué après elle, qu'elle ait fini ou dépassé le délai. SIGKILL au délai n'atteint
 * que le candidat : ce qu'il a lancé lui survivait, rattaché au processus 1. Un vrai bash ne lance
 * rien pour un `echo`, qui est interne : son groupe est déjà vide, et le signal ne trouve personne.
 */
function bashVersion(
  candidate: string,
): { major: number; minor: number } | "late" | undefined {
  let answer: string;
  try {
    const probe = Bun.spawnSync(
      [
        candidate,
        "-c",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: bash expands this, not JavaScript.
        'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"',
      ],
      {
        env: { ...process.env, BASH_ENV: undefined },
        timeout: BASH_PROBE_TIMEOUT_MS,
        killSignal: "SIGKILL",
        detached: true,
      },
    );
    stopGroup(probe.pid);
    if (probe.exitedDueToTimeout) return "late";
    if (probe.exitCode !== 0) return undefined;
    answer = probe.stdout.toString();
  } catch {
    return undefined;
  }
  const [major, minor] = answer.trim().split(" ").map(Number);
  if (
    major === undefined ||
    minor === undefined ||
    !Number.isInteger(major) ||
    !Number.isInteger(minor)
  )
    return undefined;
  return { major, minor };
}

/**
 * Escouade (#374) : tue le groupe de processus d'une sonde, mené par `pid`. Seulement pour le PID
 * d'un enfant : `kill(-0)` viserait le groupe de l'ordinateur lui-même, et `kill(-1)` tous les
 * processus qu'il peut atteindre.
 */
function stopGroup(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Plus personne dans le groupe : la sonde n'a rien laissé derrière elle.
  }
}

/**
 * The shell's own startup file, written outside the workspace.
 *
 * Not the workspace's `.bashrc` or `.bash_profile`: HOME is the workspace, a Bot writes files there,
 * and a startup file it wrote would run before every later command while the audit trail recorded only
 * what was asked for. `INPUTRC` points at a file next to this one for the same reason, since readline
 * reads `~/.inputrc` and that can rebind Enter.
 *
 * The marks' variables are read-only, so neither the Bot nor a person can switch them off by accident
 * and leave every later command waiting for an end that never comes. PS1 stays theirs.
 *
 * `PS2` reads the command's nonce when it is shown, through a command substitution: bash expands one
 * in a prompt only with `promptvars` on, so the end mark's function turns it back on before every
 * prompt.
 */
function startupFile(turnFile: string): string {
  return `# The Bot's live shell. Written by the computer; see agent-computer/src/live-shell.ts.
set +o histexpand
unset HISTFILE MAILCHECK MAILPATH
HISTSIZE=2000
shopt -s checkwinsize
stty -ixon 2>/dev/null
__openbot_prompt() {
  local status=$?
  local turn=
  shopt -s promptvars
  IFS= read -r turn < '${turnFile}' 2>/dev/null
  printf '\\033]${MARK_OSC};D;%s;%s\\007' "$turn" "$status"
}
__openbot_turn() {
  local turn=
  IFS= read -r turn < '${turnFile}' 2>/dev/null
  printf '%s' "$turn"
}
PROMPT_COMMAND=__openbot_prompt
PS0='${STARTED.replace("\x1b", "\\033").replace("\x07", "\\007")}'
PS1='\\[\\033[38;5;147m\\]\\w\\[\\033[0m\\] \\$ '
PS2='\\[${CONTINUED_PREFIX.replace("\x1b", "\\033")}$(__openbot_turn)\\007\\]> '
readonly PROMPT_COMMAND PS0 PS2
readonly -f __openbot_prompt __openbot_turn
`;
}

const INPUTRC = `set enable-bracketed-paste on
set enable-active-region off
set bell-style none
`;

/** The process group in the shell's foreground, when it is not the shell itself. */
function foregroundGroup(shellPid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${shellPid}/stat`, "utf8");
    // Fields after the command name, which is in parentheses and may contain spaces.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const group = Number(fields[5]);
    return Number.isInteger(group) && group > 0 && group !== shellPid
      ? group
      : undefined;
  } catch {
    // Not Linux. `ps` says the same thing on a Mac, where the tests run too.
    const probe = Bun.spawnSync(["ps", "-o", "tpgid=", "-p", String(shellPid)]);
    const group = Number(probe.stdout.toString().trim());
    return Number.isInteger(group) && group > 0 && group !== shellPid
      ? group
      : undefined;
  }
}

function clampSize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * A command as it is typed: bracketed paste, so newlines, tabs and quotes arrive as text in the
 * shell's line rather than as Enter, completion or anything else. The one sequence that could end
 * the paste early is removed, and carriage returns become newlines.
 */
function typed(command: string): string {
  const text = command
    .replace(/\r\n?/g, "\n")
    .replaceAll("\x1b[201~", "")
    .replace(/\n+$/, "");
  // Ctrl-E Ctrl-U first: clear anything a person left half typed on the line.
  return `\x05\x15\x1b[200~${text}\x1b[201~\r`;
}

export function createLiveShell(options: LiveShellOptions) {
  let cols = DEFAULT_COLS;
  let rows = DEFAULT_ROWS;
  let running: Running | undefined;
  let atPrompt = false;
  let promptWaiters: Array<() => void> = [];
  let run: Run | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** What the terminal says when the shell being stopped has gone. */
  let endingReason: string | undefined;
  const viewers = new Set<Viewer>();

  const screen = new ScreenModel({
    cols,
    rows,
    scrollback: SCROLLBACK_LINES,
    allowProposedApi: true,
  });
  const serializer = new SerializeAddon();
  screen.loadAddon(
    serializer as unknown as Parameters<typeof screen.loadAddon>[0],
  );

  const scanner = createMarkScanner();
  let decoder = new TextDecoder();
  const encoder = new TextEncoder();

  function touch() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (viewers.size === 0 && !run && running) stopShell();
    }, IDLE_MS);
    // A shell nobody uses must not hold the computer's process open on its own.
    (idleTimer as { unref?: () => void }).unref?.();
  }

  /** Write to the screen model and every viewer, as if the shell had printed it. */
  function show(bytes: Uint8Array) {
    screen.write(bytes);
    for (const viewer of viewers) deliver(viewer, bytes);
  }

  function notice(text: string) {
    show(encoder.encode(`\r\n\x1b[2m${text}\x1b[0m\r\n`));
  }

  function deliver(viewer: Viewer, bytes: Uint8Array) {
    if (viewer.syncing) {
      viewer.pending.push(bytes);
      viewer.pendingBytes += bytes.byteLength;
      // A viewer whose first screen is slow to arrive is sent a fresher one rather than a backlog.
      if (viewer.pendingBytes > VIEWER_HIGH_WATER) {
        viewer.pending = [];
        viewer.pendingBytes = 0;
        viewer.behind = true;
      }
      return;
    }
    if (viewer.behind) return;
    if (viewer.unacked > VIEWER_HIGH_WATER) {
      viewer.behind = true;
      return;
    }
    viewer.unacked += bytes.byteLength;
    try {
      viewer.sink.binary(bytes);
    } catch {
      viewers.delete(viewer);
    }
  }

  /**
   * Send a viewer the screen as it is, then whatever arrived while it was being prepared.
   *
   * The screen model parses asynchronously. An empty write's callback runs once everything before it
   * is parsed and before anything after it is, so the screen serialized there is exactly the bytes
   * that came before the viewer asked, and the ones queued in `pending` are exactly the rest.
   */
  function sync(viewer: Viewer) {
    viewer.syncing = true;
    viewer.pending = [];
    viewer.pendingBytes = 0;
    screen.write("", () => {
      if (!viewers.has(viewer)) return;
      const snapshot = encoder.encode(
        serializer.serialize({ scrollback: SCROLLBACK_LINES }),
      );
      const pending = viewer.pending;
      const overflowed = viewer.behind;
      viewer.syncing = false;
      viewer.pending = [];
      viewer.pendingBytes = 0;
      viewer.behind = false;
      // The screen is sent whole whatever its size, so it is not counted against the high mark: a
      // long, colourful screen counted there would leave a viewer sent nothing but screens.
      viewer.unacked = 0;
      try {
        viewer.sink.text({ type: "snapshot", cols, rows });
        if (snapshot.byteLength > 0) viewer.sink.binary(snapshot);
        if (!overflowed) for (const bytes of pending) deliver(viewer, bytes);
        viewer.sink.text({ type: "ready" });
      } catch {
        viewers.delete(viewer);
        return;
      }
      // Bytes dropped while it waited: the screen it has is already stale, so send a fresh one.
      if (overflowed) sync(viewer);
    });
  }

  function onMark(mark: ShellMark) {
    if (mark.kind === "started") {
      atPrompt = false;
      if (run && run.phase === "echo") run.phase = "output";
      return;
    }
    if (mark.kind === "continued") {
      atPrompt = false;
      /*
       * The shell wants the rest of a command the Bot sent whole: it is unfinished, so abandon it.
       * Only with this command's nonce. One that a command printed (a file it reads, a page it
       * fetches) has another nonce or none, and is output: pressing Ctrl-C for it would interrupt a
       * command that was never unfinished, or the next one if it came after the end, and the
       * abandon would end the shell if the command took no notice. Not "before the start mark"
       * either: a command of several lines gets a start mark for each line that runs, so bash can
       * ask for the rest of a later line after one.
       */
      if (run && mark.nonce === run.nonce && !run.incomplete) {
        run.incomplete = true;
        run.abandon();
      }
      return;
    }
    atPrompt = true;
    const waiters = promptWaiters;
    promptWaiters = [];
    for (const wake of waiters) wake();
    if (run && mark.nonce === run.nonce) {
      /*
       * Escouade (#302) : la sortie de la commande s'arrête à sa marque de fin, et pas un octet après.
       * Bash écrit l'invite juste derrière la marque, et les deux arrivent souvent dans la même
       * lecture du pty : presque toujours sous Linux, plus rarement sur un Mac chargé. `finish` ne
       * rend la main à `execute` qu'une fois toute la lecture parcourue, et le texte qui suit la
       * marque passait encore par `onText`. Le scanner retient une fin courte qui commence par un
       * échappement, mais une invite plus longue (un dossier profond) sortait jusqu'à son dernier
       * échappement : le dossier courant finissait la sortie de la commande.
       */
      run.phase = "ended";
      run.finish(mark.status);
    }
  }

  function onText(text: string) {
    if (run?.phase !== "output") return;
    run.out += text;
    // Trimmed while it arrives, so a flood cannot grow without limit; the flag says it happened.
    if (run.out.length > MAX_HELD_OUTPUT) {
      run.out = run.out.slice(-MAX_KEPT_OUTPUT);
      run.dropped = true;
    }
  }

  function onData(bytes: Uint8Array) {
    show(bytes);
    for (const event of scanner.feed(decoder.decode(bytes, { stream: true }))) {
      if (event.type === "text") onText(event.text);
      else onMark(event.mark);
    }
  }

  function spawnShell(): Running {
    /*
     * Escouade (#380) : le bash d'abord, avant de rien créer. `findBash` lève faute d'un bash assez
     * récent, et il était appelé après coup : chaque essai laissait le dossier `.openbot-shell-*`
     * déjà écrit, et l'attente de sa première invite dans `promptWaiters`. Le shell suivant refait
     * la recherche, et chaque échec en laissait un de plus.
     */
    const bash = options.bash ?? findBash();
    const directory = mkdtempSync(join(tmpdir(), ".openbot-shell-"));
    /*
     * Escouade (#392) : le dossier part aussi quand ce qui suit sa création échoue. `Bun.spawn` lève
     * quand la limite de processus est atteinte (`EAGAIN`) ou que `options.bash` n'existe pas
     * (`ENOENT`), et l'écriture d'un fichier lève sur un disque plein (`ENOSPC`). Chaque essai
     * laissait son `.openbot-shell-*`, et le shell suivant refait l'essai. Une fois le shell lancé,
     * le dossier est à `onExit`, qui le retire à sa fin.
     */
    try {
      const turnFile = join(directory, "turn");
      const rcFile = join(directory, "bashrc");
      const inputrc = join(directory, "inputrc");
      writeFileSync(turnFile, "", { mode: 0o600 });
      writeFileSync(rcFile, startupFile(turnFile), { mode: 0o600 });
      writeFileSync(inputrc, INPUTRC, { mode: 0o600 });

      const base = options.env();
      const env: Record<string, string> = {
        // A pager waits for a key nobody is there to press; git asking for a password waits for ever.
        PAGER: "cat",
        GIT_PAGER: "cat",
        GIT_TERMINAL_PROMPT: "0",
        ...base,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        INPUTRC: inputrc,
      };
      atPrompt = false;
      decoder = new TextDecoder();
      let readyResolve: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        readyResolve = resolve;
      });

      const child = Bun.spawn([bash, "--noprofile", "--rcfile", rcFile, "-i"], {
        cwd: options.cwd,
        env,
        terminal: {
          cols,
          rows,
          name: "xterm-256color",
          data: (_terminal, data) => onData(data),
        },
      });
      const terminal = child.terminal;
      if (!terminal) {
        // Lancé sans terminal, il n'aurait personne à qui parler, et rien ne l'arrêterait plus.
        child.kill("SIGKILL");
        throw new Error("The shell's terminal could not be opened.");
      }
      /*
       * Escouade (#392) : l'attente de la première invite, posée une fois le shell lancé, et plus
       * avant `Bun.spawn` : un lancement qui échouait la laissait dans `promptWaiters`. Rien n'est
       * lu du terminal avant le prochain tour de la boucle d'événements, donc aucune invite ne passe
       * avant elle.
       */
      promptWaiters.push(readyResolve);
      child.unref();
      terminal.unref();
      const mine: Running = {
        process: child,
        terminal,
        directory,
        turnFile,
        startedAt: Date.now(),
        ready,
      };
      void child.exited.then((code) => onExit(mine, code));
      return mine;
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }

  function onExit(which: Running, code: number) {
    if (running !== which) return;
    running = undefined;
    atPrompt = false;
    try {
      which.terminal.close();
    } catch {
      // Already closed with the process.
    }
    rmSync(which.directory, { recursive: true, force: true });
    /*
     * Escouade (#331) : le flux de ce shell est fini, donc le scanner rend ce qu'il retenait. Il
     * retient la fin de chaque lecture à partir d'un échappement (une couleur, par exemple), et
     * attend la suite pour la donner. Une commande sous laquelle le shell se termine n'a pas de
     * suite : sans ce vidage, la fin de sa sortie (au plus 78 caractères, `LONGEST_MARK` dans
     * shell-marks.ts) se perdait, et passait en tête de la première lecture du shell suivant, où
     * aucune commande ne la prenait. Par `onText`, qui ne l'ajoute qu'à une commande dont la
     * sortie est ouverte : retenu après une marque de fin, c'est l'invite, qui n'en fait pas
     * partie (#302).
     */
    onText(scanner.flush());
    /*
     * Escouade (#149) : le Bot doit savoir que son shell est parti. Il l'est quand un signal l'a tué :
     * celui de ce module (`stopShell` envoie SIGKILL, pour une commande inachevée qu'il ne lâche pas,
     * une commande qui ne s'arrête pas, un redémarrage), ou un autre (un plantage). Un `exit` rend un
     * code, pas un signal : c'est la réponse de la commande.
     */
    if (run) run.ended = which.process.signalCode != null;
    // The command that was running ended with the shell: `exit 3` is an answer, not a failure.
    run?.finish(code);
    const waiters = promptWaiters;
    promptWaiters = [];
    for (const wake of waiters) wake();
    if (disposed) return;
    // Said in the terminal, so a person watching knows why the prompt went. The next use starts a new one.
    notice(endingReason ?? SHELL_ENDED);
    endingReason = undefined;
  }

  /** The running shell, started if there is none. */
  function ensure(): Running {
    if (disposed) throw new Error("The shell has been closed.");
    if (!running) running = spawnShell();
    touch();
    return running;
  }

  function stopShell(reason?: string) {
    const current = running;
    if (!current) return;
    endingReason = reason;
    try {
      current.process.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }

  async function waitForPrompt(ms: number): Promise<boolean> {
    if (atPrompt) return true;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        promptWaiters = promptWaiters.filter((wake) => wake !== done);
        resolve(atPrompt);
      }, ms);
      const done = () => {
        clearTimeout(timer);
        resolve(atPrompt);
      };
      promptWaiters.push(done);
    });
  }

  async function execute(input: {
    command: string;
    deadline: number;
    signal?: AbortSignal;
  }): Promise<CommandOutcome> {
    const nothing = (patch: Partial<CommandOutcome>): CommandOutcome => ({
      raw: "",
      dropped: false,
      exitCode: -1,
      timedOut: false,
      stopped: false,
      busy: false,
      incomplete: false,
      ended: false,
      ...patch,
    });
    if (input.signal?.aborted) return nothing({ stopped: true });
    if (Date.now() >= input.deadline) return nothing({ timedOut: true });

    const shell = ensure();
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const started = await Promise.race([
      shell.ready.then(() => true),
      new Promise<boolean>((resolve) => {
        startTimer = setTimeout(() => resolve(false), START_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(startTimer);
    if (!started || running !== shell)
      throw new Error("The computer's shell did not start.");
    if (!(await waitForPrompt(PROMPT_GRACE_MS))) return nothing({ busy: true });
    if (input.signal?.aborted) return nothing({ stopped: true });

    const nonce = crypto.randomUUID().replaceAll("-", "");
    writeFileSync(shell.turnFile, nonce, { mode: 0o600 });
    let finish: (status: number) => void = () => undefined;
    const ended = new Promise<number>((resolve) => {
      finish = resolve;
    });
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    /*
     * WHY CTRL-C IS NOT ENOUGH ON ITS OWN (#135). It is sent the moment the `> ` prompt's mark is read,
     * so it often reaches bash while readline is still drawing that prompt rather than waiting for a
     * key. Readline then does half of what Ctrl-C does: it clears the line, echoes ^C and passes the
     * interrupt on to bash, which notes it and acts on it only when readline next comes back from
     * waiting for a key. Readline goes back to waiting, so the end mark never comes and the run waits
     * for its deadline (two minutes by default). Measured on the test bench: about one fresh shell in a
     * hundred, and one command in ten with the processors busy.
     *
     * The next signal readline takes while it waits makes bash finish the interrupt, so bash is sent
     * SIGWINCH until the end mark comes. Not Ctrl-C again: one that arrived after bash had already
     * gone back to its prompt would interrupt whatever ran next. SIGWINCH, to bash alone, makes it read
     * the terminal's size again and readline redraw the line it is on: harmless whether bash has
     * dropped the command yet or not, and it does not reach a command bash runs next. Past the limit,
     * the shell is ended, as for a command that would not stop, so whatever else keeps bash from
     * dropping the command cannot hold the Bot either.
     *
     * Every timer goes into `timers`, which the end of the run clears: a nudge left running after it
     * would reach the limit and end a shell that had done nothing wrong.
     */
    const abandon = () => {
      shell.terminal.write("\x03");
      const giveUpAt = Date.now() + ABANDON_LIMIT_MS;
      const nudge = () => {
        if (Date.now() >= giveUpAt) {
          stopShell(INCOMPLETE_WOULD_NOT_DROP);
          return;
        }
        try {
          shell.process.kill("SIGWINCH");
        } catch {
          // Gone already: its exit ends the run.
        }
        timers.push(setTimeout(nudge, ABANDON_NUDGE_MS));
      };
      timers.push(setTimeout(nudge, ABANDON_NUDGE_MS));
    };
    const current: Run = {
      nonce,
      phase: "echo",
      out: "",
      dropped: false,
      incomplete: false,
      timedOut: false,
      stopped: false,
      ended: false,
      finish: (status) => finish(status),
      abandon,
    };
    run = current;
    atPrompt = false;

    const interrupt = () => {
      // Ctrl-C, as a person would; then the command's process group; then the shell itself.
      shell.terminal.write("\x03");
      timers.push(
        setTimeout(() => {
          const group = foregroundGroup(shell.process.pid);
          if (group !== undefined) {
            try {
              process.kill(-group, "SIGKILL");
            } catch {
              // Gone between the two questions.
            }
          }
          timers.push(
            setTimeout(
              () => stopShell(COMMAND_WOULD_NOT_STOP),
              INTERRUPT_GRACE_MS,
            ),
          );
        }, INTERRUPT_GRACE_MS),
      );
    };
    const onAbort = () => {
      if (current.timedOut || current.stopped) return;
      current.stopped = true;
      interrupt();
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    timers.push(
      setTimeout(
        () => {
          if (current.timedOut || current.stopped) return;
          current.timedOut = true;
          interrupt();
        },
        Math.max(0, input.deadline - Date.now()),
      ),
    );

    shell.terminal.write(typed(input.command));
    const status = await ended;

    for (const timer of timers) clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
    if (run === current) run = undefined;
    try {
      writeFileSync(shell.turnFile, "", { mode: 0o600 });
    } catch {
      // The shell went, and its directory with it.
    }
    touch();
    return {
      raw: current.out,
      dropped: current.dropped,
      exitCode: current.incomplete ? 2 : status,
      timedOut: current.timedOut,
      stopped: current.stopped,
      busy: false,
      incomplete: current.incomplete,
      ended: current.ended,
    };
  }

  return {
    /**
     * Type a command into the shell and wait for its end. One at a time: two of the Bot's commands
     * asked for together run one after the other, each within its own deadline.
     */
    run(input: {
      command: string;
      deadline: number;
      signal?: AbortSignal;
    }): Promise<CommandOutcome> {
      const next = queue.then(() => execute(input));
      queue = next.catch(() => undefined);
      return next;
    },

    /** A person's keystrokes. Whether they may type is the wheel's question, asked by the caller. */
    input(data: string) {
      ensure().terminal.write(data);
    },

    resize(nextCols: number, nextRows: number) {
      const c = clampSize(nextCols, MIN_COLS, MAX_COLS);
      const r = clampSize(nextRows, MIN_ROWS, MAX_ROWS);
      if (c === cols && r === rows) return;
      cols = c;
      rows = r;
      screen.resize(c, r);
      running?.terminal.resize(c, r);
    },

    /** Watch the shell. Starts one if there is none, so a viewer always has a prompt to look at. */
    attach(sink: ViewerSink): ViewerHandle {
      const viewer: Viewer = {
        sink,
        syncing: true,
        pending: [],
        pendingBytes: 0,
        unacked: 0,
        behind: false,
      };
      viewers.add(viewer);
      try {
        ensure();
      } catch (error) {
        viewers.delete(viewer);
        throw error;
      }
      sync(viewer);
      return {
        ack(bytes: number) {
          if (!Number.isFinite(bytes) || bytes <= 0) return;
          viewer.unacked = Math.max(0, viewer.unacked - bytes);
          if (
            viewer.behind &&
            !viewer.syncing &&
            viewer.unacked < VIEWER_LOW_WATER
          )
            sync(viewer);
        },
        detach() {
          viewers.delete(viewer);
          touch();
        },
      };
    },

    /** End the shell the Bot and its viewers were using. The next use starts a new one. */
    restart(reason: string) {
      stopShell(reason);
    },

    /** End it for good: the computer is done with this Bot. */
    dispose() {
      disposed = true;
      if (idleTimer) clearTimeout(idleTimer);
      viewers.clear();
      stopShell();
      screen.dispose();
    },
  };
}

export type LiveShell = ReturnType<typeof createLiveShell>;
