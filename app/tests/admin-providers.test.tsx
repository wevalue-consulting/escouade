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
import { modeleVerifie } from "@openbot/shared/modeles-verifies";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ModelUsageSummary } from "@/lib/enterprise/queries";
import { setLocale } from "@/lib/i18n";
import type { LieuxDesModeles, ModelSource } from "@/lib/models/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/*
 * Admin, Providers and Permissions: the pages Enterprise controls was split into. The server is
 * faked at the fetch boundary with the shapes `GET /api/admin/enterprise` and
 * `GET /api/models/available` answer with, and the writes are the enterprise routes' own. Marks
 * resolve as the app resolves them, from the files vendored in `shared/marks`.
 */
mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));

// After the stub: a static import is hoisted and would load the real marks module first.
const { allowedSummary, MODEL_NAME_MAX_LENGTH, MODEL_NAME_PATTERN } =
  await import("@/components/admin/controls/model-sections");

/** Escouade (#352) : how the "Another model" field's error begins. */
const NOT_A_MODEL = "Error: this doesn't name a model.";
const TOO_LONG = "Error: this name is too long.";
const { Route: EnterpriseRoute } = await import(
  "@/routes/_authed/admin/enterprise"
);
const { PermissionsPage } = await import("@/routes/_authed/admin/permissions");
const { ProvidersPage } = await import("@/routes/_authed/admin/providers");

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

let settings: Record<string, unknown>;
/** Who serves the models; the allowlist prefix stays `openai` whatever this is. */
let source: ModelSource;
/** One person (`all`) or a team whose admin allows models (`allowed`). */
let exposure: "all" | "allowed";
const writes: { path: string; body: unknown }[] = [];
/** Escouade (#29) : les réglages que la configuration fixe. */
let fixedSettings: string[] = [];
/** Escouade (#589) : où chaque modèle est servi, comme `GET /api/models/lieux` le dit. */
let lieux: LieuxDesModeles;
/** Escouade (#1422) : les modèles que liste le fournisseur, et les lignes de l'utilisation. */
const MODELES_LISTES = [
  {
    id: "gpt-6-sol",
    label: "GPT-6 Sol",
    vendor: "openai",
    efforts: ["low", "medium", "high"],
  },
  {
    id: "gpt-5.6-terra",
    label: "GPT-5.6 Terra",
    vendor: "openai",
    efforts: ["none", "low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
  },
  { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
];
let modelesListes: Record<string, unknown>[];
let utilisation: ModelUsageSummary[];
const OPENAI_HORS_UE = {
  lieu: "hors-ue",
  hote: "api.openai.com",
  origine: "produit",
  fournisseur: "OpenAI",
  admis: true,
} as const;
const INCONNU = { lieu: "inconnu", hote: null, origine: null } as const;

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if ((init?.method ?? "GET") === "PUT") {
      const body = JSON.parse(String(init?.body));
      writes.push({ path, body });
      const key = path.split("/").pop() as string;
      settings = { ...settings, [key]: body.value };
      return Response.json({ key, value: body.value });
    }
    if (path === "/api/admin/enterprise")
      return Response.json({
        capabilities: [
          {
            capability: "useBots",
            title: "Use Bots",
            description: "Talk to Bots and let them run work.",
            default: true,
            organization: null,
            roles: {},
            groups: {},
          },
        ],
        settings,
        fixedSettings,
        groups: [],
        network: [],
        defaultDestinations: [],
        mcpServers: [],
        builtInModel: "openai/gpt-5.6-terra",
        scim: {
          configured: false,
          connectionId: "directory",
          baseUrl: null,
          rotating: false,
        },
        otel: { configured: false },
        actionRecordRetentionDays: 90,
      });
    if (path === "/api/models/available")
      return Response.json({
        provider: "openai",
        source,
        exposure,
        default: "gpt-5.6-terra",
        listed: true,
        models: modelesListes,
      });
    if (path.startsWith("/api/admin/enterprise/models/usage"))
      return Response.json({ days: 30, summary: utilisation, recent: [] });
    if (path === "/api/models/lieux") return Response.json(lieux);
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  settings = {
    ssoRequired: false,
    actionRecording: false,
    inactiveComputerDays: 30,
    modelAllowlist: { enabled: true, models: ["openai/gpt-5.6-terra"] },
    mcpAllowlist: { enabled: false, servers: [] },
    proactiveDailyRuns: 24,
    modelSelection: false,
  };
  source = "openai";
  exposure = "allowed";
  fixedSettings = [];
  modelesListes = MODELES_LISTES;
  utilisation = [];
  lieux = {
    exigeUe: false,
    usages: [
      {
        usage: "conversations",
        variable: "OPENAI_BASE_URL",
        ...OPENAI_HORS_UE,
      },
    ],
    parFournisseur: {
      openai: OPENAI_HORS_UE,
      anthropic: { ...INCONNU, admis: true },
    },
    inconnu: { ...INCONNU, admis: true },
  };
  queryClient.clear();
  serving();
});

async function draw(page: () => React.ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a team's admin allows the models people pick, with no separate switch", async () => {
  const view = await draw(ProvidersPage);
  expect(await view.findByText("OpenAI")).toBeTruthy();
  expect(
    await view.findByText("Default gpt-5.6-terra · 3 models listed"),
  ).toBeTruthy();
  // What is allowed says it: one listed model allowed, and no on/off switch beside it.
  expect(await view.findByText("1 model allowed")).toBeTruthy();
  expect(
    view.queryByRole("switch", { name: "Let people choose a model" }),
  ).toBeNull();
  expect(view.getByRole("button", { name: /Allowed models/ })).toBeTruthy();
  // Escouade (#352) : the count takes in every attempt, and turns admitted that never ran.
  expect(
    await view.findByText(
      "Runs on each model in the last 30 days. Every attempt counts, including runs admitted that never reached the model and runs the allowlist refused.",
    ),
  ).toBeTruthy();
  expect(
    view.queryByText(
      "Runs on each model in the last 30 days, including runs the allowlist refused.",
    ),
  ).toBeNull();
});

