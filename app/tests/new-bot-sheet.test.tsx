import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { colleagueLook } from "@/components/agents/colleague-face";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  ISOLATED_EXPLAINED,
  ISOLATED_PUBLIC,
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
} from "@/lib/agents/isolation";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * `import.meta.glob` is Vite's, and `bun test` has no Vite. Stubbed as the other create tests stub
 * it: a brand with a vendored mark resolves to something drawable, one without to null.
 */
mock.module("@/lib/marks", () => ({
  markFor: (id: string | null | undefined) =>
    id ? `data:image/svg+xml,${id}` : null,
}));

// After the stub: a static import is hoisted and would load the real marks module first.
const { NewBotSheet } = await import("@/components/agents/new-bot-sheet");

/**
 * The New Bot sheet, end to end against a stubbed server.
 *
 * What it promises: a name is the only thing asked for before Continue; where it runs is answered by
 * recognition, with the partners people look for first; a Bot that runs here is created straight
 * from that answer; one somebody else runs is created only once the server has reached its address;
 * and a Bot made with nothing but a name still satisfies a server that requires a title and a role
 * description.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
let builtInAvailable = true;
/** Escouade : la personne qui ouvre la fiche. Seul un administrateur relie une adresse externe. */
let role: "admin" | "user" = "admin";
/** Whether the deployment can make a computer for one Bot, and whether the person holds the switch. */
let isolationAvailable = true;
let mayIsolate = true;
/** What the server says when asked to reach an address. */
let verdict: { ok: true; events: string[] } | { ok: false; reason: string };
/** Every create sent, with its body. */
let creates: Record<string, unknown>[] = [];
/** Every address the server was asked to reach. */
let dialled: string[] = [];
/** The person's own apps the server offers to give a new Bot, and every give it was sent. */
let giveable: {
  key: string;
  displayName: string;
  logo: null;
  account: string;
}[] = [];
let given: string[] = [];
/** Every app that is turned on, as `GET /api/plugins` lists them, and every path the sheet asked for. */
let servers: { id: string; title: string; logo: null }[] = [];
let requested: string[] = [];

