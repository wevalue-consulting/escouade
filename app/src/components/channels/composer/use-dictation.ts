import {
  type OnDeviceSpeech,
  onDeviceSpeech,
} from "@openbot/shared/on-device-speech";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { LiveDictation, liveDictationSource } from "@/lib/dictation/live";
import { type DictationMode, dictationMode } from "@/lib/dictation/mode";
import {
  recordingSupported,
  startRecording,
  transcribeRecording,
} from "@/lib/dictation/recording";
import {
  type DictationIntent,
  DictationSession,
} from "@/lib/dictation/session";
import { intlLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";

export type { DictationMode };

/** The language live dictation listens in: the browser's, else the app's. */
function dictationLanguage(): string {
  return (
    (typeof navigator !== "undefined" && navigator.language) || intlLocale()
  );
}

export function useDictation(
  handlers: {
    onTranscript: (text: string, intent: DictationIntent) => void;
    onLiveStart: () => void;
    onLiveText: (text: string) => void;
  },
  disabled: boolean,
) {
  const { data } = useQuery(
    { ...deploymentCapabilitiesQueryOptions(), enabled: !disabled },
    queryClient,
  );
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const [session] = useState(
    () =>
      new DictationSession({
        record: startRecording,
        transcribe: transcribeRecording,
        onTranscript: (text, intent) =>
          handlersRef.current.onTranscript(text, intent),
      }),
  );
  const [source] = useState(() => liveDictationSource());
  const [live] = useState(
    () =>
      new LiveDictation({
        source: () => source,
        language: dictationLanguage,
        onStart: () => handlersRef.current.onLiveStart(),
        onText: (text) => handlersRef.current.onLiveText(text),
      }),
  );
  const state = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const liveState = useSyncExternalStore(
    live.subscribe,
    live.getSnapshot,
    live.getSnapshot,
  );
  /*
   * Escouade (#110) : dans un navigateur, le micro « live » attend que le navigateur dise qu'il sait
   * reconnaître la langue sur l'appareil. Demandé seulement quand le serveur permet cette dictée et
   * n'a pas de fournisseur de transcription.
   */
  const browserRecognition =
    source?.platform === "browser" ? source.Recognition : null;
  const asksOnDevice =
    !disabled &&
    browserRecognition !== null &&
    data?.transcription !== true &&
    data?.browserDictation === true;
  const language = dictationLanguage();
  const [onDevice, setOnDevice] = useState<OnDeviceSpeech>();
  useEffect(() => {
    if (!asksOnDevice || !browserRecognition) return;
    let current = true;
    void onDeviceSpeech(browserRecognition, language).then((status) => {
      if (current) setOnDevice(status);
    });
    return () => {
      current = false;
    };
  }, [asksOnDevice, browserRecognition, language]);
  const mode: DictationMode = dictationMode(data, source, onDevice);
  useEffect(() => {
    if (disabled || mode !== "recording") session.cancel();
    if (disabled || mode !== "live") live.release();
  }, [disabled, mode, session, live]);
  /*
   * Escouade (#894) : le nettoyage ne vaut que pour la fin de l'écran, pas pour un changement de mode.
   * React rejoue le nettoyage d'un effet après avoir affiché le nouveau mode : un clic tombé entre les
   * deux, sur un micro déjà à l'écran, lançait une dictée que ce nettoyage arrêtait sans rien dire.
   */
  useEffect(
    () => () => {
      session.cancel();
      live.release();
    },
    [session, live],
  );
  return {
    mode,
    session,
    state,
    available: mode !== null,
    supported: mode === "live" || recordingSupported(),
    /** A recording is under way and has the composer's place: the box is hidden. */
    busy: state.phase !== "idle",
    live: {
      session: live,
      state: liveState,
      /** Listening, about to, or finishing: Enter stops it, and nothing sends. */
      active:
        liveState.phase === "preparing" ||
        liveState.phase === "listening" ||
        liveState.phase === "stopping",
    },
  };
}