test("a team with nothing allowed is told people see no picker until it allows one", async () => {
  settings = { ...settings, modelAllowlist: { enabled: false, models: [] } };
  const view = await draw(ProvidersPage);
  expect(await view.findByText("No models allowed yet")).toBeTruthy();
  expect(
    view.getByText(
      "People don't see a model picker. Allow models below to offer them.",
    ),
  ).toBeTruthy();
});

test("one person on their own machine is offered every model, and nothing can narrow it", async () => {
  exposure = "all";
  const view = await draw(ProvidersPage);
  expect(await view.findByText("Every listed model")).toBeTruthy();
  expect(
    view.getByText("3 models, kept current from your provider."),
  ).toBeTruthy();
  // No allowlist and no switch to narrow it.
  expect(view.queryByRole("button", { name: /Allowed models/ })).toBeNull();
  expect(
    view.queryByRole("switch", { name: "Only allowed models" }),
  ).toBeNull();
  expect(
    view.queryByRole("switch", { name: "Let people choose a model" }),
  ).toBeNull();
  // Usage doesn't mention an allowlist one person doesn't have.
  expect(
    await view.findByText(
      "Runs on each model in the last 30 days. Every attempt counts, including runs admitted that never reached the model.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/allowlist refused/)).toBeNull();
});

test("Providers names what actually serves the models, with a vendor's mark only where one is vendored", async () => {
  const cases: [ModelSource, string, string | null][] = [
    ["openai", "OpenAI", "OpenAI"],
    ["anthropic", "Anthropic", "Anthropic"],
    ["google", "Google", "Google"],
    ["xai", "xAI", "xAI"],
    ["gateway", "OpenAI-compatible endpoint", null],
    ["chatgpt", "ChatGPT plan", "ChatGPT plan"],
    ["claude", "Claude plan", "Claude plan"],
  ];
  for (const [served, name, mark] of cases) {
    source = served;
    queryClient.clear();
    const view = await draw(ProvidersPage);
    const title = await view.findByText(name);
    const row = title.closest("[data-slot=item]") as HTMLElement;
    expect(row.querySelector("img[data-mark]")?.getAttribute("data-mark")).toBe(
      mark ?? undefined,
    );
    expect(row.textContent).toContain(
      "Default gpt-5.6-terra · 3 models listed",
    );
    view.unmount();
  }
});

test("the allowlist names models by provider, whoever serves them", async () => {
  source = "gateway";
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("openai/gpt-6-sol"));
});

test("the allowlist is picked from the provider's models, and takes one it doesn't list by full name", async () => {
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");

  // Every listed model is offered, with the deployment's own marked and how each thinks.
  await waitFor(() => expect(dialog.textContent).toContain("GPT-6 Sol"));
  expect(dialog.textContent).toContain("openai/gpt-5.6-terra · default");
  expect(dialog.textContent).toContain(
    "openai/gpt-6-sol · Thinking: Low, Medium, High",
  );
  // The maker's mark, as the composer's picker draws it.
  expect(dialog.querySelector('img[data-mark="GPT-6 Sol"]')).toBeTruthy();

  // Search narrows the list.
  const user = userEvent.setup({ document });
  const search = view.getByRole("textbox", { name: "Search models" });
  await user.type(search, "sol");
  await waitFor(() => expect(dialog.textContent).not.toContain("GPT-4o"));
  fireEvent.click(view.getByRole("checkbox", { name: "Allow GPT-6 Sol" }));
  await user.type(search, "{Backspace}{Backspace}{Backspace}");
  await waitFor(() => expect(dialog.textContent).toContain("GPT-4o"));

  // A model the listing doesn't have, by its full name: no space, no empty provider.
  const other = view.getByRole("textbox", { name: "Another model" });
  const add = view.getByRole("button", { name: "Add" });
  await user.type(other, "/claude-opus-5-5");
  // Escouade (#352) : no error while it is being typed...
  expect(dialog.textContent).not.toContain(NOT_A_MODEL);
  expect(other.getAttribute("aria-invalid")).toBe("false");
  // ...and an add tried adds nothing, and says why.
  fireEvent.click(add);
  await waitFor(() => expect(dialog.textContent).toContain(NOT_A_MODEL));
  expect(view.queryByRole("checkbox", { name: "Allow /claude-opus-5-5" })).toBe(
    null,
  );
  expect(other.getAttribute("aria-invalid")).toBe("true");
  // The error goes as soon as the name is right.
  await user.type(other, "{Home}anthropic");
  await waitFor(() => expect(dialog.textContent).not.toContain(NOT_A_MODEL));
  expect(other.getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(add);
  await waitFor(() =>
    expect(dialog.textContent).toContain("anthropic/claude-opus-5-5"),
  );

  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      path: "/api/admin/enterprise/settings/modelAllowlist",
      body: {
        value: {
          enabled: true,
          models: [
            "openai/gpt-5.6-terra",
            "openai/gpt-6-sol",
            "anthropic/claude-opus-5-5",
          ],
        },
      },
    }),
  );
});

/*
 * Escouade (#308) : un collègue IA distant dont la réponse dit `gpt-distant-nu` s'autorise par ce nom
 * exact, sans fournisseur. Le dialogue exigeait un `/` et ne pouvait pas l'écrire.
 */
