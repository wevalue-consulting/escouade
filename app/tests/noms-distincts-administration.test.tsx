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
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { SupprimerCollegueDialog } from "@/components/admin/catalogue/supprimer-collegue-dialog";
import { HandoffPanel } from "@/components/agents/handoff-panel";
import { ManageSection } from "@/components/bot-profile/manage";
import { PluginBotPage } from "@/components/manage/plugin-bot-page";
import { PluginPage } from "@/components/manage/plugin-page";
import { PluginToolPage } from "@/components/manage/plugin-tool-page";
import { useBotNames } from "@/lib/agents/bot-names";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import type { CollegueInstalle } from "@/lib/catalogue/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  type PluginServer,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2010) : le paquet par défaut livre « Veille », et le catalogue peut en installer un
 * second. La barre et les conversations les distinguent depuis #1055 ; les écrans où l'on donne des
 * outils, et où l'on supprime, les montraient sous le même nom.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const collegue = (id: string, plus: Partial<AgentProfile> = {}): AgentProfile =>
  ({
    id,
    name: "Veille",
    title: "",
    roleDescription: "Repère les textes publiés.",
    avatarSeed: id,
    visibility: "public",
    endpoint: null,
    builtIn: true,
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
    ...plus,
  }) as AgentProfile;

const DU_PAQUET = collegue("veille");
const INSTALLE = collegue("agent_installe", { rangCatalogue: 0 });

const SERVEUR = {
  id: "donnees-ouvertes",
  title: "Données ouvertes",
  vendor: "Escouade",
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
      serverId: "donnees-ouvertes",
      name: "search_datasets",
      description: "Chercher des jeux de données.",
      inputSchema: { type: "object", properties: {} },
      ref: "donnees-ouvertes/search_datasets",
      effect: "read",
      destructive: false,
      grantedTo: [],
    },
  ],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "admin",
  ownerGrantsChosen: null,
} as unknown as PluginServer;

function dessiner(ecran: ReactNode) {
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
    servers: [SERVEUR],
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
    provider: "composio",
    authorizesPerAction: false,
  } as unknown as PluginsPage);
  client.setQueryData(pluginKeys.connections(), { connections: [] });
  client.setQueryData(agentKeys.list(), [DU_PAQUET, INSTALLE]);
  client.setQueryData(agentKeys.list(true), []);
  client.setQueryData(agentKeys.handoff("autre"), {
    enabled: true,
    canGrant: true,
    grantable: true,
    reachable: [],
    fromPackage: [],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => ecran }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("« Donner des outils » nomme chaque Veille, et dit à laquelle on donne", async () => {
  const view = dessiner(<PluginPage pluginKey="donnees-ouvertes" />);
  fireEvent.click(await view.findByRole("button", { name: "Grant tools…" }));
  const dialogue = within(await view.findByRole("dialog"));
  expect(dialogue.getByRole("checkbox", { name: "Veille" })).toBeTruthy();
  fireEvent.click(
    dialogue.getByRole("checkbox", { name: "Veille (catalogue)" }),
  );
  fireEvent.click(dialogue.getByRole("checkbox", { name: "search_datasets" }));
  expect(
    await dialogue.findByText(/^Grant 1 tool to Veille \(catalogue\)\./),
  ).toBeTruthy();
});

test("la page d'un outil a un interrupteur par Veille, chacun à son nom", async () => {
  const view = dessiner(
    <PluginToolPage pluginKey="donnees-ouvertes" toolName="search_datasets" />,
  );
  for (const nom of ["Veille", "Veille (catalogue)"])
    expect(
      await view.findByRole("switch", {
        name: `Let ${nom} call search_datasets`,
      }),
    ).toBeTruthy();
});

test("la suppression nomme celui qu'on supprime", async () => {
  const view = dessiner(
    <ManageSection
      agent={collegue(INSTALLE.id)}
      onDeleted={() => {}}
      onDuplicated={() => {}}
      onHidden={() => {}}
    />,
  );
  fireEvent.click(await view.findByRole("button", { name: /^Delete/ }));
  expect(
    await view.findByRole("heading", { name: "Delete Veille (catalogue)?" }),
  ).toBeTruthy();
});

test("les outils d'un seul collègue : la page dit duquel il s'agit", async () => {
  const view = dessiner(
    <PluginBotPage agentId={INSTALLE.id} pluginKey="donnees-ouvertes" />,
  );
  expect(
    await view.findByRole("switch", {
      name: "Let Veille (catalogue) call search_datasets",
    }),
  ).toBeTruthy();
  expect(
    view.getByRole("heading", { level: 1, name: /Veille \(catalogue\)/ }),
  ).toBeTruthy();
});

test("« Collègues IA qu'il peut solliciter » a un interrupteur par Veille", async () => {
  const view = dessiner(<HandoffPanel agentId="autre" />);
  for (const nom of ["Veille", "Veille (catalogue)"])
    expect(
      await view.findByRole("switch", { name: `Let this Bot ask ${nom}` }),
    ).toBeTruthy();
});

test("la suppression depuis le catalogue nomme celui qu'on supprime", async () => {
  const view = dessiner(
    <SupprimerCollegueDialog
      collegue={
        { agentId: INSTALLE.id, name: "Veille", regles: 0 } as CollegueInstalle
      }
      onOpenChange={() => {}}
      onSupprime={() => {}}
      open
    />,
  );
  expect(
    await view.findByRole("heading", { name: "Delete Veille (catalogue)?" }),
  ).toBeTruthy();
});

test("les accords et les règles, qui n'ont que l'identifiant, disent le nom distinct", async () => {
  function Noms() {
    const nom = useBotNames();
    return <p>{[DU_PAQUET.id, INSTALLE.id].map(nom).join(" | ")}</p>;
  }
  const view = dessiner(<Noms />);
  expect(await view.findByText("Veille | Veille (catalogue)")).toBeTruthy();
});
