import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SharingSections } from "@/components/bot-profile/sharing";
import type { AgentProfile } from "@/lib/agents/queries";
import { setLocale } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import type { TeamBot, TeamBotsData } from "@/lib/team-bots";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Sharing page: its owner publishes and unpublishes it, an administrator assigns it to
 * groups. Each is offered only to whoever the server lets do it.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BOT: AgentProfile = {
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

const PUBLISHED: TeamBot = {
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  mine: true,
  audience: "team",
  publishedAt: "2026-10-01T00:00:00Z",
  assigned: false,
  visibleToTeam: true,
  people: [],
  groups: [],
  assignments: [],
};

const writes: { url: string; method: string; body: unknown }[] = [];

function serving(
  data: TeamBotsData,
  role: "admin" | "user",
  servicesEnabled = false,
) {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== "GET") {
      writes.push({
        url,
        method: init.method,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Response.json({});
    }
    if (url === "/api/capabilities")
      return Response.json({ edition: "team", servicesEnabled });
    if (url.includes("/api/team-bots")) return Response.json(data);
    if (url.includes("/shared-use/bot/")) return Response.json({ apps: [] });
    if (url.includes("/shared-use")) return Response.json({ requests: [] });
    return Response.json({
      user: { id: "me", role, email: "me@example.test", name: "Me" },
    });
  }) as unknown as typeof fetch;
}

function draw(agent: AgentProfile) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <SharingSections agent={agent} />,
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("an unpublished Bot of yours offers to publish it", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const view = draw(BOT);
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: /Audience/ }));
  expect(
    await view.findByRole("button", { name: "Publish to team" }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Unpublish" })).toBeNull();
});

test("publishing to specific people sends them and their groups", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const view = draw(BOT);
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: /Audience/ }));
  await user.click(view.getByRole("combobox", { name: /^Published to/ }));
  await user.click(
    await view.findByRole("option", { name: "Specific people or groups" }),
  );
  await user.type(
    view.getByLabelText("People, by email"),
    "a@example.test, b@example.test",
  );
  await user.type(view.getByLabelText("Groups"), "finance");
  fireEvent.submit(
    (view.getByRole("button", { name: "Publish to team" }) as HTMLButtonElement)
      .form as HTMLFormElement,
  );
  await waitFor(() =>
    expect(writes).toContainEqual({
      url: expect.stringContaining("/publication"),
      method: "PUT",
      body: {
        audience: "people",
        emails: ["a@example.test", "b@example.test"],
        groups: ["finance"],
      },
    }),
  );
});

test("a published Bot of yours can be updated, unpublished and its link copied", async () => {
  serving({ teamBots: [PUBLISHED], publishable: [] }, "user");
  const view = draw(BOT);
  expect(await view.findByRole("button", { name: "Unpublish" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Copy link" })).toBeTruthy();
  // Not an administrator: no group assignment.
  expect(view.queryByRole("button", { name: /Assign to a group/ })).toBeNull();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Audience/ }));
  expect(await view.findByRole("button", { name: "Update" })).toBeTruthy();
});

test("an administrator can assign a published Bot to groups but not publish someone else's", async () => {
  serving(
    { teamBots: [{ ...PUBLISHED, mine: false }], publishable: [] },
    "admin",
  );
  const view = draw({ ...BOT, mine: false });
  expect(await view.findByText("Not assigned to any group")).toBeTruthy();
  expect(view.queryByRole("button", { name: /Audience/ })).toBeNull();
  expect(view.queryByRole("button", { name: "Update" })).toBeNull();
  expect(view.queryByRole("button", { name: "Unpublish" })).toBeNull();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Assign to a group/ }));
  await user.type(await view.findByLabelText("Group, or *"), "finance");
  fireEvent.submit(
    (view.getByRole("button", { name: "Assign" }) as HTMLButtonElement)
      .form as HTMLFormElement,
  );
  await waitFor(() =>
    expect(writes).toContainEqual(
      expect.objectContaining({ method: "POST", body: { group: "finance" } }),
    ),
  );
});

