// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { readNewTopic } from "@/lib/channels/first-message";
import { channelKeys } from "@/lib/channels/queries";

/** Escouade (#2130) : la fiche du sujet se lit avant d'y aller, sans jamais retenir la personne. */

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});
const repond = (faire: () => Promise<Response>) => {
  globalThis.fetch = Object.assign(faire, { preconnect: original.preconnect });
};

test("la fiche du sujet est en main avant de changer de page", async () => {
  const channel = { id: "nouveau", name: "Assistant général" };
  repond(async () => Response.json({ channel }));
  const queryClient = new QueryClient();
  await readNewTopic(queryClient, "nouveau");
  expect(
    queryClient.getQueryData<unknown>(channelKeys.detail("nouveau")),
  ).toEqual(channel);
});

test("une fiche refusée ou qui ne répond pas ne retient pas le premier message", async () => {
  const queryClient = new QueryClient();
  repond(async () => Response.json({}, { status: 503 }));
  await readNewTopic(queryClient, "refusee");
  repond(() => new Promise(() => {}));
  await readNewTopic(queryClient, "muette");
  expect(queryClient.getQueryData(channelKeys.detail("muette"))).toBe(
    undefined,
  );
  await queryClient.cancelQueries();
});
