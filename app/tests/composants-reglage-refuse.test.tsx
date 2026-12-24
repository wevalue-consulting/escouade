// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type PersonError, personError } from "@openbot/shared/person-messages";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FormCard } from "@/components/gallery/form";
import { agentKeys } from "@/lib/agents/queries";
import { componentKeys } from "@/lib/components/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { Route as DetailRoute } from "@/routes/_authed/admin/components/$name";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2184) : un champ oublié se dit en français, et un réglage de composant que le serveur
 * refuse se lit là où la personne vient d'agir. La description refusée reste dans sa fenêtre.
 */
const REFUS = "Ce composant n'existe plus. Rechargez la page.";
const vraiFetch = global.fetch;
let refuser: boolean;
/** Ce que le serveur répond, en anglais avec son code, comme ses vraies routes. */
let refus: PersonError;
/** Retient les réponses aux écritures tant qu'elle n'est pas rendue. */
let retenue: Promise<void> | undefined;
let ecrites: string[];

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1/" }));
beforeEach(() => {
  setLocale("fr");
  refuser = true;
  refus = personError("component.not_found");
  retenue = undefined;
  ecrites = [];
  queryClient.clear();
  queryClient.setQueryData(componentKeys.list(), [COMPOSANT]);
  queryClient.setQueryData(agentKeys.list(), [{ id: "ada", name: "Ada" }]);
  queryClient.setQueryData(["components", "functions"], [FONCTION]);
  queryClient.setQueryData(deploymentKeys.capabilities(), {});
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const chemin = new URL(String(input), "http://127.0.0.1/").pathname;
      if (!init?.method || init.method === "GET")
        return Response.json(
          chemin.endsWith("/functions")
            ? { functions: [FONCTION] }
            : { components: [COMPOSANT], agents: [{ id: "ada", name: "Ada" }] },
        );
      ecrites.push(`${init.method} ${chemin}`);
      await retenue;
      return refuser
        ? Response.json(refus, { status: 404 })
        : Response.json({});
    },
    vraiFetch,
  );
});
afterEach(() => {
  cleanup();
  mock.restore();
  setLocale("en");
  global.fetch = vraiFetch;
});
afterAll(async () => {
  queryClient.clear();
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const FONCTION = { name: "botActivity", description: "Activité", reads: "" };
const COMPOSANT = {
  name: "showQuote",
  title: "Citation",
  kind: "card",
  draftDescription: "Avant",
  publishedDescription: "Avant",
  published: true,
  publishedAt: null,
  updatedBy: null,
  updatedAt: "2026-12-01T08:00:00.000Z",
  hasUnpublishedChanges: false,
  withheldFrom: [],
  functions: [],
};

async function page() {
  const racine = createRootRoute({ component: Outlet });
  const detail = createRoute({
    getParentRoute: () => racine,
    path: "/admin/components/$name",
    component: DetailRoute.options.component,
  });
  // La page lit son nom par sa propre route, montée ici sous un autre identifiant.
  spyOn(DetailRoute, "useParams").mockImplementation((() =>
    detail.useParams()) as never);
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: ["/admin/components/showQuote"],
    }),
    routeTree: racine.addChildren([detail]),
  });
  const vue = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await vue.findByRole("switch", { name: "Publié" });
  return { vue, user: userEvent.setup({ document }) };
}

test("un champ obligatoire laissé vide se dit en français", async () => {
  const vue = render(
    <FormCard
      args={{
        title: "Dossier",
        fields: [{ id: "nom", label: "Nom", type: "text", required: true }],
      }}
      respond={async () => {}}
      status="executing"
    />,
  );
  await userEvent
    .setup({ document })
    .click(vue.getByRole("button", { name: "Envoyer les réponses" }));
  expect(vue.getByRole("alert").textContent).toBe("« Nom » est obligatoire.");
});

test("une publication refusée se lit sur la page", async () => {
  const { vue, user } = await page();
  await user.click(vue.getByRole("switch", { name: "Publié" }));
  expect((await vue.findByRole("alert")).textContent).toBe(REFUS);
  expect(ecrites).toEqual(["POST /api/components/showQuote/publication"]);
});

for (const [ligne, interrupteur, chemin] of [
  ["grants", "Ada", "DELETE /api/components/showQuote/grants/ada"],
  ["functions", "botActivity", "POST /api/components/showQuote/functions"],
] as const)
  test(`un réglage refusé se lit dans sa fenêtre : ${ligne}`, async () => {
    const { vue, user } = await page();
    await user.click(vue.getByTestId(`${ligne}-showQuote`));
    const fenetre = within(await vue.findByRole("dialog"));
    await user.click(fenetre.getByRole("switch", { name: interrupteur }));
    expect((await fenetre.findByRole("alert")).textContent).toBe(REFUS);
    expect(ecrites).toEqual([chemin]);
    // Rouverte, la fenêtre ne redit pas l'échec d'avant.
    await user.click(fenetre.getByRole("button", { name: "Terminé" }));
    await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
    await user.click(vue.getByTestId(`${ligne}-showQuote`));
    await vue.findByRole("dialog");
    expect(vue.queryByRole("alert")).toBeNull();
  });

test("une description refusée garde sa fenêtre et son texte, puis s'enregistre", async () => {
  const { vue, user } = await page();
  await user.click(vue.getByTestId("description-showQuote"));
  const fenetre = within(await vue.findByRole("dialog"));
  const champ = fenetre.getByRole("textbox") as HTMLTextAreaElement;
  await user.clear(champ);
  await user.type(champ, "Un texte long à écrire");
  await user.click(fenetre.getByRole("button", { name: "Enregistrer" }));
  expect((await fenetre.findByRole("alert")).textContent).toBe(REFUS);
  expect(champ.value).toBe("Un texte long à écrire");

  refuser = false;
  await user.click(fenetre.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() => expect(vue.queryByRole("dialog")).toBeNull());
  expect(ecrites).toEqual(Array(2).fill("PUT /api/components/showQuote/draft"));
});

test("une description vide est refusée en français", async () => {
  refus = personError("component.description_required");
  const { vue, user } = await page();
  await user.click(vue.getByTestId("description-showQuote"));
  const fenetre = within(await vue.findByRole("dialog"));
  await user.clear(fenetre.getByRole("textbox"));
  await user.click(fenetre.getByRole("button", { name: "Enregistrer" }));
  expect((await fenetre.findByRole("alert")).textContent).toBe(
    "Écrivez une description : le collègue IA la lit pour choisir.",
  );
});

test("une fenêtre et ses interrupteurs attendent la réponse : aucun refus ne passe inaperçu", async () => {
  let rendre = () => {};
  retenue = new Promise((resolve) => {
    rendre = resolve;
  });
  const { vue, user } = await page();
  await user.click(vue.getByTestId("grants-showQuote"));
  const fenetre = within(await vue.findByRole("dialog"));
  const ada = fenetre.getByRole("switch", { name: "Ada" });
  await user.click(ada);
  await user.click(ada);
  await user.click(fenetre.getByRole("button", { name: "Terminé" }));
  expect(ecrites).toHaveLength(1);
  rendre();
  expect((await fenetre.findByRole("alert")).textContent).toBe(REFUS);
});
