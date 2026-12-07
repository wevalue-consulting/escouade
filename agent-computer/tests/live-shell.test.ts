import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { createLiveShell, findBash, findBashOn } from "../src/live-shell";
import { createShell, type ShellResult } from "../src/shell";
import { CONTINUED_PREFIX, MARK_OSC, STARTED } from "../src/shell-marks";

/**
 * The Bot's live shell, through the real path: the shell module the computer's `/exec` calls, a real
 * bash in a real pseudo-terminal, and a viewer attached the way the terminal socket attaches one.
 *
 * What is pinned here is what the Bot and a person watching depend on: each command's output and
 * exit code come back whole and on time from one shell that keeps its state, a command cannot end
 * its own capture early by printing something that looks like the end, and what a person types
 * reaches the shell the Bot carries on in.
 */

let root: string;
let shells: Array<ReturnType<typeof createShell>> = [];

function shell() {
  const made = createShell(root, {
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
  });
  shells.push(made);
  return made;
}

/** A mark as a stand-in's `printf` writes it. */
const printable = (mark: string) =>
  mark.replace("\x1b", "\\033").replace("\x07", "\\007");

/**
 * A stand-in for the Bot's bash that does every time what bash 5.2 does only now and then (#135): a
 * Ctrl-C that reaches it while it waits for the rest of a command is noted, and acted on only at the
 * next signal it takes while it waits. The deaf one never acts on it at all.
 *
 * On the real bash it depends on whether readline was already waiting for a key when the Ctrl-C
 * arrived: about one fresh shell in a hundred on the test bench, one command in ten with the
 * processors busy. Here it happens on every unfinished command, so what the computer does about it
 * is tested every time rather than once in a while.
 *
 * It sources the computer's own startup file for the functions that print its marks, so the nonce is
 * the real one. A command with a double quote in it is unfinished; any other is answered with the
 * stand-in's own process id, which says which shell answered. It polls its input, because bash
 * restarts a `read` that SIGWINCH interrupts and would otherwise run the trap only once the next line
 * came.
 *
 * Its loop has no `continue` (#226). The computer sends the Ctrl-C the moment it reads the
 * unfinished-command mark, so the SIGINT reaches the stand-in just after it printed that mark. With
 * a `continue` there, the signal could land while `continue` was running: bash (5.2 and 5.3) then
 * runs the trap with its continue flag still up, and skips every command of a trap run that way
 * (execute_cmd.c, `if (breaking || continuing) return`). The Ctrl-C was lost, the stand-in acted like
 * the deaf one, and the computer rightly ended it: eleven unfinished commands in eight thousand on
 * the test bench with the processors busy, none in eight thousand without the `continue`, and once
 * in CI.
 */
