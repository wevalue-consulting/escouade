import { afterEach, expect, test } from "bun:test";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { updateAgentMutationOptions } from "../src/lib/agents/mutations";
import { agentKeys } from "../src/lib/agents/queries";
import { channelKeys } from "../src/lib/channels/queries";

/**
 * Renaming a Bot on its Setup page, and the conversations named after it.
 *
 * A conversation is called by its Bot's name, which the server reads from the Bot (see
 * `conversationName` in server/src/channels/routes.ts). The sidebar and the conversation header hold
 * that name in the conversation queries, so a rename that refetched only the Bots left both saying
 * the old name until the page was reloaded. Driven through a real `MutationObserver`, so React Query
 * decides which callbacks run.
 */

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("renaming a Bot refetches the conversations, so the sidebar and header show its new name", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      agent: { id: "picked-harness", name: "Personal Assistant F5" },
    })) as unknown as typeof fetch;
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });
  queryClient.setQueryData(channelKeys.detail("channel-1"), {
    id: "channel-1",
    name: "Personal Assistant",
  });

  await new MutationObserver(
    queryClient,
    updateAgentMutationOptions(queryClient),
  ).mutate({
    agentId: "picked-harness",
    input: {
      name: "Personal Assistant F5",
      title: "Everyday life.",
      roleDescription: "Help with everyday errands.",
      visibility: "private",
    },
  });

  expect(queryClient.getQueryState(channelKeys.list())?.isInvalidated).toBe(
    true,
  );
  expect(
    queryClient.getQueryState(channelKeys.detail("channel-1"))?.isInvalidated,
  ).toBe(true);
});

test("Escouade (#549) : un refus partiel (rendu privé, le reste refusé) relit le collègue IA, pour que l'écran montre qu'il est privé", async () => {
  globalThis.fetch = (async () =>
    Response.json(
      {
        error:
          "The Bot is now private. The rest of the change wasn't made because the audit trail couldn't record it. Try again in a moment, or tell an administrator if it happens again.",
        code: "audit.private_rest_refused",
        params: {},
      },
      { status: 503 },
    )) as unknown as typeof fetch;
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  queryClient.setQueryData(agentKeys.all, []);

  const failure = await new MutationObserver(
    queryClient,
    updateAgentMutationOptions(queryClient),
  )
    .mutate({
      agentId: "ouvert",
      input: {
        name: "Ouvert",
        title: "Autre titre",
        roleDescription: "Répond aux questions.",
        visibility: "private",
      },
    })
    .catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(Error);
  expect(queryClient.getQueryState(agentKeys.all)?.isInvalidated).toBe(true);
});
