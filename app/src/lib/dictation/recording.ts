import {
  DICTATION_TIMEOUT_MS,
  dictationExtension,
  dictationMediaType,
  MAX_DICTATION_BYTES,
} from "@openbot/shared/dictation";
import { t } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";

export interface Recording {
  /** Shared with the visualizer; the recorder owns this stream's lifetime. */
  readonly stream?: MediaStream;
  finish(): Promise<Blob>;
  cancel(): void;
}

export function recordingSupported(): boolean {
  return (
    typeof MediaRecorder !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export async function startRecording(
  onError: (error: Error) => void,
): Promise<Recording> {
  if (!recordingSupported())
    throw new Error(
      t(
        "La dictée demande un navigateur compatible et HTTPS (ou localhost).",
        "Dictation requires a supported browser and HTTPS (or localhost).",
      ),
    );
  const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find(
    (type) => MediaRecorder.isTypeSupported(type),
  );
  if (!mimeType)
    throw new Error(
      t(
        "Ce navigateur ne sait pas enregistrer dans un format audio pris en charge.",
        "This browser cannot record a supported audio format.",
      ),
    );
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType });
  } catch (error) {
    release();
    throw error;
  }
  let chunks: Blob[] = [];
  let size = 0;
  let done: ReturnType<typeof Promise.withResolvers<Blob>> | undefined;
  const cancel = () => {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    if (recorder.state !== "inactive") recorder.stop();
    release();
    chunks = [];
    done?.reject(new DOMException("Recording cancelled", "AbortError"));
  };
  recorder.ondataavailable = (event) => {
    size += event.data.size;
    if (size > MAX_DICTATION_BYTES) {
      cancel();
      onError(
        new Error(
          t(
            "L'enregistrement est trop long. Essayez un message plus court.",
            "Recording is too large. Try a shorter message.",
          ),
        ),
      );
      return;
    }
    if (event.data.size) chunks.push(event.data);
  };
  recorder.onerror = () => {
    cancel();
    onError(
      new Error(
        t(
          "Le micro a arrêté d'enregistrer. Réessayez.",
          "The microphone stopped recording. Please try again.",
        ),
      ),
    );
  };
  recorder.onstop = () => {
    release();
    if (!done) {
      onError(
        new Error(
          t(
            "L'enregistrement a été interrompu. Réessayez.",
            "Recording was interrupted. Please try again.",
          ),
        ),
      );
      return;
    }
    done.resolve(
      new Blob(chunks, { type: dictationMediaType(recorder.mimeType) }),
    );
    chunks = [];
  };
  try {
    recorder.start(250);
  } catch (error) {
    cancel();
    throw error;
  }
  return {
    stream,
    cancel,
    finish() {
      if (done) return done.promise;
      done = Promise.withResolvers<Blob>();
      if (recorder.state === "inactive") {
        release();
        done.reject(
          new Error(
            t(
              "L'enregistrement s'est arrêté avant que le son soit recueilli.",
              "Recording stopped before audio could be collected.",
            ),
          ),
        );
      } else {
        recorder.stop();
        release();
      }
      return done.promise;
    },
  };
}

export async function transcribeRecording(
  audio: Blob,
  signal: AbortSignal,
): Promise<string> {
  const type = dictationMediaType(audio.type);
  const extension = dictationExtension(type);
  if (!extension || !audio.size || audio.size > MAX_DICTATION_BYTES) {
    throw new Error(
      t(
        "L'enregistrement est vide ou non pris en charge. Enregistrez à nouveau.",
        "The recording is empty or unsupported. Please record again.",
      ),
    );
  }
  const body = new FormData();
  body.set("file", audio, `recording.${extension}`);
  const response = await fetch("/api/audio/transcriptions", {
    method: "POST",
    credentials: "include",
    headers: { "x-openbot-dictation": "1" },
    body,
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(DICTATION_TIMEOUT_MS + 5_000),
    ]),
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // Escouade (#187) : le code du refus, dit dans la langue de l'interface ; sinon, comme avant.
    throw new Error(
      personMessage(result) ??
        (result &&
        typeof result === "object" &&
        "error" in result &&
        typeof result.error === "string"
          ? result.error
          : t(
              "La transcription a échoué. Réessayez.",
              "Transcription failed. Please retry.",
            )),
    );
  }
  if (
    !result ||
    typeof result !== "object" ||
    !("text" in result) ||
    typeof result.text !== "string" ||
    !result.text.trim()
  ) {
    throw new Error(
      t(
        "Aucune parole détectée. Réessayez d'enregistrer.",
        "No speech was detected. Try recording again.",
      ),
    );
  }
  return result.text.trim();
}
