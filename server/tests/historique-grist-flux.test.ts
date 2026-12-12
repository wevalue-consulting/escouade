// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import type { BaseEvent, Message } from "@ag-ui/client";
import { GRIST_UPDATE_TOOL } from "@openbot/shared/grist-update";
import {
  conserverPreuvesGrist,
  historiqueGrist,
} from "../src/runtime/historique-grist";

const prive = "donnée-réservée";
const initial: Message[] = [
  { id: "demande", role: "user", content: "Mon texte" },
  {
    id: "appel",
    role: "assistant",
    toolCalls: [
      {
        type: "function",
        id: "grist",
        function: { name: GRIST_UPDATE_TOOL, arguments: prive },
      },
      {
        type: "function",
        id: "autre",
        function: { name: "autre", arguments: "argument ordinaire" },
      },
    ],
  },
  { id: "resultat", role: "tool", toolCallId: "grist", content: prive },
  {
    id: "second",
    role: "tool",
    toolCallId: "autre",
    content: "résultat ordinaire",
  },
];

test("Grist : arguments et retours réservés à la carte, autres appels inchangés", () => {
  const copie = structuredClone(initial);
  const lecture = historiqueGrist().messages(initial);
  expect(JSON.stringify(lecture)).not.toContain(prive);
  expect(JSON.stringify(lecture)).toContain("argument ordinaire");
  expect(lecture[0]).toEqual(initial[0]);
  expect(lecture[3]).toEqual(initial[3]);
  expect(initial).toEqual(copie);
  expect(conserverPreuvesGrist(initial, lecture)).toEqual(initial);
  expect(JSON.stringify(lecture)).not.toContain(prive);
});

test("Grist : les instantanés, l'état et l'entrée du tour ne contournent pas la projection", () => {
  for (const evenement of [
    {
      type: "RUN_STARTED",
      input: { messages: initial, state: { messages: initial } },
    },
    { type: "MESSAGES_SNAPSHOT", messages: initial },
    { type: "STATE_SNAPSHOT", snapshot: { messages: initial } },
  ]) {
    const brut = { ...evenement, rawEvent: { arguments: prive } };
    const rendu = JSON.stringify(
      historiqueGrist().evenement(brut as BaseEvent),
    );
    expect(rendu).not.toContain(prive);
    expect(rendu).toContain("Mon texte");
    expect(rendu).toContain("résultat ordinaire");
    expect(JSON.stringify(brut)).toContain(prive);
  }
});

test("Grist : flux entrelacés, fragments compacts et identifiants réutilisés dans un autre fil", () => {
  const flux = historiqueGrist();
  const fil = (valeur: object) => flux.evenement(valeur as BaseEvent);
  const debut = {
    type: "TOOL_CALL_START",
    toolCallName: GRIST_UPDATE_TOOL,
    toolCallId: "a",
    rawEvent: prive,
  };
  expect(JSON.stringify(fil(debut))).not.toContain(prive);
  const part = {
    type: "TOOL_CALL_ARGS",
    toolCallId: "a",
    delta: prive,
    metadata: { contenu: prive },
  };
  const avant = fil(part);
  const autre = {
    type: "TOOL_CALL_ARGS",
    toolCallId: "b",
    delta: "non concerné",
  };
  expect(fil(autre)).toEqual(autre as BaseEvent);
  const apres = fil(part);
  expect(JSON.stringify([avant, apres])).not.toContain(prive);
  expect(avant).toMatchObject({ delta: "{}" });
  expect(apres).toMatchObject({ delta: " " });
  const retour = {
    type: "TOOL_CALL_RESULT",
    toolCallId: "a",
    messageId: "resultat",
    content: prive,
    rawEvent: prive,
  };
  expect(JSON.stringify(fil(retour))).not.toContain(prive);
  expect(historiqueGrist().evenement(retour as BaseEvent)).toEqual(
    retour as BaseEvent,
  );
  expect(
    JSON.stringify(fil({ ...debut, type: "TOOL_CALL_CHUNK", delta: prive })),
  ).not.toContain(prive);
  expect(
    JSON.stringify(fil({ type: "TOOL_CALL_CHUNK", delta: prive })),
  ).not.toContain(prive);
});

test("Grist : protéger aussi les appels au format de lecture dans un ancien état", () => {
  const etat = {
    messages: [
      null,
      { role: "assistant", toolCalls: "endommagé" },
      {
        id: "ancien",
        role: "assistant",
        toolCalls: [{ id: "grist", name: GRIST_UPDATE_TOOL, args: prive }],
      },
      initial[2],
    ],
  };
  const lecture = historiqueGrist().instantane(etat);
  expect(JSON.stringify(lecture)).not.toContain(prive);
  expect(JSON.stringify(lecture)).toContain(GRIST_UPDATE_TOOL);
  expect(JSON.stringify(etat)).toContain(prive);
});
