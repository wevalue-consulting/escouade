// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import type { BaseEvent, Message } from "@ag-ui/client";
import {
  GRIST_ADD,
  GRIST_ADD_TOOL,
  GRIST_UPDATE,
  GRIST_UPDATE_TOOL,
} from "@openbot/shared/grist-update";
import {
  conserverPreuvesGrist,
  estEcritureGrist,
  historiqueGrist,
} from "../src/runtime/historique-grist";

test("#1181 : les noms Grist sont liés à leur opération exacte", () => {
  expect(estEcritureGrist(GRIST_ADD_TOOL, GRIST_ADD)).toBe(true);
  expect(estEcritureGrist(GRIST_ADD_TOOL, GRIST_UPDATE)).toBe(false);
  expect(estEcritureGrist(GRIST_UPDATE_TOOL, GRIST_ADD)).toBe(false);
  expect(estEcritureGrist("mcp__grist__read_records")).toBe(false);
});

test("#1181 : le fil masque les deux écritures, jamais le texte de la personne ni les arguments étrangers", () => {
  const initial: Message[] = [
    { id: "demande", role: "user", content: "Mon texte, document Atlas." },
    {
      id: "appels",
      role: "assistant",
      toolCalls: [
        {
          id: "ajout",
          type: "function",
          function: { name: GRIST_ADD_TOOL, arguments: "privé-ajout" },
        },
        {
          id: "mise-à-jour",
          type: "function",
          function: {
            name: GRIST_UPDATE_TOOL,
            arguments: "privé-modification",
          },
        },
        {
          id: "autre",
          type: "function",
          function: { name: "autre", arguments: "ordinaire" },
        },
      ],
    },
    { id: "reçu", role: "tool", toolCallId: "ajout", content: "privé-reçu" },
  ];
  const lecture = historiqueGrist().messages(initial);
  expect(lecture[0]).toEqual(initial[0]);
  expect(JSON.stringify(lecture)).not.toContain("privé-");
  expect(JSON.stringify(lecture)).toContain("ordinaire");
  expect(conserverPreuvesGrist(initial, lecture)).toEqual(initial);
  for (const source of [
    {
      type: "RUN_STARTED",
      input: { messages: initial, state: { messages: initial } },
    },
    { type: "STATE_SNAPSHOT", snapshot: { messages: initial } },
    { type: "MESSAGES_SNAPSHOT", messages: initial },
    {
      type: "MESSAGES_SNAPSHOT",
      messages: [
        {
          id: "appels",
          role: "assistant",
          toolCalls: [
            { id: "ajout", name: GRIST_ADD_TOOL, args: "privé-ajout" },
          ],
        },
        initial[2],
      ],
    },
  ]) {
    const rendu = historiqueGrist().evenement(source as BaseEvent);
    expect(JSON.stringify(rendu)).not.toContain("privé-");
    expect(JSON.stringify(rendu)).toContain(GRIST_ADD_TOOL);
  }
  const flux = historiqueGrist();
  for (const source of [
    {
      type: "TOOL_CALL_START",
      toolCallName: GRIST_ADD_TOOL,
      toolCallId: "ajout",
    },
    { type: "TOOL_CALL_ARGS", toolCallId: "ajout", delta: "privé-ajout" },
    { type: "TOOL_CALL_RESULT", toolCallId: "ajout", content: "privé-reçu" },
    {
      type: "TOOL_CALL_CHUNK",
      toolCallName: GRIST_ADD_TOOL,
      toolCallId: "suite",
      delta: "privé-ajout",
    },
    { type: "TOOL_CALL_CHUNK", delta: "privé-fragment" },
  ]) {
    const rendu = flux.evenement({
      ...source,
      rawEvent: "privé-brut",
    } as BaseEvent);
    expect(JSON.stringify(rendu)).not.toContain("privé-");
  }
});
