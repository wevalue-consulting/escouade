import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import { NameFace, useNameStep } from "@/components/onboarding/name-step";
import { StepIntro } from "@/components/onboarding/onboarding-frame";
import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import { authKeys } from "@/lib/auth/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Onboarding's name step. Its button is the frame's, so Back sits beside it as on every other step.
 *
 * Escouade (#84, spec 03 §2) : ce n'est plus la dernière étape. Continuer enregistre le nom, puis
 * passe à « Vos collègues IA » (`onSaved`) : Enregistrement… pendant l'enregistrement. « Passer » y va
 * sans rien enregistrer.
 */

beforeAll(() => GlobalRegistrator.register());
const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  MotionGlobalConfig.skipAnimations = false;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function client(needsName = true) {
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  query.setQueryData(authKeys.currentUser(), {
    id: "existing-user",
    email: "dev@openbot.local",
    name: needsName ? "dev@openbot.local" : "Sam",
    needsName,
    onboarding: { completedAt: null, step: 3 },
  });
  return query;
}

/** The name step after one plain step, and a last one after it, in the real frame. */
function NameOnboarding({ onSaved }: { onSaved: () => Promise<void> }) {
  const name = useNameStep({ onSaved });
  return (
    <OnboardingWizard
      initialStepId="name"
      steps={[
        {
          id: "welcome",
          title: "Welcome to OpenBot",
          intro: () => <StepIntro />,
        },
        name,
        { id: "after", title: "Your Bots", intro: () => <StepIntro /> },
      ]}
    />
  );
}

function draw(onSaved: () => Promise<void>, needsName = true) {
  return render(
    <QueryClientProvider client={client(needsName)}>
      <NameOnboarding onSaved={onSaved} />
    </QueryClientProvider>,
  );
}

const primary = (view: ReturnType<typeof render>) =>
  view.container.querySelector(
    "[data-onboarding-primary]",
  ) as HTMLButtonElement;

test("it starts empty for a placeholder profile, and Continue stays pressable", () => {
  const view = draw(async () => {});

  expect(
    view.getByRole("heading", { name: "What should we call you?" }),
  ).toBeTruthy();
  const field = view.getByLabelText("Name") as HTMLInputElement;
  expect(field.value).toBe("");
  expect(primary(view).textContent).toBe("Continue");
  // Escouade (#1686) : actif, comme le bouton de la page de connexion (#943).
  expect(primary(view).disabled).toBe(false);
  // Rien n'accuse le champ avant un envoi.
  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(field.getAttribute("aria-describedby")).toBeNull();
});

/*
 * Escouade (#1686) : Continuer sur un champ vide n'appelle pas le serveur. La phrase se dit sous le
 * champ, liée à lui, le champ passe invalide et reprend le focus, et l'étape reste.
 */
test("Continue on an empty name says what to do under the field, without a request", async () => {
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  let moves = 0;
  const view = draw(async () => {
    moves += 1;
  });
  const field = view.getByLabelText("Name") as HTMLInputElement;

  fireEvent.click(primary(view));

  expect(field.getAttribute("aria-invalid")).toBe("true");
  const said = document.getElementById(
    field.getAttribute("aria-describedby") ?? "",
  );
  expect(said?.textContent).toBe("Enter your name, or skip this step.");
  expect(document.activeElement).toBe(field);
  await settleReactWork();
  expect(requests).toEqual([]);
  expect(moves).toBe(0);
  expect(
    view.getByRole("heading", { name: "What should we call you?" }),
  ).toBeTruthy();
});

test("spaces alone are no name either", async () => {
  const view = draw(async () => {});
  const field = view.getByLabelText("Name") as HTMLInputElement;
  await userEvent.setup({ document }).type(field, "   ");

  fireEvent.click(primary(view));

  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(view.getByText("Enter your name, or skip this step.")).toBeTruthy();
});

test("Enter in the empty field, already focused, says it through the polite region", async () => {
  const view = draw(async () => {});
  const field = view.getByLabelText("Name") as HTMLInputElement;
  field.focus();

  fireEvent.submit(field.form as HTMLFormElement);

  expect(field.getAttribute("aria-invalid")).toBe("true");
  const region = view.container.querySelector('[aria-live="polite"]');
  await waitFor(() =>
    expect(region?.textContent).toBe("Enter your name, or skip this step."),
  );
});

/*
 * Escouade (#1814) : l'étape vit aussi longtemps que l'accueil, son formulaire non. Une phrase vue avant
 * **Retour** n'attend pas la personne à son retour ; ce qu'elle a tapé, si.
 */
test("coming back to the step opens it without the sentence, and with what was typed", async () => {
  // happy-dom ne joue pas la sortie de l'étape : sans elle, le formulaire quitté ne partirait pas.
  MotionGlobalConfig.skipAnimations = true;
  const view = draw(async () => {});
  await userEvent.setup({ document }).type(view.getByLabelText("Name"), "   ");
  fireEvent.click(primary(view));
  expect(view.getByText("Enter your name, or skip this step.")).toBeTruthy();

  fireEvent.click(
    view.container.querySelector(
      '[data-onboarding-back="desktop"]',
    ) as HTMLButtonElement,
  );
  await view.findByRole("heading", { name: "Welcome to OpenBot" });
  await waitFor(() => expect(view.queryByLabelText("Name")).toBeNull());
  fireEvent.click(primary(view));

  const field = (await view.findByLabelText("Name")) as HTMLInputElement;
  expect(field.value).toBe("   ");
  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(field.getAttribute("aria-describedby")).toBeNull();
  expect(view.queryByText("Enter your name, or skip this step.")).toBeNull();
});

test("typing a name clears the sentence, and Continue then saves and moves on", async () => {
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return Response.json({ profile: { name: "Sam", needsName: false } });
    },
    { preconnect: originalFetch.preconnect },
  );
  let moves = 0;
  const view = draw(async () => {
    moves += 1;
  });
  const field = view.getByLabelText("Name") as HTMLInputElement;
  fireEvent.click(primary(view));
  expect(field.getAttribute("aria-invalid")).toBe("true");

  await userEvent.setup({ document }).type(field, "Sam");

  expect(field.getAttribute("aria-invalid")).toBe("false");
  expect(field.getAttribute("aria-describedby")).toBeNull();
  expect(view.queryByText("Enter your name, or skip this step.")).toBeNull();

  fireEvent.click(primary(view));
  await waitFor(() => expect(moves).toBe(1));
  expect(requests).toEqual(["/api/me/profile"]);
});

