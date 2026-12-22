import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { niveauxProposes } from "@openbot/shared/modeles-verifies";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { setLocale } from "@/lib/i18n";
import { type ModelPick, requestFor } from "@/lib/models/effort";
import type { ConversationModel, ModelCatalogue } from "@/lib/models/queries";
import { useConversationModel, useDraftModel } from "@/lib/models/run-model";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

mock.module("@/lib/marks", () => ({ markFor: vendoredMarkFor }));
// After the stub: a static import is hoisted and would load the real marks module first.
const { ModelPicker } = await import(
  "@/components/channels/composer/model-picker"
);

/*
 * The composer's model and thinking effort picker, and the pick a conversation keeps on the server.
 *
 * THE HARNESS IS THIS REPOSITORY'S: `GlobalRegistrator` in `beforeAll`/`afterAll` and `cleanup` in
 * `afterEach`, as `composer-collapse.test.tsx` explains. `fetch` is a fake of
 * `GET`/`PUT /api/channels/:id/model` holding one `{ model, effort }` per conversation, and it
 * refuses what the server refuses: a model the catalogue does not offer, and an effort the model
 * does not accept. So a pick the picker should never send fails here as it would there.
 */

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["none", "low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    // Its provider does not say which effort it uses by default.
    {
      id: "gpt-6-sol",
      label: "GPT-6 Sol",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["minimal", "low", "medium", "high"],
      defaultEffort: "medium",
    },
    // Takes no effort at all.
    { id: "gpt-4o", label: "GPT-4o", vendor: "openai" },
  ],
};

/**
 * Escouade (#1063) : le texte d'une ligne de modèle hors de sa ligne d'usage, qui est sa description
 * (`aria-hidden`, lue par `aria-describedby`) : le nom et l'étiquette « Default ».
 */
function shownName(option: HTMLElement): string {
  const copy = option.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll("[aria-hidden]")) hidden.remove();
  return copy.textContent ?? "";
}

const originalFetch = globalThis.fetch;
let pendingWrite: Promise<void> | undefined;
let saved: Record<string, ConversationModel> = {};
let writes: ({ channelId: string } & ConversationModel)[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      const match = /^\/api\/channels\/([^/]+)\/model$/.exec(url.pathname);
      if (!match?.[1])
        return Response.json({ error: "not served" }, { status: 404 });
      const channelId = decodeURIComponent(match[1]);
      if (init?.method === "PUT") {
        const { model, effort } = JSON.parse(
          String(init.body),
        ) as ConversationModel;
        writes.push({ channelId, model, effort });
        const runs = catalogue.models.find(
          (option) => option.id === (model ?? catalogue.default),
        );
        if (!runs)
          return Response.json(
            { error: "That model isn't available. Pick another one." },
            { status: 400 },
          );
        if (effort !== null && !runs.efforts?.includes(effort))
          return Response.json(
            { error: `${runs.label} doesn't take that thinking effort.` },
            { status: 400 },
          );
        await pendingWrite;
        saved[channelId] = { model, effort };
      }
      return Response.json(saved[channelId] ?? { model: null, effort: null });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  saved = {};
  writes = [];
  pendingWrite = undefined;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** A conversation's composer control, wired as `channel-chat.tsx` wires it. */
function Conversation({ channelId = "conversation-a" }) {
  const run = useConversationModel(channelId, catalogue);
  return (
    <ModelPicker
      catalogue={catalogue}
      onChange={run.choose}
      saving={run.saving}
      value={run.value}
    />
  );
}

/** Draw a conversation's picker once its saved pick has loaded, and open it. */
async function openPicker(name: RegExp) {
  const view = render(<Conversation />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox", { name }));
  const popup = await view.findByRole("dialog");
  return { view, user, popup };
}

/** The labelled group of efforts in the open popup, or null when the model takes none. */
function thinking(popup: HTMLElement) {
  return within(popup).queryByRole("group", { name: "Thinking" });
}

test("the trigger is a CPU icon, and names a model that takes no effort on its own", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-4o", effort: null }}
    />,
  );
  const trigger = getByRole("combobox", { name: "Model: GPT-4o" });
  // No name and no maker's mark in the row: the CPU icon and a chevron, named for screen readers.
  expect(trigger.textContent).toBe("");
  expect(trigger.querySelector("img")).toBeNull();
  expect(trigger.firstElementChild?.classList.contains("tabler-icon-cpu")).toBe(
    true,
  );
});

