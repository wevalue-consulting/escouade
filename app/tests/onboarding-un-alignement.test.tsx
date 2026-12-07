// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { NameFace } from "@/components/onboarding/name-step";
import { StepIntro } from "@/components/onboarding/onboarding-frame";
import {
  type OnboardingStep,
  OnboardingWizard,
} from "@/components/onboarding/onboarding-wizard";
import { welcomeStep } from "@/components/onboarding/welcome-step";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#530) : l'accueil sur un téléphone (390 px).
 *
 * - Un seul alignement : le titre et l'introduction étaient centrés, et la section suivante (le choix
 *   de la vigilance) alignée à gauche. Tout est aligné à gauche, comme sur un ordinateur.
 * - La scène de démonstration de Bienvenue était coupée par le pied fixe : elle ne s'affiche qu'à
 *   partir de `lg`, dans le volet de droite, où elle est entière. Elle reste dans le document.
 *
 * happy-dom n'applique aucune feuille de style : ce test fixe les classes.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const classes = (element: Element | null | undefined) =>
  (element?.className ?? "").split(/\s+/);

test("a step's heading and sentence are flush left at every width, never centred", () => {
  const view = render(
    <StepIntro after={<p>Then a switch.</p>} title="Welcome">
      <p>What a Bot does.</p>
    </StepIntro>,
  );

  const intro = view.container.querySelector("[data-step-intro]");
  expect(classes(intro)).toEqual(
    expect.arrayContaining(["items-start", "text-left"]),
  );
  expect(classes(intro)).not.toContain("text-center");
  expect(classes(intro)).not.toContain("items-center");
});

test("the name step's face lines up with the words on a phone, and is centred in its pane", () => {
  const view = render(<NameFace />);

  const face = view.container.firstElementChild;
  expect(classes(face)).toEqual(
    expect.arrayContaining(["justify-start", "lg:justify-center"]),
  );
  expect(classes(face)).not.toContain("justify-center");
});

const step = (id: string, extra: Partial<OnboardingStep> = {}) => ({
  id,
  title: id,
  intro: () => <StepIntro title={id}>About {id}.</StepIntro>,
  demo: () => <p>Picture of {id}</p>,
  ...extra,
});

test("a step that asks for it shows its picture only from lg: hidden on a phone, still in the page", () => {
  const view = render(
    <OnboardingWizard steps={[step("welcome", { demoFromLg: true })]} />,
  );

  const demo = view.container.querySelector("[data-onboarding-demo]");
  expect(demo?.textContent).toBe("Picture of welcome");
  expect(classes(demo)).toContain("max-lg:hidden");
  // Still the desktop's right-hand pane.
  expect(classes(demo)).toContain("lg:col-start-2");
});

test("any other step keeps its picture on a phone", () => {
  const view = render(<OnboardingWizard steps={[step("colleagues")]} />);

  const demo = view.container.querySelector("[data-onboarding-demo]");
  expect(classes(demo)).not.toContain("max-lg:hidden");
});

test("Welcome is the step whose scene waits for a wide screen", () => {
  expect(welcomeStep(true).demoFromLg).toBe(true);
  expect(welcomeStep(false).demoFromLg).toBe(true);
});
