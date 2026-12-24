// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { CataloguePage } from "@/components/admin/catalogue/catalogue-page";
import { FichePage } from "@/components/admin/catalogue/fiche-page";
import { accueilKey } from "@/lib/accueil/queries";
import type { EcranCatalogue } from "@/lib/catalogue/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#97, spec 02 §2) : l'écran Catalogue d'Administration et la page d'une fiche. Le serveur
 * est simulé à la frontière de `fetch`, avec la forme que `GET /api/admin/catalogue` rend
 * (`server/src/catalogue/installation.ts`). Les tests tournent en anglais, comme les autres.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ECRAN: EcranCatalogue = {
  fiches: [
    {
      id: "veille",
      version: 1,
      description: {
        name: "Veille",
        avatarSeed: "tete-03",
        summary: [
          "Cherche sur le web public les textes publiés.",
          "Ouvre les pages retenues pour les lire.",
          "En fait une synthèse qui cite chaque texte.",
        ],
        reads: ["Les résultats de la recherche sur le web public."],
        afterApproval: [
          "Ouvrir un site pas encore ouvert dans la conversation.",
        ],
      },
      propositions: [
        {
          agent: "Veille",
          title: "Synthétiser un texte publié",
          message: "Faites-en une synthèse.",
        },
      ],
      propositionsEcartees: [],
      applications: [
        { type: "searxng", title: "SearXNG", branchee: true },
        { type: "messagerie", title: "Messagerie", branchee: false },
      ],
      plan: {
        entryId: "veille",
        version: 1,
        membres: [
          {
            key: "veille",
            name: "Veille",
            title: "Veille réglementaire",
            roleDescription: "Repère les textes publiés.",
            avatarSeed: "tete-03",
            applications: [
              {
                type: "searxng",
                title: "SearXNG",
                branchee: true,
                accordes: ["searxng/web_search"],
                manquants: [],
              },
              {
                type: "messagerie",
                title: "Messagerie",
                branchee: false,
                accordes: [],
                manquants: ["messagerie/create_draft"],
              },
            ],
            peutSolliciter: [],
            competences: [],
            regles: [
              {
                toolRef: "messagerie/create_draft",
                effect: "*",
                scope: "*",
                behaviour: "ask",
              },
              {
                toolRef: "lasuite-drive/*",
                effect: "destructive",
                scope: "lasuite-drive",
                behaviour: "hand_off",
              },
            ],
            proches: [{ id: "veille-du-paquet", name: "Veille du paquet" }],
          },
        ],
        droits: ["veille mcp searxng/web_search"],
      },
    },
  ],
  ecartees: [
    {
      file: "large.yaml",
      id: "large",
      raison:
        "Fiche écartée : la règle 1 autorise messagerie/create_draft sans validation.",
    },
  ],
  installations: [
    {
      agentId: "agent_1",
      name: "Veille",
      avatarSeed: "tete-03",
      entryId: "veille",
      entryName: "Veille",
      memberKey: "veille",
      version: 1,
      installId: "install-1",
      installedAt: "2026-12-09T10:00:00.000Z",
      regles: 1,
      miseAJour: null,
    },
  ],
};

const requests: { request: string; body: unknown }[] = [];
let edition: "team" | "personal" = "team";

function serving() {
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET")
      requests.push({
        request: `${method} ${path}`,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
    if (method === "GET" && path === "/api/admin/catalogue")
      return Response.json(ECRAN);
    if (method === "GET" && path === "/api/capabilities")
      return Response.json({ edition });
    if (method === "POST" && path === "/api/admin/catalogue/veille/install")
      return Response.json(
        {
          installation: {
            installId: "install-2",
            entryId: "veille",
            version: 1,
            collegues: [
              { agentId: "agent_2", key: "veille", name: "Veille", regles: [] },
            ],
          },
        },
        { status: 201 },
      );
    if (method === "DELETE" && path === "/api/agents/agent_1")
      return Response.json({ deleted: true });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  edition = "team";
  queryClient.clear();
  serving();
});

async function draw(page: () => React.ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the catalogue lists each entry, each rejected entry with its reason, and each installed Bot", async () => {
  const view = await draw(() => <CataloguePage />);
  const fiche = await view.findByRole("link", { name: /Veille/ });
  expect(fiche.textContent).toContain(
    "Cherche sur le web public les textes publiés.",
  );
  // La raison n'existe qu'en français : elle le dit à un lecteur d'écran.
  const raison = view.getByText(/la règle 1 autorise/);
  expect(raison.getAttribute("lang")).toBe("fr");
  expect(view.getByText(/Entry "Veille", version 1/).textContent).toContain(
    "1 approval rule",
  );
});

