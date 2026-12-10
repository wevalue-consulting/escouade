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
import { cleanup, render } from "@testing-library/react";
import type { AuditEvent } from "@/components/audit/audit-cells";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import { setLocale } from "@/lib/i18n";
import { seedAuditPage } from "./seed-audit-page";

/**
 * Escouade (#771) : sur une instance à services, l'écran du registre (Administration → Registre) ne
 * montre le texte d'aucune question qu'un collègue IA a posée à une personne (`ask_person`).
 *
 * L'écran ne lit ses lignes que par `GET /api/admin/audit-events` (`auditEventsQueryOptions`), et
 * les montre telles qu'elle les rend : la colonne « Décision » d'une question qui n'a joint personne
 * dit ce que la route a levé (`failure`). Les lignes ci-dessous ont la forme que cette route rend,
 * avec et sans services, dans `server/tests/cloisonnement-deux-services.integration.test.ts`
 * (bloc « #771 ») : sur une instance à services, la question écrite depuis #771 n'a que sa longueur,
 * et celle écrite avant arrive sans son texte (`withheld`), même marquée `ownerOnly`. Le témoin sans
 * services, où la ligne marquée arrive entière (#587), montre que l'écran dirait ce texte s'il le
 * recevait.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const BOT = "bot-dossiers";
const AT = new Date(Date.UTC(2026, 11, 10, 9, 0, 0)).toISOString();
/** Ce que la question reprend du travail de la personne : un dossier de son service. */
const DOSSIER = "dossier de reclassement de Mme Exemple";
const REFUS = "That did not reach anybody: nobody could be asked just now.";

function ligne(
  id: string,
  eventType: "agent.escalated" | "agent.escalation_failed",
  payload: Record<string, unknown>,
): AuditEvent {
  return {
    id,
    actorUserId: "person",
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType: "agent",
    targetId: BOT,
    createdAt: AT,
    payload: { bot: BOT, run: `run-${id}`, ...payload },
  };
}

/** La page telle que l'API la rend sur une instance à services. */
const AVEC_SERVICES = [
  // Écrite depuis #771 : la longueur seule.
  ligne("q1", "agent.escalated", {
    reached: "the person in the source conversation",
    characters: 87,
  }),
  // Écrite avant, avec son texte et sa marque : relue sans le texte.
  ligne("q2", "agent.escalation_failed", {
    reason: REFUS,
    ownerOnly: true,
    withheld: ["question", "failure"],
  }),
];

/** La même ligne d'avant, telle que l'API la rend sans services : entière (#587). */
const SANS_SERVICES = [
  ligne("q2", "agent.escalation_failed", {
    question: `Faut-il transmettre le ${DOSSIER} ?`,
    reason: REFUS,
    failure: `File refusée pour le ${DOSSIER}`,
    ownerOnly: true,
  }),
];

async function renderAudit(events: AuditEvent[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  seedAuditPage(queryClient, "", { events });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: BOT, name: "Dossiers" },
  ]);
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

test("sur une instance à services, chaque question a sa ligne, sans son texte", async () => {
  const view = await renderAudit(AVEC_SERVICES);

  const rows = [...view.container.querySelectorAll("tbody tr")];
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.textContent).toContain("Pass work to a person");
    expect(row.textContent).toContain("Dossiers");
  }
  expect(view.container.textContent).not.toContain(DOSSIER);
});

test("témoin sans services : l'écran montre ce que la route a levé, quand l'API le lui rend", async () => {
  const view = await renderAudit(SANS_SERVICES);

  const decision = view.container.querySelector(
    "tbody tr [data-column=decision]",
  );
  expect(decision?.textContent).toContain(`File refusée pour le ${DOSSIER}`);
});
