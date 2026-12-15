import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { authKeys } from "@/lib/auth/queries";
import { resumeUrlFor } from "@/lib/auth/resume";
import { appConfig } from "@/lib/generated/application-config";

/*
 * The Better Auth client is replaced at the module boundary: its fetch is captured when it is built,
 * so a test cannot intercept the request. What this pins is what the screen hands the starter.
 */
type SignInSpy = (
  provider: string,
  start: unknown,
  callbackURL?: string,
) => Promise<void>;
type DomainSignInSpy = (
  email: string,
  start: unknown,
  callbackURL?: string,
) => Promise<void>;
const realAuthClient = { ...(await import("@/lib/auth/client")) };
let signInSpy: SignInSpy = async () => {};
let domainSignInSpy: DomainSignInSpy = async () => {};
/*
 * BOTH LEGS ARE SPIED, AND NEITHER IS A NO-OP. Replacing the module is how the screen is tested at
 * all, but a replacement nobody asserts against tests nothing: `signInWithEmailDomain` stood here
 * as `async () => {}` while the SSO form's callbackURL went unpinned, so the screen could stop
 * passing the resume URL and this file stayed green. What the module boundary cannot see — the
 * real client dropping a callbackURL it was handed — is pinned in `auth-client.test.ts`, which
 * drives the real functions through their injectable starter. The two together cover the handoff.
 */
mock.module("@/lib/auth/client", () => ({
  providerName: () => "Google",
  signInWith: (...args: Parameters<SignInSpy>) => signInSpy(...args),
  signInWithEmailDomain: (...args: Parameters<DomainSignInSpy>) =>
    domainSignInSpy(...args),
}));
const { Route } = await import("@/routes/sign");

beforeAll(() => {
  GlobalRegistrator.register();
  // happy-dom starts at about:blank, whose origin is "null": nothing to build a callback URL on.
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("http://localhost:3010/");
});
afterEach(() => {
  cleanup();
});
afterAll(() => {
  // Module mocks are process-wide in bun: hand the real client back to whatever runs next.
  mock.module("@/lib/auth/client", () => realAuthClient);
  GlobalRegistrator.unregister();
});

/*
 * THE HANDLE IS A VALUE, NEVER A DESTINATION: it is encoded into a path this code builds on this
 * origin, so what arrives in a URL cannot decide where the browser goes.
 */
test("resumeUrlFor puts an encoded handle on the verifier, and is the origin without one", () => {
  expect(resumeUrlFor("https://app.example", "a b&c/../d")).toBe(
    "https://app.example/api/plugins/arcade/verify?flow_id=a%20b%26c%2F..%2Fd",
  );
  expect(resumeUrlFor("https://app.example", undefined)).toBe(
    "https://app.example",
  );
  expect(resumeUrlFor("https://app.example", "")).toBe("https://app.example");
  // A hostile handle stays a value on this origin.
  const hostile = resumeUrlFor("https://app.example", "https://evil.test/");
  expect(new URL(hostile).origin).toBe("https://app.example");
  // Length-capped.
  expect(
    resumeUrlFor("https://app.example", "x".repeat(5000)).length,
  ).toBeLessThan(600);
});

test("validateSearch keeps the handle whatever shape the router parsed it into", () => {
  const validate = Route.options.validateSearch as (s: unknown) => object;
  expect(validate({ flow_id: "abc" })).toEqual({ flow_id: "abc" });
  /*
   * THE ROUTER JSON-PARSES SEARCH VALUES, so a handle the vendor happened to mint out of digits
   * arrives as a number and a JSON-shaped one as an object. Both are still the text the verifier
   * sent; dropping them is losing the correlation for whichever ids the generator happens to emit.
   */
  expect(validate({ flow_id: 12345 })).toEqual({ flow_id: "12345" });
  expect(validate({ flow_id: { a: 1 } })).toEqual({ flow_id: '{"a":1}' });
  expect(validate({ flow_id: ["a"] })).toEqual({ flow_id: '["a"]' });
  expect(validate({ flow_id: true })).toEqual({ flow_id: "true" });
  expect("flow_id" in validate({})).toBe(false);
});

