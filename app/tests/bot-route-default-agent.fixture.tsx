import "./english-locale.fixture-setup";
import { mock } from "bun:test";
import * as copilotKit from "@copilotkit/react-core/v2";
import { useState } from "react";

/*
 * The real `useAgent`, kept before the module is mocked below. A module mock is not this file's to
 * keep: bun cannot take one back off, so it stands for the whole module in every test file walked
 * into the same process after this one (CI runs them all in one), and a fake agent there — one with
 * no `use()` — broke every chat test that followed (`agent.use is not a function`). So the fake is
 * handed out only while this file's tests run (`provideBotChatAgent`), and every other caller, in
 * every other file, gets the real hook.
 */
const realUseAgent = copilotKit.useAgent;
let botChatAgentProvided = false;

/** Hands out {@link botChatAgent} from `useAgent`, for this file's tests only: `false` puts the real hook back. */
export function provideBotChatAgent(provided: boolean) {
  botChatAgentProvided = provided;
}

type Subscriber = {
  onRunInitialized?: (params: {
    input: Record<string, unknown>;
    messages: { role: string }[];
  }) => unknown;
};

/** The Bot's shared agent, as `useAgent` hands it to the screen. The approval observer subscribes to it. */
export const botChatAgent = {
  threadId: "thread-bot",
  messages: [] as { role: string }[],
  state: {},
  subscribers: [] as Subscriber[],
  subscribe(subscriber: Subscriber) {
    this.subscribers.push(subscriber);
    return {
      unsubscribe: () => {
        this.subscribers = this.subscribers.filter(
          (other) => other !== subscriber,
        );
      },
    };
  },
};

mock.module("@copilotkit/react-core/v2", () => ({
  useAgent: (...args: Parameters<typeof realUseAgent>) =>
    botChatAgentProvided ? { agent: botChatAgent } : realUseAgent(...args),
  CopilotChat: ({
    agentId,
    threadId,
  }: {
    agentId: string;
    threadId?: string;
  }) => (
    <div
      data-agent-id={agentId}
      data-thread-id={threadId}
      data-testid="copilot-chat"
    >
      <textarea aria-label="Chat draft" />
    </div>
  ),
}));

/*
 * `@/lib/copilot/active-bot` IS NOT MOCKED, though the route calls `useActiveBot`. Drawn without an
 * `ActiveBotProvider`, as these tests draw it, the real hook finds no holder and does nothing — which
 * is all the mock that used to be here did. And a module mock is not this file's to keep: bun cannot
 * take one back off, so a replacement exporting only `useActiveBot` stood in for the whole module in
 * every file walked into the same process, and `useDeclaredBotId` — the app-access card's fallback
 * for a refusal that names no Bot — stopped existing there.
 */

mock.module("@/lib/copilot/bot-thread", () => ({
  useBotThread: (agentId: string) => {
    const [revision, setRevision] = useState(0);
    return {
      history: "ready",
      startNew: () => setRevision((value) => value + 1),
      threadId: `thread-${agentId}-${revision}`,
    };
  },
}));

mock.module("@/lib/copilot/stopped-turn", () => ({
  useStoppedTurn: () => null,
}));

// Reads the same shared agent `useStoppedTurn` does, which needs the CopilotKit provider this page is drawn without.
mock.module("@/lib/copilot/bot-activity", () => ({
  useBotActivity: () => {},
}));