test("the allowlist takes a remote Bot's model by the exact name its answer gives, with no provider", async () => {
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("GPT-6 Sol"));
  const user = userEvent.setup({ document });
  const other = view.getByRole("textbox", {
    name: "Another model",
  }) as HTMLInputElement;
  // Escouade (#352) : what to write is said above the field, and read with it.
  const hint = view.getByText(
    "A model the list doesn't have: provider/model, or the exact name a remote Bot gives.",
  );
  expect(other.getAttribute("aria-describedby")).toBe(hint.id);
  const add = view.getByRole("button", { name: "Add" });
  for (const wrong of [
    "gpt distant",
    // Comme MODEL_ALLOWLIST au démarrage : un nom qui finit par `/` ne nomme aucun modèle.
    "openai/mistralai/",
  ]) {
    await user.clear(other);
    await user.type(other, wrong);
    fireEvent.click(add);
    await waitFor(() => expect(dialog.textContent).toContain(NOT_A_MODEL));
    expect(view.queryByRole("checkbox", { name: `Allow ${wrong}` })).toBe(null);
  }
  await user.clear(other);
  await user.type(other, "gpt-distant-nu");
  await waitFor(() => expect(dialog.textContent).not.toContain(NOT_A_MODEL));
  fireEvent.click(add);
  await waitFor(() => expect(dialog.textContent).toContain("gpt-distant-nu"));
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      path: "/api/admin/enterprise/settings/modelAllowlist",
      body: {
        value: {
          enabled: true,
          models: ["openai/gpt-5.6-terra", "gpt-distant-nu"],
        },
      },
    }),
  );
});

/*
 * Escouade (#352), restes de la PR 320 : le champ « Autre modèle » suit le guide
 * `validate-input-after-interaction` de Modern Web Guidance. Le navigateur contrôle le nom
 * (`pattern`), et l'erreur ne se montre qu'une fois le champ quitté, liée au champ et annoncée.
 */
test("Another model says a name is wrong only once the field is left, and is read with its error", async () => {
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("GPT-6 Sol"));
  const user = userEvent.setup({ document });
  const other = view.getByRole("textbox", { name: "Another model" });
  const hintId = other.getAttribute("aria-describedby");

  await user.type(other, "openai/mistralai/");
  expect(dialog.textContent).not.toContain(NOT_A_MODEL);
  expect(other.getAttribute("aria-invalid")).toBe("false");
  expect((other as HTMLInputElement).validity.patternMismatch).toBe(true);

  // Left: the error shows, is linked after the hint, and is announced a moment later, once.
  await user.tab();
  const error = await view.findByText(new RegExp(NOT_A_MODEL));
  expect(error.textContent).toBe(
    "Error: this doesn't name a model. Write provider/model (openai/gpt-4o), or the exact name a remote Bot gives (gpt-4o), with no spaces, and no / at the start or end.",
  );
  expect(other.getAttribute("aria-invalid")).toBe("true");
  expect(other.getAttribute("aria-describedby")).toBe(`${hintId} ${error.id}`);
  const live = dialog.querySelector('[aria-live="polite"]');
  expect(live?.textContent).toBe("");
  await waitFor(() =>
    expect(live?.textContent).toBe(`Another model: ${error.textContent}`),
  );

  // Right again: the error, its link and its announcement go.
  await user.click(other);
  await user.type(other, "{Backspace}-large");
  await waitFor(() => expect(dialog.textContent).not.toContain(NOT_A_MODEL));
  expect(other.getAttribute("aria-invalid")).toBe("false");
  expect(other.getAttribute("aria-describedby")).toBe(hintId);
  expect(live?.textContent).toBe("");
});

/*
 * Escouade (#352) : le `pattern` du champ, tel que le navigateur le compile (`^(?:…)$`, drapeau `v`),
 * admet et refuse ce que le serveur admet et refuse : la forme de `MODEL_ALLOWLIST`, et la longueur
 * que prend l'enregistrement de la liste (`MODEL`, `server/src/admin/routes.ts` : 200 une fois rogné).
 */
test("Another model's pattern compiles as a browser compiles it, and draws the server's line", () => {
  expect(MODEL_NAME_MAX_LENGTH).toBe(200);
  const browser = new RegExp(`^(?:${MODEL_NAME_PATTERN})$`, "v");
  for (const name of [
    "openai/gpt-4o",
    "anthropic/claude-opus-5-5",
    "openai/mistralai/mistral-large",
    "gpt-distant-nu",
    " openai/gpt-4o ",
    "a".repeat(200),
    `openai/${"a".repeat(193)}`,
    `  ${"a".repeat(200)}  `,
  ])
    expect([name, browser.test(name)]).toEqual([name, true]);
  for (const name of [
    "/claude-opus-5-5",
    "openai/",
    "openai//",
    "openai/mistralai/",
    "gpt distant",
    "openai/gpt 4o",
    "",
    "a".repeat(201),
    `openai/${"a".repeat(194)}`,
  ])
    expect([name, browser.test(name)]).toEqual([name, false]);
});

/*
 * Revue de la PR 360 : le serveur refuse un nom de plus de 200 caractères, et avec lui tout
 * l'enregistrement de la liste. Le champ l'arrête avant, et le dit.
 */
test("Another model takes a name of 200 characters, and refuses one longer as the server would", async () => {
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("GPT-6 Sol"));
  const user = userEvent.setup({ document });
  const other = view.getByRole("textbox", {
    name: "Another model",
  }) as HTMLInputElement;
  const add = view.getByRole("button", { name: "Add" });
  const longest = `openai/${"m".repeat(193)}`;
  // One past it, and one past it only as the server counts: an emoji is two UTF-16 units.
  for (const tooLong of [`${longest}m`, `openai/${"🦊".repeat(97)}`]) {
    await user.clear(other);
    await user.type(other, tooLong);
    fireEvent.click(add);
    await waitFor(() => expect(dialog.textContent).toContain(TOO_LONG));
    expect(other.getAttribute("aria-invalid")).toBe("true");
    expect(view.queryByRole("checkbox", { name: `Allow ${tooLong}` })).toBe(
      null,
    );
  }
  await user.clear(other);
  await user.type(other, longest);
  await waitFor(() => expect(dialog.textContent).not.toContain(TOO_LONG));
  expect(other.getAttribute("aria-invalid")).toBe("false");
  expect(other.validity.valid).toBe(true);
  fireEvent.click(add);
  await waitFor(() => expect(dialog.textContent).toContain(longest));
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      path: "/api/admin/enterprise/settings/modelAllowlist",
      body: {
        value: { enabled: true, models: ["openai/gpt-5.6-terra", longest] },
      },
    }),
  );
});