function standIn(deaf = false) {
  const path = join(root, deaf ? "deaf-shell" : "slow-to-interrupt-shell");
  writeFileSync(
    path,
    [
      `#!${findBash()}`,
      "# A stand-in for the Bot's shell, written by live-shell.test.ts.",
      'source "$3"',
      "interrupted= partial=",
      "trap 'interrupted=1' INT",
      "on_winch() {",
      deaf ? "  return 0" : '  [ -n "$interrupted" ] || return 0',
      "  interrupted=",
      "  printf '^C\\r\\n'",
      "  (exit 130)",
      "  __openbot_prompt",
      "}",
      "trap on_winch WINCH",
      "__openbot_prompt",
      "while :; do",
      "  IFS= read -r -t 0.1 line",
      "  status=$?",
      '  if [ "$status" -gt 128 ]; then',
      "    partial=$partial$line",
      '  elif [ "$status" -ne 0 ]; then',
      "    exit 0",
      "  else",
      "    line=$partial$line partial=",
      "    case $line in",
      `      *'"'*) printf '${printable(CONTINUED_PREFIX)}%s\\007> ' "$(__openbot_turn)" ;;`,
      `      *) printf '${printable(STARTED)}'; echo $$; __openbot_prompt ;;`,
      "    esac",
      "  fi",
      "done",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const made = createShell(
    root,
    { PATH: process.env.PATH, LANG: "C.UTF-8" },
    { bash: path },
  );
  shells.push(made);
  return made;
}

/** L'invite du remplaçant d'`oneReadStandIn`, du texte simple. */
const ONE_READ_PROMPT = "stand-in $ ";

/**
 * Escouade (#302) : un remplaçant du shell du Bot qui écrit la fin d'une commande d'un seul
 * `printf` : sa sortie, sa marque de fin, puis son invite. La marque et l'invite partent dans la
 * même écriture, donc arrivent dans la même lecture du pty. Le vrai bash les écrit l'une après
 * l'autre : elles arrivent ensemble presque toujours sous Linux, rarement sur un Mac. Ici, à chaque
 * commande.
 *
 * Son invite est du texte simple. Celle du vrai shell commence par un échappement (le mode collé de
 * readline, puis la couleur) : le scanner des marques retient une telle fin tant qu'elle est courte,
 * et seule une invite longue (un dossier profond) en laissait passer le début. Sans échappement,
 * tout ce qui suit la marque sort dans la même lecture, et rien n'est caché au test.
 *
 * Il écrit la marque par la fonction du shell lui-même, `__openbot_prompt`, donc avec le vrai nonce,
 * et avec le code de la commande : 7, toujours. Une commande qui contient `second` répond `second`,
 * les autres `first`.
 *
 * Escouade (#316) : `after`, au format de `printf`, est écrit derrière l'invite, dans le même
 * `printf`. Par exemple une marque de départ et du texte : ce que bash écrit quand une ligne tapée
 * d'avance au terminal part dès l'invite.
 */
function oneReadStandIn(after = "") {
  const path = join(root, "one-read-shell");
  writeFileSync(
    path,
    [
      `#!${findBash()}`,
      "# A stand-in for the Bot's shell, written by live-shell.test.ts.",
      'source "$3"',
      "__openbot_prompt",
      `printf '${ONE_READ_PROMPT}'`,
      "while IFS= read -r line; do",
      `  printf '${printable(STARTED)}'`,
      "  case $line in *second*) answer=second ;; *) answer=first ;; esac",
      "  (exit 7)",
      "  mark=$(__openbot_prompt)",
      `  printf '%s\\n%s%s${after}' "$answer" "$mark" '${ONE_READ_PROMPT}'`,
      "done",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const made = createShell(
    root,
    { PATH: process.env.PATH, LANG: "C.UTF-8" },
    { bash: path },
  );
  shells.push(made);
  return made;
}

/** L'invite de `promptHeldStandIn`, en gras : elle commence par un échappement. */
const HELD_PROMPT = "\\033[1mstand-in $ \\033[0m";

/**
 * Escouade (#331), repris de la revue de la PR 339 : un remplaçant dont l'invite commence par un
 * échappement, comme celle du vrai shell. Le scanner des marques la retient derrière la marque de
 * fin. Une commande qui contient `die` le tue avant toute marque de départ : elle est encore à
 * l'écho quand le shell se termine, et le scanner tient l'invite de la commande d'avant, avec
 * l'écho du terminal. Les autres commandes répondent `first`, avec le code 7.
 */
function promptHeldStandIn() {
  const path = join(root, "prompt-held-shell");
  writeFileSync(
    path,
    [
      `#!${findBash()}`,
      "# A stand-in for the Bot's shell, written by live-shell.test.ts.",
      'source "$3"',
      "__openbot_prompt",
      `printf '${HELD_PROMPT}'`,
      "while IFS= read -r line; do",
      "  case $line in *die*) kill -9 $$ ;; esac",
      `  printf '${printable(STARTED)}'`,
      "  (exit 7)",
      "  mark=$(__openbot_prompt)",
      `  printf '%s\\n%s${HELD_PROMPT}' first "$mark"`,
      "done",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const made = createShell(
    root,
    { PATH: process.env.PATH, LANG: "C.UTF-8" },
    { bash: path },
  );
  shells.push(made);
  return made;
}

/** A viewer, as the terminal socket attaches one: what it has been sent, as text. */
function watch(made: ReturnType<typeof createShell>) {
  const decoder = new TextDecoder();
  const seen = { text: "", messages: [] as Array<Record<string, unknown>> };
  const handle = made.terminal.attach({
    binary: (bytes) => {
      seen.text += decoder.decode(bytes, { stream: true });
      handle?.ack(bytes.byteLength);
    },
    text: (message) => {
      seen.messages.push(message);
    },
  });
  return { seen, handle };
}

/** Escouade (#302) : ce qu'un spectateur reçoit, une lecture du pty à la fois. */
function readsOf(made: ReturnType<typeof createShell>): string[] {
  const decoder = new TextDecoder();
  const reads: string[] = [];
  const handle = made.terminal.attach({
    binary: (bytes) => {
      reads.push(decoder.decode(bytes, { stream: true }));
      handle?.ack(bytes.byteLength);
    },
    text: () => undefined,
  });
  return reads;
}

/** What the Bot is told when the shell its command was typed into ended under it (#149). */
const REPLACED = "Le shell s'est terminé pendant cette commande";

/**
 * A line a Mac can add to a command's output on its own (#296). With job control on, bash puts each
 * program it starts in a process group of its own, and asks for it twice, once from the shell and
 * once from the new process, as POSIX advises. On macOS the two requests can collide, and one of
 * them is then refused (EPERM). The program still ends up in its group and runs as asked, but when
 * the refused request was the new process's, bash says so on the terminal, so in the output.
 *
 * Measured on a Mac: a few collisions in ten thousand forks on a bench in C, and 2 commands in
 * 1,600 on the path these tests take, four shells at a time; never on Linux, in 80,000. Rare, but
 * a strict comparison of a command's output that runs a program (`sleep` below), or a check that
 * some digits are absent from it (the line names process ids), then fails now and then, with
 * nothing wrong in the computer. The line is bash's own, in the C locale `shell()` sets.
 *
 * Whole lines only, signed `bash:` as the shell of these tests signs them: text stuck in front of
 * the message on the same line (what is left of a mark the computer failed to strip, say) is not
 * bash's, and stays where a comparison sees it.
 */
const SETPGID_REFUSED =
  /^bash: child setpgid \(\d+ to \d+\): Operation not permitted(?:\n|$)/gm;

/** What the command printed, without that line. Only that line: the rest is compared as it came. */
function printed(result: Pick<ShellResult, "stdout">): string {
  return result.stdout.replace(SETPGID_REFUSED, "");
}

async function until(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting.");
    await Bun.sleep(10);
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-live-shell-"));
});

afterEach(async () => {
  for (const made of shells) made.dispose();
  shells = [];
  await rm(root, { recursive: true, force: true });
});

describe("the Bot's commands in its live shell", () => {
  test("each command's output and exit code come back from one shell that keeps going", async () => {
    const live = shell();
    const first = await live.run({
      command: "echo $$; echo out; echo err >&2",
    });
    const second = await live.run({
      command: "echo $$; exit_with() { return $1; }; exit_with 7",
    });

    expect(first.exitCode).toBe(0);
    const [pid, out, err] = first.stdout.trim().split("\n");
    expect(out).toBe("out");
    // A terminal has one stream, so stderr arrives in it, where a person watching sees it.
    expect(err).toBe("err");
    expect(second.exitCode).toBe(7);
    // The same shell answered both.
    expect(second.stdout.trim()).toBe(pid ?? "");
  }, 20_000);

  test("a failing command reports its own exit code, and the shell carries on", async () => {
    const live = shell();
    const failed = await live.run({ command: "ls /no/such/place" });
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stdout).toContain("/no/such/place");

    const after = await live.run({ command: "echo still here" });
    expect(after.exitCode).toBe(0);
    expect(after.stdout.trim()).toBe("still here");
  }, 20_000);

  test("cd and exported variables carry over from one command to the next", async () => {
    const live = shell();
    await live.run({
      command: "mkdir -p notes && cd notes && export STAGE=two",
    });
    const where = await live.run({ command: 'pwd; echo "$STAGE"' });
    const [cwd, stage] = where.stdout.trim().split("\n");
    expect(await realpath(cwd ?? "")).toBe(await realpath(join(root, "notes")));
    expect(stage).toBe("two");
  }, 20_000);

  test("a command that prints a fake end mark does not end its own capture", async () => {
    const live = shell();
    await live.run({ command: "export BEFORE=kept" });
    /*
     * Every shape of the end mark a command could print without knowing the nonce: no nonce, a made
     * up one, and one read from nowhere. The capture must run on to the real end, with the real code.
     */
    const forged = await live.run({
      command: [
        "printf '\\033]6973;D;;0\\007'",
        "printf '\\033]6973;D;%s;0\\007' 0123456789abcdef0123456789abcdef",
        `printf '\\033]6973;D;%s;0\\007' "$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \\n')"`,
        "echo after the forgery",
        "(exit 4)",
      ].join("; "),
    });
    expect(forged.exitCode).toBe(4);
    expect(forged.stdout).toContain("after the forgery");
    // The forged marks are escape sequences, and none of them reaches the text the Bot reads. Bash's
    // line on a Mac names process ids, and one of them can hold these digits: it is left out first.
    expect(printed(forged)).not.toContain("6973");

    // And the shell's own framing is intact for the next command, in the same shell.
    const next = await live.run({ command: 'echo "$BEFORE"' });
    expect(next.exitCode).toBe(0);
    expect(next.stdout.trim()).toBe("kept");
  }, 20_000);

  test("the prompt that comes in the same read as a command's end mark is not part of its output (#302)", async () => {
    const live = oneReadStandIn();
    const reads = readsOf(live);

    const first = await live.run({ command: "echo first" });
    const second = await live.run({ command: "echo second" });

    // Le cas voulu : chaque marque de fin est arrivée dans la même lecture que l'invite qui la suit.
    const endThenPrompt = new RegExp(
      `\\x1b\\]${MARK_OSC};D;[0-9a-f]{32};7\\x07stand-in \\$ `,
    );
    expect(reads.filter((read) => endThenPrompt.test(read))).toHaveLength(2);
    // La sortie s'arrête à la marque, et le code est le sien.
    expect(first.stdout).toBe("first\n");
    expect(first.exitCode).toBe(7);
    expect(second.stdout).toBe("second\n");
    expect(second.exitCode).toBe(7);
  }, 20_000);

  test("a start mark read behind a command's end mark and prompt, in the same read, does not reopen its output (#316)", async () => {
    /*
     * Escouade (#316) : derrière la marque de fin et l'invite, une marque de départ puis du texte,
     * dans la même lecture. Une ligne tapée d'avance au terminal part dès l'invite, et ce texte est
     * la sortie de cette ligne, pas de la commande du Bot. Une marque de départ ne fait passer à la
     * sortie que depuis l'écho : la commande finie ne doit plus y être. Si la marque de fin la
     * remettait à l'écho, cette marque de départ rouvrirait sa sortie, avant qu'`execute` ne la lise.
     */
    const live = oneReadStandIn(`${printable(STARTED)}typed ahead\\n`);
    const reads = readsOf(live);

    const first = await live.run({ command: "echo first" });

    // Le cas voulu : la marque de fin, l'invite, la marque de départ et le texte, dans une lecture.
    const endPromptStart = new RegExp(
      `\\x1b\\]${MARK_OSC};D;[0-9a-f]{32};7\\x07stand-in \\$ \\x1b\\]${MARK_OSC};C\\x07typed ahead`,
    );
    expect(reads.filter((read) => endPromptStart.test(read))).toHaveLength(1);
    // La sortie s'arrête à la marque de fin, et le code est le sien.
    expect(first.stdout).toBe("first\n");
    expect(first.exitCode).toBe(7);
  }, 20_000);

  test("a long-running command streams to a viewer while it runs, and comes back whole", async () => {
    const live = shell();
    const { seen } = watch(live);
    const running = live.run({
      command: "for i in 1 2 3 4; do echo tick-$i; sleep 0.4; done",
    });
    // The viewer sees the command typed and its first line before the command has finished.
    await until(() => seen.text.includes("tick-1"));
    expect(seen.text).toContain("for i in 1 2 3 4");
    expect(seen.text).not.toContain("tick-4");

    const result: ShellResult = await running;
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(printed(result).trim().split("\n")).toEqual([
      "tick-1",
      "tick-2",
      "tick-3",
      "tick-4",
    ]);
  }, 20_000);

  test("a command past its time is stopped, and the same shell answers the next one", async () => {
    const live = shell();
    const before = await live.run({ command: "echo $$" });
    const started = Date.now();
    const slow = await live.run({
      command: "sleep 30 | cat",
      timeoutMs: 1_500,
    });
    expect(slow.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
    // Stopped by its Ctrl-C: the shell is the same, so nothing is lost and nothing is said.
    expect(slow.stdout).not.toContain(REPLACED);

    const after = await live.run({ command: "echo $$" });
    expect(after.timedOut).toBe(false);
    expect(after.stdout.trim()).toBe(before.stdout.trim());
  }, 30_000);

  test("an unfinished command is abandoned at once rather than left waiting for its end", async () => {
    const live = shell();
    const started = Date.now();
    const result = await live.run({ command: 'echo "never closed' });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("incomplete");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((await live.run({ command: "echo fine" })).stdout.trim()).toBe(
      "fine",
    );
  }, 20_000);

  test("a command of several lines whose last part is unfinished is abandoned too, once the lines before it have run", async () => {
    const live = shell();
    // The Bot may turn this off. The unfinished-command mark needs it, so the shell turns it back on.
    await live.run({ command: "shopt -u promptvars" });
    for (const command of [
      'echo first\necho "never closed',
      "echo first\ncat <<EOF\nnever ended",
    ]) {
      const started = Date.now();
      const result = await live.run({ command, timeoutMs: 10_000 });
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toContain("first");
      expect(result.stdout).toContain("incomplete");
      expect(result.timedOut).toBe(false);
      expect(Date.now() - started).toBeLessThan(5_000);
    }
    expect((await live.run({ command: "echo fine" })).stdout.trim()).toBe(
      "fine",
    );
  }, 30_000);

  test("a command that prints the unfinished-command mark is not interrupted, nor is the next one", async () => {
    const live = shell();
    // The mark without a nonce, then with one that is not this command's.
    const result = await live.run({
      command: [
        "printf '\\033]6973;P\\007'",
        "printf '\\033]6973;P;%s\\007' 0123456789abcdef0123456789abcdef",
        "sleep 0.2",
        "echo after",
      ].join("; "),
    });
    expect(result.exitCode).toBe(0);
    expect(printed(result).trim()).toBe("after");
    // A Ctrl-C that came late would have reached this one as it was typed.
    expect((await live.run({ command: "echo fine" })).stdout.trim()).toBe(
      "fine",
    );
  }, 20_000);

  test("a shell that acts on the Ctrl-C only at its next signal still drops the unfinished command, and goes on", async () => {
    const live = standIn();
    const before = await live.run({ command: "echo $$" });
    // The command's own deadline, two minutes, is what it used to wait for (#135).
    const result = await live.run({ command: 'echo "never closed' });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("incomplete");
    expect(result.timedOut).toBe(false);
    expect(result.stdout).not.toContain(REPLACED);
    // Past the two-second limit: a nudge left running once the command was dropped would have ended
    // the shell by then.
    await Bun.sleep(2_500);
    // Woken rather than replaced: the shell that was asked is the one that answers next.
    const after = await live.run({ command: "echo $$" });
    expect(after.stdout.trim()).toBe(before.stdout.trim());
  }, 20_000);

  test("a shell that never drops the unfinished command is ended, and a new one answers the next", async () => {
    const live = standIn(true);
    const { seen } = watch(live);
    const before = await live.run({ command: "echo $$" });
    const result = await live.run({ command: 'echo "never closed' });
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("incomplete");
    expect(result.timedOut).toBe(false);
    // A person watching is told why the prompt went.
    expect(Bun.stripANSI(seen.text)).toContain(
      "The shell kept waiting for the rest of a command, so it ended.",
    );
    // And the Bot, that the next shell starts from nothing (#149).
    expect(result.stdout).toContain(REPLACED);
    const after = await live.run({ command: "echo $$" });
    expect(after.exitCode).toBe(0);
    expect(after.stdout.trim()).not.toBe(before.stdout.trim());
  }, 20_000);

  test("a command that will not stop ends its shell, and the Bot is told what it lost", async () => {
    const live = shell();
    const { seen } = watch(live);
    await live.run({ command: "mkdir -p sous && cd sous && export REGLAGE=1" });
    // A loop of the shell's own, deaf to Ctrl-C: no process group to stop but the shell itself.
    const stubborn = await live.run({
      command: "trap '' INT; while :; do :; done",
      timeoutMs: 1_000,
    });
    expect(stubborn.timedOut).toBe(true);
    expect(Bun.stripANSI(seen.text)).toContain(
      "The command didn't stop, so the shell ended.",
    );
    expect(stubborn.stdout).toContain(REPLACED);
    // What the sentence says: back where it started, without its settings.
    const after = await live.run({
      // Bash alone, no `basename`: a fork in the fresh shell can make macOS print
      // `child setpgid (…): Operation not permitted` into its output, rarely.
      // biome-ignore lint/suspicious/noTemplateCurlyInString: bash expands this, not JavaScript.
      command: 'echo "${PWD##*/}"; echo "${REGLAGE:-perdu}"',
    });
    expect(after.stdout.trim().split(/\s+/)).toEqual([
      basename(await realpath(root)),
      "perdu",
    ]);
    expect(after.stdout).not.toContain(REPLACED);
  }, 30_000);

  test("a shell that crashes under a command tells the Bot ; an exit it asked for does not", async () => {
    const live = shell();
    const crashed = await live.run({ command: "kill -9 $$" });
    expect(crashed.stdout).toContain(REPLACED);
    const exited = await live.run({ command: "exit 3" });
    expect(exited.exitCode).toBe(3);
    expect(exited.stdout).not.toContain(REPLACED);
    expect((await live.run({ command: "echo fine" })).stdout.trim()).toBe(
      "fine",
    );
  }, 20_000);

  test("a shell that ends under a command gives it the end of its output that was held back (#331)", async () => {
    /*
     * Escouade (#331) : le scanner des marques retient la fin d'une lecture à partir d'un
     * échappement, et attend la suite pour la donner. Ici la sortie finit en gras, puis le shell
     * meurt sous la commande : il n'y a pas de suite. Seul le vidage du scanner à la fin du shell
     * rend `gras` à la commande ; sans lui, elle s'arrêtait à `avant`. Rien que des commandes
     * internes de bash, pour qu'aucune ligne `setpgid` d'un Mac (#296) ne s'y glisse.
     *
     * Ce test est aussi le seul de la suite qui voit l'ordre des lectures du pty et de la fin du
     * processus : le vidage suppose que Bun rend toutes les lectures avant `exited`. `avant` n'est
     * jamais retenu, donc une sortie sans `avant` vise cet ordre, pas le vidage. Les deux causes
     * ont chacune leur message.
     */
    const live = shell();
    const crashed = await live.run({
      command: "printf 'avant\\033[1mgras\\033[0m'; kill -9 $$",
    });
    expect(
      crashed.stdout,
      "Sans `avant` : la lecture du pty est arrivée après la fin du shell. C'est l'ordre des lectures de Bun et de `exited` qui a changé, pas le vidage du scanner (#331).",
    ).toStartWith("avant");
    // La sortie entière, puis la phrase de #149, et rien entre les deux.
    expect(
      crashed.stdout,
      "Avec `avant` mais sans `gras` à sa place : le scanner n'a pas rendu sa fin retenue quand le shell s'est terminé (vidage dans `onExit`, #331).",
    ).toStartWith(`avantgras\n${REPLACED}`);
  }, 20_000);

  test("a prompt held back behind an end mark does not reach the next command when the shell dies before its output (#331)", async () => {
    /*
     * Escouade (#331), repris de la revue de la PR 339 : le vidage passe par `onText`, qui ne
     * donne le texte retenu qu'à une commande dont la sortie est ouverte. Ici l'invite commence
     * par un échappement : le scanner la retient derrière la marque de fin de `echo first`. Puis
     * le shell meurt sous `die`, avant sa marque de départ : la commande est encore à l'écho.
     * Cette invite, et l'écho du terminal, ne sont pas sa sortie.
     */
    const live = promptHeldStandIn();
    const first = await live.run({ command: "echo first" });
    expect(first.stdout).toBe("first\n");
    expect(first.exitCode).toBe(7);
    const died = await live.run({ command: "die" });
    expect(died.stdout).not.toContain("stand-in");
    expect(died.stdout).toStartWith(`\n${REPLACED}`);
  }, 20_000);

  test("two commands asked for together run one after the other", async () => {
    const live = shell();
    const [a, b] = await Promise.all([
      live.run({ command: "sleep 0.3; echo first" }),
      live.run({ command: "echo second" }),
    ]);
    expect(printed(a).trim()).toBe("first");
    expect(b.stdout.trim()).toBe("second");
  }, 20_000);
});

describe("a person at the Bot's terminal", () => {
  test("what they type reaches the shell the Bot carries on in", async () => {
    const live = shell();
    const { seen } = watch(live);
    await until(() => seen.messages.some((m) => m.type === "ready"));

    live.terminal.input("export FROM_PERSON=typed-by-a-person\r");
    live.terminal.input("echo hello from the person\r");
    // The line it printed, as well as the line they typed.
    await until(() =>
      Bun.stripANSI(seen.text)
        .replace(/\r/g, "")
        .includes("\nhello from the person"),
    );

    const result = await live.run({ command: 'echo "$FROM_PERSON"' });
    expect(result.stdout.trim()).toBe("typed-by-a-person");
  }, 20_000);

  test("a viewer who arrives late is sent the screen as it is", async () => {
    const live = shell();
    await live.run({ command: "echo written-before-anyone-watched" });
    const { seen } = watch(live);
    await until(() => seen.messages.some((m) => m.type === "ready"));
    expect(seen.messages[0]?.type).toBe("snapshot");
    expect(seen.text).toContain("written-before-anyone-watched");
  }, 20_000);

  test("a shell they leave busy is reported to the Bot, not typed over", async () => {
    const live = shell();
    const { seen } = watch(live);
    await until(() => seen.messages.some((m) => m.type === "ready"));
    live.terminal.input("sleep 5\r");
    await Bun.sleep(300);
    const result = await live.run({ command: "echo should-not-run" });
    expect(result.notRun).toBe(true);
    expect(result.stderr).toContain("still running something a person started");
    expect(seen.text).not.toContain("should-not-run");
  }, 20_000);
});

describe("the line a Mac adds to an output, as these tests leave it out (#296)", () => {
  test("bash's line on its own goes, and text stuck in front of it stays", async () => {
    const live = shell();
    const refused = (from: number, to: number) =>
      `bash: child setpgid (${from} to ${to}): Operation not permitted`;
    // Builtins only, so bash starts no program here and the real line cannot turn up as well.
    const result = await live.run({
      command: [
        "echo before",
        `echo '${refused(4242, 4242)}'`,
        "echo between",
        // A program later in a pipeline joins the first one's group.
        `echo '${refused(4243, 4242)}'`,
        "printf glued",
        `echo '${refused(4244, 4244)}'`,
        "echo after",
        `printf %s '${refused(4245, 4245)}'`,
      ].join("; "),
    });
    expect(printed(result).trim().split("\n")).toEqual([
      "before",
      "between",
      `glued${refused(4244, 4244)}`,
      "after",
    ]);
  }, 20_000);
});

/** Escouade (#301) : un dossier pour le PATH, qui tient un `bash` fait de `script`. */
function bashIn(name: string, script: string) {
  const directory = join(root, name);
  mkdirSync(directory);
  writeFileSync(join(directory, "bash"), script, { mode: 0o755 });
  return directory;
}
/** Escouade (#301) : un remplaçant de bash qui dit une version fixe. */
const saying = (version: string) => `#!/bin/sh\necho "${version}"\n`;

/**
 * Escouade (#301) : le bash que prend l'ordinateur. Les remplaçants sont des scripts `#!/bin/sh` qui
 * disent une version fixe. Le bash de la machine n'entre pas en jeu (`tryFirst` vide, à la place de
 * `/bin/bash`) : le résultat est le même sur un Mac et sous Linux.
 */
describe("the bash the computer takes (#301)", () => {
  test("a bash 3.2 ahead of a newer one on PATH is passed over, and the first newer one is taken", () => {
    const old = bashIn("old", saying("3 2"));
    const recent = bashIn("recent", saying("5 2"));
    const later = bashIn("later", saying("5 3"));
    expect(findBashOn([old, recent, later].join(delimiter), [])).toBe(
      join(recent, "bash"),
    );
  });

  test("a bash that does not start, or does not give its version, is passed over too", () => {
    const wontStart = bashIn("wont-start", "#!/nonexistent/interpreter\n");
    // Une sonde qui échoue ne compte pas, même si elle a écrit une version.
    const failing = bashIn("failing", '#!/bin/sh\necho "5 2"\nexit 1\n');
    const garbled = bashIn("garbled", saying("five two"));
    const recent = bashIn("recent", saying("4 4"));
    expect(
      findBashOn([wontStart, failing, garbled, recent].join(delimiter), []),
    ).toBe(join(recent, "bash"));
  });

  test("a bash that does not answer, even to SIGTERM, is passed over once the probe's time is up", () => {
    // Il ignore SIGTERM, et `exec` lui garde cette consigne : seul SIGKILL l'arrête avant 20 s.
    const asleep = bashIn("asleep", "#!/bin/sh\ntrap '' TERM\nexec sleep 20\n");
    const recent = bashIn("recent", saying("5 2"));
    const started = Date.now();
    expect(findBashOn([asleep, recent].join(delimiter), [])).toBe(
      join(recent, "bash"),
    );
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  test("the probe runs without BASH_ENV, whose startup file would mix its output with the version", () => {
    // Comme bash, ce remplaçant exécute le fichier que nomme BASH_ENV avant sa commande.
    const reading = bashIn(
      "reads-bash-env",
      '#!/bin/sh\n[ -z "$BASH_ENV" ] || . "$BASH_ENV"\necho "5 2"\n',
    );
    const startup = join(root, "startup");
    writeFileSync(startup, "echo 'a word from the startup file'\n");
    // Un processus à part, lancé avec BASH_ENV : Bun donne à ses enfants l'environnement du
    // démarrage, pas un `process.env` changé en cours de route.
    const run = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `import { findBashOn } from ${JSON.stringify(join(import.meta.dir, "..", "src", "live-shell.ts"))};
console.log(findBashOn(${JSON.stringify(reading)}, []));`,
      ],
      { env: { ...process.env, BASH_ENV: startup } },
    );
    // Sans bash retenu, l'erreur sort sur stderr : elle se lit alors dans l'échec.
    expect(run.stdout.toString().trim() || run.stderr.toString()).toBe(
      join(reading, "bash"),
    );
  }, 20_000);

  test("with none new enough, the error names each bash found and what it said", () => {
    const old = bashIn("old", saying("3 2"));
    const almost = bashIn("almost", saying("4 3"));
    const garbled = bashIn("garbled", saying("five two"));
    expect(() =>
      findBashOn([old, almost, garbled].join(delimiter), []),
    ).toThrow(
      `needs bash 4.4 or newer, and none was found (${join(old, "bash")} is 3.2; ${join(almost, "bash")} is 4.3; ${join(garbled, "bash")} did not give its version). Put one on PATH.`,
    );
  });
});

/**
 * Escouade (#374) : vivant, et pas un zombie que son nouveau parent n'a pas encore ramassé.
 *
 * Escouade (#406) : sous Linux, l'état se lit dans `/proc/<pid>/stat`, comme le fait l'ordinateur
 * (`foregroundGroup` de live-shell.ts), et plus par `ps` : l'image `oven/bun` n'a pas `procps`, et
 * ces tests y échouaient tous. Un fichier absent, c'est un processus parti. Sur un Mac, sans `/proc`,
 * `ps` le dit, et il y est toujours.
 */
function alive(pid: number): boolean {
  let state: string;
  if (existsSync("/proc/self/stat")) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // L'état suit le nom de la commande, entre parenthèses, qui peut porter des espaces.
      state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] ?? "";
    } catch {
      state = "";
    }
  } else {
    state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)])
      .stdout.toString()
      .trim();
  }
  return state !== "" && !state.startsWith("Z") && !state.startsWith("X");
}