beforeEach(() => {
  builtInAvailable = true;
  role = "admin";
  isolationAvailable = true;
  mayIsolate = true;
  verdict = { ok: true, events: ["RUN_STARTED"] };
  creates = [];
  dialled = [];
  giveable = [];
  given = [];
  servers = [];
  requested = [];
  global.fetch = Object.assign(
    async (path: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requested.push(String(path));
      if (path === "/api/agents/capabilities") {
        return Response.json({
          capabilities: { builtInAvailable, isolationAvailable },
        });
      }
      // The switches as they apply to this person, shaped as `/api/admin/enterprise/me` answers.
      if (path === "/api/admin/enterprise/me") {
        return Response.json({
          capabilities: { isolatedComputers: mayIsolate },
          enforced: true,
        });
      }
      if (path === "/api/agents/test-connection") {
        dialled.push(body.endpoint);
        return Response.json(verdict);
      }
      if (path === "/api/agents" && init?.method === "POST") {
        creates.push(body);
        return Response.json({ agent: { id: "agent_new" } }, { status: 201 });
      }
      if (path === "/api/plugins/giveable")
        return Response.json({ apps: giveable });
      if (path === "/api/plugins")
        return Response.json({ catalogue: [], servers, skills: [] });
      if (String(path).endsWith("/give") && init?.method === "POST") {
        given.push(String(path));
        return Response.json({ granted: [] });
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

function draw(
  screen: ReactNode,
  edition: "team" | "personal" = "team",
  servicesEnabled = false,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition,
    servicesEnabled,
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "person",
    email: "person@example.test",
    role,
    onboarding: null,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => screen }),
  });
  // Inside the provider the app's root gives every tooltip.
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** The sheet open, on its first step: where the Bot will run. */
async function opened(onCreated: (id: string) => void = () => {}) {
  const view = draw(
    <NewBotSheet onClose={() => {}} onCreated={onCreated} open />,
  );
  await view.findByLabelText("Name");
  const user = userEvent.setup({ document: view.container.ownerDocument });
  return { view, user };
}

async function customFlow() {
  const result = await opened();
  await result.user.type(result.view.getByLabelText("Name"), "Expense Review");
  await result.user.click(
    result.view.getByRole("button", { name: /^Connect a custom agent/ }),
  );
  return result;
}
// Escouade : aucun harnais tiers n'a plus d'image sur ce fork, il ne reste que l'agent qu'on fait déjà
// tourner. L'étape du choix est sautée : on arrive directement sur l'adresse.
async function connected(address = "https://agent.example.com/ag-ui") {
  const { view, user } = await customFlow();
  const field = await view.findByLabelText("Agent address");
  expect(view.queryByRole("button", { name: /LangChain/ })).toBeNull();
  if (address) await user.type(field, address);
  return { view, user };
}

/** Long enough for a request the press started to have reached `fetch`. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

test("opens on New Bot details and creates locally without another screen", async () => {
  const { view, user } = await opened();
  expect(view.getByRole("heading", { name: "New Bot" })).toBeTruthy();
  expect(view.queryByRole("button", { name: /^Run here/ })).toBeNull();
  expect(
    view
      .getByRole("button", { name: /^Connect a custom agent/ })
      .hasAttribute("aria-pressed"),
  ).toBe(false);
  expect(
    view.getByRole("button", { name: "Create Bot" }).hasAttribute("disabled"),
  ).toBe(true);
  await user.type(view.getByLabelText("Name"), "Expense Review");
  expect(
    view.getByRole("button", { name: "Create Bot" }).hasAttribute("disabled"),
  ).toBe(false);
});

test("Escouade : un non-administrateur ne se voit pas proposer d'agent externe, et crée toujours son collègue IA", async () => {
  role = "user";
  const { view, user } = await opened();
  await settle();
  expect(
    view.queryByRole("button", { name: /^Connect a custom agent/ }),
  ).toBeNull();
  await user.type(view.getByLabelText("Name"), "Expense Review");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  // Sans adresse : le serveur le fait tourner ici, et ne le prend pas pour externe.
  expect(creates[0]?.endpoint ?? "").toBe("");
});

test("unavailable hosting still permits the custom path", async () => {
  builtInAvailable = false;
  const { view, user } = await opened();
  await settle();
  expect(view.queryByRole("button", { name: /^Run here/ })).toBeNull();
  expect(
    view.queryByRole("button", { name: /^Connect a custom agent/ }),
  ).toBeNull();
  expect(
    view.getByRole("button", { name: "Continue" }).hasAttribute("disabled"),
  ).toBe(true);
  await user.type(view.getByLabelText("Name"), "External");
  expect(
    view.getByRole("button", { name: "Continue" }).hasAttribute("disabled"),
  ).toBe(false);
  await user.click(view.getByRole("button", { name: "Continue" }));
  // Escouade : plus de liste de frameworks, l'adresse est demandée tout de suite.
  expect(await view.findByLabelText("Agent address")).toBeTruthy();
  expect(view.queryByRole("button", { name: /LangChain/ })).toBeNull();
  await user.type(
    view.getByLabelText("Agent address"),
    "https://agent.example.test/ag-ui",
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.roleDescription).toBe("Connected from AG-UI agent.");
});

test("Create fills in what was left blank, then hands over", async () => {
  const handedOver: string[] = [];
  const { view, user } = await opened((id) => handedOver.push(id));
  const name = await view.findByLabelText("Name");
  await user.type(name, "Expense Review");
  // Enter in the name is Create.
  await act(async () => {
    fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
  });

  expect(await view.findByText("Expense Review is ready")).toBeTruthy();
  expect(creates).toHaveLength(1);
  // Its subtitle says what runs it: the product itself, as the package names it (#24).
  expect(creates[0]).toMatchObject({
    name: "Expense Review",
    title: `Powered by ${appConfig.brand.productName}`,
    visibility: "private",
    endpoint: "",
  });
  // It runs on OpenBot, which the server knows without being told.
  expect(creates[0]).not.toHaveProperty("harness");
  // For a Bot that runs here this is its system prompt, so it has to be something it can act on.
  expect(String(creates[0]?.roleDescription)).toStartWith(
    "You are Expense Review.",
  );

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1800));
  });
  expect(handedOver).toEqual(["agent_new"]);
});

/*
 * Escouade (#184, spec 10 §2) : la fin de création dessine la tête du collègue créé, celle choisie
 * dans la fiche, « a fini », avec son nom accessible. Plus d'orbe d'OpenBot, ni de coche ajoutée à
 * côté : le marqueur « a fini » de la tête (spec 07) la porte.
 */
test("la fin de création dessine la tête choisie, « a fini », sans orbe ni coche ajoutée", async () => {
  const { view, user } = await opened();
  await user.type(await view.findByLabelText("Name"), "Expense Review");
  await user.click(
    view.getByRole("radio", { name: "Face 7 for Expense Review" }),
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));

  await view.findByText("Expense Review is ready");
  expect(creates[0]?.avatarSeed).toBe("tete-07");
  const face = view.getByRole("img", { name: "Expense Review, done" });
  expect(face.getAttribute("data-colleague-state")).toBe("done");
  const drawn = face.querySelector("svg.colleague-face");
  expect(drawn?.getAttribute("width")).toBe("88");
  // La tête choisie : `tete-07` est la seule de sa teinte à cette silhouette (#539).
  const look = colleagueLook("tete-07");
  expect(drawn?.getAttribute("data-look")).toBe(`${look.hue}-${look.shape}`);
  expect(face.querySelector('[data-marker="done"]')).not.toBeNull();
  // Ni orbe, ni coche à côté : la tête est le seul dessin de la fin de création.
  expect(view.baseElement.querySelector(".agent-orb")).toBeNull();
  expect(face.closest('[role="status"]')?.querySelectorAll("svg")).toHaveLength(
    1,
  );
});

test("refuses an empty or unreachable custom endpoint without creating", async () => {
  verdict = { ok: false, reason: "Nothing answered at that address." };
  const { view, user } = await connected("");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Enter your agent's address.")).toBeTruthy();
  expect(dialled).toEqual([]);
  await user.type(
    view.getByLabelText("Agent address"),
    "https://agent.example.com/ag-ui",
  );
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(
    await view.findByText("Nothing answered at that address."),
  ).toBeTruthy();
  expect(creates).toEqual([]);
});

test("checks the connection then creates with its saved name and key", async () => {
  const { view, user } = await connected();
  await user.type(view.getByLabelText(/Key/), "Bearer secret");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await view.findByText("Expense Review is ready");
  expect(dialled).toEqual(["https://agent.example.com/ag-ui"]);
  expect(creates[0]).toMatchObject({
    name: "Expense Review",
    endpoint: "https://agent.example.com/ag-ui",
    auth: { header: "Authorization", value: "Bearer secret" },
  });
  // Escouade : aucun framework n'a été choisi, donc aucun n'est déclaré ni écrit dans le sous-titre.
  expect(creates[0]).not.toHaveProperty("harness");
  expect(String(creates[0]?.title ?? "")).not.toContain("Powered by");
});

test("preserves every entry across back navigation and hosting switches", async () => {
  const { view, user } = await connected();
  await user.type(view.getByLabelText(/Key/), "Bearer secret");
  // Escouade : Retour depuis l'adresse ramène aux détails, l'étape du choix n'existant plus.
  await user.click(view.getByRole("button", { name: "Back" }));
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Expense Review",
  );
  await user.type(view.getByLabelText(/^Instructions/), "Review carefully");
  await user.click(view.getByRole("button", { name: /Public/ }));
  expect(
    (view.getByLabelText(/^Instructions/) as HTMLTextAreaElement).value,
  ).toBe("Review carefully");
  await user.click(
    view.getByRole("button", { name: /^Connect a custom agent/ }),
  );
  expect(
    ((await view.findByLabelText("Agent address")) as HTMLInputElement).value,
  ).toBe("https://agent.example.com/ag-ui");
  expect((view.getByLabelText(/Key/) as HTMLInputElement).value).toBe(
    "Bearer secret",
  );
  await user.click(view.getByRole("button", { name: "Back" }));
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await view.findByText("Expense Review is ready");
  expect(creates[0]).toMatchObject({
    endpoint: "",
    visibility: "public",
    roleDescription: "Review carefully",
  });
  expect(creates[0]).not.toHaveProperty("auth");
});

