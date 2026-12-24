// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ANCIENNE_ENTREE_RESTE,
  OLD_ENTRY_STAYS,
} from "@openbot/shared/agenda-event";
import {
  INVITATION_REASON,
  MICROSOFT_EVENT,
  NO_INVITATION_REASON,
} from "@openbot/shared/microsoft-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { authKeys } from "@/lib/auth/queries";
import {
  type ActivityItem,
  botLifecycleKeys,
} from "@/lib/bot-lifecycle/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import { approvalReasonForPerson } from "@/lib/i18n/approval-reasons";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#470) : dans l'activité d'un collègue IA, interface en français, une validation en
 * attente se lisait « Click the link “Python” on fr.wikipedia.org · … · Sending something to other
 * people asks you every time. » La ligne s'écrit maintenant comme sa carte (#255), avec ce que le
 * serveur lui joint (`approval`, `server/src/activity/activity.ts`).
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = "assistant";
const REASON = "Sending something to other people asks you every time.";

/** Une validation en attente, telle que `GET /api/bots/:id/activity` la rend. */
const pending = (overrides: Partial<ActivityItem> = {}): ActivityItem => ({
  id: "approval:a1",
  kind: "approval",
  title: "Click the link “Python” on fr.wikipedia.org",
  detail: REASON,
  status: "waiting for you",
  at: new Date().toISOString(),
  channelId: null,
  needsYou: true,
  stoppable: false,
  cancellable: false,
  approval: {
    action: {
      toolRef: "computer_click",
      scope: "fr.wikipedia.org",
      target: { element: { role: "link", name: "Python" } },
    },
    policy: {
      reason: REASON,
      reasonId: "kind_asks_every_time",
      kind: "sending",
    },
  },
  ...overrides,
});

async function drawn(items: ActivityItem[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(botLifecycleKeys.activity(BOT), {
    inProgress: items,
    scheduled: [],
    completed: [],
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "personal",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "personne",
    email: "personne@example.test",
    role: "user",
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <BotActivitySections agentId={BOT} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByText(/^(En cours|In progress)$/);
  return view;
}

test("une validation en attente se lit en français, demande et raison", async () => {
  const view = await drawn([pending()]);
  const title = await view.findByText(
    "Cliquer sur le lien « Python » sur fr.wikipedia.org",
  );
  expect(title.getAttribute("title")).toBe(
    "Cliquer sur le lien « Python » sur fr.wikipedia.org",
  );
  const text = view.container.textContent ?? "";
  expect(text).toContain(
    "Envoyer quelque chose à d'autres personnes vous est soumis à chaque fois.",
  );
  expect(text).not.toContain("Click the link");
  expect(text).not.toContain(REASON);
});

/*
 * En anglais aussi, la ligne s'écrit avec ce que le serveur joint, comme la carte : `title` n'est
 * plus lu dès que le champ est là. Le titre du serveur est ici volontairement différent, pour que le
 * test dise quel chemin a écrit la ligne.
 */
test("en anglais, la ligne s'écrit aussi avec ce que le serveur joint, mot pour mot", async () => {
  setLocale("en");
  try {
    const view = await drawn([pending({ title: "Ancien titre du serveur" })]);
    expect(
      await view.findByText("Click the link “Python” on fr.wikipedia.org"),
    ).toBeTruthy();
    const text = view.container.textContent ?? "";
    expect(text).toContain(REASON);
    expect(text).not.toContain("Ancien titre du serveur");
  } finally {
    setLocale("fr");
  }
});

test("en anglais, le profil conserve l'avertissement du bloc sans invités", async () => {
  setLocale("en");
  try {
    const reason = `${NO_INVITATION_REASON} Vérifiez aussi le site indiqué.`;
    const view = await drawn([
      pending({
        detail: reason,
        approval: {
          action: { toolRef: MICROSOFT_EVENT, scope: "microsoft-365" },
          policy: { reason },
        },
      }),
    ]);
    expect(view.container.textContent).toContain(
      "Outlook won't send any invitations. Vérifiez aussi le site indiqué.",
    );
  } finally {
    setLocale("fr");
  }
});

test.each([
  ["fr", ANCIENNE_ENTREE_RESTE],
  ["en", OLD_ENTRY_STAYS],
] as const)(
  "#2016 en %s, la raison d'un événement rappelle que l'ancienne entrée reste",
  (langue, phrase) => {
    setLocale(langue);
    try {
      expect(
        approvalReasonForPerson(
          { reason: `${INVITATION_REASON} ${ANCIENNE_ENTREE_RESTE}` },
          { toolRef: MICROSOFT_EVENT, args: { subject: "Point" } },
        ),
      ).toEndWith(phrase);
    } finally {
      setLocale("fr");
    }
  },
);

test("d'un serveur plus ancien, sans ce qu'il joint, la ligne garde ce qu'elle disait", async () => {
  const { approval: _, ...older } = pending();
  const view = await drawn([older]);
  expect(
    await view.findByText("Click the link “Python” on fr.wikipedia.org"),
  ).toBeTruthy();
});

test("le titre d'une exécution élide le nom de la routine", async () => {
  const view = await drawn([
    pending({ kind: "routine", title: "Run of Archives", approval: undefined }),
  ]);
  expect(view.getByText("Exécution d'Archives").title).toBe(
    "Exécution d'Archives",
  );
});