/*
 * Escouade (#406) : `alive` lui-même. S'il répondait « parti » à tort, les tests de la sonde, qui
 * attendent `outlived: false`, passeraient sans rien vérifier. Un `sleep` vivant l'est ; un `sleep`
 * fini dont le parent (un autre `sleep`, qui n'attend personne) ne ramasse pas la fin est un zombie,
 * qui ne l'est pas ; et ce parent, une fois tué par son PID exact et ramassé, ne l'est plus.
 */
test("alive says a live process is, and a zombie or a gone one is not, without ps (#406)", async () => {
  const parent = Bun.spawn(["sh", "-c", "sleep 1 & echo $!; exec sleep 30"], {
    stdout: "pipe",
  });
  try {
    const reader = parent.stdout.getReader();
    const { value } = await reader.read();
    reader.releaseLock();
    const child = Number(new TextDecoder().decode(value).trim());
    if (!Number.isInteger(child) || child <= 1)
      throw new Error("no PID from the parent");
    const said: Record<string, boolean> = { parent: alive(parent.pid) };
    said.childRunning = alive(child);
    // Fini, mais pas ramassé : `sleep 30` a pris la place de `sh` et n'attend pas ses enfants. Une
    // seconde de vie, pour qu'il tourne encore quand on le lit, même sur un runner chargé.
    const until = Date.now() + 10_000;
    let zombie = false;
    while (!zombie && Date.now() < until) {
      await Bun.sleep(50);
      try {
        process.kill(child, 0);
        zombie = !alive(child);
      } catch {
        break;
      }
    }
    said.zombieSeen = zombie;
    expect(said).toEqual({
      parent: true,
      childRunning: true,
      zombieSeen: true,
    });
  } finally {
    parent.kill("SIGKILL");
    await parent.exited;
  }
  expect(alive(parent.pid)).toBe(false);
}, 20_000);