/** The whole return leg: what the verifier put in the URL is what sign-in carries back to it. */
test("a numeric or JSON-shaped handle survives the round trip to the verifier", async () => {
  const validate = Route.options.validateSearch as (s: unknown) => {
    flow_id?: string;
  };
  const numeric = await redirectFrom(validate({ flow_id: 12345 }));
  expect(numeric.options.href).toBe("/api/plugins/arcade/verify?flow_id=12345");
  const shaped = await redirectFrom(validate({ flow_id: { a: 1 } }));
  expect(shaped.options.href).toBe(
    `/api/plugins/arcade/verify?flow_id=${encodeURIComponent('{"a":1}')}`,
  );
});

function signedInContext() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.currentUser(), { id: "u1" });
  return { queryClient };
}

async function redirectFrom(search: { flow_id?: string }) {
  const beforeLoad = Route.options.beforeLoad as (a: unknown) => Promise<void>;
  try {
    await beforeLoad({ context: signedInContext(), search });
  } catch (thrown) {
    return thrown as { options: { to?: string; href?: string } };
  }
  throw new Error("expected a redirect");
}

test("a signed-in arrival with a handle goes to the verifier, without one to /", async () => {
  const withHandle = await redirectFrom({ flow_id: "f 1" });
  expect(withHandle.options.href).toBe(
    "/api/plugins/arcade/verify?flow_id=f%201",
  );
  const without = await redirectFrom({});
  expect(without.options.to).toBe("/");
  expect(without.options.href).toBeUndefined();
});