/** The open popup of a picker drawn on its own. */
async function openStandalone(view: ReturnType<typeof render>, name: string) {
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name }));
  return await view.findByRole("dialog");
}

test("a model whose maker has no mark vendored gets the app's plain model icon in the list, never an empty gap", async () => {
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        models: [...catalogue.models, { id: "fast", label: "fast" }],
      }}
      onChange={() => {}}
      value={{ model: "fast", effort: null }}
    />,
  );
  const popup = await openStandalone(view, "Model: fast");
  const row = within(popup).getByRole("option", { name: "fast" });
  // No brand mark is invented for it, and the app's own icon holds the place.
  expect(row.querySelector("img")).toBeNull();
  expect(row.querySelector("svg.tabler-icon-cube")).not.toBeNull();
});

test("Google and xAI models carry their makers' marks in the list", async () => {
  const view = render(
    <ModelPicker
      catalogue={{
        ...catalogue,
        models: [
          ...catalogue.models,
          {
            id: "gemini-3.8-flash",
            label: "Gemini 3.8 Flash",
            vendor: "google",
          },
          { id: "grok-4.7", label: "Grok 4.7", vendor: "xai" },
        ],
      }}
      onChange={() => {}}
      value={{ model: "grok-4.7", effort: null }}
    />,
  );
  const popup = await openStandalone(view, "Model: Grok 4.7");
  for (const label of ["Grok 4.7", "Gemini 3.8 Flash"])
    expect(
      within(popup)
        .getByRole("option", { name: label })
        .querySelector("img")
        ?.getAttribute("data-mark"),
    ).toBe(label);
});

test("the trigger names the chosen effort beside the model", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6.1-terra", effort: "xhigh" }}
    />,
  );
  expect(
    getByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: Extra high",
    }),
  ).toBeTruthy();
});

test("with no effort chosen, the trigger names the model's own default", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6.1-terra", effort: null }}
    />,
  );
  expect(
    getByRole("combobox", { name: "Model: GPT-6.1 Terra, thinking: Medium" }),
  ).toBeTruthy();
});

test("with no effort chosen and no default known, the trigger names the model alone", () => {
  const { getByRole } = render(
    <ModelPicker
      catalogue={catalogue}
      onChange={() => {}}
      value={{ model: "gpt-6-sol", effort: null }}
    />,
  );
  expect(getByRole("combobox", { name: "Model: GPT-6 Sol" })).toBeTruthy();
});

test("there is no picker when there is nothing to pick", () => {
  const { container } = render(
    <ModelPicker
      catalogue={{ ...catalogue, choosable: false }}
      onChange={() => {}}
      value={{ model: "gpt-5.5", effort: null }}
    />,
  );
  expect(container.innerHTML).toBe("");
});

test("there is no picker before the models have loaded", () => {
  const { container } = render(
    <ModelPicker catalogue={undefined} onChange={() => {}} value={undefined} />,
  );
  expect(container.innerHTML).toBe("");
});

test("the Default tag is the same quiet text on a model row and an effort row", async () => {
  // The model row's tag used to share the highlight's fill and vanish on the row in use.
  saved["conversation-a"] = { model: "gpt-5.5", effort: null };
  const { popup } = await openPicker(/GPT-5\.5/);
  const tags = within(popup)
    .getAllByText("Default")
    .filter((tag) => tag.closest("[role=option]")?.textContent !== "Default");
  // The default model's row, and its default effort's row.
  expect(tags).toHaveLength(2);
  const [model, effort] = tags.map((tag) => tag.className);
  expect(model).toBe(effort);
  // Muted text, which reads on the highlighted row too.
  expect(model).toContain("text-muted-foreground");
});