test("an administrator removes a group a Bot is assigned to", async () => {
  serving(
    {
      teamBots: [{ ...PUBLISHED, mine: false, assignments: ["*", "finance"] }],
      publishable: [],
    },
    "admin",
  );
  const view = draw({ ...BOT, mine: false });
  expect(await view.findByText("Whole team")).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Remove finance" }));
  await waitFor(() =>
    expect(writes).toContainEqual(
      expect.objectContaining({ method: "DELETE", body: undefined }),
    ),
  );
  expect(writes.at(-1)?.url).toContain("finance");
});

test("a public Bot that is not published says everyone can already use it", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const view = draw({ ...BOT, visibility: "public" });
  expect(
    await view.findByText(`everyone on ${PRODUCT} can already use it`, {
      exact: false,
    }),
  ).toBeTruthy();
  expect(view.queryByText(/Only you can use it/)).toBeNull();
});

test("un collègue IA public : la page Partage ne dit pas qu'il n'y a rien à publier au-dessus de « Publier » (#2108)", async () => {
  setLocale("fr");
  try {
    serving(
      {
        teamBots: [],
        publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
      },
      "user",
    );
    const view = draw({ ...BOT, visibility: "public" });
    expect(await view.findByText("Ouvert à tout le monde")).toBeTruthy();
    expect(
      view.getByText(`Tout le monde sur ${PRODUCT} peut déjà l'utiliser.`),
    ).toBeTruthy();
    expect(view.getByRole("heading", { name: "Publier" })).toBeTruthy();
    expect(view.container.textContent).not.toMatch(
      /Non publié auprès|rien à publier/,
    );
  } finally {
    setLocale("en");
  }
});

test("someone else's unpublished private Bot is not described as yours alone", async () => {
  serving({ teamBots: [], publishable: [] }, "admin");
  const view = draw({ ...BOT, mine: false });
  expect(await view.findByText("Not published")).toBeTruthy();
  expect(view.queryByText(/Only you can use it/)).toBeNull();
});

/*
 * Escouade (#605) : l'ordinateur à lui d'un collègue IA isolé et privé n'est que pour son
 * propriétaire, même publié. La section et le dialogue de publication le disent ; ils ne le disent
 * pas d'un collègue IA public, qui partage son ordinateur, ni de celui qui n'est pas isolé.
 */
test("publishing an isolated private Bot says its computer stays its owner's", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const view = draw({ ...BOT, isolated: true, isolationActive: true });
  expect(
    await view.findByText(/Its isolated computer stays yours\./),
  ).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Audience/ }));
  const dialog = await view.findByRole("dialog");
  // Lu avec le dialogue : sa description est celle que le lecteur d'écran annonce.
  const described = (dialog.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  expect(described).toContain("Publishing doesn't change its visibility.");
  expect(described).toContain(
    "Its isolated computer stays yours. The people you publish it to never work on it. They can't reach the sites you signed in to on this computer.",
  );
});

test("le dialogue de publication explique le poste de chaque personne sur une instance à services", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: BOT.id, name: BOT.name, title: BOT.title }],
    },
    "user",
    true,
  );
  const view = draw({ ...BOT, isolated: true, isolationActive: true });
  expect(
    await view.findByText(
      /After publication, this Bot will work on each person's computer, including yours/,
    ),
  ).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Audience/ }));
  const dialog = await view.findByRole("dialog");
  const description = (dialog.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  expect(description).toContain("Isolated will stay selected.");
  expect(description).not.toContain("Its isolated computer stays yours.");
  expect(writes).toEqual([]);
});

test("a public or not isolated Bot is not said to keep its computer", async () => {
  serving(
    {
      teamBots: [],
      publishable: [{ id: "expenses", name: "Expenses", title: "Finance" }],
    },
    "user",
  );
  const others: AgentProfile[] = [
    BOT,
    { ...BOT, visibility: "public", isolated: true, isolationActive: true },
    {
      ...BOT,
      isolated: true,
      isolationActive: false,
      isolationOffReason: "admin",
    },
  ];
  for (const agent of others) {
    const view = draw(agent);
    expect(
      await view.findByText(/^Publishing doesn't change its visibility\./),
    ).toBeTruthy();
    expect(view.queryByText(/Its isolated computer stays yours/)).toBeNull();
    view.unmount();
  }
});
