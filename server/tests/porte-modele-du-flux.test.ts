// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { lecteurDuModele, modeleDeLaReponse } from "../src/admin/gate";

/*
 * #308 : la porte des modèles relevait le premier `"model"` venu dans le flux d'un collègue IA
 * distant, même l'argument d'un outil ou un champ de son état. Elle ne lit plus que le modèle de la
 * réponse : l'usage déclaré en fin de tour (AG-UI), ou l'événement `RAW` du fournisseur.
 */
const data = (evenement: unknown) => `data: ${JSON.stringify(evenement)}\n\n`;

describe("le modèle de la réponse", () => {
  test("le champ `model` de l'événement du fournisseur, tel quel", () => {
    expect(
      modeleDeLaReponse({
        type: "RAW",
        event: { object: "chat.completion.chunk", model: "albert-large" },
      }),
    ).toBe("albert-large");
    expect(
      modeleDeLaReponse({ type: "RAW", event: { model: "openai/gpt-4o" } }),
    ).toBe("openai/gpt-4o");
  });

  test("celui de la réponse d'OpenAI (Responses) et du message d'Anthropic", () => {
    expect(
      modeleDeLaReponse({
        type: "RAW",
        event: { type: "response.created", response: { model: "gpt-5.5" } },
      }),
    ).toBe("gpt-5.5");
    expect(
      modeleDeLaReponse({
        type: "RAW",
        event: { type: "message_start", message: { model: "claude-test" } },
      }),
    ).toBe("claude-test");
  });

  /* L'usage d'AG-UI sépare `provider` et `model` : le nom est pris seul, jamais recomposé. */
  test("celui de l'usage déclaré en fin de tour, sans son fournisseur", () => {
    expect(
      modeleDeLaReponse({
        type: "RUN_FINISHED",
        threadId: "t",
        runId: "r",
        usage: [{ provider: "openai", model: "gpt-4o", inputTokens: 12 }],
      }),
    ).toBe("gpt-4o");
    expect(
      modeleDeLaReponse({
        type: "RUN_ERROR",
        message: "x",
        usage: [{ inputTokens: 3 }, { model: "albert-large" }],
      }),
    ).toBe("albert-large");
    expect(
      modeleDeLaReponse({
        type: "RUN_FINISHED",
        usage: [{ provider: "openai", inputTokens: 3 }],
      }),
    ).toBeUndefined();
    expect(
      modeleDeLaReponse({ type: "RUN_FINISHED", result: { model: "x" } }),
    ).toBeUndefined();
  });

  test("rien ailleurs : outil, état, événement à part", () => {
    for (const leurre of [
      { type: "STATE_SNAPSHOT", snapshot: { model: "openai/gpt-test" } },
      { type: "CUSTOM", name: "x", value: { model: "openai/gpt-test" } },
      { type: "TOOL_CALL_RESULT", content: '{"model":"openai/gpt-test"}' },
      { type: "RUN_STARTED", input: { state: { model: "openai/gpt-test" } } },
      { type: "MESSAGES_SNAPSHOT", usage: [{ model: "openai/gpt-test" }] },
      {
        type: "RAW",
        event: {
          type: "content_block_start",
          content_block: {
            type: "tool_use",
            input: { model: "openai/gpt-test" },
          },
        },
      },
      // Un `message` ou une `response` hors des événements qui les portent.
      { type: "RAW", event: { message: { model: "openai/gpt-test" } } },
      { type: "RAW", event: { response: { model: "openai/gpt-test" } } },
      { type: "RAW", event: { data: { input: { model: "openai/gpt-test" } } } },
      { type: "RAW", event: { model: "" } },
      { type: "RAW", event: { model: "x".repeat(201) } },
      { type: "RAW", event: { model: 4 } },
    ])
      expect(modeleDeLaReponse(leurre)).toBeUndefined();
  });
});

describe("le flux lu morceau par morceau", () => {
  test("le modèle de la réponse, pas l'argument d'outil ni l'état nommés avant lui", () => {
    const lire = lecteurDuModele();
    const flux =
      data({ type: "RUN_STARTED" }) +
      data({ type: "STATE_SNAPSHOT", snapshot: { model: "openai/gpt-test" } }) +
      data({
        type: "RAW",
        event: {
          type: "content_block_start",
          content_block: {
            type: "tool_use",
            input: { model: "openai/gpt-test" },
          },
        },
      }) +
      data({ type: "RAW", event: { model: "openai/gpt-distant" } }) +
      data({ type: "RUN_FINISHED" });
    expect(lire(flux)).toBe("openai/gpt-distant");
  });

  test("une ligne coupée entre deux morceaux, et des fins de ligne CRLF", () => {
    const lire = lecteurDuModele();
    const ligne = data({
      type: "RAW",
      event: { model: "albert-large" },
    }).replace("\n\n", "\r\n\r\n");
    const milieu = Math.floor(ligne.length / 2);
    expect(lire(": keep-alive\r\n\r\n")).toBeUndefined();
    expect(lire(ligne.slice(0, milieu))).toBeUndefined();
    expect(lire(ligne.slice(milieu))).toBe("albert-large");
  });

  test("une ligne trop longue est sautée, et la suivante lue", () => {
    const lire = lecteurDuModele();
    const longue = data({
      type: "RAW",
      event: { model: "openai/gpt-test", remplissage: "x".repeat(300_000) },
    });
    for (let debut = 0; debut < longue.length; debut += 16_384)
      expect(lire(longue.slice(debut, debut + 16_384))).toBeUndefined();
    expect(lire(data({ type: "RAW", event: { model: "albert-large" } }))).toBe(
      "albert-large",
    );
  });

  test("un flux qui ne nomme aucun modèle de réponse", () => {
    const lire = lecteurDuModele();
    expect(
      lire(
        data({ type: "RUN_STARTED" }) +
          data({ type: "TEXT_MESSAGE_CONTENT", delta: '"model":"x"' }) +
          "data: pas du JSON\n\n" +
          data({ type: "RUN_FINISHED" }),
      ),
    ).toBeUndefined();
  });
});
