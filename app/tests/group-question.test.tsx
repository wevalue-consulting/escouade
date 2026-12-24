import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { GroupChat, waitingLines } from "@/components/channels/group-chat";
import type { GroupMessage } from "@/lib/groups";
import { locale, setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's question in a conversation with two Bots.
 *
 * The person asked Errand Helper which area to do first, and it asked them back. The question was
 * saved and the sidebar badge counted it, but the group conversation drew no question, so Answer on
 * the Bots page opened a conversation with nothing in it to answer and the badge could not be
 * cleared. It now waits above the composer, as it does in a conversation with one Bot, and what
 * the person sends answers it.
 *
 * The group, the inbox, the badge and the answer route are played at the HTTP boundary, the way the
 * server answers them (`server/tests/group-ask-person.integration.test.ts` holds the server to its
 * half). Everything above it is the real GroupChat and the real badge.
 */

const CHANNEL = "group-1";
const ERRANDS = "picked-harness";
const BUDGET = "budget-buddy";
const QUESTION =
  "Where are you starting, and which errands are downtown versus in Riverside?";
const WHY =
  "The best order depends on your starting point and where the errands are.";
const ANSWER =
  "From home. Dry cleaning is downtown, groceries are in Riverside.";
const REPLY = "Do downtown first, then Riverside on the way home.";

function line(
  id: string,
  agentId: string | null,
  text: string,
  status: GroupMessage["status"] = "completed",
): GroupMessage {
  return {
    id,
    channelId: CHANNEL,
    ownerUserId: "me",
    agentId,
    text,
    status,
    createdAt: new Date().toISOString(),
  };
}

let groupService: string | null = null;
let readOnly = false;
// Escouade (#944) : la raison que donne le serveur ; absente, l'écran retombe sur la règle d'avant.
let readOnlyReason: string | undefined;
// Escouade (#701) : qui a créé le groupe, « me » ou un autre membre.
let creator = "me";
let budgetName: string;
let open = true;
let messages: GroupMessage[] = [];
let answers: unknown[] = [];
let groupSends: unknown[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/me")
      return Response.json({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (url.pathname === "/api/agents")
      return Response.json({
        agents: [
          { id: ERRANDS, name: "Errand Helper", avatarSeed: "personal" },
          { id: BUDGET, name: budgetName, avatarSeed: BUDGET },
        ],
      });
    if (url.pathname === `/api/groups/${CHANNEL}`) {
      if (method === "POST") {
        groupSends.push(JSON.parse(String(init?.body)));
        return Response.json({ queued: true }, { status: 202 });
      }
      return Response.json({
        service: groupService,
        readOnly,
        ...(readOnlyReason ? { readOnlyReason } : {}),
        bots: [
          { id: ERRANDS, name: "Errand Helper" },
          { id: BUDGET, name: budgetName },
        ],
        people:
          creator === "me"
            ? [
                {
                  userId: "me",
                  email: "me@example.test",
                  name: null,
                  creator: true,
                },
              ]
            : [
                {
                  userId: creator,
                  email: "autre@example.test",
                  name: "Autre",
                  creator: true,
                },
                {
                  userId: "me",
                  email: "me@example.test",
                  name: null,
                  creator: false,
                },
              ],
        messages,
      });
    }
    if (url.pathname === "/api/approvals")
      return Response.json({
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: open
          ? [
              {
                id: "q-1",
                botId: ERRANDS,
                conversationBotId: ERRANDS,
                // The Bot's own thread in the group, not the channel's.
                threadId: "errand-helper-group-thread",
                channelId: CHANNEL,
                question: QUESTION,
                why: WHY,
                createdAt: "2026-11-08T05:16:39.000Z",
              },
            ]
          : [],
      });
    if (url.pathname === "/api/bots/attention")
      return Response.json({
        lastPingId: null,
        bots: [
          {
            agentId: ERRANDS,
            name: "Errand Helper",
            questions: open ? 1 : 0,
            approvals: 0,
            handoffs: 0,
            unread: 0,
            paused: false,
            notify: "none",
            items: 0,
            tasks: { needsInput: 0, ready: 0, failed: 0 },
          },
        ],
      });
    // As the server answers a group question: closed, the answer posted to the group, and the Bot
    // that asked queued to answer it there.
    if (url.pathname === "/api/approvals/questions/q-1/respond") {
      answers.push(JSON.parse(String(init?.body)));
      open = false;
      messages = [
        ...messages,
        line("person-response:q-1", null, ANSWER),
        line(`person-response:q-1:${ERRANDS}`, ERRANDS, REPLY),
      ];
      return Response.json({ id: "q-1", queued: true });
    }
    throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
  }) as typeof fetch;
});
beforeEach(() => {
  budgetName = "Budget Buddy";
  queryClient.clear();
  open = true;
  groupService = null;
  readOnly = false;
  readOnlyReason = undefined;
  creator = "me";
  answers = [];
  groupSends = [];
  messages = [
    line(
      "m-1",
      null,
      "@Errand Helper which area should I do first on Saturday, downtown or Riverside? One sentence.",
    ),
    line(
      `m-1:${ERRANDS}`,
      ERRANDS,
      "Where are you starting, and which errands are in each area?",
    ),
  ];
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function conversation() {
  return render(
    <QueryClientProvider client={queryClient}>
      <BotsNavBadge />
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
}

test("a Bot's question waits in the group, and answering it there clears the badge", async () => {
  groupService = "Finances";
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });

  // The question is in the conversation it was asked in, with why it was asked.
  const card = await view.findByRole("region", {
    name: "Errand Helper is waiting on your answer",
  });
  expect(card.textContent).toContain(QUESTION);
  expect(card.textContent).toContain(WHY);
  await view.findByRole("img", { name: "1 thing needs you" });

  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    ANSWER,
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  // What they sent is the answer to the question, not a new message to every Bot.
  await waitFor(() => expect(answers).toEqual([{ response: ANSWER }]));
  expect(groupSends).toEqual([]);
  // Answered: the card and the badge go, and the Bot's answer to it is in the conversation.
  await waitFor(() =>
    expect(
      view.queryByRole("region", {
        name: "Errand Helper is waiting on your answer",
      }),
    ).toBeNull(),
  );
  await waitFor(() =>
    expect(view.queryByRole("img", { name: /needs? you/ })).toBeNull(),
  );
  expect(
    (await view.findByText(ANSWER)).closest(".conversation-person-message"),
  ).toBeTruthy();
  expect(
    (await view.findByText(REPLY)).closest(".conversation-reply"),
  ).toBeTruthy();
});

test.each([
  [
    null,
    "no_common_service",
    "me",
    "This group has no service shared by all its members: it is read-only for everyone.",
    "Nobody can write in it, leave it, take anyone out or delete it any more",
  ],
  [
    null,
    undefined,
    "me",
    "This group has no service shared by all its members: it is read-only for everyone.",
    "Nobody can write in it, leave it, take anyone out or delete it any more",
  ],
  [
    "Finances",
    "left_service",
    "me",
    "You no longer belong to this group's service: it is read-only for you.",
    "You can't take anyone out or delete it, so it stays in your groups.",
  ],
  [
    "Finances",
    undefined,
    "autre",
    "You no longer belong to this group's service: it is read-only for you.",
    "You can't leave or delete it, so it stays in your groups.",
  ],
  [
    "Finances",
    "service_retired",
    "me",
    'The service "Finances" is no longer declared: the group is read-only for all its members.',
    "Until this service is declared again, nobody can write in this group, leave it, take anyone out or delete it",
  ],
  [
    "Finances",
    "service_retired",
    "autre",
    'The service "Finances" is no longer declared: the group is read-only for all its members.',
    "Until this service is declared again, nobody can write in this group, leave it, take anyone out or delete it",
  ],
] as const)(
  "#628, #701, #944 : le groupe en lecture seule %s (raison %s, créé par %s) garde son historique sans commandes, et dit pourquoi, pour qui et pourquoi il reste",
  async (service, reason, createdBy, message, stays) => {
    groupService = service;
    readOnly = true;
    readOnlyReason = reason;
    creator = createdBy;
    const consent = { botId: ERRANDS, serverId: "courriel" };
    messages.push(
      { ...line("accord", ERRANDS, "Demande sur mon compte"), consent },
      {
        ...line("accord-autre", ERRANDS, "Texte personnel du tiers"),
        ownerUserId: "autre",
        consent,
      },
    );
    const view = conversation();
    const status = (
      await view.findByText(/You can still read the conversation/)
    ).textContent;
    // Escouade (#944) : pourquoi, et pour qui, d'abord.
    expect(status?.startsWith(message)).toBe(true);
    // Escouade (#701) : pourquoi il reste dans la liste, et qui ne peut plus le quitter.
    expect(status).toContain(stays);
    if (reason === "service_retired") {
      // Ni sortie du service, ni retrait ou écriture que plus personne ne peut faire.
      expect(status).not.toContain("no longer belong");
      expect(status).not.toContain("can take you out");
      expect(status).not.toContain("Members who still belong");
      await view.findByText("Group service: Finances (removed service)");
    } else if (service) await view.findByText("Group service: Finances");
    await view.findByText(messages[0]!.text);
    expect(view.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(
      view.queryByRole("region", {
        name: "Errand Helper is waiting on your answer",
      }),
    ).toBeNull();
    await view.findByText("Demande sur mon compte");
    expect(view.queryByText("Texte personnel du tiers")).toBeNull();
    expect(view.queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(answers).toEqual([]);
    expect(groupSends).toEqual([]);
  },
);

// Escouade (#944) : en français, les mots de l'écran des droits pour un service retiré (#687).
test("#944 : en français, le service retiré se nomme « (service retiré) » et la ligne dit pourquoi", async () => {
  const avant = locale();
  setLocale("fr");
  try {
    groupService = "Finances";
    readOnly = true;
    readOnlyReason = "service_retired";
    creator = "autre";
    const view = conversation();
    await view.findByText("Service du groupe : Finances (service retiré)");
    const ligne = (await view.findByText(/Vous pouvez relire la conversation/))
      .textContent;
    expect(ligne).toBe(
      "Le service « Finances » n'est plus déclaré : le groupe est en lecture seule pour tous ses membres. Vous pouvez relire la conversation. Tant que ce service n'est pas déclaré de nouveau, personne ne peut écrire dans ce groupe, le quitter, en retirer quelqu'un ni le supprimer : il reste dans les groupes de chaque membre.",
    );
  } finally {
    setLocale(avant);
  }
});

test("#557 : le groupe attribue la réponse à Anne", async () => {
  const avant = locale();
  setLocale("fr");
  try {
    budgetName = "Anne";
    messages = [{ ...line("réponse", ERRANDS, REPLY), answeredBy: BUDGET }];
    const view = conversation();
    expect(
      await view.findByText("Errand Helper · réponse d'Anne"),
    ).toBeTruthy();
  } finally {
    setLocale(avant);
  }
});

/*
 * Escouade (#739) : ce que le guide des agents dit d'un message écrit pendant qu'une question attend
 * (`docs/guide/agents.md`, « Qui répond »). Il répond à la question, même avec un `@Nom` tapé ; la
 * puce d'un autre collègue IA en fait un nouveau message, pour ce seul collègue IA, et la question
 * attend toujours.
 */
test("#739 : pendant une question, la puce d'un autre collègue IA envoie au groupe, un @Nom tapé répond", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const card = { name: "Errand Helper is waiting on your answer" };
  await view.findByRole("region", card);
  const editor = await view.findByRole("textbox", { name: "Message" });

  /*
   * Le menu de `@` s'ouvre au curseur : prompt-area mesure sa plage et ne dessine rien pour une
   * plage sans boîte, ce que rend toute plage dans happy-dom. Une ligne de texte, le temps de choisir.
   */
  const rect = Range.prototype.getBoundingClientRect;
  const caret = { x: 8, y: 8, top: 8, left: 8, width: 1, height: 16 };
  Range.prototype.getBoundingClientRect = () =>
    ({ ...caret, right: 9, bottom: 24, toJSON: () => caret }) as DOMRect;
  try {
    await user.click(editor);
    await user.keyboard("@");
    await view.findByRole("listbox", { name: "@ suggestions" });
    await user.keyboard("Budget");
    await user.click(await view.findByRole("option", { name: /Budget Buddy/ }));
  } finally {
    Range.prototype.getBoundingClientRect = rect;
  }
  await user.keyboard("what is left this month?");
  await user.click(view.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(groupSends).toHaveLength(1));
  expect(groupSends[0]).toMatchObject({
    agentId: BUDGET,
    text: "@Budget Buddy what is left this month?",
  });
  expect(answers).toEqual([]);
  expect(view.getByRole("region", card)).toBeTruthy();

  await user.type(editor, "@Budget Buddy, from home.");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(answers).toEqual([{ response: "@Budget Buddy, from home." }]),
  );
  expect(groupSends).toHaveLength(1);
});

/*
 * Escouade (#1873) : la personne a validé, et la réponse du collègue IA n'est pas encore arrivée. La
 * ligne dit ce que dit le serveur, sans bouton ni lien, et la tête ne demande plus de validation.
 */
test.each([true, false])(
  "a waiting line whose decision is taken has nothing left to approve (answering: %s)",
  async (answering) => {
    open = false;
    const reason = "L'action validée a été faite. La réponse n'arrive pas.";
    const waiting: GroupMessage = {
      ...line(`m-1:${BUDGET}`, BUDGET, "", "waiting"),
      reason,
      ...(answering ? { answering } : {}),
    };
    messages = [line("m-1", null, "Écris à Bob."), waiting];
    expect(waitingLines(messages)).toEqual(answering ? [] : [waiting.id]);
    // Le lien « Ouvrir » d'une ligne qui attend demande un routeur.
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => <GroupChat channelId={CHANNEL} />,
      }),
      history: createMemoryHistory(),
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const said = await view.findByText(
      (_text, element) =>
        element?.tagName === "P" &&
        element.textContent?.startsWith(reason) === true,
    );
    expect(said.getAttribute("role")).toBe(answering ? "status" : null);
    expect(said.querySelector("a") === null).toBe(answering);
    const head = said
      .closest(`[data-speaker="${BUDGET}"]`)
      ?.querySelector("[data-speaker-state]");
    await waitFor(() =>
      expect(head?.getAttribute("data-speaker-state")).toBe(
        answering ? "thinking" : "waiting",
      ),
    );
  },
);