/** The sign screen on `/sign?flow_id=h1`, with whichever ways in the deployment offers. */
function renderSignScreen(options: {
  providers: string[];
  sso: boolean;
  ssoRequired: boolean;
}) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.providers(), options);

  queryClient.setQueryData(authKeys.currentUser(), null);
  const root = createRootRoute();
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  // The route tree is assembled by hand, so its types cannot describe it.
  const router = createRouter({
    routeTree: root.addChildren([sign]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/sign?flow_id=h1"] }),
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

/** Where a press on this screen has to send the browser back to, with `?flow_id=h1` carried in. */
const RESUME_URL = "/api/plugins/arcade/verify?flow_id=h1";

test("the sign-in starter gets the resume URL as its callbackURL", async () => {
  const asked: string[] = [];
  signInSpy = async (_provider, _start, callbackURL) => {
    asked.push(callbackURL ?? "");
  };

  const { view, user } = renderSignScreen({
    providers: ["google"],
    sso: false,
    ssoRequired: false,
  });
  await user.click(await view.findByText(/Continue with Google/));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toBe(`${window.location.origin}${RESUME_URL}`);
});

/*
 * Escouade (#184, spec 10 §1) : la page de connexion dessine le logo d'Escouade au-dessus du titre, à
 * la taille de l'orbe d'OpenBot qu'il remplace. Décoratif : le titre dit le nom du produit.
 */
test("la page de connexion dessine le logo, décoratif, au-dessus du titre", async () => {
  const { view } = renderSignScreen({
    providers: ["google"],
    sso: false,
    ssoRequired: false,
  });
  const heading = await view.findByRole("heading", { level: 1 });
  expect(heading.textContent).toBe(`Sign in to ${appConfig.brand.productName}`);
  const logo = view.container.querySelector('svg[data-logo="escouade"]');
  expect(logo).not.toBeNull();
  expect(logo?.getAttribute("aria-hidden")).toBe("true");
  expect(logo?.getAttribute("width")).toBe("56");
  expect(
    logo!.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(view.container.querySelector(".agent-orb")).toBeNull();
});

/**
 * The company-account way in resumes too, and it was the leg nothing watched.
 *
 * A deployment whose people arrive through their own IdP has no provider buttons to press, so the
 * form below them IS the sign-in for everybody there. Leaving its callbackURL unpinned meant the
 * resume could be dropped for exactly those deployments and every test stayed green.
 */
test("the company-account form gets the resume URL as its callbackURL", async () => {
  const asked: string[] = [];
  domainSignInSpy = async (_email, _start, callbackURL) => {
    asked.push(callbackURL ?? "");
  };

  const { view, user } = renderSignScreen({
    providers: [],
    sso: true,
    ssoRequired: false,
  });
  await user.type(
    await view.findByPlaceholderText("you@company.com"),
    "someone@company.com",
  );
  await user.click(await view.findByText(/Continue with your company account/));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toBe(`${window.location.origin}${RESUME_URL}`);
});

/*
 * Escouade (#720) : le champ d'adresse du compte professionnel a un nom accessible, et ce nom vient
 * d'une étiquette visible. Le texte d'exemple seul ne nomme pas le champ pour tous les lecteurs
 * d'écran, et il s'efface à la première lettre tapée.
 */
test("le champ d'adresse du compte professionnel est nommé par son étiquette, pas par son exemple", async () => {
  const { view, user } = renderSignScreen({
    providers: [],
    sso: true,
    ssoRequired: false,
  });
  const field = (await view.findByRole("textbox", {
    name: "Work email",
  })) as HTMLInputElement;
  expect(view.getByLabelText("Work email")).toBe(field);

  // Le nom vient d'un <label> lié au champ, ni d'un aria-label ni du texte d'exemple.
  expect(field.getAttribute("aria-label")).toBeNull();
  expect(field.getAttribute("aria-labelledby")).toBeNull();
  const labels = Array.from(field.labels ?? []);
  expect(labels.map((label) => label.textContent)).toEqual(["Work email"]);
  const [label] = labels;
  expect(label?.htmlFor).toBe(field.id);
  expect(field.placeholder).toBe("you@company.com");
  expect(field.placeholder).not.toBe(label?.textContent);

  // Visible, et au-dessus du champ : pas une étiquette cachée aux yeux.
  expect(label?.className).not.toMatch(/\bsr-only\b/);
  expect(label?.hidden).toBe(false);
  expect(
    label!.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  // Le nom tient une fois le champ rempli, quand le texte d'exemple n'est plus affiché.
  await user.type(field, "someone@company.com");
  expect(view.getByRole("textbox", { name: "Work email" })).toBe(field);
});

/*
 * Escouade (#943) : le bouton du compte professionnel reste actif, champ vide compris. Grisé, il ne
 * disait pas pourquoi, un lecteur d'écran pouvait le sauter, et personne ne lisait d'erreur. L'envoi
 * d'un champ vide est refusé, et l'erreur se dit sous le champ : visible, liée au champ, et entendue.
 */
const EMPTY_ERROR = "Error: enter your work email.";
const INCOMPLETE_ERROR =
  "Error: this isn't an email address. Write it in full, for example you@company.com.";

async function companyAccountForm() {
  const calls: string[] = [];
  domainSignInSpy = async (email) => {
    calls.push(email);
  };
  const { view, user } = renderSignScreen({
    providers: [],
    sso: true,
    ssoRequired: false,
  });
  const field = (await view.findByRole("textbox", {
    name: "Work email",
  })) as HTMLInputElement;
  const button = view.getByRole("button", {
    name: "Continue with your company account",
  }) as HTMLButtonElement;
  /** Ce que dit la région polie du formulaire, ou null si elle manque. */
  const live = () =>
    view.container.querySelector('form [aria-live="polite"]')?.textContent ??
    null;
  /** La phrase que le champ cite par `aria-describedby`, ou null s'il n'en cite aucune. */
  const describedBy = () => {
    const ids = field.getAttribute("aria-describedby");
    if (!ids) return null;
    return ids
      .split(/\s+/)
      .map((id) => field.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ");
  };
  return { view, user, field, button, live, calls, describedBy };
}

/** Le temps de laisser passer une annonce qui viendrait, pour vérifier qu'elle ne vient pas. */
const AFTER_ANNOUNCEMENT_MS = 700;

test("#943 : le bouton du compte professionnel reste actif sur un champ vide, et l'envoi dit l'erreur sous le champ", async () => {
  const { view, user, field, button, live, calls, describedBy } =
    await companyAccountForm();

  // Avant tout envoi : un bouton actif, aucune erreur, et `aria-invalid="false"` écrit.
  expect(button.disabled).toBe(false);
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(describedBy()).toBeNull();
  expect(view.queryByText(EMPTY_ERROR)).toBeNull();

  await user.click(button);

  // Rien ne part vers le fournisseur.
  await new Promise((resolve) => setTimeout(resolve, AFTER_ANNOUNCEMENT_MS));
  expect(calls).toEqual([]);

  // L'erreur est lisible, sous le champ, et le champ la cite tant qu'elle est là.
  const error = view.getByText(EMPTY_ERROR);
  expect(error.className).not.toMatch(/\bsr-only\b/);
  expect(error.hidden).toBe(false);
  expect(
    field.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    error.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(describedBy()).toBe(EMPTY_ERROR);
  expect(
    view.getByRole("textbox", { name: "Work email", description: EMPTY_ERROR }),
  ).toBe(field);

  // Entendue : le focus revient au champ, qui lit son nom, « invalide » et la phrase. La région
  // polie se tait, pour ne pas la dire deux fois.
  expect(field.ownerDocument.activeElement).toBe(field);
  expect(live()).toBe("");

  // La bonne adresse efface l'erreur, et l'envoi part.
  await user.type(field, "agent@administration.test");
  expect(view.queryByText(EMPTY_ERROR)).toBeNull();
  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(describedBy()).toBeNull();
  await user.click(button);
  await waitFor(() => expect(calls).toEqual(["agent@administration.test"]));
});

test("#943 : envoyé par Entrée depuis le champ vide, l'erreur passe par la région polie, à chaque essai", async () => {
  const { view, user, field, live, calls, describedBy } =
    await companyAccountForm();

  await user.click(field);
  await user.keyboard("{Enter}");

  // Le focus était déjà au champ, il ne relit rien : la phrase passe par la région polie.
  expect(field.ownerDocument.activeElement).toBe(field);
  expect(view.getByText(EMPTY_ERROR)).not.toBeNull();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(describedBy()).toBe(EMPTY_ERROR);
  await waitFor(() => expect(live()).toBe(EMPTY_ERROR), {
    timeout: 2000,
  });

  // Un deuxième essai se fait entendre aussi : la région se vide, puis se remplit de nouveau.
  await user.keyboard("{Enter}");
  expect(live()).toBe("");
  await waitFor(() => expect(live()).toBe(EMPTY_ERROR), {
    timeout: 2000,
  });
  expect(calls).toEqual([]);

  // Le champ réglé, la région se vide : on ne retrouve pas l'erreur en relisant la page.
  await user.type(field, "a");
  expect(live()).toBe("");
  expect(view.queryByText(EMPTY_ERROR)).toBeNull();
});

test("#943 : une adresse mal formée est refusée avec sa phrase, qui reste tant que l'adresse l'est", async () => {
  const { view, user, field, button, calls, describedBy } =
    await companyAccountForm();

  await user.type(field, "agent");
  // Pas d'erreur pendant la frappe, avant tout envoi.
  expect(field.getAttribute("aria-invalid")).toBe("false");
  await user.click(button);
  expect(view.getByText(INCOMPLETE_ERROR)).not.toBeNull();
  expect(describedBy()).toBe(INCOMPLETE_ERROR);
  expect(field.ownerDocument.activeElement).toBe(field);

  // Toujours mal formée : la phrase reste.
  await user.type(field, "@");
  expect(view.getByText(INCOMPLETE_ERROR)).not.toBeNull();
  expect(field.getAttribute("aria-invalid")).toBe("true");

  // Bien formée : elle part à la frappe qui la règle.
  await user.type(field, "administration.test");
  expect(view.queryByText(INCOMPLETE_ERROR)).toBeNull();
  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(calls).toEqual([]);
});

test("#943 : l'erreur d'un champ vide part dès la première lettre, sans accuser la saisie", async () => {
  const { view, user, field, button } = await companyAccountForm();

  await user.click(button);
  expect(view.getByText(EMPTY_ERROR)).not.toBeNull();

  // Le champ n'est plus vide : le problème nommé est réglé. L'adresse, encore mal formée, sera jugée
  // au prochain envoi, pas pendant la frappe.
  await user.type(field, "a");
  expect(view.queryByText(EMPTY_ERROR)).toBeNull();
  expect(view.queryByText(INCOMPLETE_ERROR)).toBeNull();
  expect(field.getAttribute("aria-invalid")).toBe("false");
});

test("#943 : 12 px au-dessus du bouton, plus que les 8 px entre l'étiquette et le champ", async () => {
  const { field, button } = await companyAccountForm();
  // Le rythme de `openbot-screen-layout` : 12 px (`mt-3`) avant le bouton, l'étiquette au champ
  // restant à 8 px (`gap-2` de `Field`).
  expect(button.className.split(/\s+/)).toContain("mt-3");
  expect(button.className).not.toMatch(/\bmt-2\b/);
  const group = field.closest('[data-slot="field"]');
  expect(group?.className.split(/\s+/)).toContain("gap-2");
});

/*
 * THE RETURN LEG HAS TO ACTUALLY ARRIVE.
 *
 * The verifier is an API path, not a route in this app's tree. A redirect the router is left to
 * handle inside the app therefore matches nothing, and `__root.tsx`'s `notFoundComponent` answers an
 * unknown address (it went home, and since #530 it says Page not found) — so somebody who was asked
 * to sign in half-way through connecting an app signs in and lands on a page of the app, with the
 * authorization they started left behind. Only a document navigation reaches the verifier at all, which is why this
 * asserts on WHERE THE BROWSER ENDS UP rather than on the shape of the thrown redirect.
 */
test("a signed-in arrival with a handle lands on the verifier, not back on the home screen", async () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.currentUser(), { id: "u1" });
  queryClient.setQueryData(authKeys.providers(), {
    providers: ["google"],
    sso: false,
    ssoRequired: false,
  });

  // Leaving the single-page app is an assignment to `window.location`; record it rather than ask
  // happy-dom to fetch a path no server is listening on in this test.
  const left: string[] = [];
  const realLocation = window.location;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      origin: realLocation.origin,
      get href() {
        return left.at(-1) ?? `${realLocation.origin}/sign?flow_id=h1`;
      },
      set href(url: string) {
        left.push(url);
      },
      replace: (url: string) => left.push(url),
      assign: (url: string) => left.push(url),
    },
  });

  const root = createRootRoute({
    component: () => <Outlet />,
    // Mirrors app/src/routes/__root.tsx: an address this build does not know is answered in the app.
    notFoundComponent: () => <p>Page not found</p>,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>home</p>,
  });
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  // The route tree is assembled by hand, so its types cannot describe it.
  const router = createRouter({
    routeTree: root.addChildren([home, sign]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/sign?flow_id=h1"] }),
  } as never) as never;

  try {
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    // Where the browser is: the document it was sent to, or the in-app location when it was never
    // sent anywhere.
    const destination = () =>
      left.at(-1) ??
      (router as unknown as { state: { location: { href: string } } }).state
        .location.href;
    await waitFor(() => expect(destination()).not.toContain("/sign"));
    expect(destination()).toBe("/api/plugins/arcade/verify?flow_id=h1");
    // And it got there by leaving the app, which is the only way the verifier is ever requested.
    expect(left).toEqual(["/api/plugins/arcade/verify?flow_id=h1"]);
  } finally {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: realLocation,
    });
  }
});
