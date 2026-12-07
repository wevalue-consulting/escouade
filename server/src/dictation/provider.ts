import {
  type PersonMessageCode,
  personMessageText,
} from "@openbot/shared/person-messages";
import type { TranscriptionConfig } from "./config";

export interface TranscriptionProvider {
  transcribe(file: File, signal: AbortSignal): Promise<string>;
}

type TranscriptionErrorCode = Extract<
  PersonMessageCode,
  "dictation.service_busy" | "dictation.failed" | "dictation.invalid_response"
>;

/**
 * A safe, actionable message; upstream response bodies can contain deployment secrets.
 *
 * Escouade (#187) : l'erreur porte son code du catalogue (`shared/person-messages.ts`), que la route
 * relaie ; le message reste la phrase anglaise de ce code.
 */
export class TranscriptionError extends Error {
  constructor(readonly code: TranscriptionErrorCode) {
    super(personMessageText(code, {}, "en"));
  }
}

type Transport = (url: string, init: RequestInit) => Promise<Response>;

export function createTranscriptionProvider(
  config: TranscriptionConfig,
  transport: Transport = fetch,
): TranscriptionProvider {
  switch (config.provider) {
    case "openai-compatible":
      return {
        async transcribe(file, signal) {
          const body = new FormData();
          body.set("file", file);
          body.set("model", config.model);
          const response = await transport(
            `${config.baseUrl}/audio/transcriptions`,
            {
              method: "POST",
              headers: config.apiKey
                ? { authorization: `Bearer ${config.apiKey}` }
                : {},
              body,
              signal,
              // A redirect must never send a recording to an unconfigured destination.
              redirect: "error",
            },
          );
          if (!response.ok) {
            throw new TranscriptionError(
              response.status === 429
                ? "dictation.service_busy"
                : "dictation.failed",
            );
          }
          const result: unknown = await response.json().catch(() => null);
          if (
            !result ||
            typeof result !== "object" ||
            !("text" in result) ||
            typeof result.text !== "string"
          ) {
            throw new TranscriptionError("dictation.invalid_response");
          }
          return result.text.trim();
        },
      };
  }
}
