// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { setLocale } from "@/lib/i18n";
import { lireLeTexte } from "@/lib/subagents/demander-a";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#150) : la conversation de l'app donne son collègue IA à ses cartes.
 *
 * Un chef d'équipe qui se nomme lui-même dans `run_subagent` lance une copie de lui, pas une
 * consultation. Seul l'écran sait quel collègue a fait l'appel. Il le déclarait dans un effet, après
 * le premier rendu : la carte passait donc une image pour une consultation, puis se corrigeait.
 * `ChannelChat` le donne maintenant à sa conversation (`botOnScreen`), qui le pose autour de ses
 * cartes dès leur premier rendu.
 *
 * Ici, la vraie `ChannelChat`, SANS `ActiveBotProvider` : rien n'est déclaré à l'app. La carte ne
 * peut donc reconnaître le chef que par ce que `ChannelChat` lui donne. Seul `fetch` est simulé, et
 * le fil gardé contient l'appel du chef, encore sans réponse.
 */

const NativeResponse = globalThis.Response;
/** Ce que sert le faux serveur : la liste des collègues et le fil gardé, changés par un test. */
let collegues: { id: string; name: string; avatarSeed: string }[] = [];
let fil: Message[] = [];
const CHEF = "chef-equipe";

const channel: AgentChannel = {
  id: "conversation-du-chef",
  name: "Chef d'équipe",
  agentIds: [CHEF],
  threadId: "fil-du-chef",
  active: true,
  lastMessageAt: "2026-12-05T09:00:00.000Z",
};

/** Le fil tel que le runtime l'a gardé : le chef s'est nommé lui-même, la copie n'a pas encore répondu. */
const garde: Message[] = [
  {
    id: "demande",
    role: "user",
    content: "Prépare le plan du dossier de Saint-Martin.",
  },
  {
    id: "appel",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "appel-soi",
        type: "function",
        function: {
          name: "run_subagent",
          arguments: JSON.stringify({
            task: "Dresser le plan du dossier.",
            answer: "Un plan en cinq parties.",
            colleague: "Chef-Equipe",
          }),
        },
      },
    ],
  },
];

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: collegues });
      if (url.pathname === `/api/agents/${CHEF}`)
        return NativeResponse.json({
          agent: { id: CHEF, visibility: "private", canManage: true },
        });
      if (url.pathname === `/api/plugins/for/${CHEF}`)
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === `/api/components/for-agent/${CHEF}`)
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname === "/api/approvals")
        return NativeResponse.json({
          enabled: true,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [CHEF]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: fil },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      if (/\/api\/channels\/[^/]+\/(activity|busy|read)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      // Le fil de la conversation ; celui d'un collègue consulté est vide (la carte le lit à l'ouverture).
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({
          messages: url.pathname.includes(channel.threadId) ? fil : [],
        });
      throw new Error(`Requête non prévue : ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Préconnexion non prévue");
      },
    },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  collegues = [];
  fil = garde;
});

fil = garde;

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setLocale("en");
  GlobalRegistrator.unregister();
});

/** La conversation du chef dans la liste, comme la barre latérale l'a chargée. */
function dansLaListe() {
  const resume: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: CHEF,
    lastMessageAt: channel.lastMessageAt,
    createdAt: "2026-12-05T08:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [{ channels: [resume], nextCursor: null }],
    pageParams: [""],
  });
}

test("la conversation de l'app reconnaît le chef qui se nomme lui-même, sans rien déclarer à l'app", async () => {
  dansLaListe();
  // Sous un routeur : la ligne d'une consultation porte un lien, et doit pouvoir le dessiner.
  const racine = createRootRoute({
    component: () => <ChannelChat channel={channel} runtimeAgentId={CHEF} />,
  });
  const router = createRouter({
    routeTree: racine,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );

  // Une sous-tâche : la copie du chef, et non une consultation de « Chef-Equipe ».
  expect(await view.findByText("Lancé une sous-tâche")).toBeTruthy();
  expect(view.queryByText(/Consulté/)).toBeNull();
});

/*
 * Spec 16 (#563, revue de la PR 600) : « Demander à » nomme le collègue IA qui a consulté. Son nom
 * n'entre qu'à un endroit, le `Provider` que pose `ChannelChat` autour de sa conversation, avec le
 * profil du collègue à l'écran. Ici, la vraie `ChannelChat`, qui lit ce profil dans la liste des
 * collègues : le texte confié doit porter son nom, et non le repli « Un collègue IA ».
 */
test("« Demander à » confie le texte au nom du collègue IA de la conversation, lu par ChannelChat", async () => {
  dansLaListe();
  collegues = [
    { id: CHEF, name: "Chef d'équipe", avatarSeed: "tete-19" },
    { id: "subventions", name: "Subventions", avatarSeed: "tete-04" },
  ];
  const tache =
    "Quels dispositifs de subvention pour l'école de Saint-Martin ?";
  fil = [
    { id: "demande", role: "user", content: "Où en est le dossier ?" },
    {
      id: "appel",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "appel-subventions",
          type: "function",
          function: {
            name: "run_subagent",
            arguments: JSON.stringify({
              task: tache,
              answer: "Une liste, avec les sources.",
              colleague: "subventions",
            }),
          },
        },
      ],
    },
    {
      id: "resultat",
      role: "tool",
      toolCallId: "appel-subventions",
      content: JSON.stringify(
        JSON.stringify({
          threadId: "55569917-dab5-85b7-81b6-84d597211f6e",
          steps: 2,
          colleague: { id: "subventions", name: "Subventions" },
          error:
            "Subventions n'a pas répondu à temps. Réponds sans sa réponse et dis-le.",
          personne: "Subventions n'a pas répondu dans les 4 minutes.",
        }),
      ),
    },
  ];
  const racine = createRootRoute({
    component: () => (
      <>
        <ChannelChat channel={channel} runtimeAgentId={CHEF} />
        <Outlet />
      </>
    ),
  });
  const nouvelle = createRoute({
    getParentRoute: () => racine,
    path: "/channel/new",
    component: () => <p>Nouvelle conversation</p>,
  });
  const router = createRouter({
    routeTree: racine.addChildren([nouvelle]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );

  const ligne = await view.findByText("Subventions", {
    selector: "summary span",
  });
  const li = ligne.closest("li") as HTMLElement;
  const details = li.querySelector("details") as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  const lien = (await within(li).findByText("Demander à Subventions")).closest(
    "a",
  ) as HTMLElement;
  fireEvent.click(lien);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/new"),
  );
  const conversation = router.state.location.state.newConversation;
  expect(conversation).toBeString();
  expect(lireLeTexte(conversation ?? "")).toBe(
    `Chef d'équipe vous a consulté pour cette tâche : ${tache} La consultation n'a pas abouti. Faites-la ici.`,
  );
});