// Escouade (#188) : le mot à côté du modèle et de l'effort par défaut, dans la langue de l'interface.
test("en français, le modèle et l'effort par défaut disent « Par défaut »", async () => {
  setLocale("fr");
  try {
    saved["conversation-a"] = { model: "gpt-5.5", effort: null };
    const { popup } = await openPicker(/GPT-5\.5/);
    const tags = within(popup)
      .getAllByText("Par défaut")
      .filter(
        (tag) => tag.closest("[role=option]")?.textContent !== "Par défaut",
      );
    // La ligne du modèle par défaut, et celle de son effort par défaut.
    expect(tags).toHaveLength(2);
    expect(popup.textContent).not.toContain("Default");
  } finally {
    setLocale("en");
  }
});

test("choosing an effort saves the model with it, and the trigger names it", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra/);

  const efforts = thinking(popup);
  expect(efforts).toBeTruthy();
  expect(
    within(efforts as HTMLElement)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["None", "Low", "MediumDefault", "High", "Extra high"]);
  // Nothing chosen yet, so the model's own default is the one in use.
  expect(
    within(efforts as HTMLElement)
      .getByRole("option", { name: /^Medium/ })
      .getAttribute("aria-selected"),
  ).toBe("true");

  await user.click(within(popup).getByRole("option", { name: "High" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6.1-terra", effort: "high" },
    ]),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-6.1 Terra, thinking: High",
    }),
  ).toBeTruthy();
  expect(saved["conversation-a"]).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
});

test("choosing the effort marked Default saves none, so the model's own default follows", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "high" };
  const { user, popup } = await openPicker(/thinking: High/);
  await user.click(within(popup).getByRole("option", { name: /^Medium/ }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6.1-terra", effort: null },
    ]),
  );
});

test("a model whose default effort is unknown offers Default first, and it saves none", async () => {
  saved["conversation-a"] = { model: "gpt-6-sol", effort: "high" };
  const { view, user, popup } = await openPicker(/GPT-6 Sol, thinking: High/);
  expect(
    within(thinking(popup) as HTMLElement)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Default", "Low", "Medium", "High"]);

  await user.click(within(popup).getByRole("option", { name: "Default" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    ]),
  );
  expect(
    await view.findByRole("combobox", { name: "Model: GPT-6 Sol" }),
  ).toBeTruthy();
});

test("switching to a model that does not take the effort resets it to the model's own", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "xhigh" };
  const { view, user, popup } = await openPicker(/Extra high/);
  await user.click(within(popup).getByRole("option", { name: "GPT-6 Sol" }));
  // Sol takes no "xhigh", so none is sent: the server would refuse it.
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    ]),
  );
  expect(
    await view.findByRole("combobox", { name: "Model: GPT-6 Sol" }),
  ).toBeTruthy();
  expect(saved["conversation-a"]).toEqual({ model: "gpt-6-sol", effort: null });
});

test("switching to a model that takes the effort keeps it", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: "high" };
  const { view, user, popup } = await openPicker(/thinking: High/);
  await user.click(within(popup).getByRole("option", { name: /^GPT-5\.5/ }));
  // GPT-5.5 is OpenBot's own model, so it is saved as null; the effort goes with it.
  await waitFor(() =>
    expect(writes).toEqual([
      { channelId: "conversation-a", model: null, effort: "high" },
    ]),
  );
  expect(
    await view.findByRole("combobox", {
      name: "Model: GPT-5.5, thinking: High",
    }),
  ).toBeTruthy();
});

test("a model that takes no effort shows no thinking control", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: null };
  const { popup } = await openPicker(/^Model: GPT-4o$/);
  expect(thinking(popup)).toBeNull();
  expect(within(popup).getAllByRole("option").map(shownName)).toEqual([
    "GPT-6.1 Terra",
    "GPT-6 Sol",
    "GPT-5.5Default",
    "GPT-4o",
  ]);
});

