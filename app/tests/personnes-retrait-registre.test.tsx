// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { stepsNotRecorded } from "@/lib/audit/not-recorded-words";
import { type Locale, locale, setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { Route as PeopleRoute } from "@/routes/_authed/admin/people";
import { settleReactWork } from "./settle-react-work";

/**
 * #522 : retirer une personne (Administration › Personnes › Retirer) retire aussi ses accès aux
 * connecteurs. Un registre qui échoue sur l'un d'eux n'arrête plus le retrait : le serveur répond
 * comme d'un retrait fait, avec `notRecorded`, le nombre de lignes que le registre n'a pas pu
 * inscrire. La page le dit à part, en alerte, au lieu de ne rien dire.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const MEMBER = {
  id: "membre-1",
  email: "alice@example.test",
  name: "Membre Un",
  image: null,
  role: "user",
  providers: [],
  lastSignedInAt: null,
  revoked: false,
  configuredAdmin: false,
};

/** Ce que la route d'accès répond au retrait. */
let accessAnswer: Record<string, unknown>;
/** #559 : et son statut. */
let accessStatus: number;
const writes: string[] = [];
/** La personne de la liste a déjà perdu son accès. */
let retiree: boolean;
let directory:
  | { services: string[]; scim: boolean; empty: string[] }
  | undefined;
let writtenServices: unknown;
let before: Locale;
const originalFetch = global.fetch;

beforeEach(() => {
  before = locale();
  setLocale("fr");
  directory = undefined;
  writtenServices = undefined;
  writes.length = 0;
  retiree = false;
  queryClient.clear();
  accessAnswer = { person: { ...MEMBER, revoked: true } };
  accessStatus = 200;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      if (init?.method && init.method !== "GET") {
        if (path.endsWith("/services"))
          writtenServices = JSON.parse(String(init.body)).services;
        writes.push(`${init.method} ${path}`);
        return Response.json(accessAnswer, { status: accessStatus });
      }
      if (path === "/api/admin/people")
        return Response.json({
          people: [{ ...MEMBER, revoked: retiree, services: ["Finances"] }],
          nextCursor: null,
          directory,
        });
      if (path === "/api/me")
        return Response.json({
          user: { id: "admin-1", email: "admin@example.test", name: "Admin" },
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
  setLocale(before);
});

function draw() {
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const page = (
    PeopleRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/admin/people",
    path: "/admin/people",
    getParentRoute: () => authed,
  });
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([page as never])]),
    history: createMemoryHistory({ initialEntries: ["/admin/people"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

type Dessin = ReturnType<typeof draw>;

/** #2239 : le retrait se confirme dans une fenêtre. */
async function retirer(view: Dessin["view"], user: Dessin["user"]) {
  await user.click(await view.findByRole("button", { name: "Retirer" }));
  await user.click(
    await view.findByRole("button", { name: "Retirer l'accès" }),
  );
}

describe("#2239 : retirer révoque les comptes connectés, rétablir ne les rend pas", () => {
  test("rien ne part avant la confirmation, et la fenêtre dit ce qui ne revient pas", async () => {
    const { view, user } = draw();
    await user.click(await view.findByRole("button", { name: "Retirer" }));

    const fenetre = await view.findByRole("dialog", {
      name: "Retirer l'accès de Membre Un ?",
    });
    // Tout est dans la description : un lecteur d'écran l'annonce avec la fenêtre.
    const description = document.getElementById(
      fenetre.getAttribute("aria-describedby") ?? "",
    )?.textContent;
    expect(description).toContain("n'a plus accès à ses comptes");
    expect(description).toContain("tâches programmées sont mises en pause");
    expect(description).toContain("conversations sont conservées");
    expect(description).toContain(
      "il faudra reconnecter ses comptes et réactiver ses tâches programmées",
    );
    expect(writes).toEqual([]);

    // Le geste sans suite prend le focus : une touche Entrée de trop ne retire personne.
    const annuler = view.getByRole("button", { name: "Annuler" });
    await waitFor(() => expect(document.activeElement).toBe(annuler));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(writes).toEqual([]);
  });

  test("rétablir reste en un clic", async () => {
    retiree = true;
    const { view, user } = draw();
    await user.click(await view.findByRole("button", { name: "Rétablir" }));
    await waitFor(() =>
      expect(writes).toEqual([`POST /api/admin/people/${MEMBER.id}/access`]),
    );
    expect(view.queryByRole("dialog")).toBeNull();
  });
});

describe("#522 : retirer une personne dont le registre a manqué une partie du retrait", () => {
  test("la page le dit à part, en alerte, avec le nombre de lignes manquées", async () => {
    accessAnswer = { person: { ...MEMBER, revoked: true }, notRecorded: 2 };
    const { view, user } = draw();

    await retirer(view, user);

    await waitFor(() =>
      expect(writes).toEqual([`POST /api/admin/people/${MEMBER.id}/access`]),
    );
    // La fenêtre se ferme, réussi ou non : l'alerte est sur la page, derrière elle.
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    const said = await view.findByText(stepsNotRecorded(2));
    expect(said.getAttribute("role")).toBe("alert");
    expect(said.textContent).toContain("2 étapes");
  });

  test("un retrait entièrement inscrit n'en dit rien de plus", async () => {
    const { view, user } = draw();

    await retirer(view, user);

    await waitFor(() =>
      expect(writes).toEqual([`POST /api/admin/people/${MEMBER.id}/access`]),
    );
    expect(view.queryByText(/Le registre n'a pas pu inscrire/)).toBeNull();
  });
});

/*
 * #559 : une autre partie du retrait a échoué (500), et le retrait des connecteurs, allé au bout, a
 * manqué des lignes au registre. La page dit l'échec, dans la phrase du catalogue, et le nombre à
 * côté, comme pour un retrait réussi.
 */
describe("#559 : retirer une personne dont le retrait échoue en partie", () => {
  const FAILED = {
    error:
      "This person's access is removed, but some of what they had connected couldn't be retired. Try again in a moment, or check the server log.",
    code: "people.retire_failed",
    params: {},
  };

  test("la page dit l'échec, et compte à part ce que le registre a manqué", async () => {
    accessStatus = 500;
    accessAnswer = { ...FAILED, notRecorded: 2 };
    const { view, user } = draw();

    await retirer(view, user);

    const failure = await view.findByText(
      /L'accès de cette personne est retiré, mais une partie de ce qu'elle avait connecté/,
    );
    expect(failure.getAttribute("role")).toBe("alert");
    // La fenêtre se ferme, réussi ou non : l'alerte est sur la page, derrière elle.
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    const said = await view.findByText(stepsNotRecorded(2));
    expect(said.getAttribute("role")).toBe("alert");
    expect(said.textContent).toContain("2 étapes");
  });

  test("sans ligne manquée, la page ne dit que l'échec", async () => {
    accessStatus = 500;
    accessAnswer = FAILED;
    const { view, user } = draw();

    await retirer(view, user);

    await view.findByText(
      /L'accès de cette personne est retiré, mais une partie de ce qu'elle avait connecté/,
    );
    expect(view.queryByText(/Le registre n'a pas pu inscrire/)).toBeNull();
  });
});

test("les services déclarés se choisissent et les services vides restent visibles", async () => {
  directory = {
    services: ["Finances", "Archives"],
    empty: ["Archives"],
    scim: false,
  };
  const { view, user } = draw();
  expect(
    await view.findByRole("form", { name: "Services d'alice@example.test" }),
  ).toBeTruthy();
  const archives = await view.findByRole("checkbox", { name: "Archives" });
  expect(
    (view.getByRole("checkbox", { name: "Finances" }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(view.getByText(/Services sans membre connu/).textContent).toContain(
    "Archives",
  );
  await user.click(archives);
  await user.click(view.getByRole("button", { name: "Enregistrer" }));
  await waitFor(() =>
    expect(writtenServices).toEqual(["Finances", "Archives"]),
  );
});

test("l'annuaire rend les services en lecture seule", async () => {
  directory = { services: ["Finances"], empty: [], scim: true };
  const { view } = draw();
  expect(await view.findByText("Géré par l'annuaire")).toBeTruthy();
  expect(view.getByText("Finances")).toBeTruthy();
  expect(view.queryByRole("checkbox")).toBeNull();
});
