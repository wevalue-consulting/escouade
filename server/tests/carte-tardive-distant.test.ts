// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, spyOn, test } from "bun:test";
import { HttpAgent, type Message, type RunAgentInput } from "@ag-ui/client";
import { frameFiring } from "@openbot/shared/routine-firing";
import { PASSAGE_PROP } from "@openbot/toolkit/etape-reprise";
import { EMPTY } from "rxjs";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { standingRoleMessage } from "../src/copilot";

/**
 * Escouade (#1848) : une carte répondue après un autre message, pour un collègue IA distant. Il reçoit
 * la même conversation qu'un collègue IA intégré (`deux-cartes.integration.test.ts`) : l'étape que la
 * personne vient de répondre en dernier, et la liste du passage de routine que la reprise continue.
 */
const custom = {
  id: "custom",
  name: "Custom",
  roleDescription: "Aider.",
  title: "Agent externe",
};

async function recu(
  messages: Message[],
  tour: Pick<RunAgentInput, "resume"> & { forwardedProps?: unknown } = {},
) {
  const remote = spyOn(HttpAgent.prototype, "run").mockImplementation(
    () => EMPTY,
  );
  try {
    const agent = await createActorAgentResolver({
      loadAgents: async () => [
        {
          ...custom,
          type: "remote_ag_ui" as const,
          endpoint: "https://custom.test/ag-ui",
          standingMessage: standingRoleMessage(custom),
        },
      ],
      model: { provider: "openai", defaultModel: "unused" },
      resolveModelApiKey: async () => "synthetic-key",
      signRunForActor: () => () => "assertion-signee",
    }).resolveAgentForActor({ id: "personne", role: "user" }, "custom");
    agent.messages = messages;
    await agent.runAgent(tour);
    const [role, ...suite] =
      (remote.mock.calls[0]?.[0] as RunAgentInput | undefined)?.messages ?? [];
    return { role: String(role?.content), suite: suite.map(({ id }) => id) };
  } finally {
    remote.mockRestore();
  }
}

const passage = (id: string, liste: string): Message => ({
  id,
  role: "user",
  content: frameFiring(liste),
});
const conversation: Message[] = [
  passage("premier", "1. Écris à Bob.\n2. Relis l'agenda."),
  {
    id: "etape",
    role: "assistant",
    toolCalls: [
      {
        id: "envoi",
        type: "function",
        function: { name: "envoyer", arguments: "{}" },
      },
    ],
  },
  { id: "resultat", role: "tool", toolCallId: "envoi", content: "Envoyé." },
  passage("second", "1. Résume la presse.\n2. Classe les courriels."),
  { id: "reponse", role: "assistant", content: "Fait." },
];

test("la réponse à la carte est lue en dernier, avec la liste du passage qu'elle continue", async () => {
  const forwardedProps = { [PASSAGE_PROP]: "premier" };
  const { role, suite } = await recu(conversation, {
    forwardedProps,
    resume: [{ interruptId: "envoi", status: "resolved", payload: "Envoyé." }],
  });
  expect(suite).toEqual(["premier", "second", "reponse", "etape", "resultat"]);
  expect(role).toContain("Relis l'agenda");
  expect(role).not.toContain("Classe les courriels");
  // Au pas suivant, le tour n'a plus de réponse à apporter : la liste reste la sienne.
  const suivant = await recu(conversation, { forwardedProps });
  expect(suivant.role).toBe(role);
});

test("un tour ordinaire garde son ordre et la liste de son propre passage", async () => {
  const { role, suite } = await recu(conversation.slice(0, 4));
  expect(suite).toEqual(["premier", "etape", "resultat", "second"]);
  expect(role).toContain("Classe les courriels");
  expect(role).not.toContain("Relis l'agenda");
});
