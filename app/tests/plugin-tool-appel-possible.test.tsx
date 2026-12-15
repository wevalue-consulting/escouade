// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { PluginToolPage } from "@/components/manage/plugin-tool-page";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  type PluginServer,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { dansLaLangue } from "./app-access-fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1487) : la ligne d'un collègue IA qui a l'accord, sur la page d'un outil, dit si ses
 * appels peuvent aboutir. Constaté le 15/12/2026 sur une instance au moteur natif : « chaque appel
 * est refusé » pour les outils de Grist, alors que les appels passaient. Un collègue IA qui tourne
 * dans le serveur même appelle ses outils sur place, sans jeton ; un collègue IA à une adresse
 * rappelle le serveur, et sans jeton il est bien refusé.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = "bot-grist";
const OUTIL = "list_documents";
const PEUT = /^Can call this tool\./;
const REFUSE =
  "Allowed, but this Bot has no callback token. Every call is refused. Issue one on its page, or set AGENT_TOOL_TOKEN.";

function grist(): PluginServer {
  return {
    id: "grist",
    title: "Grist",
    vendor: "grist",
    url: "",
    summary: "",
    docsUrl: "",
    provenance: "catalogue",
    hasCredential: true,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: null,
    dynamicClient: false,
    authScheme: null,
    tools: [
      {
        serverId: "grist",
        name: OUTIL,
        description: "Liste les documents Grist.",
        inputSchema: { type: "object", properties: {} },
        ref: `grist/${OUTIL}`,
        effect: "read",
        destructive: false,
        grantedTo: [BOT],
      },
    ],
    withdrawn: [],
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "admin",
    ownerGrantsChosen: null,
  } as unknown as PluginServer;
}

function collegue(overrides: Partial<AgentProfile>): AgentProfile {
  return {
    id: BOT,
    name: "Remboursements",
    title: "",
    roleDescription: "Saisit les frais dans Grist.",
    avatarSeed: "remboursements",
    visibility: "public",
    endpoint: null,
    builtIn: false,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

function draw({
  agent,
  botsMayCallBack,
  hidden = false,
}: {
  agent: AgentProfile;
  botsMayCallBack: boolean;
  hidden?: boolean;
}) {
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
    servers: [grist()],
    skills: [],
    botsMayCallBack,
    redirectUri: null,
    composioConfigured: false,
    provider: "composio",
    authorizesPerAction: false,
  } as unknown as PluginsPage);
  client.setQueryData(agentKeys.list(false), hidden ? [] : [agent]);
  client.setQueryData(
    agentKeys.list(true),
    hidden ? [{ ...agent, hidden: true }] : [],
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <PluginToolPage pluginKey="grist" toolName={OUTIL} />,
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a Bot that runs inside the server, granted the tool, can call it with no token at all", async () => {
  const view = draw({
    agent: collegue({ endpoint: null, outilsDansLeServeur: true }),
    botsMayCallBack: false,
  });
  expect(await view.findByText(PEUT)).toBeTruthy();
  expect(view.queryByText(REFUSE)).toBeNull();
});

test("the same holds for a Bot this person has hidden, whose grant still shows here", async () => {
  const view = draw({
    agent: collegue({ endpoint: null, outilsDansLeServeur: true }),
    botsMayCallBack: false,
    hidden: true,
  });
  expect(await view.findByText(/Can call this tool\./)).toBeTruthy();
  expect(view.queryByText(/Every call is refused/)).toBeNull();
});

test("a Bot at an address, with no token of its own and none shared, is still said to be refused", async () => {
  const view = draw({
    agent: collegue({
      endpoint: "https://agent.example.test/ag-ui",
      outilsDansLeServeur: false,
    }),
    botsMayCallBack: false,
  });
  expect(await view.findByText(REFUSE)).toBeTruthy();
  expect(view.queryByText(PEUT)).toBeNull();
});

test("a Bot at an address calls back with its own token, or with the deployment's", async () => {
  const sienne = draw({
    agent: collegue({
      endpoint: "https://agent.example.test/ag-ui",
      outilsDansLeServeur: false,
      hasCallbackToken: true,
    }),
    botsMayCallBack: false,
  });
  expect(await sienne.findByText(PEUT)).toBeTruthy();
  cleanup();
  const partagee = draw({
    agent: collegue({
      endpoint: "https://agent.example.test/ag-ui",
      outilsDansLeServeur: false,
    }),
    botsMayCallBack: true,
  });
  expect(await partagee.findByText(PEUT)).toBeTruthy();
});

test("a server that doesn't say where the tools run is not read as running them here", async () => {
  // Un serveur plus ancien n'envoie pas `outilsDansLeServeur` : la page garde la règle d'avant.
  const view = draw({
    agent: collegue({ endpoint: "https://agent.example.test/ag-ui" }),
    botsMayCallBack: false,
  });
  expect(await view.findByText(REFUSE)).toBeTruthy();
});

test("in French, the Bot that runs here reads « Peut appeler cet outil »", async () => {
  await dansLaLangue("fr", async () => {
    const view = draw({
      agent: collegue({ endpoint: null, outilsDansLeServeur: true }),
      botsMayCallBack: false,
    });
    expect(await view.findByText(/^Peut appeler cet outil\./)).toBeTruthy();
    expect(view.queryByText(/chaque appel est refusé/)).toBeNull();
  });
});
