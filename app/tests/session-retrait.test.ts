// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { authKeys } from "@/lib/auth/queries";
import { watchSession } from "@/lib/auth/session-watch";
import { client, tryClient } from "@/lib/client";

const original = globalThis.fetch;
const key = authKeys.currentUser();
const denied = () =>
  Response.json({ code: "auth.sign_in_required" }, { status: 401 });
const settled = () => new Promise<void>((done) => setImmediate(done));
const cache = new QueryClient();
let stop: () => void;

function open(read: (path: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  let departures = 0;
  globalThis.fetch = Object.assign(
    async (path: RequestInfo | URL) => {
      calls.push(String(path));
      return read(String(path));
    },
    { preconnect: original.preconnect },
  );
  cache.setQueryData(key, { id: "alice" });
  stop = watchSession(cache, () => departures++);
  return { calls, departures: () => departures };
}

afterEach(() => {
  stop();
  globalThis.fetch = original;
  cache.clear();
});

test("deux refus simultanés relisent une fois le compte encore en cache avant de retirer la vue", async () => {
  const reply = Promise.withResolvers<Response>();
  const { calls, departures } = open((path) =>
    path === "/api/me" ? reply.promise : denied(),
  );
  const initial = outboxSession();
  const group = client("/api/groups/commun");
  const inbox = tryClient("/api/approvals");
  await expect(group).rejects.toMatchObject({ status: 401 });
  expect(await (await inbox).json()).toEqual({ code: "auth.sign_in_required" });
  await settled();
  expect(departures()).toBe(0);
  expect(outboxSession()).toBe(initial);
  expect(calls).toEqual(["/api/groups/commun", "/api/approvals", "/api/me"]);
  reply.resolve(denied());
  await settled();
  expect(departures()).toBe(1);
  expect(cache.getQueryData(key)).toBeNull();
  expect(outboxSession()).not.toBe(initial);
  expect(calls).toHaveLength(3);
});

test("un refus tiers, une panne ou une session toujours valide préservent les saisies", async () => {
  let attempts = 0;
  const { calls, departures } = open((path) => {
    if (path === "/api/tiers")
      return Response.json({ code: "grant" }, { status: 401 });
    if (path === "/api/admin")
      return Response.json({ code: "auth.admin_only" }, { status: 403 });
    if (path !== "/api/me") return denied();
    attempts++;
    if (attempts === 1) return new Response(null, { status: 503 });
    if (attempts === 2) throw new TypeError("Hors ligne");
    return Response.json({ user: { id: "alice" } });
  });
  const initial = outboxSession();
  await tryClient("/api/tiers");
  await tryClient("/api/admin");
  await tryClient("https://tiers.test/api/groups/commun");
  await settled();
  expect(calls).toHaveLength(3);
  for (let count = 1; count <= 3; count++) {
    await tryClient("/api/groups/commun");
    await settled();
    expect(calls.filter((path) => path === "/api/me")).toHaveLength(count);
    expect(departures()).toBe(0);
    expect(outboxSession()).toBe(initial);
    expect(cache.getQueryData<{ id: string }>(key)).toEqual({ id: "alice" });
  }
});

test.each(["refus", "confirmation"])(
  "un retour tardif (%s) du premier compte laisse le suivant ouvert",
  async (phase) => {
    const reply = Promise.withResolvers<Response>();
    const { calls, departures } = open((path) =>
      (path === "/api/me") === (phase === "confirmation")
        ? reply.promise
        : denied(),
    );
    const request = tryClient("/api/groups/commun");
    await settled();
    cache.setQueryData(key, { id: "bob" });
    expect(departures()).toBe(1);
    reply.resolve(denied());
    await request;
    await settled();
    expect(calls).toHaveLength(phase === "confirmation" ? 2 : 1);
    expect(departures()).toBe(1);
    expect(cache.getQueryData<{ id: string }>(key)).toEqual({ id: "bob" });
  },
);

test("un autre compte confirmé retire la vue précédente sans lui transmettre de profil", async () => {
  const { departures } = open((path) =>
    path === "/api/me" ? Response.json({ user: { id: "bob" } }) : denied(),
  );
  cache.removeQueries({ queryKey: key });
  await tryClient("/api/groups/commun");
  await settled();
  expect(departures()).toBe(1);
  expect(cache.getQueryData(key)).toBeNull();
});

test("le retrait du rôle exige le refus explicite de la session sur /api/me", async () => {
  const { calls, departures } = open(() =>
    Response.json({ code: "auth.no_access" }, { status: 403 }),
  );
  await tryClient("/api/groups/commun");
  await settled();
  expect(calls).toEqual(["/api/groups/commun", "/api/me"]);
  expect(departures()).toBe(1);
  expect(cache.getQueryData(key)).toBeNull();
});
