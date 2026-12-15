// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { Route } from "@/routes/_authed/admin/playground";
import { settleReactWork } from "./settle-react-work";

/**
 * #1041 : le Banc d'essai dit, en tête de page, que ses composants ne vont à aucune conversation tant
 * que l'exploitant ne les a pas ouverts (`OPENBOT_SANDBOXED_COMPONENTS`), et ne promet plus qu'un
 * composant publié est « disponible pour tous les collègues IA ». Ouverts, il ne dit rien de plus.
 * Capacités pas encore lues : il n'annonce rien, ni dans un sens ni dans l'autre.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async () => Response.json({ components: [] }),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(cleanup);

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const PlaygroundPage = Route.options.component as ComponentType;

const CAPACITES: DeploymentCapabilities = {
  generativeUi: false,
  localEvaluation: false,
  edition: "team",
};

function page(capacites: DeploymentCapabilities | undefined) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  if (capacites)
    queryClient.setQueryData(deploymentKeys.capabilities(), capacites);
  return render(
    <QueryClientProvider client={queryClient}>
      <PlaygroundPage />
    </QueryClientProvider>,
  );
}

const DISPONIBLE = "Publishing makes it available to every Bot.";

test("fermés (le défaut) : la page le dit, et ne promet aucun collègue IA", async () => {
  const vue = page({ ...CAPACITES, sandboxedComponents: false });
  const avis = await vue.findByTestId("playground-closed-in-conversations");
  expect(avis.textContent).toContain("OPENBOT_SANDBOXED_COMPONENTS=true");
  expect(vue.queryByText(DISPONIBLE, { exact: false })).toBeNull();
});

test("ouverts par l'exploitant : rien de plus, et la publication va à tous les collègues IA", async () => {
  const vue = page({ ...CAPACITES, sandboxedComponents: true });
  await vue.findByText(DISPONIBLE, { exact: false });
  expect(vue.queryByTestId("playground-closed-in-conversations")).toBeNull();
});

test("capacités pas encore lues : au premier rendu, avant la réponse du serveur, rien n'est annoncé", () => {
  const vue = page(undefined);
  expect(vue.queryByTestId("playground-closed-in-conversations")).toBeNull();
  expect(vue.queryByText(DISPONIBLE, { exact: false })).toBeNull();
});
