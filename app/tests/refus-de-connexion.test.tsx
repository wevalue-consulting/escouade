// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { authKeys } from "@/lib/auth/queries";
import { appConfig } from "@/lib/generated/application-config";
import { setLocale } from "@/lib/i18n";
import { signInRefusalForPerson } from "@/lib/i18n/sign-in-refusals";

/**
 * Escouade (#469) : revenue d'un refus du serveur (`/sign?error=<code>`), la personne lit pourquoi,
 * dans une phrase de l'interface. Le paramètre est une clé : son texte, et `error_description`,
 * ne sont jamais écrits, parce que n'importe qui peut fabriquer ce lien.
 */

// Le client de Better Auth est remplacé à la frontière du module, comme dans `sign-resume.test.tsx` :
// rien ici ne lance de connexion.
const realAuthClient = { ...(await import("@/lib/auth/client")) };
mock.module("@/lib/auth/client", () => ({
  providerName: () => "ProConnect",
  signInWith: async () => {},
  signInWithEmailDomain: async () => {},
}));
const { Route } = await import("@/routes/sign");

beforeAll(() => {
  GlobalRegistrator.register();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("http://localhost:3010/");
});
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(() => {
  mock.module("@/lib/auth/client", () => realAuthClient);
  GlobalRegistrator.unregister();
});

/** La page de connexion ouverte à cette adresse, comme au retour d'un fournisseur. */
function renderSignAt(entry: string) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.providers(), {
    providers: ["proconnect"],
    sso: true,
    ssoRequired: false,
  });
  queryClient.setQueryData(authKeys.currentUser(), null);
  const root = createRootRoute();
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  const router = createRouter({
    routeTree: root.addChildren([sign]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [entry] }),
  } as never) as never;
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const product = appConfig.brand.productName;
const GENERIC_EN =
  "Sign-in didn't go through. Try again, and ask your admin if it happens again.";

test("un code connu donne sa phrase, en alerte, à la place du code", async () => {
  const view = renderSignAt(
    `/sign?error=${SIGN_IN_REFUSAL_CODES.accessRemoved}`,
  );
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    `An admin has removed your access to ${product}. Ask them if you think this is a mistake.`,
  );
  expect(view.container.textContent).not.toContain("access_removed");
});

test("en français, le refus de domaine se lit en français", async () => {
  setLocale("fr");
  const view = renderSignAt(
    `/sign?error=${SIGN_IN_REFUSAL_CODES.emailDomainNotAdmitted}`,
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    `${product} n'accepte pas le domaine de cette adresse. Connectez-vous avec l'adresse de votre organisation, ou demandez à votre administrateur d'ajouter votre domaine.`,
  );
});

test("un texte inventé dans l'adresse n'est jamais écrit, ni lui ni error_description : la phrase générique le remplace", async () => {
  const view = renderSignAt(
    `/sign?error=${encodeURIComponent("Votre compte est suspendu, appelez le MARQUEUR-469")}&error_description=${encodeURIComponent("DESCRIPTION-469 rendez-vous sur un autre site")}`,
  );
  expect((await view.findByRole("alert")).textContent).toBe(GENERIC_EN);
  const page = view.container.ownerDocument.body.textContent ?? "";
  expect(page).not.toContain("MARQUEUR-469");
  expect(page).not.toContain("DESCRIPTION-469");
});

test("un code connu accompagné d'un error_description n'écrit que sa phrase", async () => {
  const view = renderSignAt(
    `/sign?error=account_issuer_conflict&error_description=${encodeURIComponent("DESCRIPTION-469")}`,
  );
  await view.findByRole("alert");
  expect(view.container.ownerDocument.body.textContent).not.toContain(
    "DESCRIPTION-469",
  );
});

test("le code du plugin SSO, écrit avec des espaces, se lit comme le même code", async () => {
  const view = renderSignAt(
    `/sign?error=${encodeURIComponent("account not linked")}`,
  );
  expect((await view.findByRole("alert")).textContent).toBe(
    signInRefusalForPerson("account_not_linked") ?? "",
  );
  expect((await view.findByRole("alert")).textContent).not.toBe(GENERIC_EN);
});

test("validateSearch garde le code comme du texte, quelle que soit la forme que le routeur lui a donnée", () => {
  const validate = Route.options.validateSearch as (s: unknown) => object;
  expect(validate({ error: "access_removed" })).toEqual({
    error: "access_removed",
  });
  // Le routeur lit `?error=123` comme un nombre, et `?error={"a":1}` comme un objet.
  expect(validate({ error: 123 })).toEqual({ error: "123" });
  expect(validate({ error: { a: 1 } })).toEqual({ error: '{"a":1}' });
  expect("error" in validate({})).toBe(false);
  // Le code de reprise d'une autorisation reste lu à côté.
  expect(validate({ flow_id: "f1", error: "x" })).toEqual({
    flow_id: "f1",
    error: "x",
  });
});

test("un code que le routeur a lu comme un nombre ou un objet donne la phrase générique, sans casser la page", async () => {
  for (const entry of [
    "/sign?error=123",
    `/sign?error=${encodeURIComponent('{"a":1}')}`,
  ]) {
    const view = renderSignAt(entry);
    expect([entry, (await view.findByRole("alert")).textContent]).toEqual([
      entry,
      GENERIC_EN,
    ]);
    cleanup();
  }
});

test("sans code dans l'adresse, la page n'affiche aucune alerte", async () => {
  const view = renderSignAt("/sign");
  await view.findByText(/Continue with ProConnect/);
  expect(view.queryByRole("alert")).toBeNull();
});

test("la table ne trouve rien d'hérité, quelle que soit la forme du code", () => {
  for (const code of [
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "",
    "   ",
    "123",
    '{"a":1}',
  ]) {
    expect([code, signInRefusalForPerson(code)]).toEqual([code, GENERIC_EN]);
  }
  expect(signInRefusalForPerson(undefined)).toBeNull();
  // Les variantes d'écriture d'un même code.
  const linked = signInRefusalForPerson("account_not_linked");
  expect(linked).not.toBe(GENERIC_EN);
  for (const code of ["account not linked", " Account-Not-Linked "]) {
    expect([code, signInRefusalForPerson(code)]).toEqual([code, linked]);
  }
});

test("chaque refus qu'Escouade pose a sa propre phrase, distincte de la générique", () => {
  for (const code of Object.values(SIGN_IN_REFUSAL_CODES)) {
    const phrase = signInRefusalForPerson(code);
    expect([code, phrase === GENERIC_EN]).toEqual([code, false]);
    expect(phrase).not.toContain(code);
  }
});