test("the person's own apps arrive ticked, and the ones left ticked are given once the Bot exists", async () => {
  giveable = [
    {
      key: "composio-gmail",
      displayName: "Gmail",
      logo: null,
      account: "personal",
    },
    {
      key: "notion",
      displayName: "Notion",
      logo: null,
      account: "personal",
    },
    ...ROUTINES_ONLY,
  ];
  const { view, user } = await opened();
  await user.type(await view.findByLabelText("Name"), "Research");
  const gmail = await view.findByRole("checkbox", { name: "Gmail" });
  const notion = view.getByRole("checkbox", { name: "Notion" });
  expect(gmail.getAttribute("aria-checked")).toBe("true");
  expect(notion.getAttribute("aria-checked")).toBe("true");
  expect(view.queryByRole("checkbox", { name: /Routines/ })).toBeNull();
  expect(view.getByText("Always available")).toBeTruthy();
  expect(
    view.getByText("It always uses the account of whoever is asking."),
  ).toBeTruthy();
  await user.click(notion);
  expect(notion.getAttribute("aria-checked")).toBe("false");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Research is ready")).toBeTruthy();
  expect(given).toEqual([
    "/api/plugins/for/agent_new/apps/composio-gmail/give",
  ]);
});

test("a person with no apps to give knows where to get access", async () => {
  const { view } = await opened();
  await view.findByLabelText("Name");
  await settle();
  expect(
    view.getByText(/check Connections or ask your administrator/),
  ).toBeTruthy();
  expect(view.queryByText("Routines")).toBeNull();
});

