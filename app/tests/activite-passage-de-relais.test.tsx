// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personError } from "@openbot/shared/person-messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BotActivitySections as Sections } from "@/components/bot-profile/activity";
import { authKeys } from "@/lib/auth/queries";
import { stopHandoffMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  type ActivityItem,
  botLifecycleKeys,
} from "@/lib/bot-lifecycle/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#740) : dans l'activité d'un collègue IA, interface en français, un relais entre
 * collègues IA (`handoff`, `server/src/activity/activity.ts`) s'appelait « Tâche confiée ». C'est le
 * mot que **Sujets** donne à la tâche démarrée depuis un point de suivi (`server/src/tasks/`) : une
 * personne ne savait pas de laquelle il s'agissait. Le relais s'appelle « Passage de relais », comme
 * dans le glossaire, son détail s'accorde (« Confié à », « Demandé par »), et l'échec de son arrêt le
 * nomme de même.
 *
 * Le libellé de la ligne est écrit au chargement du module, par `t()`, et les tests de composants
 * tournent en anglais (`tests/preload.ts`) : le module de l'activité est chargé à neuf, en français,
 * sous une autre adresse (`?fr-740`), comme `galerie-en-francais.test.ts`.
 */

const realFetch = globalThis.fetch;
let BotActivitySections: typeof Sections;

beforeAll(async () => {
  GlobalRegistrator.register();
  setLocale("fr");
  const activity = join(
    import.meta.dir,
    "..",
    "src",
    "components",
    "bot-profile",
    "activity.tsx",
  );
  ({ BotActivitySections } = (await import(`${activity}?fr-740`)) as {
    BotActivitySections: typeof Sections;
  });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = "assistant";

/** Un relais, tel que `GET /api/bots/:id/activity` le rend. */
const relais = (overrides: Partial<ActivityItem> = {}): ActivityItem => ({
  id: "hop-1",
  kind: "handoff",
  title: "Handoff",
  detail: "Handed to Analyste",
  status: "running",
  at: new Date().toISOString(),
  channelId: null,
  needsYou: false,
  stoppable: true,
  cancellable: false,
  ...overrides,
});

async function drawn(
  inProgress: ActivityItem[],
  completed: ActivityItem[],
  attendu = "En cours",
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(botLifecycleKeys.activity(BOT), {
    inProgress,
    scheduled: [],
    completed,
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
  await view.findByText(attendu);
  return view;
}

test("un relais se lit « Passage de relais », jamais « Tâche confiée »", async () => {
  const view = await drawn(
    [relais()],
    [
      relais({
        id: "hop-2",
        title: "Relire la note de cadrage",
        detail: "Asked by Analyste",
        status: "stopped",
        stoppable: false,
      }),
    ],
  );
  const text = view.container.textContent ?? "";
  // Le titre de repli du serveur et le libellé de la ligne.
  expect(view.getByTitle("Passage de relais").textContent).toBe(
    "Passage de relais",
  );
  expect(text).toContain("Passage de relais · en cours");
  expect(text).toContain("Confié à Analyste");
  expect(text).toContain("Passage de relais · arrêté");
  expect(text).toContain("Demandé par Analyste");
  expect(view.getByRole("button", { name: "Arrêter" })).toBeTruthy();
  for (const ancien of [
    "Tâche confiée",
    "Confiée à",
    "Demandée par",
    "Delegated",
    "Handoff",
    "Handed",
    "Asked by",
  ])
    expect(text).not.toContain(ancien);
});

test("l'échec de l'arrêt d'un relais le nomme « passage de relais »", async () => {
  // Une réponse sans phrase du serveur : la personne lit le repli de l'appel.
  globalThis.fetch = Object.assign(
    async () => new Response("indisponible", { status: 502 }),
    { preconnect: () => undefined },
  );
  const queryClient = new QueryClient();
  const options = stopHandoffMutationOptions(queryClient);
  await expect(
    options.mutationFn?.(
      { agentId: BOT, id: "hop-1" },
      { client: queryClient, meta: undefined },
    ),
  ).rejects.toThrow("Impossible d'arrêter le passage de relais");
});

/** Le serveur refuse chaque appel ainsi ; la ligne est dessinée, et son bouton pressé. */
async function refused(item: ActivityItem, name: string, answer: Response) {
  globalThis.fetch = Object.assign(async () => answer.clone(), {
    preconnect: () => undefined,
  });
  const view = await drawn([item], []);
  expect(view.queryByRole("alert")).toBeNull();
  const button = view.getByRole("button", { name });
  await userEvent.setup({ document }).click(button);
  const alert = await view.findByRole("alert");
  // La personne peut réessayer.
  await waitFor(() =>
    expect(view.getByRole("button", { name }).hasAttribute("disabled")).toBe(
      false,
    ),
  );
  return alert.textContent;
}

test("un relais déjà fini, qu'on arrête : sa ligne le dit, en français (#955)", async () => {
  expect(
    await refused(
      relais(),
      "Arrêter",
      Response.json(personError("handoff.not_stoppable"), { status: 404 }),
    ),
  ).toBe(
    "Ce passage de relais n'est plus en cours ni en attente. Rechargez la page pour voir ce qu'il est devenu.",
  );
});

test("une panne pendant l'arrêt d'un relais se dit sur sa ligne (#955)", async () => {
  expect(
    await refused(
      relais(),
      "Arrêter",
      new Response("indisponible", { status: 502 }),
    ),
  ).toBe("Impossible d'arrêter le passage de relais");
});

test("une relance déjà faite, qu'on annule : sa ligne le dit, en français (#955)", async () => {
  expect(
    await refused(
      relais({
        id: "relance-1",
        kind: "follow_up",
        title: "Vérifier le dossier",
        detail: null,
        status: "scheduled",
        stoppable: false,
        cancellable: true,
      }),
      "Annuler",
      Response.json(personError("followup.not_cancellable"), { status: 404 }),
    ),
  ).toBe("Cette relance a déjà eu lieu ou a été annulée.");
});

/** Escouade (#955) : en anglais, le relais ne porte plus le nom d'une tâche de point de suivi. */
test("en anglais, un relais se lit « Handoff », jamais « Delegated task »", async () => {
  setLocale("en");
  try {
    const source = join(
      import.meta.dir,
      "../src/components/bot-profile/activity.tsx",
    );
    const francais = BotActivitySections;
    ({ BotActivitySections } = (await import(`${source}?en-955`)) as {
      BotActivitySections: typeof Sections;
    });
    try {
      const view = await drawn([relais()], [], "In progress");
      const text = view.container.textContent ?? "";
      expect(view.getByTitle("Handoff").textContent).toBe("Handoff");
      expect(text).toContain("Handoff · ");
      expect(text).toContain("Handed to Analyste");
      expect(text).not.toContain("elegated");
    } finally {
      BotActivitySections = francais;
    }
  } finally {
    setLocale("fr");
  }
});

/** Escouade (#955) : l'activité ne montre aucune tâche de point de suivi, et l'état vide ne le dit plus. */
test("l'état vide dit ce que l'activité montrera, sans parler de tâches confiées", async () => {
  const view = await drawn([], [], "Aucune activité pour l'instant");
  const text = view.container.textContent ?? "";
  expect(text).toContain("Les passages de relais, les tâches programmées");
  expect(text).not.toContain("tâches que vous confiez");
});
