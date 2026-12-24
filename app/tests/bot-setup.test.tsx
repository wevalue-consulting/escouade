import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { KEY_FROM_OPENBOT } from "@/components/agents/callback-token-panel";
import { SetupSections } from "@/components/bot-profile/setup";
import {
  ISOLATED_EXPLAINED,
  ISOLATED_MAKING_PUBLIC,
  ISOLATED_PUBLIC_SHARES_LOGINS,
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
  ISOLATION_WITHDRAWN,
} from "@/lib/agents/isolation";
import { agentQueryOptions } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import type { AgentProfileStore } from "../../server/src/agents/profile-store";
import type { AgentProfile } from "../../server/src/agents/profile-types";
import { createAgentRoutes } from "../../server/src/agents/routes";
import { TraceRefuseeError } from "../../server/src/trace-obligatoire";
import { settleReactWork } from "./settle-react-work";

/**
 * Editing a Bot that runs on this deployment's own Bot, from its Setup page.
 *
 * A coworker created as "Built in" on a deployment with a managed Bot is stored pointing at that
 * Bot's address, and the profile publishes it, with `builtIn` beside it so a screen can tell. The
 * Connection section already reads that flag and does not show "an internal address they never
 * typed". The General section did not: every in-place edit sent the whole profile back, endpoint
 * included, and `PATCH /api/agents/:id` checks an endpoint it is sent the way it checks one a person
 * typed. `scripts/start.sh` points the managed Bot at `http://localhost:4201/ag-ui`, which that check
 * refuses unless private hosts are opened, so on that deployment a built-in coworker could not be
 * renamed, retitled, redescribed or made public at all.
 *
 * The routes are the server's own, mounted behind `fetch` the way `agent-api-path.test.ts` mounts
 * them, so the refusal is the real one. The Setup sections are drawn in a router of one route, as
 * the Bot's Setup page draws them.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** What `scripts/start.sh` sets `MANAGED_AGENT_AG_UI_URL` to. */
const MANAGED = "http://localhost:4201/ag-ui";
/** The harness OpenBot Desktop runs for the personal starter, as `PICKED_HARNESS_URL` names it. */
const PICKED = "http://agent-harness:4212";

const actor: { id: string; email: string; role: "user" | "admin" } = {
  id: "owner",
  email: "owner@example.test",
  role: "user",
};

/** Every update the store was asked to make, as the route parsed it. */
let updates: Record<string, unknown>[] = [];
/** Whether this person holds "Isolated Bots", as `/api/admin/enterprise/me` answers. */
let mayIsolate = true;

beforeEach(() => {
  updates = [];
  mayIsolate = true;
  // Escouade (#704) : un essai peut ouvrir la fiche en administrateur ; les autres la lisent en propriétaire.
  actor.role = "user";
});

/** The switches as they apply to the person, in the shape the enterprise route answers. */
function me() {
  return Response.json({
    capabilities: { isolatedComputers: mayIsolate },
    enforced: true,
  });
}