test("the form leaves the empty field to the interface, not to the browser's bubble", () => {
  const view = draw(async () => {});
  const field = view.getByLabelText("Name") as HTMLInputElement;
  expect(field.form?.noValidate).toBe(true);
});

test("a saved name is kept when the step is revisited", () => {
  const view = draw(async () => {}, false);

  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("Sam");
  expect(primary(view).disabled).toBe(false);
});

test("Back sits beside Continue, before it, with Skip between them", () => {
  const view = draw(async () => {});

  const back = view.container.querySelector('[data-onboarding-back="desktop"]');
  const skip = view.container.querySelector("[data-onboarding-skip]");
  expect(back?.parentElement).toBe(primary(view).parentElement);
  expect(skip?.parentElement).toBe(primary(view).parentElement);
  expect(back?.className).toContain("lg:order-first");
  expect(primary(view).getAttribute("type")).toBe("submit");
  expect(
    Array.from(primary(view).parentElement?.children ?? []).map(
      (button) => button.textContent,
    ),
  ).toEqual(["Back", "Skip", "Continue"]);
});

test("Continue saves first, then moves on, and reads Saving… while it saves", async () => {
  let release: (response: Response) => void = () => {};
  const response = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return response;
    },
    { preconnect: originalFetch.preconnect },
  );
  let moves = 0;
  const view = draw(async () => {
    moves += 1;
  }, false);

  fireEvent.click(primary(view));
  await waitFor(() => expect(primary(view).textContent).toBe("Saving…"));
  expect(primary(view).disabled).toBe(true);
  // Skip waits too: the name is on its way.
  expect(
    (
      view.container.querySelector(
        "[data-onboarding-skip]",
      ) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(moves).toBe(0);

  release(Response.json({ profile: { name: "Sam", needsName: false } }));
  await waitFor(() => expect(moves).toBe(1));
  expect(requests).toEqual(["/api/me/profile"]);
  // The face settles into done once the name is saved.
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-demo-face]")
        ?.closest("[data-onboarding-finish]"),
    ).not.toBeNull(),
  );
});

test("Skip moves on without saving the name", async () => {
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  let moves = 0;
  const view = draw(async () => {
    moves += 1;
  });

  fireEvent.click(view.getByRole("button", { name: "Skip" }));

  expect(await view.findByRole("heading", { name: "Your Bots" })).toBeTruthy();
  await settleReactWork();
  expect(requests).toEqual([]);
  expect(moves).toBe(0);
});

test("a save that fails is said under the field, and the step stays", async () => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "Save failed" }, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  let moves = 0;
  const view = draw(async () => {
    moves += 1;
  }, false);

  fireEvent.click(primary(view));

  expect((await view.findByRole("alert")).textContent).toBe("Save failed");
  expect(moves).toBe(0);
  expect(primary(view).textContent).toBe("Continue");
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("Sam");
});

/*
 * Escouade (#184, spec 10 §2) : plus d'orbe d'OpenBot. La tête des démonstrations (`tete-06`), au
 * repos pendant qu'on tape son nom, puis « a fini » avec son marqueur. Décorative : le titre et le
 * champ disent ce que l'étape demande.
 */
test("la tête des démonstrations, au repos, passe à « a fini » une fois le nom enregistré", () => {
  const view = render(<NameFace />);
  const face = () =>
    view.container.querySelector<HTMLElement>(
      "[data-demo-face]",
    ) as HTMLElement;
  const state = () =>
    face()
      .querySelector("[data-colleague-state]")
      ?.getAttribute("data-colleague-state");
  expect(face().getAttribute("data-demo-face")).toBe("tete-06");
  expect(face().getAttribute("aria-hidden")).toBe("true");
  expect(face().querySelector("svg.colleague-face")).not.toBeNull();
  expect(state()).toBe("idle");
  expect(face().querySelector("[data-marker]")).toBeNull();
  expect(view.container.querySelector("[data-onboarding-finish]")).toBeNull();
  expect(view.container.querySelector(".agent-orb")).toBeNull();

  view.rerender(<NameFace finished />);
  expect(state()).toBe("done");
  expect(face().querySelector('[data-marker="done"]')).not.toBeNull();
  expect(face().closest("[data-onboarding-finish]")).not.toBeNull();
});
