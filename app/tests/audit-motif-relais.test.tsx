// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  type AuditEvent,
  decisionDetails,
} from "@/components/audit/audit-cells";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import { REFUSED_VIEW } from "@/lib/audit/outcome";
import { MOTIFS_DE_REFUS_DE_RELAIS } from "@/lib/audit/relais";
import { setLocale } from "@/lib/i18n";
import { seedAuditPage } from "./seed-audit-page";

/**
 * Escouade (#399) : la colonne « Décision » du registre dit pourquoi un passage de relais a été
 * refusé. Avant, elle disait « Refusé » seul, quel que soit le motif (`reason`) de la ligne
 * `agent.handoff_refused`.
 *
 * Les lignes ont la forme que le serveur écrit (`handoffRefusedRow` de `server/src/agents/handoff.ts`,
 * `channels/group.ts`) ; `private_share_denied` et `private_share_not_shown_whole` sont celles de
 * `server/tests/relais-refuse-partage-prive.integration.test.ts`.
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

const BOT = "bot-assistant";

function refusDeRelais(reason: unknown, id = "e1"): AuditEvent {
  return {
    id,
    actorUserId: "person",
    initiatorKind: "person",
    initiatorId: null,
    eventType: "agent.handoff_refused",
    targetType: "agent",
    targetId: BOT,
    createdAt: new Date(Date.UTC(2026, 11, 6, 9, 0, 0)).toISOString(),
    payload: {
      bot: BOT,
      from: BOT,
      target: "Research",
      run: "run-1",
      depth: 0,
      ...(reason === undefined ? {} : { reason }),
    },
  };
}

/** Chaque motif que le serveur écrit, et la phrase française que la colonne en dit. */
const MOTIFS_EN_FRANCAIS: Record<string, string> = {
  person_declined: "L'agent l'a refusé quand on le lui a demandé.",
  // Revue de la PR 407 : « le plus souvent », la porte écrivant ce motif dans d'autres cas, rares.
  approval:
    "Refusé à la validation sans redemander à l'agent. Le plus souvent, le même passage de relais venait d'être refusé dans cette conversation, ou attendait encore sa réponse.",
  private_share_denied:
    "L'agent a refusé de partager sa conversation privée avec le collègue IA d'une autre personne.",
  private_share_not_shown_whole:
    "Refusé avant d'être demandé à l'agent : la carte de validation n'aurait pas montré en entier ce qui serait parti de sa conversation privée.",
  depth_cap:
    "Plafond de profondeur atteint : ce relais serait allé plus loin que ce déploiement le permet.",
  fanout_cap:
    "Plafond atteint : ce tour avait déjà sollicité autant de collègues IA que ce déploiement le permet.",
  fan_out_cap:
    "Plafond atteint : ce tour avait déjà sollicité autant de collègues IA que ce déploiement le permet.",
  not_granted:
    "Ce collègue IA n'a pas le droit de passer le relais à celui-ci. Un administrateur l'accorde.",
  no_such_bot: "Aucun collègue IA de ce nom que la personne puisse joindre.",
  ambiguous_bot:
    "Plusieurs collègues IA portent ce nom : aucun n'a été choisi.",
  self: "Le collègue IA s'est désigné lui-même.",
  paused: "Le collègue IA demandé est en pause.",
  duplicate:
    "Exactement la même demande avait déjà été faite à ce collègue IA.",
  no_task: "Le relais ne disait pas ce qui était demandé.",
  no_thread:
    "Le tour n'était dans aucune conversation où la réponse aurait pu arriver.",
  no_actor:
    "La personne pour qui le relais était fait n'a pas pu être confirmée.",
};

describe("#399 : le motif d'un refus de relais, en français, sous « Refusé »", () => {
  test("chaque motif de la colonne a son test ici, et chaque motif testé est dit par la colonne", () => {
    expect([...MOTIFS_DE_REFUS_DE_RELAIS].sort()).toEqual(
      Object.keys(MOTIFS_EN_FRANCAIS).sort(),
    );
  });

  for (const [motif, phrase] of Object.entries(MOTIFS_EN_FRANCAIS)) {
    test(`motif « ${motif} »`, () => {
      setLocale("fr");
      expect(decisionDetails(refusDeRelais(motif))).toEqual([phrase]);
      // Sur une page que tout le monde peut ouvrir (Paramètres → Activité), le même motif.
      expect(decisionDetails(refusDeRelais(motif), false)).toEqual([phrase]);
    });
  }

  test("un motif inconnu est montré tel quel, et une ligne sans motif n'ajoute rien", () => {
    setLocale("fr");
    expect(decisionDetails(refusDeRelais("nouveau_motif"))).toEqual([
      "Motif : nouveau_motif",
    ]);
    expect(decisionDetails(refusDeRelais(undefined))).toEqual([]);
    expect(decisionDetails(refusDeRelais(42))).toEqual([]);
  });

  test("seul un refus de relais lit `reason` ainsi", () => {
    setLocale("fr");
    const offert: AuditEvent = {
      ...refusDeRelais("depth_cap"),
      eventType: "agent.handoff_offered",
    };
    expect(decisionDetails(offert)).toEqual([]);
  });
});

async function renderAudit(events: AuditEvent[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  seedAuditPage(queryClient, "", { events });
  seedAuditPage(queryClient, REFUSED_VIEW, { events });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: BOT, name: "Assistant" },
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

test("dans la vue « Refusés », la colonne « Décision » dit le motif sous « Refusé »", async () => {
  const view = await renderAudit([
    refusDeRelais("private_share_denied", "e1"),
    refusDeRelais("private_share_not_shown_whole", "e2"),
  ]);
  fireEvent.click(view.getByRole("button", { name: "Blocked" }));
  await waitFor(() =>
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(2),
  );
  const decisions = [...view.container.querySelectorAll("tbody tr")].map(
    (tr) => tr.querySelector("[data-column=decision]")?.textContent ?? "",
  );
  // Les tests de composants tournent en anglais (`tests/preload.ts`) : la phrase anglaise du motif.
  expect(decisions).toEqual([
    "BlockedA person declined to share their private conversation with another person's Bot.",
    "BlockedRefused before asking a person: the approval card would not have shown in full what would have left their private conversation.",
  ]);
});
