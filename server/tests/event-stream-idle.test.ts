// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { keepEventStreamOpen } from "../src/http-server";

/*
 * Un run de conversation se tait pendant que le modèle réfléchit ; Bun coupait la connexion après
 * 10 s de silence. Seules les requêtes qui demandent un flux d'événements perdent ce délai.
 */

test("une requête de flux d'événements n'a plus de délai d'inactivité", () => {
  const calls: number[] = [];
  const server = {
    timeout: (_: Request, seconds: number) => {
      calls.push(seconds);
    },
  };
  keepEventStreamOpen(
    new Request("http://x/api/copilotkit/agent/a/run", {
      headers: { accept: "text/event-stream" },
    }),
    server,
  );
  expect(calls).toEqual([0]);
});

test("les autres requêtes gardent le délai de Bun", () => {
  const calls: number[] = [];
  const server = {
    timeout: (_: Request, seconds: number) => {
      calls.push(seconds);
    },
  };
  keepEventStreamOpen(
    new Request("http://x/api/agents", {
      headers: { accept: "application/json" },
    }),
    server,
  );
  keepEventStreamOpen(new Request("http://x/"), server);
  expect(calls).toEqual([]);
});