test("a search looks only for models, and the efforts stay in their column", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.type(within(popup).getByPlaceholderText("Search models"), "sol");
  const models = () =>
    within(within(popup).getByRole("group", { name: "Models" }))
      .getAllByRole("option")
      .map(shownName);
  await waitFor(() => expect(models()).toEqual(["GPT-6 Sol"]));
  expect(thinking(popup)).not.toBeNull();
});

test("a search no model matches says so", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.type(
    within(popup).getByPlaceholderText("Search models"),
    "nothing like it",
  );
  expect(await within(popup).findByText("No models match.")).toBeTruthy();
});

test("a conversation shows the pick the server holds for it", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: null };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-4o", effort: null }),
  );
});

test("a conversation with no pick shows the default", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null }),
  );
});

test("picking saves to the server, and picking the default saves null", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));

  act(() => result.current.choose({ model: "gpt-4o", effort: null }));
  await waitFor(() => expect(result.current.saving).toBe(false));
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-4o"));

  act(() => result.current.choose({ model: "gpt-5.5", effort: null }));
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));
  expect(writes).toEqual([
    { channelId: "conversation-a", model: "gpt-4o", effort: null },
    { channelId: "conversation-a", model: null, effort: null },
  ]);
});

test("a saved pick no longer offered shows as the default", async () => {
  saved["conversation-a"] = { model: "gpt-3.5-turbo", effort: "high" };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-5.5", effort: "high" }),
  );
});

test("a saved effort the model does not take is not shown", async () => {
  saved["conversation-a"] = { model: "gpt-4o", effort: "high" };
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.value).toEqual({ model: "gpt-4o", effort: null }),
  );
});

test("while there is nothing to pick the server is not asked", async () => {
  const { result } = renderHook(
    () =>
      useConversationModel("conversation-a", {
        ...catalogue,
        choosable: false,
      }),
    { wrapper },
  );
  expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null });
  await settleReactWork();
  expect(writes).toEqual([]);
});

test("a new conversation's pick is held until it is created, and the defaults ask for nothing", () => {
  const { result } = renderHook(() => useDraftModel(catalogue));
  expect(result.current.value).toEqual({ model: "gpt-5.5", effort: null });
  expect(result.current.requested).toBeNull();

  act(() => result.current.choose({ model: "gpt-6.1-terra", effort: "high" }));
  expect(result.current.value).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });
  expect(result.current.requested).toEqual({
    model: "gpt-6.1-terra",
    effort: "high",
  });

  // The default model with an effort of its own still has something to save.
  act(() => result.current.choose({ model: "gpt-5.5", effort: "low" }));
  expect(result.current.requested).toEqual({ model: null, effort: "low" });

  // An effort the model does not take is dropped, never sent.
  act(() => result.current.choose({ model: "gpt-4o", effort: "low" }));
  expect(result.current.requested).toEqual({ model: "gpt-4o", effort: null });

  act(() => result.current.choose({ model: "gpt-5.5", effort: null }));
  expect(result.current.requested).toBeNull();
});

test("sending waits for the model save and refuses a failed save", async () => {
  const { result } = renderHook(
    () => useConversationModel("conversation-a", catalogue),
    { wrapper },
  );
  await waitFor(() => expect(result.current.value?.model).toBe("gpt-5.5"));

  const write = Promise.withResolvers<void>();
  pendingWrite = write.promise;
  act(() => result.current.choose({ model: "gpt-4o", effort: null }));
  let sent = false;
  const send = result.current.beforeSend().then(() => {
    sent = true;
  });
  await settleReactWork();
  expect(sent).toBe(false);
  await act(async () => {
    write.resolve();
    await send;
  });
  expect(saved["conversation-a"]).toEqual({ model: "gpt-4o", effort: null });
  expect(sent).toBe(true);

  const failed = Promise.withResolvers<void>();
  pendingWrite = failed.promise;
  act(() => result.current.choose({ model: "gpt-6-sol", effort: "high" }));
  const refused = result.current.beforeSend();
  await act(async () => {
    failed.reject(new Error("save failed"));
    await expect(refused).rejects.toThrow("save failed");
  });
  expect(saved["conversation-a"]).toEqual({ model: "gpt-4o", effort: null });
});

