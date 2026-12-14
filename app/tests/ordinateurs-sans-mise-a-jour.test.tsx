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
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { ComputersPage } from "@/components/manage/computers-page";
import { agentKeys } from "@/lib/agents/queries";
import { hostAccessKeys } from "@/lib/computers/host-access";
import { type ComputerFleet, computerKeys } from "@/lib/computers/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { locale, setLocale } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#321) : la mise à jour d'un ordinateur est retirée. Seul le fournisseur `Sandbox`
 * savait dire qu'un ordinateur tournait sur une image plus ancienne, et il est parti avec #303 :
 * le bouton « Mettre à jour l'ordinateur » ne pouvait plus s'afficher, et sa route répondait 503.
 *
 * L'écran d'Administration > Ordinateurs garde ses deux autres actions, Arrêter et Réinitialiser,
 * et ne propose plus de mise à jour, même devant un serveur plus ancien qui annoncerait encore
 * `updateAvailable`.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * Un ordinateur en marche, tel qu'un serveur d'avant #321 pouvait encore le lister : avec
 * `updateAvailable`, que le type de l'app ne connaît plus.
 */
const fromAnOlderServer = {
  computer: "person:ada",
  kind: "person" as const,
  personId: "ada",
  person: { name: "Ada", email: "ada@example.test" },
  running: true,
  startedAt: "2026-12-06T08:00:00.000Z",
  egress: null,
  updateAvailable: true,
};
const fleet: ComputerFleet = {
  isolation: "per-person",
  computers: [fromAnOlderServer],
};

async function renderPage(
  computers: ComputerFleet["computers"] = fleet.computers,
  edition: "team" | "personal" = "team",
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition,
  });
  client.setQueryData(computerKeys.fleet(), { ...fleet, computers });
  client.setQueryData(agentKeys.list(true), []);
  client.setQueryData(agentKeys.list(false), [{ id: "anne", name: "Anne" }]);
  client.setQueryData(hostAccessKeys.status(), {
    connected: false,
    grants: [],
    pending: [],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <ComputersPage /> }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("heading", { name: /^(Computers?|Ordinateurs?)$/ });
  return view;
}

test("l'écran des ordinateurs garde Arrêter et Réinitialiser, et ne propose plus de mise à jour", async () => {
  const view = await renderPage();
  const row = view
    .getByTitle("person:ada")
    .closest("[data-slot=item]") as HTMLElement;

  expect(
    within(row).getByRole("button", { name: "Stop browser" }),
  ).toBeTruthy();
  expect(within(row).getByRole("button", { name: "Reset" })).toBeTruthy();
  expect(within(row).queryByRole("button", { name: "Update computer" })).toBe(
    null,
  );

  const text = view.container.textContent ?? "";
  expect(text).not.toContain("Update available");
  expect(text).not.toContain("Update computer");
  expect(text).toContain("Both show in");

  // La réinitialisation, l'autre action confirmée de l'écran, ouvre toujours son dialogue.
  within(row).getByRole("button", { name: "Reset" }).click();
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Reset Ada's computer?");
});

test("#557 : l'administration nomme le poste et le navigateur de leur propriétaire", async () => {
  const avant = locale();
  setLocale("fr");
  try {
    const person = {
      ...fromAnOlderServer,
      person: { ...fromAnOlderServer.person, name: "Anne" },
    };
    const view = await renderPage([
      person,
      {
        ...person,
        computer: "navigation",
        botId: "person-0123456789abcdef0123456789abcdef",
      },
    ]);
    expect(view.getByText("L'ordinateur d'Anne")).toBeTruthy();
    expect(view.getByText(`Le navigateur ${PRODUCT} d'Anne`)).toBeTruthy();
    cleanup();
    const personal = await renderPage(
      [{ ...person, botId: "anne" }],
      "personal",
    );
    fireEvent.click(personal.getByRole("button", { name: "Réinitialiser" }));
    expect(
      await personal.findByRole("heading", {
        name: "Réinitialiser le navigateur d'Anne ?",
      }),
    ).toBeTruthy();
  } finally {
    setLocale(avant);
  }
});

test("un poste personnel sans identité reste lisible dans l'administration", async () => {
  const avant = locale();
  setLocale("fr");
  try {
    const poste = {
      computer: "poste",
      kind: "person" as const,
      running: false,
      startedAt: null,
    };
    const view = await renderPage([
      poste,
      { ...poste, computer: "poste-partagé", botId: "anne" },
      {
        ...poste,
        computer: "poste-nommé",
        person: { name: " ", email: "anne@example.test" },
      },
      { ...poste, computer: "poste-identifié", personId: "Marc" },
    ]);
    expect(view.getByText("L'ordinateur d'une personne")).toBeTruthy();
    expect(view.getByText("Une personne · Anne")).toBeTruthy();
    expect(view.getByText("L'ordinateur d'anne@example.test")).toBeTruthy();
    expect(view.getByText("L'ordinateur de Marc")).toBeTruthy();
  } finally {
    setLocale(avant);
  }
});

/*
 * #760 (revue de la PR 752) : le navigateur d'une personne nettoie son nom comme le poste personnel.
 * Un nom fait d'espaces laisse la place à l'adresse ; sans nom ni adresse, « d'une personne ».
 */
test("#760 : le navigateur d'une personne au nom vide prend son adresse", async () => {
  const avant = locale();
  setLocale("fr");
  try {
    const navigateur = {
      computer: "navigation",
      kind: "person" as const,
      running: false,
      startedAt: null,
      botId: "person-0123456789abcdef0123456789abcdef",
    };
    const view = await renderPage([
      { ...navigateur, person: { name: " ", email: " anne@example.test " } },
      {
        ...navigateur,
        computer: "navigation-sans-nom",
        person: { name: "", email: "" },
      },
    ]);
    expect(
      view.getByText(`Le navigateur ${PRODUCT} d'anne@example.test`),
    ).toBeTruthy();
    expect(
      view.getByText(`Le navigateur ${PRODUCT} d'une personne`),
    ).toBeTruthy();
  } finally {
    setLocale(avant);
  }
});
