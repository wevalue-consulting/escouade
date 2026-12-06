// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

// Escouade (#139) : l'OpenBot des tests du Recorder, seul. La fausse passerelle d'Intelligence, qui
// le servait sur sa propre adresse, est retirée avec le transport : un enregistrement est gardé dans
// le navigateur (`src/offscreen/keeper.ts`), et les tests lisent ce qu'il garde (`kept-events.ts`).

/** An OpenBot on a loopback port: `route` answers what it knows, and anything else is a 404. */
export type FakeOpenBot = {
  /** OpenBot's address, as a connection names it. */
  httpUrl: string;
  stop(): Promise<void>;
};

export function startFakeOpenBot(
  route: (request: Request) => Response | Promise<Response> | null = () => null,
): FakeOpenBot {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const answer = await route(request);
      if (answer) return answer;
      return Response.json(
        { error: { code: "ROUTE_NOT_FOUND" } },
        { status: 404 },
      );
    },
  });
  return {
    httpUrl: `http://127.0.0.1:${server.port}`,
    async stop() {
      await server.stop(true);
    },
  };
}
