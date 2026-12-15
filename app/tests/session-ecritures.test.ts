// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, expect, test } from "bun:test";
import {
  MutationObserver,
  onlineManager,
  QueryClient,
} from "@tanstack/react-query";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import {
  approvalsKey,
  decideApprovalMutationOptions,
  dismissPersonQuestionMutationOptions,
} from "@/lib/approvals";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { authKeys, currentUserQueryOptions } from "@/lib/auth/queries";
import { watchSession } from "@/lib/auth/session-watch";
import {
  createChannelMutationOptions,
  deleteChannelMutationOptions,
  discardFailedStartMutationOptions,
  queueMessageMutationOptions,
  removeQueuedMessageMutationOptions,
} from "@/lib/channels/mutations";
import { channelKeys } from "@/lib/channels/queries";
import {
  createGroupMutationOptions,
  removeGroupMemberMutationOptions,
} from "@/lib/groups";
import { decideSharedUseMutationOptions } from "@/lib/plugins/shared-use";

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
  onlineManager.setOnline(true);
});

test("une écriture en pause garde sa session après le changement de compte, même à adresse inchangée", async () => {
  const client = new QueryClient();
  const calls: string[] = [];
  const left: string[] = [];
  globalThis.fetch = Object.assign(
    async (path: RequestInfo | URL) => {
      calls.push(String(path));
      return Response.json({});
    },
    { preconnect: original.preconnect },
  );
  const stop = watchSession(client, () => left.push("sign"));
  try {
    client.setQueryData(authKeys.currentUser(), { id: "alice" });
    onlineManager.setOnline(false);
    const decision = new MutationObserver(
      client,
      decideApprovalMutationOptions(client),
    );
    const signOut = new MutationObserver(
      client,
      signOutMutationOptions(client),
    );
    const previous = Promise.allSettled([
      signOut.mutate(),
      new MutationObserver(
        client,
        removeQueuedMessageMutationOptions(client),
      ).mutate({ channelId: "same", id: "m" }),
      decision.mutate({ id: "same", choice: "allow_once" }),
      new MutationObserver(
        client,
        dismissPersonQuestionMutationOptions(client),
      ).mutate({ id: "q" }),
      new MutationObserver(
        client,
        decideSharedUseMutationOptions(client),
      ).mutate({ id: "d", decision: "approve" }),
      new MutationObserver(client, deleteChannelMutationOptions(client)).mutate(
        "same",
      ),
      new MutationObserver(
        client,
        discardFailedStartMutationOptions(client),
      ).mutate({ channelId: "same" }),
      new MutationObserver(client, createChannelMutationOptions(client)).mutate(
        ["bot"],
      ),
      new MutationObserver(client, createGroupMutationOptions(client)).mutate({
        agentIds: ["a", "b"],
      }),
      new MutationObserver(
        client,
        removeGroupMemberMutationOptions(client, "same"),
      ).mutate("member"),
      new MutationObserver(client, queueMessageMutationOptions(client)).mutate({
        channelId: "same",
        threadId: "same",
        text: "privé",
        commandIds: [],
        attachmentIds: [],
      }),
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      client
        .getMutationCache()
        .getAll()
        .every((m) => m.state.isPaused),
    ).toBe(true);
    client.setQueryData(authKeys.currentUser(), { id: "alice", name: "A" });
    expect(left).toEqual([]);
    client.setQueryData(authKeys.currentUser(), { id: "bob" });
    expect(left).toEqual(["sign"]);
    // TanStack met à jour les options sur la mutation en cours tant que sa clé reste identique.
    decision.setOptions(decideApprovalMutationOptions(client));
    signOut.setOptions(signOutMutationOptions(client));
    client.setQueryData(approvalsKey, { requests: [{ id: "same" }] });
    client.setQueryData(channelKeys.list(), { pages: [] });
    client.setQueryData(channelKeys.queue("same"), { messages: [] });
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    expect(
      (await previous).every((result) => result.status === "rejected"),
    ).toBe(true);
    expect(calls).toEqual([]);
    expect(client.getQueryState(approvalsKey)?.isInvalidated).toBe(false);
    expect(client.getQueryState(channelKeys.list())?.isInvalidated).toBe(false);
    expect(client.getQueryState(channelKeys.queue("same"))?.isInvalidated).toBe(
      false,
    );
    expect(
      client.getQueryData<{ id: string }>(authKeys.currentUser())?.id,
    ).toBe("bob");
    await decision.mutate({ id: "same", choice: "deny" });
    expect(calls).toEqual(["/api/approvals/same/decision"]);
    expect(client.getQueryState(approvalsKey)?.isInvalidated).toBe(true);
  } finally {
    stop();
    client.clear();
  }
});

test("une décision déjà transmise ne modifie ni la carte ni le cache à son retour tardif", async () => {
  const client = new QueryClient();
  const sent = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const displayed: string[] = [];
  globalThis.fetch = Object.assign(
    async () => {
      sent.resolve();
      return response.promise;
    },
    { preconnect: original.preconnect },
  );
  const decision = new MutationObserver(
    client,
    decideApprovalMutationOptions(client, (id) => displayed.push(id)),
  );
  const result = decision.mutate({ id: "same", choice: "allow_always" });
  await sent.promise;
  forgetOfflineOutbox();
  client.setQueryData(approvalsKey, { requests: [{ id: "same" }] });
  response.resolve(Response.json({ ok: true }));
  await expect(result).rejects.toThrow();
  expect(displayed).toEqual([]);
  expect(client.getQueryState(approvalsKey)?.isInvalidated).toBe(false);
  client.clear();
});

test("la relecture anonyme ne fait partir qu'une page déjà connectée, une seule fois", () => {
  const client = new QueryClient();
  const departures: string[] = [];
  const stop = watchSession(client, () => departures.push("sign"));
  try {
    const key = authKeys.currentUser();
    client.setQueryData(key, null);
    expect(departures).toEqual([]);
    client.setQueryData(key, { id: "alice" });
    client.removeQueries({ queryKey: key });
    expect(departures).toEqual([]);
    client.setQueryData(key, null);
    client.setQueryData(key, null);
    client.setQueryData(key, { id: "bob" });
    expect(departures).toEqual(["sign"]);
  } finally {
    stop();
    client.clear();
  }
});

test("une déconnexion locale garde son départ ProConnect même si /api/me répond sans compte", async () => {
  const client = new QueryClient();
  const departures: string[] = [];
  const key = authKeys.currentUser();
  client.setQueryData(key, { id: "alice" });
  const stop = watchSession(client, () => departures.push("sign"));
  globalThis.fetch = Object.assign(
    async () => Response.json({ url: "https://sso.test/fin" }),
    { preconnect: original.preconnect },
  );
  try {
    await new MutationObserver(
      client,
      signOutMutationOptions(
        client,
        (url) => {
          departures.push(url);
          client.setQueryData(key, null);
        },
        0,
      ),
    ).mutate();
    expect(departures).toEqual(["https://sso.test/fin"]);
  } finally {
    stop();
    client.clear();
  }
});

test("la déconnexion déjà envoyée ne fait pas partir le nouveau compte à son retour", async () => {
  const client = new QueryClient();
  const departures: string[] = [];
  const key = authKeys.currentUser();
  client.setQueryData(key, { id: "alice" });
  const stop = watchSession(client, () => departures.push("sign"));
  const sent = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  globalThis.fetch = Object.assign(
    async () => {
      sent.resolve();
      return response.promise;
    },
    { preconnect: original.preconnect },
  );
  try {
    const ending = new MutationObserver(
      client,
      signOutMutationOptions(client, (url) => departures.push(url), 0),
    ).mutate();
    await sent.promise;
    client.setQueryData(key, { id: "bob" });
    expect(departures).toEqual(["sign"]);
    response.resolve(Response.json({ url: "https://sso.test/fin" }));
    await expect(ending).rejects.toThrow();
    expect(departures).toEqual(["sign"]);
    expect(client.getQueryData<{ id: string }>(key)?.id).toBe("bob");
  } finally {
    stop();
    client.clear();
  }
});

test("après une reconnexion sans rechargement, une révocation bloque les écritures du nouveau compte", async () => {
  const client = new QueryClient();
  const departures: string[] = [];
  const writes: string[] = [];
  const key = authKeys.currentUser();
  client.setQueryData(key, { id: "alice" });
  const stop = watchSession(client, () => departures.push("sign"));
  let status = 503;
  globalThis.fetch = Object.assign(
    async (path: RequestInfo | URL) => {
      if (path === "/api/auth/sign-out") return Response.json({});
      if (path === "/api/me") return new Response(null, { status });
      writes.push(String(path));
      return Response.json({});
    },
    { preconnect: original.preconnect },
  );
  try {
    await new MutationObserver(client, signOutMutationOptions(client)).mutate();
    client.setQueryData(key, null);
    client.setQueryData(key, { id: "bob" });
    const read = () =>
      client.fetchQuery({ ...currentUserQueryOptions(), staleTime: 0 });
    await expect(read()).rejects.toThrow();
    expect(departures).toEqual([]);
    const decision = new MutationObserver(
      client,
      decideApprovalMutationOptions(client),
    );
    await decision.mutate({ id: "active", choice: "deny" });
    status = 401;
    await read();
    await expect(
      decision.mutate({ id: "revoked", choice: "deny" }),
    ).rejects.toThrow();
    expect(departures).toEqual(["sign"]);
    expect(writes).toEqual(["/api/approvals/active/decision"]);
  } finally {
    stop();
    client.clear();
  }
});

for (const source of ["un 401", "un signal"]) {
  test.each([200, 503])(
    `${source} pendant le POST ferme la file et attend la réponse de déconnexion (%i) avant de partir`,
    async (status) => {
      const client = new QueryClient();
      const departures: string[] = [];
      const key = authKeys.currentUser();
      client.setQueryData(key, { id: "alice" });
      const stop = watchSession(client, () => departures.push("sign"));
      const peer = new BroadcastChannel("escouade-session");
      const witness = new BroadcastChannel("escouade-session");
      const delivered = Promise.withResolvers<void>();
      witness.onmessage = () => delivered.resolve();
      const signal = Promise.withResolvers<string>();
      peer.onmessage = ({ data }) => signal.resolve(data);
      const sent = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      globalThis.fetch = Object.assign(
        async (path: RequestInfo | URL) => {
          if (path === "/api/me") return new Response(null, { status: 401 });
          if (path !== "/api/auth/sign-out") return Response.json({});
          sent.resolve();
          return response.promise;
        },
        { preconnect: original.preconnect },
      );
      try {
        const decision = new MutationObserver(
          client,
          decideApprovalMutationOptions(client),
        );
        const ending = new MutationObserver(
          client,
          signOutMutationOptions(client, (url) => departures.push(url), 0),
        ).mutate();
        await sent.promise;
        if (source === "un signal") {
          peer.postMessage("signed-out");
          await delivered.promise;
        }
        await client.fetchQuery({ ...currentUserQueryOptions(), staleTime: 0 });
        await expect(
          decision.mutate({ id: "revoked", choice: "deny" }),
        ).rejects.toThrow();
        expect(departures).toEqual([]);
        response.resolve(
          Response.json({ url: "https://sso.test/fin" }, { status }),
        );
        if (status === 200) {
          await ending;
          if (source === "un 401")
            expect(await signal.promise).toBe("signed-out");
          expect(departures).toEqual(["https://sso.test/fin"]);
        } else {
          await expect(ending).rejects.toThrow();
          expect(departures).toEqual(["sign"]);
        }
      } finally {
        witness.close();
        peer.close();
        stop();
        client.clear();
      }
    },
  );
}

test.each(["corps", "délai"])(
  "une reconnexion pendant la déconnexion empêche son nettoyage tardif (%s)",
  async (phase) => {
    const client = new QueryClient();
    const departures: string[] = [];
    const key = authKeys.currentUser();
    client.setQueryData(key, { id: "alice" });
    const stop = watchSession(client, () => departures.push("sign"));
    const reading = Promise.withResolvers<void>();
    const body = Promise.withResolvers<{ url: string }>();
    const response = new Response();
    response.json = () => {
      reading.resolve();
      return body.promise;
    };
    globalThis.fetch = Object.assign(
      async (path: RequestInfo | URL) =>
        path === "/api/me" ? Response.json({ user: { id: "bob" } }) : response,
      { preconnect: original.preconnect },
    );
    try {
      const left = Promise.withResolvers<void>();
      const ending = new MutationObserver(
        client,
        signOutMutationOptions(
          client,
          (url) => {
            departures.push(url);
            left.resolve();
          },
          0,
        ),
      ).mutate();
      await reading.promise;
      const provider = { url: "https://sso.test/fin" };
      if (phase === "délai") {
        body.resolve(provider);
        await left.promise;
      }
      await client.fetchQuery({ ...currentUserQueryOptions(), staleTime: 0 });
      if (phase === "corps") body.resolve(provider);
      await expect(ending).rejects.toThrow();
      expect(departures).toEqual(
        phase === "corps" ? ["sign"] : [provider.url, "sign"],
      );
      expect(client.getQueryData<{ id: string }>(key)?.id).toBe("bob");
    } finally {
      stop();
      client.clear();
    }
  },
);

test("deux menus partagent le POST et le départ du fournisseur", async () => {
  const client = new QueryClient();
  const departures: string[] = [];
  const sent = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  let posts = 0;
  globalThis.fetch = Object.assign(
    async () => {
      sent.resolve();
      return ++posts === 1 ? response.promise : Response.json({});
    },
    { preconnect: original.preconnect },
  );
  try {
    const sign = () =>
      new MutationObserver(
        client,
        signOutMutationOptions(client, (url) => departures.push(url), 0),
      ).mutate();
    const first = sign();
    await sent.promise;
    const second = sign();
    await new Promise((resolve) => setImmediate(resolve));
    response.resolve(Response.json({ url: "https://sso.test/fin" }));
    const outcomes = await Promise.allSettled([first, second]);
    expect(posts).toBe(1);
    expect(outcomes.map((o) => o.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(departures).toEqual(["https://sso.test/fin"]);
  } finally {
    client.clear();
  }
});

test("une tentative tardive ne remplace ni la déconnexion suivante ni le troisième compte", async () => {
  const client = new QueryClient();
  const departures: string[] = [];
  const key = authKeys.currentUser();
  client.setQueryData(key, { id: "alice" });
  const stop = watchSession(client, () => departures.push("sign"));
  const sent = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ] as const;
  const response = [
    Promise.withResolvers<Response>(),
    Promise.withResolvers<Response>(),
  ] as const;
  let posts = 0;
  globalThis.fetch = Object.assign(
    async () => {
      const i = posts++ === 0 ? 0 : 1;
      sent[i].resolve();
      return response[i].promise;
    },
    { preconnect: original.preconnect },
  );
  try {
    const sign = () =>
      new MutationObserver(
        client,
        signOutMutationOptions(client, (url) => departures.push(url), 0),
      ).mutate();
    const first = sign();
    await sent[0].promise;
    client.setQueryData(key, { id: "bob" });
    const second = sign();
    await sent[1].promise;
    response[0].resolve(Response.json({ url: "https://sso.test/alice" }));
    await expect(first).rejects.toThrow();
    client.setQueryData(key, null);
    expect(departures).toEqual(["sign"]);
    client.setQueryData(key, { id: "carol" });
    response[1].resolve(Response.json({ url: "https://sso.test/bob" }));
    await expect(second).rejects.toThrow();
    expect(departures).toEqual(["sign", "sign"]);
    expect(client.getQueryData<{ id: string }>(key)?.id).toBe("carol");
  } finally {
    stop();
    client.clear();
  }
});
