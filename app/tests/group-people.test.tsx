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
  readOnlyReason?: string,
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
      ...(readOnlyReason ? { readOnlyReason } : {}),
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
  expect(view.queryByText(/read-only/)).toBeNull();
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

const LEFT =
  "You no longer belong to this group's service: it is read-only for you.";
const NO_COMMON =
  "This group has no service shared by all its members: it is read-only for everyone.";
const RETIRED =
  'The service "Finances" is no longer declared: the group is read-only for all its members.';
const NOBODY =
  "Nobody can write in it, leave it, take anyone out or delete it any more, so it stays in every member's groups.";
const UNTIL_DECLARED =
  "Until this service is declared again, nobody can write in this group, leave it, take anyone out or delete it, so it stays in every member's groups.";

/*
 * Escouade (#944) : la raison vient du serveur. Sans elle (`undefined`), l'écran retombe sur la règle
 * d'avant : un service, c'est que la personne en est sortie ; aucun, pas de service commun.
 */
test.each([
  [
    "Finances",
    "left_service",
    "a member",
    [ALEX_CREATOR, ME_MEMBER],
    LEFT,
    "You can't leave or delete it, so it stays in your groups. The person who started it can take you out if they still belong to the service.",
  ],
  [
    "Finances",
    "left_service",
    "its creator",
    [ME, ALEX],
    LEFT,
    "You can't take anyone out or delete it, so it stays in your groups. Members who still belong to the service can write in it and leave it.",
  ],
  [
    "Finances",
    undefined,
    "a member",
    [ALEX_CREATOR, ME_MEMBER],
    LEFT,
    "The person who started it can take you out if they still belong to the service.",
  ],
  [
    null,
    "no_common_service",
    "a member",
    [ALEX_CREATOR, ME_MEMBER],
    NO_COMMON,
    NOBODY,
  ],
  [null, "no_common_service", "its creator", [ME, ALEX], NO_COMMON, NOBODY],
  [null, undefined, "its creator", [ME, ALEX], NO_COMMON, NOBODY],
  [
    "Finances",
    "service_retired",
    "a member",
    [ALEX_CREATOR, ME_MEMBER],
    RETIRED,
    UNTIL_DECLARED,
  ],
  [
    "Finances",
    "service_retired",
    "its creator",
    [ME, ALEX],
    RETIRED,
    UNTIL_DECLARED,
  ],
] as const)(
  "#701, #944 : en lecture seule (service %s, raison %s), %s n'a ni Quitter ni Retirer, et lit pourquoi, pour qui et pourquoi le groupe reste",
  async (service, reason, _who, members, why, stays) => {
    serving([...members], true, service, reason);
    const view = draw();
    fireEvent.click(await view.findByRole("button", { name: "2 people" }));
    await view.findByText("Alex");
    expect(view.queryByRole("button", { name: "Leave this group" })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Remove alex@example.test" }),
    ).toBeNull();
    expect(view.queryByRole("textbox", { name: "Their email" })).toBeNull();
    const description =
      view.getByText(/You can view the membership list/).textContent ?? "";
    // Escouade (#944) : la fenêtre dit d'abord pourquoi, et pour qui, comme la conversation.
    expect(description.startsWith(why)).toBe(true);
    expect(description).toContain(stays);
    // Rien ne dit plus « lecture seule » sans dire pour qui.
    expect(description).not.toContain("This group is read-only.");
    if (reason === "service_retired") {
      // Personne ne peut plus retirer quelqu'un ni écrire : l'écran ne le promet à personne.
      expect(description).not.toContain("can take you out");
      expect(description).not.toContain("Members who still belong");
      expect(description).not.toContain("no longer belong");
    }
  },
);
