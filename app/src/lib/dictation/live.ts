/*
 * DICTATION THAT TYPES AS YOU SPEAK, WHEN OPENBOT HAS NO TRANSCRIPTION PROVIDER.
 *
 * With a provider configured the composer records and sends the audio to the server
 * (`recording.ts`, `session.ts`), and that path still wins. Without one, the words come from speech
 * recognition the person's own computer or browser already has, and they stream into the message
 * box while the person talks:
 *
 * - In the OpenBot Desktop window: the desktop app's recognizer, on the device
 *   (desktop/src-tauri/src/speech.rs: Apple's Speech framework with on-device recognition required on
 *   macOS, the in-process SAPI recognizer on Windows), through the same bridge narration uses
 *   (@/lib/desktop/speech). The window's own Web Speech API is not used: WKWebView exposes it but it
 *   is unreliable there (WebKit bug 239816), and WebView2 does not run it.
 * - In a browser: its Web Speech API (`SpeechRecognition`, or `webkitSpeechRecognition`), on the
 *   device only. Escouade (#110) : sans `processLocally`, Chrome envoie l'audio au service de
 *   reconnaissance de son éditeur. Chaque reconnaissance le pose donc (`keepOnDevice`), et le micro
 *   n'apparaît que dans un navigateur qui sait garder la parole sur l'appareil
 *   (@openbot/shared/on-device-speech) : ni Safari, ni un Edge, un Chrome ou un Firefox qui n'en a
 *   pas les moyens. Le clic sur le micro demande la langue au navigateur (`install()`), qui la
 *   télécharge la première fois ; aucune reconnaissance ne démarre avant qu'elle soit là.
 *
 * Neither is offered unless the deployment allows it: the server announces `browserDictation`
 * (OPENBOT_BROWSER_DICTATION), closed by default under Escouade's sovereign profile (./mode.ts).
 *
 * Both are driven the same way, as a continuous recognition with interim results. Every result event
 * carries the whole list of phrases so far, so the transcript is rebuilt from the list each time:
 * Chrome folds a phrase's changing tail back into its head when it is final, and the desktop app
 * numbers each phrase as its own result, and rebuilding covers both.
 *
 * The person stops with the Stop button or Enter. The recognizer is asked to hand over its last words,
 * which keep landing in the box until it ends (a short wait at most), and nothing is sent. Typing in the
 * box while listening also stops it, at once, and keeps everything on screen as it is.
 */
import {
  canRecogniseOnDevice,
  installOnDeviceSpeech,
  keepOnDevice,
  onDeviceSpeech,
} from "@openbot/shared/on-device-speech";
import {
  type Recognition,
  type RecognitionConstructor,
  type RecognitionResultEvent,
  speechRecognition,
} from "@/lib/browser/narration";
import { desktopShell } from "@/lib/desktop/shell";
import { desktopRecognition } from "@/lib/desktop/speech";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

/** Where the words come from, which decides what to say when something is refused. */
export type LivePlatform = "mac" | "windows" | "browser";

export type LiveSource = {
  Recognition: RecognitionConstructor;
  platform: LivePlatform;
};

/**
 * The recognizer live dictation uses here, or null where there is none and the microphone is hidden.
 * The desktop app recognises speech on macOS and Windows only. A browser's counts only where it can
 * keep speech on the device (#110).
 */
export function liveDictationSource(
  scope: object = globalThis,
): LiveSource | null {
  const shell = desktopShell();
  if (shell) {
    const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
    const platform = /Mac/.test(agent)
      ? "mac"
      : /Windows/.test(agent)
        ? "windows"
        : null;
    return platform
      ? { Recognition: desktopRecognition(shell), platform }
      : null;
  }
  const Recognition = speechRecognition(scope);
  return Recognition && canRecogniseOnDevice(Recognition)
    ? { Recognition, platform: "browser" }
    : null;
}

export type LiveState =
  | { phase: "idle" }
  /**
   * The system is asking the person for the microphone and speech recognition. In a browser
   * (#110): the browser is asked for the person's language on the device (`browser`), and is still
   * getting it there after a moment, the first time a download (`language`).
   */
  | { phase: "preparing"; waiting?: "browser" | "language" }
  | { phase: "listening" }
  /** Stop was asked for; the recognizer's last words may still arrive. */
  | { phase: "stopping" }
  | { phase: "error"; error: string };

/** How long Stop waits for the recognizer's last words before letting it go. */
export const STOP_GRACE_MS = 2_000;
/** How long the browser may take to have the language ready before the person is told it is downloading. */
const LANGUAGE_NOTICE_MS = 300;
/** How often, and for how long, to ask again while the person answers the system's questions. */
const PERMISSION_POLL_MS = 500;
const PERMISSION_WAIT_MS = 120_000;

