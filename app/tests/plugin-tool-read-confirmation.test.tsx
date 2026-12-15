// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PluginToolPage } from "@/components/manage/plugin-tool-page";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  type ConfirmationDeLecture,
  type PluginServer,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { dansLaLangue } from "./app-access-fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#887) : sur la page d'un outil d'une application ajoutée par adresse, un administrateur
 * confirme qu'il ne fait que lire, ou retire cette confirmation. La page envoie l'empreinte de l'outil
 * tel qu'elle l'a montré, et ne propose rien pour un outil que le serveur ne déclare pas en lecture
 * seule, ni pour une application du catalogue.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const EMPREINTE = "a".repeat(64);

function serverWith(confirmation?: ConfirmationDeLecture): PluginServer {
  return {
    id: "judilibre",
    title: "Judilibre",
    vendor: "localhost",
    url: "http://localhost:8110/mcp",
    summary: "",
    docsUrl: "",
    provenance: "custom",
    hasCredential: true,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "admin@example.test",
    dynamicClient: false,
    authScheme: null,
    tools: [
      {
        serverId: "judilibre",
        name: "rechercher_decisions",
        description: "Cherche des décisions.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
        ref: "judilibre/rechercher_decisions",
        effect: confirmation?.etat === "confirmee" ? "read" : "write",
        destructive: false,
        ...(confirmation ? { confirmationDeLecture: confirmation } : {}),
        grantedTo: [],
      },
    ],
    withdrawn: [],
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "admin",
    ownerGrantsChosen: null,
  } as unknown as PluginServer;
}

const writes: { method: string; path: string; body: unknown }[] = [];
/** Ce que répond une écriture : `nonInscrite` quand le registre n'a pas pu inscrire un retrait. */
let answer: Record<string, unknown> = { ok: true };
const originalFetch = global.fetch;
beforeEach(() => {
  writes.length = 0;
  answer = { ok: true };
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      if (init?.method && init.method !== "GET") {
        writes.push({
          method: init.method,
          path,
          body: init.body ? JSON.parse(String(init.body)) : undefined,
        });
        return Response.json(answer);
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(server: PluginServer) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(pluginKeys.page(), {
    catalogue: [],
    servers: [server],
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
    provider: "composio",
    authorizesPerAction: false,
  } as unknown as PluginsPage);
  client.setQueryData(agentKeys.list(false), []);
  client.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <PluginToolPage pluginKey="judilibre" toolName="rechercher_decisions" />
      ),
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const PATH =
  "/api/plugins/servers/judilibre/tools/rechercher_decisions/read-confirmation";

test("a tool the server says is read-only is confirmed on the fingerprint the page showed", async () => {
  const view = draw(serverWith({ etat: "possible", empreinte: EMPREINTE }));
  expect(await view.findByText("Confirm it only reads")).toBeTruthy();
  // What the administrator reviews: the schema of its arguments, behind a native disclosure.
  expect(view.getByText("Argument schema").tagName).toBe("SUMMARY");
  await userEvent.click(
    view.getByRole("button", {
      name: "Confirm that rechercher_decisions only reads",
    }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    method: "PUT",
    path: PATH,
    body: { empreinte: EMPREINTE },
  });
});

test("a confirmed tool says who confirmed it, and the confirmation can be withdrawn", async () => {
  const view = draw(
    serverWith({
      etat: "confirmee",
      empreinte: EMPREINTE,
      par: "admin@example.test",
      le: "2026-12-15T10:00:00.000Z",
    }),
  );
  expect(await view.findByText("Confirmed as a read")).toBeTruthy();
  expect(view.getByText(/Confirmed by admin@example\.test/)).toBeTruthy();
  expect(view.getByText("reads")).toBeTruthy();
  await userEvent.click(
    view.getByRole("button", {
      name: "Withdraw the read confirmation for rechercher_decisions",
    }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ method: "DELETE", path: PATH });
});

test("a withdrawal the audit log couldn't record says so, and that it is done", async () => {
  answer = { ok: true, retiree: true, nonInscrite: true };
  const view = draw(
    serverWith({
      etat: "confirmee",
      empreinte: EMPREINTE,
      par: "admin@example.test",
      le: "2026-12-15T10:00:00.000Z",
    }),
  );
  await userEvent.click(
    await view.findByRole("button", {
      name: "Withdraw the read confirmation for rechercher_decisions",
    }),
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    "The confirmation is withdrawn: the tool is a write again. The audit log couldn't record it.",
  );
});

test("a tool the server doesn't declare read-only offers nothing to confirm", async () => {
  const view = draw(serverWith({ etat: "non_declaree", empreinte: EMPREINTE }));
  expect(await view.findByText("Can't be confirmed as a read")).toBeTruthy();
  expect(view.queryByRole("button", { name: /Confirm/ })).toBeNull();
});

test("a tool with nothing to confirm (an app of the catalogue) shows no confirmation at all", async () => {
  const view = draw(serverWith(undefined));
  expect(await view.findByText("What it does")).toBeTruthy();
  expect(view.queryByText("Confirm it only reads")).toBeNull();
  expect(view.queryByText("Argument schema")).toBeNull();
});

test("in French too", async () => {
  await dansLaLangue("fr", async () => {
    const view = draw(serverWith({ etat: "possible", empreinte: EMPREINTE }));
    expect(
      await view.findByText("Confirmer qu'il ne fait que lire"),
    ).toBeTruthy();
    expect(view.getByText("Schéma des arguments")).toBeTruthy();
  });
});
