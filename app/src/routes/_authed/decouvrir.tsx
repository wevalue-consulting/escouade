// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  useCanGoBack,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { approvalCardStep } from "@/components/onboarding/approval-card-step";
import { useColleaguesStep } from "@/components/onboarding/colleagues-step";
import {
  type OnboardingStep,
  OnboardingWizard,
} from "@/components/onboarding/onboarding-wizard";
import { welcomeStep } from "@/components/onboarding/welcome-step";
import { t } from "@/lib/i18n";
import { setupChecklistQueryOptions } from "@/lib/setup/queries";

export const Route = createFileRoute("/_authed/decouvrir")({
  staticData: { titre: { ecran: () => t("Découvrir", "Discover") } },
  component: RouteComponent,
});

/*
 * Escouade (#85, spec 03 §5) : « DÉCOUVRIR » REJOUE L'ACCUEIL, SANS RIEN EN CHANGER.
 *
 * Bienvenue, « Vos collègues IA » et la bulle de la première carte, dans le cadre de l'accueil, à la
 * demande, depuis le menu du compte (`lib/navigation.ts`). Rien de l'accueil n'est écrit : ni
 * l'étape où en est la personne, ni la fin de l'accueil (aucun `POST /api/me/onboarding`), ni
 * `approvalCardExplained`, ni la conversation de départ (aucune conversation n'est ouverte d'ici).
 * L'étape tient dans l'assistant (`initialStepId`), pas dans l'adresse.
 *
 * - Bienvenue est l'étape de l'accueil, interrupteur « Vigilance renforcée » compris : c'est le vrai
 *   réglage, qui n'écrit que si la personne le bascule, comme dans les Paramètres.
 * - « Vos collègues IA » montre les mêmes collègues, mais son bouton passe à l'étape suivante au lieu
 *   d'ouvrir une conversation.
 * - La dernière étape montre la bulle sur une carte d'exemple (`approval-card-step.tsx`). Son bouton
 *   et « Passer » ramènent là où la personne était, ou à la page d'accueil.
 *
 * Hors de `_app`, comme l'accueil : le cadre prend toute la page.
 */
function RouteComponent() {
  const router = useRouter();
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const leave = () => {
    if (canGoBack) router.history.back();
    else void navigate({ to: "/" });
  };

  // Comme l'accueil : l'animation ne montre un ordinateur que là où il y en a un.
  const { data: checklist } = useQuery(setupChecklistQueryOptions());
  const computerMissing =
    checklist?.rows.find((row) => row.id === "computer")?.status ===
    "needs_setup";

  const colleagues = useColleaguesStep({
    preview: true,
    finish: () => {},
    finished: false,
    pending: false,
  });
  const steps: OnboardingStep[] = [
    welcomeStep(!computerMissing),
    {
      ...colleagues,
      // Ici, on continue : aucune conversation ne s'ouvre depuis « Découvrir ».
      primaryLabel: t("Continuer", "Continue"),
      onPrimary: undefined,
      onSkip: undefined,
      skipDisabled: false,
      primaryDone: false,
      primaryPending: false,
    },
    approvalCardStep({ leave }),
  ];

  return (
    <div className="min-h-svh w-full" data-decouvrir="">
      <OnboardingWizard initialStepId="welcome" steps={steps} />
    </div>
  );
}
