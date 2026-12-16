import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProfileNameForm } from "@/components/settings/profile";
import { authKeys } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The app's own cache, which the name save invalidates, seeded with who is signed in. */
function client(needsName = true) {
  const query = queryClient;
  query.clear();
  // The refetch after a save hits the stubbed fetch; one answer is enough to read the outcome.
  query.setQueryDefaults(authKeys.currentUser(), { retry: false });
  query.setQueryData(authKeys.currentUser(), {
    id: "existing-user",
    email: "dev@openbot.local",
    name: needsName ? "dev@openbot.local" : "Sam",
    needsName,
    onboarding: { completedAt: "2026-01-01", step: 0 },
  });
  return query;
}

test("settings saves only the display name and refreshes the current user", async () => {
  const query = client(false);
  let sent: unknown;
  globalThis.fetch = Object.assign(
    async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return Response.json({ profile: { name: "Samuel", needsName: false } });
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.clear(view.getByLabelText("Name"));
  await user.type(view.getByLabelText("Name"), " Samuel ");
  fireEvent.click(view.getByRole("button", { name: "Save name" }));
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "Your name has been saved.",
    ),
  );
  expect(sent).toEqual({ name: "Samuel" });
  expect(query.getQueryState(authKeys.currentUser())?.isInvalidated).toBe(true);
});

test("failed saves show an error and preserve the draft for retry", async () => {
  globalThis.fetch = Object.assign(
    async () =>
      Response.json({ error: "Could not save your profile." }, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={client(false)}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  fireEvent.click(view.getByRole("button", { name: "Save name" }));
  await waitFor(() =>
    expect(view.getByRole("alert").textContent).toContain(
      "Could not save your profile.",
    ),
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("Sam");
});

test("an untouched settings form reflects a name saved by the welcome dialog", () => {
  const query = client();
  const view = render(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="" />
    </QueryClientProvider>,
  );
  view.rerender(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("Sam");
});

test("a profile refetch does not overwrite an unsaved draft", async () => {
  const query = client(false);
  const view = render(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Name"), " Julien");
  view.rerender(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Samuel" />
    </QueryClientProvider>,
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Sam Julien",
  );
});

/*
 * Escouade (#1689) : comme l'étape du nom de l'accueil (#1686), Enregistrer le nom reste actif sur un
 * champ vide. Un envoi sans nom n'appelle pas le serveur : la phrase se dit sous le champ, liée à
 * lui, le champ passe invalide et reprend le focus.
 */
test("Save name stays pressable on an empty field, and says what to do without a request", async () => {
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={client()}>
      <ProfileNameForm initialName="" />
    </QueryClientProvider>,
  );
  const field = view.getByLabelText("Name") as HTMLInputElement;
  const button = view.getByRole("button", {
    name: "Save name",
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(field.form?.noValidate).toBe(true);

  fireEvent.click(button);

  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(field.getAttribute("aria-describedby") ?? "")
      ?.textContent,
  ).toBe("Enter your name.");
  expect(document.activeElement).toBe(field);
  await settleReactWork();
  expect(requests).toEqual([]);
});

test("a name of spaces alone is refused the same way, and typing a name clears it", async () => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ profile: { name: "Sam", needsName: false } }),
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={client()}>
      <ProfileNameForm initialName="" />
    </QueryClientProvider>,
  );
  const field = view.getByLabelText("Name") as HTMLInputElement;
  const user = userEvent.setup({ document });
  await user.type(field, "   ");
  fireEvent.click(view.getByRole("button", { name: "Save name" }));
  expect(field.getAttribute("aria-invalid")).toBe("true");

  await user.type(field, "Sam");

  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(field.getAttribute("aria-describedby")).toBeNull();
  expect(view.queryByText("Enter your name.")).toBeNull();
});

test("Enter in the empty field, already focused, says it through the polite region", async () => {
  const view = render(
    <QueryClientProvider client={client()}>
      <ProfileNameForm initialName="" />
    </QueryClientProvider>,
  );
  const field = view.getByLabelText("Name") as HTMLInputElement;
  field.focus();

  fireEvent.submit(field.form as HTMLFormElement);

  expect(field.getAttribute("aria-invalid")).toBe("true");
  const region = view.container.querySelector('[aria-live="polite"]');
  await waitFor(() => expect(region?.textContent).toBe("Enter your name."));
});