/**
 * The picker inside a composer, as `composer.tsx` lays it out: the message box above, the picker
 * in the controls under it.
 */
function InComposer() {
  return (
    <div data-slot="composer">
      <div data-slot="composer-input">
        {/* biome-ignore lint/a11y/useSemanticElements: the composer's message box is this. */}
        <div
          aria-label="Message"
          aria-multiline="true"
          contentEditable
          role="textbox"
          suppressContentEditableWarning
          tabIndex={0}
        />
      </div>
      <Conversation />
    </div>
  );
}

/*
 * Found on Windows by two testers: picking a model that thinks left the popup open on both
 * columns, for its efforts, and the next click, meant for the message box, landed on another
 * model in the list. Both ended up on a model they never chose. A model that takes no effort
 * closes the popup into the message box; one that does keeps it open on its efforts alone, with
 * no model left to click, and picking an effort closes it into the message box.
 */
test("picking a model that takes no effort closes the popup and puts the person back in the message box", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const view = render(<InComposer />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ }),
  );
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("option", { name: "GPT-4o" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const message = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(document.activeElement).toBe(message));
  // The next click goes to the message box: nothing else is picked.
  await user.click(message);
  await act(async () => {});
  expect(writes).toEqual([
    { channelId: "conversation-a", model: "gpt-4o", effort: null },
  ]);
});

