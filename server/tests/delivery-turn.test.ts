import { expect, test } from "bun:test";
import { AbstractAgent, type Message, type RunAgentInput } from "@ag-ui/client";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import { createTurnRunner, type TurnRunner } from "@openbot/toolkit/run-turn";
import { EMPTY } from "rxjs";
import type { AgentActor } from "../src/agents/profile-types";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { deliveryTurn } from "../src/delivery/turn";

class Agent extends AbstractAgent {
  run() {
    return EMPTY;
  }
}
test("verified inbound person message keeps canonical run ID and persists exact text without routine frame", async () => {
  const agent = new Agent({ agentId: "bot" });
  const locks: string[] = [];
  const persisted: Message[][] = [];
  const initiators: unknown[] = [];
  const intelligence = {
    getOrCreateThread: async () => ({}),
    getThreadMessages: async () => ({
      messages: [{ id: "old", role: "user", content: "Earlier" }],
    }),
    ɵacquireThreadLock: async (input: { runId: string; threadId: string }) => {
      locks.push(input.runId);
      return { ...input, joinToken: "token" };
    },
    ɵrenewThreadLock: async () => ({ ttlSeconds: 20 }),
    ɵcleanupThreadLock: async (input: { runId: string }) => {
      locks.push(input.runId);
    },
  };
  const runner = {
    run: (input: {
      input: RunAgentInput;
      persistedInputMessages?: Message[];
    }) => ({
      subscribe(observer: { complete(): void }) {
        locks.push(input.input.runId);
        persisted.push(input.persistedInputMessages ?? []);
        agent.setMessages([
          ...agent.messages,
          { id: "reply", role: "assistant", content: "Hello" },
        ]);
        observer.complete();
        return {};
      },
    }),
    stop: async () => true,
  };
  const turn = createTurnRunner({
    admission: serverTurnAdmission,
    intelligence,
    runner,
    buildAgentFor: async (input) => {
      initiators.push(input.initiator);
      return agent;
    },
  });
  const userMessage: Message = {
    id: "delivery:inbox-id",
    role: "user",
    content: "My actual Slack message",
  };
  expect(
    await turn({
      ownerUserId: "owner",
      routineId: "delivery:inbox-id",
      runId: "inbox-id",
      agentId: "bot",
      threadId: "canonical-thread",
      instruction: userMessage.content,
      userMessage,
      initiator: { kind: "person" },
    }),
  ).toEqual({ replyText: "Hello" });
  expect(locks).toEqual(["inbox-id", "inbox-id", "inbox-id"]);
  expect(persisted).toEqual([[userMessage]]);
  expect(initiators).toEqual([{ kind: "person" }]);
  expect(agent.threadId).toBe("canonical-thread");
});

/*
 * Escouade (#430) : le tour d'un message reçu, sorti de `index.ts`. Un tour refusé par le verrou n'a
 * pas tourné : il retire son inscription sans dire « a fini », et le point « au travail » du tour qui
 * tient la conversation reste allumé (#512). Le routeur le fait attendre.
 */
function delivered(runner: TurnRunner, options: { authorised?: boolean } = {}) {
  const seen: unknown[] = [];
  const turn = deliveryTurn({
    authoriseScope: async () => options.authorised ?? true,
    actorFor: async (id): Promise<AgentActor> => ({ id, role: "user" }),
    channels: {
      recordActivity: async (_actor, channelId, activity, source) => {
        seen.push({
          activity: [channelId, activity.text, activity.agentId, source?.id],
        });
      },
      signalBusy: async (threadId, busy, turn) => {
        seen.push({ busy: [threadId, busy, turn] });
      },
    },
    forgetTurn: async (threadId, turn) => {
      seen.push({ forgot: [threadId, turn] });
    },
    runner,
  });
  const run = () =>
    turn({
      ownerUserId: "owner",
      channelId: "channel",
      agentId: "bot",
      threadId: "thread",
      runId: "inbox-1",
      text: "Plutôt le fichier de mars",
      signal: new AbortController().signal,
      source: "slack",
    });
  return { run, seen };
}

test("#430 : le tour d'un message reçu pose l'état « travaille », le vide, et écrit la réponse", async () => {
  const asked: unknown[] = [];
  const { run, seen } = delivered(async (input) => {
    asked.push(input);
    return { replyText: "Voici le fichier de mars." };
  });
  expect(await run()).toEqual({ replyText: "Voici le fichier de mars." });
  expect(asked).toEqual([
    expect.objectContaining({
      routineId: "delivery:inbox-1",
      runId: "inbox-1",
      instruction: "Plutôt le fichier de mars",
      userMessage: {
        id: "delivery:inbox-1",
        role: "user",
        content: "Plutôt le fichier de mars",
      },
      initiator: { kind: "person" },
      telemetry: expect.objectContaining({ surface: "external_channel" }),
    }),
  ]);
  expect(seen).toEqual([
    {
      activity: [
        "channel",
        "Plutôt le fichier de mars",
        null,
        "delivery-input:inbox-1",
      ],
    },
    { busy: ["thread", true, "livraison:inbox-1"] },
    {
      activity: [
        "channel",
        "Voici le fichier de mars.",
        "bot",
        "delivery-reply:inbox-1",
      ],
    },
    { busy: ["thread", false, "livraison:inbox-1"] },
  ]);
});

test("#430 : refusé par le verrou, il retire son tour sans éteindre celui qui tient la conversation", async () => {
  const { run, seen } = delivered(async () => {
    throw new ThreadBusyError("thread");
  });
  await expect(run()).rejects.toBeInstanceOf(ThreadBusyError);
  expect(seen.at(-1)).toEqual({ forgot: ["thread", "livraison:inbox-1"] });
  expect(seen).not.toContainEqual({
    busy: ["thread", false, "livraison:inbox-1"],
  });
});

test("#430 : un tour qui échoue autrement dit « a fini », comme avant", async () => {
  const { run, seen } = delivered(async () => {
    throw new Error("model down");
  });
  await expect(run()).rejects.toThrow("model down");
  expect(seen.at(-1)).toEqual({
    busy: ["thread", false, "livraison:inbox-1"],
  });
});

test("#430 : une conversation que la personne ne peut plus joindre ne lance rien", async () => {
  const asked: unknown[] = [];
  const { run, seen } = delivered(
    async (input) => {
      asked.push(input);
      return { replyText: "" };
    },
    { authorised: false },
  );
  await expect(run()).rejects.toThrow("no longer has access");
  expect(asked).toHaveLength(0);
  expect(seen).toHaveLength(0);
});
