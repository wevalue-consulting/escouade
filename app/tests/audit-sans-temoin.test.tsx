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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { type AuditEvent, StartedByCell } from "@/components/audit/audit-cells";
import { agentKeys } from "@/lib/agents/queries";
import { auditKeys } from "@/lib/audit/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { Route as AdminAuditRoute } from "@/routes/_authed/admin/audit";
import { seedAuditPage } from "./seed-audit-page";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#945) : la vue « Sans témoin » du registre et la couleur de sa colonne « Lancé par »
 * disent la même chose de chaque initiateur. La consultation entre collègues IA avait la couleur
 * d'un tour que personne ne suit, mais la vue la laissait de côté : un RSSI qui cliquait « Sans
 * témoin » ne voyait pas les lectures d'un collègue consulté pendant une tâche programmée.
 *
 * La consigne d'une question au registre dit la même liste : `server/tests/audit-ask.test.ts`.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** Chaque initiateur du menu « Lancé par » (`startedByChoices`). */
const INITIATEURS = [
  "person",
  "routine",
  "handoff",
  "consultation",
  "responsibility",
  "memory",
  "deployment",
];

/** Les initiateurs que la vue « Sans témoin » demande au serveur, lus dans la requête de la page. */
async function initiateursDeLaVue(): Promise<string[]> {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  seedAuditPage(queryClient, "", { events: [] });
  queryClient.setQueryData(agentKeys.list(false), []);
  queryClient.setQueryData(agentKeys.list(true), []);
  const Page = AdminAuditRoute.options.component as ComponentType;
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Page /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await userEvent
    .setup({ document })
    .click(await view.findByRole("button", { name: "Nobody watching" }));
  const demandee = await waitFor(() => {
    const search = queryClient
      .getQueryCache()
      .findAll({ queryKey: auditKeys.list().slice(0, 2) })
      .map((query) => (query.queryKey[2] as { search: string }).search)
      .find((search) => search.includes("initiatorKind="));
    if (!search) throw new Error("La vue n'a rien demandé au serveur.");
    return search;
  });
  return (
    new URLSearchParams(demandee.slice(1)).get("initiatorKind")?.split(",") ??
    []
  );
}

/** La colonne « Lancé par » d'une ligne lancée par cet initiateur a-t-elle la couleur d'avertissement. */
function enAvertissement(initiatorKind: string): boolean {
  const ligne = {
    id: "e1",
    actorUserId: null,
    initiatorKind,
    initiatorId: initiatorKind === "person" ? null : "x",
    eventType: "mcp.call_succeeded",
    targetType: "mcp_tool",
    targetId: "grist/list_records",
    payload: { bot: "subventions" },
    createdAt: "2026-12-15T10:00:00Z",
  } as AuditEvent;
  const view = render(<StartedByCell event={ligne} nameFor={(id) => id} />);
  const marque = view.container.querySelector(".text-warning") !== null;
  view.unmount();
  return marque;
}

test("la vue « Sans témoin » demande la consultation entre collègues IA", async () => {
  expect(await initiateursDeLaVue()).toContain("consultation");
});

test("la vue « Sans témoin » et la couleur de « Lancé par » disent la même chose de chaque initiateur", async () => {
  const vue = await initiateursDeLaVue();
  for (const kind of INITIATEURS)
    expect({ kind, vue: vue.includes(kind) }).toEqual({
      kind,
      vue: enAvertissement(kind),
    });
  // Rien dans la vue que le menu ne propose pas.
  expect(vue.filter((kind) => !INITIATEURS.includes(kind))).toEqual([]);
});
