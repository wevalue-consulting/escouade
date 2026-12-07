// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personError } from "@openbot/shared/person-messages";
import {
  SSO_PROVIDERS_LIMIT,
  SSO_PROVIDERS_LIMIT_MESSAGE,
} from "@openbot/shared/sso-providers-limit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  deleteIdentityProviderMutationOptions,
  registerIdentityProviderMutationOptions,
} from "@/lib/identity-providers/mutations";
import { setLocale } from "@/lib/i18n";
import { identityProviderKeys } from "@/lib/identity-providers/queries";
import { queryClient } from "@/query-client";
import { Route } from "@/routes/_authed/admin/identity-providers";

/**
 * Escouade (#469) : l'écran des fournisseurs d'identité dit ce qu'un retrait laisse (le nombre de
 * comptes que la réponse donne, #459), et pourquoi le plugin refuse un fournisseur de plus.
 */

const originalFetch = global.fetch;
let answers: Record<string, () => Response> = {};
const asked: string[] = [];

beforeAll(() => {
  GlobalRegistrator.register();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("http://localhost:3010/");
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost:3010").pathname;
    const key = `${init?.method ?? "GET"} ${path}`;
    asked.push(key);
    const answer = answers[key];
    return answer ? answer() : new Response("{}", { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  answers = {};
  asked.length = 0;
});
afterAll(() => {
  global.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

const ACME = {
  providerId: "acme",
  issuer: "https://login.acme.test",
  domain: "acme.test",
  protocol: "oidc",
  registeredBy: "admin@acme.test",
};

/** L'écran, avec le client de requêtes qu'il partage avec ses mutations. */
function draw() {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: "/admin/identity-providers",
    component: Route.options.component,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({
      initialEntries: ["/admin/identity-providers"],
    }),
  } as never) as never;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    view,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  };
}

async function removeAcme(linkedAccountsKept: unknown) {
  answers = {
    "GET /api/admin/identity-providers": json({ providers: [ACME] }),
    "DELETE /api/admin/identity-providers/acme": json({
      removed: true,
      linkedAccountsKept,
    }),
  };
  const { view, user } = draw();
  await view.findByText("acme");
  // La région est là avant le retrait, vide : seul son contenu change quand le retrait aboutit.
  const status = view.getByRole("status");
  expect(status.textContent).toBe("");
  await user.click(view.getByRole("button", { name: /Remove/ }));
  await waitFor(() => expect(status.textContent).not.toBe(""));
  expect(asked).toContain("DELETE /api/admin/identity-providers/acme");
  return status.textContent;
}

test("le retrait dit combien de comptes restent liés à l'identifiant", async () => {
  expect(await removeAcme(3)).toBe(
    "Removed “acme”. 3 people's accounts stay linked to that identifier: registered again under it with the same issuer, the provider will find them.",
  );
});

test("le retrait dit le singulier, et l'absence de compte", async () => {
  expect(await removeAcme(1)).toBe(
    "Removed “acme”. 1 person's account stays linked to that identifier: registered again under it with the same issuer, the provider will find it.",
  );
  cleanup();
  queryClient.clear();
  expect(await removeAcme(0)).toBe(
    "Removed “acme”. No one's account was linked to it.",
  );
});

/**
 * La fonction d'une mutation, exigée : un `?.` sur une fonction absente rendrait `undefined`, et un
 * test qui attend `undefined` passerait sans rien avoir appelé (`server/tests/assertion-shape.test.ts`).
 */
function required<T>(run: T | undefined): T {
  if (run === undefined) throw new Error("la mutation n'a pas de fonction");
  return run;
}

test("une réponse sans nombre dit le retrait sans échouer : le fournisseur est déjà retiré", async () => {
  expect(await removeAcme("trois")).toBe("Removed “acme”.");
  const mutation = deleteIdentityProviderMutationOptions(new QueryClient());
  answers = {
    "DELETE /api/admin/identity-providers/acme": () =>
      new Response(null, { status: 204 }),
  };
  const remove = required(mutation.mutationFn);
  expect(await remove("acme", undefined as never)).toBeUndefined();
});

const INPUT = {
  protocol: "oidc" as const,
  providerId: "onzieme",
  domain: "onzieme.test",
  issuer: "https://onzieme.test",
  clientId: "client",
  clientSecret: "secret",
};

async function registerRefusedWith(answer: () => Response) {
  answers = { "POST /api/auth/sso/register": answer };
  const mutation = registerIdentityProviderMutationOptions(new QueryClient());
  try {
    await required(mutation.mutationFn)(INPUT, undefined as never);
  } catch (refusal) {
    return (refusal as Error).message;
  }
  throw new Error("l'enregistrement devait être refusé");
}

test("la limite du plugin se lit comme telle, et non plus comme un échec sans raison", async () => {
  expect(
    await registerRefusedWith(
      json({ message: SSO_PROVIDERS_LIMIT_MESSAGE }, 403),
    ),
  ).toBe(
    `You've already registered ${SSO_PROVIDERS_LIMIT} identity providers, the most one admin can register. Remove one you registered, or ask another admin to add this one.`,
  );
});

test("les autres refus de l'enregistrement gardent le chemin d'avant : la phrase du serveur, sinon le repli", async () => {
  expect(
    await registerRefusedWith(
      json({ error: "Only an admin can do this." }, 403),
    ),
  ).toBe("Only an admin can do this.");
  expect(
    await registerRefusedWith(json({ message: "Some other refusal" }, 400)),
  ).toBe("Could not change that identity provider");
  expect(
    await registerRefusedWith(
      () => new Response("pas du JSON", { status: 500 }),
    ),
  ).toBe("Could not change that identity provider");
});

test("le refus de la garde se lit par son code, en français comme en anglais (#196)", async () => {
  setLocale("fr");
  try {
    expect(
      await registerRefusedWith(json(personError("auth.admin_only"), 403)),
    ).toBe("Seul un administrateur peut faire cela.");
  } finally {
    setLocale("en");
  }
  expect(
    await registerRefusedWith(json(personError("auth.admin_only"), 403)),
  ).toBe("Only an admin can do this.");
});

test("un enregistrement accepté invalide la liste, comme avant", async () => {
  answers = { "POST /api/auth/sso/register": json({ providerId: "onzieme" }) };
  const client = new QueryClient();
  client.setQueryData(identityProviderKeys.list(), []);
  const mutation = registerIdentityProviderMutationOptions(client);
  await required(mutation.mutationFn)(INPUT, undefined as never);
  await required(mutation.onSuccess)(
    undefined,
    INPUT,
    undefined,
    undefined as never,
  );
  expect(client.getQueryState(identityProviderKeys.list())?.isInvalidated).toBe(
    true,
  );
});