/** On the details step the sheet opens on, with a name typed. */
async function named(name = "Research") {
  const { view, user } = await opened();
  await user.type(await view.findByLabelText("Name"), name);
  await settle();
  return { view, user };
}

/** The text of the tooltip beside Isolated, opened the way a pointer opens it. */
async function isolatedTooltip(
  view: Awaited<ReturnType<typeof named>>["view"],
  user: Awaited<ReturnType<typeof named>>["user"],
) {
  await user.hover(view.getByRole("button", { name: "What Isolated means" }));
  return (await view.findByText(new RegExp(ISOLATED_EXPLAINED.slice(0, 30))))
    .textContent;
}

test("Isolated is offered with what it means, and a public Bot is told who shares it", async () => {
  const { view, user } = await named();
  const isolated = await view.findByRole("checkbox", { name: "Isolated" });
  expect(isolated.getAttribute("aria-checked")).toBe("false");
  expect(isolated.hasAttribute("data-disabled")).toBe(false);
  expect(await isolatedTooltip(view, user)).toBe(ISOLATED_EXPLAINED);

  await user.unhover(view.getByRole("button", { name: "What Isolated means" }));
  await user.click(view.getByRole("button", { name: /Public/ }));
  expect(await isolatedTooltip(view, user)).toBe(
    `${ISOLATED_EXPLAINED} ${ISOLATED_PUBLIC}`,
  );
});