function serve(
  endpoint: string,
  ownerUserId = actor.id,
  options: {
    isolated?: boolean;
    servicesEnabled?: boolean;
    published?: boolean;
    publicationList?: () => Promise<Response>;
    isolationAvailable?: boolean;
    visibility?: AgentProfile["visibility"];
    instructions?: string;
    title?: string;
    systemOwned?: boolean;
    catalogue?: AgentProfile["catalogue"];
    /** Combien d'écritures le registre d'audit refuse d'abord, comme un registre en panne. */
    refusals?: number;
  } = {},
) {
  let profile: AgentProfile = {
    id: "expenses",
    name: "Expenses",
    title: options.title ?? "Finance Operations",
    roleDescription: "Review receipts.",
    avatarSeed: "expenses",
    ownerUserId,
    visibility:
      options.visibility ?? (ownerUserId === actor.id ? "private" : "public"),
    systemOwned: options.systemOwned ?? false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: options.isolated ?? false,
    published: options.published ?? false,
    ...(options.instructions === undefined
      ? {}
      : { instructions: options.instructions }),
    ...(options.catalogue
      ? { catalogue: options.catalogue, rangCatalogue: 0 }
      : {}),
  };
  let refusals = options.refusals ?? 0;
  const store = {
    get: async () => profile,
    update: async (_actor: unknown, _id: string, value: object) => {
      if (refusals > 0) {
        refusals -= 1;
        throw new TraceRefuseeError(
          "agent.updated",
          new Error("registre indisponible"),
        );
      }
      updates.push({ ...value });
      const { endpoint: moved, ...rest } = value as { endpoint?: string };
      profile = { ...profile, ...rest, endpoint: moved ?? profile.endpoint };
      return profile;
    },
  } as unknown as AgentProfileStore;
  const auth: Parameters<typeof createAgentRoutes>[1] = async (
    context,
    next,
  ) => {
    context.set("actor", actor);
    await next();
  };
  // Private hosts closed, as on a deployment that did not open them, and the managed Bot named.
  const routes = createAgentRoutes(
    store,
    auth,
    false,
    undefined,
    new Set(),
    undefined,
    true,
    MANAGED,
    undefined,
    // The addresses this deployment runs, as app.ts names them from its configuration.
    { token: "deployment-token", endpoints: [MANAGED, PICKED] },
    {
      available: options.isolationAvailable ?? true,
      servicesEnabled: options.servicesEnabled,
    },
  );
  globalThis.fetch = Object.assign(
    async (
      path: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      if (path === "/api/admin/enterprise/me") return me();
      if (path === "/api/team-bots")
        return (
          options.publicationList?.() ??
          Response.json({
            teamBots: options.published ? [{ id: profile.id }] : [],
            publishable: [],
          })
        );
      if (path === "/api/capabilities") {
        return Response.json({
          edition: "team",
          servicesEnabled: options.servicesEnabled ?? false,
        });
      }
      if (typeof path !== "string" || !path.startsWith("/api/agents/")) {
        throw new Error(`unexpected ${String(path)}`);
      }
      return routes.request(
        new Request(
          `http://openbot.test${path.slice("/api/agents".length)}`,
          init,
        ),
      );
    },
    { preconnect: originalFetch.preconnect },
  );
}

/** Loads the profile through the real route, as the Setup page does, then draws its sections. */
function Setup() {
  const agent = useQuery(agentQueryOptions("expenses"));
  return agent.data ? <SetupSections agent={agent.data} /> : null;
}

function draw(edition?: "team" | "personal") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (edition)
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      localEvaluation: false,
      edition,
    });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: Setup }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function rename(view: ReturnType<typeof draw>, to: string) {
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(await view.findByRole("button", { name: /^Name/ }));
  const field = await view.findByDisplayValue("Expenses");
  await user.clear(field);
  await user.type(field, to);
  await user.click(view.getByRole("button", { name: "Save" }));
}

test("the personal edition's Setup has no Visibility or Isolated: one person, one computer", async () => {
  serve(MANAGED);
  const view = draw("personal");
  expect(await view.findByRole("button", { name: /^Name/ })).toBeTruthy();
  // Escouade (#84) : plus de lien vers l'édition commerciale de l'amont.
  expect(view.queryByRole("link", { name: /OpenBot for Business/ })).toBeNull();
  expect(view.queryByText("Visibility")).toBeNull();
  expect(view.queryByText("Isolated")).toBeNull();
});

/*
 * The starter Bot's header shows what it does, so what it does is a sentence for the person and
 * its instructions are their own row, labelled as instructions and saved on their own.
 */
test("the starter Bot's Setup edits its instructions apart from what it does", async () => {
  const instructions =
    "You are a personal assistant for one person. Be clear and brief.";
  serve(PICKED, actor.id, { instructions });
  const view = draw("personal");
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  const described = await view.findByRole("button", { name: /^What it does/ });
  expect(described.textContent).toContain("Review receipts.");
  expect(described.textContent).not.toContain("You are");
  const instructed = view.getByRole("button", { name: /^Instructions/ });
  expect(instructed.textContent).toContain(instructions);

  await user.click(instructed);
  const field = await view.findByDisplayValue(instructions);
  await user.type(field, " I live in Berlin.");
  await user.click(view.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({
    roleDescription: "Review receipts.",
    instructions: `${instructions} I live in Berlin.`,
  });
});

test("a Bot whose instructions are what it does has no separate Instructions row", async () => {
  serve(MANAGED);
  const view = draw("personal");
  expect(
    await view.findByRole("button", { name: /^What it does/ }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: /^Instructions/ })).toBeNull();

  await rename(view, "Receipts");
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).not.toHaveProperty("instructions");
});