/**
 * Escouade (#374) : le processus qu'un remplaçant a lancé, et dont il a écrit le PID dans `file`,
 * a-t-il survécu à la sonde ? Il a 2 s pour partir : le signal est envoyé, sa fin peut suivre de
 * peu. S'il est encore là, il est tué par son PID exact, pour que le test ne laisse rien derrière lui.
 */
async function survived(file: string): Promise<boolean> {
  const pid = Number(readFileSync(file, "utf8").trim());
  // Un PID illisible vaudrait 0, et `kill(0)` viserait le groupe du test lui-même.
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`no PID in ${file}`);
  const until = Date.now() + 2_000;
  while (alive(pid) && Date.now() < until) await Bun.sleep(50);
  if (!alive(pid)) return false;
  process.kill(pid, "SIGKILL");
  return true;
}

/**
 * Escouade (#374) : suites de la revue de la PR 369. Ce qui passe avant le PATH, ce que dit un bash
 * en retard, et ce que la sonde laisse derrière elle. Les remplaçants qui lancent un processus
 * écrivent son PID dans un fichier dont le chemin est écrit en dur : la sonde refait leur
 * environnement.
 */
describe("what is tried first, and what the probe leaves (#374)", () => {
  test("what is tried first goes ahead of PATH, even of a newer bash there", () => {
    const first = bashIn("first", saying("4 4"));
    const newer = bashIn("newer", saying("5 3"));
    expect(findBashOn(newer, [join(first, "bash")])).toBe(join(first, "bash"));
  });

  test("by default /bin/bash is tried first, as before: the image keeps the bash it had", () => {
    const old = bashIn("old", saying("3 2"));
    let said: string;
    try {
      said = findBashOn(old);
    } catch (error) {
      said = (error as Error).message;
    }
    // Sous Linux (l'image, la CI), /bin/bash est en 5 : il est pris. Sur un Mac, c'est le 3.2 : il
    // est passé, et l'erreur le nomme en premier. Une machine sans /bin/bash le dit aussi en premier.
    // Sans ce défaut, seul le remplaçant serait essayé : l'erreur ne nommerait que lui.
    expect(said).toMatch(/^\/bin\/bash$|none was found \(\/bin\/bash /);
  });

  test("a bash past the probe's time is said to be late, with the time, and not to be missing", () => {
    const old = bashIn("old", saying("3 2"));
    const asleep = bashIn("asleep", "#!/bin/sh\ntrap '' TERM\nexec sleep 20\n");
    expect(() => findBashOn([old, asleep].join(delimiter), [])).toThrow(
      `none was found (${join(old, "bash")} is 3.2; ${join(asleep, "bash")} did not answer within 3 s). A bash that did not answer in time may only be slow; the next shell to start will look again.`,
    );
  }, 30_000);

  test("what a bash that does not answer has started is stopped with it", async () => {
    const child = join(root, "child-of-waiting");
    const waiting = bashIn(
      "waiting",
      `#!/bin/sh\nsleep 30 &\necho $! > '${child}'\nwait\n`,
    );
    const recent = bashIn("recent", saying("5 2"));
    const taken = findBashOn([waiting, recent].join(delimiter), []);
    const outlived = await survived(child);
    expect({ taken, outlived }).toEqual({
      taken: join(recent, "bash"),
      outlived: false,
    });
  }, 30_000);

  test("a probe past its time is passed over, even when its bash said a version and ended", async () => {
    // Il dit 5.2 et finit, mais le `sleep` qu'il laisse garde sa sortie ouverte : Bun attend tout le
    // délai, et rend un code de sortie 0 avec la version.
    const child = join(root, "child-of-lingering");
    const lingering = bashIn(
      "lingering",
      `#!/bin/sh\nsleep 30 &\necho $! > '${child}'\necho "5 2"\n`,
    );
    const recent = bashIn("recent", saying("4 4"));
    const taken = findBashOn([lingering, recent].join(delimiter), []);
    const outlived = await survived(child);
    expect({ taken, outlived }).toEqual({
      taken: join(recent, "bash"),
      outlived: false,
    });
  }, 30_000);

  test("what a bash that answers in time has started does not outlive the probe either", async () => {
    const child = join(root, "child-of-quick");
    const quick = bashIn(
      "quick",
      `#!/bin/sh\nsleep 30 >/dev/null 2>&1 &\necho $! > '${child}'\necho "5 2"\n`,
    );
    const taken = findBashOn(quick, []);
    const outlived = await survived(child);
    expect({ taken, outlived }).toEqual({
      taken: join(quick, "bash"),
      outlived: false,
    });
  });
});

/**
 * Escouade (#380) : suites de la PR 378. Ce qu'un shell qui ne trouve pas de bash laisse derrière
 * lui, et la garde de la sonde contre un PID de 0 ou 1.
 */
describe("what a shell without bash leaves, and what the probe never signals (#380)", () => {
  test("a shell that finds no bash leaves no folder behind, however many times it is asked", () => {
    // Un processus à part : `findBash` garde le premier bash trouvé pour tout le processus, et les
    // tests d'avant en ont trouvé un. Là-bas, aucune sonde ne trouve de bash, sur Linux comme sur un
    // Mac, parce que `Bun.spawnSync` y échoue comme pour un fichier absent ; et aucun signal ne
    // part. Son dossier temporaire est à lui seul, pour y compter ce qui reste.
    const temporary = join(root, "tmp");
    mkdirSync(temporary);
    const run = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createLiveShell } from ${JSON.stringify(join(import.meta.dir, "..", "src", "live-shell.ts"))};
Bun.spawnSync = () => {
  throw new Error("no bash on this machine");
};
process.kill = () => {
  throw new Error("no signal from this test");
};
const live = createLiveShell({ cwd: ${JSON.stringify(root)}, env: () => ({}) });
const said = [];
for (let attempt = 0; attempt < 2; attempt++) {
  try {
    await live.run({ command: "true", deadline: Date.now() + 5_000 });
    said.push("a shell started");
  } catch (error) {
    said.push(error.message);
  }
}
console.log(JSON.stringify({ where: tmpdir(), said, left: readdirSync(tmpdir()) }));`,
      ],
      { env: { ...process.env, TMPDIR: temporary } },
    );
    const printed = run.stdout.toString().trim();
    if (!printed) throw new Error(run.stderr.toString());
    const { where, said, left } = JSON.parse(printed) as {
      where: string;
      said: string[];
      left: string[];
    };
    expect(where).toBe(temporary);
    expect(said).toHaveLength(2);
    for (const message of said)
      expect(message).toContain("needs bash 4.4 or newer, and none was found");
    expect(left.filter((name) => name.startsWith(".openbot-shell-"))).toEqual(
      [],
    );
  }, 20_000);

  test("a probe said to be process 1, 0 or below sends no signal, and one with its own PID kills its group", () => {
    /*
     * `kill(-1)` atteindrait tous les processus que l'ordinateur peut atteindre, et `kill(-0)` son
     * propre groupe. Rien ne part ici : le lancement de la sonde est un faux, qui dit le PID qu'on
     * veut et la version 5.2, et l'envoi du signal un espion, qui note et n'envoie rien. Le PID du
     * témoin dépasse le plus grand que Linux donne (2^22) : aucun groupe ne le porte.
     */
    const sent: unknown[][] = [];
    let pid = 0;
    const kill = spyOn(process, "kill").mockImplementation((...args) => {
      sent.push(args);
      return true;
    });
    const spawn = spyOn(Bun, "spawnSync").mockImplementation(
      () =>
        ({
          pid,
          exitCode: 0,
          exitedDueToTimeout: false,
          success: true,
          stdout: Buffer.from("5 2\n"),
          stderr: Buffer.from(""),
        }) as unknown as ReturnType<typeof Bun.spawnSync>,
    );
    try {
      // Sans les espions, rien n'est sondé : ni un vrai lancement, ni un vrai signal.
      if (
        (process.kill as unknown) !== kill ||
        (Bun.spawnSync as unknown) !== spawn
      )
        throw new Error("the spies are not in place: nothing is probed");
      const signals: Record<string, unknown[][]> = {};
      for (pid of [4_194_305, 1, 0, -1]) {
        sent.length = 0;
        expect(findBashOn("", ["/fake/bash"])).toBe("/fake/bash");
        signals[String(pid)] = [...sent];
      }
      expect(signals).toEqual({
        "4194305": [[-4_194_305, "SIGKILL"]],
        "1": [],
        "0": [],
        "-1": [],
      });
    } finally {
      kill.mockRestore();
      spawn.mockRestore();
    }
  });
});

/**
 * Escouade (#392) : suites de la PR 391. Le dossier d'un shell part aussi quand son lancement échoue
 * après la création du dossier : `Bun.spawn` qui lève (limite de processus atteinte, bash absent),
 * ou l'écriture d'un de ses fichiers (disque plein).
 */
describe("what a shell that fails to start leaves behind (#392)", () => {
  /**
   * Deux essais de shell, dans un dossier temporaire à eux seuls pour y compter ce qui reste :
   * `tmpdir()` relit `TMPDIR` à chaque appel. Ce que chaque essai a dit, et les `.openbot-shell-*`
   * restés après eux.
   */
  async function twoAttempts(bash: string) {
    const temporary = join(root, "tmp");
    mkdirSync(temporary);
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = temporary;
    const live = createLiveShell({
      cwd: root,
      env: () => ({ PATH: process.env.PATH ?? "", LANG: "C.UTF-8" }),
      bash,
    });
    const said: string[] = [];
    try {
      if (tmpdir() !== temporary)
        throw new Error("tmpdir() does not follow TMPDIR: nothing is counted");
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await live.run({ command: "true", deadline: Date.now() + 5_000 });
          said.push("a shell started");
        } catch (error) {
          said.push((error as Error).message);
        }
      }
    } finally {
      live.dispose();
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
    return {
      said,
      left: readdirSync(temporary).filter((name) =>
        name.startsWith(".openbot-shell-"),
      ),
    };
  }

  test("a bash that cannot be launched leaves no folder behind, and its error reaches the caller", async () => {
    // `Bun.spawn` lève tout de suite sur un exécutable absent (`ENOENT`) : le même chemin qu'une
    // limite de processus atteinte (`EAGAIN`).
    const { said, left } = await twoAttempts(join(root, "no-such-bash"));
    expect(said).toHaveLength(2);
    for (const message of said) expect(message).toContain("ENOENT");
    expect(left).toEqual([]);
  }, 20_000);

  test("a startup file that cannot be written leaves no folder behind, and its error reaches the caller", async () => {
    // Le disque plein, simulé à la deuxième écriture : le dossier tient déjà `turn`, il faut donc
    // le retirer avec ce qu'il contient. Le vrai bash est donné : sans l'échec, un shell démarrerait.
    const write = fs.writeFileSync;
    const refused: string[] = [];
    const full = spyOn(fs, "writeFileSync").mockImplementation(
      (file, data, options) => {
        const path = String(file);
        if (
          path.startsWith(join(root, "tmp", ".openbot-shell-")) &&
          basename(path) === "bashrc"
        ) {
          refused.push(path);
          throw Object.assign(
            new Error(`ENOSPC: no space left on device, write '${path}'`),
            { code: "ENOSPC" },
          );
        }
        write(file, data, options);
      },
    );
    try {
      const { said, left } = await twoAttempts(findBash());
      expect(refused).toHaveLength(2);
      expect(said).toHaveLength(2);
      for (const message of said) expect(message).toContain("ENOSPC");
      expect(left).toEqual([]);
    } finally {
      full.mockRestore();
    }
  }, 20_000);
});

/**
 * Escouade (#406) : suites de la PR 402. Un shell que `Bun.spawn` rend sans son terminal (ce que Bun
 * 1.4.3 ne fait pas) n'aurait personne à qui parler, et rien ne l'arrêterait plus : `spawnShell` le
 * tue avant de lever. Pour le voir, un espion sur `Bun.spawn` lance, à la place de ce shell et sans
 * terminal, un vrai `sleep` qui ne finirait pas seul. Les autres lancements passent tels quels.
 *
 * L'autre garde de la PR 402, l'attente de la première invite posée après `Bun.spawn`, n'a pas de
 * test : posée avant, elle restait dans la liste des attentes après un lancement en échec, une par
 * essai. Mais c'est la résolution d'une promesse que plus personne n'attend : l'appeler ne fait rien,
 * et la première invite du shell suivant vide la liste. Elle ne se verrait que dans le tas, par un
 * compte d'objets après un ramasse-miettes, ce qui ferait un test fragile dans une suite déjà serrée
 * sur ses délais.
 */
describe("a shell started without its terminal (#406)", () => {
  test("is killed, and leaves no folder behind, and its error reaches the caller", async () => {
    const temporary = join(root, "tmp");
    mkdirSync(temporary);
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = temporary;
    const bash = join(root, "bash-never-launched");
    const spawn = Bun.spawn as (
      command: string[],
      options?: Record<string, unknown>,
    ) => Bun.Subprocess;
    const instead: Bun.Subprocess[] = [];
    const spy = spyOn(Bun, "spawn").mockImplementation(((
      command: string[],
      options?: Record<string, unknown>,
    ) => {
      if (command[0] !== bash || !options?.terminal)
        return spawn.call(Bun, command, options);
      const child = spawn.call(Bun, ["sleep", "30"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      instead.push(child);
      return child;
    }) as unknown as typeof Bun.spawn);
    const live = createLiveShell({
      cwd: root,
      env: () => ({ PATH: process.env.PATH ?? "", LANG: "C.UTF-8" }),
      bash,
    });
    let said: string;
    try {
      if ((Bun.spawn as unknown) !== spy)
        throw new Error("the spy is not in place: nothing is tested");
      if (tmpdir() !== temporary)
        throw new Error("tmpdir() does not follow TMPDIR: nothing is counted");
      try {
        await live.run({ command: "true", deadline: Date.now() + 5_000 });
        said = "a shell started";
      } catch (error) {
        said = (error as Error).message;
      }
    } finally {
      spy.mockRestore();
      live.dispose();
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
    // Il a 2 s pour finir : le signal est parti, sa fin peut suivre de peu. S'il est encore là, il
    // est tué ici par son PID exact, pour que le test ne laisse rien derrière lui.
    const ended = await Promise.all(
      instead.map(async (child) => {
        const gone = await Promise.race([
          child.exited.then(() => true),
          Bun.sleep(2_000).then(() => false),
        ]);
        if (!gone) {
          child.kill("SIGKILL");
          await child.exited;
        }
        return { gone, signal: gone ? child.signalCode : null };
      }),
    );
    expect({
      said,
      ended,
      left: readdirSync(temporary).filter((name) =>
        name.startsWith(".openbot-shell-"),
      ),
    }).toEqual({
      said: "The shell's terminal could not be opened.",
      ended: [{ gone: true, signal: "SIGKILL" }],
      left: [],
    });
  }, 20_000);
});
