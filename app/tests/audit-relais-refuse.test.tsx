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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import { REFUSED_VIEW } from "@/lib/audit/outcome";
import { seedAuditPage } from "./seed-audit-page";

/**
 * Escouade (#394) : un passage de relais que la personne refuse à la carte de validation, sur la page
 * du registre. Les lignes ont la forme que le serveur écrit
 * (`server/tests/relais-refuse-validation.integration.test.ts`) : la demande, la décision, et le refus
 * du relais, `agent.handoff_refused` avec `reason: person_declined`.
 *
 * Avant #394, le refus du relais n'était pas écrit : seule la décision le disait, et la vue
 * « Refusés » ne la montre pas (#364, tranché). Le refus du relais y est : la page demande son type au
 * serveur (`REFUSED_VIEW`), le dit « refusé » et nomme le collègue IA qui a voulu passer le relais.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const BOT = "bot-assistant";
const OWNER = "person";

let clock = 0;
function row(
  eventType: string,
  targetType: string,
  payload: Record<string, unknown>,
) {
  clock += 1;
  return {
    id: `e${clock}`,
    actorUserId: OWNER,
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType,
    targetId: targetType === "approval" ? `approval-${clock}` : BOT,
    payload: { bot: BOT, ...payload },
    createdAt: new Date(Date.UTC(2026, 11, 6, 9, 0, clock)).toISOString(),
  };
}

const ASKED = row("approval.evaluated", "approval", {
  decidedBy: "policy",
  tool: "bot/message_bot",
  effect: "delegate",
  scope: "Research",
  outcome: {
    behaviour: "ask",
    source: "default",
    reason: "You asked to review changes before they happen.",
  },
});
const DENIED = row("approval.person_decided", "approval", {
  decidedBy: "person",
  decision: "deny",
  tool: "bot/message_bot",
  scope: "Research",
});
const REFUSED = row("agent.handoff_refused", "agent", {
  from: BOT,
  target: "Research",
  run: "run-1",
  depth: 0,
  reason: "person_declined",
});

async function renderAudit() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  // « Tout » : les trois lignes. « Refusés » : ce que le serveur rend pour la requête de la vue.
  seedAuditPage(queryClient, "", { events: [REFUSED, DENIED, ASKED] });
  seedAuditPage(queryClient, REFUSED_VIEW, { events: [REFUSED] });
  const roster = [{ id: BOT, name: "Assistant" }];
  queryClient.setQueryData(agentKeys.list(false), roster);
  queryClient.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByText("Decision");
  return view;
}

/** Chaque ligne dessinée : quoi, quel collègue IA, la décision, et le résultat qui la colore. */
function drawn(container: HTMLElement) {
  return [...container.querySelectorAll("tbody tr")].map((tr) => {
    const cell = (column: string) =>
      tr.querySelector(`[data-column=${column}]`)?.textContent ?? "";
    const [what = ""] = [
      ...tr.querySelectorAll("[data-column=what] > div"),
    ].map((line) => line.textContent ?? "");
    return {
      what,
      bot: cell("bot"),
      decision: cell("decision"),
      outcome: tr.getAttribute("data-outcome"),
    };
  });
}

test("« Refusés » montre le relais refusé à la carte, dit refusé, au nom du collègue IA", async () => {
  const view = await renderAudit();
  fireEvent.click(view.getByRole("button", { name: "Blocked" }));
  await waitFor(() => expect(drawn(view.container)).toHaveLength(1));

  expect(drawn(view.container)).toEqual([
    {
      what: "Hand work to another Bot",
      bot: "AssistantStarted by a person",
      // Escouade (#399) : et son motif, sous « Refusé ».
      decision: "BlockedA person denied it when asked.",
      outcome: "refused",
    },
  ]);
});

test("dans « Tout », le refus du relais est à côté de la décision de la personne, les deux refusés", async () => {
  const view = await renderAudit();
  expect(
    drawn(view.container).map(({ what, decision, outcome }) => ({
      what,
      decision,
      outcome,
    })),
  ).toEqual([
    {
      what: "Hand work to another Bot",
      decision: "BlockedA person denied it when asked.",
      outcome: "refused",
    },
    {
      what: "Ask another Bot",
      decision: "Denied by a person",
      outcome: "refused",
    },
    {
      what: "Ask another Bot",
      decision:
        "Asked a person firstYou asked to review changes before they happen.",
      outcome: "allowed",
    },
  ]);
});