/** The transcript so far: every phrase in order, final or not, joined by single spaces. */
export function transcriptOf(event: RecognitionResultEvent): string {
  const words: string[] = [];
  for (let index = 0; index < event.results.length; index++) {
    const phrase = event.results[index]?.[0]?.transcript.trim();
    if (phrase) words.push(phrase);
  }
  return words.join(" ");
}

/** What to tell the person when recognition fails, or null when the failure is not one (no speech, aborted). */
export function liveProblem(
  error: string,
  platform: LivePlatform,
): string | null {
  switch (error) {
    case "no-speech":
    case "aborted":
      return null;
    case "not-allowed":
      return platform === "mac"
        ? t(
            "Escouade ne peut pas utiliser le micro ni la reconnaissance vocale. Activez-les tous deux pour Escouade dans Réglages Système, sous Confidentialité et sécurité, puis réessayez.",
            "OpenBot can't use the microphone or speech recognition. Turn both on for OpenBot in System Settings, under Privacy & Security, then try again.",
          )
        : platform === "windows"
          ? t(
              "Escouade ne peut pas utiliser le micro. Activez l'accès au micro pour les applications dans les Paramètres Windows, sous Confidentialité et sécurité, puis réessayez.",
              "OpenBot can't use the microphone. Turn on microphone access for apps in Windows Settings, under Privacy & security, then try again.",
            )
          : t(
              "L'accès au micro est bloqué. Autorisez-le pour ce site dans votre navigateur, puis réessayez.",
              "Microphone access is blocked. Allow it for this site in your browser, then try again.",
            );
    case "audio-capture":
      return t(
        `${PRODUCT} n'a trouvé aucun micro. Branchez-en un, puis réessayez.`,
        `${PRODUCT} couldn't find a microphone. Connect one, then try again.`,
      );
    case "language-not-supported":
      return platform === "browser"
        ? t(
            "Ce navigateur ne prend pas la dictée dans votre langue sur cet appareil.",
            "This browser can't take dictation in your language on this device.",
          )
        : t(
            "Cet ordinateur ne prend pas la dictée dans votre langue.",
            "This computer can't take dictation in your language.",
          );
    case "service-not-allowed":
      return platform === "browser"
        ? t(
            "Ce navigateur ne peut pas reconnaître la parole sur cet appareil.",
            "This browser can't recognise speech on this device.",
          )
        : t(
            "La reconnaissance vocale n'est pas disponible sur cet ordinateur pour le moment. Réessayez dans un instant.",
            "Speech recognition isn't available on this computer right now. Try again in a moment.",
          );
    default:
      return t(
        "La dictée s'est arrêtée de façon inattendue. Réessayez.",
        "Dictation stopped unexpectedly. Try again.",
      );
  }
}

type Availability = (options: {
  langs: string[];
  processLocally: true;
}) => Promise<unknown>;

const idle: LiveState = { phase: "idle" };

