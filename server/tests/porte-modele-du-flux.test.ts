// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { lecteurDesModeles, modelesDeLaReponse } from "../src/admin/gate";

/*
 * #308 : la porte des modèles relevait le premier `"model"` venu dans le flux d'un collègue IA
 * distant, même l'argument d'un outil ou un champ de son état. Elle ne lit plus que les modèles de la
 * réponse : l'usage déclaré en fin de tour (AG-UI), ou l'événement `RAW` du fournisseur.
 * #352 : tous ceux que la réponse donne, et sur un flux dont les lignes finissent par un `\r` seul.
 */
const data = (evenement: unknown) => `data: ${JSON.stringify(evenement)}\n\n`;

describe("les modèles de la réponse", () => {
  test("le champ `model` de l'événement du fournisseur, tel quel", () => {
    expect(
      modelesDeLaReponse({
        type: "RAW",
        event: { object: "chat.completion.chunk", model: "albert-large" },
      }),
    ).toEqual(["albert-large"]);
    expect(
      modelesDeLaReponse({ type: "RAW", event: { model: "openai/gpt-4o" } }),
    ).toEqual(["openai/gpt-4o"]);
  });

  test("celui de la réponse d'OpenAI (Responses) et du message d'Anthropic", () => {
    expect(
      modelesDeLaReponse({
        type: "RAW",
        event: { type: "response.created", response: { model: "gpt-5.5" } },
      }),
    ).toEqual(["gpt-5.5"]);
    expect(
      modelesDeLaReponse({
        type: "RAW",
        event: { type: "message_start", message: { model: "claude-test" } },
      }),
    ).toEqual(["claude-test"]);
  });

  /* L'usage d'AG-UI sépare `provider` et `model` : le nom est pris seul, jamais recomposé. */
  test("celui de l'usage déclaré en fin de tour, sans son fournisseur", () => {
    expect(
      modelesDeLaReponse({
        type: "RUN_FINISHED",
        threadId: "t",
        runId: "r",
        usage: [{ provider: "openai", model: "gpt-4o", inputTokens: 12 }],
      }),
    ).toEqual(["gpt-4o"]);
    expect(
      modelesDeLaReponse({
        type: "RUN_ERROR",
        message: "x",
        usage: [{ inputTokens: 3 }, { model: "albert-large" }],
      }),
    ).toEqual(["albert-large"]);
    expect(
      modelesDeLaReponse({
        type: "RUN_FINISHED",
        usage: [{ provider: "openai", inputTokens: 3 }],
      }),
    ).toEqual([]);
    expect(
      modelesDeLaReponse({ type: "RUN_FINISHED", result: { model: "x" } }),
    ).toEqual([]);
  });

  /* #352 : un tour sur plusieurs modèles les déclare tous, chacun dans son entrée. */
  test("chaque entrée de l'usage, pas seulement la première", () => {
    expect(
      modelesDeLaReponse({
        type: "RUN_FINISHED",
        usage: [
          { provider: "openai", model: "gpt-4o", inputTokens: 12 },
          { inputTokens: 1 },
          { provider: "openai", model: "gpt-4o-mini", inputTokens: 3 },
        ],
      }),
    ).toEqual(["gpt-4o", "gpt-4o-mini"]);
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
      expect(modelesDeLaReponse(leurre)).toEqual([]);
  });
});

describe("le flux lu morceau par morceau", () => {
  test("le modèle de la réponse, pas l'argument d'outil ni l'état nommés avant lui", () => {
    const lire = lecteurDesModeles();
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
    expect(lire(flux)).toEqual(["openai/gpt-distant"]);
  });

  /* #352 : la porte cessait de lire au premier modèle ; le lecteur les rend tous, dans l'ordre. */
  test("chaque modèle que la réponse donne, d'un morceau à l'autre", () => {
    const lire = lecteurDesModeles();
    expect(
      lire(
        data({ type: "RAW", event: { model: "albert-large" } }) +
          data({ type: "TEXT_MESSAGE_CONTENT", delta: "Bonjour." }) +
          data({ type: "RAW", event: { model: "albert-small" } }),
      ),
    ).toEqual(["albert-large", "albert-small"]);
    expect(
      lire(
        data({
          type: "RUN_FINISHED",
          usage: [{ model: "albert-large" }, { model: "gpt-4o" }],
        }),
      ),
    ).toEqual(["albert-large", "gpt-4o"]);
  });

  test("une ligne coupée entre deux morceaux, et des fins de ligne CRLF", () => {
    const lire = lecteurDesModeles();
    const ligne = data({
      type: "RAW",
      event: { model: "albert-large" },
    }).replace("\n\n", "\r\n\r\n");
    const milieu = Math.floor(ligne.length / 2);
    expect(lire(": keep-alive\r\n\r\n")).toEqual([]);
    expect(lire(ligne.slice(0, milieu))).toEqual([]);
    expect(lire(ligne.slice(milieu))).toEqual(["albert-large"]);
  });

  /*
   * #352 : SSE admet un `\r` seul comme fin de ligne. Il n'en était pas une : la ligne du modèle
   * restait ouverte, recollée à la suivante, et le modèle restait inconnu.
   */
  test("des fins de ligne `\\r` seules", () => {
    const lire = lecteurDesModeles();
    const enCR = (evenement: unknown) =>
      `data: ${JSON.stringify(evenement)}\r\r`;
    expect(
      lire(
        enCR({ type: "RUN_STARTED" }) +
          enCR({ type: "RAW", event: { model: "albert-large" } }) +
          enCR({ type: "RUN_FINISHED", usage: [{ model: "albert-small" }] }),
      ),
    ).toEqual(["albert-large", "albert-small"]);
  });

  test("un `\\r\\n` coupé entre deux morceaux ne recolle ni ne perd aucune ligne", () => {
    const lire = lecteurDesModeles();
    const premiere = `data: ${JSON.stringify({ type: "RAW", event: { model: "albert-large" } })}`;
    const seconde = `data: ${JSON.stringify({ type: "RAW", event: { model: "albert-small" } })}`;
    // Le `\r` finit le premier morceau, le `\n` ouvre le second.
    expect(lire(`${premiere}\r`)).toEqual(["albert-large"]);
    expect(lire(`\n${seconde}\r\n\r\n`)).toEqual(["albert-small"]);
  });

  test("une ligne trop longue est sautée, et la suivante lue", () => {
    const lire = lecteurDesModeles();
    const longue = data({
      type: "RAW",
      event: { model: "openai/gpt-test", remplissage: "x".repeat(300_000) },
    });
    for (let debut = 0; debut < longue.length; debut += 16_384)
      expect(lire(longue.slice(debut, debut + 16_384))).toEqual([]);
    expect(
      lire(data({ type: "RAW", event: { model: "albert-large" } })),
    ).toEqual(["albert-large"]);
  });

  test("un flux qui ne nomme aucun modèle de réponse", () => {
    const lire = lecteurDesModeles();
    expect(
      lire(
        data({ type: "RUN_STARTED" }) +
          data({ type: "TEXT_MESSAGE_CONTENT", delta: '"model":"x"' }) +
          "data: pas du JSON\n\n" +
          data({ type: "RUN_FINISHED" }),
      ),
    ).toEqual([]);
  });
});