test("picking a model that thinks keeps the popup on its efforts alone, so no other model can be picked", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const view = render(<InComposer />, { wrapper });
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ }),
  );
  const popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("option", { name: "GPT-6 Sol" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  // Still open, on GPT-6 Sol's efforts and nothing else: no model is there to be clicked.
  const open = view.getByRole("dialog");
  expect(
    within(open)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Default", "Low", "Medium", "High"]);
  expect(within(open).queryByRole("group", { name: "Models" })).toBeNull();
  // The search it keeps for the keys takes no room: kept in the popup's flow, it left a blank
  // band under the last effort (50 px on Windows F).
  const search = open.querySelector('[data-slot="input-group"]');
  expect(search?.className).toMatch(/(^|\s)absolute!(\s|$)/);
  expect(search?.className).toMatch(/(^|\s)h-0!(\s|$)/);

  // Picking an effort closes it, into the message box.
  await user.click(within(open).getByRole("option", { name: "High" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const message = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(document.activeElement).toBe(message));
  await user.click(message);
  await act(async () => {});
  expect(writes).toEqual([
    { channelId: "conversation-a", model: "gpt-6-sol", effort: null },
    { channelId: "conversation-a", model: "gpt-6-sol", effort: "high" },
  ]);

  // Reopened, both columns are back.
  await user.click(view.getByRole("combobox", { name: /GPT-6 Sol/ }));
  const again = await view.findByRole("dialog");
  expect(within(again).getByRole("group", { name: "Models" })).toBeTruthy();
  expect(thinking(again)).not.toBeNull();
});

test("Esc and a click outside close the popup without picking", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const view = render(<InComposer />, { wrapper });
  const user = userEvent.setup({ document });
  const trigger = await view.findByRole("combobox", { name: /GPT-6\.1 Terra/ });
  await user.click(trigger);
  await view.findByRole("dialog");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await user.click(trigger);
  await view.findByRole("dialog");
  await user.click(view.getByRole("textbox", { name: "Message" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(writes).toEqual([]);
});

test("picking a model that takes no effort closes the popup", async () => {
  saved["conversation-a"] = { model: "gpt-6.1-terra", effort: null };
  const { view, user, popup } = await openPicker(/GPT-6\.1 Terra/);
  await user.click(within(popup).getByRole("option", { name: "GPT-4o" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

/*
 * Escouade (#1063) : un modèle essayé porte son nom propre et sa ligne d'usage, tirés du registre des
 * essais (`shared/modeles-verifies.ts`), et son identifiant exact reste lisible. Un modèle que
 * personne n'a essayé le dit. Mistral liste ses modèles par leur seul identifiant.
 */
const pilote: ModelCatalogue = {
  provider: "openai",
  source: "gateway",
  exposure: "allowed",
  default: "zai-glm-5-4",
  choosable: true,
  models: [
    { id: "zai-glm-5-4", label: "zai-glm-5-4" },
    {
      id: "mistral-small-2603",
      label: "mistral-small-2603",
      vendor: "mistral",
    },
    { id: "modele-jamais-essaye", label: "modele-jamais-essaye" },
  ],
};

async function openPilote() {
  const view = render(
    <ModelPicker
      catalogue={pilote}
      onChange={() => {}}
      value={{ model: "zai-glm-5-4", effort: null }}
    />,
    { wrapper },
  );
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("combobox"));
  const popup = await view.findByRole("dialog");
  return { view, user, popup };
}

/** What a model row's description says, through its `aria-describedby`. */
function description(option: HTMLElement): string {
  const id = option.getAttribute("aria-describedby") ?? "";
  return document.getElementById(id)?.textContent ?? "";
}

test("#1063 : un modèle essayé porte son nom propre, sa ligne d'usage et son identifiant exact", async () => {
  const { view, popup } = await openPilote();
  expect(view.getByRole("combobox", { name: "Model: GLM-5.4" })).toBeTruthy();
  const glm = within(popup).getByRole("option", { name: /^GLM-5\.4/ });
  expect(description(glm)).toBe(
    "Tried on a first draft of meeting minutes: about one draft in four needed fixing, often about who may receive it. Also tried on an attached spreadsheet and images, and to add an appointment to the calendar after approval. Can take several minutes to answer. · zai-glm-5-4",
  );
  const small = within(popup).getByRole("option", { name: "Mistral Small 4" });
  expect(description(small)).toBe(
    "Tried on a list of 20 documents to complete, pasted into the message with no file. Its meeting minutes and meeting preparation need rework, and it misread a table in an image. On everyday questions, no fully right answer out of 15, and 5 out of 15 with High thinking. · mistral-small-2603",
  );
  // Son nom est son identifiant : il ne se répète pas.
  const autre = within(popup).getByRole("option", {
    name: "modele-jamais-essaye",
  });
  expect(description(autre)).toBe("Capabilities not checked in Escouade");
});

test("#1063 : en français, la ligne d'usage et le modèle jamais essayé le disent en français", async () => {
  setLocale("fr");
  try {
    const { view, popup } = await openPilote();
    expect(
      view.getByRole("combobox", { name: "Modèle : GLM-5.4" }),
    ).toBeTruthy();
    expect(
      description(
        within(popup).getByRole("option", { name: "Mistral Small 4" }),
      ),
    ).toBe(
      "Essayé sur une liste de 20 documents à compléter, collée dans le message sans fichier. Ses comptes rendus et ses préparations de réunion sont à reprendre, et il s'est trompé en lisant un tableau en image. Sur des questions courantes, aucune réponse entièrement juste sur 15, et 5 sur 15 avec la réflexion « Élevé ». · mistral-small-2603",
    );
    // La tâche essayée, pas un mot qui se lit « préparer un rendez-vous » ni « répond lentement ».
    expect(
      description(within(popup).getByRole("option", { name: /^GLM-5\.4/ })),
    ).toBe(
      "Essayé sur un premier compte rendu de réunion : environ un brouillon sur quatre était à corriger, souvent sur qui peut le recevoir. Essayé aussi sur un classeur et des images joints, et pour ajouter un rendez-vous à l'agenda après validation. Peut mettre plusieurs minutes à répondre. · zai-glm-5-4",
    );
    expect(
      description(
        within(popup).getByRole("option", { name: "modele-jamais-essaye" }),
      ),
    ).toBe("Capacités non vérifiées dans Escouade");
  } finally {
    setLocale("en");
  }
});

test("#1063 : un modèle retiré de la liste n'est plus proposé, et le bouton dit, en français, celui qui répondra", async () => {
  setLocale("fr");
  try {
    // Mistral Large 4, essayé et choisi, puis retiré des modèles autorisés.
    const view = render(
      <ModelPicker
        catalogue={pilote}
        onChange={() => {}}
        value={{ model: "mistral-large-4-0", effort: null }}
      />,
      { wrapper },
    );
    const user = userEvent.setup({ document });
    await user.click(
      await view.findByRole("combobox", { name: "Modèle : GLM-5.4" }),
    );
    const popup = await view.findByRole("dialog");
    expect(
      within(popup).queryByRole("option", { name: /Mistral Large 4/ }),
    ).toBeNull();
    expect(
      within(popup).getByRole("option", { name: /^GLM-5\.4/ }).textContent,
    ).toContain("Par défaut");
  } finally {
    setLocale("en");
  }
});

test("#1063 : la recherche trouve un modèle par son nom propre comme par son identifiant", async () => {
  const { user, popup } = await openPilote();
  const search = within(popup).getByPlaceholderText("Search models");
  const names = () =>
    within(within(popup).getByRole("group", { name: "Models" }))
      .getAllByRole("option")
      .map(shownName);
  await user.type(search, "Small 4");
  await waitFor(() => expect(names()).toEqual(["Mistral Small 4"]));
  await user.clear(search);
  await user.type(search, "zai-glm");
  await waitFor(() => expect(names()).toEqual(["GLM-5.4Default"]));
});

/*
 * Escouade (#1837) : la liste de Mistral donne des niveaux de réflexion sans dire lequel vaut par défaut.
 * Le serveur n'en garde que ceux du registre des essais. Le sélecteur propose alors « Par défaut », qui
 * n'enregistre aucun niveau, et le niveau essayé ; un modèle sans niveau essayé n'a pas de colonne.
 */
const mistral: ModelCatalogue = {
  ...pilote,
  models: ["zai-glm-5-4", "mistral-small-2603", "mistral-large-4-0"].map(
    (id) => ({
      id,
      label: id,
      ...(niveauxProposes(id).length > 0
        ? { efforts: [...niveauxProposes(id)] }
        : {}),
    }),
  ),
};

test("#1837 : « Par défaut » et le niveau essayé, puis un autre modèle qui ne le prend pas", async () => {
  const choix: ModelPick[] = [];
  function Page() {
    const [pick, setPick] = useState<ModelPick>({
      model: "mistral-small-2603",
      effort: null,
    });
    return (
      <ModelPicker
        catalogue={mistral}
        onChange={(next) => {
          choix.push(next);
          setPick(next);
        }}
        value={pick}
      />
    );
  }
  const view = render(<Page />, { wrapper });
  const user = userEvent.setup({ document });
  // Rien n'est choisi : le bouton ne nomme aucun niveau, parce que Mistral ne dit pas le sien.
  await user.click(
    await view.findByRole("combobox", { name: "Model: Mistral Small 4" }),
  );
  let popup = await view.findByRole("dialog");
  const niveaux = within(popup).getByRole("group", { name: "Thinking" });
  expect(
    within(niveaux)
      .getAllByRole("option")
      .map((ligne) => [ligne.textContent, ligne.getAttribute("aria-selected")]),
  ).toEqual([
    ["Default", "true"],
    ["High", "false"],
  ]);
  await user.click(within(niveaux).getByRole("option", { name: "High" }));
  await user.click(
    await view.findByRole("combobox", {
      name: "Model: Mistral Small 4, thinking: High",
    }),
  );
  // GLM-5.4 n'a aucun niveau retenu : le niveau choisi ne le suit pas.
  popup = await view.findByRole("dialog");
  await user.click(within(popup).getByRole("option", { name: /^GLM-5\.4/ }));
  expect(
    await view.findByRole("combobox", { name: "Model: GLM-5.4" }),
  ).toBeTruthy();
  expect(choix).toEqual([
    { model: "mistral-small-2603", effort: "high" },
    { model: "zai-glm-5-4", effort: null },
  ]);
  expect(choix.map((pick) => requestFor(pick, mistral))).toEqual([
    { model: "mistral-small-2603", effort: "high" },
    { model: null, effort: null },
  ]);
});
