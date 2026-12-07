import {
  DICTATION_TIMEOUT_MS,
  dictationExtension,
  dictationMediaType,
  MAX_DICTATION_BYTES,
} from "@openbot/shared/dictation";
import { invalidRequest, personError } from "@openbot/shared/person-messages";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import { TranscriptionError, type TranscriptionProvider } from "./provider";

export function createDictationRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  provider: TranscriptionProvider | undefined,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  const active = new Set<string>();
  app.use("*", requireUser);
  app.post(
    "/transcriptions",
    async (context, next) => {
      // A cross-origin HTML form cannot set this header; this route grants no CORS access.
      if (context.req.header("x-openbot-dictation") !== "1") {
        return context.json(invalidRequest("Invalid dictation request."), 403);
      }
      if (!provider)
        return context.json(personError("dictation.not_configured"), 503);
      const actorId = context.var.actor.id;
      if (active.has(actorId) || active.size >= 8) {
        return context.json(personError("dictation.busy"), 429);
      }
      active.add(actorId);
      try {
        await next();
      } finally {
        active.delete(actorId);
      }
    },
    bodyLimit({
      maxSize: MAX_DICTATION_BYTES + 64 * 1024,
      onError: (context) =>
        context.json(
          personError("dictation.too_large", {
            limitBytes: MAX_DICTATION_BYTES,
          }),
          413,
        ),
    }),
    async (context) => {
      const body = await context.req.raw.formData().catch(() => null);
      const file = body?.get("file");
      if (!(file instanceof File) || !file.size) {
        return context.json(
          invalidRequest("An audio recording is required."),
          400,
        );
      }
      if (file.size > MAX_DICTATION_BYTES) {
        return context.json(
          personError("dictation.too_large", {
            limitBytes: MAX_DICTATION_BYTES,
          }),
          413,
        );
      }
      const mediaType = dictationMediaType(file.type);
      const extension = dictationExtension(mediaType);
      if (!extension) {
        return context.json(personError("dictation.format_unsupported"), 415);
      }
      if (!provider)
        return context.json(personError("dictation.not_configured"), 503);
      const signal = AbortSignal.any([
        context.req.raw.signal,
        AbortSignal.timeout(DICTATION_TIMEOUT_MS),
      ]);
      context.header("Cache-Control", "no-store");
      try {
        const text = await provider.transcribe(
          new File([file], `recording.${extension}`, { type: mediaType }),
          signal,
        );
        if (!text) return context.json(personError("dictation.no_speech"), 422);
        return context.json({ text });
      } catch (error) {
        if (signal.aborted) {
          return context.json(personError("dictation.timeout"), 504);
        }
        return context.json(
          personError(
            error instanceof TranscriptionError
              ? error.code
              : "dictation.unreachable",
          ),
          502,
        );
      }
    },
  );
  return app;
}