/** One live dictation at a time: its recognizer, its state, and where its words go. */
export class LiveDictation {
  private state: LiveState = idle;
  private listeners = new Set<() => void>();
  private generation = 0;
  private recognition?: Recognition;
  private grace?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly deps: {
      source: () => LiveSource | null;
      language: () => string;
      /** Listening is about to begin: the box as it is now is what the words are added to. */
      onStart: () => void;
      /** The whole transcript so far, each time it changes. */
      onText: (text: string) => void;
      wait?: (ms: number) => Promise<void>;
    },
  ) {}

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(state: LiveState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  /** Listening, or about to, or finishing: Enter stops it and does not send. */
  get active(): boolean {
    return (
      this.state.phase === "preparing" ||
      this.state.phase === "listening" ||
      this.state.phase === "stopping"
    );
  }

  start = async () => {
    if (this.active) return;
    const source = this.deps.source();
    if (!source) return;
    this.release();
    const generation = this.generation;
    const language = this.deps.language();
    const ready =
      source.platform === "browser"
        ? await this.onDevice(source, language, generation)
        : await this.permission(source, language, generation);
    if (!ready || generation !== this.generation) return;
    const recognition = new source.Recognition();
    // Sur l'appareil, ou pas du tout (#110). La reconnaissance du navigateur échoue plutôt que de
    // partir chez son éditeur ; celle de l'app de bureau l'est toujours.
    keepOnDevice(recognition);
    recognition.lang = language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    let problem: string | null = null;
    recognition.onresult = (event) => {
      if (generation !== this.generation) return;
      this.deps.onText(transcriptOf(event));
    };
    recognition.onerror = ({ error }) => {
      if (generation !== this.generation) return;
      problem = liveProblem(error, source.platform) ?? problem;
    };
    recognition.onend = () => {
      if (generation !== this.generation) return;
      this.finish(problem ? { phase: "error", error: problem } : idle);
    };
    this.recognition = recognition;
    this.deps.onStart();
    this.update({ phase: "listening" });
    try {
      recognition.start();
    } catch {
      this.finish({
        phase: "error",
        error: t(
          "Impossible de lancer la dictée. Réessayez.",
          "Dictation couldn't start. Try again.",
        ),
      });
    }
  };

  /** Stop listening and keep the words, including the last ones still on their way. */
  stop = () => {
    if (this.state.phase === "preparing") {
      this.release();
      return;
    }
    if (this.state.phase !== "listening" || !this.recognition) return;
    this.update({ phase: "stopping" });
    const generation = this.generation;
    this.recognition.stop();
    this.grace = setTimeout(() => {
      if (generation === this.generation) this.release();
    }, STOP_GRACE_MS);
  };

  /** Stop at once and take no more words. What is in the box stays. */
  release = () => {
    this.generation++;
    clearTimeout(this.grace);
    const recognition = this.recognition;
    this.recognition = undefined;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.abort();
    }
    if (this.state.phase !== "idle") this.update(idle);
  };

  private finish(state: LiveState) {
    this.generation++;
    clearTimeout(this.grace);
    this.recognition = undefined;
    this.update(state);
  }

  /**
   * Whether the browser has the person's language on the device. Asked from the click, before anything
   * is awaited: `install()` downloads the language the first time, which only a click allows, and
   * unmasks it after that; it answers at once when the language is already there
   * (@openbot/shared/on-device-speech). Nothing listens until it is.
   */
  private async onDevice(
    source: LiveSource,
    language: string,
    generation: number,
  ): Promise<boolean> {
    const installing = installOnDeviceSpeech(source.Recognition, language);
    // Preparing from the click on: Stop, Enter and typing stop it, and Enter sends nothing. The
    // download is announced only if it takes a while, so a language already there shows nothing.
    this.update({ phase: "preparing", waiting: "browser" });
    const slow = setTimeout(() => {
      if (generation === this.generation)
        this.update({ phase: "preparing", waiting: "language" });
    }, LANGUAGE_NOTICE_MS);
    const installed = await installing;
    clearTimeout(slow);
    if (generation !== this.generation) return false;
    if (installed) return true;
    const status = await onDeviceSpeech(source.Recognition, language);
    if (generation !== this.generation) return false;
    this.update({
      phase: "error",
      error:
        status === "unavailable" || status === "unsupported"
          ? (liveProblem("language-not-supported", "browser") ?? "")
          : t(
              "Le navigateur n'a pas pu préparer la dictée sur cet appareil. Réessayez.",
              "The browser couldn't get dictation ready on this device. Try again.",
            ),
    });
    return false;
  }

  /**
   * The desktop app's answer for the language. The first time, it puts the system's microphone and
   * speech recognition questions to the person and answers `downloading` until they have answered.
   */
  private async permission(
    source: LiveSource,
    language: string,
    generation: number,
  ): Promise<boolean> {
    const available = (
      source.Recognition as unknown as { available?: Availability }
    ).available;
    if (typeof available !== "function") return true;
    const wait =
      this.deps.wait ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const asked = Date.now();
    for (;;) {
      let answer: unknown;
      try {
        answer = await available({ langs: [language], processLocally: true });
      } catch {
        answer = "unsupported";
      }
      if (generation !== this.generation) return false;
      if (answer === "available") return true;
      if (answer !== "downloading") {
        this.update({
          phase: "error",
          error:
            answer === "unavailable"
              ? t(
                  "Cet ordinateur ne prend pas la dictée dans votre langue.",
                  "This computer can't take dictation in your language.",
                )
              : t(
                  "La dictée n'est pas disponible sur cet ordinateur.",
                  "Dictation isn't available on this computer.",
                ),
        });
        return false;
      }
      if (Date.now() - asked > PERMISSION_WAIT_MS) {
        this.update({
          phase: "error",
          error: t(
            "Escouade attend toujours l'autorisation. Répondez à la question du système, puis réessayez.",
            "OpenBot is still waiting for permission. Answer the system's question, then try again.",
          ),
        });
        return false;
      }
      if (this.state.phase !== "preparing") this.update({ phase: "preparing" });
      await wait(PERMISSION_POLL_MS);
      if (generation !== this.generation) return false;
    }
  }
}
