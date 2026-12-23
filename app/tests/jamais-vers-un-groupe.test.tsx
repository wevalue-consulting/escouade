// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { BotNeedsYou } from "@/components/needs-you/board";
import { BotResponsibilities } from "@/components/responsibilities/responsibilities";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import { RoutinesList } from "@/components/routines/routines-list";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * #1861 : une tâche programmée et un objectif ne publient jamais dans un groupe, que le serveur refuse
 * aussi. Ceux qui en visent un le disent, et la personne choisit où ils publient.
 */

beforeAll(() => GlobalRegistrator.register());
const originalFetch = global.fetch;
type Refus = { error: string; code?: string };
let refusSuivant: Refus | undefined;
let ecrits: { method: string; path: string; body: unknown }[] = [];
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  ecrits = [];
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const conversation = (id: string, summary: string, agentIds: string[]) => ({
  id,
  name: "Budget",
  agentIds,
  active: true,
  summary,
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: "2026-12-22T10:00:00Z",
  pinned: false,
  lastReadAt: null,
});

const tache = (
  id: string,
  title: string,
  etat: { enabled?: boolean; group?: boolean; needsConversation?: boolean },
) => ({
  id,
  agentId: "budget",
  schedule: "Every day at 09:00",
  scheduleFr: "Tous les jours à 09:00",
  timezone: "Europe/Paris",
  instruction: "Faire le point.",
  title,
  channel: {
    id: "groupe",
    name: "Budget",
    title: "Point d'équipe",
    gone: false,
    group: etat.group ?? false,
  },
  needsConversation: etat.needsConversation ?? false,
  enabled: etat.enabled ?? true,
  nextRunAt: "2099-01-01T08:00:00Z",
  lastRun: null,
});

const objectif = (
  id: string,
  title: string,
  etat: {
    status?: string;
    groupConversation?: boolean;
    needsConversation?: boolean;
  },
) => ({
  id,
  agentId: "budget",
  channelId: "groupe",
  threadId: "fil",
  title,
  instruction: "Rapprocher.",
  successCriteria: "Tout est rapproché.",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions: [],
  updatedAt: "2026-12-22T10:00:00Z",
  ...etat,
});

/** L'écran, avec ces tâches et ces objectifs. `refus` : la réponse du serveur au choix. */
function draw(
  ecran: () => ReactNode,
  {
    taches = [],
    objectifs = [],
    refus,
  }: {
    taches?: ReturnType<typeof tache>[];
    objectifs?: ReturnType<typeof objectif>[];
    refus?: Refus;
  } = {},
) {
  refusSuivant = refus;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      ecrits.push({
        method,
        path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (path === "/api/channels")
        return Response.json({ channel: { id: "neuve" } }, { status: 201 });
      if (/\/(conversation|resume)$/.test(path) && refusSuivant)
        return Response.json(refusSuivant, { status: 409 });
      return Response.json({});
    }
    if (path.startsWith("/api/channels"))
      return Response.json({
        channels: [
          conversation("directe", "Clôture du mois", ["budget"]),
          conversation("groupe", "Point d'équipe", ["budget", "courrier"]),
        ],
        nextCursor: null,
      });
    if (path.startsWith("/api/agents"))
      return Response.json({
        agents: path.includes("hidden=true")
          ? []
          : [{ id: "budget", name: "Budget", avatarSeed: "budget" }],
      });
    if (path === "/api/routines")
      return Response.json({
        routines: taches,
        sweep: { lastSweptAt: "2026-12-22T10:00:00Z", working: true },
      });
    if (path === "/api/responsibilities")
      return Response.json({ responsibilities: objectifs });
    if (path.startsWith("/api/responsibilities/"))
      return Response.json({ triggers: [], runs: [] });
    if (path === "/api/approvals")
      return Response.json({
        enabled: true,
        rules: [],
        teamRules: [],
        requests: [],
        questions: [],
      });
    if (path.startsWith("/api/proactive"))
      return Response.json({ suggestions: [], settings: [] });
    if (path.startsWith("/api/tasks")) return Response.json({ tasks: [] });
    return Response.json({});
  }) as unknown as typeof fetch;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: ecran }),
  });
  return {
    user: userEvent.setup({ document }),
    view: render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  };
}
type Vue = ReturnType<typeof draw>;

const options = ({ view }: Vue) =>
  view.getAllByRole("option").map((option) => option.textContent);

/** Ouvre « Choisir la conversation », et rend le dialogue. */
async function choisir({ view, user }: Vue, nom: string) {
  await user.click(
    await view.findByRole("button", {
      name: `Choose the conversation for "${nom}"`,
    }),
  );
  return within(
    await view.findByRole("dialog", { name: "Choose conversation" }),
  );
}

