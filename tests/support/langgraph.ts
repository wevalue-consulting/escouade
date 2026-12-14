// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/*
 * Le vrai point d'entrée d'`agent-langgraph`, lancé par un test, et les faux fournisseurs qui lui
 * répondent sur la boucle locale (#438, #486). Partagé par `tests/harnais-sans-adresse.test.ts` et
 * `server/tests/adresses-modeles-harnais.test.ts`.
 */

import { join } from "node:path";

const RACINE = join(import.meta.dir, "..", "..");

/** Les variables que le `.env` du dépôt pourrait apporter, nommées : bun le charge dans l'enfant. */
export const ENVIRONNEMENT_VIDE = {
  PATH: process.env.PATH ?? "",
  MANAGED_AGENT_TOKEN: "jeton-de-test",
  BOT_MODEL: "",
  BOT_RESPONSES_API: "false",
  BOT_REASONING_EFFORT: "",
  OPENAI_API_KEY: "",
  OPENAI_BASE_URL: "",
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_BASE_URL: "",
  GOOGLE_API_KEY: "",
  GOOGLE_GENERATIVE_AI_BASE_URL: "",
};

export function lancerLangGraph(environnement: Record<string, string>) {
  return Bun.spawn(
    ["bun", join(RACINE, "agent-langgraph", "src", "index.ts")],
    {
      env: { ...ENVIRONNEMENT_VIDE, ...environnement },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
}

/**
 * Un tour du harnais lancé sur `port` : attend qu'il écoute, lui envoie « Bonjour ? », et rend le
 * flux AG-UI de sa réponse.
 */
export async function tourLangGraph(
  port: number,
  harnais: ReturnType<typeof lancerLangGraph>,
): Promise<string> {
  const base = `http://127.0.0.1:${port}`;
  for (let essai = 0; ; essai++) {
    const pret = await fetch(`${base}/health`).catch(() => null);
    if (pret?.ok) break;
    if (essai > 200)
      throw new Error(
        `agent-langgraph n'a pas démarré : ${await new Response(harnais.stderr).text()}`,
      );
    await Bun.sleep(50);
  }
  return await envoyerTour(port);
}

/** « Bonjour ? » envoyé au harnais qui écoute sur `port`, et le flux AG-UI de sa réponse. */
export async function envoyerTour(port: number): Promise<string> {
  const reponse = await fetch(`http://127.0.0.1:${port}/ag-ui`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openbot-agent-token": "jeton-de-test",
    },
    body: JSON.stringify({
      threadId: "t",
      runId: "r",
      messages: [{ id: "m", role: "user", content: "Bonjour ?" }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  return await reponse.text();
}

/** Un flux SSE fait d'événements `data:`, et `event:` quand l'API les nomme (Anthropic). */
export function fluxSse(
  evenements: { event?: string; data: unknown }[],
): Response {
  const corps = evenements
    .map(
      ({ event, data }) =>
        `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
    )
    .join("");
  return new Response(corps, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** La réponse « Bonjour. » de chaque fournisseur, dans le flux de son API. */
export const REPONSES: Record<
  "google" | "anthropic" | "openai",
  () => Response
> = {
  google: () =>
    fluxSse([
      {
        data: {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "Bonjour." }] },
              finishReason: "STOP",
              index: 0,
            },
          ],
        },
      },
    ]),
  anthropic: () =>
    fluxSse([
      {
        event: "message_start",
        data: {
          type: "message_start",
          message: {
            id: "msg",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5-5",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
      },
      {
        event: "content_block_start",
        data: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        },
      },
      {
        event: "content_block_delta",
        data: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Bonjour." },
        },
      },
      {
        event: "content_block_stop",
        data: { type: "content_block_stop", index: 0 },
      },
      {
        event: "message_delta",
        data: {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        },
      },
      { event: "message_stop", data: { type: "message_stop" } },
    ]),
  openai: () =>
    fluxSse([
      {
        data: {
          id: "c",
          object: "chat.completion.chunk",
          created: 0,
          model: "gpt-5.5",
          choices: [
            { index: 0, delta: { content: "Bonjour." }, finish_reason: null },
          ],
        },
      },
      {
        data: {
          id: "c",
          object: "chat.completion.chunk",
          created: 0,
          model: "gpt-5.5",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        },
      },
      { data: "[DONE]" },
    ]),
};