/*
 * Escouade (#365), suite de la revue de la PR 360 : 101 emoji font 101 caractères, que le `pattern`
 * admet, mais 202 unités UTF-16, que le serveur refuse. Le champ se rend invalide pour le navigateur
 * par sa validité personnalisée, pour être `:invalid` (et `:user-invalid` une fois quitté) comme pour
 * tout nom refusé, et la lève dès que le nom tient. happy-dom n'évalue ni `:invalid` ni
 * `:user-invalid`, et compile `pattern` sans ancres ni drapeau (il le refuse donc à tort) : le test
 * lit la validité personnalisée, que le navigateur ajoute au `pattern`.
 */
test("Another model is invalid to the browser for a name too long only in UTF-16 units, until it fits", async () => {
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("GPT-6 Sol"));
  const user = userEvent.setup({ document });
  const other = view.getByRole("textbox", {
    name: "Another model",
  }) as HTMLInputElement;
  const add = view.getByRole("button", { name: "Add" });
  const tooLong = "🦊".repeat(101);
  expect([[...tooLong].length, tooLong.length]).toEqual([101, 202]);
  // A browser's `pattern` takes it: there, only the custom validity makes the field invalid.
  expect(new RegExp(`^(?:${MODEL_NAME_PATTERN})$`, "v").test(tooLong)).toBe(
    true,
  );
  const tooLongMessage =
    "Error: this name is too long. A model name has 200 characters at most.";

  await user.type(other, tooLong);
  expect(other.value).toBe(tooLong);
  expect(other.validity.customError).toBe(true);
  expect(other.validationMessage).toBe(tooLongMessage);
  // Left, then an add tried: still invalid, shown, marked and refused.
  await user.tab();
  await waitFor(() => expect(dialog.textContent).toContain(tooLongMessage));
  expect(other.validity.customError).toBe(true);
  expect(other.getAttribute("aria-invalid")).toBe("true");
  fireEvent.click(add);
  expect(other.validity.customError).toBe(true);
  expect(view.queryByRole("checkbox", { name: `Allow ${tooLong}` })).toBe(null);

  // The last emoji taken away: 200 units, which the server takes. The custom validity goes at once.
  await user.click(other);
  other.setSelectionRange(200, 202);
  await user.keyboard("{Backspace}");
  expect(other.value).toBe("🦊".repeat(100));
  expect(other.validity.customError).toBe(false);
  expect(other.validationMessage).toBe("");
  expect(other.validity.valid).toBe(true);
  await waitFor(() => expect(dialog.textContent).not.toContain(tooLongMessage));
  expect(other.getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(add);
  await waitFor(() =>
    expect(
      view.getByRole("checkbox", { name: `Allow ${"🦊".repeat(100)}` }),
    ).toBeTruthy(),
  );
});

test("unticking the default says it stays offered, and what Only allowed models would do", async () => {
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("GPT-5.6 Terra"));
  expect(dialog.textContent).not.toContain("stays offered");
  fireEvent.click(view.getByRole("checkbox", { name: "Allow GPT-5.6 Terra" }));
  await waitFor(() => expect(dialog.textContent).toContain("stays offered"));
  expect(dialog.textContent).toContain(
    "openai/gpt-5.6-terra is the default and stays offered. With Only allowed models on, a built-in Bot on it is refused unless you allow it.",
  );
});

test("Permissions holds the organization's switches", async () => {
  const view = await draw(PermissionsPage);
  fireEvent.click(await view.findByRole("switch", { name: "Use Bots" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      path: "/api/admin/enterprise/capabilities",
      body: {
        scopeKind: "organization",
        scopeId: "",
        capability: "useBots",
        allowed: false,
      },
    }),
  );
  expect(view.getByRole("button", { name: /Role and group overrides/ }));
});

test("the allowed-models row names the first few models", () => {
  expect(allowedSummary([])).toBe("None listed");
  expect(allowedSummary(["openai/a", "openai/b"])).toBe("openai/a, openai/b");
  expect(
    allowedSummary(["openai/a", "openai/b", "openai/c", "openai/d", "x/e"]),
  ).toBe("openai/a, openai/b, openai/c and 2 more");
});

test("an old link to Enterprise controls opens the Admin overview", () => {
  let thrown: unknown;
  try {
    (EnterpriseRoute.options.beforeLoad as unknown as () => void)();
  } catch (error) {
    thrown = error;
  }
  expect(
    (thrown as { options?: { to?: string } } | undefined)?.options?.to,
  ).toBe("/admin");
});

test("cancelling allowlist edits restores the saved choices when reopened", async () => {
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  fireEvent.click(
    await view.findByRole("checkbox", { name: "Allow GPT-6 Sol" }),
  );
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  fireEvent.click(view.getByRole("button", { name: /Allowed models/ }));
  const reopened = await view.findByRole("checkbox", {
    name: "Allow GPT-6 Sol",
  });
  expect(reopened.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      path: "/api/admin/enterprise/settings/modelAllowlist",
      body: { value: { enabled: true, models: ["openai/gpt-5.6-terra"] } },
    }),
  );
});