test("la création publique à services garde la case Isolé et annonce le poste de chacun", async () => {
  const view = draw(
    <NewBotSheet onClose={() => {}} onCreated={() => {}} open />,
    "team",
    true,
  );
  const user = userEvent.setup({ document });
  await user.type(await view.findByLabelText("Name"), "Public");
  await user.click(await view.findByRole("checkbox", { name: "Isolated" }));
  await user.click(view.getByRole("button", { name: /Public/ }));
  const summary = document.getElementById("new-bot-isolated-summary");
  expect(summary?.textContent).toContain(
    "a public Bot works on each person's computer",
  );
  const toggle = view.getByRole("checkbox", { name: "Isolated" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Public is ready")).toBeTruthy();
  expect(creates[0]).toMatchObject({ visibility: "public", isolated: true });
});

test("a ticked Isolated is sent with the Bot, and an unticked one says no", async () => {
  const { view, user } = await named("Research");
  await user.click(await view.findByRole("checkbox", { name: "Isolated" }));
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Research is ready")).toBeTruthy();
  expect(creates[0]).toMatchObject({ name: "Research", isolated: true });

  cleanup();
  creates = [];
  const again = await named("Plain");
  await again.user.click(
    again.view.getByRole("button", { name: "Create Bot" }),
  );
  expect(await again.view.findByText("Plain is ready")).toBeTruthy();
  expect(creates[0]).toMatchObject({ name: "Plain", isolated: false });
});

test("a deployment that cannot make a second computer shows Isolated disabled, and says why", async () => {
  isolationAvailable = false;
  const { view, user } = await named();
  const isolated = await view.findByRole("checkbox", { name: "Isolated" });
  expect(isolated.hasAttribute("data-disabled")).toBe(true);
  expect(view.getByText(ISOLATION_UNAVAILABLE)).toBeTruthy();
  await user.click(isolated);
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await view.findByText("Research is ready");
  expect(creates[0]).toMatchObject({ isolated: false });
});

test("somebody an admin has not allowed sees Isolated disabled, and why", async () => {
  mayIsolate = false;
  const { view } = await named();
  const isolated = await view.findByRole("checkbox", { name: "Isolated" });
  expect(isolated.hasAttribute("data-disabled")).toBe(true);
  expect(await view.findByText(ISOLATION_NOT_ALLOWED)).toBeTruthy();
});

test("custom-agent selection validates the name before advancing", async () => {
  const { view, user } = await opened();
  await user.type(view.getByLabelText("Name"), "   ");
  await user.click(
    view.getByRole("button", { name: /^Connect a custom agent/ }),
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    "Name is required.",
  );
  expect(document.activeElement).toBe(view.getByLabelText("Name"));
  expect(view.queryByLabelText("Agent address")).toBeNull();
  await user.type(view.getByLabelText("Name"), "My Bot");
  await user.click(
    view.getByRole("button", { name: /^Connect a custom agent/ }),
  );
  expect(await view.findByLabelText("Agent address")).toBeTruthy();
});

test("personal Bot creation hides team visibility and isolation controls, with no link to Business", async () => {
  const view = draw(
    <NewBotSheet open onClose={() => {}} onCreated={() => {}} />,
    "personal",
  );
  await view.findByLabelText("Name");
  expect(view.queryByText("Who can see it")).toBeNull();
  expect(view.queryByRole("checkbox", { name: "Isolated" })).toBeNull();
  // Escouade (#84) : plus de lien vers l'édition commerciale de l'amont.
  expect(view.queryByRole("link", { name: /OpenBot for Business/ })).toBeNull();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  const name = view.getByLabelText("Name");
  await user.type(name, "Personal Research");
  await act(async () => {
    fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
  });
  await view.findByText("Personal Research is ready");
  expect(creates).toHaveLength(1);
  expect(creates[0]).toMatchObject({ visibility: "private", isolated: false });
});

/**
 * What the Windows personal install showed: Gmail turned on but not connected, Parallel Search on
 * from the start, and Routines. Only Routines is the person's to give, so the sheet listed only
 * Routines, and the Bot it made came out with all three.
 */
const TURNED_ON = [
  { id: "composio-gmail", title: "Gmail", logo: null },
  { id: "parallel-search", title: "Parallel Search", logo: null },
  { id: "routines", title: "Routines", logo: null },
];
const ROUTINES_ONLY = [
  {
    key: "routines",
    displayName: "Routines",
    logo: null,
    account: "deployment",
  },
];

test("personal: the sheet lists every app that is turned on, with nothing to untick", async () => {
  servers = TURNED_ON;
  giveable = ROUTINES_ONLY;
  const view = draw(
    <NewBotSheet open onClose={() => {}} onCreated={() => {}} />,
    "personal",
  );
  const list = await view.findByRole("list", { name: "Apps it can use" });
  expect(
    Array.from(list.querySelectorAll("li")).map((item) => item.textContent),
  ).toEqual([
    "Gmail",
    "Parallel Search",
    // Routines says what asking for one sounds like, and where they all are.
    "RoutinesAlways availablee.g. “every weekday at 9, send me…”Open Routines",
  ]);
  expect(
    within(list)
      .getByRole("link", { name: "Open Routines" })
      .getAttribute("href"),
  ).toBe("/routines");
  expect(
    view.getByText("Every Bot can use every app you turn on in Connections."),
  ).toBeTruthy();
  expect(view.queryAllByRole("checkbox")).toHaveLength(0);
});

test("team: Routines is always available without an optional grant", async () => {
  servers = TURNED_ON;
  giveable = ROUTINES_ONLY;
  const { view, user } = await opened();
  expect(await view.findByText("Routines")).toBeTruthy();
  expect(view.getByText("Always available")).toBeTruthy();
  expect(view.queryByRole("checkbox", { name: /Routines/ })).toBeNull();
  expect(
    view.getByRole("link", { name: "Open Routines" }).getAttribute("href"),
  ).toBe("/routines");
  expect(view.queryByText("Gmail")).toBeNull();
  expect(view.queryByText("Parallel Search")).toBeNull();
  expect(
    view.getByText(/check Connections or ask your administrator/),
  ).toBeTruthy();
  expect(requested).not.toContain("/api/plugins");
  await user.type(view.getByLabelText("Name"), "Camille");
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  expect(await view.findByText("Camille is ready")).toBeTruthy();
  expect(given).toEqual([]);
});

// Escouade : les treize harnais tiers n'ont plus d'image depuis #21 ; le formulaire n'en propose aucun,
// ni comme bouton, ni comme pastille au-dessus de l'adresse (celle de l'agent qu'on fait déjà tourner,
// en anglais, n'apparaît plus non plus).
test("Escouade : no third-party framework without an image is offered, and no framework chip", async () => {
  const { view } = await customFlow();
  await view.findByLabelText("Agent address");
  for (const name of [
    "LangChain",
    "Claude Agent SDK",
    "Google ADK",
    "Google Antigravity",
    "CrewAI",
    "LlamaIndex",
    "Agno",
    "An agent you already run",
  ]) {
    expect(view.queryByText(name)).toBeNull();
  }
  expect(view.container.textContent).not.toMatch(/Graph/);
});

/*
 * Escouade (#188) : la description d'un collègue IA créé sans consignes est écrite dans la langue de
 * l'interface. Pour un collègue IA intégré, c'est aussi sa consigne système : créé en français, il la
 * lit en français, au vouvoiement. C'est voulu.
 */
test("en français, un collègue IA créé sans consignes a pour description « Vous êtes … »", async () => {
  setLocale("fr");
  try {
    const view = draw(
      <NewBotSheet onClose={() => {}} onCreated={() => {}} open />,
    );
    const name = await view.findByLabelText("Nom");
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(name, "Relecture des notes de frais");
    await act(async () => {
      fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
    });
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]?.roleDescription).toBe(
      "Vous êtes Relecture des notes de frais. Aidez les personnes avec qui vous travaillez, quel que soit le sujet, avec des réponses claires et brèves.",
    );
  } finally {
    setLocale("en");
  }
});