test("« Publie dans » propose la conversation directe, pas le groupe", async () => {
  const vue = draw(() => <NewRoutinePage agentId="budget" />);
  await vue.user.click(
    await vue.view.findByRole("combobox", { name: /Posts in/ }),
  );
  await vue.view.findByRole("option", { name: "Clôture du mois" });
  expect(options(vue)).toEqual(["A new conversation", "Clôture du mois"]);
});

test("une tâche qui vise un groupe le dit, ne se lance pas, et la personne choisit où elle publie", async () => {
  const vue = draw(() => <RoutinesList agentId="budget" />, {
    taches: [
      tache("t1", "Point du jour", {
        enabled: false,
        group: true,
        needsConversation: true,
      }),
    ],
  });
  await vue.view.findByText(/It won't run until you choose where it posts/);
  expect(vue.view.queryByText("Run now")).toBeNull();
  // Elle ne repart pas vers le groupe.
  const interrupteur = vue.view.getByRole("switch");
  expect(interrupteur.getAttribute("aria-disabled")).toBe("true");

  const dialogue = await choisir(vue, "Point du jour");
  await vue.user.click(dialogue.getByRole("combobox", { name: "Posts in" }));
  await vue.view.findByRole("option", { name: "Clôture du mois" });
  expect(options(vue)).toEqual(["A new conversation", "Clôture du mois"]);
  await vue.user.click(
    vue.view.getByRole("option", { name: "Clôture du mois" }),
  );
  await dialogue.findByText(
    "What you already allowed for this conversation will count here too.",
  );
  await vue.user.click(
    dialogue.getByRole("button", { name: "Post here and turn on" }),
  );
  await waitFor(() => expect(vue.view.queryByRole("dialog")).toBeNull());
  expect(ecrits).toEqual([
    {
      method: "PUT",
      path: "/api/routines/t1/conversation",
      body: { channelId: "directe" },
    },
  ]);
});

test("encore en marche, elle peut être mise en pause", async () => {
  const vue = draw(() => <RoutinesList agentId="budget" />, {
    taches: [tache("t1", "Point du jour", { group: true })],
  });
  await vue.user.click(await vue.view.findByRole("switch"));
  await waitFor(() =>
    expect(ecrits).toEqual([
      {
        method: "PUT",
        path: "/api/routines/t1/enabled",
        body: { enabled: false },
      },
    ]),
  );
});

test("une tâche qui publie dans une conversation directe garde ses boutons", async () => {
  const vue = draw(() => <RoutinesList agentId="budget" />, {
    taches: [tache("t1", "Point du jour", {})],
  });
  await vue.view.findByText("Run now");
  expect(vue.view.queryByText("Choose conversation")).toBeNull();
  expect(vue.view.queryByText(/posts into a group/)).toBeNull();
});

test("une nouvelle conversation porte son nom, et disparaît si le serveur refuse", async () => {
  const refus = "Couldn't change it.";
  const vue = draw(() => <RoutinesList agentId="budget" />, {
    taches: [tache("t1", "Point du jour", { group: true })],
    refus: { error: refus },
  });
  const dialogue = await choisir(vue, "Point du jour");
  await vue.user.click(
    dialogue.getByRole("button", { name: "Post here and turn on" }),
  );
  expect((await dialogue.findByRole("alert")).textContent).toBe(refus);
  expect(dialogue.queryByText("Post here anyway")).toBeNull();
  expect(ecrits).toEqual([
    {
      method: "POST",
      path: "/api/channels",
      body: { agentIds: ["budget"] },
    },
    {
      method: "PUT",
      path: "/api/channels/neuve/title",
      body: { title: "Point du jour" },
    },
    {
      method: "PUT",
      path: "/api/routines/t1/conversation",
      body: { channelId: "neuve" },
    },
    { method: "DELETE", path: "/api/channels/neuve", body: null },
  ]);
});

test("si une exécution attend encore, la personne lit pourquoi, et peut publier une tâche quand même", async () => {
  const vue = draw(() => <BotNeedsYou agentId="budget" />, {
    taches: [
      tache("t1", "Point du jour", { group: true, needsConversation: true }),
    ],
    objectifs: [
      objectif("o1", "Clore le mois", {
        groupConversation: true,
        needsConversation: true,
      }),
    ],
  });
  const refuse = async (nom: string, code: string, issue: string) => {
    refusSuivant = { error: "Still waiting for your answer.", code };
    const dialogue = await choisir(vue, nom);
    await vue.user.click(dialogue.getByRole("combobox", { name: "Posts in" }));
    await vue.user.click(
      await vue.view.findByRole("option", { name: "Clôture du mois" }),
    );
    await vue.user.click(
      dialogue.getByRole("button", { name: "Post here and turn on" }),
    );
    // La phrase de son code, pas celle du faux serveur : elle dit l'issue.
    expect((await dialogue.findByRole("alert")).textContent).toContain(issue);
    return dialogue;
  };

  const tachePrete = await refuse(
    "Point du jour",
    "routine.run_waiting",
    "post here anyway",
  );
  refusSuivant = undefined;
  await vue.user.click(
    tachePrete.getByRole("button", { name: "Post here anyway" }),
  );
  await waitFor(() => expect(vue.view.queryByRole("dialog")).toBeNull());
  const path = "/api/routines/t1/conversation";
  expect(ecrits.filter((ecrit) => ecrit.path === path)).toEqual([
    { method: "PUT", path, body: { channelId: "directe" } },
    {
      method: "PUT",
      path,
      body: { channelId: "directe", evenIfWaiting: true },
    },
  ]);

  // Un objectif se termine et se recrée : passer outre n'est pas proposé.
  const objectifRefuse = await refuse(
    "Clore le mois",
    "goal.run_open",
    "complete this goal and create another",
  );
  expect(objectifRefuse.queryByText("Post here anyway")).toBeNull();
});

test("un objectif qui vise un groupe le dit sur sa ligne et dans son dialogue", async () => {
  const vue = draw(() => <BotResponsibilities agentId="budget" />, {
    objectifs: [
      objectif("o1", "Clore le mois", {
        groupConversation: true,
        needsConversation: true,
      }),
    ],
  });
  await vue.user.click(
    await vue.view.findByRole("button", {
      name: /Posts into a group: choose where it posts/,
    }),
  );
  await vue.view.findByText(/This goal posts into a group/);
  expect(vue.view.queryByText("Run now")).toBeNull();

  const dialogue = await choisir(vue, "Clore le mois");
  await vue.user.click(dialogue.getByRole("combobox", { name: "Posts in" }));
  await vue.user.click(
    await vue.view.findByRole("option", { name: "Clôture du mois" }),
  );
  await vue.user.click(
    dialogue.getByRole("button", { name: "Post here and turn on" }),
  );
  await waitFor(() =>
    expect(ecrits).toEqual([
      {
        method: "PUT",
        path: "/api/responsibilities/o1/conversation",
        body: { channelId: "directe" },
      },
    ]),
  );
});

test("en pause, un objectif qui vise un groupe garde son interrupteur, et dit le refus du serveur", async () => {
  const refus = "A group doesn't show these replies.";
  const vue = draw(() => <BotResponsibilities agentId="budget" />, {
    objectifs: [
      objectif("o1", "Clore le mois", {
        status: "paused",
        groupConversation: true,
      }),
    ],
    refus: { error: refus },
  });
  await vue.user.click(
    await vue.view.findByRole("button", { name: /Posts into a group/ }),
  );
  await vue.user.click(await vue.view.findByRole("switch", { name: "Active" }));
  await vue.view.findByText(refus);
  expect(ecrits.map(({ path }) => path)).toEqual([
    "/api/responsibilities/o1/resume",
  ]);
});

test("« Vous attendent » montre ceux qui attendent un choix, pas ceux que la personne a mis en pause", async () => {
  const vue = draw(() => <BotNeedsYou agentId="budget" />, {
    taches: [
      tache("t1", "Point du jour", { group: true, needsConversation: true }),
      tache("t2", "Revue de presse", { enabled: false, group: true }),
      tache("t3", "Relances", {}),
      {
        ...tache("t4", "Veille juridique", {
          group: true,
          needsConversation: true,
        }),
        agentId: "courrier",
      },
    ],
    objectifs: [
      objectif("o1", "Clore le mois", {
        groupConversation: true,
        needsConversation: true,
      }),
      objectif("o2", "Suivre les congés", {
        status: "paused",
        groupConversation: true,
      }),
    ],
  });
  await vue.view.findByText("Point du jour");
  expect(vue.view.getByText("Clore le mois")).toBeTruthy();
  expect(vue.view.getByText("2 waiting")).toBeTruthy();
  for (const absent of [
    "Revue de presse",
    "Relances",
    "Veille juridique",
    "Suivre les congés",
  ])
    expect(vue.view.queryByText(absent)).toBeNull();
  await choisir(vue, "Clore le mois");
});
