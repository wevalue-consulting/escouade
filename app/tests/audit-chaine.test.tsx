// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#83) : sous une entrée du registre, « Suivre cette demande » filtre le registre sur sa
 * chaîne, demandé au serveur, et la chip se retire comme les autres.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());

const originalFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const CHAINE = "11111111-1111-4111-8111-111111111111";
const DANS_LA_CHAINE = {
  id: "00000000-0000-4000-8000-000000000001",
  actorUserId: "dana",
  initiatorKind: "person",
  initiatorId: null,
  eventType: "mcp.call_succeeded",
  targetType: "mcp_tool",
  targetId: "composio-gmail/GMAIL_SEND_EMAIL",
  payload: {
    bot: "inbox",
    server: "composio-gmail",
    tool: "GMAIL_SEND_EMAIL",
    effect: "write",
    chaine: CHAINE,
  },
  createdAt: "2026-11-06T15:20:00.000Z",
};
const SANS_CHAINE = {
  ...DANS_LA_CHAINE,
  id: "00000000-0000-4000-8000-000000000002",
  payload: { bot: "inbox", action: "computer_click" },
  eventType: "computer.action_allowed",
  targetType: "computer",
  targetId: "inbox",
  createdAt: "2026-11-07T15:20:00.000Z",
};

function renderPage(Page: () => ReactElement = () => <AuditPage ask />) {
  const listed: URL[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://127.0.0.1");
      if (url.pathname === "/api/admin/audit-events") {
        listed.push(url);
        const events = url.searchParams.get("chaine")
          ? [DANS_LA_CHAINE]
          : [DANS_LA_CHAINE, SANS_CHAINE];
        return Response.json({ events });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: "inbox", name: "Inbox triage" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, listed };
}

test("suivre une demande filtre le registre sur sa chaîne, demandé au serveur", async () => {
  const { view, listed } = renderPage();
  await view.findByText("2 events");
  // Seule l'entrée qui porte une chaîne offre de la suivre.
  const suivre = view.getAllByRole("button", { name: "Follow this request" });
  expect(suivre).toHaveLength(1);

  fireEvent.click(suivre[0] as HTMLElement);
  await view.findByText("1 event");
  expect(listed.at(-1)?.searchParams.get("chaine")).toBe(CHAINE);
  const chips = [...view.container.querySelectorAll("[data-audit-chip]")].map(
    (chip) => chip.textContent,
  );
  expect(chips).toEqual(["Request: 11111111"]);
  // La demande suivie n'offre plus de se suivre elle-même.
  expect(
    view.queryAllByRole("button", { name: "Follow this request" }),
  ).toHaveLength(0);

  fireEvent.click(
    view.getByRole("button", { name: "Remove Request: 11111111" }),
  );
  // Retirée, le registre entier revient (déjà demandé, il sort du cache).
  await view.findByText("2 events");
  expect(view.container.querySelectorAll("[data-audit-chip]")).toHaveLength(0);
});

/** La page, et l'adresse qui change pendant qu'elle est ouverte. */
function PageEtAdresse() {
  const [chaine, setChaine] = useState<string | undefined>();
  return (
    <>
      <button onClick={() => setChaine(CHAINE)} type="button">
        Aller à la demande
      </button>
      <AuditPage ask chaine={chaine} />
    </>
  );
}

test("une demande nommée dans l'adresse est suivie, même quand la page est déjà ouverte", async () => {
  const { view, listed } = renderPage(PageEtAdresse);
  await view.findByText("2 events");
  fireEvent.click(view.getByRole("button", { name: "Aller à la demande" }));
  await view.findByText("1 event");
  expect(listed.at(-1)?.searchParams.get("chaine")).toBe(CHAINE);
  expect(
    [...view.container.querySelectorAll("[data-audit-chip]")].map(
      (chip) => chip.textContent,
    ),
  ).toEqual(["Request: 11111111"]);
});