test("en français, un agent externe connecté sans consignes a pour description « Connecté depuis … »", async () => {
  builtInAvailable = false;
  setLocale("fr");
  try {
    const view = draw(
      <NewBotSheet onClose={() => {}} onCreated={() => {}} open />,
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(await view.findByLabelText("Nom"), "Externe");
    await user.click(view.getByRole("button", { name: "Continuer" }));
    await user.type(
      await view.findByLabelText("Adresse de l'agent externe"),
      "https://agent.example.test/ag-ui",
    );
    await user.click(
      view.getByRole("button", { name: "Créer le collègue IA" }),
    );
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]?.roleDescription).toBe(
      "Connecté depuis un agent externe AG-UI.",
    );
  } finally {
    setLocale("en");
  }
});

/*
 * Escouade (#2106) : `maxLength` coupait un collage sans le dire, et la dernière consigne se perdait.
 */
/**
 * Un collage qui remplace le champ. Ici React est chargé avant le DOM, et ne lit la valeur d'un champ
 * qu'au relâchement d'une touche : `user.paste` seul ne lui dirait rien.
 */
function coller(field: HTMLElement, value: string) {
  fireEvent.focusIn(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.keyUp(field);
}

test("un texte trop long reste entier, son excès est dit, et rien n'est créé", async () => {
  const { view, user } = await opened();
  await user.type(view.getByLabelText("Name"), "Nora");
  const field = view.getByLabelText(/^Instructions/) as HTMLTextAreaElement;
  const card = `${"a".repeat(1050)} When in doubt, stop.`;
  coller(field, card);

  expect(field.value).toBe(card);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const described = view.container.ownerDocument.getElementById(
    field.getAttribute("aria-describedby") ?? "",
  );
  expect(described?.textContent).toBe(
    "Too long by 71 characters. Shorten it: 1,000 at most.",
  );

  // Le champ a grandi : sa phrase, dessous, doit venir à l'écran.
  const shown = mock(() => {});
  if (described) described.scrollIntoView = shown;
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await settle();
  expect(creates).toEqual([]);
  expect(view.container.ownerDocument.activeElement).toBe(field);
  expect(shown).toHaveBeenCalledTimes(1);
  // Le chemin de l'agent externe s'arrête au même champ.
  await user.click(
    view.getByRole("button", { name: /^Connect a custom agent/ }),
  );
  expect(view.queryByLabelText("Agent address")).toBeNull();

  // À la limite exacte, tout redevient normal, et le texte part en entier.
  const fits = card.slice(71);
  coller(field, fits);
  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(field.hasAttribute("aria-describedby")).toBe(false);
  await user.click(view.getByRole("button", { name: "Create Bot" }));
  await waitFor(() => expect(creates).toHaveLength(1));
  expect(creates[0]?.roleDescription).toBe(fits);
});

test("un nom trop long reste entier, et Entrée ne crée rien", async () => {
  const { view } = await opened();
  const name = view.getByLabelText("Name") as HTMLInputElement;
  coller(name, "n".repeat(81));
  expect(name.value).toHaveLength(81);
  expect(
    view.getByText("Too long by 1 character. Shorten it: 80 at most.").id,
  ).toBe(name.getAttribute("aria-describedby") ?? "");
  await act(async () => {
    fireEvent.keyDown(name, { key: "Enter", keyCode: 13 });
  });
  await settle();
  expect(creates).toEqual([]);
});

test("le lecteur d'écran entend l'excès une fois, dans une région déjà là", async () => {
  const { view, user } = await opened();
  const field = view.getByLabelText(/^Instructions/);
  const region = field.parentElement?.querySelector("[aria-live=polite]");
  expect(region?.textContent).toBe("");
  coller(field, "a".repeat(1001));
  expect(region?.textContent).toBe("Text too long.");
  await user.type(field, "b");
  // Le même nœud, le même texte : rien de nouveau à lire à chaque frappe.
  expect(field.parentElement?.querySelector("[aria-live=polite]")).toBe(
    region ?? null,
  );
  expect(region?.textContent).toBe("Text too long.");
});
