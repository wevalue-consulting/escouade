import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isStarterTourAgent } from "@openbot/shared/starter-tour";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import type { Accueil } from "@/lib/accueil/queries";
import { authKeys } from "@/lib/auth/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#84, spec 03 §3) : les propositions de première tâche viennent du serveur
 * (`GET /api/accueil`), calculées pour la personne. Le navigateur les montre, chacune avec l'avatar
 * et le nom de son collègue, et n'en filtre que la conversation : avant la conversation de départ,
 * les trois montrées ; dans la conversation de départ, celles de son collègue seul. Les propositions
 * du projet d'origine (Hacker News, Google Maps, Gmail, budget de voyage) sont retirées.
 */

const collegue = (id: string, name: string, teamLead = false) => ({
  id,
  name,
  roleDescription: `${name}, en une ligne.`,
  avatarSeed: `tete-${id}`,
  teamLead,
});

/** Un chef d'équipe et deux spécialistes, dont Subventions porte deux propositions retenues. */
const ACCUEIL: Accueil = {
  collegues: [
    collegue("chef-equipe", "Chef d'équipe", true),
    collegue("subventions", "Subventions"),
    collegue("veille", "Veille"),
  ],
  cible: "chef-equipe",
  propositions: [
    {
      agentId: "chef-equipe",
      title: "Découvrir l'équipe",
      message: "Présentez-moi l'équipe.",
    },
    {
      agentId: "subventions",
      title: "Lire le tableau de suivi",
      message: "Lisez le tableau de suivi.",
    },
    {
      agentId: "veille",
      title: "Synthétiser un texte publié",
      message: "Synthétisez un texte.",
    },
  ],
  retenues: [
    {
      agentId: "chef-equipe",
      title: "Découvrir l'équipe",
      message: "Présentez-moi l'équipe.",
    },
    {
      agentId: "subventions",
      title: "Lire le tableau de suivi",
      message: "Lisez le tableau de suivi.",
    },
    {
      agentId: "subventions",
      title: "Lister les dossiers en retard",
      message: "Listez les dossiers en retard.",
    },
    {
      agentId: "veille",
      title: "Synthétiser un texte publié",
      message: "Synthétisez un texte.",
    },
  ],
  generales: false,
  depart: ["chef-equipe", "subventions", "veille"],
};

beforeAll(() => GlobalRegistrator.register());
const originalFetch = globalThis.fetch;
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type Preferences = {
  starterTourChannelId?: string;
};
function server(initial: Preferences = {}, accueil: Accueil = ACCUEIL) {
  const users: Record<string, Preferences> = { first: initial, second: {} };
  const state = {
    userId: "first",
    failSave: false,
    patches: [] as unknown[],
    preferenceReads: 0,
    accueilReads: 0,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.endsWith("/api/me"))
      return Response.json({
        user: {
          id: state.userId,
          email: "person@example.com",
          role: "admin",
          onboarding: { completedAt: "2026-01-01", step: 3 },
        },
      });
    if (path.endsWith("/api/settings/preferences")) {
      if (init?.method !== "PATCH") state.preferenceReads += 1;
      if (init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body));
        state.patches.push(patch);
        if (state.failSave)
          return Response.json(
            { error: "Could not save starter tasks" },
            { status: 500 },
          );
        users[state.userId] = { ...users[state.userId], ...patch };
      }
      return Response.json({ preferences: users[state.userId] });
    }
    if (path.endsWith("/api/accueil")) {
      state.accueilReads += 1;
      return Response.json({ accueil });
    }
    throw new Error(`Unexpected HTTP request: ${path}`);
  }) as typeof fetch;
  return state;
}

function draw(
  props: {
    agentId: string | undefined;
    home?: boolean;
    channelId?: string;
    disabled?: boolean;
    onSelect?: (message: string, agentId: string) => unknown;
  },
  existing?: QueryClient,
) {
  const client =
    existing ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  if (!existing) clients.push(client);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <StarterSuggestions onSelect={() => {}} {...props} />,
    }),
  });
  return {
    ...render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    client,
  };
}

/** A proposition's button, by its title: its colleague's name is read after it. */
const proposition = (view: ReturnType<typeof draw>, title: string) =>
  view.findByRole("button", { name: new RegExp(`^${title}`) });

for (const props of [
  { agentId: "chef-equipe" },
  { agentId: "subventions" },
  { agentId: "custom-bot", home: true },
]) {
  test(`${JSON.stringify(props)}: before a starter conversation, each proposition is sent to the colleague who carries it`, async () => {
    server();
    const sent: [string, string][] = [];
    const view = draw({
      ...props,
      onSelect: (message, to) => {
        sent.push([message, to]);
      },
    });
    for (const shown of ACCUEIL.propositions) {
      const button = await proposition(view, shown.title);
      await settleReactWork();
      fireEvent.click(button);
      await waitFor(() =>
        expect(sent.at(-1)).toEqual([shown.message, shown.agentId]),
      );
    }
    expect(sent).toHaveLength(ACCUEIL.propositions.length);
  });
}