test("a list fixed by the configuration is read here and changed nowhere here", async () => {
  fixedSettings = ["modelAllowlist"];
  const view = await draw(ProvidersPage);
  expect(await view.findByText("Set by the configuration")).toBeTruthy();
  expect(
    view.getByText(
      "The deployment's configuration (MODEL_ALLOWLIST) decides: this list can't be changed here.",
    ),
  ).toBeTruthy();
  // The list still reads, but neither the switch nor the row opens anything.
  expect(view.getByText("openai/gpt-5.6-terra")).toBeTruthy();
  expect(view.queryByRole("button", { name: /Allowed models/ })).toBeNull();
  fireEvent.click(view.getByText("openai/gpt-5.6-terra"));
  expect(view.queryByRole("dialog")).toBeNull();
  const only = view.getByRole("switch", { name: "Only allowed models" });
  expect(only.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(only);
  expect(writes).toEqual([]);
});

/*
 * Escouade (#54) : sur une liste fixée, la boîte de dialogue ne s'ouvre pas. Le résumé de la ligne
 * (trois noms, puis « et N de plus ») laissait donc le reste illisible : la liste se lit en entier.
 */
test("a fixed list of more than three models is read in full", async () => {
  fixedSettings = ["modelAllowlist"];
  const models = [
    "openai/gpt-5.6-terra",
    "openai/gpt-6-sol",
    "openai/gpt-4o",
    "openai/mistralai/mistral-large",
    "openai/albert-large",
  ];
  settings = { ...settings, modelAllowlist: { enabled: true, models } };
  const view = await draw(ProvidersPage);
  const list = await view.findByRole("list", { name: "Allowed models" });
  expect(
    [...list.querySelectorAll("li")].map(
      (item) => item.querySelector(".font-mono")?.textContent,
    ),
  ).toEqual(models);
  expect(view.queryByText(/and 2 more/)).toBeNull();
});

/*
 * Escouade (#1422) : la liste fixée ne montrait que les identifiants bruts. Elle nomme chaque modèle
 * comme la boîte de dialogue et le sélecteur : son nom propre, son identifiant exact, sa ligne
 * d'usage ; et elle dit ce que veut dire le préfixe `openai/`.
 */
test("a fixed list names each model as the picker does: proper name, exact name, usage line", async () => {
  fixedSettings = ["modelAllowlist"];
  settings = {
    ...settings,
    modelAllowlist: {
      enabled: true,
      models: ["openai/zai-glm-5-4", "openai/gpt-4o"],
    },
  };
  const usage = modeleVerifie("zai-glm-5-4")?.usage.en;
  if (!usage) throw new Error("GLM-5.4 manque au registre des essais");
  const view = await draw(ProvidersPage);
  const list = await view.findByRole("list", { name: "Allowed models" });
  const [glm, gpt] = [...list.querySelectorAll("li")];
  if (!glm || !gpt) throw new Error("la liste fixée n'a pas ses deux modèles");
  expect(glm.textContent).toContain("GLM-5.4");
  expect(glm.querySelector(".font-mono")?.textContent).toBe(
    "openai/zai-glm-5-4",
  );
  expect(glm.textContent).toContain(usage);
  // Un modèle que personne n'a essayé garde son nom exact, et le dit.
  expect(gpt.querySelector(".font-mono")?.textContent).toBe("openai/gpt-4o");
  expect(gpt.textContent).toContain("Capabilities not checked in");
  expect(
    view.getByText(
      /^A name's prefix \(openai\/, anthropic\/\) says which kind of endpoint the provider exposes, not which company runs the model\./,
    ),
  ).toBeTruthy();
});

/*
 * Escouade (#1422) : « Utilisation » finissait chaque ligne par la valeur brute de sa source
 * (« · configured »), en anglais même en français. Elle dit d'où vient le modèle, en mots, et le
 * nomme comme le sélecteur.
 */
test("usage names each model and says in words where its name came from", async () => {
  utilisation = [
    {
      model: "openai/zai-glm-5-4",
      source: "configured",
      runs: 3,
      refused: 0,
      people: 2,
      lastUsedAt: "2026-12-14T20:00:00.000Z",
    },
    {
      model: "gpt-distant",
      source: "observed",
      runs: 2,
      refused: 0,
      people: 1,
      lastUsedAt: "2026-12-14T20:00:00.000Z",
    },
    {
      model: "remote:veille",
      source: "unknown",
      runs: 2,
      refused: 2,
      people: 1,
      lastUsedAt: "2026-12-14T20:00:00.000Z",
    },
  ];
  const view = await draw(ProvidersPage);
  expect(await view.findByText("GLM-5.4")).toBeTruthy();
  const page = view.container.textContent ?? "";
  expect(page).toContain(
    "openai/zai-glm-5-4 · 3 runs by 2 people · model set before the run",
  );
  expect(page).toContain("2 runs by 1 person · model read from the reply");
  expect(page).toContain("2 off the allowlist · unknown model");
  // Plus aucune valeur brute : ni « configured », ni « observed », ni « unknown » seul.
  expect(page).not.toMatch(/· (configured|observed)\b|· unknown(?! model)/);
});

test("in French, usage says where a model's name came from in French", async () => {
  setLocale("fr");
  try {
    utilisation = [
      {
        model: "gpt-distant",
        source: "observed",
        runs: 2,
        refused: 0,
        people: 1,
        lastUsedAt: "2026-12-14T20:00:00.000Z",
      },
      {
        model: "openai/zai-glm-5-4",
        source: "configured",
        runs: 1,
        refused: 0,
        people: 1,
        lastUsedAt: "2026-12-14T20:00:00.000Z",
      },
    ];
    const view = await draw(ProvidersPage);
    expect(await view.findByText("GLM-5.4")).toBeTruthy();
    const page = view.container.textContent ?? "";
    expect(page).toContain("· modèle lu dans la réponse");
    expect(page).toContain("· modèle réglé avant l'exécution");
    expect(page).not.toContain("configured");
    expect(page).not.toContain("observed");
  } finally {
    setLocale("en");
  }
});

/*
 * Escouade (#1422) : la phrase promettait un niveau de réflexion qu'aucun des modèles de l'instance
 * pilote n'offre. Elle n'en parle que si l'un des modèles proposés en a un.
 */
test("the conversation sentence speaks of a thinking level only when a model offers one", async () => {
  const avec = await draw(ProvidersPage);
  expect(
    await avec.findByText(
      /^People pick among the models you allow below, and their thinking level, in each conversation\./,
    ),
  ).toBeTruthy();
  cleanup();
  queryClient.clear();
  modelesListes = [{ id: "gpt-4o", label: "GPT-4o", vendor: "openai" }];
  const sans = await draw(ProvidersPage);
  expect(
    await sans.findByText(
      /^People pick among the models you allow below in each conversation\./,
    ),
  ).toBeTruthy();
  expect(sans.queryByText(/thinking level/)).toBeNull();
});

/*
 * Escouade (#1422) : la liste du fournisseur précède la liste d'autorisation. Un modèle listé mais
 * pas autorisé n'est pas proposé : son niveau de réflexion ne fait pas promettre la phrase.
 */
test("in a team, only an allowed model's thinking levels make the sentence speak of them", async () => {
  modelesListes = [
    {
      id: "gpt-6-sol",
      label: "GPT-6 Sol",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
    },
    { id: "gpt-5.6-terra", label: "GPT-5.6 Terra", vendor: "openai" },
    { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
  ];
  settings = {
    ...settings,
    modelAllowlist: { enabled: true, models: ["openai/gpt-4o"] },
  };
  const view = await draw(ProvidersPage);
  expect(
    await view.findByText(
      /^People pick among the models you allow below in each conversation\./,
    ),
  ).toBeTruthy();
  expect(view.queryByText(/thinking level/)).toBeNull();
});

/*
 * Escouade (#54) : la porte ne connaît le modèle d'un collègue IA distant qu'à la fin de son flux
 * (`governRun`, `server/src/admin/gate.ts`). L'écran disait ce modèle « vérifié aussi », et laissait
 * croire, liste désactivée, qu'une liste activée le refuserait : il dit maintenant ce qui se passe.
 */
test("the allowlist says a remote Bot runs first and is only counted off the list afterwards", async () => {
  const view = await draw(ProvidersPage);
  expect(
    await view.findByText(
      "The models people may pick in each conversation. With Only allowed models on, a built-in Bot on any other model is refused before it runs. A remote Bot picks its own model and runs anyway. For a run started from the browser, its model is only read after it answers: if it isn't listed or isn't named, the run is then counted off the list and written to the audit log.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/checked too/)).toBeNull();
});

test("with Only allowed models off, nothing is refused or counted off the list, a remote Bot's model no more than another", async () => {
  settings = {
    ...settings,
    modelAllowlist: { enabled: false, models: ["openai/gpt-5.6-terra"] },
  };
  const view = await draw(ProvidersPage);
  expect(
    await view.findByText(
      "Off. No run is refused for its model, or counted off the list.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/remote Bot's own included/)).toBeNull();
});

test("en français, l'écran dit qu'un collègue IA distant s'exécute avant que son modèle soit relevé", async () => {
  setLocale("fr");
  try {
    const view = await draw(ProvidersPage);
    expect(
      await view.findByText(
        "Les modèles que les personnes peuvent choisir dans chaque conversation. Avec « Modèles autorisés uniquement » activé, un collègue IA intégré sur tout autre modèle est refusé avant de s'exécuter. Un collègue IA distant choisit son modèle et s'exécute quand même. Pour un tour lancé depuis le navigateur, son modèle n'est relevé qu'après sa réponse : s'il n'est pas listé ou reste inconnu, le tour est alors compté hors liste et inscrit au registre.",
      ),
    ).toBeTruthy();
    expect(view.queryByText(/vérifié aussi/)).toBeNull();
    // #352 : le compte de la section « Utilisation », dit en français.
    expect(
      view.getByText(
        "Exécutions sur chaque modèle ces 30 derniers jours. Chaque tentative compte, y compris celles admises qui n'ont pas atteint le modèle et celles refusées par la liste d'autorisation.",
      ),
    ).toBeTruthy();
    // #308 : « non listé ou inconnu » se rattachait au tour, pas au modèle.
    expect(view.queryByText(/non listé ou inconnu/)).toBeNull();
    view.unmount();
    settings = {
      ...settings,
      modelAllowlist: { enabled: false, models: [] },
    };
    queryClient.clear();
    const off = await draw(ProvidersPage);
    expect(
      await off.findByText(
        "Désactivé. Aucune exécution n'est refusée pour son modèle, ni comptée hors liste.",
      ),
    ).toBeTruthy();
    expect(
      off.queryByText(/y compris celui d'un collègue IA distant/),
    ).toBeNull();
  } finally {
    setLocale("en");
  }
});

test("without a fixed list, the screen says nothing of the configuration", async () => {
  const view = await draw(ProvidersPage);
  expect(await view.findByText("1 model allowed")).toBeTruthy();
  expect(view.queryByText("Set by the configuration")).toBeNull();
  const row = view.getByRole("button", { name: /Allowed models/ });
  expect((row as HTMLButtonElement).disabled).toBe(false);
});

/*
 * Escouade (#589) : Fournisseurs dit où chaque modèle est servi, d'après l'adresse écrite dans la
 * configuration, et si ce déploiement exige l'Union européenne.
 */
test("Providers says where each model is served, and whether the European Union is required", async () => {
  lieux = {
    ...lieux,
    usages: [
      {
        usage: "conversations",
        variable: "OPENAI_BASE_URL",
        ...OPENAI_HORS_UE,
      },
      {
        usage: "dictee",
        variable: "TRANSCRIPTION_BASE_URL",
        lieu: "ue",
        hote: "albert.api.etalab.gouv.fr",
        origine: "produit",
        fournisseur: "Albert",
        admis: true,
      },
      {
        usage: "conteneurs",
        variable: "OPENAI_CONTAINER_BASE_URL",
        lieu: "instance",
        hote: "host.docker.internal",
        origine: "adresse-locale",
        admis: true,
      },
      {
        usage: "ocr",
        variable: "OCR_BASE_URL",
        lieu: "inconnu",
        hote: "ocr.exemple.fr",
        origine: null,
        admis: true,
      },
    ],
  };
  const view = await draw(ProvidersPage);
  expect(await view.findByText("Where models are served")).toBeTruthy();
  expect(view.getByText("European Union not required")).toBeTruthy();
  const rowOf = (title: string) =>
    view.getByText(title).closest("[data-slot=item]")?.textContent;
  expect(rowOf("Bots' conversations")).toBe(
    "Bots' conversationsapi.openai.com · OPENAI_BASE_URL · OpenAI, location known to EscouadeOutside the European Union",
  );
  expect(rowOf("Dictation")).toBe(
    "Dictationalbert.api.etalab.gouv.fr · TRANSCRIPTION_BASE_URL · Albert, location known to EscouadeEuropean Union",
  );
  expect(rowOf("Bots in containers")).toBe(
    "Bots in containershost.docker.internal · OPENAI_CONTAINER_BASE_URL · Local or private addressOn this deployment",
  );
  expect(rowOf("Scanned PDFs")).toBe(
    "Scanned PDFsocr.exemple.fr · OCR_BASE_URL · Neither known nor declared in MODELES_HOTES_UEUnknown location",
  );
  // Des lignes à lire : rien à cliquer.
  expect(
    view
      .getByText("Bots' conversations")
      .closest("[data-slot=item]")
      ?.querySelector("button, a, input"),
  ).toBeNull();
});

test("with no model address written, Providers says no model is called", async () => {
  lieux = { ...lieux, usages: [] };
  const view = await draw(ProvidersPage);
  expect(
    await view.findByText("No model address is written: no model is called."),
  ).toBeTruthy();
});

test("en français, l'écran dit l'exigence et le lieu de chaque modèle", async () => {
  setLocale("fr");
  try {
    lieux = {
      ...lieux,
      exigeUe: true,
      usages: [
        {
          usage: "conversations",
          variable: "OPENAI_BASE_URL",
          lieu: "ue",
          hote: "modeles.exemple.fr",
          origine: "exploitant",
          admis: true,
        },
        // Avec l'exigence, une adresse locale n'est admise que déclarée.
        {
          usage: "conteneurs",
          variable: "OPENAI_CONTAINER_BASE_URL",
          lieu: "instance",
          hote: "host.docker.internal",
          origine: "exploitant",
          admis: true,
        },
      ],
    };
    const view = await draw(ProvidersPage);
    expect(await view.findByText("Lieu de service")).toBeTruthy();
    expect(view.getByText("Union européenne exigée")).toBeTruthy();
    expect(
      view.getByText(
        "La configuration (MODELES_EN_UE=exige) refuse tout modèle servi hors de l'Union européenne ou dont le lieu n'est pas connu, et toute adresse locale ou privée que MODELES_HOTES_UE ne déclare pas.",
      ),
    ).toBeTruthy();
    const ligne = (titre: string) =>
      view.getByText(titre).closest("[data-slot=item]")?.textContent;
    expect(ligne("Conversations des collègues IA")).toBe(
      "Conversations des collègues IAmodeles.exemple.fr · OPENAI_BASE_URL · Déclaré dans MODELES_HOTES_UEUnion européenne",
    );
    expect(ligne("Collègues IA en conteneur")).toBe(
      "Collègues IA en conteneurhost.docker.internal · OPENAI_CONTAINER_BASE_URL · Déclaré dans MODELES_HOTES_UESur ce déploiement",
    );
  } finally {
    setLocale("en");
  }
});

test("where the models can't be read, Providers says so and the rest of the page stays", async () => {
  const served = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === "/api/models/lieux"
      ? Response.json({ error: "boom" }, { status: 500 })
      : served(input, init)) as typeof fetch;
  const view = await draw(ProvidersPage);
  // Après la nouvelle tentative de la requête (`retry: 1`, une seconde plus tard).
  expect(
    await view.findByText(
      "Couldn't load where the models are served. Reload the page.",
      {},
      { timeout: 4_000 },
    ),
  ).toBeTruthy();
  expect(await view.findByText("1 model allowed")).toBeTruthy();
});

/*
 * Escouade (#589) : sur un déploiement qui exige l'Union européenne, le dialogue dit où chaque modèle
 * est servi, ne laisse pas cocher un modèle refusé, et n'ajoute pas un nom refusé. Une entrée déjà
 * enregistrée se décoche. Le serveur refuse aussi l'enregistrement : ceci évite seulement l'aller-retour.
 */
test("a deployment requiring the European Union lets no model served elsewhere be allowed", async () => {
  const ALBERT_UE = {
    lieu: "ue",
    hote: "albert.api.etalab.gouv.fr",
    origine: "produit",
    fournisseur: "Albert",
    admis: true,
  } as const;
  lieux = {
    exigeUe: true,
    usages: [
      { usage: "conversations", variable: "OPENAI_BASE_URL", ...ALBERT_UE },
    ],
    parFournisseur: {
      openai: ALBERT_UE,
      anthropic: {
        lieu: "hors-ue",
        hote: "api.anthropic.com",
        origine: "produit",
        fournisseur: "Anthropic",
        admis: false,
      },
    },
    inconnu: { ...INCONNU, admis: false },
  };
  settings = {
    ...settings,
    modelAllowlist: {
      enabled: true,
      models: ["openai/gpt-5.6-terra", "anthropic/claude-ancien"],
    },
  };
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() =>
    expect(dialog.textContent).toContain(
      "This deployment requires the European Union (MODELES_EN_UE=exige): a model served elsewhere, or whose location isn't known, can't be allowed.",
    ),
  );
  expect(dialog.textContent).toContain(
    "openai/gpt-6-sol · Thinking: Low, Medium, High · European Union",
  );
  const sol = view.getByRole("checkbox", { name: "Allow GPT-6 Sol" });
  expect(sol.getAttribute("aria-disabled")).not.toBe("true");

  // Enregistrée avant l'exigence : cochée, dite refusée, et elle se décoche.
  const ancien = () =>
    view.getByRole("checkbox", { name: "Allow anthropic/claude-ancien" });
  // Escouade (#1063) : la description, puis la ligne d'usage des essais.
  const [raisonId, usageId] = (
    ancien().getAttribute("aria-describedby") as string
  ).split(" ");
  expect(document.getElementById(raisonId as string)?.textContent).toBe(
    "anthropic/claude-ancien · Outside the European Union · Refused: this deployment requires the European Union",
  );
  expect(document.getElementById(usageId as string)?.textContent).toBe(
    "Capabilities not checked in Escouade",
  );
  expect(ancien().getAttribute("aria-checked")).toBe("true");
  fireEvent.click(ancien());
  // Hors de la liste du fournisseur, sa ligne part avec elle.
  await waitFor(() =>
    expect(
      view.queryByRole("checkbox", { name: "Allow anthropic/claude-ancien" }),
    ).toBeNull(),
  );

  // Un nom refusé n'est pas ajouté, et le refus est dit, lié au champ.
  const user = userEvent.setup({ document });
  const other = view.getByRole("textbox", { name: "Another model" });
  for (const refuse of ["anthropic/claude-opus-5-5", "gpt-distant-nu"]) {
    await user.clear(other);
    await user.type(other, refuse);
    fireEvent.click(view.getByRole("button", { name: "Add" }));
    const alerte = await view.findByRole("alert");
    expect(alerte.textContent).toBe(
      "Error: this deployment only admits models served in the European Union. This model isn't served there, or where it's served isn't known: it wasn't added.",
    );
    expect(other.getAttribute("aria-invalid")).toBe("true");
    expect(other.getAttribute("aria-describedby")).toContain(alerte.id);
    expect(view.queryByRole("checkbox", { name: `Allow ${refuse}` })).toBe(
      null,
    );
  }
  // Le refus part dès que le nom change.
  await user.type(other, "x");
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  expect(other.getAttribute("aria-invalid")).toBe("false");

  // Un modèle d'Albert s'ajoute.
  await user.clear(other);
  await user.type(other, "openai/albert-large");
  fireEvent.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(dialog.textContent).toContain("openai/albert-large"),
  );
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      path: "/api/admin/enterprise/settings/modelAllowlist",
      body: {
        value: {
          enabled: true,
          models: ["openai/gpt-5.6-terra", "openai/albert-large"],
        },
      },
    }),
  );
});

test("a listed model the deployment refuses can't be ticked", async () => {
  lieux = {
    ...lieux,
    exigeUe: true,
    parFournisseur: {
      openai: { ...INCONNU, admis: false },
      anthropic: { ...INCONNU, admis: false },
    },
    inconnu: { ...INCONNU, admis: false },
  };
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() =>
    expect(dialog.textContent).toContain(
      "openai/gpt-6-sol · Thinking: Low, Medium, High · Unknown location · Refused: this deployment requires the European Union",
    ),
  );
  const sol = () => view.getByRole("checkbox", { name: "Allow GPT-6 Sol" });
  expect(sol().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(sol());
  expect(sol().getAttribute("aria-checked")).toBe("false");
  // Déjà autorisé, il se décoche.
  const terra = () =>
    view.getByRole("checkbox", { name: "Allow GPT-5.6 Terra" });
  expect(terra().getAttribute("aria-checked")).toBe("true");
  expect(terra().getAttribute("aria-disabled")).not.toBe("true");
});

// Escouade (#1063) : un modèle essayé porte, dans « Modèles autorisés », son nom propre, puis sous son
// nom complet la ligne d'usage des essais ; un modèle que personne n'a essayé le dit.
test("#1063 : the allowlist names a tried model by its own name, with what was tried and its full name", async () => {
  settings = {
    ...settings,
    modelAllowlist: {
      enabled: true,
      models: ["openai/gpt-5.6-terra", "openai/zai-glm-5-4"],
    },
  };
  const view = await draw(ProvidersPage);
  fireEvent.click(await view.findByRole("button", { name: /Allowed models/ }));
  await view.findByRole("dialog");
  const glm = await view.findByRole("checkbox", { name: "Allow GLM-5.4" });
  const lignes = (checkbox: HTMLElement) =>
    (checkbox.getAttribute("aria-describedby") as string)
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
  const [nom, usage] = lignes(glm);
  // L'identifiant exact reste en tête de la description, que la coupe à deux lignes ne cache pas.
  expect(nom).toStartWith("openai/zai-glm-5-4");
  expect(usage).toBe(
    "Tried on a first draft of meeting minutes: about one draft in four needed fixing, often about who may receive it. Also tried on an attached spreadsheet and images, and to add an appointment to the calendar after approval. Can take several minutes to answer.",
  );
  const sol = view.getByRole("checkbox", { name: "Allow GPT-6 Sol" });
  expect(lignes(sol)).toEqual([
    "openai/gpt-6-sol · Thinking: Low, Medium, High · Outside the European Union",
    "Capabilities not checked in Escouade",
  ]);
});