test("deleting an installed Bot asks first, keeps focus on Cancel, then says what it did", async () => {
  const view = await draw(() => <CataloguePage />);
  fireEvent.click(await view.findByRole("button", { name: "Delete" }));
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "The 1 approval rule its entry set will be revoked.",
  );
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Cancel"),
  );
  expect(requests).toEqual([]);
  const confirm = [...dialog.querySelectorAll("button")].find(
    (button) => button.textContent === "Delete",
  );
  if (!confirm) throw new Error("The confirm button is missing.");
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(requests).toEqual([
      { request: "DELETE /api/agents/agent_1", body: null },
    ]),
  );
  await view.findByText("Veille was deleted.");
});

test("an entry's page shows what it reads, its apps, and every grant and rule before installing", async () => {
  const view = await draw(() => <FichePage ficheId="veille" />);
  await view.findByText("Les résultats de la recherche sur le web public.");
  expect(
    view.getByText("Ouvrir un site pas encore ouvert dans la conversation."),
  ).toBeTruthy();
  expect(view.getByText("Not set up on this deployment yet.")).toBeTruthy();
  expect(view.getByRole("link", { name: "Plugins" }).getAttribute("href")).toBe(
    "/admin/plugins",
  );
  expect(view.getByText("Uses web_search (SearXNG).")).toBeTruthy();
  expect(
    view.getByText(
      "messagerie/create_draft: asks for approval, on a closed card (Allow once or Deny).",
    ),
  ).toBeTruthy();
  expect(
    view.getByText(
      /^Veille won't be able to use Messagerie as planned: the Messagerie app isn't set up\./,
    ),
  ).toBeTruthy();
  expect(
    view.getByText(
      /^This deployment already has a Bot with a similar role: Veille du paquet\./,
    ),
  ).toBeTruthy();
});

test("Install sends back the version and every grant the dialog showed, and the page says what was installed", async () => {
  queryClient.setQueryData(accueilKey, { collegues: [] });
  const view = await draw(() => <FichePage ficheId="veille" />);
  fireEvent.click(await view.findByRole("button", { name: "Install…" }));
  const dialog = await view.findByRole("dialog");
  expect(dialog.textContent).toContain("Uses web_search (SearXNG).");
  expect(dialog.textContent).toContain(
    "messagerie/create_draft: asks for approval",
  );
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Cancel"),
  );
  expect(requests).toEqual([]);
  const install = [...dialog.querySelectorAll("button")].find(
    (button) => button.textContent === "Install",
  );
  if (!install) throw new Error("The install button is missing.");
  fireEvent.click(install);
  await waitFor(() =>
    expect(requests).toEqual([
      {
        request: "POST /api/admin/catalogue/veille/install",
        body: { version: 1, droits: ["veille mcp searxng/web_search"] },
      },
    ]),
  );
  await view.findByText(/Veille was installed\./);
  expect(queryClient.getQueryState(accueilKey)?.isInvalidated).toBe(true);
});

test("a rule limited to one effect or one scope says so, on the page and in the dialog", async () => {
  const view = await draw(() => <FichePage ficheId="veille" />);
  const limitee =
    'lasuite-drive/* (only: effect "destructive", scope "lasuite-drive"): the person does it themselves.';
  await view.findByText(limitee);
  // A rule on every effect and every scope names none.
  expect(
    view.getByText(
      "messagerie/create_draft: asks for approval, on a closed card (Allow once or Deny).",
    ),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Install…" }));
  expect((await view.findByRole("dialog")).textContent).toContain(limitee);
});

test("the personal edition offers no Install button, and says why", async () => {
  edition = "personal";
  const view = await draw(() => <FichePage ficheId="veille" />);
  await view.findByText(/The personal edition doesn't install entries/);
  expect(view.queryByRole("button", { name: "Install…" })).toBeNull();
  // The entry itself is still shown.
  expect(view.getByText("Uses web_search (SearXNG).")).toBeTruthy();
});

test("an entry the server doesn't offer says so", async () => {
  const view = await draw(() => <FichePage ficheId="suivi-subventions" />);
  await view.findByText("This entry isn't offered on this deployment.");
});
