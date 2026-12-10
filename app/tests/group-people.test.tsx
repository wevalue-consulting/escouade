import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { settleReactWork } from "./settle-react-work";

/**
 * Who is in a group, from a button in its top bar: the people in it, taking someone out or leaving,
 * and adding someone by email. It used to float above the composer.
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

let people: Record<string, unknown>[] = [];
const requests: string[] = [];
function serving(
  initial: Record<string, unknown>[],
  readOnly = false,
  service: string | null = null,
) {
  people = initial;
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      requests.push(`${method} ${url} ${init?.body ?? ""}`);
      if (method === "POST") {
        people = [
          ...people,
          {
            userId: "u3",
            email: "sam@example.test",
            name: "Sam",
            creator: false,
          },
        ];
      }
      return Response.json({ ok: true });
    }
    if (url === "/api/me") {
      return Response.json({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    }
    return Response.json({
      service,
      bots: [],
      people,
      messages: [],
      readOnly,
    });
  }) as unknown as typeof fetch;
}

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <GroupPeopleButton channelId="group-1" />
    </QueryClientProvider>,
  );
}

const ME = {
  userId: "me",
  email: "me@example.test",
  name: null,
  creator: true,
};
const ALEX = {
  userId: "u2",
  email: "alex@example.test",
  name: "Alex",
  creator: false,
};

test("the top bar says how many people are in the group", async () => {
  serving([ME, ALEX]);
  const view = draw();
  expect(await view.findByRole("button", { name: "2 people" })).toBeTruthy();
});

test("the creator sees everyone and can take another person out", async () => {
  serving([ME, ALEX]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  expect(await view.findByText("Alex")).toBeTruthy();
  expect(view.getByText("You")).toBeTruthy();
  fireEvent.click(
    view.getByRole("button", { name: "Remove alex@example.test" }),
  );
  await waitFor(() =>
    expect(requests).toContain("DELETE /api/groups/group-1/members/u2 "),
  );
});

test("adding someone by email lists them without reopening the dialog", async () => {
  serving([ME]);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "1 person" }));
  const user = userEvent.setup({ document });
  await user.type(
    await view.findByRole("textbox", { name: "Their email" }),
    "sam@example.test",
  );
  fireEvent.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(requests).toContain(
      'POST /api/groups/group-1/members {"email":"sam@example.test"}',
    ),
  );
  expect(await view.findByText("Sam")).toBeTruthy();
});

test("#628 : la liste des membres reste consultable en lecture seule", async () => {
  serving([ME, ALEX], true);
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  await view.findByText("Alex");
  expect(view.queryByRole("textbox", { name: "Their email" })).toBeNull();
  expect(
    view.queryByRole("button", { name: "Remove alex@example.test" }),
  ).toBeNull();
});

/*
 * Escouade (#701) : qui dispose de Quitter et de Retirer, dans les deux états du groupe, comme le
 * dit le guide des agents (« Conversation de groupe », « Groupe en lecture seule »).
 */
const ALEX_CREATOR = { ...ALEX, creator: true };
const ME_MEMBER = { ...ME, creator: false };

test("#701 : en écriture, la personne qui a créé le groupe a Retirer en face des autres, pas Quitter", async () => {
  serving([ME, ALEX], false, "Finances");
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  expect(
    await view.findByRole("button", { name: "Remove alex@example.test" }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Leave this group" })).toBeNull();
  expect(view.queryByText(/This group is read-only/)).toBeNull();
});

test("#701 : en écriture, un autre membre a Quitter sur sa ligne, et ne retire personne", async () => {
  serving([ALEX_CREATOR, ME_MEMBER], false, "Finances");
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "2 people" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Leave this group" }),
  );
  await waitFor(() =>
    expect(requests).toContain("DELETE /api/groups/group-1/members/me "),
  );
  expect(
    view.queryByRole("button", { name: "Remove alex@example.test" }),
  ).toBeNull();
});

test.each([
  [
    "Finances",
    "a member",
    [ALEX_CREATOR, ME_MEMBER],
    "You can't leave or delete it, so it stays in your groups. The person who started it can take you out if they still belong to the service.",
  ],
  [
    "Finances",
    "its creator",
    [ME, ALEX],
    "You can't take anyone out or delete it, so it stays in your groups. Members who still belong to the service can write in it and leave it.",
  ],
  [
    null,
    "a member",
    [ALEX_CREATOR, ME_MEMBER],
    "Nobody can write in it, leave it, take anyone out or delete it any more, so it stays in every member's groups.",
  ],
  [
    null,
    "its creator",
    [ME, ALEX],
    "Nobody can write in it, leave it, take anyone out or delete it any more, so it stays in every member's groups.",
  ],
] as const)(
  "#701 : en lecture seule (service %s), %s n'a ni Quitter ni Retirer, et lit pourquoi le groupe reste",
  async (service, _who, members, why) => {
    serving([...members], true, service);
    const view = draw();
    fireEvent.click(await view.findByRole("button", { name: "2 people" }));
    await view.findByText("Alex");
    expect(view.queryByRole("button", { name: "Leave this group" })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Remove alex@example.test" }),
    ).toBeNull();
    expect(view.queryByRole("textbox", { name: "Their email" })).toBeNull();
    expect(view.getByText(/This group is read-only/).textContent).toContain(
      why,
    );
  },
);
