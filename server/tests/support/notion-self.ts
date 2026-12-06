// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type MCPContent, MCPMock } from "@copilotkit/aimock/mcp";

/**
 * #74 : le serveur MCP de Notion tel que le retour d'un consentement le voit. Il n'offre que
 * `notion-get-self`, qui rend ce que le test a posé ({@link NotionSelf.answer}) et note chaque appel.
 *
 * Un vrai serveur MCP sur la boucle locale (`MCPMock`) : le vrai client MCP d'Escouade lui parle. Le
 * faux `fetch` d'un test y renvoie les requêtes faites à `https://mcp.notion.com/mcp`.
 */
export type NotionSelf = {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** L'adresse du serveur de test, une fois démarré. */
  readonly url: string;
  /** Ce que `notion-get-self` rend désormais. Une exception fait un résultat en erreur. */
  answer(next: () => MCPContent[] | string): void;
  /** Les arguments de chaque appel de `notion-get-self`. */
  readonly calls: unknown[];
};

/** Ce que `notion-get-self` rend pour un compte de personne. */
export const notionPerson = (email: string) =>
  JSON.stringify({
    workspace: { id: "w-1", name: "Espace" },
    user: { type: "person", id: "u-1", name: "X", email },
  });

export function notionSelfServer(): NotionSelf {
  const mock = new MCPMock();
  let answer: () => MCPContent[] | string = () => "{}";
  const calls: unknown[] = [];
  let url = "";
  mock
    .addTool({
      name: "notion-get-self",
      description:
        "Retrieve the workspace and user for the current connection.",
      inputSchema: { type: "object", properties: {} },
    })
    .onToolCall("notion-get-self", (args) => {
      calls.push(args);
      return answer();
    });
  return {
    async start() {
      url = await mock.start();
    },
    async stop() {
      await mock.stop?.();
    },
    get url() {
      return url;
    },
    answer(next) {
      answer = next;
    },
    calls,
  };
}