test("each proposition shows its colleague's face and name, in the server's order, and none from the original project", async () => {
  server();
  const view = draw({ agentId: "chef-equipe" });
  const row = await view.findByRole("region", { name: "Starter tasks" });
  const buttons = await view.findAllByRole("button");
  expect(buttons.map((button) => button.textContent)).toEqual([
    "Découvrir l'équipe with Chef d'équipe",
    "Lire le tableau de suivi with Subventions",
    "Synthétiser un texte publié with Veille",
  ]);
  // The face is a picture beside the written name: hidden, so the name is read once.
  for (const button of buttons) {
    const face = button.querySelector('[role="img"]');
    expect(face).not.toBeNull();
    expect(face?.closest('[aria-hidden="true"]')).not.toBeNull();
  }
  expect(
    buttons[1]?.querySelector('[role="img"]')?.getAttribute("aria-label"),
  ).toBe("Subventions");
  for (const retired of [
    "Chart Hacker News",
    "Browse Google Maps",
    "Triage my inbox",
    "Build a trip budget",
  ])
    expect(row.textContent).not.toContain(retired);
});

test("une proposition de Veille du catalogue part à l'installation désignée, même avec un homonyme", async () => {
  const id = "agent_42";
  const task = {
    agentId: id,
    title: "Synthétiser un texte publié",
    message: "Utilisez le texte fourni.",
  };
  server(
    {},
    {
      ...ACCUEIL,
      collegues: [
        ...ACCUEIL.collegues,
        { ...collegue(id, "Veille"), catalogue: true, rangCatalogue: 0 },
      ],
      propositions: [task],
      retenues: [...ACCUEIL.retenues, task],
      depart: [...ACCUEIL.depart, id],
    },
  );
  const sent: [string, string][] = [];
  const view = draw({
    home: true,
    agentId: undefined,
    onSelect: (text, target) => sent.push([text, target]),
  });
  const button = await view.findByRole("button", {
    name: "Synthétiser un texte publié with Veille (catalogue)",
  });
  expect(view.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(button);
  await waitFor(() => expect(sent).toEqual([[task.message, id]]));
});

test("a specialist's proposition goes to that specialist, not to the colleague of the conversation", async () => {
  server();
  const sent: [string, string][] = [];
  const view = draw({
    agentId: "chef-equipe",
    onSelect: (message, to) => {
      sent.push([message, to]);
    },
  });
  fireEvent.click(await proposition(view, "Lire le tableau de suivi"));
  await waitFor(() =>
    expect(sent).toEqual([["Lisez le tableau de suivi.", "subventions"]]),
  );
});

test("the starter colleagues are the ones the server names; the built-ins only without an accueil", () => {
  expect(isStarterTourAgent("picked-harness")).toBe(true);
  expect(isStarterTourAgent("personal-assistant")).toBe(true);
  expect(isStarterTourAgent("subventions")).toBe(false);
  expect(isStarterTourAgent("subventions", ["subventions"])).toBe(true);
  // With a package, the server leaves the built-ins out; without one, it names them itself.
  expect(isStarterTourAgent("picked-harness", ["subventions"])).toBe(false);
  expect(isStarterTourAgent("", [""])).toBe(false);
});

test("unrelated Bots, and the built-ins once a package names its own, never render the starter tasks", async () => {
  server();
  for (const agentId of [
    "custom-bot",
    "picked-harness",
    "personal-assistant",
  ]) {
    const view = draw({ agentId });
    await settleReactWork();
    expect(view.queryByRole("region", { name: "Starter tasks" })).toBeNull();
    view.unmount();
  }
});

test("a claimed tour is shown only in its saved channel, with only its colleague's propositions", async () => {
  server({ starterTourChannelId: "first-channel" });
  const saved = draw({ agentId: "subventions", channelId: "first-channel" });
  expect(
    await saved.findByRole("region", { name: "Starter tasks" }),
  ).toBeTruthy();
  // Both of Subventions' propositions, the second one too, which the three shown left out.
  expect(
    (await saved.findAllByRole("button")).map((button) =>
      button.textContent?.replace(/ with .*$/, ""),
    ),
  ).toEqual(["Lire le tableau de suivi", "Lister les dossiers en retard"]);
  saved.unmount();
  for (const channelId of [undefined, "later-channel"]) {
    const view = draw(
      { agentId: "personal-assistant", channelId },
      saved.client,
    );
    await settleReactWork();
    expect(view.queryByRole("region", { name: "Starter tasks" })).toBeNull();
    view.unmount();
  }
});

test("once the starter conversation is claimed, the home page and other conversations do not ask for the accueil", async () => {
  const state = server({ starterTourChannelId: "first-channel" });
  for (const props of [
    { agentId: undefined, home: true },
    { agentId: "chef-equipe" },
    { agentId: "chef-equipe", channelId: "later-channel" },
  ]) {
    const reads = state.preferenceReads;
    const view = draw(props);
    // The person's preferences are read, and say the tour is claimed elsewhere.
    await waitFor(() => expect(state.preferenceReads).toBeGreaterThan(reads));
    await settleReactWork();
    expect(view.queryByRole("region", { name: "Starter tasks" })).toBeNull();
    view.unmount();
  }
  expect(state.accueilReads).toBe(0);
});

test("without a retained proposition, the three general tasks show for the colleague of the button", async () => {
  const generales: Accueil = {
    ...ACCUEIL,
    propositions: [
      "Résumer un texte",
      "Reformuler un courrier",
      "Extraire les dates d'un texte",
    ].map((title) => ({ agentId: "chef-equipe", title, message: title })),
    retenues: [],
    generales: true,
    depart: ["chef-equipe"],
  };
  server({}, generales);
  const view = draw({ agentId: "chef-equipe" });
  await view.findByRole("region", { name: "Starter tasks" });
  expect(
    (await view.findAllByRole("button")).map((button) => button.textContent),
  ).toEqual([
    "Résumer un texte with Chef d'équipe",
    "Reformuler un courrier with Chef d'équipe",
    "Extraire les dates d'un texte with Chef d'équipe",
  ]);
});

/*
 * Reported from the Desktop: the row of tasks sat directly on the composer, and in a window narrower
 * than the conversation column its first task was flush with the pane's edge. happy-dom lays nothing
 * out, so this pins the classes that hold the row off both: the composer's own inset (`px-3`) and
 * the app's gap between stacked controls (`mb-3`).
 */
test("the starter tasks are inset like the composer and stand clear of it", async () => {
  server();
  const view = draw({ agentId: "chef-equipe" });
  const row = await view.findByRole("region", { name: "Starter tasks" });
  const classes = row.className.split(/\s+/);
  expect(classes).toContain("px-3");
  expect(classes).toContain("mb-3");
  expect(classes).not.toContain("mb-2");
});

test("starter tasks have no dismiss control", async () => {
  server();
  const view = draw({ agentId: "chef-equipe" });
  await view.findByRole("region", { name: "Starter tasks" });
  expect(view.queryByRole("button", { name: "Hide starter tasks" })).toBeNull();
  expect(view.getAllByRole("button")).toHaveLength(ACCUEIL.propositions.length);
});

test("one user's claimed conversation does not hide tasks for a second user in the same cache", async () => {
  const state = server({ starterTourChannelId: "first-channel" });
  const first = draw({ agentId: "chef-equipe" });
  await waitFor(() =>
    expect(
      first.client.getQueryData(["settings", "preferences", "first"]),
    ).toBeTruthy(),
  );
  first.unmount();
  state.userId = "second";
  first.client.removeQueries({ queryKey: authKeys.currentUser() });
  const second = draw({ agentId: "chef-equipe" }, first.client);
  expect(
    await second.findByRole("region", { name: "Starter tasks" }),
  ).toBeTruthy();
});

test("busy and repeated presses do not send another message", async () => {
  server();
  let sends = 0;
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const disabled = draw({
    agentId: "chef-equipe",
    disabled: true,
    onSelect: () => {
      sends++;
    },
  });
  fireEvent.click(await proposition(disabled, "Découvrir l'équipe"));
  expect(sends).toBe(0);
  disabled.unmount();
  const view = draw({
    agentId: "chef-equipe",
    onSelect: () => {
      sends++;
      return pending;
    },
  });
  const button = await proposition(view, "Découvrir l'équipe");
  fireEvent.click(button);
  fireEvent.click(button);
  expect(sends).toBe(1);
  release();
  await settleReactWork();
});

test("a failed selection leaves an error and permits retry", async () => {
  server();
  let sends = 0;
  const view = draw({
    agentId: "chef-equipe",
    onSelect: async () => {
      if (++sends === 1) throw new Error("Task could not start. Try again.");
    },
  });
  const button = await proposition(view, "Découvrir l'équipe");
  fireEvent.click(button);
  expect((await view.findByRole("alert")).textContent).toContain("Try again");
  fireEvent.click(button);
  await waitFor(() => expect(sends).toBe(2));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
});