test("a built-in coworker can be renamed on a deployment whose own Bot lives on localhost", async () => {
  serve(MANAGED);
  const view = draw();

  await rename(view, "Receipts");

  // Settled one way or the other: saved, or refused with a sentence under the field.
  await waitFor(() =>
    expect(updates.length + view.queryAllByRole("alert").length).toBe(1),
  );
  expect(view.queryByRole("alert")?.textContent ?? null).toBeNull();
  expect(updates[0]).toMatchObject({ name: "Receipts" });
  // The managed address is left where the store keeps it, not sent back as if somebody typed it.
  expect(updates[0]?.endpoint).toBeUndefined();
});

test("a coworker somebody hosts keeps its own endpoint when it is renamed", async () => {
  serve("https://agents.example.test/ag-ui");
  const view = draw();

  await rename(view, "Receipts");

  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({
    name: "Receipts",
    endpoint: "https://agents.example.test/ag-ui",
  });
});

test("a Bot on the harness OpenBot runs says it can use its tools, and offers no key to make", async () => {
  serve(PICKED);
  const view = draw("personal");

  expect(await view.findByText(KEY_FROM_OPENBOT)).toBeTruthy();
  expect(view.queryByText(/can't use tools/)).toBeNull();
  expect(view.queryByRole("button", { name: "Generate key" })).toBeNull();
});

test("a Bot somebody hosts is still offered a key for its tools", async () => {
  serve("https://agents.example.test/ag-ui");
  const view = draw("personal");

  expect(
    await view.findByText(
      "This Bot has no key yet. It can talk but can't use tools. Generate a key and add it to your agent's configuration.",
    ),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Generate key" })).toBeTruthy();
});

test("someone who cannot manage the Bot reads its setup but cannot open an editor", async () => {
  serve(MANAGED, "someone-else");
  const view = draw();

  expect(await view.findByText("Expenses")).toBeTruthy();
  expect(view.queryByRole("button", { name: /^Name/ })).toBeNull();
});

/** The Isolated row's switch, found by the row's own title. */
async function isolatedSwitch(view: ReturnType<typeof draw>) {
  return view.findByRole("switch", { name: "Isolated" });
}

test("the Isolated row gives a Bot a computer of its own through the real route", async () => {
  serve(MANAGED);
  const view = draw();
  const toggle = await isolatedSwitch(view);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    view.getByText("Runs on your computer, alongside your other Bots."),
  ).toBeTruthy();

  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(toggle);

  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({ isolated: true });

  // Read back through the route, as the page does on its next load: on, and in effect.
  cleanup();
  const reloaded = draw();
  expect(await reloaded.findByText(ISOLATED_EXPLAINED)).toBeTruthy();
  expect((await isolatedSwitch(reloaded)).getAttribute("aria-checked")).toBe(
    "true",
  );
});

test("an isolated Bot's Visibility row says, before it is made public and while it is, that everyone who uses it shares its computer", async () => {
  serve(MANAGED, actor.id, { isolated: true });
  const view = draw();
  expect(
    await view.findByText(
      `Only you can see it and start conversations with it. ${ISOLATED_MAKING_PUBLIC}`,
    ),
  ).toBeTruthy();
  cleanup();

  serve(MANAGED, actor.id, { isolated: true, visibility: "public" });
  const shared = draw();
  expect(
    await shared.findByText(
      `Everyone on ${PRODUCT} can find and use it. ${ISOLATED_PUBLIC_SHARES_LOGINS}`,
    ),
  ).toBeTruthy();
  cleanup();

  // A Bot on its person's computer has nothing of its own to share, so nothing more is said.
  serve(MANAGED, actor.id, { visibility: "public" });
  const plain = draw();
  expect(
    await plain.findByText(`Everyone on ${PRODUCT} can find and use it.`),
  ).toBeTruthy();
});

test.each([
  { visibility: "public" as const, published: false },
  { visibility: "private" as const, published: true },
])(
  "sur une instance à services, le réglage coché explique le poste de chacun (%o)",
  async (profil) => {
    serve(MANAGED, actor.id, {
      ...profil,
      isolated: true,
      servicesEnabled: true,
    });
    const view = draw();
    expect(
      await view.findByText(
        /Isolated stays selected.*works on each person's computer/,
      ),
    ).toBeTruthy();
    expect((await isolatedSwitch(view)).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(
      view.queryByText(ISOLATED_PUBLIC_SHARES_LOGINS, { exact: false }),
    ).toBeNull();
    expect(updates).toEqual([]);
  },
);

test("#690 : avant chaque changement de la case, le propriétaire lit qui gardera les outils du poste", async () => {
  serve(MANAGED, actor.id, {
    published: true,
    servicesEnabled: true,
    isolated: true,
  });
  const view = draw();
  const toggle = await isolatedSwitch(view);
  const description = () =>
    document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
      ?.textContent ?? "";
  await waitFor(() => {
    expect(description()).toContain(
      "If you turn this off, people this Bot is published to will still be able to chat with it.",
    );
    expect(description()).toContain(
      "Only its owner and admins will keep their own computer tools.",
    );
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(updates).toEqual([]);

  const user = userEvent.setup({ document });
  await user.click(toggle);
  await waitFor(() => {
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(description()).toContain(
      "Members of the publication can chat with this Bot.",
    );
    expect(description()).toContain(
      "Only its owner and admins can use their own computer tools.",
    );
    expect(description()).toContain(
      "Turn this on so each member can use their own computer tools.",
    );
  });
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({ isolated: false });
});

test.each([
  { published: false, servicesEnabled: true },
  { published: true, servicesEnabled: false },
])(
  "#690 : le profil privé non publié ou historique garde son explication (%o)",
  async (options) => {
    serve(MANAGED, actor.id, { ...options, isolated: false });
    const view = draw();
    const toggle = await isolatedSwitch(view);
    await waitFor(() =>
      expect(
        document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBe("Runs on your computer, alongside your other Bots."),
    );
    await userEvent.setup({ document }).click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(
      document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(ISOLATED_EXPLAINED);
  },
);

test("#690 : une publication en chargement ou en erreur garde une explication conditionnelle", async () => {
  let refuse!: (response: Response) => void;
  const attente = new Promise<Response>((resolve) => {
    refuse = resolve;
  });
  serve(MANAGED, actor.id, {
    servicesEnabled: true,
    publicationList: () => attente,
  });
  const view = draw();
  const toggle = await isolatedSwitch(view);
  const condition =
    /If this Bot is published, people it is published to can use their own computer tools when Isolated is on/;
  await view.findByText(condition);
  await act(async () => {
    refuse(new Response(null, { status: 503 }));
    await attente;
  });
  expect(
    document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
      ?.textContent,
  ).toMatch(condition);
  expect(updates).toEqual([]);
});

/*
 * Escouade (#704) : sur une instance à services, un administrateur ouvre la fiche du collègue IA
 * privé et publié d'une autre personne. Il a la même case que le propriétaire, et lit avant chaque
 * changement ce que font ses deux positions. La fiche nomme le propriétaire et les administrateurs,
 * jamais « vous » ni « vos autres collègues IA » pour un collègue IA qui n'est pas le sien. Les
 * descriptions sont épinglées en entier, dans les deux langues.
 */
const POSITIONS_POUR_L_ADMINISTRATEUR = {
  en: {
    switch: "Isolated",
    checked:
      "Isolated stays selected. On this deployment with services, a public or published Bot works on each person's computer. If you turn this off, people this Bot is published to will still be able to chat with it. Only its owner and admins will keep their own computer tools.",
    unchecked:
      "Runs on the computer of whoever is using it. Members of the publication can chat with this Bot. Only its owner and admins can use their own computer tools. Turn this on so each member can use their own computer tools.",
  },
  fr: {
    switch: "Isolé",
    checked:
      "Le réglage « Isolé » reste coché. Sur cette instance à services, un collègue IA public ou publié travaille sur l'ordinateur de chaque personne. Si vous décochez cette case, les personnes admises à la publication pourront toujours discuter avec ce collègue IA. Seuls son propriétaire et les administrateurs garderont les outils de leur propre ordinateur.",
    unchecked:
      "Ouvre les pages et les fichiers sur l'ordinateur qu'Escouade gère pour la personne qui l'utilise. Les personnes admises à la publication peuvent discuter avec ce collègue IA. Seuls son propriétaire et les administrateurs ont accès aux outils de leur ordinateur. Cochez cette case pour que chaque membre puisse utiliser les outils de son propre ordinateur.",
  },
};

test.each(["en", "fr"] as const)(
  "#704 : l'administrateur qui modifie le collègue IA privé et publié d'une autre personne lit les deux positions de la case (%s)",
  async (langue) => {
    const attendu = POSITIONS_POUR_L_ADMINISTRATEUR[langue];
    actor.role = "admin";
    setLocale(langue);
    try {
      serve(MANAGED, "someone-else", {
        visibility: "private",
        published: true,
        servicesEnabled: true,
        isolated: true,
      });
      const view = draw();
      const toggle = await view.findByRole("switch", { name: attendu.switch });
      const description = () =>
        document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
          ?.textContent ?? "";
      expect(toggle.hasAttribute("data-disabled")).toBe(false);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      await waitFor(() => expect(description()).toBe(attendu.checked));
      expect(updates).toEqual([]);

      const user = userEvent.setup({ document });
      await user.click(toggle);
      await waitFor(() =>
        expect(toggle.getAttribute("aria-checked")).toBe("false"),
      );
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({ isolated: false });
      await waitFor(() => expect(description()).toBe(attendu.unchecked));

      // Recochée par l'administrateur : le réglage garde ses droits, et l'explication suit.
      await user.click(toggle);
      await waitFor(() =>
        expect(toggle.getAttribute("aria-checked")).toBe("true"),
      );
      expect(updates).toHaveLength(2);
      expect(updates[1]).toMatchObject({ isolated: true });
      await waitFor(() => expect(description()).toBe(attendu.checked));
    } finally {
      setLocale("en");
    }
  },
);

test("#704 : une publication que l'administrateur ne peut pas lire garde une explication conditionnelle, sans « votre ordinateur »", async () => {
  actor.role = "admin";
  serve(MANAGED, "someone-else", {
    visibility: "private",
    servicesEnabled: true,
    publicationList: async () => new Response(null, { status: 503 }),
  });
  const view = draw();
  const toggle = await isolatedSwitch(view);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.hasAttribute("data-disabled")).toBe(false);
  await waitFor(() =>
    expect(
      document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(
      "Runs on the computer of whoever is using it. If this Bot is published, people it is published to can use their own computer tools when Isolated is on. When it is off, only the owner and admins keep those tools. Other members can still chat with the Bot.",
    ),
  );
  expect(updates).toEqual([]);
});

/*
 * Escouade (#705) : le registre d'audit refuse la première écriture, par la vraie route (503
 * `audit.write_failed`). L'alerte annonce l'échec à son apparition ; la personne quitte la case au
 * clavier, y revient, et sa description accessible dit l'explication puis l'erreur. La nouvelle
 * tentative, réussie, garde l'explication et efface l'erreur.
 */
test("#705 : au retour au clavier, la case dit l'explication et l'échec, puis l'explication seule après la réussite", async () => {
  const refus =
    "This change wasn't made because the audit trail couldn't record it. Try again in a moment, or tell an administrator if it happens again.";
  // `journaliserLeRefus` écrit le refus au journal du serveur : rien à lire ici.
  const journal = spyOn(console, "error").mockImplementation(() => {});
  try {
    serve(MANAGED, actor.id, {
      published: true,
      servicesEnabled: true,
      isolated: true,
      refusals: 1,
    });
    const view = draw();
    const user = userEvent.setup({ document });
    const toggle = await isolatedSwitch(view);
    const explanation = () =>
      document.getElementById("isolation-effect-expenses")?.textContent ?? "";
    await waitFor(() =>
      expect(explanation()).toContain(
        "If you turn this off, people this Bot is published to will still be able to chat with it.",
      ),
    );
    const before = explanation();
    expect(
      view.getByRole("switch", { name: "Isolated", description: before }),
    ).toBe(toggle);

    act(() => toggle.focus());
    await user.keyboard(" ");

    // L'échec : l'alerte, la case inchangée, et l'explication toujours affichée.
    expect((await view.findByRole("alert")).textContent).toBe(refus);
    await waitFor(() =>
      expect(toggle.hasAttribute("data-disabled")).toBe(false),
    );
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(updates).toEqual([]);
    expect(explanation()).toBe(before);
    expect(view.getByText(refus)).toBeTruthy();

    // La personne quitte la case au clavier, puis y revient.
    await user.tab({ shift: true });
    expect(document.activeElement).not.toBe(toggle);
    await user.tab();
    expect(document.activeElement).toBe(toggle);
    expect(
      view.getByRole("switch", {
        name: "Isolated",
        description: `${before} ${refus}`,
      }),
    ).toBe(toggle);

    // La nouvelle tentative réussit : l'explication reste, l'erreur s'en va.
    await user.keyboard(" ");
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ isolated: false });
    await waitFor(() =>
      expect(explanation()).toContain(
        "Members of the publication can chat with this Bot.",
      ),
    );
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByText(refus)).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(
      view.getByRole("switch", {
        name: "Isolated",
        description: explanation(),
      }),
    ).toBe(toggle);
    expect(toggle.getAttribute("aria-describedby")).toBe(
      "isolation-effect-expenses",
    );
  } finally {
    journal.mockRestore();
  }
});

test("l'écran de visibilité annonce le poste de chacun avant de rendre public un collègue IA isolé", async () => {
  serve(MANAGED, actor.id, { isolated: true, servicesEnabled: true });
  const view = draw();
  expect(
    await view.findByText(
      /Only you can see it.*a public Bot works on each person's computer/,
    ),
  ).toBeTruthy();
  expect((await isolatedSwitch(view)).getAttribute("aria-checked")).toBe(
    "true",
  );
});

test("other edits leave Isolated alone", async () => {
  serve(MANAGED, actor.id, { isolated: true });
  const view = draw();
  await rename(view, "Receipts");
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).not.toHaveProperty("isolated");
});

test("a deployment that cannot make a second computer shows the row disabled, and says why", async () => {
  serve(MANAGED, actor.id, { isolationAvailable: false });
  const view = draw();
  const toggle = await isolatedSwitch(view);
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
  expect(view.getByText(ISOLATION_UNAVAILABLE)).toBeTruthy();
});

test("somebody an admin has not allowed sees the row disabled, and why", async () => {
  mayIsolate = false;
  serve(MANAGED);
  const view = draw();
  expect(await view.findByText(ISOLATION_NOT_ALLOWED)).toBeTruthy();
  expect((await isolatedSwitch(view)).hasAttribute("data-disabled")).toBe(true);
});

/**
 * An isolated Bot whose owner's switch an administrator withdrew.
 *
 * The server decides this from the owner's switch as it is now (`isolated-bots.integration.test.ts`
 * pins that it answers `isolationOffReason: "admin"`); this serves that answer, in the route's own
 * shape, so the row can be held to what it says about it. The routes cannot be mounted here for it:
 * the verdict needs the enterprise controls, which need a database.
 */
test("an isolated Bot whose owner lost the switch says the admin turned it off, and can still be turned off", async () => {
  mayIsolate = false;
  let agent = {
    id: "expenses",
    name: "Expenses",
    title: "Finance Operations",
    roleDescription: "Review receipts.",
    avatarSeed: "expenses",
    visibility: "private",
    hidden: false,
    pinned: false,
    systemOwned: false,
    endpoint: MANAGED,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: true,
    canManage: true,
    mine: true,
    assignedToMe: false,
    builtIn: true,
    isolationActive: false,
    isolationOffReason: "admin" as "admin" | null,
  };
  globalThis.fetch = Object.assign(
    async (
      path: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      if (path === "/api/admin/enterprise/me") return me();
      if (path === "/api/agents/capabilities") {
        return Response.json({
          capabilities: { builtInAvailable: true, isolationAvailable: true },
        });
      }
      if (path === "/api/agents/expenses" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        updates.push(body);
        agent = {
          ...agent,
          isolated: body.isolated,
          isolationOffReason: null,
        };
        return Response.json({ agent });
      }
      if (path === "/api/agents/expenses") return Response.json({ agent });
      throw new Error(`unexpected ${String(path)}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = draw();

  expect(await view.findByText(ISOLATION_WITHDRAWN)).toBeTruthy();
  const toggle = await isolatedSwitch(view);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.hasAttribute("data-disabled")).toBe(false);

  const user = userEvent.setup({ document: view.baseElement.ownerDocument });
  await user.click(toggle);
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({ isolated: false });
});

/*
 * The starter's subtitle reads the new wording wherever it is drawn, and stays stored as seeded:
 * the Bot is told the stored subtitle. Every in-place edit sends the whole profile back, so the
 * shown wording must never be what goes back unless the person rewrote it.
 */
test("the starter's subtitle shows the new wording, and an edit sends back the stored one", async () => {
  const stored = "Everyday life. Powered by LangChain (LangGraph).";
  const shown =
    "Everyday life agent. (powered by a LangChain agent; you can bring your own agent from any stack.)";
  serve(PICKED, actor.id, { title: stored });
  const view = draw("personal");
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  const titled = await view.findByRole("button", { name: /^Title/ });
  expect(titled.textContent).toContain(shown);
  expect(titled.textContent).not.toContain("LangGraph");

  // Another field's edit carries the subtitle as stored.
  await rename(view, "Assistant");
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({ name: "Assistant", title: stored });

  // The subtitle's own dialog shows the new wording; saved unchanged, it stays as stored.
  await user.click(view.getByRole("button", { name: /^Title/ }));
  await view.findByDisplayValue(shown);
  await user.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updates).toHaveLength(2));
  expect(updates[1]).toMatchObject({ title: stored });
});

/*
 * Escouade (#98, spec 02 §4) : un collègue installé depuis le catalogue a ses consignes en deux
 * couches, chacune sa rangée. Celles de la fiche, qu'une mise à jour peut remplacer ; celles que
 * l'administration ajoute, qu'aucune mise à jour ne touche. Chaque rangée n'envoie que la sienne.
 */
const CATALOGUE = {
  entryId: "veille",
  version: 1,
  ficheInstructions: "Cherche sur le web public.",
  addedInstructions: "",
};

test("#98 : a Bot from the catalogue edits its entry's instructions and its added ones apart", async () => {
  serve(MANAGED, actor.id, { catalogue: CATALOGUE });
  const view = draw();
  const user = userEvent.setup({ document: view.baseElement.ownerDocument });

  const fiche = await view.findByRole("button", {
    name: /^Entry instructions/,
  });
  expect(fiche.textContent).toContain("Cherche sur le web public.");
  const ajoutees = view.getByRole("button", { name: /^Added instructions/ });
  expect(ajoutees.textContent).toContain(
    "None. They add to the entry's and take precedence over them.",
  );

  await user.click(ajoutees);
  await user.type(
    await view.findByRole("textbox", { name: "Added instructions" }),
    "Cite toujours la date.",
  );
  await user.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(updates).toHaveLength(1));
  expect(updates[0]).toMatchObject({
    addedInstructions: "Cite toujours la date.",
  });
  expect(updates[0]).not.toHaveProperty("ficheInstructions");

  // Another edit sends neither layer back.
  await rename(view, "Receipts");
  await waitFor(() => expect(updates).toHaveLength(2));
  expect(updates[1]).not.toHaveProperty("ficheInstructions");
  expect(updates[1]).not.toHaveProperty("addedInstructions");
  expect(updates[1]).not.toHaveProperty("rangCatalogue");
  expect(updates[1]).toMatchObject({ name: "Receipts" });
});

test("#98 : a Bot that isn't from the catalogue has no instruction layers", async () => {
  serve(MANAGED);
  const view = draw();
  await view.findByRole("button", { name: /^Name/ });
  expect(
    view.queryByRole("button", { name: /^Entry instructions/ }),
  ).toBeNull();
  expect(
    view.queryByRole("button", { name: /^Added instructions/ }),
  ).toBeNull();
});

test("un collègue IA fourni avec le produit : l'ordinateur est celui du produit, sans réglage « Désactivé » (#2108)", async () => {
  setLocale("fr");
  try {
    serve(MANAGED, "someone-else", { systemOwned: true });
    const view = draw();

    expect(
      await view.findByText(
        "Il ouvre les pages et les fichiers sur un ordinateur géré par Escouade.",
      ),
    ).toBeTruthy();
    expect(view.getByText("Ordinateur utilisé")).toBeTruthy();
    expect(view.getByText("Fourni avec Escouade")).toBeTruthy();
    // Rien ne laisse croire à un poste personnel, ni à une protection coupée.
    expect(view.container.textContent).not.toMatch(
      /ordinateur de la personne|votre ordinateur|Isolé|Désactivé/,
    );
  } finally {
    setLocale("en");
  }
});
